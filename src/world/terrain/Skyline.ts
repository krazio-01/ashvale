import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, ShaderMaterial } from "three";
import type { Vector3Tuple } from "three";
import { CLEAR_VIEW_DISTANCE, PLAYER } from "@/constants/player";
import { ATMOSPHERE, MAX_SMALL_INDEX_VERTEX_COUNT, SKYLINE } from "@/constants/world";
import { SKYLINE_FRAGMENT_SHADER, SKYLINE_VERTEX_SHADER } from "@/shaders/skyline";
import { rangeShadeOf } from "@/themes/Environment";
import type { ISkylineStyle, ISkyGradient } from "@/types/themes";
import type { IRegionFloor, IWorldContext, IWorldEntity } from "@/types/world";
import { FULL_TURN, clamp, lerp, smoothstep } from "@/lib/helpers";
import { gridQuadIndices, freezeTransform } from "@/lib/meshes";
import { FractalNoise } from "@/lib/noise";

interface IHillLayer {
    distance: number;
    depth: number;
    peakHeight: number;
    baseDrop: number;
    columns: number;
    noiseOffset: number;
}

interface IHillArrays {
    position: Float32Array;
    heightShare: Float32Array;
}

export class Skyline implements IWorldEntity {
    private static readonly PEAK_ALTITUDES = ATMOSPHERE.silhouettes.ranges.map(
        ({ peakAltitude }) => peakAltitude
    );

    private static readonly NEAREST_PEAK = Math.min(...Skyline.PEAK_ALTITUDES);

    private static readonly FARTHEST_PEAK = Math.max(...Skyline.PEAK_ALTITUDES);

    readonly sceneObject: Mesh;
    private readonly material: ShaderMaterial;

    constructor(
        private readonly context: IWorldContext,
        center: Vector3Tuple,
        terrainRadius: number,
        floors: readonly IRegionFloor[],
        seed: number
    ) {
        let highestFloor = -Infinity;
        for (const { floorElevation } of floors)
            highestFloor = Math.max(highestFloor, floorElevation);
        const eyeLevel = highestFloor + PLAYER.height;
        const { atmosphere, skyline, sky, terrain } = context.environment;
        const layers = Skyline.layersOf(atmosphere.density, skyline, terrainRadius);
        const geometry = Skyline.buildGeometry(layers, terrainRadius, eyeLevel, skyline, seed);

        const { styleUniforms } = context.materialLibrary;
        const hillBody = Skyline.bodyColorOf(sky, terrain.grassColor, terrain.rockColor, skyline);
        this.material = new ShaderMaterial({
            vertexShader: SKYLINE_VERTEX_SHADER,
            fragmentShader: SKYLINE_FRAGMENT_SHADER,
            uniforms: { ...styleUniforms, hillBody: { value: hillBody } },
            side: DoubleSide,
        });
        context.materialLibrary.track(this.material);

        this.sceneObject = new Mesh(geometry, this.material);
        this.sceneObject.position.set(center[0], 0, center[2]);
        this.sceneObject.frustumCulled = false;
        freezeTransform(this.sceneObject);
    }

    dispose(): void {
        this.sceneObject.geometry.dispose();
        this.context.materialLibrary.release(this.material);
    }

    private static bodyColorOf(
        sky: ISkyGradient,
        grassColor: string,
        rockColor: string,
        { sharpness }: ISkylineStyle
    ): Color {
        const ground = new Color(grassColor).lerp(new Color(rockColor), sharpness);
        return rangeShadeOf(sky, new Color()).lerp(ground, SKYLINE.groundTintShare);
    }

    private static layersOf(
        density: number,
        { heightScale }: ISkylineStyle,
        terrainRadius: number
    ): IHillLayer[] {
        const lastIndex = SKYLINE.layerCount - 1;
        const farthestDistance = CLEAR_VIEW_DISTANCE / (1 + SKYLINE.depthShare);
        const nearestDistance = clamp(
            -Math.log(1 - SKYLINE.nearestFogShare) / density,
            SKYLINE.minimumDistance,
            farthestDistance
        );
        return Array.from({ length: SKYLINE.layerCount }, (_, index) => {
            const distance =
                nearestDistance * (farthestDistance / nearestDistance) ** (index / lastIndex);
            const peakAltitude =
                lerp(Skyline.NEAREST_PEAK, Skyline.FARTHEST_PEAK, index / lastIndex) * heightScale;
            const peakHeight = distance * peakAltitude * SKYLINE.peakGain;
            return {
                distance,
                depth: distance * SKYLINE.depthShare,
                peakHeight,
                baseDrop: peakHeight * SKYLINE.baseDropShare,
                columns: Math.ceil(
                    (FULL_TURN * (terrainRadius + distance)) / (distance * SKYLINE.cellRadians)
                ),
                noiseOffset: index * SKYLINE.layerNoiseStride,
            };
        });
    }

    private static buildGeometry(
        layers: readonly IHillLayer[],
        terrainRadius: number,
        eyeLevel: number,
        style: ISkylineStyle,
        seed: number
    ): BufferGeometry {
        const rows = SKYLINE.rows;
        let totalColumns = 0;
        for (const { columns } of layers) totalColumns += columns;
        const vertexCount = totalColumns * (rows + 1);
        const arrays: IHillArrays = {
            position: new Float32Array(vertexCount * 3),
            heightShare: new Float32Array(vertexCount),
        };
        const noise = new FractalNoise(seed);
        const indexCount = totalColumns * rows * 6;
        const indices =
            vertexCount <= MAX_SMALL_INDEX_VERTEX_COUNT
                ? new Uint16Array(indexCount)
                : new Uint32Array(indexCount);
        let firstVertex = 0;
        let indexOffset = 0;
        for (const layer of layers) {
            Skyline.writeLayer(layer, terrainRadius, eyeLevel, style, noise, arrays, firstVertex);
            const base = firstVertex;
            const layerIndices = gridQuadIndices(
                rows,
                layer.columns,
                (row, column) => base + row * layer.columns + (column % layer.columns),
                () => true
            );
            indices.set(layerIndices, indexOffset);
            indexOffset += layerIndices.length;
            firstVertex += layer.columns * (rows + 1);
        }

        const geometry = new BufferGeometry();
        geometry.setAttribute("position", new BufferAttribute(arrays.position, 3));
        geometry.setAttribute("heightShare", new BufferAttribute(arrays.heightShare, 1));
        geometry.setIndex(new BufferAttribute(indices, 1));
        geometry.computeVertexNormals();
        return geometry;
    }

    private static writeLayer(
        layer: IHillLayer,
        terrainRadius: number,
        eyeLevel: number,
        { sharpness }: ISkylineStyle,
        noise: FractalNoise,
        arrays: IHillArrays,
        firstVertex: number
    ): void {
        const { distance, depth, peakHeight, baseDrop, columns, noiseOffset } = layer;
        const { octaves, envelopeOctaves, gain, wavelengthShare, envelopeWavelengthShare } =
            SKYLINE.noise;
        const { ridgedPower, envelopeFloor } = SKYLINE;
        const { position, heightShare: heightShares } = arrays;
        const wavelength = distance * wavelengthShare;
        const envelopeWavelength = distance * envelopeWavelengthShare;
        const [edgeStart, edgeEnd] = SKYLINE.envelopeEdges;
        const [smoothStart, smoothEnd] = SKYLINE.smoothEdges;
        const rows = SKYLINE.rows;
        const span = baseDrop + peakHeight;
        const azimuthCosines = new Float64Array(columns);
        const azimuthSines = new Float64Array(columns);
        for (let column = 0; column < columns; column += 1) {
            const azimuth = (column / columns) * FULL_TURN;
            azimuthCosines[column] = Math.cos(azimuth);
            azimuthSines[column] = Math.sin(azimuth);
        }
        let cursor = firstVertex;
        for (let row = 0; row <= rows; row += 1) {
            const depthShare = row / rows;
            const radius = terrainRadius + distance + depthShare * depth;
            const window = Math.sin(Math.PI * depthShare);
            for (let column = 0; column < columns; column += 1) {
                const x = azimuthCosines[column] * radius;
                const z = -azimuthSines[column] * radius;
                const raw = noise.sample(
                    x / wavelength + noiseOffset,
                    z / wavelength + noiseOffset,
                    octaves,
                    gain
                );
                const smooth = smoothstep(smoothStart, smoothEnd, raw);
                const ridged = (1 - Math.abs(raw * 2 - 1)) ** ridgedPower;
                const envelope = lerp(
                    envelopeFloor,
                    1,
                    smoothstep(
                        edgeStart,
                        edgeEnd,
                        noise.sample(
                            x / envelopeWavelength - noiseOffset,
                            z / envelopeWavelength - noiseOffset,
                            envelopeOctaves,
                            gain
                        )
                    )
                );
                const heightShare = lerp(smooth, ridged, sharpness) * envelope * window;
                position[cursor * 3] = x;
                position[cursor * 3 + 1] = eyeLevel - baseDrop + span * heightShare;
                position[cursor * 3 + 2] = z;
                heightShares[cursor] = heightShare;
                cursor += 1;
            }
        }
    }
}

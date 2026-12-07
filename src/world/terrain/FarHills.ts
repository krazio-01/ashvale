import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, ShaderMaterial } from "three";
import type { Vector3Tuple } from "three";
import { CLEAR_VIEW_DISTANCE, PLAYER } from "@/constants/player";
import { ATMOSPHERE, FAR_HILLS } from "@/constants/world";
import { FAR_HILLS_FRAGMENT_SHADER, FAR_HILLS_VERTEX_SHADER } from "@/shaders/farHills";
import { rangeShadeOf } from "@/themes/Environment";
import type { IFarHillsStyle, ISkyGradient } from "@/types/themes";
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

export class FarHills implements IWorldEntity {
    private static readonly PEAK_ALTITUDES = ATMOSPHERE.silhouettes.ranges.map(
        ({ peakAltitude }) => peakAltitude
    );

    private static readonly NEAREST_PEAK = Math.min(...FarHills.PEAK_ALTITUDES);

    private static readonly FARTHEST_PEAK = Math.max(...FarHills.PEAK_ALTITUDES);

    readonly sceneObject: Mesh;
    private readonly material: ShaderMaterial;

    constructor(
        private readonly context: IWorldContext,
        center: Vector3Tuple,
        terrainRadius: number,
        floors: readonly IRegionFloor[],
        seed: number
    ) {
        const eyeLevel =
            Math.max(...floors.map(({ floorElevation }) => floorElevation)) + PLAYER.height;
        const { atmosphere, farHills, sky, terrain } = context.environment;
        const layers = FarHills.layersOf(atmosphere.density, farHills, terrainRadius);
        const geometry = FarHills.buildGeometry(layers, terrainRadius, eyeLevel, farHills, seed);

        const { styleUniforms } = context.materialLibrary;
        const hillBody = FarHills.bodyColorOf(sky, terrain.grassColor, terrain.rockColor, farHills);
        this.material = new ShaderMaterial({
            vertexShader: FAR_HILLS_VERTEX_SHADER,
            fragmentShader: FAR_HILLS_FRAGMENT_SHADER,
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
        { sharpness }: IFarHillsStyle
    ): Color {
        const ground = new Color(grassColor).lerp(new Color(rockColor), sharpness);
        return rangeShadeOf(sky, new Color()).lerp(ground, FAR_HILLS.groundTintShare);
    }

    private static layersOf(
        density: number,
        { heightScale }: IFarHillsStyle,
        terrainRadius: number
    ): IHillLayer[] {
        const lastIndex = FAR_HILLS.layerCount - 1;
        const farthestDistance = CLEAR_VIEW_DISTANCE / (1 + FAR_HILLS.depthShare);
        const nearestDistance = clamp(
            -Math.log(1 - FAR_HILLS.nearestFogShare) / density,
            FAR_HILLS.minimumDistance,
            farthestDistance
        );
        return Array.from({ length: FAR_HILLS.layerCount }, (_, index) => {
            const distance =
                nearestDistance * (farthestDistance / nearestDistance) ** (index / lastIndex);
            const peakAltitude =
                lerp(FarHills.NEAREST_PEAK, FarHills.FARTHEST_PEAK, index / lastIndex) *
                heightScale;
            const peakHeight = distance * peakAltitude * FAR_HILLS.peakGain;
            return {
                distance,
                depth: distance * FAR_HILLS.depthShare,
                peakHeight,
                baseDrop: peakHeight * FAR_HILLS.baseDropShare,
                columns: Math.ceil(
                    (FULL_TURN * (terrainRadius + distance)) / (distance * FAR_HILLS.cellRadians)
                ),
                noiseOffset: index * FAR_HILLS.layerNoiseStride,
            };
        });
    }

    private static buildGeometry(
        layers: readonly IHillLayer[],
        terrainRadius: number,
        eyeLevel: number,
        style: IFarHillsStyle,
        seed: number
    ): BufferGeometry {
        const rows = FAR_HILLS.rows;
        const vertexCount = layers.reduce((total, { columns }) => total + columns * (rows + 1), 0);
        const arrays: IHillArrays = {
            position: new Float32Array(vertexCount * 3),
            heightShare: new Float32Array(vertexCount),
        };
        const noise = new FractalNoise(seed);
        const indices = new Uint32Array(
            layers.reduce((total, { columns }) => total + rows * columns * 6, 0)
        );
        let firstVertex = 0;
        let indexOffset = 0;
        for (const layer of layers) {
            FarHills.writeLayer(layer, terrainRadius, eyeLevel, style, noise, arrays, firstVertex);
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
        { sharpness }: IFarHillsStyle,
        noise: FractalNoise,
        arrays: IHillArrays,
        firstVertex: number
    ): void {
        const { distance, depth, peakHeight, baseDrop, columns, noiseOffset } = layer;
        const { octaves, gain, wavelengthShare, envelopeWavelengthShare } = FAR_HILLS.noise;
        const wavelength = distance * wavelengthShare;
        const envelopeWavelength = distance * envelopeWavelengthShare;
        const [edgeStart, edgeEnd] = FAR_HILLS.envelopeEdges;
        const [smoothStart, smoothEnd] = FAR_HILLS.smoothEdges;
        const rows = FAR_HILLS.rows;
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
                const ridged = (1 - Math.abs(raw * 2 - 1)) ** FAR_HILLS.ridgedPower;
                const envelope = lerp(
                    FAR_HILLS.envelopeFloor,
                    1,
                    smoothstep(
                        edgeStart,
                        edgeEnd,
                        noise.sample(
                            x / envelopeWavelength - noiseOffset,
                            z / envelopeWavelength - noiseOffset,
                            2,
                            gain
                        )
                    )
                );
                const heightShare = lerp(smooth, ridged, sharpness) * envelope * window;
                arrays.position[cursor * 3] = x;
                arrays.position[cursor * 3 + 1] = eyeLevel - baseDrop + span * heightShare;
                arrays.position[cursor * 3 + 2] = z;
                arrays.heightShare[cursor] = heightShare;
                cursor += 1;
            }
        }
    }
}

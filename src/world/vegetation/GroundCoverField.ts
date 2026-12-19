import {
    BufferAttribute,
    Camera,
    DataTexture,
    DynamicDrawUsage,
    Group,
    InstancedBufferAttribute,
    InstancedBufferGeometry,
    Mesh,
    MeshStandardMaterial,
    ShaderMaterial,
    Vector2,
    Vector3,
    WebGLRenderTarget,
    type IUniform,
    type Vector3Tuple,
    type WebGLRenderer,
} from "three";
import type { IGroundSurface, IWorldContext, IWorldEntity } from "@/types/world";
import type { CoverAffinity, IThemeGroundCover } from "@/types/themes";
import type { IWorldTierValues } from "@/types/ui";
import { FLOWER_PATCHES, GROUND_COVER } from "@/constants/placement";
import { WIND } from "@/constants/world";
import { FULL_TURN, clamp, createSeededRandom, shortestAngleBetween } from "@/lib/helpers";
import { freezeTransform } from "@/lib/meshes";
import { compilePass, createPassTarget, renderToTarget } from "@/lib/renderPass";
import { COVER_BAKE_VERTEX_SHADER, COVER_GROWTH_MAIN } from "@/shaders/groundCover";
import { groundMaterialUniforms } from "@/world/terrain/TerrainMaterials";
import type { GroundCoverKind, ICoverBand } from "@/world/vegetation/GroundCoverKinds";

interface ICoverSector {
    mesh: Mesh<InstancedBufferGeometry, MeshStandardMaterial>;
    cells: Float32Array;
    drawnCells: InstancedBufferAttribute;
    facing: number;
    reach: number | null;
    needsCompaction: boolean;
}

interface IGrowthGrid {
    values: Uint8Array;
    side: number;
    squareSize: number;
    origin: Vector2;
}

interface ICoverLayer {
    cellSpacing: number;
    cellOrigin: Vector2;
    growth: IGrowthGrid;
    radius: number;
    columns: Int32Array;
    rows: Int32Array;
    sectors: ICoverSector[];
}

export class GroundCoverField implements IWorldEntity {
    private static readonly ALWAYS_BAND = new Vector3(-1, 0, 0);

    private static sectorFacing(sector: number): number {
        return ((sector + 0.5) / GROUND_COVER.sectorCount) * FULL_TURN - Math.PI;
    }

    private static cellReach(outerRadius: number, cellSpacing: number): number {
        return Math.ceil(outerRadius / cellSpacing + GROUND_COVER.cellOverlap);
    }

    private static collectSectorCells(
        innerRadius: number,
        outerRadius: number,
        cellSpacing: number
    ): number[][] {
        const { cellOverlap } = GROUND_COVER;
        const reach = GroundCoverField.cellReach(outerRadius, cellSpacing);
        const innerCellsSquared = Math.max(innerRadius / cellSpacing - cellOverlap, 0) ** 2;
        const outerCellsSquared = (outerRadius / cellSpacing + cellOverlap) ** 2;
        const sectorCount = innerRadius > 0 ? GROUND_COVER.sectorCount : 1;
        const sectors: number[][] = Array.from({ length: sectorCount }, () => []);

        for (let offsetZ = -reach; offsetZ <= reach; offsetZ += 1)
            for (let offsetX = -reach; offsetX <= reach; offsetX += 1) {
                const distanceSquared = offsetX * offsetX + offsetZ * offsetZ;

                if (distanceSquared >= outerCellsSquared || distanceSquared < innerCellsSquared)
                    continue;

                if (sectorCount === 1) {
                    sectors[0].push(offsetX, offsetZ);
                    continue;
                }
                const turn = (Math.atan2(offsetZ, offsetX) + Math.PI) / FULL_TURN;
                const sector = Math.min(Math.floor(turn * sectorCount), sectorCount - 1);
                sectors[sector].push(offsetX, offsetZ);
            }

        return sectors;
    }

    private static affinityUniforms(affinity: CoverAffinity) {
        const bandOf = (band: CoverAffinity[keyof CoverAffinity]) =>
            band ? new Vector3(band[0], band[1], band[2] ?? 0) : GroundCoverField.ALWAYS_BAND;

        return {
            forestBand: { value: bandOf(affinity.forest) },
            clearingBand: { value: bandOf(affinity.clearing) },
            wetnessBand: { value: bandOf(affinity.wetness) },
        };
    }

    private static fieldUniforms(surface: IGroundSurface, seed: number) {
        const { landMap } = surface;
        const nextRandom = createSeededRandom(seed);

        return {
            terrainField: { value: surface.fieldTexture },
            fieldOrigin: { value: new Vector2(landMap.originX, landMap.originZ) },
            fieldCellSize: { value: landMap.cellSize },
            fieldPointsPerSide: { value: landMap.pointsPerSide },
            coverMapOrigin: { value: new Vector2(landMap.originX, landMap.originZ) },
            coverMapSpan: { value: landMap.fieldSpan },
            coverSeed: {
                value: new Vector2(
                    Math.floor(nextRandom() * GROUND_COVER.seedSpan),
                    Math.floor(nextRandom() * GROUND_COVER.seedSpan)
                ),
            },
        };
    }

    private static bakeUniforms(surface: IGroundSurface, coverTexture: DataTexture) {
        const { landMap } = surface;

        return {
            coverField: { value: coverTexture },
            coverPointsPerSide: { value: coverTexture.image.width },
            coverSubdivisions: { value: GROUND_COVER.coverTextureSubdivisions },
            coverWarpWavelengths: { value: new Vector2(...GROUND_COVER.coverWarpWavelengths) },
            coverWarpReach: { value: GROUND_COVER.coverWarpReach },
            trailEdgeJitter: { value: GROUND_COVER.trailEdgeJitter },
            footprintJitter: { value: GROUND_COVER.footprintJitter },
            patchSpacing: { value: FLOWER_PATCHES.patch.spacing },
            patchRadiusRange: { value: new Vector2(...FLOWER_PATCHES.patch.radiusRange) },
            patchChance: { value: FLOWER_PATCHES.patch.chance },
            patchCoreRatio: { value: FLOWER_PATCHES.patch.coreRatio },
            patchEdgeWavelength: { value: FLOWER_PATCHES.patch.edgeWavelength },
            patchEdgeStrength: { value: FLOWER_PATCHES.patch.edgeStrength },
            steepGroundBand: { value: new Vector2(...GROUND_COVER.steepGroundBand) },
            fullCoverBand: { value: new Vector2(...GROUND_COVER.coverFullBand) },
            coverTrailBand: { value: new Vector2(...GROUND_COVER.coverTrailBand) },
            growthStopBand: { value: new Vector2(...landMap.growthStopBand) },
            ...groundMaterialUniforms(surface.groundSplat, surface.groundDetail, surface.materials),
        };
    }

    private static async bakeCoverMap(
        renderer: WebGLRenderer,
        kind: GroundCoverKind,
        uniforms: Record<string, IUniform>,
        mapSpan: number
    ): Promise<WebGLRenderTarget> {
        const side = Math.min(
            Math.ceil(mapSpan / GROUND_COVER.mapTexelSize),
            GROUND_COVER.mapMaxSide,
            renderer.capabilities.maxTextureSize
        );
        const target = createPassTarget(side);
        const material = kind.createBakeMaterial(uniforms);

        try {
            await compilePass(renderer, material, target);
            renderToTarget(renderer, material, target);
        } catch (error) {
            target.dispose();
            throw error;
        } finally {
            material.dispose();
        }

        return target;
    }

    private static async bakeGrowthGrid(
        renderer: WebGLRenderer,
        coverMap: WebGLRenderTarget,
        cellSpacing: number,
        mapOrigin: Vector2,
        mapSpan: number
    ): Promise<IGrowthGrid> {
        const mapTexel = mapSpan / coverMap.width;
        const squareSize = Math.max(cellSpacing, 2 * mapTexel);
        const side = Math.ceil(mapSpan / squareSize);
        const target = createPassTarget(side);
        const material = new ShaderMaterial({
            vertexShader: COVER_BAKE_VERTEX_SHADER,
            fragmentShader: COVER_GROWTH_MAIN,
            uniforms: {
                coverMap: { value: coverMap.texture },
                texelsPerSquare: { value: squareSize / mapTexel },
            },
            depthTest: false,
            depthWrite: false,
        });
        const pixels = new Uint8Array(side * side * 4);

        try {
            await compilePass(renderer, material, target);
            renderToTarget(renderer, material, target);
            await renderer.readRenderTargetPixelsAsync(target, 0, 0, side, side, pixels);
        } finally {
            material.dispose();
            target.dispose();
        }

        const values = new Uint8Array(side * side);
        for (let square = 0; square < values.length; square += 1)
            values[square] = pixels[square * 4];

        return { values, side, squareSize, origin: mapOrigin };
    }

    private static moveGrid(layer: ICoverLayer, cellX: number, cellZ: number): void {
        const { growth, cellSpacing, cellOrigin, radius, columns, rows } = layer;
        const { side, squareSize, origin } = growth;
        const lastSquare = side - 1;
        const scale = cellSpacing / squareSize;
        if (cellX !== cellOrigin.x) {
            const shiftX = ((cellX + 0.5) * cellSpacing - origin.x) / squareSize;
            for (let offset = -radius; offset <= radius; offset += 1)
                columns[offset + radius] = clamp(
                    Math.floor(offset * scale + shiftX),
                    0,
                    lastSquare
                );
        }
        if (cellZ !== cellOrigin.y) {
            const shiftZ = ((cellZ + 0.5) * cellSpacing - origin.y) / squareSize;
            for (let offset = -radius; offset <= radius; offset += 1)
                rows[offset + radius] =
                    clamp(Math.floor(offset * scale + shiftZ), 0, lastSquare) * side;
        }
        cellOrigin.set(cellX, cellZ);
    }

    private static compactSector(
        { radius, columns, rows, growth }: ICoverLayer,
        sector: ICoverSector
    ): void {
        const { mesh, cells, drawnCells } = sector;
        const values = growth.values;
        const drawn = drawnCells.array;
        let written = 0;
        for (let cell = 0; cell < cells.length; cell += 2) {
            const offsetX = cells[cell];
            const offsetZ = cells[cell + 1];
            if (values[rows[offsetZ + radius] + columns[offsetX + radius]] === 0) continue;
            drawn[written] = offsetX;
            drawn[written + 1] = offsetZ;
            written += 2;
        }

        sector.needsCompaction = false;
        mesh.geometry.instanceCount = written / 2;
        if (written === 0) return;
        drawnCells.clearUpdateRanges();
        drawnCells.addUpdateRange(0, written);
        drawnCells.needsUpdate = true;
    }

    readonly sceneObject = new Group();

    private readonly camera: Camera;
    private readonly context: IWorldContext;
    private readonly cameraGround: IUniform<Vector2>;
    private readonly coverMaps: WebGLRenderTarget[] = [];
    private readonly materials: MeshStandardMaterial[] = [];
    private readonly layers: ICoverLayer[] = [];
    private lastFacing = Number.NaN;
    private lastHalfView = Number.NaN;

    static async create(
        kinds: readonly GroundCoverKind[],
        context: IWorldContext,
        camera: Camera,
        center: Vector3Tuple,
        surface: IGroundSurface,
        groundCover: IThemeGroundCover,
        tier: IWorldTierValues,
        seed: number
    ): Promise<GroundCoverField> {
        const field = new GroundCoverField(context, camera, center);
        const fieldUniforms = GroundCoverField.fieldUniforms(surface, seed);
        const sharedUniforms = {
            cameraGround: field.cameraGround,
            windSway: { value: WIND.sway * groundCover.windStrength },
            windFlutter: { value: WIND.flutter * groundCover.windStrength },
            windStrength: { value: groundCover.windStrength },
            ...fieldUniforms,
        };

        const coverTexture = surface.landMap.createCoverTexture();
        const bakeUniforms = {
            ...fieldUniforms,
            ...GroundCoverField.bakeUniforms(surface, coverTexture),
        };

        try {
            for (const kind of kinds) {
                if (!kind.growsIn(groundCover)) continue;
                const cellSpacing = kind.cellSpacing * tier.groundCoverSpacing;
                const kindUniforms = kind.uniforms(context, groundCover, surface);
                const coverMap = await GroundCoverField.bakeCoverMap(
                    context.renderer,
                    kind,
                    {
                        ...bakeUniforms,
                        ...GroundCoverField.affinityUniforms(kind.affinityOf(groundCover)),
                        ...kindUniforms,
                    },
                    fieldUniforms.coverMapSpan.value
                );
                field.coverMaps.push(coverMap);
                const growth = await GroundCoverField.bakeGrowthGrid(
                    context.renderer,
                    coverMap,
                    cellSpacing,
                    fieldUniforms.coverMapOrigin.value,
                    fieldUniforms.coverMapSpan.value
                );
                field.addKind(kind, tier, cellSpacing, growth, {
                    ...sharedUniforms,
                    ...kindUniforms,
                    coverMap: { value: coverMap.texture },
                });
                if (kind.paintsFloor) surface.coverFloor.coverMap.value = coverMap.texture;
            }
        } catch (error) {
            field.dispose();
            throw error;
        } finally {
            coverTexture.dispose();
        }
        return field;
    }

    private constructor(context: IWorldContext, camera: Camera, center: Vector3Tuple) {
        this.camera = camera;
        this.context = context;
        this.sceneObject.position.set(center[0], 0, center[2]);
        freezeTransform(this.sceneObject);
        this.cameraGround = { value: new Vector2() };
    }

    syncToCamera(): void {
        const cameraElements = this.camera.matrixWorld.elements;
        const groundX = cameraElements[12] - this.sceneObject.position.x;
        const groundZ = cameraElements[14] - this.sceneObject.position.z;
        this.cameraGround.value.set(groundX, groundZ);

        const facing = Math.atan2(-cameraElements[10], -cameraElements[8]);
        const projection = this.camera.projectionMatrix.elements;
        const pitchSine = Math.min(Math.abs(cameraElements[9]), 1);
        const nearestAhead = Math.sqrt(1 - pitchSine * pitchSine) - pitchSine / projection[5];
        const halfView = nearestAhead > 0 ? Math.atan(1 / (projection[0] * nearestAhead)) : Math.PI;
        const viewChanged = facing !== this.lastFacing || halfView !== this.lastHalfView;
        this.lastFacing = facing;
        this.lastHalfView = halfView;
        const layers = this.layers;
        for (let layerIndex = 0; layerIndex < layers.length; layerIndex += 1) {
            const layer = layers[layerIndex];
            const sectors = layer.sectors;
            const cellX = Math.floor(groundX / layer.cellSpacing);
            const cellZ = Math.floor(groundZ / layer.cellSpacing);
            const moved = cellX !== layer.cellOrigin.x || cellZ !== layer.cellOrigin.y;
            if (!moved && !viewChanged) continue;
            if (moved) GroundCoverField.moveGrid(layer, cellX, cellZ);

            for (let sectorIndex = 0; sectorIndex < sectors.length; sectorIndex += 1) {
                const sector = sectors[sectorIndex];
                if (moved) sector.needsCompaction = true;
                if (
                    sector.reach !== null &&
                    Math.abs(shortestAngleBetween(facing, sector.facing)) > halfView + sector.reach
                ) {
                    sector.mesh.visible = false;
                    continue;
                }
                if (sector.needsCompaction) GroundCoverField.compactSector(layer, sector);
                sector.mesh.visible = sector.mesh.geometry.instanceCount > 0;
            }
        }
    }

    dispose(): void {
        for (const { sectors } of this.layers)
            for (const { mesh } of sectors) mesh.geometry.dispose();
        for (const material of this.materials) this.context.materialLibrary.release(material);
        for (const coverMap of this.coverMaps) coverMap.dispose();

        this.layers.length = 0;
        this.materials.length = 0;
        this.coverMaps.length = 0;
        this.sceneObject.clear();
    }

    private addKind(
        kind: GroundCoverKind,
        tier: IWorldTierValues,
        cellSpacing: number,
        growth: IGrowthGrid,
        uniforms: Record<string, IUniform>
    ): void {
        const layout = kind.layoutAt(tier.groundCoverReach);
        let radius = 0;
        for (const band of layout.bands)
            radius = Math.max(radius, GroundCoverField.cellReach(band.outerRadius, cellSpacing));
        const layer: ICoverLayer = {
            cellSpacing,
            cellOrigin: new Vector2(Number.NaN, Number.NaN),
            growth,
            radius,
            columns: new Int32Array(2 * radius + 1),
            rows: new Int32Array(2 * radius + 1),
            sectors: [],
        };

        const material = kind.createMaterial(this.context.materialLibrary, {
            ...uniforms,
            ...layout.uniforms,
            cellSpacing: { value: cellSpacing },
            coverCellOrigin: { value: layer.cellOrigin },
        });
        this.materials.push(material);
        this.layers.push(layer);

        const steadyRadius =
            (GROUND_COVER.sectorCellMargin * cellSpacing) /
            Math.sin(Math.PI / GROUND_COVER.sectorCount);
        for (const band of layout.bands) {
            const ranges: [number, number][] =
                band.innerRadius > 0 || steadyRadius >= band.outerRadius
                    ? [[band.innerRadius, band.outerRadius]]
                    : [
                          [0, steadyRadius],
                          [steadyRadius, band.outerRadius],
                      ];
            this.addBand(kind, band, ranges, layer, material);
        }
    }

    private addBand(
        kind: GroundCoverKind,
        band: ICoverBand,
        ranges: readonly [number, number][],
        layer: ICoverLayer,
        material: MeshStandardMaterial
    ): void {
        const { cellSpacing } = layer;
        const cluster = kind.buildCluster(band);
        const attributes = cluster.attributes.map(
            ([name, values, itemSize]): [string, BufferAttribute] => [
                name,
                new BufferAttribute(values, itemSize),
            ]
        );
        const index = new BufferAttribute(cluster.indices, 1);

        const sectorHalfSpan = Math.PI / GROUND_COVER.sectorCount;

        for (const [innerRadius, outerRadius] of ranges) {
            const reach =
                innerRadius > 0
                    ? sectorHalfSpan +
                      Math.asin(
                          Math.min(1, (GROUND_COVER.sectorCellMargin * cellSpacing) / innerRadius)
                      )
                    : null;

            GroundCoverField.collectSectorCells(innerRadius, outerRadius, cellSpacing).forEach(
                (cellList, sector) => {
                    if (cellList.length === 0) return;

                    const cells = new Float32Array(cellList);
                    const capacity = cells.length / 2;
                    const drawnCells = new InstancedBufferAttribute(
                        new Float32Array(cells.length),
                        2
                    );
                    drawnCells.setUsage(DynamicDrawUsage);
                    const geometry = new InstancedBufferGeometry();
                    for (const [name, attribute] of attributes)
                        geometry.setAttribute(name, attribute);
                    geometry.setAttribute("cellOffset", drawnCells);
                    geometry.setAttribute(
                        "bandRange",
                        new InstancedBufferAttribute(
                            new Float32Array([innerRadius, outerRadius]),
                            2,
                            false,
                            capacity
                        )
                    );
                    geometry.setIndex(index);
                    geometry.instanceCount = 0;

                    const mesh = new Mesh(geometry, material);
                    mesh.frustumCulled = false;
                    mesh.castShadow = false;
                    mesh.receiveShadow = true;
                    mesh.visible = false;
                    this.sceneObject.add(mesh);
                    freezeTransform(mesh);

                    layer.sectors.push({
                        mesh,
                        cells,
                        drawnCells,
                        facing: GroundCoverField.sectorFacing(sector),
                        reach,
                        needsCompaction: true,
                    });
                }
            );
        }
    }
}

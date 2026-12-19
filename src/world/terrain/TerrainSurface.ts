import { store } from "@/store/store";
import { worldTierOf } from "@/store/settingsSlice";
import { addStaticColliderSteps, createStaticBody } from "@/systems/physics/RapierWorld";
import type { RigidBody } from "@dimforge/rapier3d-compat";
import {
    BufferAttribute,
    BufferGeometry,
    CanvasTexture,
    Color,
    type DataTexture,
    Mesh,
    MeshStandardMaterial,
    Vector2,
    Vector3,
    Vector4,
    type IUniform,
    type Vector3Tuple,
} from "three";
import type {
    IGroundSurface,
    IShaderPatch,
    IWorldContext,
    IWorldEntity,
    SurfaceKind,
} from "@/types/world";
import type { ITerrainProfile, IThemeGroundCover } from "@/types/themes";
import type {
    IRefinement,
    IWallRunEdge,
    SmoothTerrainField,
} from "@/world/terrain/landMap/TerrainGrid";
import type { LandMap } from "@/world/terrain/landMap/LandMap";
import type { AssetLibrary } from "@/world/assets/AssetLibrary";
import type { ITriangleMesh, StaticCollider } from "@/types/physics";
import {
    FOREST_FLOOR,
    GROUND_DEPTH_SHADE,
    GROUND_SURFACE,
    GROUND_SURFACES,
    TERRAIN,
    STYLE,
    TERRAIN_DETAIL,
    metresToUnits,
    WATER_CHANNEL,
} from "@/constants/world";
import { SURFACE_FIELD, SURFACE_KINDS } from "@/constants/placement";
import { clamp, keysOf, requireAbove, smoothstep } from "@/lib/helpers";
import { STEEPEST_WALKABLE_ANGLE } from "@/constants/player";
import { freezeTransform, gridQuadIndices, releaseCpuCopyOnUpload } from "@/lib/meshes";
import { groundMaterialUniforms, pitLightUniforms } from "@/world/terrain/TerrainMaterials";
import { TERRAIN_BLEND_STAGES } from "@/shaders/terrain";

const VERTEX_FIELD = { surface: 0, trailDistance: 1, carveStrength: 2, waterDepth: 3, forest: 4 };
const VERTEX_FIELDS: SmoothTerrainField[] = keysOf(VERTEX_FIELD);
const STRATA_HASH_SCALE = 127.1;
const STRATA_HASH_GAIN = 43758.5453;

interface IIslandGeometry extends ITriangleMesh {
    geometry: BufferGeometry;
    pointIndices: Int32Array;
    coarseVertexCount: number;
    finePitDepths: Float32Array;
}

interface IRefinedCells {
    positions: Float32Array;
    pitDepths: Float32Array;
    pointIndices: Int32Array;
    indices: Uint32Array;
    stitchedCells: Uint8Array;
}

interface IStrataBands {
    bandHeight: number;
    warpHeight: number;
    warpScaleX: number;
    warpScaleZ: number;
    spread: number;
}

interface ITintOverride {
    red: number;
    green: number;
    blue: number;
    strength: number;
}

export class TerrainSurface implements IWorldEntity {
    private static readonly VERTEX_VALUES = new Float32Array(VERTEX_FIELDS.length);

    private static readonly shoreWetnessAt = (waterDepth: number): number =>
        1 - smoothstep(0, WATER_CHANNEL.shoreWetBand, -waterDepth);

    private static nestingShadeAt(
        landMap: LandMap,
        pointIndex: number,
        carveStrength: number
    ): number {
        if (carveStrength <= 0 || landMap.valueAtPoint("corridorFlag", pointIndex) === 1) return 1;

        const depthShade = Math.max(
            1 -
                landMap.valueAtPoint("nestingDepth", pointIndex) *
                    GROUND_DEPTH_SHADE.depthShadeStep,
            GROUND_DEPTH_SHADE.minimumDepthShade
        );

        return 1 - (1 - depthShade) * carveStrength;
    }

    private static readVertexFields(
        landMap: LandMap,
        pointIndex: number,
        isFine: boolean,
        localX: number,
        localZ: number
    ): void {
        if (isFine) {
            landMap.fieldsAt(VERTEX_FIELDS, localX, localZ, TerrainSurface.VERTEX_VALUES);
            return;
        }
        for (let slot = 0; slot < VERTEX_FIELDS.length; slot += 1)
            TerrainSurface.VERTEX_VALUES[slot] = landMap.valueAtPoint(
                VERTEX_FIELDS[slot],
                pointIndex
            );
    }

    private static paintsRock(kind: SurfaceKind | null): boolean {
        return kind !== null && SURFACE_KINDS[kind].material === "rock";
    }

    private static composeOverride(override: ITintOverride, color: Color, ratio: number): void {
        if (ratio <= 0) return;

        if (override.strength <= 0) {
            override.red = color.r;
            override.green = color.g;
            override.blue = color.b;
            override.strength = ratio;

            return;
        }

        override.red += (color.r - override.red) * ratio;
        override.green += (color.g - override.green) * ratio;
        override.blue += (color.b - override.blue) * ratio;
        override.strength += (1 - override.strength) * ratio;
    }

    private static buildRefinedCells(
        landMap: LandMap,
        refinement: IRefinement,
        vertexIndexByPoint: Int32Array,
        firstVertex: number
    ): IRefinedCells {
        const { factor, cells, slotOfCell, heights, pitDepths, flips } = refinement;
        const { pointsPerSide, cellsPerSide, cellSize, originX, originZ } = landMap;
        const verticesPerSide = factor + 1;
        const fineSide = cellsPerSide * factor + 1;
        const stitchedCells = new Uint8Array(cellsPerSide * cellsPerSide);
        const stitched: number[] = [];
        const neighborOffsets = [-1, 1, -cellsPerSide, cellsPerSide];
        for (const cell of cells)
            for (const offset of neighborOffsets) {
                const neighbor = cell + offset;
                if (slotOfCell[neighbor] < 0 && stitchedCells[neighbor] === 0) {
                    stitchedCells[neighbor] = 1;
                    stitched.push(neighbor);
                }
            }

        const edgeVertices = factor - 1;
        const vertexLimit =
            cells.length * (verticesPerSide * verticesPerSide - 4) + stitched.length;
        const positions = new Float32Array(vertexLimit * 3);
        const fineDepths = new Float32Array(vertexLimit);
        const nearestPoints = new Int32Array(vertexLimit);
        const indices = new Uint32Array(
            cells.length * factor * factor * 6 + stitched.length * (4 + 4 * edgeVertices) * 3
        );
        const vertexByKey = new Map<number, number>();
        let vertexCount = 0;
        let indexCount = 0;
        const addVertex = (x: number, y: number, z: number, depth: number, point: number) => {
            positions[vertexCount * 3] = x;
            positions[vertexCount * 3 + 1] = y;
            positions[vertexCount * 3 + 2] = z;
            fineDepths[vertexCount] = depth;
            nearestPoints[vertexCount] = point;
            vertexCount += 1;

            return firstVertex + vertexCount - 1;
        };

        for (let slot = 0; slot < cells.length; slot += 1) {
            const cell = cells[slot];
            const column = cell % cellsPerSide;
            const row = (cell - column) / cellsPerSide;
            const vertexAt = (down: number, across: number): number => {
                if ((down === 0 || down === factor) && (across === 0 || across === factor))
                    return vertexIndexByPoint[
                        (row + down / factor) * pointsPerSide + column + across / factor
                    ];

                const key = (row * factor + down) * fineSide + column * factor + across;
                const known = vertexByKey.get(key);
                if (known !== undefined) return known;

                const source =
                    slot * verticesPerSide * verticesPerSide + down * verticesPerSide + across;
                const vertex = addVertex(
                    originX + (column + across / factor) * cellSize,
                    heights[source],
                    originZ + (row + down / factor) * cellSize,
                    pitDepths[source],
                    (row + Math.round(down / factor)) * pointsPerSide +
                        column +
                        Math.round(across / factor)
                );
                vertexByKey.set(key, vertex);

                return vertex;
            };
            const flipBase = slot * factor * factor;
            const part = gridQuadIndices(
                factor,
                factor,
                vertexAt,
                () => true,
                (down, across) => flips[flipBase + down * factor + across] === 1
            );
            indices.set(part, indexCount);
            indexCount += part.length;
        }

        const ring: number[] = [];
        const pushEdge = (
            isRefined: boolean,
            fineRow: number,
            fineColumn: number,
            rowStep: number,
            columnStep: number
        ) => {
            if (!isRefined) return;
            for (let step = 1; step <= edgeVertices; step += 1) {
                const key = (fineRow + rowStep * step) * fineSide + fineColumn + columnStep * step;
                ring.push(vertexByKey.get(key)!);
            }
        };
        for (const cell of stitched) {
            const column = cell % cellsPerSide;
            const row = (cell - column) / cellsPerSide;
            const nearLeft = row * pointsPerSide + column;
            const farLeft = nearLeft + pointsPerSide;
            const fineRow = row * factor;
            const fineColumn = column * factor;
            ring.length = 0;
            ring.push(vertexIndexByPoint[nearLeft]);
            pushEdge(slotOfCell[cell - 1] >= 0, fineRow, fineColumn, 1, 0);
            ring.push(vertexIndexByPoint[farLeft]);
            pushEdge(slotOfCell[cell + cellsPerSide] >= 0, fineRow + factor, fineColumn, 0, 1);
            ring.push(vertexIndexByPoint[farLeft + 1]);
            pushEdge(slotOfCell[cell + 1] >= 0, fineRow + factor, fineColumn + factor, -1, 0);
            ring.push(vertexIndexByPoint[nearLeft + 1]);
            pushEdge(slotOfCell[cell - cellsPerSide] >= 0, fineRow, fineColumn + factor, 0, -1);

            const centre = addVertex(
                originX + (column + 0.5) * cellSize,
                (landMap.valueAtPoint("elevation", farLeft) +
                    landMap.valueAtPoint("elevation", nearLeft + 1)) /
                    2,
                originZ + (row + 0.5) * cellSize,
                (landMap.valueAtPoint("pitDepth", farLeft) +
                    landMap.valueAtPoint("pitDepth", nearLeft + 1)) /
                    2,
                farLeft
            );
            for (let index = 0; index < ring.length; index += 1) {
                indices[indexCount] = centre;
                indices[indexCount + 1] = ring[index];
                indices[indexCount + 2] = ring[(index + 1) % ring.length];
                indexCount += 3;
            }
        }

        return {
            positions: positions.subarray(0, vertexCount * 3),
            pitDepths: fineDepths.subarray(0, vertexCount),
            pointIndices: nearestPoints.subarray(0, vertexCount),
            indices: indices.subarray(0, indexCount),
            stitchedCells,
        };
    }

    private static withoutWallRunFaces(
        landMap: LandMap,
        island: ITriangleMesh,
        edges: readonly IWallRunEdge[]
    ): Uint32Array {
        const { positions, indices } = island;
        const margin = landMap.cellSize * TERRAIN.wallRunBandCells;
        requireAbove(
            "wall run face angle",
            Math.acos(TERRAIN.wallRunSteepNormalY),
            STEEPEST_WALKABLE_ANGLE
        );
        const steepSquared = TERRAIN.wallRunSteepNormalY * TERRAIN.wallRunSteepNormalY;
        const kept = new Uint32Array(indices.length);
        let keptCount = 0;
        for (let corner = 0; corner < indices.length; corner += 3) {
            const a = indices[corner] * 3;
            const b = indices[corner + 1] * 3;
            const c = indices[corner + 2] * 3;
            const edgeAX = positions[b] - positions[a];
            const edgeAY = positions[b + 1] - positions[a + 1];
            const edgeAZ = positions[b + 2] - positions[a + 2];
            const edgeBX = positions[c] - positions[a];
            const edgeBY = positions[c + 1] - positions[a + 1];
            const edgeBZ = positions[c + 2] - positions[a + 2];
            const normalX = edgeAY * edgeBZ - edgeAZ * edgeBY;
            const normalY = edgeAZ * edgeBX - edgeAX * edgeBZ;
            const normalZ = edgeAX * edgeBY - edgeAY * edgeBX;
            let isWallRunFace = false;
            if (
                normalY * normalY <
                steepSquared * (normalX * normalX + normalY * normalY + normalZ * normalZ)
            ) {
                const x = (positions[a] + positions[b] + positions[c]) / 3;
                const z = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3;
                for (const { stamp, alongMin, alongMax } of edges) {
                    const offsetX = x - stamp.centerX;
                    const offsetZ = z - stamp.centerZ;
                    if (
                        Math.abs(offsetX) > stamp.extentX + margin ||
                        Math.abs(offsetZ) > stamp.extentZ + margin
                    )
                        continue;
                    const across = offsetX * stamp.cosine - offsetZ * stamp.sine;
                    const along = offsetX * stamp.sine + offsetZ * stamp.cosine;
                    if (across * stamp.faceSide <= 0 || along < alongMin || along > alongMax)
                        continue;
                    const distance = stamp.outline.distanceAt(x, z);
                    if (distance < -margin || distance > stamp.faceWidth + margin) continue;
                    isWallRunFace = true;
                    break;
                }
            }
            if (!isWallRunFace) {
                kept[keptCount++] = indices[corner];
                kept[keptCount++] = indices[corner + 1];
                kept[keptCount++] = indices[corner + 2];
            }
        }
        return kept.subarray(0, keptCount);
    }

    private static wallRunCurtain(landMap: LandMap, edges: readonly IWallRunEdge[]): ITriangleMesh {
        const bottom = landMap.pits.reduce((lowest, pit) => Math.min(lowest, pit.bottom), Infinity);
        let pointCount = 0;
        for (const { points } of edges) pointCount += points.length / 2;
        const positions = new Float32Array(pointCount * 6);
        const indices = new Uint32Array((pointCount - edges.length) * 6);
        let positionOffset = 0;
        let indexOffset = 0;
        for (const { stamp, points } of edges) {
            const top = stamp.elevation + stamp.crown;
            const firstVertex = positionOffset / 3;
            for (let point = 0; point < points.length; point += 2) {
                positions[positionOffset++] = points[point];
                positions[positionOffset++] = bottom;
                positions[positionOffset++] = points[point + 1];
                positions[positionOffset++] = points[point];
                positions[positionOffset++] = top;
                positions[positionOffset++] = points[point + 1];
            }
            const isFacingForward = stamp.faceSide > 0;
            for (let vertex = firstVertex; vertex < firstVertex + points.length - 2; vertex += 2) {
                indices[indexOffset++] = vertex;
                indices[indexOffset++] = isFacingForward ? vertex + 1 : vertex + 2;
                indices[indexOffset++] = isFacingForward ? vertex + 2 : vertex + 1;
                indices[indexOffset++] = vertex + 1;
                indices[indexOffset++] = isFacingForward ? vertex + 3 : vertex + 2;
                indices[indexOffset++] = isFacingForward ? vertex + 2 : vertex + 3;
            }
        }
        return { positions, indices };
    }

    private static buildIslandGeometry(landMap: LandMap): IIslandGeometry {
        const pointsPerSide = landMap.pointsPerSide;
        const vertexIndexByPoint = new Int32Array(pointsPerSide * pointsPerSide);
        let vertexCount = 0;
        for (let pointIndex = 0; pointIndex < vertexIndexByPoint.length; pointIndex += 1)
            vertexIndexByPoint[pointIndex] = landMap.hasGroundAtPoint(pointIndex)
                ? vertexCount++
                : -1;

        const coarsePositions = new Float32Array(vertexCount * 3);
        const coarsePointIndices = new Int32Array(vertexCount);
        for (let row = 0; row < pointsPerSide; row += 1) {
            const localZ = landMap.originZ + row * landMap.cellSize;
            for (let column = 0; column < pointsPerSide; column += 1) {
                const pointIndex = row * pointsPerSide + column;
                const vertex = vertexIndexByPoint[pointIndex];
                if (vertex < 0) continue;
                const offset = vertex * 3;
                coarsePointIndices[vertex] = pointIndex;
                coarsePositions[offset] = landMap.originX + column * landMap.cellSize;
                coarsePositions[offset + 1] = landMap.valueAtPoint("elevation", pointIndex);
                coarsePositions[offset + 2] = localZ;
            }
        }

        const refinement = landMap.refinement;
        const refined = refinement
            ? TerrainSurface.buildRefinedCells(landMap, refinement, vertexIndexByPoint, vertexCount)
            : null;
        const coarseIndices = gridQuadIndices(
            pointsPerSide - 1,
            pointsPerSide - 1,
            (row, column) => vertexIndexByPoint[row * pointsPerSide + column],
            (nearLeft, nearRight, farLeft, farRight) => {
                if (nearLeft < 0 || nearRight < 0 || farLeft < 0 || farRight < 0) return false;
                if (!refinement || !refined) return true;

                const point = coarsePointIndices[nearLeft];
                const column = point % pointsPerSide;
                const cell = ((point - column) / pointsPerSide) * landMap.cellsPerSide + column;

                return refinement.slotOfCell[cell] < 0 && refined.stitchedCells[cell] === 0;
            }
        );

        const positions = new Float32Array(
            coarsePositions.length + (refined?.positions.length ?? 0)
        );
        positions.set(coarsePositions);
        const pointIndices = new Int32Array(vertexCount + (refined?.pointIndices.length ?? 0));
        pointIndices.set(coarsePointIndices);
        const indices = new Uint32Array(coarseIndices.length + (refined?.indices.length ?? 0));
        indices.set(coarseIndices);
        if (refined) {
            positions.set(refined.positions, coarsePositions.length);
            pointIndices.set(refined.pointIndices, vertexCount);
            indices.set(refined.indices, coarseIndices.length);
        }
        const geometry = new BufferGeometry();

        geometry.setAttribute("position", new BufferAttribute(positions, 3));
        geometry.setIndex(new BufferAttribute(indices, 1));

        return {
            geometry,
            positions,
            indices,
            pointIndices,
            coarseVertexCount: vertexCount,
            finePitDepths: refined?.pitDepths ?? new Float32Array(0),
        };
    }

    private static buildCavities(landMap: LandMap): Float32Array {
        const { pointsPerSide: width, cellSize } = landMap;
        const cavities = new Float32Array(width * width);
        let above = new Float32Array(width);
        let current = new Float32Array(width);
        let below = new Float32Array(width);
        const readRow = (row: number, target: Float32Array): void => {
            const start = row * width;
            for (let x = 0; x < width; x += 1)
                target[x] = landMap.valueAtPoint("elevation", start + x);
        };
        readRow(0, current);
        above.set(current);
        for (let row = 0; row < width; row += 1) {
            if (row + 1 < width) readRow(row + 1, below);
            else below.set(current);
            const start = row * width;
            for (let x = 0; x < width; x += 1) {
                const left = current[x === 0 ? x : x - 1];
                const right = current[x + 1 === width ? x : x + 1];
                const mean = (left + right + above[x] + below[x]) * 0.25;
                const cavity = (mean - current[x]) / cellSize;
                cavities[start + x] = Number.isFinite(cavity) ? cavity : 0;
            }
            const spare = above;
            above = current;
            current = below;
            below = spare;
        }
        return cavities;
    }

    private static strataShiftAt(
        strata: IStrataBands,
        height: number,
        localX: number,
        localZ: number
    ): number {
        const warp =
            (Math.sin(localX * strata.warpScaleX) + Math.cos(localZ * strata.warpScaleZ)) *
            strata.warpHeight;
        const hashed =
            Math.sin(Math.floor((height + warp) / strata.bandHeight) * STRATA_HASH_SCALE) *
            STRATA_HASH_GAIN;
        return (hashed - Math.floor(hashed) - 0.5) * 2 * strata.spread;
    }

    private static paintGroundOverrides(
        geometry: BufferGeometry,
        landMap: LandMap,
        island: IIslandGeometry,
        profile: ITerrainProfile,
        rock: Color
    ): void {
        const { pointIndices, coarseVertexCount, finePitDepths } = island;
        const positions = geometry.getAttribute("position");
        const normals = geometry.getAttribute("normal");
        const positionArray = positions.array as Float32Array;
        const normalArray = normals.array as Float32Array;
        const vertexCount = positions.count;
        const colors = new Float32Array(vertexCount * 3);
        const groundBlends = new Float32Array(vertexCount * 4);
        const forestCovers = new Float32Array(vertexCount);
        const groundCavities = new Float32Array(vertexCount);
        const pitDepths = new Float32Array(vertexCount);
        const wildTop = TERRAIN.pathLevel + profile.grasslandHeight;
        const mountainSpan = Math.max(profile.mountainHeight, 1);
        const peak = new Color(profile.peakColor);
        const strataRow = TERRAIN_DETAIL.strata;
        const strata: IStrataBands = {
            bandHeight: metresToUnits(
                strataRow.bandMetres[worldTierOf(store.getState().settings.values).lookTier]
            ),
            warpHeight: metresToUnits(strataRow.warpMetres),
            warpScaleX: 1 / metresToUnits(strataRow.warpWavelengths[0]),
            warpScaleZ: 1 / metresToUnits(strataRow.warpWavelengths[1]),
            spread: strataRow.lightnessSpread,
        };
        const override: ITintOverride = { red: 0, green: 0, blue: 0, strength: 0 };
        const pointCavities = TerrainSurface.buildCavities(landMap);

        for (let index = 0; index < vertexCount; index += 1) {
            const offset = index * 3;
            const blendOffset = index * 4;
            const pointIndex = pointIndices[index];
            const isFine = index >= coarseVertexCount;
            const localX = positionArray[offset];
            const localZ = positionArray[offset + 2];

            TerrainSurface.readVertexFields(landMap, pointIndex, isFine, localX, localZ);

            const heightRatio = clamp((positionArray[offset + 1] - wildTop) / mountainSpan, 0, 1);
            const slope = 1 - Math.abs(normalArray[offset + 1]);
            const pitDepth = isFine
                ? finePitDepths[index - coarseVertexCount]
                : landMap.valueAtPoint("pitDepth", pointIndex);

            override.red = rock.r;
            override.green = rock.g;
            override.blue = rock.b;
            override.strength = 0;
            TerrainSurface.composeOverride(
                override,
                peak,
                Math.pow(heightRatio, TERRAIN.peakColorSharpness)
            );
            TerrainSurface.composeOverride(
                override,
                rock,
                Math.max(
                    smoothstep(TERRAIN_DETAIL.rockSlopeStart, TERRAIN_DETAIL.rockSlopeEnd, slope),
                    TerrainSurface.paintsRock(landMap.surfaceKindAtPoint(pointIndex))
                        ? TerrainSurface.VERTEX_VALUES[VERTEX_FIELD.surface]
                        : 0,
                    smoothstep(0, landMap.cellSize, pitDepth)
                )
            );

            const strataGain =
                override.strength === 0
                    ? 1
                    : 1 +
                      TerrainSurface.strataShiftAt(
                          strata,
                          positionArray[offset + 1],
                          localX,
                          localZ
                      ) *
                          override.strength;
            colors[offset] = override.red * strataGain;
            colors[offset + 1] = override.green * strataGain;
            colors[offset + 2] = override.blue * strataGain;
            groundBlends[blendOffset] = TerrainSurface.VERTEX_VALUES[VERTEX_FIELD.trailDistance];
            groundBlends[blendOffset + 1] = override.strength;
            groundBlends[blendOffset + 2] =
                (1 - slope * profile.slopeShade) *
                TerrainSurface.nestingShadeAt(
                    landMap,
                    pointIndex,
                    TerrainSurface.VERTEX_VALUES[VERTEX_FIELD.carveStrength]
                );
            groundBlends[blendOffset + 3] = TerrainSurface.shoreWetnessAt(
                TerrainSurface.VERTEX_VALUES[VERTEX_FIELD.waterDepth]
            );
            forestCovers[index] = TerrainSurface.VERTEX_VALUES[VERTEX_FIELD.forest];
            groundCavities[index] = isFine
                ? landMap.interpolate(pointCavities, localX, localZ)
                : pointCavities[pointIndex];
            pitDepths[index] = pitDepth;
        }

        geometry.setAttribute("color", new BufferAttribute(colors, 3));
        geometry.setAttribute("groundBlend", new BufferAttribute(groundBlends, 4));
        geometry.setAttribute("forestCover", new BufferAttribute(forestCovers, 1));
        geometry.setAttribute("groundCavity", new BufferAttribute(groundCavities, 1));
        geometry.setAttribute("pitDepth", new BufferAttribute(pitDepths, 1));
    }

    private static tileScale({ tileMetres }: { tileMetres: number }): number {
        return 1 / metresToUnits(tileMetres);
    }

    private static groundSurfaceUniforms(assetLibrary: AssetLibrary): Record<string, IUniform> {
        const { grass, soil, litter } = GROUND_SURFACES;

        return {
            groundSurfaceGrass: { value: assetLibrary.getGroundSurface("grass") },
            groundSurfaceSoil: { value: assetLibrary.getGroundSurface("soil") },
            groundSurfaceLitter: { value: assetLibrary.getGroundSurface("litter") },
            groundSurfaceScales: {
                value: new Vector3(
                    TerrainSurface.tileScale(grass),
                    TerrainSurface.tileScale(soil),
                    TerrainSurface.tileScale(litter)
                ),
            },
            groundSurfaceDetail: { value: new Vector3(grass.detail, soil.detail, litter.detail) },
            groundSurfaceSecondScale: { value: GROUND_SURFACE.secondScale },
            groundSurfaceBlendBand: { value: new Vector2(...GROUND_SURFACE.blendBand) },
            groundSurfaceBumpDepth: { value: GROUND_SURFACE.bumpDepth },
        };
    }

    private static groundBlendPatch(
        { groundSplat, groundDetail, materials, landMap, coverFloor, pitTexture }: IGroundSurface,
        { forestFloor }: IThemeGroundCover,
        assetLibrary: AssetLibrary
    ): IShaderPatch {
        const blendUniforms: Record<string, IUniform> = {
            ...groundMaterialUniforms(groundSplat, groundDetail, materials),
            ...TerrainSurface.groundSurfaceUniforms(assetLibrary),
            wetRiverbedColor: {
                value: materials.grit
                    .clone()
                    .lerp(materials.mud, WATER_CHANNEL.wetRiverbedMudShare)
                    .multiplyScalar(WATER_CHANNEL.shoreWetShade),
            },
            litterColor: { value: new Color(forestFloor?.litterColor ?? 0) },
            mossColor: { value: new Color(forestFloor?.mossColor ?? 0) },
            forestFloorStrength: { value: forestFloor?.strength ?? 0 },
            grassCoverMap: coverFloor.coverMap,
            grassCoverOrigin: { value: new Vector2(landMap.originX, landMap.originZ) },
            grassCoverSpan: { value: landMap.fieldSpan },
            ...coverFloor.meadow,
            ...pitLightUniforms(landMap, pitTexture),
            mossTileScale: { value: 1 / FOREST_FLOOR.mossTileSpan },
            mossBand: { value: new Vector2(...FOREST_FLOOR.mossBand) },
        };

        return {
            uniforms: blendUniforms,
            ...TERRAIN_BLEND_STAGES,
        };
    }

    readonly sceneObject: Mesh;

    private readonly context: IWorldContext;
    private readonly geometry: BufferGeometry;
    private readonly material: MeshStandardMaterial;
    private readonly groundSplat: CanvasTexture;
    private readonly groundDetail: CanvasTexture;
    private readonly terrainFieldTexture: DataTexture;
    private readonly pitTexture: DataTexture;
    private readonly rigidBody: RigidBody;
    private pendingColliders: StaticCollider[];

    constructor(
        context: IWorldContext,
        center: Vector3Tuple,
        surface: IGroundSurface,
        groundCover: IThemeGroundCover
    ) {
        const {
            landMap,
            fieldTexture: terrainFieldTexture,
            pitTexture,
            groundSplat,
            groundDetail,
        } = surface;
        this.context = context;
        this.terrainFieldTexture = terrainFieldTexture;
        this.pitTexture = pitTexture;
        this.groundSplat = groundSplat;
        this.groundDetail = groundDetail;

        const profile = context.environment.terrain;
        const island = TerrainSurface.buildIslandGeometry(landMap);

        island.geometry.computeVertexNormals();
        TerrainSurface.paintGroundOverrides(
            island.geometry,
            landMap,
            island,
            profile,
            new Color(profile.rockColor)
        );
        this.geometry = island.geometry;

        this.material = context.materialLibrary.style(
            new MeshStandardMaterial({
                vertexColors: true,
                roughness: TERRAIN_DETAIL.surfaceRoughness,
                metalness: STYLE.metalness,
            }),
            "terrain-surface",
            {
                patches: [
                    TerrainSurface.groundBlendPatch(surface, groundCover, context.assetLibrary),
                ],
            }
        );

        context.materialLibrary.applyGround({
            rockColor: profile.rockColor,
            rockDetail: context.assetLibrary.getGroundSurface("rock"),
            rockTone: groundSplat,
            rockDetailScale: new Vector3(
                TerrainSurface.tileScale(GROUND_SURFACES.rock),
                GROUND_SURFACES.rock.detail,
                TERRAIN_DETAIL.rockProjectionBand[
                    worldTierOf(store.getState().settings.values).lookTier
                ]
            ),
            field: terrainFieldTexture,
            fieldFrame: new Vector4(
                landMap.originX + center[0],
                landMap.originZ + center[2],
                landMap.cellSize,
                landMap.pointsPerSide
            ),
            footFade: SURFACE_FIELD.footFade,
        });

        this.sceneObject = new Mesh(this.geometry, this.material);
        releaseCpuCopyOnUpload(this.geometry);
        this.sceneObject.position.set(center[0], 0, center[2]);
        this.sceneObject.receiveShadow = true;
        freezeTransform(this.sceneObject);

        const edges = landMap.wallRunEdges;
        const colliderIndices =
            edges.length > 0
                ? TerrainSurface.withoutWallRunFaces(landMap, island, edges)
                : island.indices;
        const colliders: StaticCollider[] =
            colliderIndices.length > 0
                ? [
                      {
                          kind: "trimesh",
                          fixesInternalEdges: true,
                          positions: island.positions,
                          indices: colliderIndices,
                          wallRunnable: false,
                      },
                  ]
                : [];
        if (edges.length > 0)
            colliders.push({
                kind: "trimesh",
                fixesInternalEdges: true,
                ...TerrainSurface.wallRunCurtain(landMap, edges),
                wallRunnable: true,
            });
        this.rigidBody = createStaticBody(context.physicsWorld, center);
        this.pendingColliders = colliders;
    }

    *attachColliders(): Generator<void> {
        const colliders = this.pendingColliders;
        this.pendingColliders = [];
        yield* addStaticColliderSteps(this.context.physicsWorld, this.rigidBody, colliders);
    }

    dispose(): void {
        this.context.physicsWorld.removeRigidBody(this.rigidBody);
        this.geometry.dispose();
        this.context.materialLibrary.release(this.material);
        this.context.materialLibrary.applyGround(null);
        this.groundSplat.dispose();
        this.groundDetail.dispose();
        this.terrainFieldTexture.dispose();
        this.pitTexture.dispose();
    }
}

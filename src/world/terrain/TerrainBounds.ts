import { createStaticColliders } from "@/systems/physics/RapierWorld";
import type { RigidBody } from "@dimforge/rapier3d-compat";
import { Object3D, type Vector3Tuple } from "three";
import type { IWorldContext, IWorldEntity } from "@/types/world";
import type { LandMap } from "@/world/terrain/landMap/LandMap";
import type { ITriangleMesh } from "@/types/physics";
import { BORDER_BARRIER } from "@/constants/world";
import { JUMP_CLIMB, PLAYER, WADING } from "@/constants/player";
import { clamp, lerp } from "@/lib/helpers";
import { freezeTransform } from "@/lib/meshes";
import type { EdgeOpening } from "@/world/terrain/TerrainBorder";

export class TerrainBounds implements IWorldEntity {
    private static readonly SEGMENT_EDGES_BY_CASE: readonly (readonly number[])[] = [
        [],
        [3, 0],
        [0, 1],
        [3, 1],
        [1, 2],
        [3, 0, 1, 2],
        [0, 2],
        [3, 2],
        [2, 3],
        [0, 2],
        [0, 1, 2, 3],
        [1, 2],
        [1, 3],
        [0, 1],
        [0, 3],
        [],
    ];

    private static readonly CORNER_STEPS: readonly (readonly [number, number])[] = [
        [0, 0],
        [0, 1],
        [1, 1],
        [1, 0],
    ];

    readonly sceneObject = new Object3D();
    private readonly rigidBody: RigidBody;

    constructor(
        private readonly context: IWorldContext,
        center: Vector3Tuple,
        landMap: LandMap,
        edgeOpenings: readonly EdgeOpening[]
    ) {
        const fence = TerrainBounds.buildFenceAlongWalkableLimit(
            landMap,
            edgeOpenings.filter(({ strip }) => strip.isGuarded)
        );
        this.rigidBody = createStaticColliders(
            context.physicsWorld,
            fence.positions.length > 0
                ? [{ kind: "trimesh", fixesInternalEdges: true, ...fence, wallRunnable: false }]
                : [],
            center
        );
        freezeTransform(this.sceneObject);
    }

    dispose(): void {
        this.context.physicsWorld.removeRigidBody(this.rigidBody);
    }

    private static buildMargins(
        landMap: LandMap,
        guardedEdgeOpenings: readonly EdgeOpening[]
    ): Float32Array {
        const { pointsPerSide, cellSize, originX, originZ, terrainBorder } = landMap;
        const margins = new Float32Array(pointsPerSide * pointsPerSide);
        const { stepRise } = JUMP_CLIMB;
        const maxMargin = guardedEdgeOpenings.length > 0 ? stepRise : Infinity;

        for (let row = 0; row < pointsPerSide; row += 1) {
            const localZ = originZ + row * cellSize;
            const rowStart = row * pointsPerSide;
            for (let column = 0; column < pointsPerSide; column += 1) {
                const index = rowStart + column;
                const localX = originX + column * cellSize;
                const footprintMargin =
                    terrainBorder.fenceReachAt(localX, localZ) -
                    landMap.valueAtPoint("footprintDistance", index);
                const waterMargin =
                    WADING.maxDepth -
                    landMap.valueAtPoint("waterDepth", index) +
                    PLAYER.radius * landMap.valueAtPoint("steepness", index);
                margins[index] = Math.min(footprintMargin, waterMargin, maxMargin);
            }
        }

        for (const opening of guardedEdgeOpenings) {
            TerrainBounds.applyOpeningMargin(landMap, opening, margins);
        }
        return margins;
    }

    private static applyOpeningMargin(
        { pointsPerSide, cellSize, originX, originZ }: LandMap,
        opening: EdgeOpening,
        margins: Float32Array
    ): void {
        const { centerX, centerZ } = opening.frame;
        const { extentX, extentZ } = opening;
        const lastPoint = pointsPerSide - 1;
        const firstColumn = Math.max(0, Math.floor((centerX - extentX - originX) / cellSize));
        const lastColumn = Math.min(lastPoint, Math.ceil((centerX + extentX - originX) / cellSize));
        const firstRow = Math.max(0, Math.floor((centerZ - extentZ - originZ) / cellSize));
        const lastRow = Math.min(lastPoint, Math.ceil((centerZ + extentZ - originZ) / cellSize));
        if (firstColumn > lastColumn || firstRow > lastRow) return;

        const { stepRise } = JUMP_CLIMB;
        const minimumMargin = stepRise - opening.dropHeight;
        for (let row = firstRow; row <= lastRow; row += 1) {
            const localZ = originZ + row * cellSize;
            const rowStart = row * pointsPerSide;
            for (let column = firstColumn; column <= lastColumn; column += 1) {
                const index = rowStart + column;
                if (margins[index] <= minimumMargin) continue;
                const localX = originX + column * cellSize;
                margins[index] = Math.min(
                    margins[index],
                    stepRise - opening.depthAt(localX, localZ)
                );
            }
        }
    }

    private static buildFenceAlongWalkableLimit(
        landMap: LandMap,
        guardedEdgeOpenings: readonly EdgeOpening[]
    ): ITriangleMesh {
        const { pointsPerSide, cellSize, originX, originZ } = landMap;
        const margins = TerrainBounds.buildMargins(landMap, guardedEdgeOpenings);
        const positionValues: number[] = [];
        const indexValues: number[] = [];
        const start: Vector3Tuple = [0, 0, 0];
        const end: Vector3Tuple = [0, 0, 0];
        const { sink, height } = BORDER_BARRIER;

        const edgeCrossing = (
            row: number,
            column: number,
            edge: number,
            target: Vector3Tuple
        ): void => {
            const [fromRow, fromColumn] = TerrainBounds.CORNER_STEPS[edge];
            const [toRow, toColumn] = TerrainBounds.CORNER_STEPS[(edge + 1) % 4];
            const fromIndex = (row + fromRow) * pointsPerSide + column + fromColumn;
            const toIndex = (row + toRow) * pointsPerSide + column + toColumn;
            const fromMargin = margins[fromIndex];
            const ratio = clamp(fromMargin / (fromMargin - margins[toIndex]), 0, 1);

            target[0] = originX + (column + lerp(fromColumn, toColumn, ratio)) * cellSize;
            target[1] = lerp(
                landMap.valueAtPoint("elevation", fromIndex),
                landMap.valueAtPoint("elevation", toIndex),
                ratio
            );
            target[2] = originZ + (row + lerp(fromRow, toRow, ratio)) * cellSize;
        };

        const addWall = (
            [startX, startY, startZ]: Vector3Tuple,
            [endX, endY, endZ]: Vector3Tuple
        ): void => {
            const firstVertex = positionValues.length / 3;
            positionValues.push(
                startX,
                startY - sink,
                startZ,
                endX,
                endY - sink,
                endZ,
                startX,
                startY + height,
                startZ,
                endX,
                endY + height,
                endZ
            );
            indexValues.push(
                firstVertex,
                firstVertex + 1,
                firstVertex + 2,
                firstVertex + 2,
                firstVertex + 1,
                firstVertex + 3
            );
        };

        const lastPoint = pointsPerSide - 1;
        for (let row = 0; row < lastPoint; row += 1) {
            const rowStart = row * pointsPerSide;
            for (let column = 0; column < lastPoint; column += 1) {
                const nearLeft = rowStart + column;
                const farLeft = nearLeft + pointsPerSide;
                const standingCase =
                    (margins[nearLeft] >= 0 ? 1 : 0) |
                    (margins[nearLeft + 1] >= 0 ? 2 : 0) |
                    (margins[farLeft + 1] >= 0 ? 4 : 0) |
                    (margins[farLeft] >= 0 ? 8 : 0);
                const edges = TerrainBounds.SEGMENT_EDGES_BY_CASE[standingCase];
                for (let pair = 0; pair < edges.length; pair += 2) {
                    edgeCrossing(row, column, edges[pair], start);
                    edgeCrossing(row, column, edges[pair + 1], end);
                    addWall(start, end);
                }
            }
        }

        return {
            positions: new Float32Array(positionValues),
            indices: new Uint32Array(indexValues),
        };
    }
}

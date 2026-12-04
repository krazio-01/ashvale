import { createStaticColliders } from "@/systems/physics/RapierWorld";
import type { RigidBody } from "@dimforge/rapier3d-compat";
import { Object3D, type Vector3Tuple } from "three";
import type { IWorldContext, IWorldEntity } from "@/types/world";
import type { LandMap } from "@/world/terrain/LandMap";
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

    private static buildFenceAlongWalkableLimit(
        landMap: LandMap,
        guardedEdgeOpenings: readonly EdgeOpening[]
    ): ITriangleMesh {
        const { pointsPerSide, cellSize, originX, originZ } = landMap;
        const margins = new Float32Array(pointsPerSide * pointsPerSide);

        for (let index = 0; index < margins.length; index += 1) {
            const localX = originX + (index % pointsPerSide) * cellSize;
            const localZ = originZ + Math.floor(index / pointsPerSide) * cellSize;
            const footprintMargin =
                landMap.terrainBorder.fenceReachAt(localX, localZ) -
                landMap.valueAtPoint("footprintDistance", index);
            const waterMargin =
                WADING.maxDepth -
                landMap.valueAtPoint("waterDepth", index) +
                PLAYER.radius * landMap.valueAtPoint("steepness", index);
            let margin = Math.min(footprintMargin, waterMargin);
            for (const opening of guardedEdgeOpenings)
                margin = Math.min(margin, JUMP_CLIMB.stepRise - opening.depthAt(localX, localZ));
            margins[index] = margin;
        }

        const positionValues: number[] = [];
        const indexValues: number[] = [];
        const edgeCrossing = (row: number, column: number, edge: number): Vector3Tuple => {
            const [fromRow, fromColumn] = TerrainBounds.CORNER_STEPS[edge];
            const [toRow, toColumn] = TerrainBounds.CORNER_STEPS[(edge + 1) % 4];
            const fromIndex = (row + fromRow) * pointsPerSide + column + fromColumn;
            const toIndex = (row + toRow) * pointsPerSide + column + toColumn;
            const ratio = clamp(margins[fromIndex] / (margins[fromIndex] - margins[toIndex]), 0, 1);

            return [
                originX + (column + lerp(fromColumn, toColumn, ratio)) * cellSize,
                lerp(
                    landMap.valueAtPoint("elevation", fromIndex),
                    landMap.valueAtPoint("elevation", toIndex),
                    ratio
                ),
                originZ + (row + lerp(fromRow, toRow, ratio)) * cellSize,
            ];
        };
        const addWall = (
            [startX, startY, startZ]: Vector3Tuple,
            [endX, endY, endZ]: Vector3Tuple
        ) => {
            const firstVertex = positionValues.length / 3;
            positionValues.push(
                startX,
                startY - BORDER_BARRIER.sink,
                startZ,
                endX,
                endY - BORDER_BARRIER.sink,
                endZ,
                startX,
                startY + BORDER_BARRIER.height,
                startZ,
                endX,
                endY + BORDER_BARRIER.height,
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

        for (let row = 0; row + 1 < pointsPerSide; row += 1) {
            for (let column = 0; column + 1 < pointsPerSide; column += 1) {
                const nearLeft = row * pointsPerSide + column;
                const farLeft = nearLeft + pointsPerSide;
                const standingCase =
                    (margins[nearLeft] >= 0 ? 1 : 0) |
                    (margins[nearLeft + 1] >= 0 ? 2 : 0) |
                    (margins[farLeft + 1] >= 0 ? 4 : 0) |
                    (margins[farLeft] >= 0 ? 8 : 0);

                const edges = TerrainBounds.SEGMENT_EDGES_BY_CASE[standingCase];
                for (let pair = 0; pair < edges.length; pair += 2)
                    addWall(
                        edgeCrossing(row, column, edges[pair]),
                        edgeCrossing(row, column, edges[pair + 1])
                    );
            }
        }

        return {
            positions: new Float32Array(positionValues),
            indices: new Uint32Array(indexValues),
        };
    }

    readonly sceneObject = new Object3D();

    private readonly context: IWorldContext;
    private readonly rigidBody: RigidBody;

    constructor(
        context: IWorldContext,
        center: Vector3Tuple,
        landMap: LandMap,
        edgeOpenings: readonly EdgeOpening[]
    ) {
        this.context = context;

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
}

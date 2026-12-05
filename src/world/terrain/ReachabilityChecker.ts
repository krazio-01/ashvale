import type { Vector2Tuple } from "three";
import { PLAYER_REACH } from "@/constants/player";
import type { IFeatureRules, ILinkPath, IOpening, IRegionBox, StampRole } from "@/types/world";
import type { StaticCollider } from "@/types/physics";
import type { IPlanEntrance } from "@/types/realm";
import { groupByKey } from "@/lib/helpers";
import type { LandMap } from "@/world/terrain/LandMap";
import type { ISceneLayout } from "@/world/composition/SceneLayout";

const REACHED = 1;

const WALKABLE_NORMAL_Y = 1 / Math.hypot(1, PLAYER_REACH.slope);
const LANE = 2;

const ON_SOLID = 1;

const WALL = 2;

const NO_SOLIDS: ReadonlySet<StaticCollider> = new Set();

const neighbourOffsetsBySize = new Map<string, INeighbourOffsets>();

type SeedPoint = Pick<IOpening, "x" | "z" | "facingX" | "facingZ">;

export interface ITraversalLane {
    featureId: string;
    linkIndex: number;
    entrances: readonly IPlanEntrance[];
    laneHalfWidth: number;
}

export interface ILaneReachability {
    linkIndex: number;
    role: StampRole | null;
    isReachable: boolean;
    hasBypass: boolean;
    route: Vector2Tuple[];
    crossedSolids: ReadonlySet<StaticCollider>;
}

interface INeighbourOffsets {
    walkSteps: NeighbourOffsets;
    walkRises: Float32Array;
    leapSteps: NeighbourOffsets;
}

class NeighbourOffsets {
    readonly columns: Int32Array;
    readonly rows: Int32Array;
    readonly arcStarts: Int32Array;
    readonly arcDeltas: Int32Array;

    constructor(radiusCells: number, maximumDistance: number, cellSize: number, side: number) {
        const columns: number[] = [];
        const rows: number[] = [];
        for (let row = -radiusCells; row <= radiusCells; row += 1)
            for (let column = -radiusCells; column <= radiusCells; column += 1)
                if (
                    (row !== 0 || column !== 0) &&
                    Math.hypot(row, column) * cellSize <= maximumDistance
                ) {
                    rows.push(row);
                    columns.push(column);
                }

        const arcStarts = new Int32Array(columns.length + 1);
        const arcDeltas: number[] = [];
        for (let step = 0; step < columns.length; step += 1) {
            arcStarts[step] = arcDeltas.length;
            const samples = Math.max(Math.abs(rows[step]), Math.abs(columns[step]));
            for (let sample = 1; sample < samples; sample += 1)
                arcDeltas.push(
                    Math.round((rows[step] * sample) / samples) * side +
                        Math.round((columns[step] * sample) / samples)
                );
        }
        arcStarts[columns.length] = arcDeltas.length;

        this.columns = Int32Array.from(columns);
        this.rows = Int32Array.from(rows);
        this.arcStarts = arcStarts;
        this.arcDeltas = Int32Array.from(arcDeltas);
    }

    get count(): number {
        return this.columns.length;
    }
}

export class ReachabilityChecker {
    private readonly side: number;
    private readonly heights: Float32Array;
    private readonly walkSteps: NeighbourOffsets;
    private readonly walkRises: Float32Array;
    private readonly leapSteps: NeighbourOffsets;
    private readonly seen: Uint8Array;
    private readonly blocked: Uint8Array;
    private readonly solid: Uint8Array;
    private readonly solidOwners: (StaticCollider | null)[];
    private currentSolid: StaticCollider | null = null;
    private readonly parent: Int32Array;
    private readonly queue: Int32Array;

    static *create(
        landMap: LandMap,
        solids: readonly StaticCollider[],
        rules: readonly IFeatureRules[]
    ): Generator<void, ReachabilityChecker> {
        const checker = new ReachabilityChecker(landMap);
        yield* checker.raiseUnderSolids(solids);
        checker.applyRules(rules);
        return checker;
    }

    static *corridorsOf(
        landMap: LandMap,
        openings: readonly IOpening[],
        linkPaths: readonly ILinkPath[]
    ): Generator<void, ILaneReachability[]> {
        const checker = yield* ReachabilityChecker.create(landMap, [], []);
        return yield* checker.checkCorridors(openings, linkPaths);
    }

    private constructor(private readonly landMap: LandMap) {
        this.side = landMap.pointsPerSide;
        this.heights = landMap.walkableElevations(PLAYER_REACH.wadeDepth, PLAYER_REACH.slope);
        this.solid = new Uint8Array(this.heights.length);
        this.solidOwners = new Array<StaticCollider | null>(this.heights.length).fill(null);
        const { walkSteps, walkRises, leapSteps } = neighbourOffsetsFor(
            landMap.cellSize,
            this.side
        );
        this.walkSteps = walkSteps;
        this.walkRises = walkRises;
        this.leapSteps = leapSteps;
        this.seen = new Uint8Array(this.heights.length);
        this.blocked = new Uint8Array(this.heights.length);
        this.parent = new Int32Array(this.heights.length);
        this.queue = new Int32Array(this.heights.length);
    }

    private *raiseUnderSolids(solids: readonly StaticCollider[]): Generator<void> {
        const raiseUnderSolid = (index: number, top: number, isSteep: boolean) =>
            this.raiseHeightAt(index, top, isSteep ? WALL : ON_SOLID);
        for (const solid of solids) {
            this.currentSolid = solid;
            forEachSolidCell(this.landMap, solid, raiseUnderSolid);
            yield;
        }
        this.currentSolid = null;
    }

    private applyRules(rules: readonly IFeatureRules[]): void {
        for (const { shapes } of rules)
            for (const shape of shapes)
                if (shape.kind === "kill")
                    forEachCellInside(this.landMap, cornersOf(shape, shape.yaw), (index) => {
                        this.heights[index] = NaN;
                        this.solid[index] = 0;
                    });
        for (const { shapes } of rules)
            for (const shape of shapes)
                if (shape.kind === "walk")
                    forEachCellInside(this.landMap, cornersOf(shape, shape.yaw), (index) =>
                        this.raiseHeightAt(index, shape.top, ON_SOLID)
                    );
    }

    *checkCorridors(
        openings: readonly IOpening[],
        linkPaths: readonly ILinkPath[]
    ): Generator<void, ILaneReachability[]> {
        const reachabilities: ILaneReachability[] = [];
        const openingsByCorridor = groupByKey(openings, (opening) => opening.linkIndex);

        for (const [linkIndex, corridorOpenings] of openingsByCorridor) {
            const corridor = linkPaths[linkIndex];
            const nearRegionId =
                corridor.routeDirection === -1 ? corridor.toRegionId : corridor.fromRegionId;
            const nearOpenings = corridorOpenings.filter(
                (opening) => opening.regionId === nearRegionId
            );
            const farOpenings = corridorOpenings.filter(
                (opening) => opening.regionId !== nearRegionId
            );
            const nearEndOpening = nearOpenings.find((opening) => opening.kind === "end");
            const farEndOpening = farOpenings.find((opening) => opening.kind === "end");
            if (!nearEndOpening || !farEndOpening) continue;

            const nearMouth = this.floodStartCellOf(
                nearOpenings.find((opening) => opening.kind === "mouth")
            );
            const nearEnd = this.floodStartCellOf(nearEndOpening);
            const farMouth = this.floodStartCellOf(
                farOpenings.find((opening) => opening.kind === "mouth")
            );
            const farEnd = this.floodStartCellOf(farEndOpening);
            this.blocked.fill(0);
            this.landMap.stampLane(
                nearEndOpening.x,
                nearEndOpening.z,
                farEndOpening.x,
                farEndOpening.z,
                nearEndOpening.laneHalfWidth,
                this.blocked,
                LANE
            );

            let isReachable = false;
            let hasBypass = false;
            let route: Vector2Tuple[] = [];
            if (Math.min(nearMouth, nearEnd, farMouth, farEnd) >= 0) {
                const nearStart = this.blocked[nearMouth] === 0 ? nearMouth : nearEnd;
                const farStart = this.blocked[farMouth] === 0 ? farMouth : farEnd;
                yield* this.flood(nearStart);
                const isNearEndLinked = this.seen[nearEnd] === REACHED;
                const bypassCell =
                    this.seen[farEnd] === REACHED
                        ? farEnd
                        : this.seen[farMouth] === REACHED
                          ? farMouth
                          : -1;
                hasBypass = bypassCell >= 0;
                route = hasBypass ? this.pathTo(bypassCell) : [];
                if (isNearEndLinked && farStart !== farEnd) {
                    yield* this.flood(farEnd, farStart);
                    isReachable = this.seen[farStart] === REACHED;
                } else isReachable = isNearEndLinked;
            }
            reachabilities.push({
                linkIndex,
                role: nearEndOpening.role,
                isReachable,
                hasBypass,
                route,
                crossedSolids: NO_SOLIDS,
            });
        }
        return reachabilities;
    }

    *checkLanes(lanes: readonly ITraversalLane[]): Generator<void, Map<string, ILaneReachability>> {
        const reachabilities = new Map<string, ILaneReachability>();
        for (const { featureId, linkIndex, entrances, laneHalfWidth } of lanes) {
            const [near, far] = entrances.map(({ point, inward }): SeedPoint => ({
                x: point[0],
                z: point[1],
                facingX: -inward[0],
                facingZ: -inward[1],
            }));
            const nearSeed = this.floodStartCellOf(near);
            const farSeed = this.floodStartCellOf(far);
            let hasBypass = false;
            let isReachable = false;
            let route: Vector2Tuple[] = [];
            let crossedSolids = NO_SOLIDS;
            if (near && far && nearSeed >= 0 && farSeed >= 0) {
                this.blocked.fill(0);
                this.landMap.stampLane(
                    near.x,
                    near.z,
                    far.x,
                    far.z,
                    laneHalfWidth,
                    this.blocked,
                    LANE
                );
                yield* this.flood(nearSeed, farSeed);
                hasBypass = this.seen[farSeed] === REACHED;
                route = hasBypass ? this.pathTo(farSeed) : [];
                crossedSolids = hasBypass ? this.solidsAlong(farSeed) : NO_SOLIDS;
                this.blocked.fill(0);
                yield* this.flood(nearSeed, farSeed);
                isReachable = this.seen[farSeed] === REACHED;
            }
            reachabilities.set(featureId, {
                linkIndex,
                role: null,
                isReachable,
                hasBypass,
                route,
                crossedSolids,
            });
        }
        return reachabilities;
    }

    private *flood(start: number, target = -1): Generator<void> {
        const { heights, seen, parent, queue, side, walkSteps, leapSteps, solid } = this;
        seen.set(this.blocked);
        seen[start] = REACHED;
        parent[start] = -1;
        queue[0] = start;
        let tail = 1;
        for (let head = 0; head < tail; head += 1) {
            const index = queue[head];
            const height = heights[index];
            const column = index % side;
            const row = (index - column) / side;
            let isFrontier = false;

            for (let step = 0; step < walkSteps.count; step += 1) {
                const nextColumn = column + walkSteps.columns[step];
                const nextRow = row + walkSteps.rows[step];
                if (nextColumn < 0 || nextRow < 0 || nextColumn >= side || nextRow >= side)
                    continue;
                const next = nextRow * side + nextColumn;
                const rise = heights[next] - height;
                const riseLimit =
                    solid[next] === 0 && solid[index] === 0
                        ? this.walkRises[step]
                        : PLAYER_REACH.leapRise;
                if (solid[next] === WALL || !(Math.abs(rise) <= riseLimit)) {
                    isFrontier = true;
                    continue;
                }
                if (seen[next] !== 0) continue;
                seen[next] = REACHED;
                parent[next] = index;
                queue[tail] = next;
                tail += 1;
            }

            if (isFrontier)
                for (let step = 0; step < leapSteps.count; step += 1) {
                    const nextColumn = column + leapSteps.columns[step];
                    const nextRow = row + leapSteps.rows[step];
                    if (nextColumn < 0 || nextRow < 0 || nextColumn >= side || nextRow >= side)
                        continue;
                    const next = nextRow * side + nextColumn;
                    if (seen[next] !== 0 || solid[next] === WALL) continue;
                    const rise = heights[next] - height;
                    if (
                        Number.isNaN(rise) ||
                        rise > PLAYER_REACH.leapRise ||
                        rise < -PLAYER_REACH.dropLimit ||
                        !this.isArcClear(index, step, height + PLAYER_REACH.leapRise)
                    )
                        continue;
                    seen[next] = REACHED;
                    parent[next] = index;
                    queue[tail] = next;
                    tail += 1;
                }

            if (target >= 0 && seen[target] === REACHED) return;
            if (head % side === 0) yield;
        }
    }

    private isArcClear(index: number, step: number, ceiling: number): boolean {
        const { arcStarts, arcDeltas } = this.leapSteps;
        for (let sample = arcStarts[step]; sample < arcStarts[step + 1]; sample += 1) {
            const cell = index + arcDeltas[sample];
            if (this.heights[cell] > ceiling || this.blocked[cell] === LANE) return false;
        }
        return true;
    }

    private floodStartCellOf(opening: SeedPoint | undefined): number {
        if (!opening) return -1;
        const { originX, originZ, cellSize } = this.landMap;
        const farthestOffset = Math.floor(PLAYER_REACH.leapReach / cellSize);
        for (let offset = 1; offset <= farthestOffset; offset += 1) {
            const column = Math.round(
                (opening.x + opening.facingX * cellSize * offset - originX) / cellSize
            );
            const row = Math.round(
                (opening.z + opening.facingZ * cellSize * offset - originZ) / cellSize
            );
            if (column < 0 || column >= this.side || row < 0 || row >= this.side) continue;
            const index = row * this.side + column;
            if (Number.isFinite(this.heights[index])) return index;
        }
        return -1;
    }

    private raiseHeightAt(index: number, top: number, kind: number): void {
        if (this.heights[index] >= top) return;
        this.heights[index] = top;
        this.solid[index] = kind;
        this.solidOwners[index] = this.currentSolid;
    }

    private solidsAlong(index: number): ReadonlySet<StaticCollider> {
        const crossed = new Set<StaticCollider>();
        for (let at = index; at >= 0; at = this.parent[at]) {
            const owner = this.solidOwners[at];
            if (owner && this.solid[at] === ON_SOLID) crossed.add(owner);
        }
        return crossed;
    }

    private pathTo(index: number): Vector2Tuple[] {
        const cells: number[] = [];
        for (let at = index; at >= 0; at = this.parent[at]) cells.push(at);
        const stride = Math.ceil(Math.sqrt(cells.length));
        return cells
            .filter((_, position) => position % stride === 0)
            .map((cell): Vector2Tuple => {
                const column = cell % this.side;
                return [
                    this.landMap.originX + column * this.landMap.cellSize,
                    this.landMap.originZ + ((cell - column) / this.side) * this.landMap.cellSize,
                ];
            });
    }
}

export function* proveLanesSettlingRocks(
    landMap: LandMap,
    layout: ISceneLayout,
    rules: readonly IFeatureRules[],
    lanes: readonly ITraversalLane[]
): Generator<void, Map<string, ILaneReachability>> {
    if (lanes.length === 0) return new Map();

    const { colliders, dressingRocks } = layout;
    const reachabilityOf = function* (solids: readonly StaticCollider[]) {
        const checker = yield* ReachabilityChecker.create(landMap, solids, rules);
        return yield* checker.checkLanes(lanes);
    };
    if (dressingRocks.length === 0) return yield* reachabilityOf(colliders);

    const rockColliders = new Set(dressingRocks.map(({ collider }) => collider));
    const baseline = yield* reachabilityOf(
        colliders.filter((collider) => !rockColliders.has(collider))
    );
    let result = yield* reachabilityOf(colliders);
    for (;;) {
        const leaking = new Set<StaticCollider>();
        for (const [featureId, lane] of result)
            if (lane.hasBypass && !baseline.get(featureId)?.hasBypass)
                for (const solid of lane.crossedSolids)
                    if (rockColliders.has(solid)) leaking.add(solid);
        if (leaking.size === 0) return result;

        removeDressingRocks(layout, leaking);
        for (const solid of leaking) rockColliders.delete(solid);
        result = yield* reachabilityOf(colliders);
    }
}

function removeDressingRocks(layout: ISceneLayout, doomed: ReadonlySet<StaticCollider>): void {
    const doomedMeshes = new Set(
        layout.dressingRocks.filter(({ collider }) => doomed.has(collider)).map(({ mesh }) => mesh)
    );
    const keptRocks = layout.dressingRocks.filter(({ collider }) => !doomed.has(collider));
    layout.dressingRocks.splice(0, layout.dressingRocks.length, ...keptRocks);
    const keptColliders = layout.colliders.filter((collider) => !doomed.has(collider));
    layout.colliders.splice(0, layout.colliders.length, ...keptColliders);
    for (const meshes of layout.meshesBySite) {
        const keptMeshes = meshes.filter((mesh) => !doomedMeshes.has(mesh));
        meshes.splice(0, meshes.length, ...keptMeshes);
    }
}

export function walkRiseLimit(distance: number): number {
    return PLAYER_REACH.slope * distance + PLAYER_REACH.autostepRise;
}

function forEachSolidCell(
    landMap: LandMap,
    solid: StaticCollider,
    visit: (index: number, top: number, isSteep: boolean) => void
): void {
    switch (solid.kind) {
        case "cuboid": {
            const [centerX, atY, centerZ] = solid.at;
            const [halfWidth, halfY, halfDepth] = solid.halfExtents;
            forEachCellInside(
                landMap,
                cornersOf({ centerX, centerZ, halfWidth, halfDepth }, solid.yaw),
                (index) => visit(index, atY + halfY, false)
            );
            return;
        }
        case "cylinder": {
            const [atX, atY, atZ] = solid.at;
            const top = atY + solid.halfHeight;
            const radiusSquared = solid.radius * solid.radius;
            landMap.forEachPointIn(
                atX - solid.radius,
                atX + solid.radius,
                atZ - solid.radius,
                atZ + solid.radius,
                (index, pointX, pointZ) => {
                    const offsetX = pointX - atX;
                    const offsetZ = pointZ - atZ;
                    if (offsetX * offsetX + offsetZ * offsetZ <= radiusSquared)
                        visit(index, top, false);
                }
            );
            return;
        }
        case "hull": {
            let top = -Infinity;
            for (let index = 1; index < solid.points.length; index += 3)
                top = Math.max(top, solid.points[index]);
            forEachCellInside(landMap, convexOutlineOf(solid.points), (index) =>
                visit(index, top, false)
            );
            return;
        }
        case "trimesh": {
            const { positions, indices } = solid;
            const steepOutlines: { outline: number[]; top: number }[] = [];
            for (let corner = 0; corner < indices.length; corner += 3) {
                const [first, second, third] = [corner, corner + 1, corner + 2].map(
                    (vertex) => indices[vertex] * 3
                );
                const outline = [first, second, third].flatMap((vertex) => [
                    positions[vertex],
                    positions[vertex + 2],
                ]);
                const edgeX = positions[second] - positions[first];
                const edgeY = positions[second + 1] - positions[first + 1];
                const edgeZ = positions[second + 2] - positions[first + 2];
                const sideX = positions[third] - positions[first];
                const sideY = positions[third + 1] - positions[first + 1];
                const sideZ = positions[third + 2] - positions[first + 2];
                const normalY = edgeZ * sideX - edgeX * sideZ;
                const normalLength = Math.hypot(
                    edgeY * sideZ - edgeZ * sideY,
                    normalY,
                    edgeX * sideY - edgeY * sideX
                );
                const top = Math.max(
                    positions[first + 1],
                    positions[second + 1],
                    positions[third + 1]
                );
                if (Math.abs(normalY) < WALKABLE_NORMAL_Y * normalLength)
                    steepOutlines.push({ outline, top });
                else forEachCellInside(landMap, outline, (index) => visit(index, top, false));
            }
            for (const { outline, top } of steepOutlines)
                forEachCellInside(landMap, outline, (index) => visit(index, top, true));
        }
    }
}

export function* solidTopsOf(
    landMap: LandMap,
    solids: readonly StaticCollider[]
): Generator<void, Float32Array> {
    const tops = new Float32Array(landMap.pointsPerSide * landMap.pointsPerSide).fill(-Infinity);
    const raise = (index: number, top: number) => {
        if (top > tops[index]) tops[index] = top;
    };
    for (const solid of solids) {
        forEachSolidCell(landMap, solid, raise);
        yield;
    }
    return tops;
}

function cornersOf({ centerX, centerZ, halfWidth, halfDepth }: IRegionBox, yaw: number): number[] {
    const cosine = Math.cos(yaw);
    const sine = Math.sin(yaw);
    return [-1, 1, 1, -1].flatMap((signX, corner) => {
        const x = signX * halfWidth;
        const z = (corner < 2 ? -1 : 1) * halfDepth;
        return [centerX + x * cosine + z * sine, centerZ - x * sine + z * cosine];
    });
}

function forEachCellInside(
    landMap: LandMap,
    outline: readonly number[],
    visit: (index: number) => void
): void {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let area = 0;
    const count = outline.length / 2;
    for (let corner = 0; corner < count; corner += 1) {
        const x = outline[corner * 2];
        const z = outline[corner * 2 + 1];
        const next = ((corner + 1) % count) * 2;
        area += x * outline[next + 1] - outline[next] * z;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
    }
    if (area === 0) return;
    const winding = Math.sign(area);
    landMap.forEachPointIn(minX, maxX, minZ, maxZ, (index, pointX, pointZ) => {
        for (let corner = 0; corner < count; corner += 1) {
            const x = outline[corner * 2];
            const z = outline[corner * 2 + 1];
            const next = ((corner + 1) % count) * 2;
            const cross =
                (outline[next] - x) * (pointZ - z) - (outline[next + 1] - z) * (pointX - x);
            if (cross * winding < 0) return;
        }
        visit(index);
    });
}

function neighbourOffsetsFor(cellSize: number, side: number): INeighbourOffsets {
    const key = `${cellSize}:${side}`;
    const cached = neighbourOffsetsBySize.get(key);
    if (cached) return cached;

    const walkSteps = new NeighbourOffsets(1, Infinity, cellSize, side);
    const tables = {
        walkSteps,
        walkRises: Float32Array.from(walkSteps.columns, (column, step) =>
            walkRiseLimit(Math.hypot(column, walkSteps.rows[step]) * cellSize)
        ),
        leapSteps: new NeighbourOffsets(
            Math.floor(PLAYER_REACH.leapReach / cellSize),
            PLAYER_REACH.leapReach,
            cellSize,
            side
        ),
    };
    neighbourOffsetsBySize.set(key, tables);
    return tables;
}

function convexOutlineOf(points: Float32Array): number[] {
    const order: number[] = [];
    for (let index = 0; index < points.length; index += 3) order.push(index);
    order.sort(
        (first, second) => points[first] - points[second] || points[first + 2] - points[second + 2]
    );
    const turn = (origin: number, first: number, second: number): number =>
        (points[first] - points[origin]) * (points[second + 2] - points[origin + 2]) -
        (points[first + 2] - points[origin + 2]) * (points[second] - points[origin]);
    const hull: number[] = [];
    for (const pass of [order, order.slice().reverse()]) {
        const start = hull.length;
        for (const point of pass) {
            while (
                hull.length - start >= 2 &&
                turn(hull[hull.length - 2], hull[hull.length - 1], point) <= 0
            )
                hull.pop();
            hull.push(point);
        }
        hull.pop();
    }
    return hull.flatMap((point) => [points[point], points[point + 2]]);
}

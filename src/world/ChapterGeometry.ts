import type { Mesh, Vector2Tuple, Vector3, Vector3Tuple } from "three";
import {
    CorridorClimbStyle,
    type IRegionFloor,
    type ILinkPath,
    type IEdgeStrip,
    type IWaterCourse,
    type OccupantKind,
    type RouteDirection,
    type IClaimStamp,
    type IFeatureRules,
    type StampRole,
    type ISurfaceHeightProbe,
    type ITraversalShape,
    type TraversalKind,
} from "@/types/world";
import type { LandMap } from "@/world/terrain/landMap/LandMap";
import type { EdgeOpening } from "@/world/terrain/TerrainBorder";
import type { ILaneReachability } from "@/world/terrain/ReachabilityChecker";
import type { WaterSurface } from "@/world/water/WaterSurface";
import type { ChapterResponse } from "@/responses/realm/RealmResponse";
import type {
    IChapterRegion,
    IFeatureClaim,
    IFeaturePlan,
    IFeatureCheck,
    IPlannedLink,
    FeatureKind,
} from "@/types/realm";
import type { ICanopyCrown } from "@/types/effects";
import type { IArena } from "@/types/scenes";
import type { ISceneLayout } from "@/world/composition/SceneLayout";
import { metresToUnits, GAP_CROSSING, WALL_RUN, TERRAIN } from "@/constants/world";
import {
    roomEdgeStripOf,
    FEATURE_CONTRACTS,
    linkIdOf,
    linkHillBetween,
    linkIndexByIdOf,
    stairsFootShift,
} from "@/constants/realm";
import { BLOCKER_BAND } from "@/constants/placement";
import {
    CROSSING_SPAN,
    WALL_RUN_SPAN,
    JUMP_CLIMB,
    SPRINT_JUMP_REACH,
    BLOCKER_RISE,
    GATE_HALF_WIDTH,
    PLAYER_REACH,
    UNCLIMBABLE_RISE,
    gapSpanFor,
    levelElevation,
} from "@/constants/player";
import {
    distanceOutsideBoxFrame,
    boxEdgeTravel,
    segmentInsideBoxRange,
    boxFromCentreAndSize,
    boxYawAlong,
    cutShapeOf,
} from "@/lib/groundBoxes";
import { lerp, requireAbove, shortestAngleBetween, yawFromDirection } from "@/lib/helpers";
import { segmentFrame, segmentProjectionRatio, yawFrame } from "@/lib/lineGeometry";

export const STAMP_SAMPLE_SPACING = TERRAIN.linkStepFaceWidth;

export const TRAVERSAL_LANE_HALF_WIDTH = metresToUnits(GAP_CROSSING.laneMetres) / 2;

const UNSIDED = 0;

const FROM_SIDE = 1;

const TO_SIDE = 2;

const NEAREST_STRIDE = 3;

const TRAIL_STRIDE = 3;

const PLAIN_CLIMB: LinkClimb = {
    climbStyle: CorridorClimbStyle.Ramp,
    gateRegionId: null,
    traversalKind: null,
    gapCount: 1,
    hill: null,
};
const CROSSING_SHAPE: ITraversalShape = {
    gapRole: "crossingGap",
    gapSpan: CROSSING_SPAN,
    gapDepth: requireAbove(
        "crossing gap depth",
        metresToUnits(GAP_CROSSING.deepMetres),
        UNCLIMBABLE_RISE
    ),
    faceWidth: TERRAIN.linkStepFaceWidth,
    hasLaneAcross: true,
    face: null,
};
export const TRAVERSAL_SHAPES: Record<TraversalKind, ITraversalShape> = {
    gorgeLedge: CROSSING_SHAPE,
    collapsingBridge: CROSSING_SHAPE,
    wallRunGap: {
        gapRole: "wallRunGap",
        gapSpan: WALL_RUN_SPAN,
        gapDepth: levelElevation(WALL_RUN.depthLevels),
        faceWidth: TERRAIN.wallRunFaceWidth,
        hasLaneAcross: false,
        face: { role: "wallRunFace", rise: levelElevation(WALL_RUN.faceLevels) },
    },
};
const SEALED_ROOM_CLIMB_STYLES: ReadonlySet<CorridorClimbStyle> = new Set([
    CorridorClimbStyle.Hidden,
    CorridorClimbStyle.Gated,
]);

interface IBandLane {
    linkIndex: number;
    stepX: number;
    stepZ: number;
    centerX: number;
    centerZ: number;
    alongX: number;
    alongZ: number;
    halfLength: number;
    halfWidth: number;
}

interface ILaneCrossing {
    x: number;
    z: number;
    alongX: number;
    alongZ: number;
    length: number;
}

type LinkClimb = Pick<
    ILinkPath,
    "climbStyle" | "gateRegionId" | "traversalKind" | "gapCount" | "hill"
>;

type ClimbResolver = (
    routeDirection: RouteDirection,
    fromRegion: IChapterRegion | undefined,
    toRegion: IChapterRegion | undefined,
    linkId: string
) => LinkClimb;

interface IRegionGeometry {
    regionFloors: IRegionFloor[];
    edgeStrips: IEdgeStrip[];
}

export interface IChapterGround {
    center: Vector3Tuple;
    landMap: LandMap;
    waterCourses: IWaterCourse[];
    waterSurface: WaterSurface | null;
    canopyCrowns: ICanopyCrown[];
    groundHeightAt: GroundSampler;
    isEnemySpotOpen: (worldX: number, worldZ: number, occupant?: OccupantKind) => boolean;
    sceneLayout: ISceneLayout;
    terrainMesh: Mesh;
    stamps: readonly IClaimStamp[];
    rules: readonly IFeatureRules[];
    edgeOpenings: readonly EdgeOpening[];
    linkPaths: readonly ILinkPath[];
    laneReachabilities: readonly ILaneReachability[];
    checks: readonly IFeatureCheck[];
    arenas: readonly IArena[];
    bands: readonly IFeatureClaim[];
}

export type GroundSampler = (worldX: number, worldZ: number) => number;

type OrientedBox = Pick<IClaimStamp, "centerX" | "centerZ" | "halfWidth" | "halfDepth" | "yaw">;

interface IHazardVolume {
    centerX: number;
    centerZ: number;
    cosine: number;
    sine: number;
    halfWidth: number;
    halfDepth: number;
    killElevation: number;
    groundedKillElevation: number;
}

export class HazardZones {
    private static distanceOutside(volume: IHazardVolume, position: Vector3): number {
        return distanceOutsideBoxFrame(position.x, position.z, volume);
    }

    private hazardVolumes: readonly IHazardVolume[] = [];

    get volumes(): readonly IHazardVolume[] {
        return this.hazardVolumes;
    }

    replace(volumes: readonly IHazardVolume[]): void {
        this.hazardVolumes = volumes;
    }

    swallows(position: Vector3, feetElevation: number, isGrounded: boolean): boolean {
        const volumes = this.hazardVolumes;
        for (let index = 0; index < volumes.length; index += 1) {
            const volume = volumes[index];
            if (
                (feetElevation <= volume.killElevation ||
                    (isGrounded && feetElevation < volume.groundedKillElevation)) &&
                HazardZones.distanceOutside(volume, position) <= 0
            )
                return true;
        }
        return false;
    }

    isClear(position: Vector3, clearance: number): boolean {
        const volumes = this.hazardVolumes;
        for (let index = 0; index < volumes.length; index += 1)
            if (HazardZones.distanceOutside(volumes[index], position) <= clearance) return false;
        return true;
    }
}

class BandChord {
    private fromX = 0;
    private fromZ = 0;
    private toX = 0;
    private toZ = 0;
    private heading = 0;
    private lowestTurn = 0;
    private highestTurn = 0;
    isOpen = false;

    constructor(private readonly tolerance: number) {}

    open(x: number, z: number, heading: number): void {
        this.isOpen = true;
        this.fromX = x;
        this.fromZ = z;
        this.toX = x;
        this.toZ = z;
        this.heading = heading;
        this.lowestTurn = -Math.PI;
        this.highestTurn = Math.PI;
    }

    extend(x: number, z: number): boolean {
        const offsetX = x - this.fromX;
        const offsetZ = z - this.fromZ;
        const distance = Math.hypot(offsetX, offsetZ);
        const turn = shortestAngleBetween(this.heading, yawFromDirection(offsetX, offsetZ));
        const spread = distance > this.tolerance ? Math.asin(this.tolerance / distance) : Math.PI;
        const lowestTurn = Math.max(this.lowestTurn, turn - spread);
        const highestTurn = Math.min(this.highestTurn, turn + spread);
        if (lowestTurn > highestTurn) return false;
        this.toX = x;
        this.toZ = z;
        this.lowestTurn = lowestTurn;
        this.highestTurn = highestTurn;
        return true;
    }

    close(featureId: string, halfThickness: number, bands: IFeatureClaim[]): void {
        if (!this.isOpen) return;
        this.isOpen = false;
        const spanX = this.toX - this.fromX;
        const spanZ = this.toZ - this.fromZ;
        const length = Math.hypot(spanX, spanZ);
        if (length === 0) return;
        bands.push({
            featureId,
            shape: "band",
            use: "solid",
            centerX: (this.fromX + this.toX) / 2,
            centerZ: (this.fromZ + this.toZ) / 2,
            halfWidth: length / 2,
            halfDepth: halfThickness,
            yaw: boxYawAlong(spanX, spanZ),
        });
    }
}

export class BlockerPlanner {
    private readonly linkRegions: Int32Array;
    private readonly linksByRegion: number[][];
    private readonly regionSides: Uint8Array;
    private readonly queue: Int32Array;
    private readonly nearest = new Float64Array(NEAREST_STRIDE * (TO_SIDE + 1));
    private readonly maximumSteps: number;
    private readonly halfThickness: number;
    private readonly chord: BandChord;
    private readonly trail: number[] = [];
    private readonly cellSize: number;
    private readonly clipDistance: number;
    private readonly cutReach: number;
    private readonly walkHeights: Float32Array;
    private offset = 0;
    private gradientX = 0;
    private gradientZ = 0;

    constructor(
        regionIds: readonly string[],
        private readonly regionFloors: readonly IRegionFloor[],
        private readonly linkPaths: readonly ILinkPath[],
        private readonly landMap: LandMap,
        private readonly edgeOpenings: readonly EdgeOpening[],
        private readonly outerRadius: number
    ) {
        this.cellSize = landMap.cellSize;
        this.clipDistance = landMap.cellSize / 2;
        this.cutReach = landMap.cellSize + this.clipDistance;
        this.walkHeights = landMap.walkableElevations(PLAYER_REACH.wadeDepth, PLAYER_REACH.slope);
        const regionIndexById = new Map(regionIds.map((regionId, index) => [regionId, index]));
        this.linkRegions = new Int32Array(linkPaths.length * 2);
        this.linksByRegion = regionFloors.map((): number[] => []);
        linkPaths.forEach(({ fromRegionId, toRegionId }, linkIndex) =>
            [fromRegionId, toRegionId].forEach((regionId, end) => {
                const region = regionIndexById.get(regionId) ?? -1;
                this.linkRegions[linkIndex * 2 + end] = region;
                if (region >= 0) this.linksByRegion[region].push(linkIndex);
            })
        );
        this.regionSides = new Uint8Array(regionFloors.length);
        this.queue = new Int32Array(regionFloors.length);
        this.maximumSteps = Math.ceil((outerRadius * BLOCKER_BAND.traceReachRadii) / this.cellSize);
        this.halfThickness = this.cellSize;
        this.chord = new BandChord(this.cellSize / 2);
    }

    bandsOf(
        features: readonly Pick<IFeaturePlan, "featureId" | "kind" | "anchorId">[]
    ): IFeatureClaim[] {
        const linkIndexById = linkIndexByIdOf(this.linkPaths);
        const bands: IFeatureClaim[] = [];
        for (const { featureId, kind, anchorId } of features) {
            if (!FEATURE_CONTRACTS[kind].traversal?.closesSides) continue;
            const linkIndex = linkIndexById.get(anchorId);
            if (linkIndex === undefined || !this.splitSides(linkIndex)) continue;
            const lane = this.laneOf(linkIndex);
            for (const direction of [-1, 1]) {
                this.trace(lane, direction);
                this.emitChords(lane, featureId, bands);
            }
        }
        return bands;
    }

    private laneOf(linkIndex: number): IBandLane {
        const path = this.linkPaths[linkIndex];
        const { x, z, alongX, alongZ, length } = laneCrossingOf(path);
        return {
            linkIndex,
            stepX: x,
            stepZ: z,
            centerX: (path.fromX + path.toX) / 2,
            centerZ: (path.fromZ + path.toZ) / 2,
            alongX,
            alongZ,
            halfLength: length / 2,
            halfWidth: bandLaneHalfWidthOf(path, this.cellSize),
        };
    }

    private splitSides(laneLink: number): boolean {
        const fromRegion = this.linkRegions[laneLink * 2];
        const toRegion = this.linkRegions[laneLink * 2 + 1];
        if (fromRegion < 0 || toRegion < 0) return false;
        this.regionSides.fill(UNSIDED);
        this.spread(fromRegion, FROM_SIDE, laneLink);
        if (this.regionSides[toRegion] !== UNSIDED) return false;
        this.spread(toRegion, TO_SIDE, laneLink);
        return true;
    }

    private spread(start: number, side: number, laneLink: number): void {
        const { regionSides, queue, linkRegions } = this;
        regionSides[start] = side;
        queue[0] = start;
        let tail = 1;
        for (let head = 0; head < tail; head += 1) {
            const region = queue[head];
            for (const link of this.linksByRegion[region]) {
                if (link === laneLink) continue;
                const fromRegion = linkRegions[link * 2];
                const other = fromRegion === region ? linkRegions[link * 2 + 1] : fromRegion;
                if (other < 0 || regionSides[other] !== UNSIDED) continue;
                regionSides[other] = side;
                queue[tail] = other;
                tail += 1;
            }
        }
    }

    private trace(lane: IBandLane, direction: number): void {
        const { cellSize, clipDistance, outerRadius, trail, landMap, walkHeights } = this;
        const reach = cellSize * BLOCKER_BAND.walkableReachCells;
        const isMissingGround = (index: number): boolean => !landMap.hasGroundAtPoint(index);
        const isWalkable = (index: number): boolean => Number.isFinite(walkHeights[index]);
        let x = lane.stepX;
        let z = lane.stepZ;
        let tangentX = -lane.alongZ * direction;
        let tangentZ = lane.alongX * direction;
        let hasLeftLane = false;
        trail.length = 0;
        trail.push(x, z, 0);
        let previousCutDistance = this.cutDistanceAt(x, z);
        for (let step = 0; step < this.maximumSteps; step += 1) {
            const steppedX = x + tangentX * cellSize;
            const steppedZ = z + tangentZ * cellSize;
            this.sampleField(steppedX, steppedZ, lane);
            const slope = this.gradientX * this.gradientX + this.gradientZ * this.gradientZ;
            const correctedX =
                slope > Number.EPSILON
                    ? steppedX - (this.offset * this.gradientX) / slope
                    : steppedX;
            const correctedZ =
                slope > Number.EPSILON
                    ? steppedZ - (this.offset * this.gradientZ) / slope
                    : steppedZ;
            const isStuck = Math.hypot(correctedX - x, correctedZ - z) < cellSize / 2;
            x = isStuck ? steppedX : correctedX;
            z = isStuck ? steppedZ : correctedZ;
            this.sampleField(x, z, lane);
            const corrected = this.gradientX * this.gradientX + this.gradientZ * this.gradientZ;
            if (corrected > Number.EPSILON) {
                const gradient = Math.sqrt(corrected);
                tangentX = (-this.gradientZ / gradient) * direction;
                tangentZ = (this.gradientX / gradient) * direction;
            }
            if (Math.hypot(x, z) > outerRadius) return;
            const isInLane = this.isInLane(lane, x, z);
            if (isInLane && hasLeftLane) return;
            hasLeftLane ||= !isInLane;
            const isOnIsland = !landMap.forEachPointIn(
                x - cellSize,
                x + cellSize,
                z - cellSize,
                z + cellSize,
                isMissingGround
            );
            const cutDistance = this.cutDistanceAt(x, z);
            const isNearCut = cutDistance < clipDistance;
            const isOnGround =
                isOnIsland &&
                landMap.forEachPointIn(x - reach, x + reach, z - reach, z + reach, isWalkable);
            const lastIndex = trail.length - TRAIL_STRIDE;
            const isClipped =
                isOnGround &&
                isNearCut &&
                trail[lastIndex + 2] === 0 &&
                previousCutDistance >= clipDistance &&
                previousCutDistance < Infinity;
            const clipRatio = isClipped
                ? (previousCutDistance - clipDistance) / (previousCutDistance - cutDistance)
                : 1;
            trail.push(
                lerp(trail[lastIndex], x, clipRatio),
                lerp(trail[lastIndex + 1], z, clipRatio),
                isOnGround && !isNearCut ? 0 : 1
            );
            previousCutDistance = cutDistance;
        }
    }

    private cutDistanceAt(x: number, z: number): number {
        let cutDistance = Infinity;
        for (const opening of this.edgeOpenings)
            cutDistance = Math.min(cutDistance, opening.cutDistanceWithin(x, z, this.cutReach));
        return cutDistance;
    }

    private sampleField(x: number, z: number, lane: IBandLane): void {
        const { nearest, regionSides, linkRegions, linkPaths, regionFloors } = this;
        nearest.fill(Infinity);
        for (let region = 0; region < regionFloors.length; region += 1)
            if (regionSides[region] !== UNSIDED)
                this.considerBox(x, z, regionFloors[region], regionSides[region]);
        for (let link = 0; link < linkPaths.length; link += 1) {
            const fromRegion = linkRegions[link * 2];
            if (link === lane.linkIndex || fromRegion < 0 || regionSides[fromRegion] === UNSIDED)
                continue;
            const path = linkPaths[link];
            this.considerSegment(
                x,
                z,
                path.fromX,
                path.fromZ,
                path.toX,
                path.toZ,
                path.halfWidth,
                regionSides[fromRegion]
            );
        }
        const path = linkPaths[lane.linkIndex];
        this.considerSegment(
            x,
            z,
            path.fromX,
            path.fromZ,
            lane.stepX,
            lane.stepZ,
            path.halfWidth,
            FROM_SIDE
        );
        this.considerSegment(
            x,
            z,
            lane.stepX,
            lane.stepZ,
            path.toX,
            path.toZ,
            path.halfWidth,
            TO_SIDE
        );
        const from = FROM_SIDE * NEAREST_STRIDE;
        const to = TO_SIDE * NEAREST_STRIDE;
        this.offset = nearest[from] - nearest[to];
        this.gradientX = nearest[from + 1] - nearest[to + 1];
        this.gradientZ = nearest[from + 2] - nearest[to + 2];
    }

    private considerBox(x: number, z: number, floor: IRegionFloor, side: number): void {
        const offsetX = x - floor.centerX;
        const offsetZ = z - floor.centerZ;
        const outsideX = Math.abs(offsetX) - floor.halfWidth;
        const outsideZ = Math.abs(offsetZ) - floor.halfDepth;
        if (outsideX <= 0 && outsideZ <= 0) {
            const isNearerX = outsideX > outsideZ;
            this.keepNearest(
                side,
                Math.max(outsideX, outsideZ),
                isNearerX ? Math.sign(offsetX) : 0,
                isNearerX ? 0 : Math.sign(offsetZ)
            );
            return;
        }
        const clampedX = Math.max(outsideX, 0);
        const clampedZ = Math.max(outsideZ, 0);
        const distance = Math.hypot(clampedX, clampedZ);
        this.keepNearest(
            side,
            distance,
            (Math.sign(offsetX) * clampedX) / distance,
            (Math.sign(offsetZ) * clampedZ) / distance
        );
    }

    private considerSegment(
        x: number,
        z: number,
        fromX: number,
        fromZ: number,
        toX: number,
        toZ: number,
        radius: number,
        side: number
    ): void {
        const ratio = segmentProjectionRatio(x, z, fromX, fromZ, toX, toZ);
        const gapX = x - lerp(fromX, toX, ratio);
        const gapZ = z - lerp(fromZ, toZ, ratio);
        const gap = Math.hypot(gapX, gapZ);
        this.keepNearest(side, gap - radius, gap > 0 ? gapX / gap : 0, gap > 0 ? gapZ / gap : 0);
    }

    private keepNearest(
        side: number,
        distance: number,
        gradientX: number,
        gradientZ: number
    ): void {
        const base = side * NEAREST_STRIDE;
        if (distance >= this.nearest[base]) return;
        this.nearest[base] = distance;
        this.nearest[base + 1] = gradientX;
        this.nearest[base + 2] = gradientZ;
    }

    private isInLane(lane: IBandLane, x: number, z: number): boolean {
        const offsetX = x - lane.centerX;
        const offsetZ = z - lane.centerZ;
        return (
            Math.abs(offsetX * lane.alongX + offsetZ * lane.alongZ) <= lane.halfLength &&
            Math.abs(offsetZ * lane.alongX - offsetX * lane.alongZ) <= lane.halfWidth
        );
    }

    private emitChords(lane: IBandLane, featureId: string, bands: IFeatureClaim[]): void {
        const { trail, chord, halfThickness } = this;
        for (let index = TRAIL_STRIDE; index < trail.length; index += TRAIL_STRIDE) {
            const x = trail[index];
            const z = trail[index + 1];
            const isBeyond = trail[index + 2] === 1;
            const previous = index - TRAIL_STRIDE;
            const previousX = trail[previous];
            const previousZ = trail[previous + 1];
            if (!chord.isOpen) {
                if (isBeyond || this.isInLane(lane, x, z)) continue;
                if (this.isInLane(lane, previousX, previousZ)) {
                    const [edgeX, edgeZ] = this.laneEdgeBetween(lane, previous, index);
                    const { alongX, alongZ } = segmentFrame(edgeX, edgeZ, x, z);
                    chord.open(edgeX, edgeZ, yawFromDirection(alongX, alongZ));
                } else
                    chord.open(
                        previousX,
                        previousZ,
                        yawFromDirection(x - previousX, z - previousZ)
                    );
            }
            if (!chord.extend(x, z)) {
                chord.close(featureId, halfThickness, bands);
                chord.open(previousX, previousZ, yawFromDirection(x - previousX, z - previousZ));
                chord.extend(x, z);
            }
            if (isBeyond) chord.close(featureId, halfThickness, bands);
        }
        chord.close(featureId, halfThickness, bands);
    }

    private laneEdgeBetween(
        lane: IBandLane,
        insideIndex: number,
        outsideIndex: number
    ): Vector2Tuple {
        const { trail } = this;
        const toLaneFrame = (index: number): Vector2Tuple => {
            const offsetX = trail[index] - lane.centerX;
            const offsetZ = trail[index + 1] - lane.centerZ;
            return [
                offsetZ * lane.alongX - offsetX * lane.alongZ,
                offsetX * lane.alongX + offsetZ * lane.alongZ,
            ];
        };
        const [insideAcross, insideAlong] = toLaneFrame(insideIndex);
        const [outsideAcross, outsideAlong] = toLaneFrame(outsideIndex);
        const range = segmentInsideBoxRange(
            insideAcross,
            insideAlong,
            outsideAcross,
            outsideAlong,
            {
                centerX: 0,
                centerZ: 0,
                halfWidth: lane.halfWidth,
                halfDepth: lane.halfLength,
            }
        );
        const ratio = range?.[1] ?? 0;
        return [
            lerp(trail[insideIndex], trail[outsideIndex], ratio),
            lerp(trail[insideIndex + 1], trail[outsideIndex + 1], ratio),
        ];
    }
}

export function killHazardVolumes(
    rules: readonly IFeatureRules[],
    [originX, originY, originZ]: Vector3Tuple
): IHazardVolume[] {
    const volumes: IHazardVolume[] = [];

    for (const { shapes } of rules)
        for (const kill of shapes) {
            if (kill.kind !== "kill") continue;

            const reach = kill.lookBand.outward;
            volumes.push({
                centerX: originX + kill.centerX,
                centerZ: originZ + kill.centerZ,
                cosine: Math.cos(kill.yaw),
                sine: Math.sin(kill.yaw),
                halfWidth: kill.halfWidth + reach,
                halfDepth: kill.halfDepth + reach,
                ...killElevationsOf(originY + kill.rim, originY + kill.bottom),
            });
        }

    return volumes;
}

export function edgeHazardVolumes(
    edgeOpenings: readonly EdgeOpening[],
    [originX, originY, originZ]: Vector3Tuple
): IHazardVolume[] {
    return edgeOpenings.map(({ frame, rim, dropHeight }) => ({
        centerX: originX + frame.centerX,
        centerZ: originZ + frame.centerZ,
        cosine: frame.cosine,
        sine: frame.sine,
        halfWidth: frame.halfWidth,
        halfDepth: frame.halfDepth,
        ...killElevationsOf(originY + rim, originY + rim - dropHeight),
    }));
}

function killElevationsOf(
    rimElevation: number,
    bottomElevation: number
): Pick<IHazardVolume, "killElevation" | "groundedKillElevation"> {
    return {
        killElevation: Math.max(
            bottomElevation + JUMP_CLIMB.stepRise,
            rimElevation - JUMP_CLIMB.climbReach
        ),
        groundedKillElevation: rimElevation - JUMP_CLIMB.stepRise,
    };
}

export function groundPositionOf(
    positionsByRegionId: Map<string, Vector3Tuple>
): (regionId: string) => Vector2Tuple | null {
    return (regionId) => {
        const position = positionsByRegionId.get(regionId);
        return position ? [position[0], position[2]] : null;
    };
}

export function buildRegionGeometry(
    regions: IChapterRegion[],
    centerX: number,
    centerZ: number,
    bossRegionId?: string
): IRegionGeometry {
    const len = regions.length;
    const regionFloors = new Array<IRegionFloor>(len);
    const edgeStrips: IEdgeStrip[] = [];

    for (let i = 0; i < len; i++) {
        const region = regions[i];
        const [x, z] = region.mapPosition;

        const localX = x - centerX;
        const localZ = z - centerZ;
        const floorBox = boxFromCentreAndSize([localX, localZ], region.floorSize);

        regionFloors[i] = {
            ...floorBox,
            floorElevation: levelElevation(region.level),
            nestingDepth: region.nestingDepth,
            sizeRatio: region.sizeRatio,
            isBossRegion: region.regionId === bossRegionId,
        };

        if (region.edge.kind !== "layered")
            edgeStrips.push(
                roomEdgeStripOf(
                    regionFloors[i],
                    region.edge.outward,
                    region.edge.kind === "guarded",
                    region.edge.lane
                )
            );
    }

    return { regionFloors, edgeStrips };
}

export function buildLinkGeometry(
    links: IPlannedLink[],
    regions: IChapterRegion[],
    positionsByRegionId: Map<string, Vector3Tuple>,
    centerX: number,
    centerZ: number,
    climbOf: ClimbResolver
): ILinkPath[] {
    const linkPaths: ILinkPath[] = [];
    const indexByRegionId = new Map<string, number>();

    for (let i = 0, len = regions.length; i < len; i++) indexByRegionId.set(regions[i].regionId, i);

    for (let i = 0, len = links.length; i < len; i++) {
        const link = links[i];
        const fromPosition = positionsByRegionId.get(link.fromRegionId);
        const toPosition = positionsByRegionId.get(link.toRegionId);
        const fromIndex = indexByRegionId.get(link.fromRegionId);
        const toIndex = indexByRegionId.get(link.toRegionId);

        if (!fromPosition || !toPosition) continue;

        const fromX = fromPosition[0] - centerX;
        const fromZ = fromPosition[2] - centerZ;
        const toX = toPosition[0] - centerX;
        const toZ = toPosition[2] - centerZ;
        const halfWidth = link.laneWidth / 2;
        const fromRegion = fromIndex === undefined ? undefined : regions[fromIndex];
        const toRegion = toIndex === undefined ? undefined : regions[toIndex];
        const routeDirection = routeDirectionOf(fromRegion, toRegion);
        const length = Math.hypot(toX - fromX, toZ - fromZ);
        const directionX = length > 0 ? (toX - fromX) / length : 0;
        const directionZ = length > 0 ? (toZ - fromZ) / length : 0;
        const fromTravel = fromRegion
            ? boxEdgeTravel(fromRegion.floorSize, directionX, directionZ)
            : 0;
        const toTravel = toRegion ? boxEdgeTravel(toRegion.floorSize, directionX, directionZ) : 0;

        linkPaths.push({
            fromX,
            fromZ,
            toX,
            toZ,
            halfWidth,
            spanCentre: fromTravel + (length - fromTravel - toTravel) * TERRAIN.linkStepRatio,
            fromElevation: fromPosition[1],
            toElevation: toPosition[1],
            ...climbOf(routeDirection, fromRegion, toRegion, linkIdOf(link)),
            routeDirection,
            fromRegionId: link.fromRegionId,
            toRegionId: link.toRegionId,
        });
    }

    return linkPaths;
}

export function plannedClimbs(
    features: readonly Pick<IFeaturePlan, "kind" | "anchorId" | "gapCount">[]
): ClimbResolver {
    const climbByLinkId = new Map<string, LinkClimb>();
    const openRadiusByRegionId = new Map<string, number>();
    const hillLinkIds = new Set<string>();
    for (const { kind, anchorId, gapCount } of features) {
        const { anchor, sight, space, traversal } = FEATURE_CONTRACTS[kind];
        if (anchor === "room") openRadiusByRegionId.set(anchorId, space.openRadius);
        else if (anchor === "link" && sight === "revealed") hillLinkIds.add(anchorId);
        const climbStyle = traversal?.climbStyle;
        if (climbStyle === undefined) continue;
        const traversalKind = isTraversalKind(kind) ? kind : null;
        if (climbStyle !== PLAIN_CLIMB.climbStyle || traversalKind !== null)
            climbByLinkId.set(anchorId, {
                ...PLAIN_CLIMB,
                climbStyle,
                traversalKind,
                gapCount: gapCount ?? PLAIN_CLIMB.gapCount,
            });
    }
    return (routeDirection, fromRegion, toRegion, linkId) => {
        const climb = climbByLinkId.get(linkId);
        if (climb) {
            const behind = routeDirection === -1 ? toRegion : fromRegion;
            return { ...climb, gateRegionId: behind?.regionId ?? null };
        }
        if (!fromRegion || !toRegion || !hillLinkIds.has(linkId)) return PLAIN_CLIMB;
        return {
            ...PLAIN_CLIMB,
            hill: linkHillBetween(
                fromRegion,
                toRegion,
                openRadiusByRegionId.get(fromRegion.regionId) ?? 0,
                openRadiusByRegionId.get(toRegion.regionId) ?? 0
            ),
        };
    };
}

export function spawnAndBossPoints(
    chapter: ChapterResponse,
    positionsByRegionId: Map<string, Vector3Tuple>,
    centerX: number,
    centerZ: number
): [number, number][] {
    const points: [number, number][] = [];

    for (const regionId of [chapter.spawnRegionId, chapter.bossRegionId]) {
        const position = positionsByRegionId.get(regionId);
        if (position) points.push([position[0] - centerX, position[2] - centerZ]);
    }

    return points;
}

export function campRegionsOf(chapter: ChapterResponse): IChapterRegion[] {
    const { spawnRegionId, bossRegionId, hiddenBossRegionId } = chapter;
    return chapter.regions.filter(
        ({ regionId, enemyCount }) =>
            enemyCount > 0 &&
            regionId !== spawnRegionId &&
            regionId !== bossRegionId &&
            regionId !== hiddenBossRegionId
    );
}

export function floorsByRegionId(
    regions: readonly IChapterRegion[],
    regionFloors: readonly IRegionFloor[]
): Map<string, IRegionFloor> {
    const floors = new Map<string, IRegionFloor>();
    for (let index = 0; index < regions.length; index += 1)
        floors.set(regions[index].regionId, regionFloors[index]);
    return floors;
}

export function planTraversalCuts(
    linkPaths: readonly ILinkPath[],
    terrainCellSize: number,
    heightProbe: Pick<ISurfaceHeightProbe, "elevationAt">
): IClaimStamp[] {
    const stamps: IClaimStamp[] = [];
    for (let index = 0; index < linkPaths.length; index += 1) {
        const corridor = linkPaths[index];
        if (corridor.traversalKind === null) continue;
        stamps.push(
            ...traversalStampsOf(
                corridor,
                corridor.traversalKind,
                index,
                terrainCellSize,
                heightProbe
            )
        );
    }
    return stamps;
}

export function gapWalkElevationOf(gapElevation: number): number {
    return gapElevation + CROSSING_SHAPE.gapDepth;
}

export function crossingHalfDepthOf(gapHalfDepth: number): number {
    return gapHalfDepth + metresToUnits(GAP_CROSSING.apronMetres);
}

function traversalStampsOf(
    corridor: ILinkPath,
    traversalKind: TraversalKind,
    linkIndex: number,
    terrainCellSize: number,
    heightProbe: Pick<ISurfaceHeightProbe, "elevationAt">
): IClaimStamp[] {
    const shape = TRAVERSAL_SHAPES[traversalKind];
    const gapSpan = gapSpanFor(shape.gapSpan, corridor.gapCount);
    const frame = segmentFrame(corridor.fromX, corridor.fromZ, corridor.toX, corridor.toZ);
    const centreAlong = corridor.spanCentre;
    const baseElevation = lerp(
        corridor.fromElevation,
        corridor.toElevation,
        centreAlong / frame.length
    );
    const crossingHalfDepth = crossingHalfDepthOf(gapSpan / 2);
    const yaw = yawFromDirection(frame.alongX, frame.alongZ);
    const openingHalfWidth = cutOpeningHalfWidth(TRAVERSAL_LANE_HALF_WIDTH, terrainCellSize);
    const boxAt = (role: StampRole, offset: number, halfWidth: number): IClaimStamp => ({
        centerX: corridor.fromX + frame.alongX * centreAlong + frame.acrossX * offset,
        centerZ: corridor.fromZ + frame.alongZ * centreAlong + frame.acrossZ * offset,
        halfWidth,
        halfDepth: crossingHalfDepth,
        yaw,
        elevation: baseElevation + BLOCKER_RISE,
        faceWidth: terrainCellSize,
        role,
        linkIndex,
        faceSide: 0,
    });
    const { face, gapRole } = shape;
    const faceTopOf = (box: IClaimStamp, rise: number): number => {
        let highestNearby = -Infinity;
        forEachStampSample(box, TERRAIN.linkStepFaceWidth + SPRINT_JUMP_REACH, (x, z) => {
            highestNearby = Math.max(highestNearby, heightProbe.elevationAt(x, z));
        });
        return Math.max(
            baseElevation + rise,
            highestNearby + JUMP_CLIMB.climbReach + JUMP_CLIMB.stepRise
        );
    };
    const faceFrame = faceFrameOf(corridor, shape, openingHalfWidth);
    const faces =
        face === null
            ? []
            : [-1, 1]
                  .map((side): IClaimStamp => ({
                      ...boxAt(
                          face.role,
                          (faceFrame.innerOffset + corridor.halfWidth) * side,
                          corridor.halfWidth
                      ),
                      faceWidth: shape.faceWidth,
                      faceSide: side,
                  }))
                  .map((stamp) => {
                      const box = {
                          ...stamp,
                          halfDepth:
                              stamp.halfDepth +
                              cutShapeOf(face.role, stamp.halfWidth, stamp.halfDepth).cornerRadius,
                      };
                      return { ...box, elevation: faceTopOf(box, face.rise) };
                  });
    const gapBox = boxAt(gapRole, 0, openingHalfWidth);
    const halfSpan = gapSpan / 2;
    const gapCut = cutShapeOf(gapRole, gapBox.halfWidth, halfSpan);
    const gap: IClaimStamp = {
        ...gapBox,
        halfDepth: halfSpan - (shape.hasLaneAcross ? 0 : gapCut.bulge + gapCut.growth / 2),
        elevation: baseElevation - shape.gapDepth,
        faceWidth: shape.faceWidth,
    };
    return [...faces, gap];
}

export function forEachStampSample(
    relief: OrientedBox,
    reach: number,
    visit: (worldX: number, worldZ: number) => void
): void {
    const { alongX, alongZ, acrossX, acrossZ } = yawFrame(relief.yaw);
    const reachAcross = relief.halfWidth + reach;
    const reachAlong = relief.halfDepth + reach;
    const acrossSteps = Math.max(Math.ceil((reachAcross * 2) / STAMP_SAMPLE_SPACING), 1);
    const alongSteps = Math.max(Math.ceil((reachAlong * 2) / STAMP_SAMPLE_SPACING), 1);

    for (let alongIndex = 0; alongIndex <= alongSteps; alongIndex += 1) {
        const along = lerp(-reachAlong, reachAlong, alongIndex / alongSteps);
        for (let acrossIndex = 0; acrossIndex <= acrossSteps; acrossIndex += 1) {
            const across = lerp(-reachAcross, reachAcross, acrossIndex / acrossSteps);
            visit(
                relief.centerX + acrossX * across + alongX * along,
                relief.centerZ + acrossZ * across + alongZ * along
            );
        }
    }
}

export function bandLaneHalfWidthOf(path: ILinkPath, cellSize: number): number {
    if (SEALED_ROOM_CLIMB_STYLES.has(path.climbStyle))
        return cutOpeningHalfWidth(GATE_HALF_WIDTH, cellSize);
    if (path.traversalKind === null) return path.halfWidth + cellDiagonalOf(cellSize);
    const shape = TRAVERSAL_SHAPES[path.traversalKind];
    const opening = cutOpeningHalfWidth(TRAVERSAL_LANE_HALF_WIDTH, cellSize);
    if (shape.face === null) return Math.max(path.halfWidth, opening);
    const { innerOffset, outerReach } = faceFrameOf(path, shape, opening);
    return innerOffset + path.halfWidth * 2 + outerReach;
}

function cellDiagonalOf(cellSize: number): number {
    return cellSize * Math.SQRT2;
}

function cutOpeningHalfWidth(laneHalfWidth: number, cellSize: number): number {
    return (
        laneHalfWidth +
        Math.max(
            cellSize * TERRAIN.openingMarginCells,
            cellDiagonalOf(cellSize) + TERRAIN.linkStepFaceWidth
        )
    );
}

export function laneCrossingOf(path: ILinkPath): ILaneCrossing {
    const { alongX, alongZ, length } = segmentFrame(path.fromX, path.fromZ, path.toX, path.toZ);
    const centre = path.spanCentre + stairsFootShift(path);
    return {
        x: path.fromX + alongX * centre,
        z: path.fromZ + alongZ * centre,
        alongX,
        alongZ,
        length,
    };
}

function faceFrameOf(
    corridor: ILinkPath,
    { gapRole, gapSpan, faceWidth, face }: ITraversalShape,
    openingHalfWidth: number
): { innerOffset: number; outerReach: number } {
    const gapCut = cutShapeOf(gapRole, openingHalfWidth, gapSpan / 2);
    const faceCut = face
        ? cutShapeOf(face.role, corridor.halfWidth, crossingHalfDepthOf(gapSpan / 2))
        : null;
    return {
        innerOffset: openingHalfWidth + gapCut.bulge + (faceCut?.bulge ?? 0) + faceWidth,
        outerReach: faceCut?.outerReach ?? 0,
    };
}

function isTraversalKind(kind: FeatureKind): kind is TraversalKind {
    return kind in TRAVERSAL_SHAPES;
}

function routeDirectionOf(
    from: IChapterRegion | undefined,
    to: IChapterRegion | undefined
): RouteDirection {
    if (from?.role !== "route" || to?.role !== "route") return 0;

    const step = to.routeIndex - from.routeIndex;
    if (step === 1) return 1;
    return step === -1 ? -1 : 0;
}

import type { Mesh, Vector2Tuple, Vector3, Vector3Tuple } from "three";
import {
    CorridorClimbStyle,
    type IRegionFloor,
    type ILinkPath,
    type IEdgeStrip,
    type IOpening,
    type IRegionLink,
    type IWaterCourse,
    type OccupantKind,
    type RouteDirection,
    type IRegionBox,
    type IClaimStamp,
    type IFeatureRules,
    type StampRole,
    type ISurfaceHeightProbe,
    type ITraversalShape,
    type TraversalKind,
} from "@/types/world";
import { passagePathWidth } from "@/world/terrain/TerrainGeneration";
import type { LandMap } from "@/world/terrain/LandMap";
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
import {
    metresToUnits,
    GATE_RULES,
    GAP_CROSSING,
    WALL_RUN,
    STAMP_STYLE,
    SEALED_ROOM_STYLES,
    TERRAIN,
} from "@/constants/world";
import {
    roomEdgeStripOf,
    FEATURE_CONTRACTS,
    linkIdOf,
    linkHillBetween,
    linkIndexByIdOf,
    stairsSpan,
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
    distanceOutsideBox,
    distanceOutsideOrientedBox,
    boxEdgeTravel,
    segmentInsideBoxRange,
    boxFromCentreAndSize,
    boxReach,
    boxYawAlong,
    cutShapeOf,
} from "@/lib/groundBoxes";
import { clamp, lerp, requireAbove, shortestAngleBetween, yawFromDirection } from "@/lib/helpers";
import {
    distanceToSegment,
    segmentFrame,
    segmentProjectionRatio,
    yawFrame,
    type ISegmentFrame,
} from "@/lib/lineGeometry";
import { createChannelReading, type WaterChannel } from "@/world/water/WaterChannel";

export const STAMP_SAMPLE_SPACING = TERRAIN.linkStepFaceWidth;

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
const SEALED_ROOM_CLIMB_STYLES: ReadonlySet<CorridorClimbStyle> = new Set(
    Object.values(SEALED_ROOM_STYLES)
);

interface ICorridorCut {
    centreAlong: number;
    halfDepth: number;
    baseElevation: number;
    elevation: number;
    laneHalfWidth: number;
    reachesBorder: boolean;
}

interface ICorridorCutFrame {
    cut: ICorridorCut;
    openingHalfWidth: number;
    boxAt: (offset: number, halfWidth: number) => IClaimStamp;
    gapOf: (role: StampRole, shape: ITraversalShape) => (box: IClaimStamp) => IClaimStamp;
    traversal: { shape: ITraversalShape; stamps: IClaimStamp[] } | null;
}

interface ISealedEntrance {
    floor: IRegionFloor;
    outX: number;
    outZ: number;
}

interface IReliefClearance {
    keepOut: readonly IRegionBox[];
    corridors: readonly ILinkPath[];
    excludedCorridorIndex?: number;
    waterChannel: WaterChannel | null;
    placed: readonly IClaimStamp[];
    terrainCellSize: number;
    panelReach: number;
    borderReach: number;
    heightProbe: Pick<ISurfaceHeightProbe, "footprintDistanceAt">;
}

interface IReliefPlanInput {
    linkPaths: readonly ILinkPath[];
    regionFloors: readonly IRegionFloor[];
    floorByRegionId: ReadonlyMap<string, IRegionFloor>;
    heightProbe: Pick<
        ISurfaceHeightProbe,
        "elevationAt" | "footprintDistanceAt" | "border" | "profileWidth"
    >;
    waterChannel: WaterChannel | null;
    terrainCellSize: number;
    bossRegionId: string;
    nextRandom: () => number;
}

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
    furthestDistance: number;
}

interface ILinkGeometry {
    linkPaths: ILinkPath[];
    regionLinks: IRegionLink[];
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

export interface IHazardVolume {
    centerX: number;
    centerZ: number;
    cosine: number;
    sine: number;
    halfWidth: number;
    halfDepth: number;
    killElevation: number;
    groundedKillElevation: number;
}

interface IOpeningLane {
    role: StampRole;
    from: number;
    to: number;
    halfWidth: number;
}

export class HazardZones {
    private static distanceOutside(volume: IHazardVolume, position: Vector3): number {
        return distanceOutsideOrientedBox(
            position.x - volume.centerX,
            position.z - volume.centerZ,
            volume.cosine,
            volume.sine,
            volume.halfWidth,
            volume.halfDepth
        );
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
            const reach = cellSize * BLOCKER_BAND.walkableReachCells;
            const isOnIsland = !landMap.forEachPointIn(
                x - cellSize,
                x + cellSize,
                z - cellSize,
                z + cellSize,
                (index) => !landMap.hasGroundAtPoint(index)
            );
            const cutDistance = this.cutDistanceAt(x, z);
            const isNearCut = cutDistance < clipDistance;
            const isOnGround =
                isOnIsland &&
                landMap.forEachPointIn(x - reach, x + reach, z - reach, z + reach, (index) =>
                    Number.isFinite(walkHeights[index])
                );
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

export function computeChapterCenter(regions: IChapterRegion[]): [number, number] {
    let centerX = 0;
    let centerZ = 0;
    const len = regions.length;

    if (len === 0) return [0, 0];

    for (let i = 0; i < len; i++) {
        const [x, z] = regions[i].mapPosition;
        centerX += x;
        centerZ += z;
    }

    return [centerX / len, centerZ / len];
}

export function buildRegionGeometry(
    regions: IChapterRegion[],
    centerX: number,
    centerZ: number,
    bossRegionId?: string
): IRegionGeometry {
    const len = regions.length;
    let furthestDistance = 0;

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
                    region.edge.kind === "guarded"
                )
            );

        const distance =
            Math.hypot(localX, localZ) + boxReach(floorBox.halfWidth, floorBox.halfDepth);
        if (distance > furthestDistance) furthestDistance = distance;
    }

    return { regionFloors, edgeStrips, furthestDistance };
}

export function buildLinkGeometry(
    pathways: IPlannedLink[],
    regions: IChapterRegion[],
    positionsByRegionId: Map<string, Vector3Tuple>,
    centerX: number,
    centerZ: number,
    climbOf: ClimbResolver
): ILinkGeometry {
    const linkPaths: ILinkPath[] = [];
    const regionLinks: IRegionLink[] = [];
    const indexByRegionId = new Map<string, number>();

    for (let i = 0, len = regions.length; i < len; i++) indexByRegionId.set(regions[i].regionId, i);

    for (let i = 0, len = pathways.length; i < len; i++) {
        const pathway = pathways[i];
        const fromPosition = positionsByRegionId.get(pathway.fromRegionId);
        const toPosition = positionsByRegionId.get(pathway.toRegionId);
        const fromIndex = indexByRegionId.get(pathway.fromRegionId);
        const toIndex = indexByRegionId.get(pathway.toRegionId);

        if (!fromPosition || !toPosition) continue;
        if (fromIndex !== undefined && toIndex !== undefined)
            regionLinks.push({ fromIndex, toIndex });

        const fromX = fromPosition[0] - centerX;
        const fromZ = fromPosition[2] - centerZ;
        const toX = toPosition[0] - centerX;
        const toZ = toPosition[2] - centerZ;
        const halfWidth = pathway.corridorWidth / 2;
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
            ...climbOf(routeDirection, fromRegion, toRegion, linkIdOf(pathway)),
            routeDirection,
            fromRegionId: pathway.fromRegionId,
            toRegionId: pathway.toRegionId,
        });
    }

    return { linkPaths, regionLinks };
}

export function rolledClimbs(nextRandom: () => number): ClimbResolver {
    return (routeDirection, fromRegion, toRegion) => {
        const roll = nextRandom();
        return (
            gateOf(routeDirection, fromRegion, toRegion, roll) ?? {
                ...PLAIN_CLIMB,
                climbStyle:
                    roll < TERRAIN.passageShare
                        ? CorridorClimbStyle.Passage
                        : CorridorClimbStyle.Ramp,
            }
        );
    };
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

export function buildReliefGeometry(input: IReliefPlanInput): IClaimStamp[] {
    return planCorridorBanks(input, planSealedRooms(input));
}

function openingLanesOf(
    linkPaths: readonly ILinkPath[],
    frames: readonly ISegmentFrame[],
    stamps: readonly IClaimStamp[]
): Map<number, IOpeningLane> {
    const lanes = new Map<number, IOpeningLane>();
    for (const relief of stamps) {
        const { linkIndex, role } = relief;
        if (linkIndex === null || !STAMP_STYLE[role].opensTraversal) continue;
        const { fromX, fromZ } = linkPaths[linkIndex];
        const { alongX, alongZ, acrossX, acrossZ } = frames[linkIndex];
        const offsetX = relief.centerX - fromX;
        const offsetZ = relief.centerZ - fromZ;
        const along = offsetX * alongX + offsetZ * alongZ;
        const across = Math.abs(offsetX * acrossX + offsetZ * acrossZ);
        const halfWidth = across < relief.halfWidth ? relief.halfWidth : across - relief.halfWidth;
        const lane = lanes.get(linkIndex);
        if (!lane) {
            lanes.set(linkIndex, {
                role,
                from: along - relief.halfDepth,
                to: along + relief.halfDepth,
                halfWidth,
            });
            continue;
        }
        lane.from = Math.min(lane.from, along - relief.halfDepth);
        lane.to = Math.max(lane.to, along + relief.halfDepth);
        lane.halfWidth = Math.min(lane.halfWidth, halfWidth);
    }
    return lanes;
}

export function buildOpenings(
    linkPaths: readonly ILinkPath[],
    floorByRegionId: ReadonlyMap<string, IRegionFloor>,
    stamps: readonly IClaimStamp[]
): IOpening[] {
    const frames = linkPaths.map(({ fromX, fromZ, toX, toZ }) =>
        segmentFrame(fromX, fromZ, toX, toZ)
    );
    const lanes = openingLanesOf(linkPaths, frames, stamps);
    const openings: IOpening[] = [];
    for (const [linkIndex, corridor] of linkPaths.entries()) {
        const { fromX, fromZ, toX, toZ } = corridor;
        const { alongX, alongZ, length } = frames[linkIndex];
        const lane = lanes.get(linkIndex);
        for (const side of [-1, 1]) {
            const regionId = side < 0 ? corridor.fromRegionId : corridor.toRegionId;
            const floor = floorByRegionId.get(regionId);
            const inside = floor ? segmentInsideBoxRange(fromX, fromZ, toX, toZ, floor) : null;
            const mouthAlong = length * (side < 0 ? (inside?.[1] ?? 0) : (inside?.[0] ?? 1));
            openings.push({
                kind: "mouth",
                role: null,
                linkIndex,
                regionId,
                x: fromX + alongX * mouthAlong,
                z: fromZ + alongZ * mouthAlong,
                facingX: alongX * side,
                facingZ: alongZ * side,
                laneHalfWidth: corridor.halfWidth,
            });
            if (!lane) continue;
            const endAlong = clamp(side < 0 ? lane.from : lane.to, 0, length);
            openings.push({
                kind: "end",
                role: lane.role,
                linkIndex,
                regionId,
                x: fromX + alongX * endAlong,
                z: fromZ + alongZ * endAlong,
                facingX: alongX * side,
                facingZ: alongZ * side,
                laneHalfWidth: lane.halfWidth,
            });
        }
    }
    return openings;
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
    const reservedRegionIds = new Set([
        chapter.spawnRegionId,
        chapter.bossRegionId,
        chapter.hiddenBossRegionId,
    ]);
    return chapter.regions.filter(
        (region) => !reservedRegionIds.has(region.regionId) && region.enemyCount > 0
    );
}

export function floorsByRegionId(
    regions: readonly IChapterRegion[],
    regionFloors: readonly IRegionFloor[]
): Map<string, IRegionFloor> {
    return new Map(regions.map(({ regionId }, index) => [regionId, regionFloors[index]]));
}

function planSealedRooms({
    linkPaths,
    regionFloors,
    floorByRegionId,
    heightProbe,
    waterChannel,
    terrainCellSize,
}: IReliefPlanInput): IClaimStamp[] {
    const thickness = metresToUnits(GATE_RULES.depthMetres);
    const openingHalfWidth = cutOpeningHalfWidth(GATE_HALF_WIDTH, terrainCellSize);
    const borderReach = heightProbe.border.flatReach + heightProbe.profileWidth;
    const insetSteps = TERRAIN.reliefWidthSteps;

    const placed: IClaimStamp[] = [];
    for (const [linkIndex, corridor] of linkPaths.entries()) {
        const entrance = sealedEntranceOf(corridor, floorByRegionId);
        if (!entrance) continue;
        const { floor, outX, outZ } = entrance;
        const approachFloor = floorByRegionId.get(corridor.gateRegionId ?? "");
        const top =
            Math.max(floor.floorElevation, approachFloor?.floorElevation ?? -Infinity) +
            BLOCKER_RISE;
        const acrossX = outZ;
        const acrossZ = -outX;
        const yaw = yawFromDirection(outX, outZ);
        const keepOut = regionFloors.filter((other) => other !== floor);
        const floorAlong = floor.halfWidth * Math.abs(outX) + floor.halfDepth * Math.abs(outZ);
        const floorAcross =
            floor.halfWidth * Math.abs(acrossX) + floor.halfDepth * Math.abs(acrossZ);
        const tierStep =
            JUMP_CLIMB.climbReach +
            JUMP_CLIMB.stepRise +
            metresToUnits(STAMP_STYLE.sealTier.crownMetres);
        const ringAt = (
            inset: number,
            wallTop: number,
            landLevel: number,
            tierCount: number
        ): IClaimStamp[] => {
            const innerAlong = floorAlong + terrainCellSize - inset;
            const innerAcross = floorAcross + terrainCellSize - inset;
            const box = (
                along: number,
                across: number,
                halfAcross: number,
                halfAlong: number,
                role: StampRole,
                elevation = wallTop
            ): IClaimStamp => ({
                centerX: floor.centerX + outX * along + acrossX * across,
                centerZ: floor.centerZ + outZ * along + acrossZ * across,
                halfWidth: halfAcross,
                halfDepth: halfAlong,
                yaw,
                elevation,
                faceWidth: TERRAIN.linkStepFaceWidth,
                role,
                linkIndex,
                faceSide: 0,
            });
            const wall = (
                along: number,
                across: number,
                halfAcross: number,
                halfAlong: number,
                outwardAlong: number,
                outwardAcross: number
            ): IClaimStamp[] => {
                let reached = thickness / 2;
                return [
                    box(along, across, halfAcross, halfAlong, "sealRing"),
                    ...TERRAIN.sealTiers.slice(0, tierCount).map(({ widthMetres }, tierIndex) => {
                        const width = metresToUnits(widthMetres);
                        const distance = reached + width / 2;
                        reached += width;
                        return box(
                            along + outwardAlong * distance,
                            across + outwardAcross * distance,
                            outwardAcross === 0 ? halfAcross : width / 2,
                            outwardAlong === 0 ? halfAlong : width / 2,
                            "sealTier",
                            landLevel + (tierCount + 1 - tierIndex) * tierStep
                        );
                    }),
                ];
            };
            const frontAlong = innerAlong + thickness / 2;
            const sideHalfAlong = innerAlong + thickness;
            const sideAcross = innerAcross + thickness / 2;
            const frontHalf = (innerAcross - openingHalfWidth) / 2;
            const fronts =
                frontHalf > 0
                    ? [-1, 1].map((side) =>
                          wall(
                              frontAlong,
                              side * (openingHalfWidth + frontHalf),
                              frontHalf,
                              thickness / 2,
                              1,
                              0
                          )
                      )
                    : [];
            return [
                ...fronts.flat(),
                ...wall(-frontAlong, 0, innerAcross, thickness / 2, -1, 0),
                ...wall(0, sideAcross, thickness / 2, sideHalfAlong, 0, 1),
                ...wall(0, -sideAcross, thickness / 2, sideHalfAlong, 0, -1),
                box(frontAlong, 0, GATE_HALF_WIDTH, thickness / 2, "gateOpening", top),
            ];
        };
        const maxWallTop = top + BLOCKER_RISE * GATE_RULES.extraWallRises;
        const standAboveLand = (inset: number): IClaimStamp[] | null => {
            let landLevel = -Infinity;

            for (const relief of ringAt(inset, top, 0, TERRAIN.sealTiers.length)) {
                if (relief.role === "gateOpening") continue;

                forEachStampSample(relief, SPRINT_JUMP_REACH, (x, z) => {
                    if (heightProbe.footprintDistanceAt(x, z) <= borderReach) {
                        landLevel = Math.max(landLevel, heightProbe.elevationAt(x, z));
                    }
                });
            }

            const tierCount = Math.min(
                TERRAIN.sealTiers.length,
                Math.floor((maxWallTop - landLevel) / tierStep) - 2
            );
            if (tierCount < 0) return null;
            return ringAt(
                inset,
                Math.max(top, landLevel + (tierCount + 2) * tierStep),
                landLevel,
                tierCount
            );
        };
        const isClear = (relief: IClaimStamp) =>
            reliefIsClear(relief, {
                keepOut,
                corridors: linkPaths,
                excludedCorridorIndex: linkIndex,
                waterChannel,
                placed,
                terrainCellSize,
                panelReach: metresToUnits(STAMP_STYLE[relief.role].growthMetres) - terrainCellSize,
                borderReach,
                heightProbe,
            });
        for (let step = 0; step <= insetSteps; step += 1) {
            const candidate = standAboveLand((thickness * step) / insetSteps);
            if (!candidate?.every((relief) => relief.role === "sealTier" || isClear(relief)))
                continue;
            const ring = candidate.filter(
                (relief) => relief.role !== "sealTier" || isClear(relief)
            );
            placed.push(...ring);
            break;
        }
    }
    return placed;
}

function planCorridorBanks(
    {
        linkPaths,
        regionFloors,
        heightProbe,
        waterChannel,
        terrainCellSize,
        bossRegionId,
    }: IReliefPlanInput,
    enclosures: readonly IClaimStamp[]
): IClaimStamp[] {
    const widthSteps = TERRAIN.reliefWidthSteps;
    const borderReach = heightProbe.border.flatReach + heightProbe.profileWidth;

    const placed = [...enclosures];
    for (const [linkIndex, corridor] of linkPaths.entries()) {
        const cutFrame = corridorCutFrameOf(
            corridor,
            linkIndex,
            terrainCellSize,
            bossRegionId,
            heightProbe
        );
        if (!cutFrame) continue;
        const { cut, openingHalfWidth, boxAt, gapOf, traversal } = cutFrame;
        const reach = cut.reachesBorder
            ? borderReach
            : corridor.halfWidth * TERRAIN.corridorBankWidthRatio;

        const isClear = (relief: IClaimStamp, keepOut: readonly IRegionBox[]) =>
            reliefIsClear(relief, {
                keepOut,
                corridors: linkPaths,
                excludedCorridorIndex: linkIndex,
                waterChannel,
                placed,
                terrainCellSize,
                panelReach: -terrainCellSize,
                borderReach,
                heightProbe,
            });
        const widest = (
            side: number,
            shape: (box: IClaimStamp) => IClaimStamp,
            keepOut: readonly IRegionBox[]
        ) =>
            Array.from({ length: widthSteps }, (_, step) => {
                const width = reach * (1 - step / widthSteps);
                return shape(boxAt((openingHalfWidth + width / 2) * side, width / 2));
            }).find((box) => isClear(box, keepOut)) ?? [];
        if (traversal) {
            const flankOf = gapOf("crossingFlank", traversal.shape);
            const minimumFlankHalfDepth = (SPRINT_JUMP_REACH * GAP_CROSSING.flankOfSprintJump) / 2;
            const closedFlank = (side: number): IClaimStamp | IClaimStamp[] => {
                const full = flankOf(boxAt((openingHalfWidth + reach / 2) * side, reach / 2));
                const trimmed = Array.from({ length: widthSteps }, (_, step) => ({
                    ...full,
                    halfDepth: lerp(
                        full.halfDepth,
                        Math.min(full.halfDepth, minimumFlankHalfDepth),
                        step / (widthSteps - 1)
                    ),
                })).find((box) => isClear(box, regionFloors));
                return trimmed ?? widest(side, flankOf, regionFloors);
            };
            const flanks = [-1, 1].flatMap(closedFlank);
            placed.push(...traversal.stamps, ...flanks);
            continue;
        }
        const keepOut = regionFloors.filter((floor) => floor.floorElevation < cut.elevation);
        placed.push(...[-1, 1].flatMap((side) => widest(side, (box) => box, keepOut)));
    }
    return placed;
}

export function planTraversalCuts(
    linkPaths: readonly ILinkPath[],
    terrainCellSize: number,
    bossRegionId: string,
    heightProbe: Pick<ISurfaceHeightProbe, "elevationAt">
): IClaimStamp[] {
    return linkPaths.flatMap((corridor, linkIndex) =>
        corridor.traversalKind === null
            ? []
            : (corridorCutFrameOf(corridor, linkIndex, terrainCellSize, bossRegionId, heightProbe)
                  ?.traversal?.stamps ?? [])
    );
}

export function gapWalkElevationOf(gapElevation: number): number {
    return gapElevation + CROSSING_SHAPE.gapDepth;
}

export function crossingHalfDepthOf(gapHalfDepth: number): number {
    return gapHalfDepth + metresToUnits(GAP_CROSSING.apronMetres);
}

function corridorCutFrameOf(
    corridor: ILinkPath,
    linkIndex: number,
    terrainCellSize: number,
    bossRegionId: string,
    heightProbe: Pick<ISurfaceHeightProbe, "elevationAt">
): ICorridorCutFrame | null {
    const frame = segmentFrame(corridor.fromX, corridor.fromZ, corridor.toX, corridor.toZ);
    const cut = corridorCutOf(corridor, bossRegionId);
    if (!cut) return null;
    const openingHalfWidth = cutOpeningHalfWidth(cut.laneHalfWidth, terrainCellSize);
    const boxAt = (offset: number, halfWidth: number): IClaimStamp => ({
        centerX: corridor.fromX + frame.alongX * cut.centreAlong + frame.acrossX * offset,
        centerZ: corridor.fromZ + frame.alongZ * cut.centreAlong + frame.acrossZ * offset,
        halfWidth,
        halfDepth: cut.halfDepth,
        yaw: yawFromDirection(frame.alongX, frame.alongZ),
        elevation: cut.elevation,
        faceWidth: terrainCellSize,
        role: "corridorBank",
        linkIndex,
        faceSide: 0,
    });
    const gapOf =
        (role: StampRole, shape: ITraversalShape) =>
        (box: IClaimStamp): IClaimStamp => {
            const halfSpan = gapSpanFor(shape.gapSpan, corridor.gapCount) / 2;
            const gapCut = cutShapeOf(role, box.halfWidth, halfSpan);
            return {
                ...box,
                halfDepth: halfSpan - (shape.hasLaneAcross ? 0 : gapCut.bulge + gapCut.growth / 2),
                elevation: cut.baseElevation - shape.gapDepth,
                faceWidth: shape.faceWidth,
                role,
            };
        };
    const frameParts = { cut, openingHalfWidth, boxAt, gapOf };
    if (corridor.traversalKind === null) return { ...frameParts, traversal: null };
    const shape = TRAVERSAL_SHAPES[corridor.traversalKind];
    const { face } = shape;
    const faceTopOf = (box: IClaimStamp, rise: number): number => {
        let highestNearby = -Infinity;
        forEachStampSample(box, TERRAIN.linkStepFaceWidth + SPRINT_JUMP_REACH, (x, z) => {
            highestNearby = Math.max(highestNearby, heightProbe.elevationAt(x, z));
        });
        return Math.max(
            cut.baseElevation + rise,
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
                          (faceFrame.innerOffset + corridor.halfWidth) * side,
                          corridor.halfWidth
                      ),
                      faceWidth: shape.faceWidth,
                      role: face.role,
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
    const gap = gapOf(shape.gapRole, shape)(boxAt(0, openingHalfWidth));
    return { ...frameParts, traversal: { shape, stamps: [...faces, gap] } };
}

function reliefIsClear(
    relief: IClaimStamp,
    {
        keepOut,
        corridors,
        excludedCorridorIndex = -1,
        waterChannel,
        placed,
        terrainCellSize,
        panelReach,
        borderReach,
        heightProbe,
    }: IReliefClearance
): boolean {
    const reading = createChannelReading();
    const margin = STAMP_SAMPLE_SPACING / 2;
    const placedCount = placed.length;
    const placedCosines = new Float64Array(placedCount);
    const placedSines = new Float64Array(placedCount);
    for (let index = 0; index < placedCount; index += 1) {
        placedCosines[index] = Math.cos(placed[index].yaw);
        placedSines[index] = Math.sin(placed[index].yaw);
    }

    return everyReliefSamplePoint(relief, relief.faceWidth + panelReach, (x, z) => {
        if (!(heightProbe.footprintDistanceAt(x, z) <= borderReach)) return false;

        for (let index = 0; index < keepOut.length; index += 1) {
            const box = keepOut[index];
            if (
                distanceOutsideBox(x, z, box.centerX, box.centerZ, box.halfWidth, box.halfDepth) <=
                margin
            )
                return false;
        }

        for (let index = 0; index < corridors.length; index += 1) {
            if (index === excludedCorridorIndex) continue;
            const corridor = corridors[index];
            if (
                distanceToSegment(
                    x,
                    z,
                    corridor.fromX,
                    corridor.fromZ,
                    corridor.toX,
                    corridor.toZ
                ) <=
                corridor.halfWidth + TERRAIN.linkStepFaceWidth + margin
            )
                return false;
        }

        if (waterChannel && !((waterChannel.readInto(x, z, reading).bankBlend ?? 0) <= 0))
            return false;

        for (let index = 0; index < placedCount; index += 1) {
            const other = placed[index];
            if (
                distanceOutsideOrientedBox(
                    x - other.centerX,
                    z - other.centerZ,
                    placedCosines[index],
                    placedSines[index],
                    other.halfWidth + other.faceWidth + terrainCellSize,
                    other.halfDepth + other.faceWidth + terrainCellSize
                ) <= margin
            )
                return false;
        }
        return true;
    });
}

function everyReliefSamplePoint(
    relief: OrientedBox,
    reach: number,
    accept: (worldX: number, worldZ: number) => boolean
): boolean {
    const { alongX, alongZ, acrossX, acrossZ } = yawFrame(relief.yaw);
    const reachAcross = relief.halfWidth + reach;
    const reachAlong = relief.halfDepth + reach;
    const acrossSteps = Math.max(Math.ceil((reachAcross * 2) / STAMP_SAMPLE_SPACING), 1);
    const alongSteps = Math.max(Math.ceil((reachAlong * 2) / STAMP_SAMPLE_SPACING), 1);

    for (let alongIndex = 0; alongIndex <= alongSteps; alongIndex += 1) {
        const along = lerp(-reachAlong, reachAlong, alongIndex / alongSteps);

        for (let acrossIndex = 0; acrossIndex <= acrossSteps; acrossIndex += 1) {
            const across = lerp(-reachAcross, reachAcross, acrossIndex / acrossSteps);
            if (
                !accept(
                    relief.centerX + acrossX * across + alongX * along,
                    relief.centerZ + acrossZ * across + alongZ * along
                )
            )
                return false;
        }
    }
    return true;
}

export function forEachStampSample(
    relief: OrientedBox,
    reach: number,
    visit: (worldX: number, worldZ: number) => void
): void {
    everyReliefSamplePoint(relief, reach, (x, z) => {
        visit(x, z);
        return true;
    });
}

function gateOf(
    routeDirection: RouteDirection,
    from: IChapterRegion | undefined,
    to: IChapterRegion | undefined,
    roll: number
): LinkClimb | null {
    const behind = routeDirection === 1 ? from : routeDirection === -1 ? to : undefined;
    if (behind?.purpose === "dangerCrossing")
        return {
            ...PLAIN_CLIMB,
            climbStyle: CorridorClimbStyle.Crossing,
            gateRegionId: behind.regionId,
            traversalKind: GAP_CROSSING.kinds[Math.floor(roll * GAP_CROSSING.kinds.length)] ?? null,
        };
    if (!from || !to) return null;
    const sealedRoom = [to, from].find(
        (region) => SEALED_ROOM_STYLES[region.purpose] !== undefined
    );
    const climbStyle = sealedRoom && SEALED_ROOM_STYLES[sealedRoom.purpose];
    if (!sealedRoom || !climbStyle) return null;
    return {
        ...PLAIN_CLIMB,
        climbStyle,
        gateRegionId: (sealedRoom === to ? from : to).regionId,
    };
}

export function bandLaneHalfWidthOf(path: ILinkPath, cellSize: number): number {
    if (SEALED_ROOM_CLIMB_STYLES.has(path.climbStyle))
        return cutOpeningHalfWidth(GATE_HALF_WIDTH, cellSize);
    if (path.traversalKind === null) return path.halfWidth;
    const shape = TRAVERSAL_SHAPES[path.traversalKind];
    const opening = cutOpeningHalfWidth(
        traversalCutOf(path, gapSpanFor(shape.gapSpan, path.gapCount)).laneHalfWidth,
        cellSize
    );
    if (shape.face === null) return Math.max(path.halfWidth, opening);
    const { innerOffset, outerReach } = faceFrameOf(path, shape, opening);
    return innerOffset + path.halfWidth * 2 + outerReach;
}

export function cutOpeningHalfWidth(laneHalfWidth: number, cellSize: number): number {
    return (
        laneHalfWidth +
        Math.max(
            cellSize * TERRAIN.openingMarginCells,
            cellSize * Math.SQRT2 + TERRAIN.linkStepFaceWidth
        )
    );
}

export function laneCrossingOf(path: ILinkPath): ILaneCrossing {
    const { alongX, alongZ, length } = segmentFrame(path.fromX, path.fromZ, path.toX, path.toZ);
    const { centre } = stairsSpan(path);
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

function sealedEntranceOf(
    corridor: ILinkPath,
    floorByRegionId: ReadonlyMap<string, IRegionFloor>
): ISealedEntrance | null {
    if (!SEALED_ROOM_CLIMB_STYLES.has(corridor.climbStyle)) return null;
    const secretIsTo = corridor.gateRegionId === corridor.fromRegionId;
    const floor = floorByRegionId.get(secretIsTo ? corridor.toRegionId : corridor.fromRegionId);
    if (!floor) return null;

    const direction = secretIsTo ? -1 : 1;
    const { alongX, alongZ, length } = segmentFrame(
        corridor.fromX,
        corridor.fromZ,
        corridor.toX,
        corridor.toZ
    );
    if (length === 0) return null;
    return { floor, outX: alongX * direction, outZ: alongZ * direction };
}

function corridorCutOf(corridor: ILinkPath, bossRegionId: string): ICorridorCut | null {
    if (corridor.traversalKind !== null)
        return traversalCutOf(
            corridor,
            gapSpanFor(TRAVERSAL_SHAPES[corridor.traversalKind].gapSpan, corridor.gapCount)
        );
    const rise = corridor.toElevation - corridor.fromElevation;
    const { centre, halfRun } = stairsSpan(corridor);
    if (corridor.climbStyle !== CorridorClimbStyle.Passage || rise === 0) return null;
    return {
        centreAlong: centre + (Math.sign(rise) * corridor.halfWidth) / 2,
        halfDepth: halfRun + corridor.halfWidth / 2,
        baseElevation: Math.min(corridor.fromElevation, corridor.toElevation),
        elevation: Math.max(corridor.fromElevation, corridor.toElevation),
        laneHalfWidth: passagePathWidth(corridor, bossRegionId) / 2,
        reachesBorder: false,
    };
}

export function traversalCutOf(corridor: ILinkPath, gapSpan: number): ICorridorCut {
    const { centre } = stairsSpan(corridor);
    const { length } = segmentFrame(corridor.fromX, corridor.fromZ, corridor.toX, corridor.toZ);
    const baseElevation = lerp(corridor.fromElevation, corridor.toElevation, centre / length);
    return {
        centreAlong: centre,
        halfDepth: crossingHalfDepthOf(gapSpan / 2),
        baseElevation,
        elevation: baseElevation + BLOCKER_RISE,
        laneHalfWidth: metresToUnits(GAP_CROSSING.laneMetres) / 2,
        reachesBorder: true,
    };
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

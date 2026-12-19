import type { IEdgeLane, IBoxFrame } from "@/types/world";
import type { IFeaturePlan } from "@/types/realm";
import { createSeededRandom, derivedSeed } from "@/lib/helpers";
import {
    FEATURE_CONTRACTS,
    RIVER_BAND_HALF_WIDTH,
    RIVER_EXIT_HALF_WIDTH,
    featureIdOf,
} from "@/constants/realm";
import { boxFrameOf, boxFrameGap } from "@/lib/groundBoxes";
import { WATER_CHANNEL } from "@/constants/world";
import { distanceToPolylineSquared, segmentFrame } from "@/lib/lineGeometry";
import type {
    ILinkPlan,
    BandClaim,
    IEdgeAim,
    IRoomPlan,
} from "@/services/realm/worldPlanner/WorldPlanner";
import {
    ClaimSpace,
    laneHalfWidthOf,
    canOpenEdge,
    roomSizeOrder,
    bandClaimOf,
    stepOf,
    fordClaimOf,
} from "@/services/realm/worldPlanner/PlanBasics";

interface IRiverCrossing {
    link: ILinkPlan;
    claim: BandClaim;
}

interface IRiverCourse {
    anchors: [number, number][];
    band: BandClaim[];
    fords: IRiverCrossing[];
}

interface IRiverExit extends IEdgeAim {
    lane: IEdgeLane;
}

export interface IRiverPlan {
    features: IFeaturePlan[];
    room: IRoomPlan;
    exits: IRiverExit[];
}

export class RiverPlanner {
    private readonly laneHalfByRoom: Float64Array;

    constructor(
        private readonly rooms: readonly IRoomPlan[],
        private readonly links: readonly ILinkPlan[],
        private readonly space: ClaimSpace,
        private readonly seed: number
    ) {
        this.laneHalfByRoom = new Float64Array(rooms.length);
        for (const link of links) {
            const half = laneHalfWidthOf(link);
            this.laneHalfByRoom[link.from.index] = Math.max(
                this.laneHalfByRoom[link.from.index],
                half
            );
            this.laneHalfByRoom[link.to.index] = Math.max(this.laneHalfByRoom[link.to.index], half);
        }
    }

    *plans(): Generator<IRiverPlan> {
        const firstSide = createSeededRandom(this.seed)() < 0.5 ? 1 : -1;
        const candidates = this.rooms
            .filter(({ kind }) => kind !== "start" && !FEATURE_CONTRACTS[kind].hostsBoss)
            .sort(
                (first, second) =>
                    Number(canOpenEdge(second)) - Number(canOpenEdge(first)) ||
                    roomSizeOrder(first, second)
            );
        for (const room of candidates)
            for (const side of [firstSide, -firstSide]) {
                const course = this.courseOf(room, side);
                if (course)
                    yield {
                        features: this.featuresOf(room, course),
                        room,
                        exits: this.exitsOf(room, course.anchors),
                    };
            }
    }

    private courseOf(room: IRoomPlan, side: number): IRiverCourse | null {
        const anchors = this.anchorsOf(room, side);
        const band = anchors.slice(1).map((to, index) => bandClaimOf(anchors[index], to));
        const frames = band.map((claim) => boxFrameOf(claim, claim.yaw));
        const isOnBank = (frame: IBoxFrame): boolean =>
            frames.some((segment) => boxFrameGap(segment, frame) < WATER_CHANNEL.bankWidth);
        const overlaps = (frame: IBoxFrame): boolean =>
            frames.some((segment) => boxFrameGap(segment, frame) <= 0);
        for (const other of this.rooms)
            if (other !== room && isOnBank(this.space.entries[other.entry].frame)) return null;
        if (this.space.drops.some(({ frame }) => isOnBank(frame))) return null;
        const { keepsCore, openRadius } = FEATURE_CONTRACTS[room.kind].space;
        if (keepsCore) {
            const [centerX, centerZ] = room.region.mapPosition;
            const dryReach = openRadius + RIVER_BAND_HALF_WIDTH + WATER_CHANNEL.shoreReach;
            if (Math.sqrt(distanceToPolylineSquared(centerX, centerZ, anchors)) < dryReach)
                return null;
        }
        const fords: IRiverCrossing[] = [];
        for (const link of this.links) {
            const frame = this.space.entries[link.entry].frame;
            if (link.kind !== null || link.hill !== null) {
                if (isOnBank(frame)) return null;
                continue;
            }
            if (!overlaps(frame)) continue;
            const claim = stepOf(link) === 0 ? fordClaimOf(link, anchors) : null;
            if (claim === null) return null;
            fords.push({ link, claim });
        }
        return { anchors, band, fords };
    }

    private exitsOf(room: IRoomPlan, anchors: readonly [number, number][]): IRiverExit[] {
        const [centerX, centerZ] = room.region.mapPosition;
        const last = anchors.length - 1;
        return [
            [0, 1],
            [last, last - 1],
        ].map(([end, adjacent]): IRiverExit => {
            const [endX, endZ] = anchors[end];
            const { alongX, alongZ } = segmentFrame(
                anchors[adjacent][0],
                anchors[adjacent][1],
                endX,
                endZ
            );
            return {
                outward: [alongX, alongZ],
                lane: {
                    lateral: (endZ - centerZ) * alongX - (endX - centerX) * alongZ,
                    halfWidth: RIVER_EXIT_HALF_WIDTH,
                },
            };
        });
    }

    private anchorsOf(room: IRoomPlan, side: number): [number, number][] {
        const [centerX, centerZ] = room.region.mapPosition;
        const [width, depth] = room.region.floorSize;
        const isWiderAlongX = width >= depth;
        const reach = Math.max(width, depth) / 2;
        const { keepsCore, openRadius } = FEATURE_CONTRACTS[room.kind].space;
        const beside = RIVER_BAND_HALF_WIDTH + WATER_CHANNEL.shoreReach;
        const offset =
            side *
            Math.max(beside + this.laneHalfByRoom[room.index], keepsCore ? openRadius + beside : 0);
        return [-reach, 0, reach].map((along): [number, number] =>
            isWiderAlongX
                ? [centerX + along, centerZ + offset]
                : [centerX + offset, centerZ + along]
        );
    }

    private featuresOf(room: IRoomPlan, { band, fords }: IRiverCourse): IFeaturePlan[] {
        const anchorId = room.region.regionId;
        const featureId = featureIdOf("river", anchorId);
        return [
            {
                featureId,
                kind: "river",
                anchorId,
                seed: this.seed,
                level: null,
                gapCount: null,
                claims: band.map((claim) => ({ ...claim, featureId })),
                entrances: [],
                repairs: [],
            },
            ...fords.map(({ link, claim }): IFeaturePlan => {
                const fordId = featureIdOf("ford", link.id);
                return {
                    featureId: fordId,
                    kind: "ford",
                    anchorId: link.id,
                    seed: derivedSeed(this.seed, "ford", link.id),
                    level: null,
                    gapCount: null,
                    claims: [{ ...claim, featureId: fordId }],
                    entrances: [],
                    repairs: [],
                };
            }),
        ];
    }
}

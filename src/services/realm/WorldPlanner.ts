import "server-only";
import {
    EDGE_RULES,
    FEATURE_CONTRACTS,
    FEATURE_KINDS,
    FEATURE_RULES,
    PLAN_BOUNDARY_MARGIN,
    PLAIN_LINK_LENGTH,
    PURPOSE_OF_KIND,
    RIVER_BAND_HALF_WIDTH,
    REGION_DESIGN,
    RING_RULES,
    roomEdgeStripOf,
    edgeClaimOf,
    ROUTE_DESIGN,
    SPACE_BUDGET,
    hillEndOf,
    hillHalfReachOf,
    hillRunOf,
    linkHillBetween,
    linkIdOf,
    regionCuesOf,
} from "@/constants/realm";
import { SPRINT_JUMP_REACH, gapSpanFor } from "@/constants/player";
import { WATER_CHANNEL, metresToUnits } from "@/constants/world";
import { ERRORS, HttpStatus, PLAN_CHECK_TEXT } from "@/constants/strings";
import { HttpError } from "@/lib/ResponseWrapper";
import { distanceToSegment, segmentCrossingShare, segmentFrame } from "@/lib/lineGeometry";
import {
    boxEdgeTravel,
    boxFrameGap,
    boxFrameOf,
    boxFromCentreAndSize,
    boxReach,
    boxYawAlong,
} from "@/lib/groundBoxes";
import {
    FULL_TURN,
    QUARTER_TURN,
    createSeededRandom,
    derivedSeed,
    lerp,
    pickRandom,
    preferenceScore,
    randomOffset,
    rankShares,
    valueInRange,
    wrapTurn,
    type RandomSource,
} from "@/lib/helpers";
import {
    arrangeRoute,
    buildPathway,
    edgeKindOf,
    enemyCountFor,
    floorAcrossMetres,
    isFightPurpose,
    measureEdgeClearance,
    resolveRouteHeadingAt,
    selectChapterRegions,
    sideRoomHosts,
} from "@/services/realm/RegionPacker";
import type { IChapterGeometry } from "@/services/realm/RegionPacker";
import type {
    FeatureCue,
    FeatureKind,
    IChapterRegion,
    IFeatureClaim,
    IFeatureContract,
    IFeaturePlan,
    IFeatureCheck,
    IGithubFile,
    IGithubTree,
    IPlanBoundary,
    IPlanEntrance,
    IPlannedLink,
    IRingStretch,
    IWorldPlan,
    RingKind,
    CheckKind,
    RepairStep,
} from "@/types/realm";
import type { IBoxFrame, ILinkHill } from "@/types/world";

const [LOWEST_LEVEL, HIGHEST_LEVEL] = ROUTE_DESIGN.terraceLevelRange;

const LEVEL_COUNT = HIGHEST_LEVEL - LOWEST_LEVEL + 1;

const PLAIN_LEVEL_STEPS = [...new Set(ROUTE_DESIGN.terraceLevelSteps)];

const TURN_WINDOW: readonly [number, number] = [
    ROUTE_DESIGN.minTurnAngle,
    ROUTE_DESIGN.maxTurnAngle,
];

const LANE_CLEARANCE = Math.max(ROUTE_DESIGN.linkClearance, SPRINT_JUMP_REACH);

const EDGE_CLEAR_LENGTH = metresToUnits(EDGE_RULES.clearMetres);

const EDGE_SIDE_CLEAR = metresToUnits(EDGE_RULES.sideClearMetres);

const ROUTE_ROOM_KINDS = FEATURE_KINDS.filter((kind) => {
    const { anchor, placement } = FEATURE_CONTRACTS[kind];
    return anchor === "room" && placement.onRoute && placement.perChapter[1] > 0;
});

const ROUTE_LINK_KINDS = FEATURE_KINDS.filter((kind) => {
    const { anchor, placement, traversal } = FEATURE_CONTRACTS[kind];
    return (
        anchor === "link" && placement.onRoute && placement.perChapter[1] > 0 && traversal !== null
    );
});

type FeatureCues = Record<FeatureCue, number>;

type ServerCheck = Extract<CheckKind, "overlap" | "oneRoute" | "levels">;

interface IPlannedChapter extends IChapterGeometry {
    plan: IWorldPlan;
}

interface IRoomPlan {
    index: number;
    region: IChapterRegion;
    kind: FeatureKind;
    seed: number;
    cues: FeatureCues;
    host: IRoomPlan | null;
    entry: number;
    outward: [number, number] | null;
    attempts: number;
    repairs: RepairStep[];
}

interface ILinkPlan {
    id: string;
    from: IRoomPlan;
    to: IRoomPlan;
    kind: FeatureKind | null;
    seed: number;
    link: IPlannedLink;
    hill: ILinkHill | null;
    entry: number;
    tried: Set<string>;
    repairs: RepairStep[];
}

interface IClaimEntry {
    frame: IBoxFrame;
    reach: number;
    first: number;
    second: number;
    isLane: boolean;
    clearance: number;
    linked: number[];
}

interface ILaneGeometry {
    fromPoint: [number, number];
    toPoint: [number, number];
    directionX: number;
    directionZ: number;
    length: number;
}

type BandClaim = Omit<IFeatureClaim, "featureId">;

interface IRingPiece {
    start: number;
    length: number;
    kind: RingKind | null;
}

interface IRiverCrossing {
    link: ILinkPlan;
    claim: BandClaim;
}

interface IRiverCourse {
    band: BandClaim[];
    fords: IRiverCrossing[];
}

abstract class FeaturePlanner {
    readonly contract: IFeatureContract;

    constructor(readonly kind: FeatureKind) {
        this.contract = FEATURE_CONTRACTS[kind];
    }

    abstract score(cues: FeatureCues): number;

    abstract roomNeed(region: IChapterRegion): number;

    abstract linkLength(gapCount: number): number;

    abstract canRepair(step: RepairStep): boolean;
}

class ContractPlanner extends FeaturePlanner {
    private readonly isCamp = FEATURE_RULES.campKinds.some((kind) => kind === this.kind);

    score(cues: FeatureCues): number {
        return preferenceScore(this.contract.score, (cue) => cues[cue]);
    }

    roomNeed(region: IChapterRegion): number {
        const { floorRadius, cameraRoom } = this.contract.space;
        const across = 2 * Math.max(floorRadius, cameraRoom);
        return this.isCamp ? Math.max(across, metresToUnits(floorAcrossMetres(region))) : across;
    }

    linkLength(gapCount: number): number {
        const { traversal, space } = this.contract;
        if (traversal === null) return PLAIN_LINK_LENGTH;
        return Math.max(
            gapSpanFor(traversal.spanLength, gapCount) + 2 * space.approachLength,
            SPACE_BUDGET.shortestLink
        );
    }

    canRepair(step: RepairStep): boolean {
        return this.contract.repairs.includes(step);
    }
}

class ClaimSpace {
    readonly entries: IClaimEntry[] = [];
    readonly drops: IClaimEntry[] = [];

    add(entry: IClaimEntry): number {
        this.entries.push(entry);
        return this.entries.length - 1;
    }

    isClear(candidate: IClaimEntry, skip = -1): boolean {
        for (let index = 0; index < this.entries.length; index += 1)
            if (index !== skip && ClaimSpace.blocks(candidate, this.entries[index])) return false;
        for (const drop of this.drops) if (ClaimSpace.blocks(candidate, drop)) return false;
        return true;
    }

    private static blocks(candidate: IClaimEntry, other: IClaimEntry): boolean {
        if (sharesEnd(candidate, other)) return false;
        const required = requiredGap(candidate, other);
        const gapX = candidate.frame.centerX - other.frame.centerX;
        const gapZ = candidate.frame.centerZ - other.frame.centerZ;
        const reach = candidate.reach + other.reach + required;
        if (gapX * gapX + gapZ * gapZ >= reach * reach) return false;
        const gap = boxFrameGap(candidate.frame, other.frame);
        return gap <= 0 || gap < required;
    }
}

class RiverPlanner {
    private readonly plainLinks: ILinkPlan[];
    private readonly laneHalfByRoom: Float64Array;

    constructor(
        private readonly rooms: readonly IRoomPlan[],
        private readonly links: readonly ILinkPlan[],
        private readonly space: ClaimSpace,
        private readonly seed: number
    ) {
        this.plainLinks = links.filter(({ kind, hill }) => kind === null && hill === null);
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

    plan(): IFeaturePlan[] {
        const firstSide = createSeededRandom(this.seed)() < 0.5 ? 1 : -1;
        const candidates = this.rooms
            .filter(({ kind }) => kind !== "start" && !FEATURE_CONTRACTS[kind].hostsBoss)
            .sort(
                (first, second) =>
                    Math.max(...second.region.floorSize) - Math.max(...first.region.floorSize) ||
                    first.seed - second.seed
            );
        for (const room of candidates)
            for (const side of [firstSide, -firstSide]) {
                const course = this.courseOf(room, side);
                if (course) return this.featuresOf(room, course);
            }
        return [];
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
            for (let index = 1; index < anchors.length; index += 1)
                if (
                    distanceToSegment(
                        centerX,
                        centerZ,
                        anchors[index - 1][0],
                        anchors[index - 1][1],
                        anchors[index][0],
                        anchors[index][1]
                    ) < dryReach
                )
                    return null;
        }
        const fords: IRiverCrossing[] = [];
        for (const link of this.links) {
            const frame = this.space.entries[link.entry].frame;
            if (!this.plainLinks.includes(link)) {
                if (isOnBank(frame)) return null;
                continue;
            }
            if (!overlaps(frame)) continue;
            const claim = stepOf(link) === 0 ? fordClaimOf(link, anchors) : null;
            if (claim === null) return null;
            fords.push({ link, claim });
        }
        return { band, fords };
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

class RingPlanner {
    constructor(
        private readonly rooms: readonly IRoomPlan[],
        private readonly centre: readonly [number, number],
        private readonly radius: number,
        private readonly seed: number
    ) {}

    plan(): IRingStretch[] {
        const shortest = RING_RULES.minimumStretch / this.radius;
        const vistas = this.vistaArcs(shortest);
        const pieces: IRingPiece[] = vistas.map(({ start }) => ({
            start,
            length: 0,
            kind: "vista",
        }));
        const roomHeadings = this.rooms
            .map(({ region }) => this.headingOf(region.mapPosition[0], region.mapPosition[1]))
            .sort((first, second) => first - second);
        for (const [index, heading] of roomHeadings.entries()) {
            const gap =
                roomHeadings.length === 1
                    ? FULL_TURN
                    : wrapTurn(roomHeadings[(index + 1) % roomHeadings.length] - heading);
            const cut = wrapTurn(heading + gap / 2);
            if (!vistas.some((vista) => wrapTurn(cut - vista.start) < vista.length))
                pieces.push({ start: cut, length: 0, kind: null });
        }
        for (const { start, length } of vistas)
            pieces.push({ start: wrapTurn(start + length), length: 0, kind: null });
        pieces.sort((first, second) => first.start - second.start);
        for (const [index, piece] of pieces.entries())
            piece.length =
                wrapTurn(pieces[(index + 1) % pieces.length].start - piece.start) || FULL_TURN;
        RingPlanner.mergeShort(pieces, shortest);
        let free: RingKind = createSeededRandom(this.seed)() < 0.5 ? "bank" : "wall";
        const kinds = pieces.map(({ kind }): RingKind => {
            if (kind !== null) return kind;
            const picked = free;
            free = free === "bank" ? "wall" : "bank";
            return picked;
        });
        return pieces.flatMap(({ start }, index): IRingStretch[] =>
            pieces.length > 1 && kinds[(index - 1 + pieces.length) % pieces.length] === kinds[index]
                ? []
                : [{ heading: start, kind: kinds[index] }]
        );
    }

    private vistaArcs(shortest: number): { start: number; length: number }[] {
        const [centerX, centerZ] = this.centre;
        const arcs = this.rooms.flatMap(({ region, outward }) => {
            if (!outward) return [];
            const strip = roomEdgeStripOf(
                boxFromCentreAndSize(region.mapPosition, region.floorSize),
                outward,
                false
            );
            const [first, last] = [-1, 1].map((side) => {
                const fromX = strip.lipX - side * strip.outwardZ * strip.halfWidth - centerX;
                const fromZ = strip.lipZ + side * strip.outwardX * strip.halfWidth - centerZ;
                const along = fromX * strip.outwardX + fromZ * strip.outwardZ;
                const travel =
                    Math.sqrt(
                        along * along - (fromX * fromX + fromZ * fromZ - this.radius * this.radius)
                    ) - along;
                return Math.atan2(fromZ + strip.outwardZ * travel, fromX + strip.outwardX * travel);
            });
            const blend = RING_RULES.blendRange[1] / this.radius;
            const span = wrapTurn(last - first);
            const length = Math.max(span + 2 * blend, shortest);
            return [{ start: wrapTurn(first - (length - span) / 2), length }];
        });
        arcs.sort((first, second) => first.start - second.start);
        const merged: { start: number; length: number }[] = [];
        for (const arc of arcs) {
            const last = merged[merged.length - 1];
            if (last && arc.start - (last.start + last.length) < shortest)
                last.length = Math.max(last.length, arc.start + arc.length - last.start);
            else merged.push({ ...arc });
        }
        const first = merged[0];
        const last = merged[merged.length - 1];
        if (merged.length > 1 && first.start + FULL_TURN - (last.start + last.length) < shortest) {
            first.length = first.start + first.length + FULL_TURN - last.start;
            first.start = last.start;
            merged.pop();
        }
        return merged;
    }

    private headingOf(x: number, z: number): number {
        return wrapTurn(Math.atan2(z - this.centre[1], x - this.centre[0]));
    }

    private static mergeShort(pieces: IRingPiece[], shortest: number): void {
        for (let index = 0; index < pieces.length && pieces.length > 1;) {
            const piece = pieces[index];
            if (piece.kind !== null || piece.length >= shortest) {
                index += 1;
                continue;
            }
            const before = pieces[(index - 1 + pieces.length) % pieces.length];
            const after = pieces[(index + 1) % pieces.length];
            if (before.kind === null) before.length += piece.length;
            else {
                after.start = piece.start;
                after.length += piece.length;
            }
            pieces.splice(index, 1);
            index = 0;
        }
    }
}

class ChapterPlan {
    private readonly route: IRoomPlan[];
    private readonly sideRooms: IRoomPlan[];
    private readonly routeLinks: ILinkPlan[];
    private readonly sideLinks: ILinkPlan[];
    private readonly rooms: IRoomPlan[];
    private readonly links: ILinkPlan[];
    private readonly hosts: IRoomPlan[];
    private readonly space = new ClaimSpace();
    private readonly checks: IFeatureCheck[] = [];
    private water: IFeaturePlan[] = [];
    private levelRuns = 1;

    constructor(
        private readonly regions: IChapterRegion[],
        branchCount: number,
        private readonly planSeed: number,
        private readonly intensity: number,
        hasHiddenBoss: boolean,
        private readonly progressShare: number
    ) {
        const [spawnRegion, ...regionsToPlace] = regions;
        const { route, sideRooms } = arrangeRoute(spawnRegion, regionsToPlace, branchCount);
        const cues = chapterCues([...route, ...sideRooms], route.length - 1);
        const routeKinds = this.assignRouteKinds(route, cues);
        this.route = route.map((region, index) =>
            this.roomPlanOf(region, index, routeKinds[index], cues[index])
        );
        this.hosts = sideRoomHosts(this.route);
        const sideKinds = sideKindsOf(sideRooms.length, hasHiddenBoss);
        this.sideRooms = sideRooms.map((region, offset) =>
            this.roomPlanOf(
                region,
                route.length + offset,
                sideKinds[offset].room,
                cues[route.length + offset]
            )
        );
        this.routeLinks = this.route
            .slice(1)
            .map((room, index) => this.linkPlanOf(this.route[index], room, null));
        this.sideLinks = this.sideRooms.map((room, offset) => {
            room.host = pickRandom(this.hosts, createSeededRandom(derivedSeed(room.seed, "host")));
            return this.linkPlanOf(room.host, room, sideKinds[offset].link);
        });
        this.rooms = [...this.route, ...this.sideRooms];
        this.links = [...this.routeLinks, ...this.sideLinks];
        this.assignRouteLinkKinds();
    }

    build(): IWorldPlan {
        this.sizeRooms();
        this.solveRouteLevels();
        if (this.placeRoute() && this.placeSideRooms()) {
            this.runChecks();
            this.water = new RiverPlanner(
                this.rooms,
                this.links,
                this.space,
                derivedSeed(this.planSeed, "river")
            ).plan();
            this.openExtraEdges();
        }
        return this.result();
    }

    plannedChapter(plan: IWorldPlan): IPlannedChapter {
        const fightFloors = this.rooms
            .filter(({ region }) => isFightPurpose(region.purpose))
            .map(({ region }) => boxFromCentreAndSize(region.mapPosition, region.floorSize));
        for (const { region, outward } of this.rooms)
            if (outward)
                region.edge = {
                    kind: edgeKindOf(
                        roomEdgeStripOf(
                            boxFromCentreAndSize(region.mapPosition, region.floorSize),
                            outward,
                            false
                        ),
                        fightFloors
                    ),
                    outward,
                };
        return {
            plan,
            regions: plan.regions,
            pathways: plan.links,
            spawnRegionId: this.route[0].region.regionId,
            bossRegionId: this.route[this.route.length - 1].region.regionId,
            secretArenaRegionId:
                this.sideRooms.find(({ kind }) => kind === "hiddenBossArena")?.region.regionId ??
                null,
        };
    }

    private roomPlanOf(
        region: IChapterRegion,
        index: number,
        kind: FeatureKind,
        cues: FeatureCues
    ): IRoomPlan {
        return {
            index,
            region,
            kind,
            seed: derivedSeed(this.planSeed, kind, region.regionId),
            cues,
            host: null,
            entry: -1,
            outward: null,
            attempts: 0,
            repairs: [],
        };
    }

    private linkPlanOf(from: IRoomPlan, to: IRoomPlan, kind: FeatureKind | null): ILinkPlan {
        const link: ILinkPlan = {
            id: "",
            from,
            to,
            kind,
            seed: 0,
            link: { fromRegionId: "", toRegionId: "", corridorWidth: 0 },
            hill: null,
            entry: -1,
            tried: new Set(),
            repairs: [],
        };
        this.joinLink(link, from);
        return link;
    }

    private joinLink(link: ILinkPlan, from: IRoomPlan): void {
        link.from = from;
        link.id = linkIdOf({
            fromRegionId: from.region.regionId,
            toRegionId: link.to.region.regionId,
        });
        link.seed = derivedSeed(this.planSeed, link.kind ?? "plain", link.id);
    }

    private assignRouteKinds(route: IChapterRegion[], cues: FeatureCues[]): FeatureKind[] {
        const last = route.length - 1;
        const kinds: (FeatureKind | null)[] = new Array<FeatureKind | null>(route.length).fill(
            null
        );
        const counts = new Map<FeatureKind, number>();
        const kindCount = ROUTE_ROOM_KINDS.length;
        const scores = new Float64Array(route.length * kindCount);
        const seeds = new Float64Array(route.length * kindCount);
        for (let index = 0; index < route.length; index += 1)
            for (let kindIndex = 0; kindIndex < kindCount; kindIndex += 1) {
                const kind = ROUTE_ROOM_KINDS[kindIndex];
                scores[index * kindCount + kindIndex] = FEATURE_PLANNERS[kind].score(cues[index]);
                seeds[index * kindCount + kindIndex] = derivedSeed(
                    this.planSeed,
                    kind,
                    route[index].regionId
                );
            }
        const place = (index: number, kind: FeatureKind): void => {
            kinds[index] = kind;
            counts.set(kind, (counts.get(kind) ?? 0) + 1);
        };
        const allows = (index: number, kindIndex: number): boolean => {
            const kind = ROUTE_ROOM_KINDS[kindIndex];
            const { placement } = FEATURE_CONTRACTS[kind];
            const before = kinds[index - 1];
            const after = kinds[index + 1];
            const share = index / last;
            return (
                kinds[index] === null &&
                (counts.get(kind) ?? 0) < placement.perChapter[1] &&
                this.intensity >= placement.fromIntensity &&
                share >= placement.routeWindow[0] &&
                share <= placement.routeWindow[1] &&
                !(before && placement.neverAfter.includes(before)) &&
                !(after && FEATURE_CONTRACTS[after].placement.neverAfter.includes(kind))
            );
        };
        const isBetter = (cell: number, best: number): boolean =>
            best < 0 ||
            scores[cell] > scores[best] ||
            (scores[cell] === scores[best] && seeds[cell] < seeds[best]);

        place(0, "start");
        place(last, "bossArena");
        const tail = FEATURE_RULES.bossApproachKinds;
        tail.forEach((kind, offset) => place(last - tail.length + offset, kind));

        for (;;) {
            let pickKind = -1;
            let pickSlots: number[] = [];
            for (let kindIndex = 0; kindIndex < kindCount; kindIndex += 1) {
                const kind = ROUTE_ROOM_KINDS[kindIndex];
                if ((counts.get(kind) ?? 0) >= FEATURE_CONTRACTS[kind].placement.perChapter[0])
                    continue;
                const slots = kinds.flatMap((_, index) =>
                    allows(index, kindIndex) ? [index] : []
                );
                if (!slots.length)
                    throw new HttpError(ERRORS.worldPlanFailed, HttpStatus.INTERNAL_ERROR);
                if (pickKind < 0 || slots.length < pickSlots.length) {
                    pickKind = kindIndex;
                    pickSlots = slots;
                }
            }
            if (pickKind < 0) break;
            let bestCell = -1;
            for (const index of pickSlots) {
                const cell = index * kindCount + pickKind;
                if (isBetter(cell, bestCell)) bestCell = cell;
            }
            place(Math.floor(bestCell / kindCount), ROUTE_ROOM_KINDS[pickKind]);
        }

        for (;;) {
            let pickCell = -1;
            let pickMargin = -Infinity;
            for (let index = 0; index < route.length; index += 1) {
                if (kinds[index] !== null) continue;
                let bestCell = -1;
                let secondScore = -Infinity;
                for (let kindIndex = 0; kindIndex < kindCount; kindIndex += 1) {
                    if (!allows(index, kindIndex)) continue;
                    const cell = index * kindCount + kindIndex;
                    if (!isBetter(cell, bestCell)) {
                        secondScore = Math.max(secondScore, scores[cell]);
                        continue;
                    }
                    if (bestCell >= 0) secondScore = Math.max(secondScore, scores[bestCell]);
                    bestCell = cell;
                }
                if (bestCell < 0)
                    throw new HttpError(ERRORS.worldPlanFailed, HttpStatus.INTERNAL_ERROR);
                const margin = scores[bestCell] - secondScore;
                if (
                    margin > pickMargin ||
                    (margin === pickMargin && seeds[bestCell] < seeds[pickCell])
                ) {
                    pickMargin = margin;
                    pickCell = bestCell;
                }
            }
            if (pickCell < 0) break;
            place(Math.floor(pickCell / kindCount), ROUTE_ROOM_KINDS[pickCell % kindCount]);
        }

        return kinds.map((kind) => kind ?? FEATURE_RULES.quietSideKind);
    }

    private assignRouteLinkKinds(): void {
        const counts = new Map<FeatureKind, number>();
        const candidates = this.routeLinks.slice(0, -1).flatMap((link) =>
            ROUTE_LINK_KINDS.flatMap((kind) =>
                allowedSteps(kind, link.from, link.to).length
                    ? [
                          {
                              link,
                              kind,
                              score: linkScore(kind, link),
                              seed: derivedSeed(this.planSeed, kind, link.id),
                          },
                      ]
                    : []
            )
        );
        candidates.sort((first, second) => second.score - first.score || first.seed - second.seed);
        for (const { link, kind } of candidates) {
            const count = counts.get(kind) ?? 0;
            if (link.kind !== null || count >= FEATURE_CONTRACTS[kind].placement.perChapter[1])
                continue;
            this.setLinkKind(link, kind);
            counts.set(kind, count + 1);
        }
    }

    private setLinkKind(link: ILinkPlan, kind: FeatureKind | null): void {
        link.kind = kind;
        this.joinLink(link, link.from);
    }

    private sizeRooms(): void {
        for (const room of this.rooms) {
            room.region.purpose = PURPOSE_OF_KIND[room.kind] ?? room.region.purpose;
            room.region.enemyCount = enemyCountFor(
                room.region.purpose,
                this.intensity,
                createSeededRandom(derivedSeed(room.seed, "enemies"))
            );
        }
        const needs = this.rooms.map((room) => FEATURE_PLANNERS[room.kind].roomNeed(room.region));
        const smallestNeed = metresToUnits(SPACE_BUDGET.quietFloorMetres[0]);
        const last = this.route.length - 1;
        const targetAt = (routeIndex: number): number =>
            smallestNeed * FEATURE_RULES.roomGrowth ** (routeIndex / last);
        let largestOther = 0;
        for (const room of this.rooms) {
            if (room.index === last) continue;
            const routeIndex = room.host ? room.host.index : room.index;
            const size = Math.max(needs[room.index], targetAt(routeIndex));
            room.region.floorSize = [size, size];
            largestOther = Math.max(largestOther, size);
        }
        const boss = this.route[last];
        const bossSize = Math.max(
            needs[last],
            largestOther * FEATURE_RULES.roomGrowth ** (1 / last)
        );
        boss.region.floorSize = [bossSize, bossSize];
        boss.region.role = "boss";
        this.route[0].region.role = "start";
        for (const link of this.links) link.link = buildPathway(link.from.region, link.to.region);
    }

    private solveRouteLevels(): void {
        while (!this.trySolveRouteLevels() && this.moveTraversal()) this.levelRuns += 1;
    }

    private trySolveRouteLevels(): boolean {
        const count = this.route.length;
        const cost = new Float64Array(count * LEVEL_COUNT).fill(Infinity);
        const cameFrom = new Int8Array(count * LEVEL_COUNT);
        cost[-LOWEST_LEVEL] = 0;
        for (let index = 1; index < count; index += 1) {
            const link = this.routeLinks[index - 1];
            const steps = allowedSteps(link.kind, link.from, link.to);
            const preferred = preferredStepOf(link, steps);
            for (let level = 0; level < LEVEL_COUNT; level += 1) {
                const previous = cost[(index - 1) * LEVEL_COUNT + level];
                if (previous === Infinity) continue;
                for (const step of steps) {
                    const next = level + step;
                    if (next < 0 || next >= LEVEL_COUNT) continue;
                    const cell = index * LEVEL_COUNT + next;
                    const total = previous + Math.abs(step - preferred);
                    if (total >= cost[cell]) continue;
                    cost[cell] = total;
                    cameFrom[cell] = level;
                }
            }
        }
        let level = -1;
        let lowestCost = Infinity;
        for (let candidate = 0; candidate < LEVEL_COUNT; candidate += 1) {
            const total = cost[(count - 1) * LEVEL_COUNT + candidate];
            if (total >= lowestCost) continue;
            lowestCost = total;
            level = candidate;
        }
        if (level < 0) return false;
        for (let index = count - 1; index >= 0; index -= 1) {
            this.route[index].region.level = level + LOWEST_LEVEL;
            level = cameFrom[index * LEVEL_COUNT + level];
        }
        return true;
    }

    private moveTraversal(): boolean {
        let weakest: ILinkPlan | null = null;
        let movedKind: FeatureKind | null = null;
        let weakestScore = Infinity;
        for (const link of this.routeLinks) {
            if (link.kind === null || !FEATURE_PLANNERS[link.kind].canRepair("moveTraversal"))
                continue;
            const score = linkScore(link.kind, link);
            if (score >= weakestScore) continue;
            weakest = link;
            movedKind = link.kind;
            weakestScore = score;
        }
        if (weakest === null || movedKind === null) return false;
        weakest.tried.add(movedKind);
        this.setLinkKind(weakest, null);
        let target: ILinkPlan | null = null;
        let targetScore = -Infinity;
        for (const link of this.routeLinks.slice(0, -1)) {
            if (link.kind !== null || link.tried.has(movedKind)) continue;
            if (!allowedSteps(movedKind, link.from, link.to).length) continue;
            const score = linkScore(movedKind, link);
            if (score <= targetScore) continue;
            target = link;
            targetScore = score;
        }
        if (target === null) return true;
        this.setLinkKind(target, movedKind);
        target.repairs.push("moveTraversal");
        return true;
    }

    private placeRoute(): boolean {
        const random = createSeededRandom(derivedSeed(this.planSeed, "route"));
        let heading = random() * FULL_TURN;
        let turnDirection = random() < 0.5 ? 1 : -1;
        if (!this.opensEdge(this.route[0], heading - turnDirection * QUARTER_TURN, []))
            return this.failPlacement(this.route[0]);
        this.route[0].entry = this.space.add(roomEntryOf(this.route[0], []));
        for (let index = 1; index < this.route.length; index += 1) {
            const room = this.route[index];
            const roomRandom = createSeededRandom(derivedSeed(room.seed, "place"));
            const placed = this.placeRoom(
                room,
                this.routeLinks[index - 1],
                () => heading + turnDirection * valueInRange(TURN_WINDOW, roomRandom()),
                roomRandom
            );
            if (placed === null) return this.failPlacement(room);
            heading = placed;
            turnDirection = -turnDirection;
        }
        return true;
    }

    private placeSideRooms(): boolean {
        const { hosts } = this;
        const routeRegions = this.route.map(({ region }) => region);
        for (const link of this.sideLinks) {
            const room = link.to;
            const random = createSeededRandom(derivedSeed(room.seed, "place"));
            const first = hosts.indexOf(link.from);
            const tries = FEATURE_PLANNERS[room.kind].canRepair("swapHost") ? hosts.length : 1;
            let placed = false;
            let step = 0;
            for (let offset = 0; offset < tries && !placed; offset += 1) {
                const host = hosts[(first + offset) % hosts.length];
                this.joinLink(link, host);
                const hostStep = sideStepOf(link);
                if (hostStep === null) continue;
                step = hostStep;
                link.link = buildPathway(host.region, room.region);
                const routeHeading = resolveRouteHeadingAt(host.region, routeRegions);
                placed =
                    this.placeRoom(
                        room,
                        link,
                        () =>
                            routeHeading +
                            (random() < 0.5 ? 1 : -1) * QUARTER_TURN +
                            randomOffset(random, ROUTE_DESIGN.maxTurnAngle / 2),
                        random
                    ) !== null;
                if (placed && offset > 0) addRepair(room, "swapHost");
            }
            if (!placed) return this.failPlacement(room);
            room.host = link.from;
            room.region.role = "side";
            room.region.routeIndex = link.from.region.routeIndex;
            room.region.level = link.from.region.level + step;
        }
        return true;
    }

    private placeRoom(
        room: IRoomPlan,
        link: ILinkPlan,
        headingAt: () => number,
        random: RandomSource
    ): number | null {
        const planner = FEATURE_PLANNERS[room.kind];
        const anchor = link.from;
        const length = Math.max(
            this.linkLengthOf(link),
            FEATURE_CONTRACTS[room.kind].space.approachLength
        );
        const attempts = planner.canRepair("moreHeadings") ? ROUTE_DESIGN.placementAttempts : 1;
        const rounds = planner.canRepair("lengthenLinks") ? FEATURE_RULES.placementRounds : 1;
        for (let round = 0; round < rounds; round += 1)
            for (let attempt = 0; attempt < attempts; attempt += 1) {
                const heading = headingAt();
                if (!this.tryAt(room, link, heading, length * growthAt(round))) continue;
                if (attempt > 0) addRepair(room, "moreHeadings");
                if (round > 0) addRepair(room, "lengthenLinks");
                return heading;
            }
        if (!planner.canRepair("moveOutward")) return null;
        const outward = this.outwardHeading(anchor.region, random);
        for (let round = 0; round < rounds; round += 1) {
            const heading = outward + randomOffset(random, ROUTE_DESIGN.minTurnAngle / 2);
            if (!this.tryAt(room, link, heading, length * growthAt(rounds + round))) continue;
            addRepair(room, "moveOutward");
            return heading;
        }
        return null;
    }

    private gapsOf(kind: FeatureKind): number {
        const [fewest, most] = FEATURE_CONTRACTS[kind].traversal?.gapRange ?? [1, 1];
        return fewest + Math.round(this.progressShare * (most - fewest));
    }

    private linkLengthOf(link: ILinkPlan): number {
        if (link.kind === null) return PLAIN_LINK_LENGTH;
        return FEATURE_PLANNERS[link.kind].linkLength(this.gapsOf(link.kind));
    }

    private tryAt(room: IRoomPlan, link: ILinkPlan, heading: number, length: number): boolean {
        const [anchorX, anchorZ] = link.from.region.mapPosition;
        const directionX = Math.cos(heading);
        const directionZ = Math.sin(heading);
        const fromTravel = boxEdgeTravel(link.from.region.floorSize, directionX, directionZ);
        const toTravel = boxEdgeTravel(room.region.floorSize, directionX, directionZ);
        const isHill = this.hasHill(link);
        const run = isHill
            ? Math.max(
                  length,
                  hillRunOf(
                      hillEndOf(link.from.region, fromTravel, openRadiusOf(link.from)),
                      hillEndOf(room.region, toTravel, openRadiusOf(room))
                  )
              )
            : length;
        const distance = fromTravel + run + toTravel;
        room.region.mapPosition = [
            anchorX + directionX * distance,
            anchorZ + directionZ * distance,
        ];
        room.attempts += 1;
        link.hill = isHill
            ? linkHillBetween(
                  link.from.region,
                  room.region,
                  openRadiusOf(link.from),
                  openRadiusOf(room)
              )
            : null;
        const lane = laneEntryOf(link);
        const roomEntry = roomEntryOf(room, [link.from.index]);
        if (!this.space.isClear(lane) || !this.space.isClear(roomEntry)) return false;
        if (!this.opensEdge(room, heading, [lane.frame])) return false;
        link.entry = this.space.add(lane);
        room.entry = this.space.add(roomEntry);
        this.space.entries[link.from.entry].linked.push(room.index);
        return true;
    }

    private hasHill({ kind, from, to }: ILinkPlan): boolean {
        return (
            kind === null &&
            from !== this.route[0] &&
            FEATURE_CONTRACTS[to.kind].sight === "revealed"
        );
    }

    private opensEdge(room: IRoomPlan, preferred: number, near: readonly IBoxFrame[]): boolean {
        if (FEATURE_CONTRACTS[room.kind].placement.edge !== "open") return true;
        const best = this.bestEdgeOf(room, preferred, near);
        if (best.clearance < EDGE_SIDE_CLEAR) return false;
        const drop = dropEntryOf(room, best.outward);
        if (!this.space.isClear(drop)) return false;
        room.outward = best.outward;
        this.space.drops.push(drop);
        return true;
    }

    private openExtraEdges(): void {
        const water = this.water.flatMap(({ claims }) =>
            claims.map((claim) => boxFrameOf(claim, claim.yaw))
        );
        for (let opened = 0; opened < EDGE_RULES.extraOpenEdges; opened += 1) {
            let pick: {
                room: IRoomPlan;
                outward: [number, number];
                clearance: number;
                drop: IClaimEntry;
            } | null = null;
            for (const room of this.rooms) {
                if (room.outward || FEATURE_CONTRACTS[room.kind].placement.edge !== "may") continue;
                const best = this.bestEdgeOf(room, this.awayHeadingOf(room), water);
                if (best.clearance < EDGE_SIDE_CLEAR || best.clearance <= (pick?.clearance ?? 0))
                    continue;
                const drop = dropEntryOf(room, best.outward);
                if (this.space.isClear(drop)) pick = { room, ...best, drop };
            }
            if (!pick) return;
            pick.room.outward = pick.outward;
            this.space.drops.push(pick.drop);
        }
    }

    private bestEdgeOf(
        room: IRoomPlan,
        preferred: number,
        near: readonly IBoxFrame[]
    ): { outward: [number, number]; clearance: number } {
        const floor = boxFromCentreAndSize(room.region.mapPosition, room.region.floorSize);
        const obstacles = [
            ...this.space.entries.flatMap(({ frame }, index) =>
                index === room.entry ? [] : [frame]
            ),
            ...this.space.drops.map(({ frame }) => frame),
            ...near,
        ];
        const count = EDGE_RULES.candidateHeadings;
        const step = FULL_TURN / count;
        const first = Math.round(preferred / step);
        let outward: [number, number] = [1, 0];
        let clearance = -Infinity;
        for (let offset = 0; offset < count; offset += 1) {
            const angle = (first + (offset % 2 === 0 ? offset / 2 : -(offset + 1) / 2)) * step;
            const candidate: [number, number] = [Math.cos(angle), Math.sin(angle)];
            const measured = measureEdgeClearance(
                roomEdgeStripOf(floor, candidate, false),
                obstacles,
                EDGE_CLEAR_LENGTH,
                clearance
            );
            if (measured <= clearance) continue;
            clearance = measured;
            outward = candidate;
        }
        return { outward, clearance };
    }

    private awayHeadingOf(room: IRoomPlan): number {
        return this.outwardHeading(room.region, createSeededRandom(derivedSeed(room.seed, "edge")));
    }

    private failPlacement(room: IRoomPlan): false {
        this.checks.push({
            featureId: featureIdOf(room.kind, room.region.regionId),
            kind: "overlap",
            passed: false,
            attempts: room.attempts,
            detail: PLAN_CHECK_TEXT.noClearSpot,
        });
        return false;
    }

    private outwardHeading(anchor: IChapterRegion, random: RandomSource): number {
        let sumX = 0;
        let sumZ = 0;
        let placed = 0;
        for (const room of this.rooms) {
            if (room.entry < 0) continue;
            sumX += room.region.mapPosition[0];
            sumZ += room.region.mapPosition[1];
            placed += 1;
        }
        const awayX = anchor.mapPosition[0] - sumX / placed;
        const awayZ = anchor.mapPosition[1] - sumZ / placed;
        return awayX === 0 && awayZ === 0 ? random() * FULL_TURN : Math.atan2(awayZ, awayX);
    }

    private runChecks(): void {
        const { entries } = this.space;
        const { links } = this;
        const roomCount = this.rooms.length;
        const edges: number[][] = Array.from({ length: roomCount }, () => []);
        const connect = (first: number, second: number, viaLink: number): void => {
            edges[first].push(second, viaLink);
            edges[second].push(first, viaLink);
        };
        links.forEach((link, index) => connect(link.from.index, link.to.index, index));
        for (let first = 0; first < entries.length; first += 1)
            for (let second = first + 1; second < entries.length; second += 1) {
                const a = entries[first];
                const b = entries[second];
                if (requiredGap(a, b) === 0 || sharesEnd(a, b)) continue;
                const gapX = a.frame.centerX - b.frame.centerX;
                const gapZ = a.frame.centerZ - b.frame.centerZ;
                const reach = a.reach + b.reach + SPRINT_JUMP_REACH;
                if (gapX * gapX + gapZ * gapZ >= reach * reach) continue;
                if (boxFrameGap(a.frame, b.frame) >= SPRINT_JUMP_REACH) continue;
                connect(a.first, b.first, -1);
                if (a.second !== a.first) connect(a.second, b.first, -1);
                if (b.second !== b.first) connect(a.first, b.second, -1);
                if (a.second !== a.first && b.second !== b.first) connect(a.second, b.second, -1);
            }
        const visited = new Uint8Array(roomCount);
        const queue = new Int32Array(roomCount);
        const isBypassed = (linkIndex: number): boolean => {
            const { from, to } = links[linkIndex];
            visited.fill(0);
            visited[from.index] = 1;
            queue[0] = from.index;
            for (let head = 0, tail = 1; head < tail; head += 1) {
                const room = queue[head];
                const near = edges[room];
                for (let edge = 0; edge < near.length; edge += 2) {
                    const next = near[edge];
                    if (near[edge + 1] === linkIndex || visited[next]) continue;
                    if (next === to.index) return true;
                    visited[next] = 1;
                    queue[tail] = next;
                    tail += 1;
                }
            }
            return false;
        };

        for (const room of this.rooms) {
            const { checks } = FEATURE_CONTRACTS[room.kind];
            const featureId = featureIdOf(room.kind, room.region.regionId);
            if (checks.includes("overlap"))
                this.record(
                    featureId,
                    "overlap",
                    this.space.isClear(entries[room.entry], room.entry),
                    room.attempts
                );
            if (checks.includes("levels"))
                this.record(featureId, "levels", this.levelsHold(room), this.levelRuns);
        }
        links.forEach((link, index) => {
            if (link.kind === null) return;
            const { checks } = FEATURE_CONTRACTS[link.kind];
            const featureId = featureIdOf(link.kind, link.id);
            if (checks.includes("overlap"))
                this.record(
                    featureId,
                    "overlap",
                    this.space.isClear(entries[link.entry], link.entry),
                    link.to.attempts
                );
            if (checks.includes("oneRoute"))
                this.record(featureId, "oneRoute", !isBypassed(index), 1);
            if (checks.includes("levels"))
                this.record(featureId, "levels", stepHolds(link), this.levelRuns);
        });
    }

    private levelsHold(room: IRoomPlan): boolean {
        const { level } = room.region;
        const rise = FEATURE_CONTRACTS[room.kind].height.riseAboveNeighbours;
        if (level < LOWEST_LEVEL || level > HIGHEST_LEVEL) return false;
        return this.links.every(({ from, to }) => {
            const neighbour = from === room ? to : to === room ? from : null;
            return neighbour === null || rise <= 0 || level - neighbour.region.level >= rise;
        });
    }

    private record(featureId: string, kind: ServerCheck, passed: boolean, attempts: number): void {
        this.checks.push({
            featureId,
            kind,
            passed,
            attempts,
            detail: passed ? "" : PLAN_CHECK_TEXT[kind],
        });
    }

    private result(): IWorldPlan {
        const { links } = this;
        const lanes = links.map(laneGeometryOf);
        const entrancesOf = (room: IRoomPlan): IPlanEntrance[] =>
            links.flatMap((link, index): IPlanEntrance[] => {
                if (link.from !== room && link.to !== room) return [];
                const lane = lanes[index];
                const sign = link.from === room ? -1 : 1;
                return [
                    {
                        linkId: link.id,
                        point: link.from === room ? lane.fromPoint : lane.toPoint,
                        inward: [sign * lane.directionX, sign * lane.directionZ],
                    },
                ];
            });
        const roomFeatures = this.rooms.map((room): IFeaturePlan => {
            const featureId = featureIdOf(room.kind, room.region.regionId);
            const [centerX, centerZ] = room.region.mapPosition;
            const [width, depth] = room.region.floorSize;
            return {
                featureId,
                kind: room.kind,
                anchorId: room.region.regionId,
                seed: room.seed,
                level: room.region.level,
                gapCount: null,
                claims: [
                    {
                        featureId,
                        shape: "box",
                        yaw: 0,
                        use: FEATURE_CONTRACTS[room.kind].sight === "hidden" ? "hidden" : "open",
                        centerX,
                        centerZ,
                        halfWidth: width / 2,
                        halfDepth: depth / 2,
                    },
                ],
                entrances: entrancesOf(room),
                repairs: room.repairs,
            };
        });
        const linkFeatures = links.flatMap((link, index): IFeaturePlan[] => {
            const lane = lanes[index];
            const kind: FeatureKind | null = link.kind ?? (link.hill ? "hill" : null);
            if (kind === null) return [];
            const featureId = featureIdOf(kind, link.id);
            const claim: IFeatureClaim = {
                featureId,
                shape: "lane",
                yaw: boxYawAlong(lane.directionX, lane.directionZ),
                use: link.kind === null ? "solid" : "traversal",
                centerX: (lane.fromPoint[0] + lane.toPoint[0]) / 2,
                centerZ: (lane.fromPoint[1] + lane.toPoint[1]) / 2,
                halfWidth: lane.length / 2,
                halfDepth: laneHalfWidthOf(link),
            };
            return [
                {
                    featureId,
                    kind,
                    anchorId: link.id,
                    seed: link.seed,
                    level: null,
                    gapCount: link.kind === null ? null : this.gapsOf(link.kind),
                    claims: [claim],
                    entrances: [
                        {
                            linkId: link.id,
                            point: lane.fromPoint,
                            inward: [lane.directionX, lane.directionZ],
                        },
                        {
                            linkId: link.id,
                            point: lane.toPoint,
                            inward: [-lane.directionX, -lane.directionZ],
                        },
                    ],
                    repairs: link.repairs,
                },
            ];
        });
        return {
            version: FEATURE_RULES.planVersion,
            regions: this.regions,
            links: links.map(({ link }) => link),
            features: [...roomFeatures, ...linkFeatures, ...this.water],
            boundary: this.boundary(),
            checks: this.checks,
            replans: 0,
        };
    }

    private boundary(): IPlanBoundary {
        const { rooms } = this;
        let centerX = 0;
        let centerZ = 0;
        for (const { region } of rooms) {
            centerX += region.mapPosition[0] / rooms.length;
            centerZ += region.mapPosition[1] / rooms.length;
        }
        let radius = 0;
        for (const { frame, reach } of this.space.entries)
            radius = Math.max(
                radius,
                Math.hypot(frame.centerX - centerX, frame.centerZ - centerZ) + reach
            );
        return {
            centerX,
            centerZ,
            radius: radius + PLAN_BOUNDARY_MARGIN,
            margin: PLAN_BOUNDARY_MARGIN,
            ring: new RingPlanner(
                rooms,
                [centerX, centerZ],
                radius + PLAN_BOUNDARY_MARGIN,
                derivedSeed(this.planSeed, "ring")
            ).plan(),
        };
    }
}

export function planChapterWorld(
    tree: IGithubTree,
    previousFiles: readonly IGithubFile[],
    chapterSeed: number,
    intensity: number,
    hasHiddenBoss: boolean,
    progressShare: number
): IPlannedChapter {
    const { regions, branchCount } = selectChapterRegions(tree, previousFiles);
    for (let attempt = 0; attempt < FEATURE_RULES.replanAttempts; attempt += 1) {
        const chapterPlan = new ChapterPlan(
            structuredClone(regions),
            branchCount,
            attempt === 0 ? chapterSeed : derivedSeed(chapterSeed, "replan", attempt),
            intensity,
            hasHiddenBoss,
            progressShare
        );
        const plan = chapterPlan.build();
        if (plan.checks.every(({ passed }) => passed))
            return chapterPlan.plannedChapter({ ...plan, replans: attempt });
    }
    throw new HttpError(ERRORS.worldPlanFailed, HttpStatus.INTERNAL_ERROR);
}

function chapterCues(rooms: readonly IChapterRegion[], deepestRoute: number): FeatureCues[] {
    const signals = rooms.map((region) => regionCuesOf(region, deepestRoute));
    const indices = rooms.map((_, index) => index);
    const rankBy = (valueOf: (index: number) => number): number[] =>
        rankShares(indices, valueOf, (index) => rooms[index].regionId);
    const changeShare = rankBy((index) => signals[index].changeShare);
    const depth = rankBy((index) => signals[index].depth);
    const sizeRatio = rankBy((index) => signals[index].sizeRatio);
    const removedShare = rankBy((index) => rooms[index].removedShare);
    const nesting = rankBy((index) => rooms[index].nestingDepth);
    return indices.map((index) => ({
        changeShare: changeShare[index],
        depth: depth[index],
        sizeRatio: sizeRatio[index],
        removedShare: removedShare[index],
        nesting: nesting[index],
    }));
}

function sideKindsOf(
    count: number,
    hasHiddenBoss: boolean
): { room: FeatureKind; link: FeatureKind | null }[] {
    return Array.from({ length: count }, (_, index) => {
        const pair = FEATURE_RULES.sideRoomPairs.at(count - 1 - index);
        if (!pair) return { room: FEATURE_RULES.quietSideKind, link: null };
        const needsBoss = FEATURE_CONTRACTS[pair.room].checks.includes("fight");
        return {
            room: needsBoss && !hasHiddenBoss ? FEATURE_RULES.quietSideKind : pair.room,
            link: pair.link,
        };
    });
}

function linkScore(kind: FeatureKind, { from, to }: ILinkPlan): number {
    const planner = FEATURE_PLANNERS[kind];
    return (planner.score(from.cues) + planner.score(to.cues)) / 2;
}

function allowedSteps(kind: FeatureKind | null, from: IRoomPlan, to: IRoomPlan): number[] {
    const steps = kind === null ? PLAIN_LEVEL_STEPS : FEATURE_CONTRACTS[kind].height.levelSteps;
    const riseInto = FEATURE_CONTRACTS[to.kind].height.riseAboveNeighbours;
    const riseOutOf = FEATURE_CONTRACTS[from.kind].height.riseAboveNeighbours;
    return steps.filter(
        (step) => (riseInto <= 0 || step >= riseInto) && (riseOutOf <= 0 || step <= -riseOutOf)
    );
}

function preferredStepOf(link: ILinkPlan, steps: readonly number[]): number {
    const pool = link.kind === null ? ROUTE_DESIGN.terraceLevelSteps : steps;
    const draw = createSeededRandom(derivedSeed(link.seed, "level"))();
    return pool[Math.floor(draw * pool.length)];
}

function sideStepOf(link: ILinkPlan): number | null {
    const hostLevel = link.from.region.level;
    let best: number | null = null;
    let bestDistance = Infinity;
    for (const step of allowedSteps(link.kind, link.from, link.to)) {
        const level = hostLevel + step;
        const distance = Math.abs(step + ROUTE_DESIGN.sideRoomLevelDrop);
        if (level < LOWEST_LEVEL || level > HIGHEST_LEVEL || distance >= bestDistance) continue;
        best = step;
        bestDistance = distance;
    }
    return best;
}

function stepHolds(link: ILinkPlan): boolean {
    const step = link.to.region.level - link.from.region.level;
    return allowedSteps(link.kind, link.from, link.to).includes(step);
}

function laneHalfWidthOf(link: ILinkPlan): number {
    const traversal = link.kind === null ? null : FEATURE_CONTRACTS[link.kind].traversal;
    return Math.max(
        link.link.corridorWidth / 2,
        traversal?.laneHalfWidth ?? 0,
        link.hill ? hillHalfReachOf(link.hill) : 0
    );
}

function openRadiusOf({ kind }: IRoomPlan): number {
    return FEATURE_CONTRACTS[kind].space.openRadius;
}

function growthAt(round: number): number {
    return 1 + round * ROUTE_DESIGN.spacingGrowthPerAttempt;
}

function addRepair(room: IRoomPlan, step: RepairStep): void {
    if (!room.repairs.includes(step)) room.repairs.push(step);
}

function featureIdOf(kind: FeatureKind, anchorId: string): string {
    return `${kind}:${anchorId}`;
}

function edgePointOf(
    region: IChapterRegion,
    directionX: number,
    directionZ: number
): [number, number] {
    const travel = boxEdgeTravel(region.floorSize, directionX, directionZ);
    return [
        region.mapPosition[0] + directionX * travel,
        region.mapPosition[1] + directionZ * travel,
    ];
}

function laneGeometryOf({ from, to }: ILinkPlan): ILaneGeometry {
    const gapX = to.region.mapPosition[0] - from.region.mapPosition[0];
    const gapZ = to.region.mapPosition[1] - from.region.mapPosition[1];
    const centreDistance = Math.hypot(gapX, gapZ);
    const directionX = gapX / centreDistance;
    const directionZ = gapZ / centreDistance;
    const fromPoint = edgePointOf(from.region, directionX, directionZ);
    const toPoint = edgePointOf(to.region, -directionX, -directionZ);
    return {
        fromPoint,
        toPoint,
        directionX,
        directionZ,
        length: Math.hypot(toPoint[0] - fromPoint[0], toPoint[1] - fromPoint[1]),
    };
}

function laneEntryOf(link: ILinkPlan): IClaimEntry {
    const { fromPoint, toPoint, directionX, directionZ, length } = laneGeometryOf(link);
    const halfDepth = laneHalfWidthOf(link);
    return {
        frame: {
            centerX: (fromPoint[0] + toPoint[0]) / 2,
            centerZ: (fromPoint[1] + toPoint[1]) / 2,
            halfWidth: length / 2,
            halfDepth,
            cosine: directionX,
            sine: -directionZ,
        },
        reach: boxReach(length / 2, halfDepth),
        first: link.from.index,
        second: link.to.index,
        isLane: true,
        clearance: LANE_CLEARANCE,
        linked: [],
    };
}

function stepOf({ from, to }: ILinkPlan): number {
    return to.region.level - from.region.level;
}

function bandClaimOf([fromX, fromZ]: [number, number], [toX, toZ]: [number, number]): BandClaim {
    const { alongX, alongZ, length } = segmentFrame(fromX, fromZ, toX, toZ);
    return {
        shape: "band",
        yaw: boxYawAlong(alongX, alongZ),
        use: "water",
        centerX: (fromX + toX) / 2,
        centerZ: (fromZ + toZ) / 2,
        halfWidth: length / 2 + RIVER_BAND_HALF_WIDTH,
        halfDepth: RIVER_BAND_HALF_WIDTH,
    };
}

function fordClaimOf(link: ILinkPlan, anchors: readonly [number, number][]): BandClaim | null {
    const { fromPoint, toPoint, directionX, directionZ } = laneGeometryOf(link);
    let ford: BandClaim | null = null;
    for (let index = 1; index < anchors.length; index += 1) {
        const [fromX, fromZ] = anchors[index - 1];
        const [toX, toZ] = anchors[index];
        const share = segmentCrossingShare(
            fromX,
            fromZ,
            toX,
            toZ,
            fromPoint[0],
            fromPoint[1],
            toPoint[0],
            toPoint[1]
        );
        if (share === null) continue;
        const { alongX, alongZ } = segmentFrame(fromX, fromZ, toX, toZ);
        const across = Math.abs(alongX * directionZ - alongZ * directionX);
        if (ford !== null || across < Math.abs(alongX * directionX + alongZ * directionZ))
            return null;
        ford = {
            shape: "box",
            yaw: boxYawAlong(directionX, directionZ),
            use: "water",
            centerX: lerp(fromX, toX, share),
            centerZ: lerp(fromZ, toZ, share),
            halfWidth: RIVER_BAND_HALF_WIDTH / across,
            halfDepth: laneHalfWidthOf(link),
        };
    }
    return ford;
}

function roomEntryOf({ region, index }: IRoomPlan, linked: number[]): IClaimEntry {
    const [width, depth] = region.floorSize;
    return {
        frame: boxFrameOf(
            {
                centerX: region.mapPosition[0],
                centerZ: region.mapPosition[1],
                halfWidth: width / 2,
                halfDepth: depth / 2,
            },
            0
        ),
        reach: boxReach(width / 2, depth / 2),
        first: index,
        second: index,
        isLane: false,
        clearance: REGION_DESIGN.regionGap,
        linked,
    };
}

function dropEntryOf({ region }: IRoomPlan, outward: [number, number]): IClaimEntry {
    const frame = edgeClaimOf(
        roomEdgeStripOf(boxFromCentreAndSize(region.mapPosition, region.floorSize), outward, false)
    );
    return {
        frame,
        reach: boxReach(frame.halfWidth, frame.halfDepth),
        first: -1,
        second: -1,
        isLane: false,
        clearance: 0,
        linked: [],
    };
}

function sharesEnd(first: IClaimEntry, second: IClaimEntry): boolean {
    if (!first.isLane && !second.isLane) return false;
    return (
        first.first === second.first ||
        first.first === second.second ||
        first.second === second.first ||
        first.second === second.second
    );
}

function requiredGap(first: IClaimEntry, second: IClaimEntry): number {
    const linked =
        !first.isLane &&
        !second.isLane &&
        (first.linked.includes(second.first) || second.linked.includes(first.first));
    return linked ? 0 : Math.min(first.clearance, second.clearance);
}

const FEATURE_PLANNERS: Record<FeatureKind, FeaturePlanner> = {
    start: new ContractPlanner("start"),
    fight: new ContractPlanner("fight"),
    elite: new ContractPlanner("elite"),
    perch: new ContractPlanner("perch"),
    shrine: new ContractPlanner("shrine"),
    lookout: new ContractPlanner("lookout"),
    bossArena: new ContractPlanner("bossArena"),
    hiddenBossArena: new ContractPlanner("hiddenBossArena"),
    puzzleGate: new ContractPlanner("puzzleGate"),
    sealedRoom: new ContractPlanner("sealedRoom"),
    secretPassage: new ContractPlanner("secretPassage"),
    gorgeLedge: new ContractPlanner("gorgeLedge"),
    collapsingBridge: new ContractPlanner("collapsingBridge"),
    stairs: new ContractPlanner("stairs"),
    wallRunGap: new ContractPlanner("wallRunGap"),
    blocker: new ContractPlanner("blocker"),
    hill: new ContractPlanner("hill"),
    river: new ContractPlanner("river"),
    ford: new ContractPlanner("ford"),
    waterfall: new ContractPlanner("waterfall"),
    loreSpot: new ContractPlanner("loreSpot"),
    edge: new ContractPlanner("edge"),
    story: new ContractPlanner("story"),
    chase: new ContractPlanner("chase"),
    approach: new ContractPlanner("approach"),
};

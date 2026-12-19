import "server-only";
import {
    EDGE_RULES,
    FEATURE_CONTRACTS,
    FEATURE_KINDS,
    FEATURE_RULES,
    PLAN_BOUNDARY_MARGIN,
    PLAIN_LINK_LENGTH,
    REGION_DESIGN,
    roomEdgeStripOf,
    EDGE_SIDE_CLEAR,
    edgeClaimOf,
    featureIdOf,
    growthAt,
    ROUTE_DESIGN,
    SPACE_BUDGET,
    hillEndOf,
    hillRunOf,
    linkHillBetween,
    linkIdOf,
    regionCuesOf,
} from "@/constants/realm";
import { SPRINT_JUMP_REACH, gapSpanFor } from "@/constants/player";
import { metresToUnits } from "@/constants/world";
import { ERRORS, HttpStatus, PLAN_CHECK_TEXT } from "@/constants/strings";
import { HttpError } from "@/lib/ResponseWrapper";
import { boxEdgeTravel, boxFrameGap, boxFrameOf, boxReach, boxYawAlong } from "@/lib/groundBoxes";
import {
    FULL_TURN,
    QUARTER_TURN,
    createSeededRandom,
    derivedSeed,
    pickRandom,
    preferenceScore,
    randomOffset,
    rankShares,
    valueInRange,
} from "@/lib/helpers";
import type { RandomSource } from "@/lib/helpers";
import {
    arrangeRoute,
    buildLink,
    edgeKindOf,
    enemyCountFor,
    fightFloorAcrossMetres,
    measureEdgeClearance,
    resolveRouteHeadingAt,
    selectChapterRegions,
} from "@/services/realm/DirectoryRegions";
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
    IWorldPlan,
    CheckKind,
    RepairStep,
} from "@/types/realm";
import type { IBoxFrame, IEdgeLane, ILinkHill, IRegionBox } from "@/types/world";
import {
    ClaimSpace,
    roomSizeOrder,
    canOpenEdge,
    sharesEnd,
    laneGeometryOf,
    laneHalfWidthOf,
    stepOf,
    isLinkedRoomPair,
    roomFloorOf,
} from "@/services/realm/worldPlanner/PlanBasics";
import { RiverPlanner } from "@/services/realm/worldPlanner/RiverPlanner";
import type { IRiverPlan } from "@/services/realm/worldPlanner/RiverPlanner";
import { RingPlanner } from "@/services/realm/worldPlanner/RingPlanner";

const [LOWEST_LEVEL, HIGHEST_LEVEL] = ROUTE_DESIGN.terraceLevelRange;

const LEVEL_COUNT = HIGHEST_LEVEL - LOWEST_LEVEL + 1;

const PLAIN_LEVEL_STEPS = [...new Set(ROUTE_DESIGN.terraceLevelSteps)];

const TURN_WINDOW: readonly [number, number] = [
    ROUTE_DESIGN.minTurnAngle,
    ROUTE_DESIGN.maxTurnAngle,
];

const LANE_CLEARANCE = Math.max(ROUTE_DESIGN.linkClearance, SPRINT_JUMP_REACH);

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

interface IPlannedChapter {
    regions: IChapterRegion[];
    links: IPlannedLink[];
    spawnRegionId: string;
    bossRegionId: string;
    secretArenaRegionId: string | null;
    plan: IWorldPlan;
}

export interface IRoomPlan {
    index: number;
    region: IChapterRegion;
    kind: FeatureKind;
    seed: number;
    cues: FeatureCues;
    host: IRoomPlan | null;
    entry: number;
    outward: [number, number] | null;
    lane: IEdgeLane | null;
    attempts: number;
    repairs: RepairStep[];
}

export interface ILinkPlan {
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

export interface IClaimEntry {
    frame: IBoxFrame;
    reach: number;
    first: number;
    second: number;
    isLane: boolean;
    clearance: number;
    linked: number[];
}

export interface ILaneGeometry {
    fromPoint: [number, number];
    toPoint: [number, number];
    directionX: number;
    directionZ: number;
    length: number;
}

export type BandClaim = Omit<IFeatureClaim, "featureId">;

export interface IEdgeAim {
    outward: [number, number];
    lane: IEdgeLane | null;
}

abstract class FeaturePlanner {
    readonly contract: IFeatureContract;

    readonly isCamp: boolean;

    constructor(kind: FeatureKind) {
        this.contract = FEATURE_CONTRACTS[kind];
        this.isCamp = FEATURE_RULES.campKinds.some((campKind) => campKind === kind);
    }

    abstract score(cues: FeatureCues): number;

    abstract roomNeed(region: IChapterRegion): number;

    abstract linkLength(gapCount: number): number;

    abstract canRepair(step: RepairStep): boolean;
}

class ContractPlanner extends FeaturePlanner {
    score(cues: FeatureCues): number {
        return preferenceScore(this.contract.score, (cue) => cues[cue]);
    }

    roomNeed(region: IChapterRegion): number {
        const { floorRadius, cameraRoom } = this.contract.space;
        const across = 2 * Math.max(floorRadius, cameraRoom);
        return this.isCamp
            ? Math.max(across, metresToUnits(fightFloorAcrossMetres(region.enemyCount)))
            : across;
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
        this.hosts = this.route.slice(1, -FEATURE_RULES.bossApproachKinds.length);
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
            this.planRiver();
            this.openExtraEdges();
        }
        return this.result();
    }

    plannedChapter(plan: IWorldPlan): IPlannedChapter {
        const fightFloors = this.fightFloors();
        for (const { region, outward, lane } of this.rooms)
            if (outward)
                region.edge = {
                    kind: edgeKindOf(
                        roomEdgeStripOf(roomFloorOf(region), outward, false, lane),
                        fightFloors
                    ),
                    outward,
                    lane,
                };
        return {
            plan,
            regions: plan.regions,
            links: plan.links,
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
            lane: null,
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
            link: { fromRegionId: "", toRegionId: "", laneWidth: 0 },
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
            room.region.enemyCount = enemyCountFor(
                room.kind,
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
        for (const link of this.links) link.link = buildLink(link.from.region, link.to.region);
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
        let weakest: { link: ILinkPlan; kind: FeatureKind } | null = null;
        let weakestScore = Infinity;
        for (const link of this.routeLinks) {
            const { kind } = link;
            if (kind === null || !FEATURE_PLANNERS[kind].canRepair("moveTraversal")) continue;
            const score = linkScore(kind, link);
            if (score >= weakestScore) continue;
            weakest = { link, kind };
            weakestScore = score;
        }
        if (weakest === null) return false;
        const { kind: movedKind } = weakest;
        weakest.link.tried.add(movedKind);
        this.setLinkKind(weakest.link, null);
        let target: ILinkPlan | null = null;
        let targetScore = -Infinity;
        for (let index = 0; index < this.routeLinks.length - 1; index += 1) {
            const link = this.routeLinks[index];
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
                link.link = buildLink(host.region, room.region);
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
                      hillEndOf(link.from.region, fromTravel),
                      hillEndOf(room.region, toTravel)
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
        return this.claimBestEdge(room, headingAimsOf(preferred), near);
    }

    private claimBestEdge(
        room: IRoomPlan,
        aims: readonly IEdgeAim[],
        near: readonly IBoxFrame[]
    ): boolean {
        const best = this.bestEdgeOf(room, aims, near);
        if (best.clearance < EDGE_SIDE_CLEAR) return false;
        const drop = dropEntryOf(room, best.aim);
        if (!this.space.isClear(drop)) return false;
        this.claimEdge(room, best.aim, drop);
        return true;
    }

    private planRiver(): void {
        let chosen: IRiverPlan | null = null;
        const rivers = new RiverPlanner(
            this.rooms,
            this.links,
            this.space,
            derivedSeed(this.planSeed, "river")
        ).plans();
        const fightFloors = this.fightFloors();
        for (const river of rivers) {
            if (this.openRiverExit(river, fightFloors)) {
                chosen = river;
                break;
            }
            if (!chosen || roomSizeOrder(river.room, chosen.room) < 0) chosen = river;
        }
        this.water = chosen?.features ?? [];
    }

    private fightFloors(): IRegionBox[] {
        return this.rooms
            .filter(({ kind }) => FEATURE_RULES.fightKinds.some((fightKind) => fightKind === kind))
            .map(({ region }) => roomFloorOf(region));
    }

    private openRiverExit(
        { room, exits }: IRiverPlan,
        fightFloors: readonly IRegionBox[]
    ): boolean {
        if (!canOpenEdge(room)) return false;
        const floor = roomFloorOf(room.region);
        const usable = exits.filter(({ outward, lane }) => {
            const faceHalf =
                floor.halfWidth * Math.abs(outward[1]) + floor.halfDepth * Math.abs(outward[0]);
            return (
                Math.abs(lane.lateral) < faceHalf &&
                edgeKindOf(roomEdgeStripOf(floor, outward, false, lane), fightFloors) !== "guarded"
            );
        });
        if (usable.length === 0) return false;
        return this.claimBestEdge(room, usable, []);
    }

    private claimEdge(room: IRoomPlan, { outward, lane }: IEdgeAim, drop: IClaimEntry): void {
        room.outward = outward;
        room.lane = lane;
        this.space.drops.push(drop);
    }

    private openExtraEdges(): void {
        const water = this.water.flatMap(({ claims }) =>
            claims.map((claim) => boxFrameOf(claim, claim.yaw))
        );
        for (let opened = 0; opened < EDGE_RULES.extraOpenEdges; opened += 1) {
            let pick: {
                room: IRoomPlan;
                aim: IEdgeAim;
                clearance: number;
                drop: IClaimEntry;
            } | null = null;
            for (const room of this.rooms) {
                if (room.outward || FEATURE_CONTRACTS[room.kind].placement.edge !== "may") continue;
                const best = this.bestEdgeOf(room, headingAimsOf(this.awayHeadingOf(room)), water);
                if (best.clearance < EDGE_SIDE_CLEAR || best.clearance <= (pick?.clearance ?? 0))
                    continue;
                const drop = dropEntryOf(room, best.aim);
                if (this.space.isClear(drop)) pick = { room, ...best, drop };
            }
            if (!pick) return;
            this.claimEdge(pick.room, pick.aim, pick.drop);
        }
    }

    private bestEdgeOf(
        room: IRoomPlan,
        aims: readonly IEdgeAim[],
        near: readonly IBoxFrame[]
    ): { aim: IEdgeAim; clearance: number } {
        const floor = roomFloorOf(room.region);
        const obstacles: IBoxFrame[] = [];
        this.space.entries.forEach(({ frame }, index) => {
            if (index !== room.entry) obstacles.push(frame);
        });
        for (const { frame } of this.space.drops) obstacles.push(frame);
        obstacles.push(...near);
        let best = aims[0];
        let clearance = -Infinity;
        for (const aim of aims) {
            const measured = measureEdgeClearance(
                roomEdgeStripOf(floor, aim.outward, false, aim.lane),
                obstacles,
                clearance
            );
            if (measured <= clearance) continue;
            clearance = measured;
            best = aim;
        }
        return { aim: best, clearance };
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
        for (let firstIndex = 0; firstIndex < entries.length; firstIndex += 1)
            for (let secondIndex = firstIndex + 1; secondIndex < entries.length; secondIndex += 1) {
                const entry = entries[firstIndex];
                const other = entries[secondIndex];
                if (requiredGap(entry, other) === 0 || sharesEnd(entry, other)) continue;
                if (entryGap(entry, other, SPRINT_JUMP_REACH) >= SPRINT_JUMP_REACH) continue;
                connect(entry.first, other.first, -1);
                if (entry.second !== entry.first) connect(entry.second, other.first, -1);
                if (other.second !== other.first) connect(entry.first, other.second, -1);
                if (entry.second !== entry.first && other.second !== other.first)
                    connect(entry.second, other.second, -1);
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
                const reachable = edges[room];
                for (let edge = 0; edge < reachable.length; edge += 2) {
                    const next = reachable[edge];
                    if (reachable[edge + 1] === linkIndex || visited[next]) continue;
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
        if (rise <= 0) return true;
        return this.links.every(({ from, to }) => {
            if (from === room) return level - to.region.level >= rise;
            if (to === room) return level - from.region.level >= rise;
            return true;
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
        const perchFeatures = this.rooms.flatMap(({ kind, seed, region }): IFeaturePlan[] => {
            if (!FEATURE_PLANNERS[kind].isCamp) return [];
            const { regionId } = region;
            return [
                {
                    featureId: featureIdOf("perch", regionId),
                    kind: "perch",
                    anchorId: regionId,
                    seed: derivedSeed(seed, "perch"),
                    level: null,
                    gapCount: null,
                    claims: [],
                    entrances: [],
                    repairs: [],
                },
            ];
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
            features: [...roomFeatures, ...perchFeatures, ...linkFeatures, ...this.water],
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
            regions.map((region) => ({
                ...region,
                mapPosition: [...region.mapPosition],
                floorSize: [...region.floorSize],
            })),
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
    return allowedSteps(link.kind, link.from, link.to).includes(stepOf(link));
}

function openRadiusOf({ kind }: IRoomPlan): number {
    return FEATURE_CONTRACTS[kind].space.openRadius;
}

function addRepair(room: IRoomPlan, step: RepairStep): void {
    if (!room.repairs.includes(step)) room.repairs.push(step);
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

function headingAimsOf(preferred: number): IEdgeAim[] {
    const count = EDGE_RULES.candidateHeadings;
    const step = FULL_TURN / count;
    const first = Math.round(preferred / step);
    return Array.from({ length: count }, (_, offset): IEdgeAim => {
        const angle = (first + (offset % 2 === 0 ? offset / 2 : -(offset + 1) / 2)) * step;
        return { outward: [Math.cos(angle), Math.sin(angle)], lane: null };
    });
}

function dropEntryOf({ region }: IRoomPlan, { outward, lane }: IEdgeAim): IClaimEntry {
    const frame = edgeClaimOf(roomEdgeStripOf(roomFloorOf(region), outward, false, lane));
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

function entryGap(first: IClaimEntry, second: IClaimEntry, margin: number): number {
    const gapX = first.frame.centerX - second.frame.centerX;
    const gapZ = first.frame.centerZ - second.frame.centerZ;
    const reach = first.reach + second.reach + margin;
    return gapX * gapX + gapZ * gapZ >= reach * reach
        ? Infinity
        : boxFrameGap(first.frame, second.frame);
}

function requiredGap(first: IClaimEntry, second: IClaimEntry): number {
    return isLinkedRoomPair(first, second) ? 0 : Math.min(first.clearance, second.clearance);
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

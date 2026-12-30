import { clamp, keysOf, lerp, range, requireAbove, smoothstep } from "@/lib/helpers";
import { CHAPTER_TEXT } from "@/constants/strings";
import { boxEdgeTravel, edgeStripOf } from "@/lib/groundBoxes";
import { segmentFrame } from "@/lib/lineGeometry";
import type {
    FeatureKind,
    IChapterRegion,
    IChapterTier,
    IFeatureContract,
    IPlannedLink,
    IRepoReference,
    RegionCue,
} from "@/types/realm";
import {
    CorridorClimbStyle,
    type IBoxFrame,
    type IEdgeLane,
    type IEdgeStrip,
    type IHillEnd,
    type ILinkHill,
    type ILinkPath,
    type IRegionBox,
    type IStairsProfile,
} from "@/types/world";
import {
    FLOOR_RELIEF_HEIGHTS,
    GAP_CROSSING,
    GATE_RULES,
    TERRAIN,
    WATER_CHANNEL,
    WATER_COURSE,
    metresToUnits,
} from "@/constants/world";
import {
    BRIDGE_DEMAND,
    CROSSING_CUT_DEPTH,
    CROSSING_SPAN,
    DODGE,
    GATE_HALF_WIDTH,
    LEVEL_HEIGHT,
    LONGEST_FOLLOW_DISTANCE,
    PLAYER,
    PLAYER_MOTOR_TUNING,
    SIGHT_EYES,
    SPAN_CLEARANCE,
    SPRINT_JUMP_REACH,
    START_FLOOR_RADIUS,
    WALL_RUN_SPAN,
    levelElevation,
} from "@/constants/player";
import { FIGHT_CORE_RADIUS, SCENE_LAYOUT } from "@/constants/placement";
import { ARCHETYPES } from "@/constants/enemies";

const BOSS_STRIKE_REACH =
    ARCHETYPES.boss.radius +
    ARCHETYPES.boss.attacks.reduce((farthest, attack) => Math.max(farthest, attack.range[1]), 0);

const CAMERA_ROOM = LONGEST_FOLLOW_DISTANCE;

const ARENA_FIGHT_RADIUS = FIGHT_CORE_RADIUS + BOSS_STRIKE_REACH + CAMERA_ROOM;

const SIDE_ROOM_PAIRS: readonly { link: FeatureKind; room: FeatureKind }[] = [
    { link: "secretPassage", room: "hiddenBossArena" },
    { link: "puzzleGate", room: "sealedRoom" },
];

const QUIET_SIDE_KIND: FeatureKind = "story";

const SCENE_REACH = { shrine: 30, settled: 40, side: 10, perch: 10.5, arenaRim: 34 };

export const DEV_OVERRIDES_ENABLED =
    process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_REALM_OVERRIDES === "true";

export const CHAPTER_DESIGN = {
    minChapters: 1,
    maxChapters: 7,
    seedOffsetPerChapter: 7919,
    bossContributorRank: 0,
    hiddenBossContributorRank: 1,
    eraSignalNeutral: 0.5,
};

export const LORE_DESIGN = {
    linesPerEra: 5,
    maxLength: 160,
    minimumWords: 4,
    releasePattern: /\b(release[sd]?|v?\d+\.\d+(\.\d+)?)\b/i,
    mergePattern: /^merge\b/i,
    emailPattern: /[\w.+-]+@[\w-]+(\.[\w-]+)+/g,
    linkPattern: /https?:\/\/\S+/g,
    whitespacePattern: /\s+/g,
};

export const CHAPTER_TIERS_BY_COMMIT_COUNT: IChapterTier[] = [
    { upperBound: 30, chapterCount: 3 },
    { upperBound: 500, chapterCount: 4 },
    { upperBound: 5000, chapterCount: 5 },
    { upperBound: 25000, chapterCount: 6 },
];

export const CHAPTER_TIERS_BY_DIRECTORY_COUNT: IChapterTier[] = [
    { upperBound: 8, chapterCount: 3 },
    { upperBound: 25, chapterCount: 4 },
    { upperBound: 80, chapterCount: 5 },
    { upperBound: 200, chapterCount: 6 },
];

export const REGION_DESIGN = {
    regionGap: 45,
    spawnSizeRatio: 0.25,
    repeatIdSeparator: "#",
};

export const SPACE_BUDGET = {
    fightFloorMetres: range(30, 50),
    quietFloorMetres: range(20, 40),
    shortestLink: CROSSING_CUT_DEPTH,
    approachMetres: range(20, 30),
};

export const PLAIN_LINK_LENGTH = Math.max(SPACE_BUDGET.shortestLink, REGION_DESIGN.regionGap);

export const FEATURE_RULES = {
    minimumRouteRooms: 7,
    maximumRouteRooms: 12,
    maximumBranches: 3,
    directoryDoublingsPerBranch: 3,
    enemyCountRange: range(3, 6),
    enemyCountJitter: 0.25,
    chaseIntensity: 0.6,
    fightKinds: ["fight", "elite", "bossArena"] satisfies readonly FeatureKind[],
    campKinds: ["fight", "elite"] satisfies readonly FeatureKind[],
    bossApproachKinds: ["elite", "shrine"] satisfies readonly FeatureKind[],
    sideRoomPairs: SIDE_ROOM_PAIRS,
    quietSideKind: QUIET_SIDE_KIND,
    roomGrowth: 1.8,
    placementRounds: 3,
    replanAttempts: 4,
    planVersion: 4,
    settledKinds: ["lookout", "approach", "chase"] satisfies readonly FeatureKind[],
};

export const PLAN_BOUNDARY_MARGIN = SPRINT_JUMP_REACH + CAMERA_ROOM;

const RING_BLEND_RANGE = range(40, 60);

export const RING_RULES = {
    blendRange: RING_BLEND_RANGE,
    minimumStretch: 2 * RING_BLEND_RANGE[1],
};

export const EDGE_RULES = {
    extraOpenEdges: 1,
    candidateHeadings: 16,
    clearSamples: 12,
    lipMetres: 4,
    stripShareOfFloor: 0.7,
    clearMetres: 60,
    sideClearMetres: 12,
    viewLaneMetres: 24,
    guardReach:
        metresToUnits(SPACE_BUDGET.approachMetres[0] + DODGE.targetTravelMetres) +
        SPRINT_JUMP_REACH,
};

export const EDGE_LIP_REACH = metresToUnits(EDGE_RULES.lipMetres);

export const EDGE_CLEAR_LENGTH = metresToUnits(EDGE_RULES.clearMetres);

export const EDGE_SIDE_CLEAR = metresToUnits(EDGE_RULES.sideClearMetres);

export const ROUTE_DESIGN = {
    minTurnAngle: Math.PI / 4,
    maxTurnAngle: Math.PI * 0.62,
    placementAttempts: 12,
    spacingGrowthPerAttempt: 0.25,
    linkClearance: 5,
    terraceLevelRange: [-2, 2],
    terraceLevelSteps: [-1, 0, 0, 1],
    sideRoomLevelDrop: 1,
};

export const LINK_DESIGN = {
    minWidth: 15,
    maxWidth: 30,
    widthRatio: 0.4,
};

export const ROOT_REGION = {
    id: ".",
    displayName: CHAPTER_TEXT.rootRegionName,
};

export const GITHUB_API = {
    baseUrl: "https://api.github.com",
    requestTimeoutMs: 30000,
    repositoryPartPattern: /^(?!\.{1,2}$)[\w.-]+$/,
};

export const SMALL_REPOSITORY_FILE_LIMIT = 400;

export const NEWEST_COMMIT_POSITION = 0;

export const HEAD_CHECK_TTL_MS = 10 * 60 * 1000;

export const FEATURED_REALM_LIMIT = 12;

export const QUICK_PLAY_FALLBACK_REPOS: IRepoReference[] = [
    { owner: "expressjs", name: "express" },
    { owner: "chalk", name: "chalk" },
    { owner: "axios", name: "axios" },
    { owner: "lodash", name: "lodash" },
    { owner: "sveltejs", name: "svelte" },
    { owner: "pallets", name: "flask" },
];

const LANE_HALF = requireAbove("link lane half width", LINK_DESIGN.minWidth / 2, GATE_HALF_WIDTH);

export const RIVER_BAND_HALF_WIDTH = WATER_COURSE.halfWidthWide + WATER_COURSE.meanderAmplitude;

export const RIVER_EXIT_HALF_WIDTH = RIVER_BAND_HALF_WIDTH + WATER_CHANNEL.bankWidth;

const HILL_SLOPE = LEVEL_HEIGHT / PLAIN_LINK_LENGTH;

const HILL_CREST_RUN = LANE_HALF;

const HILL_CREST_RUN_SQUARED = HILL_CREST_RUN * HILL_CREST_RUN;

const SIGHT_LINE_UNDULATION_TERMS = 2;

const HILL_CLEARANCE =
    SIGHT_LINE_UNDULATION_TERMS * Math.max(...Object.values(FLOOR_RELIEF_HEIGHTS));

const STAIRS_SLOPE = Math.tan(PLAYER_MOTOR_TUNING.minSlopeSlideAngle * TERRAIN.passageSlopeShare);

const STAIRS_FLIGHT_RISE = LEVEL_HEIGHT / 2;

const STAIRS_LANDING_RUN = metresToUnits(TERRAIN.passagePathMetres);

const STAIRS_SWAY = STAIRS_FLIGHT_RISE / 2;

const STAIRS_LEVEL_STEPS = [-2, -1, 1, 2];

const STAIRS_SPAN = stairsRun(LEVEL_HEIGHT * Math.max(...STAIRS_LEVEL_STEPS.map(Math.abs)));

const APPROACH_LENGTH = metresToUnits(SPACE_BUDGET.approachMetres[0]);

const FIGHT_FLOOR_REACH = FIGHT_CORE_RADIUS + 2 * SCENE_REACH.perch;

const BRIDGE_GAPS_MOST =
    Math.floor(
        (STAIRS_SPAN +
            2 * APPROACH_LENGTH -
            2 * metresToUnits(GAP_CROSSING.apronMetres) -
            CROSSING_SPAN) /
            BRIDGE_DEMAND.gapStepUnits
    ) + 1;

const ROOM_CONTRACT: IFeatureContract = {
    anchor: "room",
    placement: {
        onRoute: true,
        onSide: false,
        perChapter: [0, 0],
        neverAfter: [],
        routeWindow: [0, 1],
        fromIntensity: 0,
        edge: "may",
    },
    space: {
        floorRadius: metresToUnits(SPACE_BUDGET.quietFloorMetres[0]) / 2,
        openRadius: CAMERA_ROOM,
        keepsCore: false,
        approachLength: APPROACH_LENGTH,
        cameraRoom: CAMERA_ROOM,
    },
    entrances: { count: [1, 3], halfWidth: LANE_HALF },
    height: { levelSteps: [], riseAboveNeighbours: 0, overhead: 0 },
    traversal: null,
    sight: "free",
    hostsBoss: false,
    checks: ["overlap", "built", "clearance"],
    repairs: ["moreHeadings", "lengthenLinks", "moveOutward"],
    degradesTo: null,
    score: [],
};

const SHRINE_SPACE: IFeatureContract["space"] = {
    ...ROOM_CONTRACT.space,
    floorRadius: roomHalfExtent(SPACE_BUDGET.quietFloorMetres[0], SCENE_REACH.shrine, CAMERA_ROOM),
};

const SETTLED_SPACE: IFeatureContract["space"] = {
    ...ROOM_CONTRACT.space,
    floorRadius: roomHalfExtent(SPACE_BUDGET.quietFloorMetres[0], SCENE_REACH.settled, CAMERA_ROOM),
};

const SIDE_SPACE: IFeatureContract["space"] = {
    ...ROOM_CONTRACT.space,
    floorRadius: roomHalfExtent(SPACE_BUDGET.quietFloorMetres[0], SCENE_REACH.side, CAMERA_ROOM),
};

const ARENA_CONTRACT: IFeatureContract = {
    ...ROOM_CONTRACT,
    placement: { ...ROOM_CONTRACT.placement, perChapter: [1, 1], edge: "never" },
    space: {
        ...ROOM_CONTRACT.space,
        floorRadius: roomHalfExtent(0, ARENA_FIGHT_RADIUS + SCENE_REACH.arenaRim),
        openRadius: ARENA_FIGHT_RADIUS,
    },
    hostsBoss: true,
    sight: "free",
    checks: ["overlap", "built", "fight", "levels"],
};

const LINK_TRAVERSAL: NonNullable<IFeatureContract["traversal"]> = {
    spanLength: CROSSING_SPAN,
    gapRange: [1, 1],
    laneHalfWidth: LANE_HALF,
    climbStyle: CorridorClimbStyle.Ramp,
    closesSides: false,
    isWalkable: true,
};

const GAP_TRAVERSAL: NonNullable<IFeatureContract["traversal"]> = {
    ...LINK_TRAVERSAL,
    climbStyle: CorridorClimbStyle.Crossing,
    closesSides: true,
};

const LINK_CONTRACT: IFeatureContract = {
    ...ROOM_CONTRACT,
    anchor: "link",
    space: {
        floorRadius: 0,
        openRadius: 0,
        keepsCore: false,
        approachLength: metresToUnits(GAP_CROSSING.apronMetres),
        cameraRoom: CAMERA_ROOM,
    },
    entrances: { count: [2, 2], halfWidth: LANE_HALF },
    height: { levelSteps: [0], riseAboveNeighbours: 0, overhead: SPAN_CLEARANCE },
    traversal: LINK_TRAVERSAL,
    checks: ["overlap", "oneRoute", "levels"],
    repairs: ["moveTraversal", "lengthenLinks"],
};

const GATE_TRAVERSAL: NonNullable<IFeatureContract["traversal"]> = {
    ...LINK_TRAVERSAL,
    spanLength: metresToUnits(GATE_RULES.depthMetres),
    laneHalfWidth: GATE_HALF_WIDTH,
    climbStyle: CorridorClimbStyle.Gated,
    closesSides: true,
    isWalkable: false,
};

const GATE_CONTRACT: IFeatureContract = {
    ...LINK_CONTRACT,
    placement: { ...LINK_CONTRACT.placement, onRoute: false, onSide: true, perChapter: [0, 1] },
    space: { ...LINK_CONTRACT.space, approachLength: metresToUnits(GATE_RULES.apronMetres) },
    entrances: { count: [2, 2], halfWidth: GATE_HALF_WIDTH },
    traversal: GATE_TRAVERSAL,
    repairs: ["swapHost", "lengthenLinks"],
};

const UNBUILT_CONTRACT: IFeatureContract = {
    ...ROOM_CONTRACT,
    placement: { ...ROOM_CONTRACT.placement, onRoute: false },
};

const WATER_CONTRACT: IFeatureContract = {
    ...UNBUILT_CONTRACT,
    anchor: "claim",
    checks: ["built"],
};

export const FEATURE_CONTRACTS: Record<FeatureKind, IFeatureContract> = {
    start: {
        ...ROOM_CONTRACT,
        placement: { ...ROOM_CONTRACT.placement, perChapter: [1, 1], edge: "open" },
        space: {
            ...ROOM_CONTRACT.space,
            floorRadius: Math.max(SHRINE_SPACE.floorRadius, START_FLOOR_RADIUS),
        },
        checks: ROOM_CONTRACT.checks.filter((kind) => kind !== "built"),
        entrances: { count: [1, 2], halfWidth: LANE_HALF },
        sight: "seen",
    },
    fight: {
        ...ROOM_CONTRACT,
        placement: {
            ...ROOM_CONTRACT.placement,
            perChapter: [1, FEATURE_RULES.maximumRouteRooms],
            neverAfter: ["fight", "elite"],
            edge: "never",
        },
        space: {
            ...ROOM_CONTRACT.space,
            floorRadius: roomHalfExtent(SPACE_BUDGET.fightFloorMetres[0], FIGHT_FLOOR_REACH),
            openRadius: FIGHT_CORE_RADIUS,
            keepsCore: true,
        },
        sight: "revealed",
        score: [{ cue: "changeShare", target: 1, weight: 2 }],
    },
    elite: {
        ...ROOM_CONTRACT,
        placement: {
            ...ROOM_CONTRACT.placement,
            perChapter: [1, 1],
            neverAfter: ["fight"],
            edge: "never",
        },
        space: {
            ...ROOM_CONTRACT.space,
            floorRadius: roomHalfExtent(SPACE_BUDGET.fightFloorMetres[1], FIGHT_FLOOR_REACH),
            openRadius: FIGHT_CORE_RADIUS,
            keepsCore: true,
        },
        sight: "revealed",
        score: [{ cue: "changeShare", target: 1, weight: 1 }],
    },
    perch: { ...UNBUILT_CONTRACT, anchor: "claim", checks: ["built", "guards"] },
    shrine: {
        ...ROOM_CONTRACT,
        placement: { ...ROOM_CONTRACT.placement, perChapter: [1, 2] },
        space: SHRINE_SPACE,
        score: [{ cue: "depth", target: 0.5, weight: 1 }],
    },
    lookout: {
        ...ROOM_CONTRACT,
        placement: {
            ...ROOM_CONTRACT.placement,
            perChapter: [1, 1],
            routeWindow: [0, 0.5],
            edge: "open",
        },
        space: SETTLED_SPACE,
        height: { ...ROOM_CONTRACT.height, riseAboveNeighbours: 1 },
        sight: "seen",
        checks: ["overlap", "built", "clearance", "levels"],
        score: [{ cue: "sizeRatio", target: 1, weight: 1 }],
    },
    bossArena: {
        ...ARENA_CONTRACT,
        placement: { ...ARENA_CONTRACT.placement, neverAfter: ["fight"] },
    },
    hiddenBossArena: {
        ...ARENA_CONTRACT,
        placement: {
            ...ARENA_CONTRACT.placement,
            onRoute: false,
            onSide: true,
            perChapter: [0, 1],
        },
        sight: "hidden",
        checks: ["overlap", "built", "fight", "sight"],
        repairs: ["moreHeadings", "swapHost", "lengthenLinks"],
    },
    puzzleGate: { ...GATE_CONTRACT, score: [{ cue: "nesting", target: 1, weight: 1 }] },
    sealedRoom: {
        ...ROOM_CONTRACT,
        placement: {
            ...ROOM_CONTRACT.placement,
            onRoute: false,
            onSide: true,
            perChapter: [0, 1],
            edge: "never",
        },
        space: SIDE_SPACE,
        repairs: ["moreHeadings", "swapHost", "lengthenLinks"],
        score: [{ cue: "nesting", target: 1, weight: 1 }],
    },
    secretPassage: {
        ...GATE_CONTRACT,
        height: { ...GATE_CONTRACT.height, levelSteps: [0, -1] },
        traversal: { ...GATE_TRAVERSAL, climbStyle: CorridorClimbStyle.Hidden },
        sight: "hidden",
        checks: ["overlap", "oneRoute", "levels", "sight"],
        score: [{ cue: "removedShare", target: 1, weight: 1 }],
    },
    gorgeLedge: {
        ...LINK_CONTRACT,
        placement: { ...LINK_CONTRACT.placement, perChapter: [0, 1] },
        height: { ...LINK_CONTRACT.height, levelSteps: [0, -1] },
        traversal: GAP_TRAVERSAL,
        checks: ["overlap", "oneRoute", "levels", "demand"],
        degradesTo: "stairs",
        score: [{ cue: "changeShare", target: 1, weight: 1 }],
    },
    collapsingBridge: {
        ...LINK_CONTRACT,
        placement: { ...LINK_CONTRACT.placement, perChapter: [0, 1] },
        traversal: { ...GAP_TRAVERSAL, gapRange: [1, BRIDGE_GAPS_MOST] },
        checks: ["overlap", "oneRoute", "levels", "demand"],
        degradesTo: "gorgeLedge",
        score: [{ cue: "removedShare", target: 1, weight: 1 }],
    },
    stairs: {
        ...LINK_CONTRACT,
        placement: { ...LINK_CONTRACT.placement, perChapter: [0, 2] },
        height: { ...LINK_CONTRACT.height, levelSteps: STAIRS_LEVEL_STEPS },
        traversal: {
            ...LINK_TRAVERSAL,
            spanLength: STAIRS_SPAN,
            climbStyle: CorridorClimbStyle.Passage,
            closesSides: true,
        },
        space: {
            ...LINK_CONTRACT.space,
            approachLength: APPROACH_LENGTH,
        },
        score: [{ cue: "nesting", target: 1, weight: 1 }],
    },
    wallRunGap: {
        ...LINK_CONTRACT,
        placement: { ...LINK_CONTRACT.placement, perChapter: [0, 1] },
        traversal: {
            ...LINK_TRAVERSAL,
            spanLength: WALL_RUN_SPAN,
            closesSides: true,
            isWalkable: false,
        },
        checks: ["overlap", "oneRoute", "levels", "demand"],
        score: [{ cue: "sizeRatio", target: 1, weight: 1 }],
    },
    blocker: { ...UNBUILT_CONTRACT, anchor: "claim" },
    hill: { ...UNBUILT_CONTRACT, anchor: "link", sight: "revealed", checks: ["sight"] },
    river: WATER_CONTRACT,
    ford: WATER_CONTRACT,
    waterfall: { ...UNBUILT_CONTRACT, anchor: "claim" },
    loreSpot: UNBUILT_CONTRACT,
    edge: { ...UNBUILT_CONTRACT, anchor: "edge" },
    story: {
        ...ROOM_CONTRACT,
        placement: {
            ...ROOM_CONTRACT.placement,
            onSide: true,
            perChapter: [0, FEATURE_RULES.maximumRouteRooms],
        },
        space: SIDE_SPACE,
        score: [{ cue: "removedShare", target: 1, weight: 1 }],
    },
    chase: {
        ...ROOM_CONTRACT,
        placement: {
            ...ROOM_CONTRACT.placement,
            perChapter: [0, 1],
            fromIntensity: FEATURE_RULES.chaseIntensity,
        },
        space: SETTLED_SPACE,
        score: [
            { cue: "changeShare", target: 1, weight: 1 },
            { cue: "depth", target: 1, weight: 0.5 },
        ],
    },
    approach: {
        ...ROOM_CONTRACT,
        placement: { ...ROOM_CONTRACT.placement, perChapter: [0, FEATURE_RULES.maximumRouteRooms] },
        space: SETTLED_SPACE,
        score: [{ cue: "changeShare", target: 0, weight: 1 }],
    },
};

export const FEATURE_KINDS = keysOf(FEATURE_CONTRACTS);

export const BOSS_HOST_KINDS = FEATURE_KINDS.filter((kind) => FEATURE_CONTRACTS[kind].hostsBoss);

function roomHalfExtent(budgetMetres: number, sceneReach: number, openRadius = 0): number {
    return Math.max(
        metresToUnits(budgetMetres) / 2,
        sceneReach + SCENE_LAYOUT.siteMargin + SCENE_LAYOUT.trailClearance + openRadius
    );
}

function stairsFlightsOf(rise: number): number {
    return Math.max(1, Math.ceil(Math.abs(rise) / STAIRS_FLIGHT_RISE));
}

function stairsRun(rise: number): number {
    return Math.abs(rise) / STAIRS_SLOPE + (stairsFlightsOf(rise) - 1) * STAIRS_LANDING_RUN;
}

export function stairsProfileOf(rise: number, run: number): IStairsProfile {
    const flights = stairsFlightsOf(rise);
    const climb = Math.abs(rise) / STAIRS_SLOPE;
    const landingRun =
        flights > 1 ? clamp((run - climb) / (flights - 1), 0, STAIRS_LANDING_RUN) : 0;
    const flightRun = (run - (flights - 1) * landingRun) / flights;
    return { flights, flightRun, period: flightRun + landingRun, run };
}

export function stairsRiseShareAt(
    { flights, flightRun, period }: IStairsProfile,
    travelled: number
): number {
    const along = Math.max(0, travelled);
    const flight = Math.min(Math.floor(along / period), flights - 1);
    return (
        (flight * flightRun + Math.min(along - flight * period, flightRun)) / (flights * flightRun)
    );
}

export function stairsSwayAt({ flights, run }: IStairsProfile, travelled: number): number {
    return STAIRS_SWAY * Math.sin((Math.PI * flights * clamp(travelled, 0, run)) / run);
}

export function stairsHalfReachOf(pathWidth: number): number {
    return pathWidth / 2 + STAIRS_SWAY * 2;
}

export function stairsHalfWidthAt(
    { flights, flightRun, period }: IStairsProfile,
    travelled: number,
    pathWidth: number
): number {
    const landingRun = period - flightRun;
    if (flights < 2 || !(landingRun > 0)) return pathWidth / 2;
    const landing = clamp(
        Math.round((travelled - flightRun - landingRun / 2) / period),
        0,
        flights - 2
    );
    const distance = Math.abs(travelled - (landing * period + flightRun + landingRun / 2));
    return (
        pathWidth / 2 + STAIRS_SWAY * (1 - smoothstep(landingRun / 2, landingRun * 1.5, distance))
    );
}

export function roomEdgeStripOf(
    floor: IRegionBox,
    outward: readonly [number, number],
    isGuarded: boolean,
    lane: IEdgeLane | null = null
): IEdgeStrip {
    return edgeStripOf(
        floor,
        outward,
        EDGE_LIP_REACH,
        EDGE_RULES.stripShareOfFloor,
        isGuarded,
        lane
    );
}

export function edgeClaimOf(strip: IEdgeStrip): IBoxFrame {
    const halfDepth = EDGE_CLEAR_LENGTH / 2;
    return {
        centerX: strip.lipX + strip.outwardX * halfDepth,
        centerZ: strip.lipZ + strip.outwardZ * halfDepth,
        halfWidth: strip.halfWidth + TERRAIN.edgeStripFade,
        halfDepth,
        cosine: strip.outwardZ,
        sine: strip.outwardX,
    };
}

export function stairsSpan({
    spanCentre,
    fromElevation,
    toElevation,
}: Pick<ILinkPath, "spanCentre" | "fromElevation" | "toElevation">): {
    centre: number;
    halfRun: number;
} {
    return {
        centre: spanCentre,
        halfRun: Math.min(stairsRun(toElevation - fromElevation) / 2, spanCentre),
    };
}

export function stairsFootShift(
    path: Pick<ILinkPath, "climbStyle" | "spanCentre" | "fromElevation" | "toElevation">
): number {
    if (path.climbStyle !== CorridorClimbStyle.Passage) return 0;
    return -Math.sign(path.toElevation - path.fromElevation) * stairsSpan(path).halfRun;
}

export function linkIdOf({
    fromRegionId,
    toRegionId,
}: Pick<IPlannedLink, "fromRegionId" | "toRegionId">): string {
    return `${fromRegionId}>${toRegionId}`;
}

export function featureIdOf(kind: FeatureKind, anchorId: string): string {
    return `${kind}:${anchorId}`;
}

export function linkIndexByIdOf(
    linkPaths: readonly Pick<IPlannedLink, "fromRegionId" | "toRegionId">[]
): Map<string, number> {
    return new Map(linkPaths.map((path, index) => [linkIdOf(path), index]));
}

export function growthAt(attempt: number): number {
    return 1 + attempt * ROUTE_DESIGN.spacingGrowthPerAttempt;
}

export function regionCuesOf(
    region: IChapterRegion,
    deepestRoute: number
): Record<RegionCue, number> {
    return {
        changeShare: region.changeShare,
        depth: deepestRoute > 0 ? region.routeIndex / deepestRoute : 0,
        sizeRatio: region.sizeRatio,
    };
}

export function hillEndOf({ level }: IChapterRegion, travel: number): IHillEnd {
    return { floor: levelElevation(level), travel };
}

export function hillRunOf(near: IHillEnd, far: IHillEnd): number {
    let short = 0;
    let long = PLAIN_LINK_LENGTH;
    while (hillApexOf(near, far, long) === null) {
        short = long;
        long *= 2;
    }
    while (long - short > TERRAIN.targetCellSize) {
        const middle = (short + long) / 2;
        if (hillApexOf(near, far, middle) === null) short = middle;
        else long = middle;
    }
    return long + TERRAIN.targetCellSize;
}

export function linkHillBetween(
    near: IChapterRegion,
    far: IChapterRegion,
    nearRadius: number,
    farRadius: number
): ILinkHill | null {
    const { alongX, alongZ, length } = segmentFrame(
        near.mapPosition[0],
        near.mapPosition[1],
        far.mapPosition[0],
        far.mapPosition[1]
    );
    const nearEnd = hillEndOf(near, boxEdgeTravel(near.floorSize, alongX, alongZ));
    const farEnd = hillEndOf(far, boxEdgeTravel(far.floorSize, alongX, alongZ));
    const apex = hillApexOf(nearEnd, farEnd, length - nearEnd.travel - farEnd.travel);
    if (apex === null) return null;
    const share = (nearEnd.travel + apex.along) / length;
    const top = apex.top + TERRAIN.linkDrop;
    const rise = top - lerp(nearEnd.floor, farEnd.floor, share);
    return rise > 0
        ? {
              apexTravel: nearEnd.travel + apex.along,
              top,
              rise,
              halfWidth: lerp(nearRadius, farRadius, share),
          }
        : null;
}

export function hillElevationAt({ apexTravel, top }: ILinkHill, travel: number): number {
    const along = travel - apexTravel;
    return top - HILL_SLOPE * (Math.sqrt(along * along + HILL_CREST_RUN_SQUARED) - HILL_CREST_RUN);
}

export function hillHalfReachOf({ halfWidth }: ILinkHill): number {
    return halfWidth * (1 + TERRAIN.reliefWidthSpread);
}

function hillApexOf(
    near: IHillEnd,
    far: IHillEnd,
    run: number
): { along: number; top: number } | null {
    const lineAtEdge = SIGHT_EYES.hidden + HILL_CLEARANCE;
    const falls = [0, 2 * far.travel].map(
        (farReach) =>
            (far.floor + PLAYER.height - near.floor - SIGHT_EYES.hidden) / (run + farReach)
    );
    let lowest = HILL_CREST_RUN;
    let highest = run - HILL_CREST_RUN;
    const bound = (coefficient: number, limit: number): void => {
        if (coefficient > 0) lowest = Math.max(lowest, limit / coefficient);
        else if (coefficient < 0) highest = Math.min(highest, limit / coefficient);
        else if (limit > 0) highest = -Infinity;
    };
    for (const fall of falls) {
        bound(HILL_SLOPE - fall, lineAtEdge + HILL_SLOPE * HILL_CREST_RUN);
        bound(
            -(HILL_SLOPE + fall),
            lineAtEdge - (far.floor - near.floor) - HILL_SLOPE * (run - HILL_CREST_RUN)
        );
    }
    return lowest <= highest
        ? {
              along: highest,
              top: near.floor + Math.max(...falls.map((fall) => lineAtEdge + fall * highest)),
          }
        : null;
}

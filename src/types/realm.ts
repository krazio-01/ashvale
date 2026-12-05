import type { Vector2Tuple } from "three";
import type { IPreference } from "@/types/themes";
import type { CorridorClimbStyle, IRegionBox } from "@/types/world";

export interface IResolvedRealm {
    repositoryFullName: string;
    starCount: number;
    primaryLanguage: string | null;
    totalCommitCount: number;
    generationSeed: number;
    headCommitSha: string;
    chapters: IRealmChapter[];
}

export interface IRealmChapter {
    chapterIndex: number;
    seed: number;
    title: string;
    interludeParagraphs: string[];
    eraSignals: IEraSignals;
    loreLines: string[];
    spawnRegionId: string;
    bossRegionId: string;
    regions: IChapterRegion[];
    pathways: IPlannedLink[];
    boss: IChapterBoss | null;
    hiddenBoss: IChapterBoss | null;
    hiddenBossRegionId: string | null;
    plan?: IWorldPlan;
}

export interface IChapterRegion {
    regionId: string;
    directoryPath: string;
    displayName: string;
    mapPosition: [number, number];
    floorSize: [number, number];
    nestingDepth: number;
    fileCount: number;
    role: RegionRole;
    routeIndex: number;
    sizeRatio: number;
    changeShare: number;
    removedShare: number;
    level: number;
    purpose: RegionPurpose;
    enemyCount: number;
    edge: IRegionEdge;
}

interface IRegionEdge {
    kind: EdgeKind;
    outward: [number, number];
}

type RegionRole = "start" | "route" | "side" | "boss";

export type RegionPurpose =
    | "start"
    | "fight"
    | "elite"
    | "shrine"
    | "lookout"
    | "approach"
    | "blockedPath"
    | "storySpot"
    | "dangerCrossing"
    | "puzzle"
    | "secretPath"
    | "chase"
    | "boss";

export type EdgeKind = "layered" | "overlook" | "guarded";

export type RegionCue = "changeShare" | "depth" | "sizeRatio";

export type FeatureCue = RegionCue | "removedShare" | "nesting";

export type FeatureKind =
    | "start"
    | "fight"
    | "elite"
    | "perch"
    | "shrine"
    | "lookout"
    | "bossArena"
    | "hiddenBossArena"
    | "puzzleGate"
    | "sealedRoom"
    | "secretPassage"
    | "gorgeLedge"
    | "collapsingBridge"
    | "stairs"
    | "wallRunGap"
    | "blocker"
    | "hill"
    | "river"
    | "ford"
    | "waterfall"
    | "loreSpot"
    | "edge"
    | "story"
    | "chase"
    | "approach";

type FeatureAnchor = "room" | "link" | "edge" | "claim";

export type CheckKind =
    | "oneRoute"
    | "sight"
    | "clearance"
    | "demand"
    | "fight"
    | "overlap"
    | "levels"
    | "built"
    | "opening";

export type RepairStep =
    "moreHeadings" | "swapHost" | "moveTraversal" | "lengthenLinks" | "moveOutward";

export interface IFeatureContract {
    anchor: FeatureAnchor;
    placement: {
        onRoute: boolean;
        onSide: boolean;
        perChapter: readonly [number, number];
        neverAfter: readonly FeatureKind[];
        routeWindow: readonly [number, number];
        fromIntensity: number;
        edge: "open" | "may" | "never";
    };
    space: {
        floorRadius: number;
        openRadius: number;
        keepsCore: boolean;
        approachLength: number;
        cameraRoom: number;
    };
    entrances: { count: readonly [number, number]; halfWidth: number };
    height: { levelSteps: readonly number[]; riseAboveNeighbours: number; overhead: number };
    traversal: {
        spanLength: number;
        gapRange: readonly [number, number];
        laneHalfWidth: number;
        climbStyle: CorridorClimbStyle;
        closesSides: boolean;
        isWalkable: boolean;
    } | null;
    sight: "hidden" | "seen" | "revealed" | "free";
    hostsBoss: boolean;
    checks: readonly CheckKind[];
    repairs: readonly RepairStep[];
    degradesTo: FeatureKind | null;
    score: readonly IPreference<FeatureCue>[];
}

export interface IFeatureClaim extends IRegionBox {
    featureId: string;
    shape: "box" | "lane" | "band";
    yaw: number;
    use: "open" | "solid" | "traversal" | "water" | "hidden" | "approach";
}

export interface IPlanEntrance {
    linkId: string;
    point: Vector2Tuple;
    inward: Vector2Tuple;
}

export interface IFeaturePlan {
    featureId: string;
    kind: FeatureKind;
    anchorId: string;
    seed: number;
    level: number | null;
    gapCount: number | null;
    claims: IFeatureClaim[];
    entrances: IPlanEntrance[];
    repairs: RepairStep[];
}

export interface IFeatureCheck {
    featureId: string;
    kind: CheckKind;
    passed: boolean;
    attempts: number;
    detail: string;
}

export type RingKind = "bank" | "wall" | "vista";

export interface IRingStretch {
    heading: number;
    kind: RingKind;
}

export interface IPlanBoundary {
    centerX: number;
    centerZ: number;
    radius: number;
    margin: number;
    ring: IRingStretch[];
}

export interface IWorldPlan {
    version: number;
    regions: IChapterRegion[];
    links: IPlannedLink[];
    features: IFeaturePlan[];
    boundary: IPlanBoundary;
    checks: IFeatureCheck[];
    replans: number;
}

export type IPlanView = Omit<IWorldPlan, "regions" | "links">;

export interface IEraSignals {
    vanishedShare: number;
    growth: number;
    intensity: number;
}

export interface IPlannedLink {
    fromRegionId: string;
    toRegionId: string;
    corridorWidth: number;
}

export interface IChapterBoss {
    contributorLogin: string;
    avatarUrl: string;
    commitShare: number;
    commitGapVariation: number;
    chapterAppearanceCount: number;
}

export interface IRepoReference {
    owner: string;
    name: string;
}

export interface IFeaturedRealm {
    repositoryOwner: string;
    repositoryName: string;
    repositoryFullName: string;
}

export interface ISuccessResponse<TData> {
    success: true;
    message: string;
    data: TData;
}

export interface IErrorResponse {
    success: false;
    message: string;
    data: null;
}

export interface IChapterTier {
    upperBound: number;
    chapterCount: number;
}

export interface IChapterArcEntry {
    title: string;
}

export interface IGithubCommit {
    sha: string;
    committedAt: Date;
    message: string;
}

export interface IGithubFile {
    path: string;
    sha: string;
}

export interface IGithubTree {
    directoryPaths: string[];
    files: IGithubFile[];
    isTruncated: boolean;
    unavailablePaths: string[];
}

export interface IGithubContributor {
    login: string;
    avatarUrl: string;
    sampledCommitCount: number;
    commitGapVariation: number;
    isBotAccount: boolean;
}

export interface IEraCommitSample {
    contributors: IGithubContributor[];
    messages: string[];
}

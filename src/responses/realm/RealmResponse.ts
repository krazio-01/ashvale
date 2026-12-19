import type { Vector2Tuple } from "three";
import type {
    IChapterBoss,
    IChapterRegion,
    IEraSignals,
    IFeatureClaim,
    IFeaturedRealm,
    IRealmChapter,
    IPlannedLink,
    IPlanBoundary,
    IPlanView,
    IResolvedRealm,
    IWorldPlan,
} from "@/types/realm";
import { keysOf, mapFields, roundTo } from "@/lib/helpers";

export class RealmResponse {
    version: string;
    chapters: ChapterResponse[];

    constructor(realm: IResolvedRealm) {
        this.version = realm.headCommitSha;
        this.chapters = realm.chapters.map((chapter) => new ChapterResponse(chapter));
    }
}

export class ChapterResponse {
    private static readonly WORLD_UNIT_STEPS = 100;

    private static readonly RATIO_STEPS = 1000;

    private static readonly REGION_RATIO_KEYS = [
        "sizeRatio",
        "changeShare",
        "removedShare",
    ] satisfies (keyof IChapterRegion)[];

    private static readonly CLAIM_WORLD_KEYS = [
        "centerX",
        "centerZ",
        "halfWidth",
        "halfDepth",
    ] satisfies (keyof IFeatureClaim)[];

    private static readonly BOUNDARY_WORLD_KEYS = [
        "centerX",
        "centerZ",
        "radius",
        "margin",
    ] satisfies (keyof IPlanBoundary)[];

    private static readonly LINK_WORLD_KEYS = ["laneWidth"] satisfies (keyof IPlannedLink)[];

    private static readonly BOSS_RATIO_KEYS = [
        "commitShare",
        "commitGapVariation",
    ] satisfies (keyof IChapterBoss)[];

    private static readonly roundWorldUnits = (value: number): number =>
        roundTo(value, ChapterResponse.WORLD_UNIT_STEPS);

    private static readonly roundRatio = (value: number): number =>
        roundTo(value, ChapterResponse.RATIO_STEPS);

    private static readonly roundPoint = ([x, z]: Vector2Tuple): Vector2Tuple => [
        ChapterResponse.roundWorldUnits(x),
        ChapterResponse.roundWorldUnits(z),
    ];

    private static roundRegion(region: IChapterRegion): IChapterRegion {
        const { roundPoint, roundRatio } = ChapterResponse;
        const rounded = mapFields(region, ChapterResponse.REGION_RATIO_KEYS, roundRatio);
        rounded.mapPosition = roundPoint(region.mapPosition);
        rounded.floorSize = roundPoint(region.floorSize);
        return rounded;
    }

    private static readonly roundClaim = (claim: IFeatureClaim): IFeatureClaim => {
        const rounded = mapFields(
            claim,
            ChapterResponse.CLAIM_WORLD_KEYS,
            ChapterResponse.roundWorldUnits
        );
        rounded.yaw = ChapterResponse.roundRatio(claim.yaw);
        return rounded;
    };

    private static roundPlan(plan: IWorldPlan): IPlanView {
        const { roundPoint, roundRatio } = ChapterResponse;
        return {
            version: plan.version,
            checks: plan.checks,
            replans: plan.replans,
            features: plan.features.map((feature) => ({
                ...feature,
                claims: feature.claims.map(ChapterResponse.roundClaim),
                entrances: feature.entrances.map(({ linkId, point, inward }) => ({
                    linkId,
                    point: roundPoint(point),
                    inward: [roundRatio(inward[0]), roundRatio(inward[1])],
                })),
            })),
            boundary: ChapterResponse.roundBoundary(plan.boundary),
        };
    }

    private static roundBoundary(boundary: IPlanBoundary): IPlanBoundary {
        const { roundRatio, roundWorldUnits } = ChapterResponse;
        const rounded = mapFields(boundary, ChapterResponse.BOUNDARY_WORLD_KEYS, roundWorldUnits);
        rounded.ring = boundary.ring.map(({ heading, kind }) => ({
            heading: roundRatio(heading),
            kind,
        }));
        return rounded;
    }

    private static readonly roundLink = (link: IPlannedLink): IPlannedLink =>
        mapFields(link, ChapterResponse.LINK_WORLD_KEYS, ChapterResponse.roundWorldUnits);

    private static readonly roundBoss = (boss: IChapterBoss | null): IChapterBoss | null =>
        boss === null
            ? null
            : mapFields(boss, ChapterResponse.BOSS_RATIO_KEYS, ChapterResponse.roundRatio);

    chapterIndex: number;
    seed: number;
    title: string;
    interludeParagraphs: string[];
    eraSignals: IEraSignals;
    loreLines: string[];
    spawnRegionId: string;
    bossRegionId: string;
    regions: IChapterRegion[];
    links: IPlannedLink[];
    boss: IChapterBoss | null;
    hiddenBoss: IChapterBoss | null;
    hiddenBossRegionId: string | null;
    plan: IPlanView;

    constructor(chapter: IRealmChapter) {
        this.chapterIndex = chapter.chapterIndex;
        this.seed = chapter.seed;
        this.title = chapter.title;
        this.interludeParagraphs = chapter.interludeParagraphs;
        this.eraSignals = mapFields(
            chapter.eraSignals,
            keysOf(chapter.eraSignals),
            ChapterResponse.roundRatio
        );
        this.loreLines = chapter.loreLines;
        this.spawnRegionId = chapter.spawnRegionId;
        this.bossRegionId = chapter.bossRegionId;
        this.regions = chapter.regions.map(ChapterResponse.roundRegion);
        this.links = chapter.links.map(ChapterResponse.roundLink);
        this.boss = ChapterResponse.roundBoss(chapter.boss);
        this.hiddenBoss = ChapterResponse.roundBoss(chapter.hiddenBoss);
        this.hiddenBossRegionId = chapter.hiddenBossRegionId;
        this.plan = ChapterResponse.roundPlan(chapter.plan);
    }
}

export class FeaturedRealmResponse {
    owner: string;
    name: string;

    constructor(realm: IFeaturedRealm) {
        this.owner = realm.repositoryOwner;
        this.name = realm.repositoryName;
    }
}

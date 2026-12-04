import { FEATURE_CONTRACTS, LINK_DESIGN, linkIndexByIdOf } from "@/constants/realm";
import { ENEMY_MARKERS, SCENE_LAYOUT } from "@/constants/placement";
import { ARCHETYPES } from "@/constants/enemies";
import { PLAYER, PLAYER_REACH, SIGHT_EYES } from "@/constants/player";
import { PLAN_CHECK_TEXT } from "@/constants/strings";
import { QUALITY_PRESETS } from "@/constants/ui";
import { FULL_TURN, keysOf, lerp, pointAtAngle, type IPlanarPoint } from "@/lib/helpers";
import { isInsideOrientedBox } from "@/lib/groundBoxes";
import { pathDirectionAt } from "@/lib/lineGeometry";
import { SCENE_SLOTS } from "@/world/composition/SceneSlots";
import { bandLaneHalfWidthOf } from "@/world/ChapterGeometry";
import type { IOpenArea, ISceneLayout } from "@/world/composition/SceneLayout";
import type { LandMap } from "@/world/terrain/LandMap";
import type { EdgeOpening } from "@/world/terrain/TerrainBorder";
import type { ILaneReachability, ITraversalLane } from "@/world/terrain/ReachabilityChecker";
import type {
    FeatureKind,
    IFeatureClaim,
    IFeatureContract,
    IFeaturePlan,
    IFeatureCheck,
    IPlanBoundary,
    IPlanEntrance,
    CheckKind,
} from "@/types/realm";
import type { ILinkPath, IOpening, IPlannedWater, IWaterCourse } from "@/types/world";
import type { Vector2Tuple } from "three";
import type { IArena, IOpenRoom, SceneSlotKind } from "@/types/scenes";

const BOSS_VISIBLE_RANGE = Math.max(
    ...keysOf(QUALITY_PRESETS).map((tier) => QUALITY_PRESETS[tier].world.enemyDrawDistance)
);

const SIGHT_SAMPLE_STEP = LINK_DESIGN.minWidth;

const CHECK_BY_KIND: Record<BrowserCheck, CheckRunner> = {
    oneRoute: ({ featureId }, { contract }, { laneReachabilities }) => {
        const reachability = laneReachabilities.get(featureId);
        if (reachability?.hasBypass) return PLAN_CHECK_TEXT.oneRoute;
        const isCrossedOnFoot = contract.traversal?.isWalkable !== false;
        if (reachability && (reachability.isReachable || !isCrossedOnFoot)) return "";
        return PLAN_CHECK_TEXT.laneBlocked;
    },
    built: ({ anchorId }, { servingSlots }, { sceneLayout }) =>
        sceneLayout.scenes.some(
            ({ regionId, slot }) => regionId === anchorId && servingSlots.includes(slot)
        )
            ? ""
            : PLAN_CHECK_TEXT.built,
    clearance: ({ claims, entrances }, { contract }, { landMap, sceneLayout }) => {
        if (
            !claims.some(
                (claim) =>
                    landMap.occupancy.findClearCircle(
                        claim,
                        claim.yaw,
                        contract.space.openRadius,
                        SCENE_LAYOUT.openAreaStep,
                        "openGround"
                    ) !== null
            )
        )
            return PLAN_CHECK_TEXT.noOpenCircle;
        return entrances.some(({ point }) =>
            enemyStandsAt(point, contract.entrances.halfWidth, sceneLayout)
        )
            ? PLAN_CHECK_TEXT.enemyAtEntrance
            : "";
    },
    fight: ({ anchorId }, { contract }, { landMap, sceneLayout, arenas }) => {
        const arena = arenas.find(({ regionId }) => regionId === anchorId);
        const circle = sceneLayout.openCircles.get(anchorId);
        if (!arena || !circle) return PLAN_CHECK_TEXT.noArena;
        const radius = contract.space.openRadius;
        if (
            circle.radius < radius ||
            !landMap.occupancy.isClear(circle.x, circle.z, radius, "openGround")
        )
            return PLAN_CHECK_TEXT.noOpenCircle;
        const [bossX, bossZ] = bossSpotOf(arena, sceneLayout.openCircles, true);
        return Math.hypot(bossX - circle.x, bossZ - circle.z) + ARCHETYPES.boss.radius <= radius
            ? ""
            : PLAN_CHECK_TEXT.bossOutsideFight;
    },
    sight: ({ anchorId, entrances }, { contract }, input) => {
        if (contract.sight === "revealed") return revealedDetail(anchorId, input);
        if (contract.sight !== "hidden") return "";
        return contract.anchor === "link"
            ? hiddenLinkDetail(anchorId, entrances, contract, input)
            : hiddenRoomDetail(anchorId, input);
    },
};

type BrowserCheck = Extract<CheckKind, "built" | "clearance" | "fight" | "oneRoute" | "sight">;

type CheckRunner = (feature: IResolvedFeature, build: FeatureBuild, input: ICheckInput) => string;

interface IResolvedFeature {
    featureId: string;
    kind: FeatureKind;
    anchorId: string;
    gapCount: number | null;
    claims: IFeatureClaim[];
    entrances: IPlanEntrance[];
}

interface ICheckInput {
    features: readonly IResolvedFeature[];
    waterCourses: readonly IWaterCourse[];
    landMap: LandMap;
    sceneLayout: ISceneLayout;
    arenas: readonly IArena[];
    routeSamples: readonly Vector2Tuple[];
    laneReachabilities: ReadonlyMap<string, ILaneReachability>;
    solidTops: Float32Array;
    linkById: ReadonlyMap<string, ILinkPath>;
    openRooms: ReadonlyMap<string, IOpenRoom>;
}

abstract class FeatureBuild {
    readonly contract: IFeatureContract;

    readonly servingSlots: readonly SceneSlotKind[];

    constructor(readonly kind: FeatureKind) {
        this.contract = FEATURE_CONTRACTS[kind];
        this.servingSlots = SCENE_SLOTS.filter((slot) => slot.featureKinds.includes(kind)).map(
            (slot) => slot.kind
        );
    }

    resolve(feature: IFeaturePlan, centerX: number, centerZ: number): IResolvedFeature {
        return {
            featureId: feature.featureId,
            kind: feature.kind,
            anchorId: feature.anchorId,
            gapCount: feature.gapCount,
            claims: feature.claims.map((claim) => ({
                ...claim,
                centerX: claim.centerX - centerX,
                centerZ: claim.centerZ - centerZ,
            })),
            entrances: feature.entrances.map(({ linkId, point, inward }) => ({
                linkId,
                point: [point[0] - centerX, point[1] - centerZ],
                inward,
            })),
        };
    }

    abstract check(feature: IResolvedFeature, input: ICheckInput): IFeatureCheck[];
}

class ContractBuild extends FeatureBuild {
    check(feature: IResolvedFeature, input: ICheckInput): IFeatureCheck[] {
        return this.contract.checks.filter(isBrowserCheck).map((kind) => {
            const detail = CHECK_BY_KIND[kind](feature, this, input);
            return {
                featureId: feature.featureId,
                kind,
                passed: detail === "",
                attempts: 1,
                detail,
            };
        });
    }
}

abstract class WaterBuild extends FeatureBuild {
    check(feature: IResolvedFeature, input: ICheckInput): IFeatureCheck[] {
        const river = input.waterCourses.find(({ featureId }) => featureId !== null);
        const detail = river ? this.builtDetail(feature, river, input) : PLAN_CHECK_TEXT.noRiver;
        return [
            {
                featureId: feature.featureId,
                kind: "built",
                passed: detail === "",
                attempts: 1,
                detail,
            },
        ];
    }

    protected abstract builtDetail(
        feature: IResolvedFeature,
        river: IWaterCourse,
        input: ICheckInput
    ): string;
}

class RiverBuild extends WaterBuild {
    private static readonly BANK_SHARES = [-1, 0, 1];

    private static readonly direction: IPlanarPoint = { x: 0, z: 0 };

    protected builtDetail(
        _feature: IResolvedFeature,
        { points }: IWaterCourse,
        { features, openRooms }: ICheckInput
    ): string {
        const barriers = features.flatMap(({ kind, claims }) =>
            claims.filter(
                ({ use }) =>
                    use === "traversal" ||
                    use === "solid" ||
                    use === "hidden" ||
                    (use === "open" && FEATURE_CONTRACTS[kind].hostsBoss)
            )
        );
        const cores = [...openRooms.values()].filter(({ keepsCore }) => keepsCore);
        for (let index = 0; index < points.length; index += 1) {
            const { x, z, halfWidth } = points[index];
            const { x: alongX, z: alongZ } = pathDirectionAt(points, index, RiverBuild.direction);
            for (const share of RiverBuild.BANK_SHARES) {
                const bankX = x + alongZ * halfWidth * share;
                const bankZ = z - alongX * halfWidth * share;
                if (
                    barriers.some((claim) => isInsideOrientedBox(bankX, bankZ, claim, claim.yaw)) ||
                    cores.some(
                        ({ claim, radius }) =>
                            Math.hypot(bankX - claim.centerX, bankZ - claim.centerZ) < radius
                    )
                )
                    return PLAN_CHECK_TEXT.riverInClaim;
            }
        }
        return "";
    }
}

class FordBuild extends WaterBuild {
    protected builtDetail(
        { claims: [claim] }: IResolvedFeature,
        river: IWaterCourse,
        { landMap }: ICheckInput
    ): string {
        const index = river.fords.find((fordIndex) =>
            isInsideOrientedBox(
                river.points[fordIndex].x,
                river.points[fordIndex].z,
                claim,
                claim.yaw
            )
        );
        if (index === undefined) return PLAN_CHECK_TEXT.noFord;
        const { x, z } = river.points[index];
        return landMap.waterDepthAt(x, z) <= PLAYER_REACH.wadeDepth
            ? ""
            : PLAN_CHECK_TEXT.fordTooDeep;
    }
}

export function plannedWaterOf(
    features: readonly IResolvedFeature[],
    regions: readonly { regionId: string }[]
): IPlannedWater {
    const dryRegionIds = new Set<string>();
    const fords: IFeatureClaim[] = [];
    let river: IResolvedFeature | null = null;
    for (const feature of features) {
        const { space, hostsBoss, anchor, checks } = FEATURE_CONTRACTS[feature.kind];
        if (space.keepsCore || hostsBoss || (anchor === "room" && checks.includes("built")))
            dryRegionIds.add(feature.anchorId);
        if (feature.kind === "river") river = feature;
        if (feature.kind === "ford") fords.push(...feature.claims);
    }
    return {
        riverId: river?.featureId ?? null,
        band: river?.claims ?? [],
        fords,
        dryRegions: new Set(
            regions.flatMap(({ regionId }, index) => (dryRegionIds.has(regionId) ? [index] : []))
        ),
    };
}

export function resolveFeatures(
    features: readonly IFeaturePlan[],
    { centerX, centerZ }: IPlanBoundary
): IResolvedFeature[] {
    return features.map((feature) =>
        FEATURE_BUILDS[feature.kind].resolve(feature, centerX, centerZ)
    );
}

export function checkEdgeOpenings(
    edgeOpenings: readonly EdgeOpening[],
    { scenes }: ISceneLayout
): IFeatureCheck[] {
    return edgeOpenings.map((opening) => {
        const intruder = scenes.find(({ x, z }) => opening.isCut(x, z));
        return {
            featureId: `edge@${Math.round(opening.strip.lipX)},${Math.round(opening.strip.lipZ)}`,
            kind: "opening",
            passed: intruder === undefined,
            attempts: 1,
            detail: intruder ? `${PLAN_CHECK_TEXT.sceneInOpening}: ${intruder.sceneId}` : "",
        };
    });
}

export function* checkFeatures(input: ICheckInput): Generator<void, IFeatureCheck[]> {
    const checks: IFeatureCheck[] = [];
    for (const feature of input.features) {
        yield;
        checks.push(...FEATURE_BUILDS[feature.kind].check(feature, input));
    }
    return checks;
}

export function entranceOpeningsOf(
    features: readonly IResolvedFeature[],
    linkPaths: readonly ILinkPath[]
): IOpening[] {
    const linkIndexById = linkIndexByIdOf(linkPaths);
    return features.flatMap(({ kind, anchorId, entrances }) => {
        if (FEATURE_CONTRACTS[kind].anchor !== "room") return [];
        return entrances.flatMap(({ linkId, point, inward }): IOpening[] => {
            const linkIndex = linkIndexById.get(linkId);
            if (linkIndex === undefined) return [];
            return [
                {
                    kind: "mouth",
                    role: null,
                    linkIndex,
                    regionId: anchorId,
                    x: point[0],
                    z: point[1],
                    facingX: inward[0],
                    facingZ: inward[1],
                    laneHalfWidth: linkPaths[linkIndex].halfWidth,
                },
            ];
        });
    });
}

export function traversalLanesOf(
    features: readonly IResolvedFeature[],
    linkPaths: readonly ILinkPath[],
    cellSize: number
): ITraversalLane[] {
    const linkIndexById = linkIndexByIdOf(linkPaths);
    return features.flatMap(({ featureId, kind, anchorId, claims, entrances }) => {
        const linkIndex = linkIndexById.get(anchorId);
        if (
            !FEATURE_CONTRACTS[kind].checks.includes("oneRoute") ||
            linkIndex === undefined ||
            !claims.some(({ shape }) => shape === "lane")
        )
            return [];
        return [
            {
                featureId,
                linkIndex,
                entrances,
                laneHalfWidth: bandLaneHalfWidthOf(linkPaths[linkIndex], cellSize),
            },
        ];
    });
}

export function openRoomsOf(features: readonly IResolvedFeature[]): Map<string, IOpenRoom> {
    const rooms = new Map<string, IOpenRoom>();
    for (const { kind, anchorId, claims } of features) {
        const { anchor, space } = FEATURE_CONTRACTS[kind];
        if (anchor !== "room" || claims.length === 0) continue;
        rooms.set(anchorId, {
            regionId: anchorId,
            claim: claims[0],
            radius: space.openRadius,
            cameraRoom: space.cameraRoom,
            keepsCore: space.keepsCore,
        });
    }
    return rooms;
}

export function bossSpotOf(
    { regionId, centerX, centerZ, gateX, gateZ, sharesSpawn }: IArena,
    openCircles: ReadonlyMap<string, IOpenArea>,
    isPlanned: boolean
): Vector2Tuple {
    if (sharesSpawn) return [gateX, gateZ];
    const circle = isPlanned ? openCircles.get(regionId) : undefined;
    return circle ? [circle.x, circle.z] : [centerX, centerZ];
}

export function openCircleOf(
    regionId: string,
    { openCircles }: ISceneLayout,
    openRooms: ReadonlyMap<string, IOpenRoom>
): IOpenArea | undefined {
    const circle = openCircles.get(regionId);
    if (circle) return circle;
    const room = openRooms.get(regionId);
    return room && { x: room.claim.centerX, z: room.claim.centerZ, radius: room.radius };
}

export function routeSamplesOf(
    features: readonly IResolvedFeature[],
    linkPaths: readonly ILinkPath[]
): Vector2Tuple[] {
    const routeRoomIds = new Set<string>();
    for (const { kind, anchorId } of features) {
        const { anchor, placement } = FEATURE_CONTRACTS[kind];
        if (anchor === "room" && placement.onRoute) routeRoomIds.add(anchorId);
    }
    const samples: Vector2Tuple[] = [];
    for (const { fromRegionId, toRegionId, fromX, fromZ, toX, toZ } of linkPaths) {
        if (!routeRoomIds.has(fromRegionId) || !routeRoomIds.has(toRegionId)) continue;
        const steps = Math.max(
            1,
            Math.ceil(Math.hypot(toX - fromX, toZ - fromZ) / SIGHT_SAMPLE_STEP)
        );
        for (let step = 0; step <= steps; step += 1)
            samples.push([lerp(fromX, toX, step / steps), lerp(fromZ, toZ, step / steps)]);
    }
    return samples;
}

export function terrainRadiusOf({ radius, margin }: IPlanBoundary, outerReach: number): number {
    return radius - margin + Math.max(margin, outerReach);
}

function isBrowserCheck(kind: CheckKind): kind is BrowserCheck {
    return kind in CHECK_BY_KIND;
}

function hiddenRoomDetail(regionId: string, input: ICheckInput): string {
    const arena = input.arenas.find((candidate) => candidate.regionId === regionId);
    if (!arena) return "";
    const target = bossSpotOf(arena, input.sceneLayout.openCircles, true);
    const [targetX, targetZ] = target;
    const eyes = input.routeSamples.filter(
        ([x, z]) => Math.hypot(targetX - x, targetZ - z) <= BOSS_VISIBLE_RANGE
    );
    return isAnySeen(input, eyes, SIGHT_EYES.hidden, [target], ARCHETYPES.boss.height)
        ? PLAN_CHECK_TEXT.seenFromRoute
        : "";
}

function hiddenLinkDetail(
    linkId: string,
    [entrance]: readonly IPlanEntrance[],
    { space }: IFeatureContract,
    input: ICheckInput
): string {
    const link = input.linkById.get(linkId);
    const far = link && openCircleOf(link.toRegionId, input.sceneLayout, input.openRooms);
    if (!far) return PLAN_CHECK_TEXT.noOpenCircle;
    const apron: Vector2Tuple = [
        entrance.point[0] + entrance.inward[0] * space.approachLength,
        entrance.point[1] + entrance.inward[1] * space.approachLength,
    ];
    return isAnySeen(input, [apron], SIGHT_EYES.hidden, circleSamplesOf(far), PLAYER.height)
        ? PLAN_CHECK_TEXT.seenBeforeOpen
        : "";
}

function revealedDetail(linkId: string, input: ICheckInput): string {
    const link = input.linkById.get(linkId);
    const near = link && openCircleOf(link.fromRegionId, input.sceneLayout, input.openRooms);
    const far = link && openCircleOf(link.toRegionId, input.sceneLayout, input.openRooms);
    if (!near || !far) return PLAN_CHECK_TEXT.noOpenCircle;
    if (!link?.hill) return PLAN_CHECK_TEXT.noHill;
    const farSamples = circleSamplesOf(far);
    if (isAnySeen(input, circleSamplesOf(near), SIGHT_EYES.hidden, farSamples, PLAYER.height))
        return PLAN_CHECK_TEXT.seenBeforeHill;
    const share = link.hill.apexTravel / Math.hypot(link.toX - link.fromX, link.toZ - link.fromZ);
    const apex: Vector2Tuple = [
        lerp(link.fromX, link.toX, share),
        lerp(link.fromZ, link.toZ, share),
    ];
    return isAnySeen(input, [apex], SIGHT_EYES.seen, [[far.x, far.z]], PLAYER.height)
        ? ""
        : PLAN_CHECK_TEXT.unseenFromHill;
}

function isAnySeen(
    { landMap, solidTops }: Pick<ICheckInput, "landMap" | "solidTops">,
    eyes: readonly Vector2Tuple[],
    eyeRise: number,
    targets: readonly Vector2Tuple[],
    targetRise: number
): boolean {
    const tops = targets.map(([x, z]) => landMap.surfaceElevationAt(x, z) + targetRise);
    for (const [eyeX, eyeZ] of eyes) {
        const eye = landMap.surfaceElevationAt(eyeX, eyeZ) + eyeRise;
        for (let index = 0; index < targets.length; index += 1) {
            const [targetX, targetZ] = targets[index];
            if (landMap.hasSightLine(eyeX, eyeZ, eye, targetX, targetZ, tops[index], solidTops))
                return true;
        }
    }
    return false;
}

function circleSamplesOf({ x, z, radius }: IOpenArea): Vector2Tuple[] {
    const count = Math.ceil((FULL_TURN * radius) / SIGHT_SAMPLE_STEP);
    const samples: Vector2Tuple[] = [[x, z]];
    for (let index = 0; index < count; index += 1) {
        samples.push(pointAtAngle(x, z, (index / count) * FULL_TURN, radius));
    }
    return samples;
}

function enemyStandsAt(
    [pointX, pointZ]: Vector2Tuple,
    radius: number,
    { markers }: ISceneLayout
): boolean {
    const radiusSquared = radius * radius;
    for (const { kind, localX, localZ } of markers) {
        if (!ENEMY_MARKERS.includes(kind)) continue;
        const gapX = localX - pointX;
        const gapZ = localZ - pointZ;
        if (gapX * gapX + gapZ * gapZ < radiusSquared) return true;
    }
    return false;
}

const FEATURE_BUILDS: Record<FeatureKind, FeatureBuild> = {
    start: new ContractBuild("start"),
    fight: new ContractBuild("fight"),
    elite: new ContractBuild("elite"),
    perch: new ContractBuild("perch"),
    shrine: new ContractBuild("shrine"),
    lookout: new ContractBuild("lookout"),
    bossArena: new ContractBuild("bossArena"),
    hiddenBossArena: new ContractBuild("hiddenBossArena"),
    puzzleGate: new ContractBuild("puzzleGate"),
    sealedRoom: new ContractBuild("sealedRoom"),
    secretPassage: new ContractBuild("secretPassage"),
    gorgeLedge: new ContractBuild("gorgeLedge"),
    collapsingBridge: new ContractBuild("collapsingBridge"),
    stairs: new ContractBuild("stairs"),
    wallRunGap: new ContractBuild("wallRunGap"),
    blocker: new ContractBuild("blocker"),
    hill: new ContractBuild("hill"),
    river: new RiverBuild("river"),
    ford: new FordBuild("ford"),
    waterfall: new ContractBuild("waterfall"),
    loreSpot: new ContractBuild("loreSpot"),
    edge: new ContractBuild("edge"),
    story: new ContractBuild("story"),
    chase: new ContractBuild("chase"),
    approach: new ContractBuild("approach"),
};

import type { Vector2Tuple } from "three";
import type { ChapterResponse } from "@/responses/realm/RealmResponse";
import type {
    DangerCrossingKind,
    IBoxFrame,
    ILinkPath,
    IOrientedBox,
    IRegionBox,
    IRegionFloor,
    IFeatureRules,
    ISolidSize,
    IWaterCourse,
    IWaterPoint,
} from "@/types/world";
import type { IThemeLandform } from "@/types/themes";
import type {
    IArena,
    IConcept,
    IKeepClearLane,
    IOpenRoom,
    ISceneRecipe,
    ISceneSite,
    SceneSlotKind,
} from "@/types/scenes";
import type { FeatureKind, IFeatureClaim, IPlannedLink } from "@/types/realm";
import { CorridorClimbStyle } from "@/types/world";
import { createGridSample } from "@/world/terrain/landMap/TerrainGrid";
import type { IGridSample } from "@/world/terrain/landMap/TerrainGrid";
import type { LandMap } from "@/world/terrain/landMap/LandMap";
import type { EdgeOpening } from "@/world/terrain/TerrainBorder";
import { arenaGateAt, upperRegionIdOf } from "@/world/terrain/TerrainGeneration";
import { bandLaneHalfWidthOf, laneCrossingOf } from "@/world/ChapterGeometry";
import { BLOCKER_BAND, SCENE_LAYOUT } from "@/constants/placement";
import { BLOCKER_RISE, PLAYER, PLAYER_REACH } from "@/constants/player";
import { GATE_RULES, GAP_CROSSING, metresToUnits, TRAIL, WATER_CHANNEL } from "@/constants/world";
import { BOSS_HOST_KINDS, FEATURE_RULES, stairsSpan } from "@/constants/realm";
import {
    AXIS_DIRECTIONS,
    distanceOutsideBox,
    segmentInsideBoxRange,
    boxFrameGap,
    boxFrameOf,
    boxReach,
    boxYawAlong,
} from "@/lib/groundBoxes";
import {
    clamp,
    createSeededRandom,
    derivedSeed,
    FULL_TURN,
    GOLDEN_ANGLE,
    pointAtAngle,
    lerp,
    yawFromDirection,
    pickRandom,
} from "@/lib/helpers";
import { segmentFrame, yawFrame, isNearSegment } from "@/lib/lineGeometry";

const WATER_REACHES = new WeakMap<IWaterCourse, IWaterReach>();

const PERCH_HOST_KINDS: readonly FeatureKind[] = ["perch"];

type SiteExtras = Partial<
    Pick<
        ISceneSite,
        "halfWidth" | "halfDepth" | "baseElevation" | "topElevation" | "featureIndex" | "look"
    >
>;

interface IRankedSite {
    x: number;
    z: number;
    cliff: number;
    scanIndex: number;
}

interface IWaterReach {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    widest: number;
    segments: { frame: IBoxFrame; reach: number }[];
}

export interface ISlotInput {
    chapter: ChapterResponse;
    regionFloors: IRegionFloor[];
    floorByRegionId: ReadonlyMap<string, IRegionFloor>;
    linkPaths: ILinkPath[];
    rules: readonly IFeatureRules[];
    landform: IThemeLandform;
    landMap: LandMap;
    waterCourses: IWaterCourse[];
    edgeOpenings: readonly EdgeOpening[];
    openRoomByRegionId: ReadonlyMap<string, IOpenRoom>;
    arenas: readonly IArena[];
    bands: readonly IFeatureClaim[];
    pieceSize: ISolidSize;
}

interface IConceptFit {
    floorByRegionId: ReadonlyMap<string, IRegionFloor>;
    openRoomByRegionId: ReadonlyMap<string, IOpenRoom>;
    reachOf: (recipe: ISceneRecipe) => number;
}

export abstract class SceneSlot {
    private static makeRegionSite(
        slot: SceneSlotKind,
        regionId: string,
        floor: IRegionFloor,
        towardEntrance: Vector2Tuple | null
    ): ISceneSite {
        return {
            slot,
            ...SceneSlot.insetFloorBox(floor),
            yaw: towardEntrance ? yawFromDirection(...towardEntrance) : 0,
            regionId,
            isAnchored: false,
            baseElevation: null,
            topElevation: null,
        };
    }

    protected static anchoredSite(
        slot: SceneSlotKind,
        centerX: number,
        centerZ: number,
        yaw: number,
        regionId: string | null = null,
        extras?: SiteExtras
    ): ISceneSite {
        return {
            slot,
            centerX,
            centerZ,
            halfWidth: 0,
            halfDepth: 0,
            yaw,
            regionId,
            isAnchored: true,
            baseElevation: null,
            topElevation: null,
            ...extras,
        };
    }

    protected static contourAt(
        { landMap }: ISlotInput,
        directionX: number,
        directionZ: number,
        reachAt: (x: number, z: number) => number,
        sample: IGridSample
    ): Vector2Tuple | null {
        const outerRadius = landMap.span / 2;
        for (let radius = outerRadius; radius > 0; radius -= landMap.cellSize) {
            const x = directionX * radius;
            const z = directionZ * radius;
            if (landMap.sampleAt(x, z, sample).footprintDistance <= reachAt(x, z)) return [x, z];
        }
        return null;
    }

    protected static nearestRegionId(
        { chapter, regionFloors }: ISlotInput,
        x: number,
        z: number
    ): string | null {
        let nearestId: string | null = null;
        let nearestDistance = Infinity;
        for (let index = 0; index < regionFloors.length; index += 1) {
            const floor = regionFloors[index];
            const distance = distanceOutsideBox(
                x,
                z,
                floor.centerX,
                floor.centerZ,
                floor.halfWidth,
                floor.halfDepth
            );
            if (distance >= nearestDistance) continue;
            nearestDistance = distance;
            nearestId = chapter.regions[index]?.regionId ?? null;
        }
        return nearestId;
    }

    static floorOf(
        { floorByRegionId }: Pick<ISlotInput, "floorByRegionId">,
        regionId: string
    ): IRegionFloor | null {
        return floorByRegionId.get(regionId) ?? null;
    }

    static insetFloorBox(floor: IRegionFloor): IRegionBox {
        return {
            centerX: floor.centerX,
            centerZ: floor.centerZ,
            halfWidth: Math.max(floor.halfWidth - SCENE_LAYOUT.siteMargin, 0),
            halfDepth: Math.max(floor.halfDepth - SCENE_LAYOUT.siteMargin, 0),
        };
    }

    protected static arenaClearance(input: ISlotInput, radius: number): IKeepClearLane[] {
        const lanes: IKeepClearLane[] = [];
        for (const { regionId, centerX, centerZ, gateX, gateZ } of input.arenas) {
            const floor = SceneSlot.floorOf(input, regionId);
            if (!floor) continue;
            lanes.push({ fromX: centerX, fromZ: centerZ, toX: gateX, toZ: gateZ, radius });
            for (const lane of input.linkPaths) {
                if (lane.fromRegionId !== regionId && lane.toRegionId !== regionId) continue;
                const inside = segmentInsideBoxRange(
                    lane.fromX,
                    lane.fromZ,
                    lane.toX,
                    lane.toZ,
                    floor
                );
                if (!inside) continue;
                lanes.push({
                    fromX: lerp(lane.fromX, lane.toX, inside[0]),
                    fromZ: lerp(lane.fromZ, lane.toZ, inside[0]),
                    toX: lerp(lane.fromX, lane.toX, inside[1]),
                    toZ: lerp(lane.fromZ, lane.toZ, inside[1]),
                    radius,
                });
            }
        }
        return lanes;
    }

    protected static isDryAt(
        sample: IGridSample,
        x: number,
        z: number,
        reach: number,
        waterCourses: readonly IWaterCourse[]
    ): boolean {
        return sample.waterDepth <= WATER_CHANNEL.dryDepth && !nearWater(x, z, reach, waterCourses);
    }

    abstract readonly kind: SceneSlotKind;

    readonly roomKinds: readonly FeatureKind[] = [];

    readonly arrangesRing: boolean = false;

    readonly yieldsToOccupancy: boolean = false;

    readonly safeZoneAt: "site" | "scene" | null = null;

    readonly reservesFootprint: boolean = false;

    readonly clearsWalkways: boolean = false;

    readonly sceneGap: number = SCENE_LAYOUT.sceneGap;

    readonly prefersLargest: boolean = false;

    readonly avoidsRepeats: boolean = false;

    readonly mergeSectors: number = 0;

    get featureKinds(): readonly FeatureKind[] {
        return this.roomKinds;
    }

    abstract findSites(input: ISlotInput): ISceneSite[];

    featureIdOf({ regionId }: ISceneSite, { chapter }: Pick<ISlotInput, "chapter">): string | null {
        if (regionId === null) return null;
        const kinds = this.featureKinds;
        return (
            chapter.plan.features.find(
                ({ anchorId, kind }) => anchorId === regionId && kinds.includes(kind)
            )?.featureId ?? null
        );
    }

    keepClear(_input: ISlotInput): readonly IKeepClearLane[] {
        return [];
    }

    solidFreeReach(_site: ISceneSite): number {
        return 0;
    }

    protected regionSites(input: ISlotInput, regionIds: readonly string[]): ISceneSite[] {
        const uniqueIds = new Set(regionIds);
        const { chapter, floorByRegionId } = input;
        const routeIndexOf = routeIndexByRegionOf(chapter.regions);
        const linksByRegion = linksByRegionOf(chapter.links);
        const positionOf = floorPositionOf(floorByRegionId);
        const sites: ISceneSite[] = [];
        for (const regionId of uniqueIds) {
            const floor = floorByRegionId.get(regionId);
            if (!floor) continue;
            const towardEntrance = directionFromLinks(
                [floor.centerX, floor.centerZ],
                linksByRegion.get(regionId) ?? [],
                routeIndexOf.get(regionId) ?? 0,
                routeIndexOf,
                positionOf
            );
            sites.push(SceneSlot.makeRegionSite(this.kind, regionId, floor, towardEntrance));
        }
        return sites;
    }

    protected roomRegionIds({ arenas, chapter, openRoomByRegionId }: ISlotInput): string[] {
        const arenaRegionIds = new Set(arenas.map(({ regionId }) => regionId));
        return chapter.regions
            .filter(({ regionId }) => {
                const kind = openRoomByRegionId.get(regionId)?.kind;
                return (
                    kind !== undefined &&
                    this.roomKinds.includes(kind) &&
                    !arenaRegionIds.has(regionId)
                );
            })
            .map((region) => region.regionId);
    }
}

class RoomSlot extends SceneSlot {
    constructor(
        readonly kind: SceneSlotKind,
        override readonly roomKinds: readonly FeatureKind[],
        override readonly safeZoneAt: "site" | "scene" | null = null,
        override readonly arrangesRing = false
    ) {
        super();
    }

    findSites(input: ISlotInput): ISceneSite[] {
        return this.regionSites(input, this.roomRegionIds(input));
    }
}

class PerchSlot extends RoomSlot {
    constructor() {
        super("perch", FEATURE_RULES.campKinds);
    }

    override get featureKinds(): readonly FeatureKind[] {
        return PERCH_HOST_KINDS;
    }

    override findSites(input: ISlotInput): ISceneSite[] {
        return this.regionSites(
            input,
            input.chapter.plan.features.flatMap(({ kind, anchorId }) =>
                kind === "perch" ? [anchorId] : []
            )
        );
    }
}

class BossArenaSlot extends SceneSlot {
    readonly kind = "bossArena";

    override readonly roomKinds: readonly FeatureKind[] = ["bossArena"];

    override readonly reservesFootprint = true;

    override readonly clearsWalkways = true;

    override get featureKinds(): readonly FeatureKind[] {
        return BOSS_HOST_KINDS;
    }

    override keepClear(input: ISlotInput): readonly IKeepClearLane[] {
        return SceneSlot.arenaClearance(input, TRAIL.halfWidth);
    }

    findSites(input: ISlotInput): ISceneSite[] {
        return input.arenas.map(({ regionId, centerX, centerZ, towardEntrance }) =>
            SceneSlot.anchoredSite(
                this.kind,
                centerX,
                centerZ,
                yawFromDirection(...towardEntrance),
                regionId
            )
        );
    }
}

class ArenaBandSlot extends SceneSlot {
    readonly kind = "arenaBand";

    override readonly roomKinds: readonly FeatureKind[] = ["bossArena"];

    override readonly yieldsToOccupancy = true;

    override readonly reservesFootprint = true;

    override readonly sceneGap = SCENE_LAYOUT.bandGap;

    override readonly prefersLargest = true;

    override readonly avoidsRepeats = true;

    override readonly mergeSectors = 1;

    override get featureKinds(): readonly FeatureKind[] {
        return BOSS_HOST_KINDS;
    }

    override keepClear(input: ISlotInput): readonly IKeepClearLane[] {
        const edgeRadius = SCENE_LAYOUT.siteMargin * 2;
        const edges = input.arenas.flatMap(({ regionId }) => {
            const floor = SceneSlot.floorOf(input, regionId);
            if (!floor) return [];
            const { centerX, centerZ } = floor;
            return AXIS_DIRECTIONS.map(([outX, outZ]) => {
                const offset =
                    Math.abs(outX) * floor.halfWidth +
                    Math.abs(outZ) * floor.halfDepth +
                    edgeRadius -
                    SCENE_LAYOUT.siteMargin;
                const halfLength =
                    Math.abs(outZ) * floor.halfWidth +
                    Math.abs(outX) * floor.halfDepth +
                    edgeRadius;
                return {
                    fromX: centerX + outX * offset - outZ * halfLength,
                    fromZ: centerZ + outZ * offset + outX * halfLength,
                    toX: centerX + outX * offset + outZ * halfLength,
                    toZ: centerZ + outZ * offset - outX * halfLength,
                    radius: edgeRadius,
                };
            });
        });
        return [...SceneSlot.arenaClearance(input, SCENE_LAYOUT.trailClearance), ...edges];
    }

    findSites(input: ISlotInput): ISceneSite[] {
        const sample = createGridSample();
        return input.arenas.flatMap((arena) => {
            const floor = SceneSlot.floorOf(input, arena.regionId);
            if (!floor) return [];
            const core = input.openRoomByRegionId.get(arena.regionId);
            const isDry = (x: number, z: number): boolean => {
                input.landMap.sampleAt(x, z, sample);
                return SceneSlot.isDryAt(sample, x, z, 0, input.waterCourses);
            };
            const points = core
                ? this.rimPoints(input, arena, floor, core.radius).filter(([x, z]) => isDry(x, z))
                : this.depthPoints(input, floor, isDry);
            return points.map(([x, z]) =>
                SceneSlot.anchoredSite(
                    this.kind,
                    x,
                    z,
                    yawFromDirection(arena.centerX - x, arena.centerZ - z),
                    arena.regionId
                )
            );
        });
    }

    private depthPoints(
        { landMap }: ISlotInput,
        floor: IRegionFloor,
        isDry: (x: number, z: number) => boolean
    ): Vector2Tuple[] {
        const reachX = floor.halfWidth - SCENE_LAYOUT.siteMargin;
        const reachZ = floor.halfDepth - SCENE_LAYOUT.siteMargin;
        const candidates: { point: Vector2Tuple; depth: number }[] = [];
        for (let x = floor.centerX - reachX; x <= floor.centerX + reachX; x += landMap.cellSize)
            for (
                let z = floor.centerZ - reachZ;
                z <= floor.centerZ + reachZ;
                z += landMap.cellSize
            ) {
                if (!isDry(x, z)) continue;
                candidates.push({
                    point: [x, z],
                    depth: Math.min(
                        floor.halfWidth - Math.abs(x - floor.centerX),
                        floor.halfDepth - Math.abs(z - floor.centerZ)
                    ),
                });
            }
        return candidates
            .sort((first, second) => first.depth - second.depth)
            .map(({ point }) => point);
    }

    private rimPoints(
        { linkPaths, pieceSize }: ISlotInput,
        { regionId, centerX, centerZ, towardEntrance }: IArena,
        floor: IRegionFloor,
        coreRadius: number
    ): Vector2Tuple[] {
        const outer =
            Math.min(floor.halfWidth, floor.halfDepth) - SCENE_LAYOUT.siteMargin - pieceSize.reach;
        const inner = Math.min(outer, coreRadius + SCENE_LAYOUT.siteMargin + pieceSize.reach);
        const radii = outer > inner ? [outer, inner] : [outer];
        const spacing = 2 * pieceSize.reach + this.sceneGap;
        const mouths = linkPaths.flatMap((lane) => {
            const farX = lane.fromRegionId === regionId ? lane.toX : lane.fromX;
            const farZ = lane.fromRegionId === regionId ? lane.toZ : lane.fromZ;
            return lane.fromRegionId === regionId || lane.toRegionId === regionId
                ? [{ angle: Math.atan2(farZ - centerZ, farX - centerX), halfWidth: lane.halfWidth }]
                : [];
        });
        const points: Vector2Tuple[] = [];
        for (const radius of radii)
            for (const { angle, halfWidth } of mouths) {
                const flank = (halfWidth + SCENE_LAYOUT.trailClearance + pieceSize.reach) / radius;
                points.push(
                    pointAtAngle(centerX, centerZ, angle - flank, radius),
                    pointAtAngle(centerX, centerZ, angle + flank, radius)
                );
            }
        const baseAngle = Math.atan2(towardEntrance[1], towardEntrance[0]);
        for (const radius of radii) {
            const count = Math.max(1, Math.floor((FULL_TURN * radius) / spacing));
            for (let index = 1; index <= count; index += 1)
                points.push(
                    pointAtAngle(centerX, centerZ, baseAngle + index * GOLDEN_ANGLE, radius)
                );
        }
        return points;
    }
}

class SettledSlot extends SceneSlot {
    readonly kind = "settled";

    override readonly roomKinds: readonly FeatureKind[] = FEATURE_RULES.settledKinds;

    override readonly arrangesRing = true;

    findSites(input: ISlotInput): ISceneSite[] {
        const { chapter, regionFloors } = input;
        const roomRegionIds = new Set(this.roomRegionIds(input));
        const candidates = chapter.regions.flatMap((region, index) => {
            const floor = regionFloors[index];
            if (!floor || !roomRegionIds.has(region.regionId)) return [];
            return [
                { regionId: region.regionId, extent: Math.min(floor.halfWidth, floor.halfDepth) },
            ];
        });

        return this.regionSites(
            input,
            candidates
                .sort((first, second) => second.extent - first.extent)

                .map(({ regionId }) => regionId)
        );
    }
}

class EdgeBlockerSlot extends SceneSlot {
    readonly kind = "edgeBlocker";

    override readonly yieldsToOccupancy = true;

    override readonly avoidsRepeats = true;

    override readonly mergeSectors = SCENE_LAYOUT.edgeMergeSectors;

    findSites(input: ISlotInput): ISceneSite[] {
        const { landMap, pieceSize, edgeOpenings, waterCourses } = input;
        const footReach = landMap.border.flatReach - pieceSize.reach;
        const reachAt = () => footReach;
        const sample = createGridSample();
        const angleCount = Math.ceil(
            (FULL_TURN * (landMap.span / 2)) / SCENE_LAYOUT.edgeBlockerSpacing
        );
        const sites: ISceneSite[] = [];

        for (let step = 0; step < angleCount; step += 1) {
            const angle = (step / angleCount) * FULL_TURN;
            const directionX = Math.cos(angle);
            const directionZ = Math.sin(angle);
            const contour = SceneSlot.contourAt(input, directionX, directionZ, reachAt, sample);
            if (!contour) continue;
            const [x, z] = contour;
            const previous = sites.at(-1);
            const isOpen = edgeOpenings.some(
                (opening) => opening.distanceOutsideFrame(x, z) < pieceSize.reach
            );
            const isSpaced =
                !previous ||
                Math.hypot(previous.centerX - x, previous.centerZ - z) >=
                    SCENE_LAYOUT.edgeBlockerSpacing;
            if (
                isSpaced &&
                !isOpen &&
                SceneSlot.isDryAt(sample, x, z, pieceSize.reach, waterCourses)
            )
                sites.push(
                    SceneSlot.anchoredSite(
                        this.kind,
                        x,
                        z,
                        yawFromDirection(-directionX, -directionZ),
                        SceneSlot.nearestRegionId(input, x, z)
                    )
                );
        }
        return sites;
    }
}

class EdgeGuardSlot extends SceneSlot {
    readonly kind = "edgeGuard";

    override readonly avoidsRepeats = true;

    findSites(input: ISlotInput): ISceneSite[] {
        const spacing = SCENE_LAYOUT.edgeGuardSpacing;
        const inset = PLAYER.radius * 2 + input.pieceSize.halfDepth;
        const sideRun = input.landMap.border.flatReach;
        return input.edgeOpenings
            .filter(({ strip }) => strip.isGuarded)
            .flatMap((opening) => {
                const { strip } = opening;
                const lipCount = Math.max(1, Math.round((strip.halfWidth * 2) / spacing));
                const sideCount = Math.max(1, Math.round(sideRun / spacing));
                const placements: [number, number, number, number][] = [];
                for (let index = 0; index < lipCount; index += 1) {
                    const across = strip.halfWidth * (((index + 0.5) / lipCount) * 2 - 1);
                    const along = opening.lipAlongAt(across, inset);
                    if (along !== null)
                        placements.push([along, across, -strip.outwardX, -strip.outwardZ]);
                }
                for (const side of [-1, 1])
                    for (let index = 0; index < sideCount; index += 1) {
                        const along = ((index + 0.5) / sideCount) * sideRun;
                        const across = opening.sideAcrossAt(along, side, inset);
                        if (across !== null)
                            placements.push([
                                along,
                                across,
                                strip.outwardZ * side,
                                -strip.outwardX * side,
                            ]);
                    }
                return placements.map(([along, across, facingX, facingZ]) => {
                    const x = strip.lipX + strip.outwardX * along + strip.outwardZ * across;
                    const z = strip.lipZ + strip.outwardZ * along - strip.outwardX * across;
                    return SceneSlot.anchoredSite(
                        this.kind,
                        x,
                        z,
                        yawFromDirection(facingX, facingZ),
                        SceneSlot.nearestRegionId(input, x, z)
                    );
                });
            });
    }
}

abstract class WaterSlot extends SceneSlot {
    protected static isInOpening(
        { edgeOpenings }: ISlotInput,
        { x, z }: Pick<IWaterPoint, "x" | "z">
    ): boolean {
        return edgeOpenings.some((opening) => opening.distanceOutsideFrame(x, z) <= 0);
    }

    protected static courseYawAt(course: IWaterCourse, index: number): number {
        const points = course.points;
        const from = points[Math.max(index - 1, 0)];
        const to = points[Math.min(index + 1, points.length - 1)];
        return from && to ? yawFromDirection(to.x - from.x, to.z - from.z) : 0;
    }

    protected siteAt(point: IWaterPoint, yaw: number): ISceneSite {
        return SceneSlot.anchoredSite(this.kind, point.x, point.z, yaw, null, {
            halfWidth: point.halfWidth,
            halfDepth: point.halfWidth,
        });
    }
}

class SpringSlot extends WaterSlot {
    readonly kind = "spring";

    findSites({ waterCourses }: ISlotInput): ISceneSite[] {
        return waterCourses.flatMap((course) => {
            const source = course.points[0];
            if (!course.flows || !source || course.points.length < 2) return [];
            return [this.siteAt(source, WaterSlot.courseYawAt(course, 0))];
        });
    }
}

class OutflowSlot extends WaterSlot {
    readonly kind = "outflow";

    findSites(input: ISlotInput): ISceneSite[] {
        return input.waterCourses.flatMap((course) => {
            const lastIndex = course.points.length - 1;
            const mouth = course.points[lastIndex];
            if (!course.flows || !mouth || lastIndex < 1 || WaterSlot.isInOpening(input, mouth))
                return [];
            return [this.siteAt(mouth, WaterSlot.courseYawAt(course, lastIndex))];
        });
    }
}

class FordSlot extends WaterSlot {
    readonly kind = "ford";

    findSites({ waterCourses, landMap }: ISlotInput): ISceneSite[] {
        return waterCourses.flatMap((course) =>
            course.fords.flatMap((index) => {
                const ford = course.points[index];
                if (landMap.waterDepthAt(ford.x, ford.z) > WATER_CHANNEL.bedDepth) return [];
                return [this.siteAt(ford, WaterSlot.courseYawAt(course, index))];
            })
        );
    }
}

class PoolSlot extends WaterSlot {
    readonly kind = "pool";

    findSites({ waterCourses }: ISlotInput): ISceneSite[] {
        return waterCourses.flatMap((course) => {
            const centre = course.points[Math.floor(course.points.length / 2)];
            if (course.flows || !centre) return [];
            return [this.siteAt(centre, 0)];
        });
    }
}

class WaterfallSlot extends WaterSlot {
    readonly kind = "waterfall";

    findSites(input: ISlotInput): ISceneSite[] {
        let tallest: { course: IWaterCourse; index: number; drop: number } | null = null;
        for (const course of input.waterCourses)
            for (const index of course.falls) {
                const upper = course.points[index];
                const lower = course.points[index + 1];
                if (!upper || !lower || WaterSlot.isInOpening(input, lower)) continue;
                const drop = upper.waterlineElevation - lower.waterlineElevation;
                if (!tallest || drop > tallest.drop) tallest = { course, index: index + 1, drop };
            }
        if (!tallest) return [];

        const foot = tallest.course.points[tallest.index];
        if (!foot) return [];
        return [this.siteAt(foot, WaterSlot.courseYawAt(tallest.course, tallest.index))];
    }
}

class BlockerBandSlot extends SceneSlot {
    readonly kind = "blockerBand";

    override readonly reservesFootprint = true;

    override solidFreeReach({ halfDepth }: ISceneSite): number {
        return halfDepth * (BLOCKER_BAND.depthPerThickness - 1) + PLAYER_REACH.leapReach;
    }

    findSites(input: ISlotInput): ISceneSite[] {
        const shortest = Math.min(...BLOCKER_BAND.groupLengths);
        return input.bands.flatMap((band, bandIndex) => {
            const nextRandom = createSeededRandom(
                derivedSeed(input.chapter.seed, band.featureId, bandIndex)
            );
            const { acrossX: runX, acrossZ: runZ } = yawFrame(band.yaw);
            const sites: ISceneSite[] = [];
            for (let travelled = -band.halfWidth; travelled < band.halfWidth;) {
                const picked = pickRandom(BLOCKER_BAND.groupLengths, nextRandom);
                const left = band.halfWidth - travelled;
                const length = left - picked < shortest ? left : picked;
                const along = travelled + length / 2;
                const centerX = band.centerX + runX * along;
                const centerZ = band.centerZ + runZ * along;
                sites.push(
                    SceneSlot.anchoredSite(
                        this.kind,
                        centerX,
                        centerZ,
                        band.yaw,
                        SceneSlot.nearestRegionId(input, centerX, centerZ),
                        { halfWidth: length / 2 + band.halfDepth, halfDepth: band.halfDepth }
                    )
                );
                travelled += length;
            }
            return sites;
        });
    }
}

class StairsSlot extends SceneSlot {
    override readonly reservesFootprint = true;

    constructor(
        readonly kind: SceneSlotKind,
        private readonly leadsToBoss: boolean
    ) {
        super();
    }

    findSites({ linkPaths, chapter, landMap }: ISlotInput): ISceneSite[] {
        return linkPaths.flatMap((corridor, linkIndex): ISceneSite[] => {
            const rise = corridor.toElevation - corridor.fromElevation;
            if (corridor.climbStyle !== CorridorClimbStyle.Passage || rise === 0) return [];
            const upperRegionId = upperRegionIdOf(corridor);
            if ((upperRegionId === chapter.bossRegionId) !== this.leadsToBoss) return [];

            const { alongX, alongZ } = segmentFrame(
                corridor.fromX,
                corridor.fromZ,
                corridor.toX,
                corridor.toZ
            );
            const { centre, halfRun } = stairsSpan(corridor);
            const downhill = rise > 0 ? -1 : 1;
            const centerX = corridor.fromX + alongX * centre;
            const centerZ = corridor.fromZ + alongZ * centre;
            return [
                SceneSlot.anchoredSite(
                    this.kind,
                    centerX,
                    centerZ,
                    yawFromDirection(alongX * downhill, alongZ * downhill),
                    upperRegionId,
                    {
                        halfWidth: bandLaneHalfWidthOf(corridor, landMap.cellSize),
                        halfDepth: halfRun,
                        baseElevation: Math.min(corridor.fromElevation, corridor.toElevation),
                        topElevation: Math.max(corridor.fromElevation, corridor.toElevation),
                        featureIndex: linkIndex,
                        look: "stairs",
                    }
                ),
            ];
        });
    }
}

class SealedEntranceSlot extends SceneSlot {
    override readonly reservesFootprint = true;

    constructor(
        readonly kind: "puzzleGate" | "secretWall",
        private readonly climbStyle: CorridorClimbStyle
    ) {
        super();
    }

    findSites({ linkPaths, landMap }: ISlotInput): ISceneSite[] {
        const apron = metresToUnits(GATE_RULES.apronMetres);
        return linkPaths.flatMap((corridor): ISceneSite[] => {
            const regionId = corridor.gateRegionId;
            if (corridor.climbStyle !== this.climbStyle || !regionId) return [];
            const { x, z, alongX, alongZ } = laneCrossingOf(corridor);
            const outward = regionId === corridor.fromRegionId ? -1 : 1;
            const base = landMap.surfaceElevationAt(x, z);
            return [
                SceneSlot.anchoredSite(
                    this.kind,
                    x,
                    z,
                    yawFromDirection(alongX * outward, alongZ * outward),
                    regionId,
                    {
                        halfWidth: bandLaneHalfWidthOf(corridor, landMap.cellSize),
                        halfDepth: metresToUnits(GATE_RULES.depthMetres) / 2 + apron,
                        baseElevation: base,
                        topElevation: base + BLOCKER_RISE,
                    }
                ),
            ];
        });
    }
}

class GapCrossingSlot extends SceneSlot {
    override readonly reservesFootprint = true;

    constructor(readonly kind: DangerCrossingKind) {
        super();
    }

    findSites({ linkPaths, rules }: ISlotInput): ISceneSite[] {
        return rules.flatMap(({ stamp, shapes }): ISceneSite[] => {
            const corridor = linkPaths[stamp.linkIndex];
            const jump = shapes.find((shape) => shape.kind === "jump");
            const walk = shapes.find((shape) => shape.kind === "walk");
            if (!jump || !walk || corridor.traversalKind !== this.kind) return [];
            const forward = corridor.gateRegionId === corridor.fromRegionId ? 0 : Math.PI;
            return [
                SceneSlot.anchoredSite(
                    this.kind,
                    walk.centerX,
                    walk.centerZ,
                    walk.yaw + forward,
                    corridor.gateRegionId,
                    {
                        halfWidth: jump.halfWidth,
                        halfDepth: walk.halfDepth,
                        baseElevation: walk.top,
                        topElevation: walk.top,
                    }
                ),
            ];
        });
    }
}

class GapRimSlot extends SceneSlot {
    readonly kind = "gapRim";

    findSites({ linkPaths, rules, landMap }: ISlotInput): ISceneSite[] {
        return rules.flatMap(({ stamp, shapes }, featureIndex): ISceneSite[] => {
            const corridor = linkPaths[stamp.linkIndex];
            const jump = shapes.find((shape) => shape.kind === "jump");
            const walk = shapes.find((shape) => shape.kind === "walk");
            if (!jump || !walk || stamp.role !== "crossingGap") return [];
            const acrossX = Math.cos(jump.yaw);
            const acrossZ = -Math.sin(jump.yaw);
            const alongX = Math.sin(jump.yaw);
            const alongZ = Math.cos(jump.yaw);
            const outer = walk.halfDepth;
            const drop = metresToUnits(GAP_CROSSING.rimDropMetres);
            const probeSteps = Math.ceil(outer / GAP_CROSSING.rimProbeUnits);
            const probeLimit = jump.halfWidth * GAP_CROSSING.rimProbeInsetShare;
            return [-1, 1].flatMap((rimSide) =>
                [-1, 1].flatMap((acrossSide) =>
                    GAP_CROSSING.rimAcrossShares.flatMap((share): ISceneSite[] => {
                        const across = acrossSide * jump.halfWidth * share;
                        const probeAcross = clamp(across, -probeLimit, probeLimit);
                        const pointAt = (offset: number, along: number): Vector2Tuple => [
                            jump.centerX + acrossX * offset + alongX * along,
                            jump.centerZ + acrossZ * offset + alongZ * along,
                        ];
                        const bank = landMap.surfaceElevationAt(
                            ...pointAt(probeAcross, rimSide * outer)
                        );
                        for (let step = 0; step < probeSteps; step += 1) {
                            const along = outer - step * GAP_CROSSING.rimProbeUnits;
                            const [probeX, probeZ] = pointAt(probeAcross, rimSide * along);
                            if (landMap.surfaceElevationAt(probeX, probeZ) >= bank - drop) continue;
                            const [x, z] = pointAt(across, rimSide * along);
                            return [
                                SceneSlot.anchoredSite(
                                    this.kind,
                                    x,
                                    z,
                                    jump.yaw + (rimSide > 0 ? Math.PI : 0),
                                    corridor.gateRegionId,
                                    { featureIndex, look: "crossingGap" }
                                ),
                            ];
                        }
                        return [];
                    })
                )
            );
        });
    }
}

abstract class TerrainFaceSlot extends SceneSlot {
    override readonly yieldsToOccupancy = true;

    protected abstract matches(cliff: number): boolean;

    findSites({ landMap, edgeOpenings }: ISlotInput): ISceneSite[] {
        const stride = Math.max(1, Math.round(SCENE_LAYOUT.terrainSiteSpacing / landMap.cellSize));
        const limit = Math.trunc(SCENE_LAYOUT.terrainSiteLimit);

        const heap: IRankedSite[] = [];
        let scanIndex = 0;

        const { pointsPerSide, originX, originZ, cellSize } = landMap;
        for (let row = 0; row < pointsPerSide; row += stride) {
            const rowStart = row * pointsPerSide;
            const z = originZ + row * cellSize;
            for (let column = 0; column < pointsPerSide; column += stride) {
                if (!landMap.hasGroundAtPoint(rowStart + column)) continue;
                const x = originX + column * cellSize;
                const cliff = landMap.cliffAt(x, z);
                if (!this.matches(cliff)) continue;
                if (edgeOpenings.some((opening) => opening.distanceOutsideFrame(x, z) <= 0))
                    continue;

                const candidateIndex = scanIndex++;
                if (heap.length >= limit && !(cliff > heap[0].cliff)) continue;
                const candidate: IRankedSite = { x, z, cliff, scanIndex: candidateIndex };
                if (heap.length < limit) {
                    heap.push(candidate);
                    let index = heap.length - 1;
                    while (index > 0) {
                        const parent = Math.floor((index - 1) / 2);
                        if (!(compareRankedSites(heap[index], heap[parent]) > 0)) break;
                        [heap[index], heap[parent]] = [heap[parent], heap[index]];
                        index = parent;
                    }
                } else {
                    heap[0] = candidate;
                    let index = 0;
                    while (true) {
                        const left = index * 2 + 1;
                        if (left >= heap.length) break;
                        const right = left + 1;
                        let worst = left;
                        if (right < heap.length && compareRankedSites(heap[right], heap[left]) > 0)
                            worst = right;
                        if (!(compareRankedSites(heap[worst], heap[index]) > 0)) break;
                        [heap[index], heap[worst]] = [heap[worst], heap[index]];
                        index = worst;
                    }
                }
            }
        }

        return heap
            .sort(compareRankedSites)
            .map(({ x, z }) =>
                SceneSlot.anchoredSite(this.kind, x, z, landMap.cliffFacingAt(x, z))
            );
    }
}

class CliffSlot extends TerrainFaceSlot {
    readonly kind = "cliff";

    protected matches(cliff: number): boolean {
        return cliff >= SCENE_LAYOUT.cliffSteepness;
    }
}

class SlopeSlot extends TerrainFaceSlot {
    readonly kind = "slope";

    protected matches(cliff: number): boolean {
        const [minimum, maximum] = SCENE_LAYOUT.slopeSteepness;
        return cliff >= minimum && cliff < maximum;
    }
}

function compareRankedSites(first: IRankedSite, second: IRankedSite): number {
    return second.cliff - first.cliff || first.scanIndex - second.scanIndex;
}

export function nearWater(
    x: number,
    z: number,
    reach: number,
    waterCourses: readonly IWaterCourse[]
): boolean {
    const clearance = reach + SCENE_LAYOUT.waterClearance;
    for (const course of waterCourses) {
        const { minX, maxX, minZ, maxZ, widest } = waterReachOf(course);
        const pad = clearance + widest;
        if (x < minX - pad || x > maxX + pad || z < minZ - pad || z > maxZ + pad) continue;
        const { points } = course;
        for (let index = 0; index < points.length; index += 1) {
            const point = points[index];
            const next = points[index + 1] ?? point;
            const segmentClearance = clearance + Math.max(point.halfWidth, next.halfWidth);
            if (isNearSegment(x, z, point.x, point.z, next.x, next.z, segmentClearance))
                return true;
        }
    }
    return false;
}

export function footprintsNearWater(
    footprints: readonly IOrientedBox[],
    waterCourses: readonly IWaterCourse[]
): boolean {
    if (footprints.length === 0 || waterCourses.length === 0) return false;

    const clearance = SCENE_LAYOUT.waterClearance;
    const frames = footprints.map(({ box, yaw }) => {
        const frame = boxFrameOf(box, yaw);
        return { frame, reach: boxReach(frame.halfWidth, frame.halfDepth) + clearance };
    });
    for (const course of waterCourses) {
        const { minX, maxX, minZ, maxZ, widest, segments } = waterReachOf(course);
        for (const { frame, reach: frameReach } of frames) {
            const pad = frameReach + widest;
            if (
                frame.centerX < minX - pad ||
                frame.centerX > maxX + pad ||
                frame.centerZ < minZ - pad ||
                frame.centerZ > maxZ + pad
            )
                continue;
            for (const { frame: segment, reach: segmentReach } of segments) {
                const reach = frameReach + segmentReach;
                const offsetX = segment.centerX - frame.centerX;
                const offsetZ = segment.centerZ - frame.centerZ;
                if (
                    offsetX * offsetX + offsetZ * offsetZ <= reach * reach &&
                    boxFrameGap(frame, segment) < clearance
                )
                    return true;
            }
        }
    }
    return false;
}

function waterReachOf(course: IWaterCourse): IWaterReach {
    const cached = WATER_REACHES.get(course);
    if (cached) return cached;
    const reach: IWaterReach = {
        minX: Infinity,
        maxX: -Infinity,
        minZ: Infinity,
        maxZ: -Infinity,
        widest: 0,
        segments: [],
    };
    for (let index = 0; index < course.points.length; index += 1) {
        const { x, z, halfWidth } = course.points[index];
        reach.minX = Math.min(reach.minX, x);
        reach.maxX = Math.max(reach.maxX, x);
        reach.minZ = Math.min(reach.minZ, z);
        reach.maxZ = Math.max(reach.maxZ, z);
        reach.widest = Math.max(reach.widest, halfWidth);
        const next = course.points[index + 1];
        if (!next) continue;
        const frame = boxFrameOf(
            {
                centerX: (x + next.x) / 2,
                centerZ: (z + next.z) / 2,
                halfWidth: Math.hypot(next.x - x, next.z - z) / 2,
                halfDepth: Math.max(halfWidth, next.halfWidth),
            },
            boxYawAlong(next.x - x, next.z - z)
        );
        reach.segments.push({ frame, reach: boxReach(frame.halfWidth, frame.halfDepth) });
    }
    WATER_REACHES.set(course, reach);
    return reach;
}

export function recipeFitsRoom(
    recipe: ISceneRecipe,
    reach: number,
    roomHalf: number,
    cameraRoom: number
): boolean {
    return recipe.adaptive !== null || reach + SCENE_LAYOUT.trailClearance + cameraRoom <= roomHalf;
}

export function assignRegionConcepts(
    chapter: Pick<ChapterResponse, "regions" | "links">,
    concepts: readonly IConcept[],
    seed: number,
    fit: IConceptFit
): Map<string, IConcept> {
    const nextRandom = createSeededRandom(seed);
    const assigned = new Map<string, IConcept>();
    const uses = new Map<IConcept, number>();
    const linksByRegion = linksByRegionOf(chapter.links);
    const noCandidates: IConcept[] = [];

    const candidatesByKind = new Map<
        FeatureKind,
        { kindSlots: SceneSlot[]; candidates: IConcept[] }
    >();
    const regions = chapter.regions
        .map((region) => {
            const openRoom = fit.openRoomByRegionId.get(region.regionId);
            if (!openRoom) return { region, candidates: noCandidates };
            let roomKind = candidatesByKind.get(openRoom.kind);
            if (!roomKind) {
                const kindSlots = SCENE_SLOTS.filter((slot) =>
                    slot.roomKinds.includes(openRoom.kind)
                );
                roomKind = {
                    kindSlots,
                    candidates: concepts.filter((concept) =>
                        kindSlots.some((slot) => (concept.scenes[slot.kind]?.length ?? 0) > 0)
                    ),
                };
                candidatesByKind.set(openRoom.kind, roomKind);
            }
            const floor = fit.floorByRegionId.get(region.regionId);
            if (!floor) return { region, candidates: roomKind.candidates };
            const { halfWidth, halfDepth } = SceneSlot.insetFloorBox(floor);
            const roomHalf = Math.min(halfWidth, halfDepth);
            const { kindSlots } = roomKind;
            const fitting = roomKind.candidates.filter((concept) =>
                kindSlots.some((slot) =>
                    concept.scenes[slot.kind]?.some((recipe) =>
                        recipeFitsRoom(recipe, fit.reachOf(recipe), roomHalf, openRoom.cameraRoom)
                    )
                )
            );
            return { region, candidates: fitting.length > 0 ? fitting : roomKind.candidates };
        })
        .sort((first, second) => first.candidates.length - second.candidates.length);

    for (const { region, candidates } of regions) {
        const neighbours = new Set<IConcept | undefined>();
        for (const id of linksByRegion.get(region.regionId) ?? []) neighbours.add(assigned.get(id));
        const freshest: IConcept[] = [];
        let fewestUses = Infinity;
        let hasUnshared = false;
        for (const concept of candidates) {
            const shared = neighbours.has(concept);
            if (shared && hasUnshared) continue;
            if (!shared && !hasUnshared) {
                hasUnshared = true;
                fewestUses = Infinity;
                freshest.length = 0;
            }
            const count = uses.get(concept) ?? 0;
            if (count > fewestUses) continue;
            if (count < fewestUses) {
                fewestUses = count;
                freshest.length = 0;
            }
            freshest.push(concept);
        }
        const pick = freshest[Math.floor(nextRandom() * freshest.length)];
        if (!pick) continue;
        assigned.set(region.regionId, pick);
        uses.set(pick, (uses.get(pick) ?? 0) + 1);
    }

    return assigned;
}

function routeIndexByRegionOf(regions: ChapterResponse["regions"]): Map<string, number> {
    const routeIndexOf = new Map<string, number>();
    for (const { regionId, routeIndex } of regions) routeIndexOf.set(regionId, routeIndex);
    return routeIndexOf;
}

function linksByRegionOf(plannedLinks: readonly IPlannedLink[]): Map<string, string[]> {
    const linksByRegion = new Map<string, string[]>();
    const addLink = (from: string, to: string) => {
        const links = linksByRegion.get(from);
        if (links) links.push(to);
        else linksByRegion.set(from, [to]);
    };
    for (const { fromRegionId, toRegionId } of plannedLinks) {
        addLink(fromRegionId, toRegionId);
        if (toRegionId !== fromRegionId) addLink(toRegionId, fromRegionId);
    }
    return linksByRegion;
}

function directionFromLinks(
    origin: Vector2Tuple,
    links: readonly string[],
    ownRouteIndex: number,
    routeIndexOf: ReadonlyMap<string, number>,
    positionOf: (regionId: string) => Vector2Tuple | null
): Vector2Tuple | null {
    for (let routeGroup = 0; routeGroup < 2; routeGroup += 1) {
        for (const linkedRegionId of links) {
            if (Number((routeIndexOf.get(linkedRegionId) ?? 0) >= ownRouteIndex) !== routeGroup)
                continue;
            const linked = positionOf(linkedRegionId);
            if (!linked) continue;
            const offsetX = linked[0] - origin[0];
            const offsetZ = linked[1] - origin[1];
            const length = Math.hypot(offsetX, offsetZ);
            if (length > 0) return [offsetX / length, offsetZ / length];
        }
    }
    return null;
}

export function arenasOf(
    chapter: ChapterResponse,
    floorByRegionId: ReadonlyMap<string, IRegionFloor>,
    arenaRegionIds: readonly string[]
): IArena[] {
    const positionOf = floorPositionOf(floorByRegionId);
    const routeIndexOf = routeIndexByRegionOf(chapter.regions);
    const linksByRegion = linksByRegionOf(chapter.links);
    return arenaRegionIds.flatMap((regionId) => {
        const floor = floorByRegionId.get(regionId);
        if (!floor) return [];
        const { centerX, centerZ } = floor;
        const towardEntrance = directionFromLinks(
            [centerX, centerZ],
            linksByRegion.get(regionId) ?? [],
            routeIndexOf.get(regionId) ?? 0,
            routeIndexOf,
            positionOf
        ) ?? [-1, 0];
        const radius = Math.min(floor.halfWidth, floor.halfDepth);
        const [gateX, gateZ] = arenaGateAt([centerX, centerZ], radius, towardEntrance);
        const sharesSpawn = regionId === chapter.spawnRegionId;
        return [
            {
                regionId,
                centerX,
                centerZ,
                radius,
                towardEntrance,
                gateX,
                gateZ,
                sharesSpawn,
            },
        ];
    });
}

function floorPositionOf(
    floorByRegionId: ReadonlyMap<string, IRegionFloor>
): (regionId: string) => Vector2Tuple | null {
    return (regionId) => {
        const floor = floorByRegionId.get(regionId);
        return floor ? [floor.centerX, floor.centerZ] : null;
    };
}

export function directionToLinkedRegion(
    chapter: ChapterResponse,
    positionOf: (regionId: string) => Vector2Tuple | null,
    regionId: string
): Vector2Tuple | null {
    const origin = positionOf(regionId);
    if (!origin) return null;

    const routeIndexOf = routeIndexByRegionOf(chapter.regions);
    return directionFromLinks(
        origin,
        linksByRegionOf(chapter.links).get(regionId) ?? [],
        routeIndexOf.get(regionId) ?? 0,
        routeIndexOf,
        positionOf
    );
}

export const SCENE_SLOTS: readonly SceneSlot[] = [
    new BlockerBandSlot(),
    new RoomSlot("start", ["start"], "site"),
    new RoomSlot("shrine", ["start", "shrine"], "scene"),
    new SettledSlot(),
    new BossArenaSlot(),
    new ArenaBandSlot(),
    new PerchSlot(),
    new RoomSlot("camp", FEATURE_RULES.campKinds),
    new RoomSlot("cover", FEATURE_RULES.campKinds, null, true),
    new RoomSlot("side", [
        ...FEATURE_RULES.sideRoomPairs.map(({ room }) => room),
        FEATURE_RULES.quietSideKind,
    ]),
    new SpringSlot(),
    new OutflowSlot(),
    new PoolSlot(),
    new FordSlot(),
    new WaterfallSlot(),
    new StairsSlot("stairs", false),
    new StairsSlot("grandStairs", true),
    new SealedEntranceSlot("puzzleGate", CorridorClimbStyle.Gated),
    new SealedEntranceSlot("secretWall", CorridorClimbStyle.Hidden),
    ...GAP_CROSSING.kinds.map((kind) => new GapCrossingSlot(kind)),
    new CliffSlot(),
    new SlopeSlot(),
    new EdgeGuardSlot(),
    new EdgeBlockerSlot(),
    new GapRimSlot(),
];

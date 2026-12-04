import type { Vector2Tuple } from "three";
import type { ChapterResponse } from "@/responses/realm/RealmResponse";
import type {
    DangerCrossingKind,
    IBoxFrame,
    ILinkPath,
    IOrientedBox,
    IRegionBox,
    IRegionFloor,
    IClaimStamp,
    IFeatureRules,
    IStampStyle,
    ISolidSize,
    IWaterCourse,
    LookTier,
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
import type { FeatureKind, IFeatureClaim, IPlannedLink, RegionPurpose } from "@/types/realm";
import { CorridorClimbStyle } from "@/types/world";
import { createGridSample, type IGridSample, type LandMap } from "@/world/terrain/LandMap";
import type { EdgeOpening } from "@/world/terrain/TerrainBorder";
import { arenaGateAt, upperRegionIdOf } from "@/world/terrain/TerrainGeneration";
import { bandLaneHalfWidthOf, cutOpeningHalfWidth, laneCrossingOf } from "@/world/ChapterGeometry";
import {
    BLOCKER_BAND,
    BORDER_WALL,
    BOULDER_FACE,
    LEDGE_STEPS,
    SCENE_LAYOUT,
} from "@/constants/placement";
import { BLOCKER_RISE, JUMP_CLIMB, PLAYER, PLAYER_REACH } from "@/constants/player";
import {
    GATE_RULES,
    GAP_CROSSING,
    LOOK_BUDGETS,
    metresToUnits,
    STAMP_STYLE,
    TRAIL,
    WATER_CHANNEL,
} from "@/constants/world";
import {
    BOSS_HOST_KINDS,
    FEATURE_KINDS,
    FEATURE_RULES,
    PURPOSE_OF_KIND,
    stairsSpan,
} from "@/constants/realm";
import {
    AXIS_DIRECTIONS,
    distanceOutsideBox,
    distanceOutsideOrientedBox,
    segmentInsideBoxRange,
    boxFrameGap,
    boxFrameOf,
    boxReach,
    boxYawAlong,
} from "@/lib/groundBoxes";
import {
    createSeededRandom,
    derivedSeed,
    FULL_TURN,
    GOLDEN_ANGLE,
    pointAtAngle,
    lerp,
    yawFromDirection,
    pickRandom,
    valueInRange,
} from "@/lib/helpers";
import { segmentFrame, yawFrame, isNearSegment } from "@/lib/lineGeometry";

const WATER_REACHES = new WeakMap<IWaterCourse, IWaterReach>();

const FACE_BUCKET_OFFSET = 1 << 20;

interface IWaterReach {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    widest: number;
    segments: IBoxFrame[];
}

export interface ISlotInput {
    chapter: ChapterResponse;
    regionFloors: IRegionFloor[];
    floorByRegionId: ReadonlyMap<string, IRegionFloor>;
    linkPaths: ILinkPath[];
    stamps: readonly IClaimStamp[];
    rules: readonly IFeatureRules[];
    landform: IThemeLandform;
    landMap: LandMap;
    waterCourses: IWaterCourse[];
    edgeOpenings: readonly EdgeOpening[];
    openRoomByRegionId: ReadonlyMap<string, IOpenRoom>;
    arenas: readonly IArena[];
    bands: readonly IFeatureClaim[];
    pieceSize: ISolidSize;
    lookTier: LookTier;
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
        regionId: string | null = null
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
        };
    }

    protected static contourAt(
        { landMap }: ISlotInput,
        directionX: number,
        directionZ: number,
        reachAt: (x: number, z: number) => number,
        sample: IGridSample,
        refinements = 0
    ): Vector2Tuple | null {
        const outerRadius = landMap.span / 2;
        for (let radius = outerRadius; radius > 0; radius -= landMap.cellSize) {
            const x = directionX * radius;
            const z = directionZ * radius;
            if (landMap.sampleAt(x, z, sample).footprintDistance > reachAt(x, z)) continue;
            if (refinements === 0 || radius === outerRadius) return [x, z];

            let outside = radius + landMap.cellSize;
            let inside = radius;
            for (let step = 0; step < refinements; step += 1) {
                const middle = (outside + inside) / 2;
                const middleX = directionX * middle;
                const middleZ = directionZ * middle;
                if (
                    landMap.sampleAt(middleX, middleZ, sample).footprintDistance >
                    reachAt(middleX, middleZ)
                )
                    outside = middle;
                else inside = middle;
            }
            const outsideX = directionX * outside;
            const outsideZ = directionZ * outside;
            landMap.sampleAt(outsideX, outsideZ, sample);
            return [outsideX, outsideZ];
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
        regionFloors.forEach((floor, index) => {
            const distance = distanceOutsideBox(
                x,
                z,
                floor.centerX,
                floor.centerZ,
                floor.halfWidth,
                floor.halfDepth
            );
            if (distance >= nearestDistance) return;
            nearestDistance = distance;
            nearestId = chapter.regions[index]?.regionId ?? null;
        });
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

    protected static servedArenas({ chapter, arenas }: ISlotInput): readonly IArena[] {
        return chapter.plan
            ? arenas
            : arenas.filter(({ regionId }) => regionId === chapter.bossRegionId);
    }

    protected static arenaClearance(input: ISlotInput, radius: number): IKeepClearLane[] {
        return SceneSlot.servedArenas(input).flatMap(
            ({ regionId, centerX, centerZ, gateX, gateZ }) => {
                const floor = SceneSlot.floorOf(input, regionId);
                if (!floor) return [];
                const trails = input.linkPaths.flatMap((lane) => {
                    if (lane.fromRegionId !== regionId && lane.toRegionId !== regionId) return [];
                    const inside = segmentInsideBoxRange(
                        lane.fromX,
                        lane.fromZ,
                        lane.toX,
                        lane.toZ,
                        floor
                    );
                    return inside
                        ? [
                              {
                                  fromX: lerp(lane.fromX, lane.toX, inside[0]),
                                  fromZ: lerp(lane.fromZ, lane.toZ, inside[0]),
                                  toX: lerp(lane.fromX, lane.toX, inside[1]),
                                  toZ: lerp(lane.fromZ, lane.toZ, inside[1]),
                                  radius,
                              },
                          ]
                        : [];
                });
                return [
                    { fromX: centerX, fromZ: centerZ, toX: gateX, toZ: gateZ, radius },
                    ...trails,
                ];
            }
        );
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

    readonly purposes: readonly RegionPurpose[] = [];

    readonly arrangesRing: boolean = false;

    readonly yieldsToOccupancy: boolean = false;

    readonly safeZoneAt: "site" | "scene" | null = null;

    readonly reservesFootprint: boolean = false;

    readonly clearsWalkways: boolean = false;

    readonly sceneGap: number = SCENE_LAYOUT.sceneGap;

    readonly prefersLargest: boolean = false;

    readonly avoidsRepeats: boolean = false;

    readonly mergeSectors: number = 0;

    get featureKinds(): FeatureKind[] {
        return FEATURE_KINDS.filter((kind) => {
            const purpose = PURPOSE_OF_KIND[kind];
            return purpose !== undefined && this.purposes.includes(purpose);
        });
    }

    abstract findSites(input: ISlotInput): ISceneSite[];

    keepClear(_input: ISlotInput): readonly IKeepClearLane[] {
        return [];
    }

    solidFreeReach(_site: ISceneSite): number {
        return 0;
    }

    protected regionSites(input: ISlotInput, regionIds: readonly string[]): ISceneSite[] {
        const uniqueIds = [...new Set(regionIds)];
        const { chapter, floorByRegionId } = input;
        const routeIndexOf = new Map<string, number>();
        for (const region of chapter.regions) routeIndexOf.set(region.regionId, region.routeIndex);

        const linksByRegion = linksByRegionOf(chapter.pathways);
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

    protected purposeRegionIds(input: ISlotInput): string[] {
        const arenaRegionIds = new Set(
            SceneSlot.servedArenas(input).map(({ regionId }) => regionId)
        );
        return input.chapter.regions
            .filter(
                ({ purpose, regionId }) =>
                    this.purposes.includes(purpose) && !arenaRegionIds.has(regionId)
            )
            .map((region) => region.regionId);
    }
}

class PurposeSlot extends SceneSlot {
    constructor(
        readonly kind: SceneSlotKind,
        override readonly purposes: readonly RegionPurpose[],
        override readonly safeZoneAt: "site" | "scene" | null = null,
        override readonly arrangesRing = false
    ) {
        super();
    }

    findSites(input: ISlotInput): ISceneSite[] {
        return this.regionSites(input, this.purposeRegionIds(input));
    }
}

class BossArenaSlot extends SceneSlot {
    readonly kind = "bossArena";

    override readonly purposes: readonly RegionPurpose[] = ["boss"];

    override readonly reservesFootprint = true;

    override readonly clearsWalkways = true;

    override get featureKinds(): FeatureKind[] {
        return BOSS_HOST_KINDS;
    }

    override keepClear(input: ISlotInput): readonly IKeepClearLane[] {
        return SceneSlot.arenaClearance(input, TRAIL.halfWidth);
    }

    findSites(input: ISlotInput): ISceneSite[] {
        return SceneSlot.servedArenas(input).map(({ regionId, centerX, centerZ, towardEntrance }) =>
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

    override readonly purposes: readonly RegionPurpose[] = ["boss"];

    override readonly yieldsToOccupancy = true;

    override readonly reservesFootprint = true;

    override readonly sceneGap = SCENE_LAYOUT.bandGap;

    override readonly prefersLargest = true;

    override readonly avoidsRepeats = true;

    override readonly mergeSectors = 1;

    override get featureKinds(): FeatureKind[] {
        return BOSS_HOST_KINDS;
    }

    override keepClear(input: ISlotInput): readonly IKeepClearLane[] {
        const edgeRadius = SCENE_LAYOUT.siteMargin * 2;
        const edges = SceneSlot.servedArenas(input).flatMap(({ regionId }) => {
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
        return SceneSlot.servedArenas(input).flatMap((arena) => {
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

    override readonly purposes: readonly RegionPurpose[] = FEATURE_RULES.settledPurposes;

    override readonly arrangesRing = true;

    findSites(input: ISlotInput): ISceneSite[] {
        const { chapter, regionFloors } = input;
        const purposeRegionIds = new Set(this.purposeRegionIds(input));
        const candidates = chapter.regions.flatMap((region, index) => {
            const floor = regionFloors[index];
            if (!floor || !purposeRegionIds.has(region.regionId)) return [];
            return [
                { regionId: region.regionId, extent: Math.min(floor.halfWidth, floor.halfDepth) },
            ];
        });

        return this.regionSites(
            input,
            candidates
                .sort((first, second) => second.extent - first.extent)
                .slice(0, SCENE_LAYOUT.maximumSettledRegions)
                .map(({ regionId }) => regionId)
        );
    }
}

class StampFaceSlot extends SceneSlot {
    override readonly reservesFootprint = true;

    constructor(
        readonly kind: SceneSlotKind,
        private readonly dresses: (style: IStampStyle) => boolean,
        private readonly usesBoxTop = false
    ) {
        super();
    }

    findSites({ stamps, landMap, pieceSize }: ISlotInput): ISceneSite[] {
        const panelWidth = pieceSize.halfWidth * 2;
        if (panelWidth <= 0) return [];

        const halfThicknessOf = (relief: IClaimStamp) => (relief.faceWidth + landMap.cellSize) / 2;
        const dressed = stamps.filter((relief) => this.dresses(STAMP_STYLE[relief.role]));
        type FaceCandidate = ISceneSite & {
            rimInset: number;
            normalX: number;
            normalZ: number;
        };
        const faces: FaceCandidate[] = [];
        for (const relief of dressed) {
            const frame = yawFrame(relief.yaw);
            const halfThickness = halfThicknessOf(relief);
            for (const [across, along] of AXIS_DIRECTIONS) {
                const normalX = frame.acrossX * across + frame.alongX * along;
                const normalZ = frame.acrossZ * across + frame.alongZ * along;
                const reach = across !== 0 ? relief.halfWidth : relief.halfDepth;
                const halfLength = across !== 0 ? relief.halfDepth : relief.halfWidth;
                const faceX = relief.centerX + normalX * (reach + halfThickness);
                const faceZ = relief.centerZ + normalZ * (reach + halfThickness);
                const segments = Math.max(1, Math.ceil((halfLength * 2) / panelWidth));
                const segmentHalf = halfLength / segments;
                const tangentX = -normalZ;
                const tangentZ = normalX;
                const sampleReach = halfThickness + landMap.cellSize;

                for (let segment = 0; segment < segments; segment += 1) {
                    const offset = -halfLength + segmentHalf * (segment * 2 + 1);
                    const x = faceX + tangentX * offset;
                    const z = faceZ + tangentZ * offset;
                    const inside = this.usesBoxTop
                        ? relief.elevation
                        : landMap.surfaceElevationAt(
                              x - normalX * sampleReach,
                              z - normalZ * sampleReach
                          );
                    const outside = landMap.surfaceElevationAt(
                        x + normalX * sampleReach,
                        z + normalZ * sampleReach
                    );
                    const ownsSurface = Math.abs(inside - relief.elevation) <= JUMP_CLIMB.stepRise;
                    const drop = this.usesBoxTop ? inside - outside : Math.abs(outside - inside);
                    if (!ownsSurface || drop <= JUMP_CLIMB.stepRise) continue;
                    const facing = inside < outside ? -1 : 1;
                    faces.push({
                        ...SceneSlot.anchoredSite(
                            this.kind,
                            x,
                            z,
                            yawFromDirection(normalX * facing, normalZ * facing)
                        ),
                        halfWidth: segmentHalf,
                        halfDepth: halfThickness,
                        baseElevation: Math.min(inside, outside) - LEDGE_STEPS.buriedDepth,
                        topElevation: Math.max(inside, outside) - SCENE_LAYOUT.faceTopInset,
                        rimInset: facing > 0 ? landMap.cellSize / 2 : 0,
                        normalX,
                        normalZ,
                    });
                }
            }
        }
        const bucketSize = faces.reduce(
            (maximum, face) =>
                Math.max(maximum, boxReach(face.halfWidth, face.halfDepth + landMap.cellSize)),
            landMap.cellSize
        );
        const buckets = new Map<
            number,
            { face: FaceCandidate; yawCosine: number; yawSine: number }[]
        >();
        const bucketKeyOf = (column: number, row: number) =>
            (column + FACE_BUCKET_OFFSET) * (FACE_BUCKET_OFFSET * 2) + row + FACE_BUCKET_OFFSET;
        const kept: FaceCandidate[] = [];
        for (const face of faces) {
            const column = Math.floor(face.centerX / bucketSize);
            const row = Math.floor(face.centerZ / bucketSize);
            let isCovered = false;
            for (let dx = -1; dx <= 1 && !isCovered; dx += 1) {
                for (let dz = -1; dz <= 1 && !isCovered; dz += 1) {
                    const nearby = buckets.get(bucketKeyOf(column + dx, row + dz));
                    if (!nearby) continue;
                    isCovered = nearby.some(
                        ({ face: other, yawCosine, yawSine }) =>
                            Math.abs(Math.cos(face.yaw - other.yaw)) > Math.SQRT1_2 &&
                            distanceOutsideOrientedBox(
                                face.centerX - other.centerX,
                                face.centerZ - other.centerZ,
                                yawCosine,
                                yawSine,
                                other.halfWidth,
                                other.halfDepth + landMap.cellSize
                            ) <= 0
                    );
                }
            }
            if (isCovered) continue;
            kept.push(face);
            const entry = { face, yawCosine: Math.cos(face.yaw), yawSine: Math.sin(face.yaw) };
            const key = bucketKeyOf(column, row);
            const bucket = buckets.get(key);
            if (bucket) bucket.push(entry);
            else buckets.set(key, [entry]);
        }
        const accepted = kept.map(({ rimInset, normalX, normalZ, ...site }) => ({
            ...site,
            centerX: site.centerX - normalX * rimInset,
            centerZ: site.centerZ - normalZ * rimInset,
            halfDepth: site.halfDepth + rimInset,
        }));

        const corners = dressed.flatMap((relief) => {
            const frame = yawFrame(relief.yaw);
            const halfThickness = halfThicknessOf(relief);
            return AXIS_DIRECTIONS.flatMap(([acrossSide, alongSide]) => {
                const across = acrossSide - alongSide;
                const along = acrossSide + alongSide;
                const acrossX = frame.acrossX * across;
                const acrossZ = frame.acrossZ * across;
                const alongX = frame.alongX * along;
                const alongZ = frame.alongZ * along;
                const cornerX =
                    relief.centerX + acrossX * relief.halfWidth + alongX * relief.halfDepth;
                const cornerZ =
                    relief.centerZ + acrossZ * relief.halfWidth + alongZ * relief.halfDepth;
                const diagonalX = acrossX + alongX;
                const diagonalZ = acrossZ + alongZ;
                const inside = landMap.surfaceElevationAt(
                    cornerX - diagonalX * landMap.cellSize,
                    cornerZ - diagonalZ * landMap.cellSize
                );
                const outside = landMap.surfaceElevationAt(
                    cornerX + diagonalX * (halfThickness * 2 + landMap.cellSize),
                    cornerZ + diagonalZ * (halfThickness * 2 + landMap.cellSize)
                );
                if (
                    Math.abs(inside - relief.elevation) > JUMP_CLIMB.stepRise ||
                    inside - outside <= JUMP_CLIMB.stepRise
                )
                    return [];
                return [
                    {
                        ...SceneSlot.anchoredSite(
                            this.kind,
                            cornerX + diagonalX * halfThickness,
                            cornerZ + diagonalZ * halfThickness,
                            yawFromDirection(diagonalX, diagonalZ)
                        ),
                        halfWidth: halfThickness,
                        halfDepth: halfThickness,
                        baseElevation: outside - LEDGE_STEPS.buriedDepth,
                        topElevation: inside - SCENE_LAYOUT.faceTopInset,
                    },
                ];
            });
        });
        return [...accepted, ...corners];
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

class BorderWallSlot extends SceneSlot {
    readonly kind = "borderWall";

    override readonly avoidsRepeats = true;

    findSites(input: ISlotInput): ISceneSite[] {
        const { landMap, edgeOpenings, waterCourses, pieceSize, lookTier } = input;
        const { terrainBorder, border } = landMap;
        const { segmentHalfLength } = BOULDER_FACE;
        const wallProfile = border.stretches.wall;
        const fenceReachAt = (x: number, z: number) =>
            terrainBorder.fenceReachAt(x, z) + BORDER_WALL.fenceClearance;
        const frontSample = createGridSample();
        const isWholeWall = (x: number, z: number, normalX: number, normalZ: number) =>
            BORDER_WALL.checkShares.every((share) => {
                const offset = share * segmentHalfLength;
                const alongX = x - normalZ * offset;
                const alongZ = z + normalX * offset;
                if (terrainBorder.shareOf("wall", alongX, alongZ) !== 1) return false;
                const frontX = alongX - normalX * BOULDER_FACE.bulge;
                const frontZ = alongZ - normalZ * BOULDER_FACE.bulge;
                return (
                    landMap.sampleAt(frontX, frontZ, frontSample).footprintDistance >=
                    terrainBorder.fenceReachAt(frontX, frontZ)
                );
            });
        const sample = createGridSample();
        const angleCount = Math.ceil(
            (FULL_TURN * (landMap.span / 2)) / SCENE_LAYOUT.edgeBlockerSpacing
        );
        const sites: ISceneSite[] = [];

        for (let step = 0; step < angleCount; step += 1) {
            const angle = (step / angleCount) * FULL_TURN;
            const directionX = Math.cos(angle);
            const directionZ = Math.sin(angle);
            const contour = SceneSlot.contourAt(
                input,
                directionX,
                directionZ,
                fenceReachAt,
                sample,
                BORDER_WALL.contourRefinements
            );
            if (!contour) continue;
            const [x, z] = contour;
            if (
                [sites.at(-1), sites[0]].some(
                    (neighbour) =>
                        neighbour &&
                        Math.hypot(neighbour.centerX - x, neighbour.centerZ - z) <
                            BORDER_WALL.contourSpacing
                ) ||
                !SceneSlot.isDryAt(sample, x, z, pieceSize.reach, waterCourses) ||
                edgeOpenings.some((opening) => opening.distanceOutsideFrame(x, z) < pieceSize.reach)
            )
                continue;
            const [normalX, normalZ] = BorderWallSlot.outwardNormalAt(
                landMap,
                x,
                z,
                directionX,
                directionZ,
                frontSample
            );
            if (!isWholeWall(x, z, normalX, normalZ)) continue;
            const baseElevation = sample.elevation;
            const remaining =
                wallProfile.profileHeight -
                terrainBorder.elevationOffsetAt(x, z, sample.footprintDistance);
            sites.push({
                ...SceneSlot.anchoredSite(
                    this.kind,
                    x,
                    z,
                    yawFromDirection(-normalX, -normalZ),
                    SceneSlot.nearestRegionId(input, x, z)
                ),
                halfWidth: segmentHalfLength,
                halfDepth: BOULDER_FACE.bulge,
                baseElevation,
                topElevation: baseElevation + Math.max(remaining, 0),
            });
        }
        const courseBudget = BorderWallSlot.courseBudgetOf(sites.length, lookTier);
        return sites.map((site) => ({
            ...site,
            topElevation: Math.min(
                site.topElevation ?? 0,
                (site.baseElevation ?? 0) + courseBudget * BORDER_WALL.courseHeight[1]
            ),
        }));
    }

    private static courseBudgetOf(siteCount: number, lookTier: LookTier): number {
        const { instances } = LOOK_BUDGETS.wall[lookTier];
        const boulderWidth =
            valueInRange(BORDER_WALL.courseHeight, 0.5) *
            valueInRange(BOULDER_FACE.widthShare, 0.5) *
            BOULDER_FACE.spacingShare;
        const boulderPerCourse = Math.ceil((BOULDER_FACE.segmentHalfLength * 2) / boulderWidth);
        return Math.max(1, Math.floor(instances / Math.max(siteCount, 1) / boulderPerCourse));
    }

    private static outwardNormalAt(
        landMap: LandMap,
        x: number,
        z: number,
        fallbackX: number,
        fallbackZ: number,
        sample: IGridSample
    ): Vector2Tuple {
        const step = landMap.cellSize;
        const slopeX =
            landMap.sampleAt(x + step, z, sample).footprintDistance -
            landMap.sampleAt(x - step, z, sample).footprintDistance;
        const slopeZ =
            landMap.sampleAt(x, z + step, sample).footprintDistance -
            landMap.sampleAt(x, z - step, sample).footprintDistance;
        const length = Math.hypot(slopeX, slopeZ);
        return length > 0 ? [slopeX / length, slopeZ / length] : [fallbackX, fallbackZ];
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
    protected static courseYawAt(course: IWaterCourse, index: number): number {
        const points = course.points;
        const from = points[Math.max(index - 1, 0)];
        const to = points[Math.min(index + 1, points.length - 1)];
        return from && to ? yawFromDirection(to.x - from.x, to.z - from.z) : 0;
    }
}

class SpringSlot extends WaterSlot {
    readonly kind = "spring";

    findSites({ waterCourses }: ISlotInput): ISceneSite[] {
        return waterCourses.flatMap((course) => {
            const source = course.points[0];
            if (!course.flows || !source || course.points.length < 2) return [];
            const site = SceneSlot.anchoredSite(
                this.kind,
                source.x,
                source.z,
                WaterSlot.courseYawAt(course, 0)
            );
            return [{ ...site, halfWidth: source.halfWidth, halfDepth: source.halfWidth }];
        });
    }
}

class OutflowSlot extends WaterSlot {
    readonly kind = "outflow";

    findSites({ waterCourses }: ISlotInput): ISceneSite[] {
        return waterCourses.flatMap((course) => {
            const lastIndex = course.points.length - 1;
            const mouth = course.points[lastIndex];
            if (!course.flows || !mouth || lastIndex < 1) return [];
            const site = SceneSlot.anchoredSite(
                this.kind,
                mouth.x,
                mouth.z,
                WaterSlot.courseYawAt(course, lastIndex)
            );
            return [{ ...site, halfWidth: mouth.halfWidth, halfDepth: mouth.halfWidth }];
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
                const site = SceneSlot.anchoredSite(
                    this.kind,
                    ford.x,
                    ford.z,
                    WaterSlot.courseYawAt(course, index)
                );
                return [{ ...site, halfWidth: ford.halfWidth, halfDepth: ford.halfWidth }];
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
            const site = SceneSlot.anchoredSite(this.kind, centre.x, centre.z, 0);
            return [{ ...site, halfWidth: centre.halfWidth, halfDepth: centre.halfWidth }];
        });
    }
}

class WaterfallSlot extends WaterSlot {
    readonly kind = "waterfall";

    findSites({ waterCourses }: ISlotInput): ISceneSite[] {
        let tallest: { course: IWaterCourse; index: number; drop: number } | null = null;
        for (const course of waterCourses)
            for (const index of course.falls) {
                const upper = course.points[index];
                const lower = course.points[index + 1];
                if (!upper || !lower) continue;
                const drop = upper.waterlineElevation - lower.waterlineElevation;
                if (!tallest || drop > tallest.drop) tallest = { course, index: index + 1, drop };
            }
        if (!tallest) return [];

        const foot = tallest.course.points[tallest.index];
        if (!foot) return [];
        const site = SceneSlot.anchoredSite(
            this.kind,
            foot.x,
            foot.z,
            WaterSlot.courseYawAt(tallest.course, tallest.index)
        );
        return [{ ...site, halfWidth: foot.halfWidth, halfDepth: foot.halfWidth }];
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
                sites.push({
                    slot: this.kind,
                    centerX,
                    centerZ,
                    halfWidth: length / 2 + band.halfDepth,
                    halfDepth: band.halfDepth,
                    yaw: band.yaw,
                    regionId: SceneSlot.nearestRegionId(input, centerX, centerZ),
                    isAnchored: true,
                    baseElevation: null,
                    topElevation: null,
                });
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

    findSites({ linkPaths, stamps, chapter }: ISlotInput): ISceneSite[] {
        const banksByCorridor = new Map<number, IClaimStamp[]>();
        for (const relief of stamps) {
            if (relief.role !== "corridorBank" || relief.linkIndex === null) continue;
            const banks = banksByCorridor.get(relief.linkIndex);
            if (banks) banks.push(relief);
            else banksByCorridor.set(relief.linkIndex, [relief]);
        }
        return linkPaths.flatMap((corridor, linkIndex): ISceneSite[] => {
            const rise = corridor.toElevation - corridor.fromElevation;
            if (corridor.climbStyle !== CorridorClimbStyle.Passage || rise === 0) return [];
            const upperRegionId = upperRegionIdOf(corridor);
            if ((upperRegionId === chapter.bossRegionId) !== this.leadsToBoss) return [];

            const { alongX, alongZ, acrossX, acrossZ } = segmentFrame(
                corridor.fromX,
                corridor.fromZ,
                corridor.toX,
                corridor.toZ
            );
            const { centre, halfRun } = stairsSpan(corridor);
            const downhill = rise > 0 ? -1 : 1;
            const centerX = corridor.fromX + alongX * centre;
            const centerZ = corridor.fromZ + alongZ * centre;
            let halfWidth = corridor.halfWidth;
            for (const bank of banksByCorridor.get(linkIndex) ?? []) {
                const bankReach =
                    Math.abs(
                        (bank.centerX - centerX) * acrossX + (bank.centerZ - centerZ) * acrossZ
                    ) + bank.halfWidth;
                halfWidth = Math.max(halfWidth, bankReach);
            }
            return [
                {
                    slot: this.kind,
                    centerX,
                    centerZ,
                    halfWidth,
                    halfDepth: halfRun,
                    yaw: yawFromDirection(alongX * downhill, alongZ * downhill),
                    regionId: upperRegionId,
                    isAnchored: true,
                    baseElevation: Math.min(corridor.fromElevation, corridor.toElevation),
                    topElevation: Math.max(corridor.fromElevation, corridor.toElevation),
                },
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

    findSites({ linkPaths, stamps, landMap }: ISlotInput): ISceneSite[] {
        const apron = metresToUnits(GATE_RULES.apronMetres);
        const openingByLink = new Map(
            stamps
                .filter(({ role }) => role === "gateOpening")
                .map((relief) => [relief.linkIndex, relief])
        );
        return linkPaths.flatMap((corridor, linkIndex): ISceneSite[] => {
            const regionId = corridor.gateRegionId;
            if (corridor.climbStyle !== this.climbStyle || !regionId) return [];
            const opening = openingByLink.get(linkIndex);
            if (opening)
                return [
                    {
                        slot: this.kind,
                        centerX: opening.centerX,
                        centerZ: opening.centerZ,
                        halfWidth: cutOpeningHalfWidth(opening.halfWidth, landMap.cellSize),
                        halfDepth: opening.halfDepth + apron,
                        yaw: opening.yaw,
                        regionId,
                        isAnchored: true,
                        baseElevation: landMap.surfaceElevationAt(opening.centerX, opening.centerZ),
                        topElevation: opening.elevation,
                    },
                ];
            const { x, z, alongX, alongZ } = laneCrossingOf(corridor);
            const outward = regionId === corridor.fromRegionId ? -1 : 1;
            const base = landMap.surfaceElevationAt(x, z);
            return [
                {
                    slot: this.kind,
                    centerX: x,
                    centerZ: z,
                    halfWidth: bandLaneHalfWidthOf(corridor, landMap.cellSize),
                    halfDepth: metresToUnits(GATE_RULES.depthMetres) / 2 + apron,
                    yaw: yawFromDirection(alongX * outward, alongZ * outward),
                    regionId,
                    isAnchored: true,
                    baseElevation: base,
                    topElevation: base + BLOCKER_RISE,
                },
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
            const corridor = stamp.linkIndex === null ? undefined : linkPaths[stamp.linkIndex];
            const jump = shapes.find((shape) => shape.kind === "jump");
            const walk = shapes.find((shape) => shape.kind === "walk");
            if (!jump || !walk || corridor?.traversalKind !== this.kind) return [];
            const forward = corridor.gateRegionId === corridor.fromRegionId ? 0 : Math.PI;
            return [
                {
                    slot: this.kind,
                    centerX: walk.centerX,
                    centerZ: walk.centerZ,
                    halfWidth: jump.halfWidth,
                    halfDepth: walk.halfDepth,
                    yaw: walk.yaw + forward,
                    regionId: corridor.gateRegionId,
                    isAnchored: true,
                    baseElevation: walk.top,
                    topElevation: walk.top,
                },
            ];
        });
    }
}

class GapRimSlot extends SceneSlot {
    readonly kind = "gapRim";

    findSites({ linkPaths, rules, landMap }: ISlotInput): ISceneSite[] {
        return rules.flatMap(({ stamp, shapes }, featureIndex): ISceneSite[] => {
            const corridor = stamp.linkIndex === null ? undefined : linkPaths[stamp.linkIndex];
            const jump = shapes.find((shape) => shape.kind === "jump");
            const walk = shapes.find((shape) => shape.kind === "walk");
            if (!jump || !walk || !corridor || stamp.role !== "crossingGap") return [];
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
                        const probeAcross = Math.max(-probeLimit, Math.min(probeLimit, across));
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
                                {
                                    ...SceneSlot.anchoredSite(
                                        this.kind,
                                        x,
                                        z,
                                        jump.yaw + (rimSide > 0 ? Math.PI : 0),
                                        corridor.gateRegionId
                                    ),
                                    featureIndex,
                                },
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

        type RankedSite = { x: number; z: number; cliff: number; scanIndex: number };
        const heap: RankedSite[] = [];
        const isWorse = (first: RankedSite, second: RankedSite) =>
            first.cliff < second.cliff ||
            (first.cliff === second.cliff && first.scanIndex > second.scanIndex);
        let scanIndex = 0;

        for (let row = 0; row < landMap.pointsPerSide; row += stride) {
            for (let column = 0; column < landMap.pointsPerSide; column += stride) {
                if (!landMap.hasGroundAtPoint(row * landMap.pointsPerSide + column)) continue;
                const x = landMap.originX + column * landMap.cellSize;
                const z = landMap.originZ + row * landMap.cellSize;
                const cliff = landMap.cliffAt(x, z);
                if (!this.matches(cliff)) continue;
                if (edgeOpenings.some((opening) => opening.distanceOutsideFrame(x, z) <= 0))
                    continue;

                const candidate: RankedSite = { x, z, cliff, scanIndex: scanIndex++ };
                if (heap.length < limit) {
                    heap.push(candidate);
                    let index = heap.length - 1;
                    while (index > 0) {
                        const parent = Math.floor((index - 1) / 2);
                        if (!isWorse(heap[index], heap[parent])) break;
                        [heap[index], heap[parent]] = [heap[parent], heap[index]];
                        index = parent;
                    }
                } else if (isWorse(heap[0], candidate)) {
                    heap[0] = candidate;
                    let index = 0;
                    while (true) {
                        const left = index * 2 + 1;
                        if (left >= heap.length) break;
                        const right = left + 1;
                        let worst = left;
                        if (right < heap.length && isWorse(heap[right], heap[left])) worst = right;
                        if (!isWorse(heap[worst], heap[index])) break;
                        [heap[index], heap[worst]] = [heap[worst], heap[index]];
                        index = worst;
                    }
                }
            }
        }

        return heap
            .sort(
                (first, second) => second.cliff - first.cliff || first.scanIndex - second.scanIndex
            )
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
            for (const segment of segments) {
                const reach = frameReach + boxReach(segment.halfWidth, segment.halfDepth);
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
        reach.segments.push(
            boxFrameOf(
                {
                    centerX: (x + next.x) / 2,
                    centerZ: (z + next.z) / 2,
                    halfWidth: Math.hypot(next.x - x, next.z - z) / 2,
                    halfDepth: Math.max(halfWidth, next.halfWidth),
                },
                boxYawAlong(next.x - x, next.z - z)
            )
        );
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
    chapter: Pick<ChapterResponse, "regions" | "pathways">,
    concepts: readonly IConcept[],
    seed: number,
    fit?: IConceptFit
): Map<string, IConcept> {
    const nextRandom = createSeededRandom(seed);
    const assigned = new Map<string, IConcept>();
    const uses = new Map<IConcept, number>();
    const linksByRegion = linksByRegionOf(chapter.pathways);

    const candidatesByPurpose = new Map<
        RegionPurpose,
        { purposeSlots: SceneSlot[]; candidates: IConcept[] }
    >();
    const regions = chapter.regions
        .map((region) => {
            let purpose = candidatesByPurpose.get(region.purpose);
            if (!purpose) {
                const purposeSlots = SCENE_SLOTS.filter((slot) =>
                    slot.purposes.includes(region.purpose)
                );
                purpose = {
                    purposeSlots,
                    candidates: concepts.filter((concept) =>
                        purposeSlots.some((slot) => (concept.scenes[slot.kind]?.length ?? 0) > 0)
                    ),
                };
                candidatesByPurpose.set(region.purpose, purpose);
            }
            const floor = fit?.floorByRegionId.get(region.regionId);
            if (!fit || !floor) return { region, candidates: purpose.candidates };
            const { halfWidth, halfDepth } = SceneSlot.insetFloorBox(floor);
            const roomHalf = Math.min(halfWidth, halfDepth);
            const cameraRoom = fit.openRoomByRegionId.get(region.regionId)?.cameraRoom ?? 0;
            const fitting = purpose.candidates.filter((concept) =>
                purpose.purposeSlots.some((slot) =>
                    concept.scenes[slot.kind]?.some((recipe) =>
                        recipeFitsRoom(recipe, fit.reachOf(recipe), roomHalf, cameraRoom)
                    )
                )
            );
            return { region, candidates: fitting.length > 0 ? fitting : purpose.candidates };
        })
        .sort((first, second) => first.candidates.length - second.candidates.length);

    for (const { region, candidates } of regions) {
        const neighbours = new Set<IConcept | undefined>();
        for (const id of linksByRegion.get(region.regionId) ?? []) neighbours.add(assigned.get(id));
        const unshared = candidates.filter((concept) => !neighbours.has(concept));
        const open = unshared.length > 0 ? unshared : candidates;
        let fewestUses = Infinity;
        for (const concept of open) fewestUses = Math.min(fewestUses, uses.get(concept) ?? 0);
        const freshest = open.filter((concept) => (uses.get(concept) ?? 0) === fewestUses);
        const pick = freshest[Math.floor(nextRandom() * freshest.length)];
        if (!pick) continue;
        assigned.set(region.regionId, pick);
        uses.set(pick, (uses.get(pick) ?? 0) + 1);
    }

    return assigned;
}

function linksByRegionOf(pathways: readonly IPlannedLink[]): Map<string, string[]> {
    const linksByRegion = new Map<string, string[]>();
    const addLink = (from: string, to: string) => {
        const links = linksByRegion.get(from);
        if (links) links.push(to);
        else linksByRegion.set(from, [to]);
    };
    for (const { fromRegionId, toRegionId } of pathways) {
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
    return arenaRegionIds.flatMap((regionId) => {
        const floor = floorByRegionId.get(regionId);
        if (!floor) return [];
        const { centerX, centerZ } = floor;
        const towardEntrance = directionToLinkedRegion(chapter, positionOf, regionId) ?? [-1, 0];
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

    const routeIndexOf = new Map(
        chapter.regions.map((region) => [region.regionId, region.routeIndex])
    );
    const links: string[] = [];
    for (const pathway of chapter.pathways) {
        if (pathway.fromRegionId === regionId) links.push(pathway.toRegionId);
        else if (pathway.toRegionId === regionId) links.push(pathway.fromRegionId);
    }
    return directionFromLinks(
        origin,
        links,
        routeIndexOf.get(regionId) ?? 0,
        routeIndexOf,
        positionOf
    );
}

export const SCENE_SLOTS: readonly SceneSlot[] = [
    new StampFaceSlot("massifFace", (style) => style.isMassif, true),
    new BlockerBandSlot(),
    new PurposeSlot("start", ["start"], "site"),
    new PurposeSlot("shrine", ["start", "shrine"], "scene"),
    new SettledSlot(),
    new BossArenaSlot(),
    new ArenaBandSlot(),
    new PurposeSlot("perch", FEATURE_RULES.campPurposes),
    new PurposeSlot("camp", FEATURE_RULES.campPurposes),
    new PurposeSlot("cover", FEATURE_RULES.campPurposes, null, true),
    new PurposeSlot("side", ["secretPath", "storySpot", "puzzle"]),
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
    new BorderWallSlot(),
    new GapRimSlot(),
];

import type { Vector2Tuple } from "three";
import type {
    IRegionFloor,
    ILinkPath,
    IFeatureRules,
    ILinkHill,
    IRuleShape,
    IStampRelief,
    IStairsProfile,
    IStampReliefTier,
    ISurfaceHeightProbe,
    IWaterCourse,
    LookTier,
} from "@/types/world";
import type { IThemeBorder, IThemeConfig, IThemeLandform } from "@/types/themes";
import {
    CHAPTER_FLOW,
    FLOOR_RELIEF_HEIGHTS,
    metresToUnits,
    STAMP_STYLE,
    TERRAIN,
    TERRAIN_DETAIL,
    TRAIL,
    WATER_CHANNEL,
} from "@/constants/world";
import { JUMP_CLIMB, PLAYER_REACH, STEEPEST_WALKABLE_ANGLE } from "@/constants/player";
import {
    hillElevationAt,
    hillHalfReachOf,
    stairsProfileOf,
    stairsRiseShareAt,
    stairsSpan,
} from "@/constants/realm";
import { distanceOutsideBox, CutOutline, cutShapeOf } from "@/lib/groundBoxes";
import {
    clamp,
    createSeededRandom,
    degreesToRadians,
    derivedSeed,
    easedRamp,
    lerp,
    median,
    requireAbove,
    smoothstep,
} from "@/lib/helpers";
import { edgeNoiseShare, FractalNoise } from "@/lib/noise";
import type { EdgeOpening, TerrainBorder } from "@/world/terrain/TerrainBorder";
import { isCliffCorridor } from "@/world/water/WaterCourse";
import { createChannelReading, WaterChannel } from "@/world/water/WaterChannel";
import { CorridorClimbStyle } from "@/types/world";

const STAMP_CROWN_SCALE = 1 / metresToUnits(TERRAIN.stampNoise.crownWavelengthMetres);

const WALL_EDGE_EASE = 1 / TERRAIN.stampRefinement.faceQuads;

const RELIEF_TREAD_SHARE = 0.55;

const RELIEF_MINIMUM_UPPER_RISERS = 2;

const RELIEF_RISER_STEEPENING = 0.65;

const RELIEF_RISERS_PER_STEP = 1.5;

type TerrainShape = Pick<IThemeConfig, "landform">;

interface ITerrainSample {
    elevation: number;
    carveStrength: number;
    trailDistance: number;
    nestingDepth: number;
    isCorridor: boolean;
    footprintDistance: number;
    waterDepth: number;
    pitDepth: number;
}

interface IReliefLedge {
    start: number;
    end: number;
    riserEnd: number;
    top: number;
    nextTop: number;
}

interface IReliefProfile {
    upperRun: number;
    stepRun: number;
    treadRun: number;
    stepDrop: number;
    riseDrop: number;
    dropMax: number;
    shelfTangent: number;
    firstTop: number;
    ledges: IReliefLedge[];
    floor: number;
}

interface IPreparedShaping {
    tier: IStampReliefTier;
    style: IStampRelief;
    kill: IRuleShape;
    seed: number;
    laneHalfWidth: number;
    laneKeep: number;
    laneBlend: number;
    reliefWidth: number;
    outlineIn: number;
    outlineScale: number;
    lipRun: number;
    riserWidth: number;
    profile: IReliefProfile | null;
}

export interface IPit extends IRuleShape {
    outline: CutOutline;
}

export interface IPreparedStamp {
    shaping: IPreparedShaping | null;
    centerX: number;
    centerZ: number;
    halfWidth: number;
    halfDepth: number;
    faceWidth: number;
    elevation: number;
    cosine: number;
    sine: number;
    onlyRaises: boolean;
    isPit: boolean;
    faceSide: number;
    crown: number;
    outline: CutOutline;
    edgeEase: number;
    steepRise: number;
    extentX: number;
    extentZ: number;
}

interface IPreparedLink {
    fromX: number;
    fromZ: number;
    spanX: number;
    spanZ: number;
    spanLengthSquared: number;
    spanLength: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    passageStart: number;
    passageProfile: IStairsProfile;
    halfWidth: number;
    reachHalfWidth: number;
    fromElevation: number;
    toElevation: number;
    climbStyle: CorridorClimbStyle;
    hill: ILinkHill | null;
}

interface IGroundAccumulator {
    dominantCarveWeight: number;
    weightedFloorElevation: number;
    totalCarveWeight: number;
    nearestEdgeDistance: number;
    nearestFloorElevation: number;
    nearestFeatureIsCorridor: boolean;
    influenceWeightedElevation: number;
    totalInfluenceWeight: number;
}

export class TerrainHeightField implements ISurfaceHeightProbe {
    readonly lookTier: LookTier;
    private static readonly GROUND_ACCUMULATOR_DEFAULTS: Readonly<IGroundAccumulator> = {
        dominantCarveWeight: 0,
        weightedFloorElevation: 0,
        totalCarveWeight: 0,
        nearestEdgeDistance: Infinity,
        nearestFloorElevation: TERRAIN.pathLevel,
        nearestFeatureIsCorridor: false,
        influenceWeightedElevation: 0,
        totalInfluenceWeight: 0,
    };

    private static createGroundAccumulator(): IGroundAccumulator {
        return { ...TerrainHeightField.GROUND_ACCUMULATOR_DEFAULTS };
    }

    private static resetGroundAccumulator(ground: IGroundAccumulator): IGroundAccumulator {
        const defaults = TerrainHeightField.GROUND_ACCUMULATOR_DEFAULTS;
        ground.dominantCarveWeight = defaults.dominantCarveWeight;
        ground.weightedFloorElevation = defaults.weightedFloorElevation;
        ground.totalCarveWeight = defaults.totalCarveWeight;
        ground.nearestEdgeDistance = defaults.nearestEdgeDistance;
        ground.nearestFloorElevation = defaults.nearestFloorElevation;
        ground.nearestFeatureIsCorridor = defaults.nearestFeatureIsCorridor;
        ground.influenceWeightedElevation = defaults.influenceWeightedElevation;
        ground.totalInfluenceWeight = defaults.totalInfluenceWeight;
        return ground;
    }

    private static accumulateFeature(
        ground: IGroundAccumulator,
        featureElevation: number,
        edgeDistance: number,
        isCorridor: boolean,
        floorBlendRadius: number
    ): number {
        if (edgeDistance < ground.nearestEdgeDistance) {
            ground.nearestEdgeDistance = edgeDistance;
            ground.nearestFloorElevation = featureElevation;
            ground.nearestFeatureIsCorridor = isCorridor;
        }

        const influenceWeight = 1 - smoothstep(0, floorBlendRadius, edgeDistance);
        ground.influenceWeightedElevation += featureElevation * influenceWeight;
        ground.totalInfluenceWeight += influenceWeight;

        const carveWeight = 1 - smoothstep(0, TERRAIN.bankWidth, edgeDistance);
        if (carveWeight <= 0) return 0;

        ground.weightedFloorElevation += featureElevation * carveWeight;
        ground.totalCarveWeight += carveWeight;

        return carveWeight;
    }

    private static measureNeighbourSpacing(
        regionFloors: IRegionFloor[],
        minimumOpennessRatio: number
    ): number {
        let smallestRegionSpan = Infinity;

        for (let regionIndex = 0; regionIndex < regionFloors.length; regionIndex += 1) {
            const region = regionFloors[regionIndex];
            smallestRegionSpan = Math.min(
                smallestRegionSpan,
                region.halfWidth * 2,
                region.halfDepth * 2
            );
        }

        if (!Number.isFinite(smallestRegionSpan)) return TERRAIN.bankWidth;

        const gapsToNearestNeighbour: number[] = [];
        const regionCount = regionFloors.length;

        for (let regionIndex = 0; regionIndex < regionCount; regionIndex += 1) {
            const region = regionFloors[regionIndex];
            let nearestGapSquared = Infinity;

            for (let otherIndex = 0; otherIndex < regionCount; otherIndex += 1) {
                const other = regionFloors[otherIndex];
                if (other === region) continue;
                const centreGapX = Math.abs(other.centerX - region.centerX);
                const centreGapZ = Math.abs(other.centerZ - region.centerZ);
                const edgeGapX = Math.max(centreGapX - region.halfWidth - other.halfWidth, 0);
                const edgeGapZ = Math.max(centreGapZ - region.halfDepth - other.halfDepth, 0);
                const gapSquared = edgeGapX * edgeGapX + edgeGapZ * edgeGapZ;

                if (gapSquared < nearestGapSquared) nearestGapSquared = gapSquared;
            }

            if (Number.isFinite(nearestGapSquared))
                gapsToNearestNeighbour.push(Math.sqrt(nearestGapSquared));
        }

        if (gapsToNearestNeighbour.length === 0) return smallestRegionSpan * minimumOpennessRatio;

        return Math.max(median(gapsToNearestNeighbour), smallestRegionSpan * minimumOpennessRatio);
    }

    private static prepareLink(path: ILinkPath): IPreparedLink {
        const spanX = path.toX - path.fromX;
        const spanZ = path.toZ - path.fromZ;
        const spanLengthSquared = spanX * spanX + spanZ * spanZ;
        const spanLength = Math.sqrt(spanLengthSquared);
        const passage = stairsSpan(path);

        return {
            fromX: path.fromX,
            fromZ: path.fromZ,
            spanX,
            spanZ,
            spanLengthSquared,
            spanLength,
            minX: Math.min(path.fromX, path.toX),
            maxX: Math.max(path.fromX, path.toX),
            minZ: Math.min(path.fromZ, path.toZ),
            maxZ: Math.max(path.fromZ, path.toZ),
            passageStart: passage.centre - passage.halfRun,
            passageProfile: stairsProfileOf(
                path.toElevation - path.fromElevation,
                passage.halfRun * 2
            ),
            halfWidth: path.halfWidth,
            reachHalfWidth: path.hill
                ? Math.max(path.halfWidth, hillHalfReachOf(path.hill))
                : path.halfWidth,
            fromElevation: path.fromElevation,
            toElevation: path.toElevation,
            climbStyle: path.climbStyle,
            hill: path.hill,
        };
    }

    private static linkElevationAt(corridor: IPreparedLink, travelRatio: number): number {
        if (corridor.fromElevation === corridor.toElevation) return corridor.fromElevation;

        if (corridor.climbStyle !== CorridorClimbStyle.Passage)
            return lerp(corridor.fromElevation, corridor.toElevation, travelRatio);

        return lerp(
            corridor.fromElevation,
            corridor.toElevation,
            stairsRiseShareAt(
                corridor.passageProfile,
                travelRatio * corridor.spanLength - corridor.passageStart
            )
        );
    }

    private static corridorTravelRatioAt(x: number, z: number, corridor: IPreparedLink): number {
        if (corridor.spanLengthSquared === 0) return 0;

        return clamp(
            ((x - corridor.fromX) * corridor.spanX + (z - corridor.fromZ) * corridor.spanZ) /
                corridor.spanLengthSquared,
            0,
            1
        );
    }

    private static distanceToCorridorCentreAt(
        x: number,
        z: number,
        corridor: IPreparedLink,
        travelRatio: number
    ): number {
        const gapX = x - corridor.fromX - corridor.spanX * travelRatio;
        const gapZ = z - corridor.fromZ - corridor.spanZ * travelRatio;

        return Math.sqrt(gapX * gapX + gapZ * gapZ);
    }

    readonly border: IThemeBorder;
    readonly profileWidth: number;
    readonly crestWidth: number;
    readonly outerReach: number;
    readonly edgeOpenings: readonly EdgeOpening[];
    private readonly landform: IThemeLandform;
    private readonly floorReliefHeight: number;
    private readonly regionFloors: IRegionFloor[];
    private readonly preparedLinks: IPreparedLink[];
    private readonly cliffCorridors: IPreparedLink[];
    readonly preparedStamps: readonly IPreparedStamp[];
    readonly pits: readonly IPit[];
    private readonly waterChannel: WaterChannel | null;
    private readonly undulationNoise: FractalNoise;
    private readonly trailEdgeNoise: FractalNoise;
    private readonly elevationRampDistance: number;
    private readonly scratchSample = createTerrainSample();
    private readonly scratchGround = TerrainHeightField.createGroundAccumulator();
    private readonly scratchChannelReading = createChannelReading();

    constructor(
        regionFloors: IRegionFloor[],
        linkPaths: ILinkPath[],
        rules: readonly IFeatureRules[],
        waterCourses: IWaterCourse[] | null,
        { landform }: TerrainShape,
        readonly terrainBorder: TerrainBorder,
        seed: number,
        lookTier: LookTier
    ) {
        this.lookTier = lookTier;
        this.landform = landform;
        this.floorReliefHeight = FLOOR_RELIEF_HEIGHTS[landform.floorRelief];
        this.border = terrainBorder.themeBorder;
        this.profileWidth = terrainBorder.profileWidth;
        this.crestWidth = terrainBorder.crestWidth;
        this.outerReach = terrainBorder.outerReach;
        this.edgeOpenings = terrainBorder.openings;
        this.regionFloors = regionFloors;
        this.preparedLinks = linkPaths.map(TerrainHeightField.prepareLink);
        this.cliffCorridors = this.preparedLinks.filter(isCliffCorridor);
        const preparedStamps: IPreparedStamp[] = [];
        this.trailEdgeNoise = new FractalNoise(seed + 11);
        const pits: IPit[] = [];

        for (let reliefIndex = 0; reliefIndex < rules.length; reliefIndex += 1) {
            const reliefRules = rules[reliefIndex];
            const { stamp: relief, shapes } = reliefRules;
            const style = STAMP_STYLE[relief.role];
            if (style.isShapeless) continue;

            const cosine = Math.cos(relief.yaw);
            const sine = Math.sin(relief.yaw);
            const crown = metresToUnits(style.crownMetres);
            let kill: IRuleShape | null = null;
            let laneHalfWidth = 0;
            for (const shape of shapes) {
                if (shape.kind === "walk") laneHalfWidth = shape.halfWidth;
                if (shape.kind !== "kill") continue;
                kill = shape;
            }
            const reliefStyle = style.relief;
            const { growth, cornerRadius, outerReach } = cutShapeOf(
                relief.role,
                relief.halfWidth,
                relief.halfDepth
            );
            const laneKeep = reliefStyle ? metresToUnits(reliefStyle.laneKeepMetres) : 0;
            const outline = new CutOutline(
                {
                    centerX: relief.centerX,
                    centerZ: relief.centerZ,
                    cosine,
                    sine,
                    halfWidth: relief.halfWidth,
                    halfDepth: relief.halfDepth,
                    cornerRadius,
                    growth,
                    laneEdge: laneHalfWidth,
                    laneBlend:
                        laneHalfWidth > 0 ? growth * TERRAIN.stampNoise.laneBlendPerGrowth : 0,
                },
                this.trailEdgeNoise,
                style.growthMetres !== 0 ? 1 / metresToUnits(style.growthWavelengthMetres) : 0
            );
            if (kill) pits.push({ ...kill, outline });
            const maxHalfWidth = relief.halfWidth + outerReach;
            const maxHalfDepth = relief.halfDepth + outerReach;
            const tier = reliefStyle?.tiers[lookTier];
            const shaping: IPreparedShaping | null =
                reliefStyle && tier && kill
                    ? {
                          tier,
                          style: reliefStyle,
                          kill,
                          seed: derivedSeed(reliefRules.seed, "relief"),
                          laneHalfWidth,
                          laneKeep,
                          laneBlend: metresToUnits(reliefStyle.laneBlendMetres),
                          reliefWidth: metresToUnits(tier.reliefWidthMetres),
                          outlineIn: metresToUnits(tier.outlineInMetres),
                          outlineScale: 1 / metresToUnits(tier.outlineWavelengthMetres),
                          lipRun: metresToUnits(tier.lipMetres),
                          riserWidth: metresToUnits(TERRAIN.stampRefinement.cellMetres[lookTier]),
                          profile: null,
                      }
                    : null;

            preparedStamps.push({
                shaping,
                centerX: relief.centerX,
                centerZ: relief.centerZ,
                halfWidth: relief.halfWidth,
                halfDepth: relief.halfDepth,
                faceWidth: relief.faceWidth,
                elevation: relief.elevation,
                cosine,
                sine,
                onlyRaises: style.onlyRaises,
                isPit: kill !== null,
                faceSide: relief.faceSide,
                outline,
                crown,
                edgeEase: style.profile === "wall" ? WALL_EDGE_EASE : 0,
                steepRise: relief.faceWidth * PLAYER_REACH.slope,
                extentX:
                    Math.abs(cosine) * maxHalfWidth +
                    Math.abs(sine) * maxHalfDepth +
                    relief.faceWidth,
                extentZ:
                    Math.abs(sine) * maxHalfWidth +
                    Math.abs(cosine) * maxHalfDepth +
                    relief.faceWidth,
            });
        }
        this.preparedStamps = preparedStamps;
        this.pits = pits;
        this.waterChannel = waterCourses ? WaterChannel.from(waterCourses) : null;
        this.undulationNoise = new FractalNoise(seed);
        this.elevationRampDistance =
            TerrainHeightField.measureNeighbourSpacing(
                regionFloors,
                landform.minimumOpennessRatio
            ) * landform.openGroundRampRatio;
    }

    sampleInto(localX: number, localZ: number, sample: ITerrainSample): ITerrainSample {
        const nearestTrailCentreDistance = this.accumulateFeatures(localX, localZ, sample);
        sample.trailDistance = clamp(
            nearestTrailCentreDistance + this.trailEdgeWobbleAt(localX, localZ),
            0,
            TRAIL.distanceLimit
        );
        this.applyGroundElevationTo(sample, localX, localZ);

        return sample;
    }

    elevationAt(localX: number, localZ: number): number {
        const sample = this.scratchSample;
        this.accumulateFeatures(localX, localZ, sample);
        this.applyGroundElevationTo(sample, localX, localZ);
        return sample.elevation;
    }

    footprintDistanceAt(localX: number, localZ: number): number {
        this.accumulateFeatures(localX, localZ, this.scratchSample);
        return this.scratchSample.footprintDistance;
    }

    private accumulateFeatures(localX: number, localZ: number, sample: ITerrainSample): number {
        const ground = TerrainHeightField.resetGroundAccumulator(this.scratchGround);
        const floorBlendRadius = this.landform.floorBlendRadius;
        const bankWidth = TERRAIN.bankWidth;

        sample.nestingDepth = 0;
        sample.isCorridor = false;

        let nearestTrailCentreDistance = Infinity;

        const regions = this.regionFloors;
        for (let regionIndex = 0; regionIndex < regions.length; regionIndex += 1) {
            const region = regions[regionIndex];
            const gapX = Math.max(Math.abs(localX - region.centerX) - region.halfWidth, 0);
            const gapZ = Math.max(Math.abs(localZ - region.centerZ) - region.halfDepth, 0);
            const lowerBound = Math.max(gapX, gapZ);

            if (
                lowerBound >= ground.nearestEdgeDistance &&
                lowerBound >= floorBlendRadius &&
                lowerBound >= bankWidth
            )
                continue;

            const edgeDistance = distanceOutsideBox(
                localX,
                localZ,
                region.centerX,
                region.centerZ,
                region.halfWidth,
                region.halfDepth
            );
            const carveWeight = TerrainHeightField.accumulateFeature(
                ground,
                region.floorElevation,
                edgeDistance,
                false,
                floorBlendRadius
            );

            if (carveWeight > ground.dominantCarveWeight) {
                ground.dominantCarveWeight = carveWeight;
                sample.nestingDepth = region.nestingDepth;
                sample.isCorridor = false;
            }
        }

        const corridors = this.preparedLinks;
        for (let linkIndex = 0; linkIndex < corridors.length; linkIndex += 1) {
            const corridor = corridors[linkIndex];
            const gapX =
                localX < corridor.minX
                    ? corridor.minX - localX
                    : localX > corridor.maxX
                      ? localX - corridor.maxX
                      : 0;
            const gapZ =
                localZ < corridor.minZ
                    ? corridor.minZ - localZ
                    : localZ > corridor.maxZ
                      ? localZ - corridor.maxZ
                      : 0;
            const lowerBound = Math.max(gapX, gapZ);
            const minimumEdgeDistance = Math.max(lowerBound - corridor.reachHalfWidth, 0);
            const canImproveTrail = lowerBound < nearestTrailCentreDistance;
            const canAffectGround =
                minimumEdgeDistance < ground.nearestEdgeDistance ||
                minimumEdgeDistance < floorBlendRadius ||
                minimumEdgeDistance < bankWidth;

            if (!canImproveTrail && !canAffectGround) continue;

            const travelRatio = TerrainHeightField.corridorTravelRatioAt(localX, localZ, corridor);
            const centreDistance = TerrainHeightField.distanceToCorridorCentreAt(
                localX,
                localZ,
                corridor,
                travelRatio
            );

            if (centreDistance < nearestTrailCentreDistance)
                nearestTrailCentreDistance = centreDistance;

            const plainElevation = TerrainHeightField.linkElevationAt(corridor, travelRatio);
            let linkElevation = plainElevation;
            let halfWidth = corridor.halfWidth;
            const { hill } = corridor;
            if (hill !== null) {
                const hillElevation = hillElevationAt(hill, travelRatio * corridor.spanLength);
                const share = Math.min((hillElevation - plainElevation) / hill.rise, 1);
                if (share > 0) {
                    linkElevation = hillElevation;
                    halfWidth = Math.max(
                        halfWidth,
                        hill.halfWidth *
                            share *
                            (1 +
                                TERRAIN.reliefWidthSpread *
                                    edgeNoiseShare(
                                        this.trailEdgeNoise.sampleEdge(
                                            localX,
                                            localZ,
                                            TRAIL.edgeWobbleScale
                                        )
                                    ))
                    );
                }
            }

            const carveWeight = TerrainHeightField.accumulateFeature(
                ground,
                linkElevation - TERRAIN.linkDrop,
                Math.max(centreDistance - halfWidth, 0),
                true,
                floorBlendRadius
            );

            if (carveWeight > ground.dominantCarveWeight) {
                ground.dominantCarveWeight = carveWeight;
                sample.isCorridor = true;
            }
        }

        sample.carveStrength = ground.dominantCarveWeight;
        sample.footprintDistance = ground.nearestEdgeDistance;
        return nearestTrailCentreDistance;
    }

    private applyGroundElevationTo(sample: ITerrainSample, localX: number, localZ: number): void {
        const ground = this.scratchGround;
        this.applyWaterChannelTo(
            sample,
            localX,
            localZ,
            this.applyStampsTo(
                localX,
                localZ,
                this.resolveElevationAt(localX, localZ, ground) +
                    this.terrainBorder.elevationOffsetAt(
                        localX,
                        localZ,
                        ground.nearestEdgeDistance
                    ),
                sample
            )
        );
    }

    private applyWaterChannelTo(
        sample: ITerrainSample,
        localX: number,
        localZ: number,
        groundElevation: number
    ): void {
        sample.elevation = groundElevation;
        sample.waterDepth = WATER_CHANNEL.dryDepth;

        const channel = this.waterChannel;
        if (!channel) return;

        const reading = channel.readInto(localX, localZ, this.scratchChannelReading);
        if (reading.bankBlend <= 0) return;
        const bankBlend =
            reading.bankBlend * (1 - smoothstep(0, WATER_CHANNEL.bedDepth, sample.pitDepth));
        if (bankBlend <= 0 || this.isCliffCorridorAt(localX, localZ)) return;

        const bedElevation =
            reading.waterlineElevation - WATER_CHANNEL.bedDepth * reading.bedProfile;

        sample.elevation = lerp(groundElevation, bedElevation, bankBlend);
        sample.waterDepth = Math.max(
            reading.waterlineElevation - sample.elevation,
            WATER_CHANNEL.dryDepth
        );
    }

    private isCliffCorridorAt(localX: number, localZ: number): boolean {
        const corridors = this.cliffCorridors;
        const clearance = TERRAIN.waterCliffClearance;

        for (let linkIndex = 0; linkIndex < corridors.length; linkIndex += 1) {
            const corridor = corridors[linkIndex];
            const reach = corridor.halfWidth + clearance;
            if (
                localX < corridor.minX - reach ||
                localX > corridor.maxX + reach ||
                localZ < corridor.minZ - reach ||
                localZ > corridor.maxZ + reach
            )
                continue;

            const travelRatio = TerrainHeightField.corridorTravelRatioAt(localX, localZ, corridor);
            if (
                TerrainHeightField.distanceToCorridorCentreAt(
                    localX,
                    localZ,
                    corridor,
                    travelRatio
                ) < reach
            )
                return true;
        }
        return false;
    }

    private resolveElevationAt(localX: number, localZ: number, ground: IGroundAccumulator): number {
        if (ground.totalCarveWeight <= 0) return this.openGroundElevationAt(localX, localZ, ground);

        const carvedFloorElevation =
            ground.weightedFloorElevation / ground.totalCarveWeight +
            this.floorUndulationAt(localX, localZ) * ground.dominantCarveWeight;

        if (ground.dominantCarveWeight >= 1) return carvedFloorElevation;

        return lerp(
            this.openGroundElevationAt(localX, localZ, ground),
            carvedFloorElevation,
            ground.dominantCarveWeight
        );
    }

    private applyStampsTo(
        localX: number,
        localZ: number,
        groundElevation: number,
        sample: ITerrainSample
    ): number {
        let elevation = groundElevation;
        let pitDepth = 0;
        let crownNoise: number | null = null;
        let edgeNoise = 0;
        let edgeNoiseScale = -1;
        const stamps = this.preparedStamps;

        for (let reliefIndex = 0; reliefIndex < stamps.length; reliefIndex += 1) {
            const relief = stamps[reliefIndex];
            const offsetX = localX - relief.centerX;
            const offsetZ = localZ - relief.centerZ;
            if (
                offsetX < -relief.extentX ||
                offsetX > relief.extentX ||
                offsetZ < -relief.extentZ ||
                offsetZ > relief.extentZ
            )
                continue;

            const { outline } = relief;
            if (outline.growth !== 0 && outline.noiseScale !== edgeNoiseScale) {
                edgeNoiseScale = outline.noiseScale;
                edgeNoise = outline.noiseAt(localX, localZ);
            }
            const signedDistance = outline.signedDistanceAt(offsetX, offsetZ, edgeNoise);
            const distance = Math.max(signedDistance, 0);
            if (distance >= relief.faceWidth) continue;

            if (relief.crown > 0 && crownNoise === null)
                crownNoise = this.trailEdgeNoise.sampleEdge(localX, localZ, STAMP_CROWN_SCALE);
            const top = relief.elevation + relief.crown * (0.5 + 0.5 * (crownNoise ?? 0));
            const groundShare =
                relief.edgeEase === 0
                    ? smoothstep(0, relief.faceWidth, distance)
                    : easedRamp(
                          distance / relief.faceWidth,
                          Math.max(
                              relief.edgeEase,
                              1 - Math.abs(top - elevation) / relief.steepRise
                          )
                      );
            const shaped = lerp(elevation, top, 1 - groundShare);
            const reshaped =
                relief.shaping !== null
                    ? this.shapedWallAt(
                          relief,
                          relief.shaping,
                          offsetX,
                          offsetZ,
                          signedDistance,
                          elevation,
                          shaped
                      )
                    : relief.onlyRaises
                      ? Math.max(elevation, shaped)
                      : shaped;
            if (relief.isPit) pitDepth = Math.max(pitDepth, groundElevation - reshaped);
            elevation = reshaped;
        }
        sample.pitDepth = pitDepth;
        return elevation;
    }

    private shapedWallAt(
        stamp: IPreparedStamp,
        shaping: IPreparedShaping,
        offsetX: number,
        offsetZ: number,
        signedDistance: number,
        ground: number,
        today: number
    ): number {
        const { cosine, sine, halfWidth, halfDepth } = stamp;
        const across = offsetX * cosine - offsetZ * sine;
        const along = offsetX * sine + offsetZ * cosine;
        const laneEdge = shaping.laneHalfWidth + shaping.laneKeep;
        const laneFree = smoothstep(laneEdge, laneEdge + shaping.laneBlend, Math.abs(across));
        if (laneFree === 0) return today;

        let edgeAcross = clamp(across, -halfWidth, halfWidth);
        let edgeAlong = clamp(along, -halfDepth, halfDepth);
        if (signedDistance <= 0) {
            if (halfWidth - Math.abs(across) < halfDepth - Math.abs(along))
                edgeAcross = Math.sign(across) * halfWidth;
            else edgeAlong = Math.sign(along) * halfDepth;
        }
        const noise = this.trailEdgeNoise.sampleEdge(
            stamp.centerX + edgeAcross * cosine + edgeAlong * sine,
            stamp.centerZ - edgeAcross * sine + edgeAlong * cosine,
            shaping.outlineScale
        );
        const outlineInset = shaping.outlineIn * edgeNoiseShare(noise);
        const inward =
            (stamp.faceWidth - signedDistance - outlineInset) /
            (1 + TERRAIN.reliefWidthSpread * noise);
        shaping.profile ??= TerrainHeightField.buildReliefProfile(stamp, shaping);
        const bank = ground - (stamp.faceWidth - signedDistance) * shaping.profile.shelfTangent;
        const shaped = Math.min(
            TerrainHeightField.reliefElevationAt(shaping.profile, inward, ground),
            bank
        );
        const rounded = lerp(
            ground,
            Math.min(shaped, ground),
            smoothstep(0, shaping.lipRun, inward)
        );
        return lerp(today, rounded, laneFree);
    }

    private static buildReliefProfile(
        stamp: IPreparedStamp,
        shaping: IPreparedShaping
    ): IReliefProfile {
        const { tier, style, kill, riserWidth } = shaping;
        const nextRandom = createSeededRandom(shaping.seed);
        const floor = stamp.elevation;
        const killElevation = Math.max(
            kill.bottom + JUMP_CLIMB.stepRise,
            kill.rim - JUMP_CLIMB.climbReach
        );
        const topLedge = killElevation - JUMP_CLIMB.stepRise;
        const riseRange = style.ledgeRiseMetres.map(metresToUnits);
        const treadRange = tier.ledgeTreadMetres.map(metresToUnits);
        const room = topLedge - floor - metresToUnits(style.floorKeepMetres);
        const ledgeTops: number[] = [];
        const treads: number[] = [];
        let block = 0;
        let top = topLedge;
        const fitLimit = shaping.reliefWidth - riserWidth * RELIEF_MINIMUM_UPPER_RISERS;
        while (
            ledgeTops.length < tier.ledgesMost &&
            top - floor >= metresToUnits(style.floorKeepMetres) &&
            room >= 0
        ) {
            const tread = lerp(treadRange[0], treadRange[1], nextRandom());
            if (block + tread + riserWidth > fitLimit) break;
            ledgeTops.push(top);
            treads.push(tread);
            block += tread + riserWidth;
            top -= lerp(riseRange[0], riseRange[1], nextRandom());
        }
        const firstTop = ledgeTops.length > 0 ? ledgeTops[0] : floor;
        const shelfTangent = Math.tan(
            requireAbove(
                "pit shelf angle",
                degreesToRadians(style.shelfDegrees),
                STEEPEST_WALKABLE_ANGLE
            )
        );
        const meanRise = metresToUnits((tier.shelfRiseMetres[0] + tier.shelfRiseMetres[1]) / 2);
        const dropMax = Math.max(kill.top - firstTop, meanRise);
        const upperRun = Math.max(
            riserWidth,
            Math.min(
                shaping.reliefWidth - block,
                (RELIEF_RISER_STEEPENING * dropMax) / shelfTangent
            )
        );
        const stepCount = clamp(
            Math.round(dropMax / meanRise),
            1,
            Math.max(1, Math.floor(upperRun / (riserWidth * RELIEF_RISERS_PER_STEP)))
        );
        const stepRun = upperRun / stepCount;
        const treadRun = RELIEF_TREAD_SHARE * stepRun;
        const stepDrop = dropMax / stepCount;
        const ledges: IReliefLedge[] = [];
        let start = upperRun;
        for (let index = 0; index < ledgeTops.length; index += 1) {
            const end = start + treads[index];
            ledges.push({
                start,
                end,
                riserEnd: end + riserWidth,
                top: ledgeTops[index],
                nextTop: index + 1 < ledgeTops.length ? ledgeTops[index + 1] : floor,
            });
            start = end + riserWidth;
        }
        return {
            upperRun,
            stepRun,
            treadRun,
            stepDrop,
            riseDrop: Math.max(stepDrop - treadRun * shelfTangent, 0),
            dropMax,
            shelfTangent,
            firstTop,
            ledges,
            floor,
        };
    }

    private static reliefElevationAt(
        profile: IReliefProfile,
        inward: number,
        ground: number
    ): number {
        if (inward <= 0) return ground;
        const { upperRun, firstTop, floor } = profile;
        if (inward < upperRun) {
            const step = Math.floor(inward / profile.stepRun);
            const within = inward - step * profile.stepRun;
            const drop =
                step * profile.stepDrop +
                (within < profile.treadRun
                    ? within * profile.shelfTangent
                    : profile.treadRun * profile.shelfTangent +
                      ((within - profile.treadRun) / (profile.stepRun - profile.treadRun)) *
                          profile.riseDrop);
            return Math.max(floor, ground - Math.min(drop, Math.max(ground - firstTop, 0)));
        }
        for (const ledge of profile.ledges) {
            if (inward < ledge.end) return Math.min(ground, ledge.top);
            if (inward < ledge.riserEnd)
                return Math.min(
                    ground,
                    lerp(
                        ledge.top,
                        ledge.nextTop,
                        (inward - ledge.end) / (ledge.riserEnd - ledge.end)
                    )
                );
        }
        return floor;
    }

    private trailEdgeWobbleAt(localX: number, localZ: number): number {
        return (
            this.trailEdgeNoise.sampleEdge(localX, localZ, TRAIL.edgeWobbleScale) *
            TRAIL.edgeWobbleAmplitude
        );
    }

    private floorUndulationAt(localX: number, localZ: number): number {
        const undulationSample = this.undulationNoise.sampleSigned(
            localX * this.landform.floorReliefScale,
            localZ * this.landform.floorReliefScale,
            2,
            0.5
        );

        return undulationSample * this.floorReliefHeight;
    }

    private openGroundElevationAt(
        localX: number,
        localZ: number,
        ground: IGroundAccumulator
    ): number {
        const surroundingElevation = ground.nearestFeatureIsCorridor
            ? ground.nearestFloorElevation
            : ground.totalInfluenceWeight > 0
              ? ground.influenceWeightedElevation / ground.totalInfluenceWeight
              : ground.nearestFloorElevation;

        const elevationRampRatio = smoothstep(
            0,
            this.elevationRampDistance,
            ground.nearestEdgeDistance
        );

        const gentleRollSample = this.undulationNoise.sampleSigned(
            localX * this.landform.openGroundReliefScale,
            localZ * this.landform.openGroundReliefScale,
            3,
            0.5
        );
        const gentleRoll = gentleRollSample * this.landform.openGroundReliefHeight;

        const fineDetailOffset =
            (this.undulationNoise.sample(
                localX * TERRAIN_DETAIL.grainNoiseScale,
                localZ * TERRAIN_DETAIL.grainNoiseScale,
                2,
                0.5
            ) -
                0.5) *
            TERRAIN_DETAIL.grainNoiseHeight;

        return surroundingElevation + gentleRoll * elevationRampRatio + fineDetailOffset;
    }
}

export function createTerrainSample(): ITerrainSample {
    return {
        elevation: 0,
        carveStrength: 0,
        trailDistance: TRAIL.distanceLimit,
        nestingDepth: 0,
        isCorridor: false,
        footprintDistance: 0,
        waterDepth: WATER_CHANNEL.dryDepth,
        pitDepth: 0,
    };
}

export function upperRegionIdOf({
    fromElevation,
    toElevation,
    fromRegionId,
    toRegionId,
}: ILinkPath): string {
    return toElevation > fromElevation ? toRegionId : fromRegionId;
}

export function arenaGateAt(
    [centreX, centreZ]: Vector2Tuple,
    arenaRadius: number,
    [towardEntranceX, towardEntranceZ]: Vector2Tuple
): Vector2Tuple {
    const reach = arenaRadius * CHAPTER_FLOW.gateEdgeRatio;
    return [centreX - towardEntranceX * reach, centreZ - towardEntranceZ * reach];
}

export function passagePathWidth(corridor: ILinkPath, bossRegionId: string): number {
    return Math.min(
        corridor.halfWidth * 2,
        metresToUnits(
            upperRegionIdOf(corridor) === bossRegionId
                ? TERRAIN.grandPassagePathMetres
                : TERRAIN.passagePathMetres
        )
    );
}

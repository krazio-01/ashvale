import type { Vector3Tuple } from "three";
import {
    PropLayer,
    type IModelTemplate,
    type IPropGroup,
    type PropColliderShape,
} from "@/types/world";
import type { IThemeProp } from "@/types/themes";
import { createGridSample } from "@/world/terrain/landMap/TerrainGrid";
import type { IGridSample } from "@/world/terrain/landMap/TerrainGrid";
import type { LandMap } from "@/world/terrain/landMap/LandMap";
import { TERRAIN, isWetDepth } from "@/constants/world";
import {
    PROP_SCATTER,
    PROP_TRANSFORM_STRIDE,
    layerCollides,
    PROP_LAYER_RULES,
    ROCK_EMBED,
} from "@/constants/placement";
import {
    clamp,
    lerp,
    valueInRange,
    smoothstep,
    FULL_TURN,
    pointAtAngle,
    pickRandomOrNull,
    firstFit,
    type RandomSource,
} from "@/lib/helpers";
import { AssetLibrary } from "@/world/assets/AssetLibrary";

const rimProbeSample = createGridSample();

const RIM_PROBE_COUNT = 6;

const CELL_KEY_OFFSET = 1 << 20;

const LEVEL_LIMIT_FLOOR = 0.4;

const LEVEL_LIMIT_PER_RADIUS = 0.4;

const RIM_PROBE_COSINES = Float64Array.from({ length: RIM_PROBE_COUNT }, (_, probe) =>
    Math.cos((probe / RIM_PROBE_COUNT) * FULL_TURN)
);

const RIM_PROBE_SINES = Float64Array.from({ length: RIM_PROBE_COUNT }, (_, probe) =>
    Math.sin((probe / RIM_PROBE_COUNT) * FULL_TURN)
);

export enum PlacementOutcome {
    Placed = "placed",
    Blocked = "blocked",
    Thinned = "thinned",
}

export interface IPropScatterContext {
    landMap: LandMap;
    center: Vector3Tuple;
    collector: PropCollector;
    scratchSample: IGridSample;
    nextRandom: () => number;
    clutterSpecies: readonly IThemeProp[];
    templateOf: (modelPath: string) => IModelTemplate | null;
}

interface IPropSeat {
    footprintRadius: number;
    sink: number;
    levelLimit: number | null;
}

export interface IPlacementRules {
    slopeLimit: number;
    scaleBoost: [number, number];
    centreBias: number;
    spacingGap: number;
}

export type ColliderNeed = "none" | "budgeted" | "always";

interface IPlacedInstance {
    prop: IThemeProp;
    collider: ColliderNeed;
    isTreeline: boolean;
    trailDistance: number;
    transform: readonly number[];
}

interface IPropKey {
    baseId: number;
    colliderShape: PropColliderShape;
}

interface IGroupBuilder {
    group: IPropGroup;
    written: number;
}

export class PropCollector {
    private static readonly GROUP_FLAG_BITS = 3;

    private static readonly NO_TRANSFORMS = new Float32Array(0);

    private readonly instances: IPlacedInstance[] = [];

    add(
        prop: IThemeProp,
        transform: readonly [number, number, number, number, number],
        placement: Pick<IPlacedInstance, "collider" | "isTreeline" | "trailDistance">
    ): void {
        this.instances.push({ prop, transform, ...placement });
    }

    toField(colliderLimit: number): IPropGroup[][] {
        const selected = this.selectedBudgetedColliders(colliderLimit);
        const keysByProp = new Map<IThemeProp, IPropKey>();
        const baseIds = new Map<string, number>();
        const buildersByBucket = new Map<number, Map<number, IGroupBuilder>>();
        const instances = this.instances;
        const builderOfInstance: IGroupBuilder[] = new Array(instances.length);

        for (let index = 0; index < instances.length; index += 1) {
            const instance = instances[index];
            const { prop, transform, isTreeline } = instance;
            let propKey = keysByProp.get(prop);
            if (!propKey) {
                const colliderShape =
                    prop.colliderShape ?? PROP_LAYER_RULES[prop.layer].colliderShape;
                const baseKey = `${prop.modelPath}|${prop.layer}|${colliderShape}|${prop.footprintRadius}`;
                let baseId = baseIds.get(baseKey);
                if (baseId === undefined) {
                    baseId = baseIds.size;
                    baseIds.set(baseKey, baseId);
                }
                propKey = { baseId, colliderShape };
                keysByProp.set(prop, propKey);
            }
            const hasCollider =
                instance.collider === "always" ||
                (instance.collider === "budgeted" && (selected === null || selected.has(instance)));
            const isSmall =
                !isTreeline &&
                prop.layer === PROP_SCATTER.smallProps.layer &&
                prop.footprintRadius * transform[4] <= PROP_SCATTER.smallProps.maxRadius;
            const groupKey =
                (propKey.baseId << PropCollector.GROUP_FLAG_BITS) |
                (hasCollider ? 4 : 0) |
                (isTreeline ? 2 : 0) |
                (isSmall ? 1 : 0);
            const bucketKey = propCellKeyOf(transform[0], transform[2]);
            let builders = buildersByBucket.get(bucketKey);
            if (!builders) {
                builders = new Map();
                buildersByBucket.set(bucketKey, builders);
            }
            let builder = builders.get(groupKey);
            if (!builder) {
                builder = {
                    group: {
                        modelPath: prop.modelPath,
                        layer: prop.layer,
                        hasCollider,
                        colliderShape: propKey.colliderShape,
                        footprintRadius: prop.footprintRadius,
                        isTreeline,
                        isSmall,
                        instanceCount: 0,
                        transforms: PropCollector.NO_TRANSFORMS,
                    },
                    written: 0,
                };
                builders.set(groupKey, builder);
            }
            builder.group.instanceCount += 1;
            builderOfInstance[index] = builder;
        }

        const field: IPropGroup[][] = [];
        for (const builders of buildersByBucket.values()) {
            const groups: IPropGroup[] = [];
            for (const { group } of builders.values()) {
                group.transforms = new Float32Array(group.instanceCount * PROP_TRANSFORM_STRIDE);
                groups.push(group);
            }
            field.push(groups);
        }
        for (let index = 0; index < instances.length; index += 1) {
            const builder = builderOfInstance[index];
            builder.group.transforms.set(instances[index].transform, builder.written);
            builder.written += PROP_TRANSFORM_STRIDE;
        }
        return field;
    }

    private selectedBudgetedColliders(limit: number): Set<IPlacedInstance> | null {
        if (limit === 0) return new Set();
        if (limit >= this.instances.length) return null;
        const eligible = this.instances.filter((instance) => instance.collider === "budgeted");
        if (limit >= eligible.length) return null;
        eligible.sort((first, second) => first.trailDistance - second.trailDistance);
        return new Set(eligible.slice(0, limit));
    }
}

export const collidesWithPlayer = (prop: IThemeProp): boolean =>
    layerCollides(prop.layer, prop.collides);

export function propCellKeyOf(worldX: number, worldZ: number): number {
    const cellX = Math.floor(worldX / TERRAIN.propGroupCellSize) + CELL_KEY_OFFSET;
    const cellZ = Math.floor(worldZ / TERRAIN.propGroupCellSize) + CELL_KEY_OFFSET;
    return cellX * (CELL_KEY_OFFSET * 2) + cellZ;
}

export function rollPropScale(
    prop: IThemeProp,
    scaleBoost: readonly [number, number],
    nextRandom: RandomSource
): number {
    return (
        valueInRange(prop.scaleRange, nextRandom()) *
        lerp(scaleBoost[0], scaleBoost[1], nextRandom())
    );
}

export function placeUnlessBlocked(
    prop: IThemeProp,
    localX: number,
    localZ: number,
    rules: IPlacementRules,
    scatter: IPropScatterContext
): PlacementOutcome | null {
    const outcome = placeProp(prop, localX, localZ, rules, scatter);
    return outcome === PlacementOutcome.Blocked ? null : outcome;
}

export function scatterSpecies(
    species: readonly IThemeProp[],
    count: number,
    nextRandom: RandomSource,
    placeOne: (prop: IThemeProp, index: number) => void
): void {
    for (let index = 0; index < count; index += 1) {
        const prop = pickRandomOrNull(species, nextRandom);
        if (prop) placeOne(prop, index);
    }
}

function randomRotationFor(prop: IThemeProp, nextRandom: () => number): number {
    if (!prop.rotationSteps || prop.rotationSteps <= 1) return nextRandom() * FULL_TURN;

    const stepIndex = Math.floor(nextRandom() * prop.rotationSteps);

    return (stepIndex / prop.rotationSteps) * FULL_TURN;
}

export function placeProp(
    prop: IThemeProp,
    localX: number,
    localZ: number,
    rules: IPlacementRules,
    scatter: IPropScatterContext
): PlacementOutcome {
    const collides = collidesWithPlayer(prop);
    const scale = rollPropScale(prop, rules.scaleBoost, scatter.nextRandom);
    const seat = seatOf(prop, scale, scatter);

    const sample = passesHardLimits(prop, localX, localZ, seat, collides, rules, scatter);
    if (!sample) return PlacementOutcome.Blocked;

    if (
        PROP_LAYER_RULES[prop.layer].softEdged &&
        scatter.nextRandom() >= edgeDensityAt(sample, rules, scatter.landMap.border.flatReach)
    )
        return PlacementOutcome.Thinned;

    commitProp(prop, localX, localZ, sample, scale, seat, collides, scatter);

    return PlacementOutcome.Placed;
}

function passesHardLimits(
    prop: IThemeProp,
    localX: number,
    localZ: number,
    { footprintRadius, levelLimit }: IPropSeat,
    collides: boolean,
    rules: IPlacementRules,
    scatter: IPropScatterContext
): IGridSample | undefined {
    if (
        !scatter.landMap.occupancy.isClear(
            localX,
            localZ,
            footprintRadius + rules.spacingGap,
            "prop"
        )
    )
        return undefined;

    const slopeLimit = prop.slopeLimit ?? rules.slopeLimit;
    const sample = scatter.landMap.sampleAt(localX, localZ, scatter.scratchSample);
    if (sample.footprintDistance > scatter.landMap.border.flatReach) return undefined;
    if (isWetDepth(sample.waterDepth)) return undefined;
    if (sample.steepness > slopeLimit) return undefined;
    if (sample.trailDistance < PROP_SCATTER.softEdges.trailClearance + footprintRadius)
        return undefined;
    if (
        (collides || levelLimit !== null) &&
        !hasLevelRim(
            localX,
            localZ,
            footprintRadius,
            slopeLimit,
            scatter,
            sample.elevation,
            levelLimit ?? Math.max(LEVEL_LIMIT_FLOOR, footprintRadius * LEVEL_LIMIT_PER_RADIUS)
        )
    )
        return undefined;

    return sample;
}

function commitProp(
    prop: IThemeProp,
    localX: number,
    localZ: number,
    sample: IGridSample,
    scale: number,
    { footprintRadius, sink }: IPropSeat,
    collides: boolean,
    scatter: IPropScatterContext,
    embedClutter = true
): void {
    const { elevation, trailDistance } = sample;

    if (
        collides &&
        embedClutter &&
        AssetLibrary.entryOf(prop.modelPath)?.category !== "buildings/ruins" &&
        prop.layer !== PropLayer.Debris
    )
        embedClutterAroundHost(localX, localZ, footprintRadius, scatter);

    scatter.landMap.occupancy.reserve("solidFootprint", localX, localZ, footprintRadius);
    scatter.collector.add(
        prop,
        [
            scatter.center[0] + localX,
            elevation - PROP_SCATTER.sinkIntoGround - sink + (prop.groundOffset ?? 0) * scale,
            scatter.center[2] + localZ,
            randomRotationFor(prop, scatter.nextRandom),
            scale,
        ],
        { collider: collides ? "budgeted" : "none", isTreeline: false, trailDistance }
    );
}

function embedClutterAroundHost(
    hostX: number,
    hostZ: number,
    hostFootprintRadius: number,
    scatter: IPropScatterContext
): void {
    if (scatter.clutterSpecies.length === 0) return;

    const settings = PROP_SCATTER.clutterAroundProps;
    const count = clamp(
        Math.round(hostFootprintRadius * settings.countPerFootprintMetre),
        settings.minimumCount,
        settings.maximumCount
    );
    const innerRadius = hostFootprintRadius * settings.innerRadiusRatio;
    const outerRadius = hostFootprintRadius * settings.outerRadiusRatio;

    scatterSpecies(scatter.clutterSpecies, count, scatter.nextRandom, (prop) =>
        firstFit(settings.placementAttempts, () => {
            const angle = scatter.nextRandom() * FULL_TURN;
            const distance = lerp(
                innerRadius,
                outerRadius,
                Math.pow(scatter.nextRandom(), settings.rules.centreBias)
            );
            const [localX, localZ] = pointAtAngle(hostX, hostZ, angle, distance);

            const scale = rollPropScale(prop, settings.rules.scaleBoost, scatter.nextRandom);
            const seat = seatOf(prop, scale, scatter);

            const sample = passesHardLimits(
                prop,
                localX,
                localZ,
                seat,
                false,
                settings.rules,
                scatter
            );
            if (!sample) return null;

            commitProp(
                prop,
                localX,
                localZ,
                sample,
                scale,
                seat,
                collidesWithPlayer(prop),
                scatter,
                false
            );
            return sample;
        })
    );
}

function seatOf(prop: IThemeProp, scale: number, scatter: IPropScatterContext): IPropSeat {
    const template = PROP_LAYER_RULES[prop.layer].isSolidMass
        ? scatter.templateOf(prop.modelPath)
        : null;
    if (!template)
        return { footprintRadius: prop.footprintRadius * scale, sink: 0, levelLimit: null };
    const sink = template.height * scale * ROCK_EMBED.sinkShare;
    return {
        footprintRadius: template.baseRadius * scale,
        sink,
        levelLimit: Math.max(sink, ROCK_EMBED.buryDepth),
    };
}

function edgeDensityAt(sample: IGridSample, rules: IPlacementRules, flatReach: number): number {
    const { trailClearance, trailFadeWidth, slopeFadeRatio, apronFadeWidth } =
        PROP_SCATTER.softEdges;

    const offTrail = smoothstep(
        trailClearance,
        trailClearance + trailFadeWidth,
        sample.trailDistance
    );
    const offSteepGround =
        1 - smoothstep(rules.slopeLimit * slopeFadeRatio, rules.slopeLimit, sample.steepness);
    const insideApron =
        1 - smoothstep(flatReach - apronFadeWidth, flatReach, sample.footprintDistance);

    return offTrail * offSteepGround * insideApron;
}

function hasLevelRim(
    localX: number,
    localZ: number,
    clearanceRadius: number,
    slopeLimit: number,
    scatter: IPropScatterContext,
    centerElevation: number,
    elevationDeltaLimit: number
): boolean {
    const { landMap } = scatter;
    const flatReach = landMap.border.flatReach;
    const trailClearance = PROP_SCATTER.softEdges.trailClearance;
    for (let probe = 0; probe < RIM_PROBE_COUNT; probe += 1) {
        landMap.sampleAt(
            localX + RIM_PROBE_COSINES[probe] * clearanceRadius,
            localZ + RIM_PROBE_SINES[probe] * clearanceRadius,
            rimProbeSample
        );

        if (rimProbeSample.steepness > slopeLimit) return false;
        if (Math.abs(rimProbeSample.elevation - centerElevation) > elevationDeltaLimit)
            return false;
        if (isWetDepth(rimProbeSample.waterDepth)) return false;
        if (rimProbeSample.footprintDistance > flatReach) return false;
        if (rimProbeSample.trailDistance < trailClearance) return false;
    }

    return true;
}

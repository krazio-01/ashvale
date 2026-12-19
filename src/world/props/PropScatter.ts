import type { IPropFieldInput, IRegionFloor } from "@/types/world";
import type { GroveCue, IGroundCoverSpecies, IGroveFamily, IThemeProp } from "@/types/themes";
import {
    collidesWithPlayer,
    placeProp,
    PlacementOutcome,
    type IPropScatterContext,
    type IPlacementRules,
    rollPropScale,
    scatterSpecies,
    placeUnlessBlocked,
} from "@/world/props/PropPlacement";
import { isWetDepth } from "@/constants/world";
import { PROP_SCATTER } from "@/constants/placement";
import { FractalNoise } from "@/lib/noise";
import { distanceOutsideBox } from "@/lib/groundBoxes";
import {
    clamp,
    lerp,
    pickRandomSubset,
    preferenceScore,
    smoothstep,
    FULL_TURN,
    pointAtAngle,
    randomPointInDisc,
    pickRandomOrNull,
    firstFit,
    pickRandom,
    valueInRange,
    createSeededRandom,
    derivedSeed,
    type RandomSource,
} from "@/lib/helpers";
import { segmentFrame } from "@/lib/lineGeometry";

interface IGrove {
    centerX: number;
    centerZ: number;
    radius: number;
    richness: number;
    family: IGroveFamily;
    understory: IThemeProp[];
}

interface IPlacedHost {
    localX: number;
    localZ: number;
    maxFootprintRadius: number;
}

interface IGroundSpot {
    localX: number;
    localZ: number;
}

type GroundGate = (localX: number, localZ: number) => number;

export class GroveFamilyChooser {
    private readonly varietyNoise: FractalNoise[];
    private readonly bossFloor: IRegionFloor | undefined;
    private readonly requiredCues: readonly GroveCue[];
    private readonly cueValues: Record<GroveCue, number> = {
        familyBand: 0,
        wetness: 0,
        bossProximity: 0,
    };
    private readonly cueAtQuery = (cue: GroveCue): number => this.cueValues[cue];

    constructor(
        private readonly input: IPropFieldInput,
        seed: number
    ) {
        this.varietyNoise = input.manifest.trees.families.map(
            (_, index) => new FractalNoise(seed + index)
        );
        const requiredCues = new Set<GroveCue>();
        for (const { preferences } of input.manifest.trees.families)
            for (const { cue } of preferences) requiredCues.add(cue);
        this.requiredCues = [...requiredCues];
        this.bossFloor = input.sites.find((site) => site.isBossRegion);
    }

    familyAt(localX: number, localZ: number): IGroveFamily | null {
        const { families, familyVariety } = this.input.manifest.trees;
        const { familyWavelength } = PROP_SCATTER.grove;
        for (const cue of this.requiredCues) this.cueValues[cue] = this.cueAt(cue, localX, localZ);
        const noiseX = localX / familyWavelength;
        const noiseZ = localZ / familyWavelength;
        let best: IGroveFamily | null = null;
        let bestScore = -Infinity;

        for (let index = 0; index < families.length; index += 1) {
            const family = families[index];
            const variety = this.varietyNoise[index].sample(
                noiseX,
                noiseZ,
                PROP_SCATTER.noiseOctaves
            );
            const score =
                preferenceScore(family.preferences, this.cueAtQuery) + familyVariety * variety;
            if (score <= bestScore) continue;
            bestScore = score;
            best = family;
        }

        return best;
    }

    private cueAt(cue: GroveCue, localX: number, localZ: number): number {
        if (cue !== "bossProximity") return this.input.landMap.zoneAt(cue, localX, localZ);
        if (!this.bossFloor) return 0;
        const { centerX, centerZ, halfWidth, halfDepth } = this.bossFloor;
        return (
            1 -
            smoothstep(
                0,
                this.input.manifest.trees.bossReach,
                distanceOutsideBox(localX, localZ, centerX, centerZ, halfWidth, halfDepth)
            )
        );
    }
}

export function reseedScatter(
    scatter: IPropScatterContext,
    seed: number,
    stage: string,
    item = 0
): void {
    scatter.nextRandom = createSeededRandom(derivedSeed(seed, stage, item));
}

export function* seedGroves(
    input: IPropFieldInput,
    nextRandom: () => number,
    chooser: GroveFamilyChooser
): Generator<void, IGrove[]> {
    const { trees } = input.manifest;
    if (trees.families.length === 0) return [];

    const settings = PROP_SCATTER.grove;
    const groves: IGrove[] = [];

    yield* forEachJitteredCandidate(
        input.fieldRadius,
        settings.candidateSpacing,
        nextRandom,
        (centerX, centerZ) => {
            const forest = input.landMap.zoneAt("forest", centerX, centerZ);
            if (forest < trees.groveThreshold) return;

            const family = chooser.familyAt(centerX, centerZ);
            if (!family) return;

            groves.push({
                centerX,
                centerZ,
                radius: valueInRange(
                    settings.radiusRange,
                    (forest - trees.groveThreshold) / (1 - trees.groveThreshold)
                ),
                richness: richnessAt(centerX, centerZ, input.sites),
                family,
                understory: pickRandomSubset(
                    trees.understory,
                    settings.understorySpeciesPerGrove,
                    nextRandom
                ),
            });
        }
    );

    return groves;
}

function richnessAt(localX: number, localZ: number, sites: IRegionFloor[]): number {
    for (const site of sites) {
        if (
            Math.abs(localX - site.centerX) <= site.halfWidth &&
            Math.abs(localZ - site.centerZ) <= site.halfDepth
        )
            return valueInRange(PROP_SCATTER.densityScaleRange, site.sizeRatio);
    }
    return 1;
}

export function plantGrove(
    grove: IGrove,
    input: IPropFieldInput,
    scatter: IPropScatterContext
): void {
    const groveArea = Math.PI * grove.radius * grove.radius;
    const forestAt: GroundGate = (localX, localZ) => input.landMap.zoneAt("forest", localX, localZ);

    const trees: IPlacedHost[] = [];
    scatterAroundCentre(
        grove,
        grove.family.species,
        Math.round(groveArea * PROP_SCATTER.canopy.density * grove.richness),
        PROP_SCATTER.canopy,
        scatter,
        forestAt,
        trees
    );

    scatterAroundCentre(
        grove,
        input.manifest.rocks.boulders,
        Math.round(groveArea * PROP_SCATTER.grove.boulderDensity * grove.richness),
        PROP_SCATTER.rock,
        scatter,
        forestAt
    );

    scatterAgainstNeighbours(
        grove,
        grove.understory,
        Math.round(groveArea * PROP_SCATTER.understory.density * grove.richness),
        trees,
        scatter
    );
}

export function* scatterRockClusters(
    input: IPropFieldInput,
    scatter: IPropScatterContext
): Generator<void> {
    const { boulders, rockySlope } = input.manifest.rocks;
    if (boulders.length === 0) return;

    const settings = PROP_SCATTER.rockCluster;
    const [rockyStart, rockyEnd] = rockySlope;
    const rockyAt: GroundGate = (localX, localZ) =>
        smoothstep(rockyStart, rockyEnd, input.landMap.steepnessAt(localX, localZ));

    yield* forEachJitteredCandidate(
        input.fieldRadius,
        settings.candidateSpacing,
        scatter.nextRandom,
        (centerX, centerZ) => {
            const rocky = rockyAt(centerX, centerZ);
            if (rocky <= 0 || scatter.nextRandom() >= settings.chance * rocky) return;

            const radius = valueInRange(settings.radiusRange, rocky);
            scatterAroundCentre(
                { centerX, centerZ, radius },
                boulders,
                Math.max(1, Math.round(Math.PI * radius * radius * PROP_SCATTER.rock.density)),
                PROP_SCATTER.rock,
                scatter,
                rockyAt
            );
        }
    );
}

function scatterAroundCentre(
    { centerX, centerZ, radius }: Pick<IGrove, "centerX" | "centerZ" | "radius">,
    species: readonly IThemeProp[],
    count: number,
    rules: IPlacementRules,
    scatter: IPropScatterContext,
    gateAt: GroundGate,
    hosts?: IPlacedHost[]
): void {
    if (species.length === 0) return;

    scatterSpecies(species, count, scatter.nextRandom, (prop) =>
        firstFit(PROP_SCATTER.placementAttempts, () => {
            const angle = scatter.nextRandom() * FULL_TURN;
            const distance = Math.pow(scatter.nextRandom(), rules.centreBias) * radius;
            const [localX, localZ] = pointAtAngle(centerX, centerZ, angle, distance);
            if (scatter.nextRandom() >= gateAt(localX, localZ)) return PlacementOutcome.Thinned;

            const outcome = placeProp(prop, localX, localZ, rules, scatter);
            if (outcome === PlacementOutcome.Blocked) return null;

            if (hosts && outcome === PlacementOutcome.Placed && collidesWithPlayer(prop))
                hosts.push({
                    localX,
                    localZ,
                    maxFootprintRadius:
                        prop.footprintRadius * prop.scaleRange[1] * rules.scaleBoost[1],
                });
            return outcome;
        })
    );
}

function scatterAgainstNeighbours(
    grove: IGrove,
    species: readonly IThemeProp[],
    count: number,
    neighbours: IPlacedHost[],
    scatter: IPropScatterContext
): void {
    if (species.length === 0) return;

    const rules = PROP_SCATTER.understory;
    const { clusterChance, clusterRadius, clusterCentreBias, scaleBoost, spacingGap } = rules;

    scatterSpecies(species, count, scatter.nextRandom, (prop) => {
        const joinsCluster = neighbours.length > 0 && scatter.nextRandom() < clusterChance;
        const host = joinsCluster ? pickRandom(neighbours, scatter.nextRandom) : undefined;

        const minDistance = host
            ? host.maxFootprintRadius +
              prop.footprintRadius * prop.scaleRange[1] * scaleBoost[1] +
              spacingGap
            : 0;
        const maxDistance = host ? Math.max(clusterRadius, minDistance) : grove.radius;
        const centerX = host ? host.localX : grove.centerX;
        const centerZ = host ? host.localZ : grove.centerZ;

        firstFit(PROP_SCATTER.placementAttempts, () => {
            const angle = scatter.nextRandom() * FULL_TURN;
            const distance = host
                ? lerp(minDistance, maxDistance, Math.pow(scatter.nextRandom(), clusterCentreBias))
                : Math.sqrt(scatter.nextRandom()) * grove.radius;

            const [localX, localZ] = pointAtAngle(centerX, centerZ, angle, distance);
            return placeUnlessBlocked(prop, localX, localZ, rules, scatter);
        });
    });
}

export function* scatterGroundCover(
    input: IPropFieldInput,
    scatter: IPropScatterContext
): Generator<void> {
    const { species } = input.manifest.groundCover;
    for (let rowIndex = 0; rowIndex < species.length; rowIndex += 1)
        yield* scatterCoverPatches(species[rowIndex], input.seed + rowIndex * 2, input, scatter);
}

function* scatterCoverPatches(
    row: IGroundCoverSpecies,
    seed: number,
    input: IPropFieldInput,
    scatter: IPropScatterContext
): Generator<void> {
    if (row.props.length === 0 || row.patchChance <= 0) return;

    const settings = PROP_SCATTER.groundcoverPatch;
    const mask = new FractalNoise(seed + 23);
    const rim = new FractalNoise(seed + 41);
    const maskThreshold = 1 - row.patchChance;
    const affinityAt: GroundGate = (localX, localZ) =>
        input.landMap.affinityAt(row.affinity, localX, localZ);

    const [minimumCount, maximumCount] = settings.countRange;

    let patchIndex = 0;
    yield* forEachJitteredCandidate(
        input.fieldRadius,
        row.patchSpacing,
        createSeededRandom(derivedSeed(seed, "cells")),
        (centerX, centerZ) => {
            const affinity = affinityAt(centerX, centerZ);
            if (affinity === 0) return;

            const meadowStrength = mask.sample(
                centerX / settings.maskWavelength,
                centerZ / settings.maskWavelength,
                settings.maskOctaves
            );
            const strength = ((meadowStrength - maskThreshold) / row.patchChance) * affinity;
            if (strength <= 0) return;

            reseedScatter(scatter, seed, "patch", patchIndex);
            patchIndex += 1;
            const patchSpecies = pickRandomSubset(
                row.props,
                settings.speciesPerPatch,
                scatter.nextRandom
            );

            fillPatch(
                centerX,
                centerZ,
                valueInRange(settings.radiusRange, strength),
                Math.round(lerp(minimumCount, maximumCount, strength)),
                patchSpecies,
                rim,
                scatter,
                affinityAt
            );
        }
    );
}

function fillPatch(
    centerX: number,
    centerZ: number,
    radius: number,
    count: number,
    species: IThemeProp[],
    rim: FractalNoise,
    scatter: IPropScatterContext,
    gateAt: GroundGate
): void {
    const settings = PROP_SCATTER.groundcoverPatch;

    scatterSpecies(species, count, scatter.nextRandom, (prop) =>
        firstFit(PROP_SCATTER.placementAttempts, () => {
            const angle = scatter.nextRandom() * FULL_TURN;
            const towardsX = Math.cos(angle);
            const towardsZ = Math.sin(angle);
            const rimStrength = rim.sample(
                (centerX + towardsX * radius) / settings.rimWavelength,
                (centerZ + towardsZ * radius) / settings.rimWavelength,
                PROP_SCATTER.noiseOctaves
            );
            const reach =
                radius * lerp(1 - settings.rimStrength, 1 + settings.rimStrength, rimStrength);
            const distance = Math.pow(scatter.nextRandom(), settings.coreBias) * reach;
            const localX = centerX + towardsX * distance;
            const localZ = centerZ + towardsZ * distance;
            if (scatter.nextRandom() >= gateAt(localX, localZ)) return PlacementOutcome.Thinned;

            return placeUnlessBlocked(prop, localX, localZ, PROP_SCATTER.groundcover, scatter);
        })
    );
}

export function scatterDebris(input: IPropFieldInput, scatter: IPropScatterContext): void {
    const species = input.manifest.rocks.debris;
    if (species.length === 0 || input.lanes.length === 0) return;

    const settings = PROP_SCATTER.debris;
    const fieldArea = Math.PI * input.fieldRadius * input.fieldRadius;
    const count = Math.round(fieldArea * settings.density);

    scatterSpecies(species, count, scatter.nextRandom, (prop) =>
        firstFit(PROP_SCATTER.placementAttempts, () => {
            const spot =
                scatter.nextRandom() < settings.trailShoulderRatio
                    ? proposeTrailShoulder(input, scatter)
                    : proposeOpenGround(input.fieldRadius, scatter);

            return placeUnlessBlocked(prop, spot.localX, spot.localZ, settings, scatter);
        })
    );
}

function proposeTrailShoulder(input: IPropFieldInput, scatter: IPropScatterContext): IGroundSpot {
    const lane = pickRandom(input.lanes, scatter.nextRandom);

    const { acrossX, acrossZ, length } = segmentFrame(lane.fromX, lane.fromZ, lane.toX, lane.toZ);
    if (length === 0) return proposeOpenGround(input.fieldRadius, scatter);

    const alongRatio = scatter.nextRandom();
    const side = scatter.nextRandom() < 0.5 ? -1 : 1;
    const baseDistance = Math.max(
        lane.halfWidth * (1 + PROP_SCATTER.debris.shoulderOffsetRatio),
        PROP_SCATTER.softEdges.trailClearance + PROP_SCATTER.debris.shoulderExtraClearance
    );
    const lateralDistance =
        baseDistance + scatter.nextRandom() * PROP_SCATTER.debris.shoulderSpread;

    return {
        localX: lerp(lane.fromX, lane.toX, alongRatio) + acrossX * side * lateralDistance,
        localZ: lerp(lane.fromZ, lane.toZ, alongRatio) + acrossZ * side * lateralDistance,
    };
}

function proposeOpenGround(fieldRadius: number, scatter: IPropScatterContext): IGroundSpot {
    const [localX, localZ] = randomPointInDisc(scatter.nextRandom, fieldRadius);

    return { localX, localZ };
}

export function* scatterDistantTreeline(
    input: IPropFieldInput,
    scatter: IPropScatterContext,
    chooser: GroveFamilyChooser
): Generator<void> {
    if (input.manifest.trees.families.length === 0) return;

    const settings = PROP_SCATTER.distantTreeline;
    const noise = new FractalNoise(input.seed + 71);
    const {
        border: {
            flatReach,
            treelineDepth,
            treelineDensity: [innerDensity, outerDensity],
            treelineKindWeights,
        },
        terrainBorder,
    } = scatter.landMap;
    const clumpNoise = new FractalNoise(input.seed + 73);
    const kindWeights = terrainBorder.kindValuesOf(treelineKindWeights);

    yield* forEachJitteredCandidate(
        input.fieldRadius,
        settings.candidateSpacing,
        scatter.nextRandom,
        (localX, localZ) => {
            const sample = scatter.landMap.sampleAt(localX, localZ, scatter.scratchSample);

            if (sample.footprintDistance <= flatReach) return;
            if (isWetDepth(sample.waterDepth)) return;
            if (sample.steepness > settings.slopeLimit) return;

            const innerReach = terrainBorder.fenceReachAt(localX, localZ);
            const outerReach = Math.min(innerReach + treelineDepth, scatter.landMap.outerReach);
            if (sample.footprintDistance <= innerReach) return;
            if (sample.footprintDistance > outerReach) return;

            const bandRatio = clamp(
                (sample.footprintDistance - innerReach) / (outerReach - innerReach),
                0,
                1
            );
            const growth = smoothstep(0, settings.crestRatio, bandRatio);
            const taper = 1 - smoothstep(settings.crestRatio, 1, bandRatio);
            const clump = lerp(
                settings.clumpFloor,
                1,
                clumpNoise.sample(
                    localX / settings.clumpWavelength,
                    localZ / settings.clumpWavelength,
                    PROP_SCATTER.noiseOctaves
                )
            );
            const density =
                lerp(innerDensity, outerDensity, growth) *
                taper *
                clump *
                terrainBorder.blendedAt(kindWeights, localX, localZ);

            const roll = smoothstep(
                settings.maskEdges[0],
                settings.maskEdges[1],
                noise.sample(
                    localX / settings.maskWavelength,
                    localZ / settings.maskWavelength,
                    PROP_SCATTER.noiseOctaves
                )
            );
            if (roll > density) return;

            const family = chooser.familyAt(localX, localZ);
            const prop = family ? pickRandomOrNull(family.species, scatter.nextRandom) : null;
            if (!prop) return;

            scatter.collector.add(
                prop,
                [
                    scatter.center[0] + localX,
                    sample.elevation - PROP_SCATTER.sinkIntoGround,
                    scatter.center[2] + localZ,
                    scatter.nextRandom() * FULL_TURN,
                    rollPropScale(prop, settings.scaleBoost, scatter.nextRandom) *
                        lerp(1, settings.crestScale, growth),
                ],
                { collider: "none", isTreeline: true, trailDistance: sample.trailDistance }
            );
        }
    );
}

function* forEachJitteredCandidate(
    fieldRadius: number,
    spacing: number,
    nextRandom: RandomSource,
    visit: (localX: number, localZ: number) => void
): Generator<void> {
    const cellsFromCentre = Math.ceil(fieldRadius / spacing);
    const fieldRadiusSquared = fieldRadius * fieldRadius;

    for (let row = -cellsFromCentre; row <= cellsFromCentre; row += 1) {
        for (let column = -cellsFromCentre; column <= cellsFromCentre; column += 1) {
            const localX = (column + nextRandom() - 0.5) * spacing;
            const localZ = (row + nextRandom() - 0.5) * spacing;

            if (localX * localX + localZ * localZ > fieldRadiusSquared) continue;
            visit(localX, localZ);
        }
        yield;
    }
}

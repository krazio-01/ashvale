import type { CharacterRole } from "./manifest/AssetManifest";

const SHARED_TUNING = {
    unwrap: { padding: 6, iterations: 2 },
    material: { roughness: 0.85, normalScale: 0.3 },
    bake: {
        samples: 8,
        cageExtrusion: 0.02,
        rayDistance: 0.05,
        marginPixels: 12,
        roughness: 0.8,
        minNormalLength: 0.5,
        normalDonorCount: 8,
    },
} as const;

const KIT_TUNING = {
    kit: {
        highBevelSegments: 3,
        bevelAngleDegrees: 30,
        tileSplitAngleDegrees: 40,
        noiseSamplesPerFeature: 4,
        boxProjectionBlend: 0.25,
        macroVariationTiles: 4,
    },
} as const;

const SKINNING_TUNING = {
    prepare: {
        torsoBand: [0.95, 1.25],
        torsoHalfWidth: 0.14,
        spineDepth: 0.016,
        debrisFaceFraction: 0.003,
        debrisPropShare: 0.5,
        debrisTinyFaces: 12,
        propMinPiece: 200,
        propPartReach: 0.01,
        propPieceMajority: 0.5,
        propTouchDistance: 0.005,
        propAxisMargin: 1.5,
        propAxisExtension: 0.25,
        propGrowShare: 0.9,
        garmentPieceMajority: 0.5,
        garmentMinIsland: 2000,
        propSmoothIterations: 3,
        thinTo: 0.03,
        thicknessRayStart: 0.002,
        thicknessLimit: 0.12,
        clothSeedReach: 0.03,
    },
    joints: {
        skinMinSaturation: 0.42,
        skinMinRed: 0.18,
        bodyMinThickness: 0.03,
        legSlack: 0.01,
        torsoBandHalfHeight: 0.05,
        handCentringIterations: 6,
        armAxisPathIndex: 5,
        handBand: [0.55, 1.05],
        handMinOffset: 0.12,
        handRadius: 0.14,
        minHandVertices: 40,
        footBandTop: 0.1,
        minFootVertices: 50,
        footSplitIterations: 50,
        footGrowTop: 0.16,
        footGrowRadius: 0.14,
        heelSearchTop: 0.16,
        heelBand: 0.04,
        ankleAboveHeel: 0.075,
        ankleAlongFoot: 0.25,
        toeToBall: 0.07,
        ankleSliceRadius: 0.07,
        sliceStep: 0.02,
        sliceHalf: 0.012,
        armTrackRadius: 0.07,
        armTorsoClearance: 0.1,
        minSlicePoints: 8,
        shoulderTrackMargin: 0.06,
        upperArmBelowShoulder: 0.05,
        upperArmOutsideTorso: [0.1, 0.3],
        headHalfWidth: 0.08,
        headRadius: 0.12,
        headTopShare: 0.02,
        bodyExtentPercentiles: [10, 90],
        widthPercentiles: [2, 98],
        centringIterations: 8,
        headTopSlice: 0.04,
        spineCurveDegree: 2,
        mirrorSearch: 0.12,
        mirrorStep: 0.0025,
        mirrorSlice: 0.015,
        mirrorDistanceCap: 0.03,
        mirrorHalfWidth: { torso: 0.15, neck: 0.08, head: 0.09 },
        wristEdgeShare: 0.03,
        handEndShare: 0.15,
        knuckleAlongHand: 0.55,
    },
    physics: {
        fadeRows: 1.0,
        seamFadeDistance: 0.08,
        nodeSigmaCells: 0.6,
        minCell: 0.01,
        colliderSectors: 16,
        colliderAlong: [0.1, 0.9],
        colliderMinRadius: 0.02,
        colliderShrink: 0.9,
        colliderClearance: 0.015,
        colliderSectorPercentile: { torso: 50, upperArm: 50, lowerArm: 50, thigh: 75, calf: 75 },
        colliderMaxRadius: { torso: 0.3, upperArm: 0.12, lowerArm: 0.1, thigh: 0.22, calf: 0.2 },
        minBodyVertices: 40,
        minPointsForCapsule: 20,
        latticeTop: 0.5,
        garmentFadeDistance: 0.2,
        nodeSpacing: 0.08,
        minRowVertices: 20,
        homeBlendDepth: 0.6,
        latticeMinBlend: 0.01,
        minWrapFacing: 0.3,
        uncoveredBlend: 0.5,
    },
    rig: {
        heatTransferNeighbours: 3,
        heatProxyVoxel: 0.012,
        thinFrom: 0.015,
        clothCore: [0.11, 0.15],
        clothBodyShare: 0.15,
        dampedLimbFactor: 0.1,
        thighShare: 0.35,
        thighRamp: 0.45,
        thighSideBlend: 0.08,
        headZoneBelow: [0.1, 0.04],
        headZoneRadius: [0.12, 0.17],
        handZoneAlong: [-0.02, 0.03],
        handZoneRadius: [0.075, 0.11],
        fingersPastKnuckles: 0.07,
        rigidZoneSnap: 0.99,
        clothSheetThickness: 0.008,
        limbHeatDominance: 0.5,
        limbCoreShare: 0.6,
        garmentArmShare: 0.35,
        drapeBlendDistance: 0.08,
    },
    weights: {
        crotchHalfWidth: 0.13,
        crotchBelowHip: 0.45,
        crotchAboveHip: 0.05,
        smoothingIterations: 60,
        maxInfluences: 4,
        minEdgeLength: 0.004,
        regionDominance: 0.6,
        stretchPercentile: 99.5,
        garmentLiftLimit: 0.03,
        garmentLiftReach: 0.02,
        liftSupportExclusion: 0.005,
        minLiftSamples: 10,
        drivenBlend: 0.001,
    },
    preview: { boneTubeRadius: 0.007 },
    glow: { seedFence: 1.5, growFence: 0.5, growSteps: 3, fromHue: 10, toHue: 60 },
    detection: {
        minClothArea: 0.1,
        minClothFaces: 40,
        maxPhysicsBodies: 6,
        clothCellSize: 0.15,
        sideDeadZone: 0.05,
    },
} as const;

const { prepare: SKINNING_PREPARE_TUNING, ...SKINNING_STAGE_TUNING } = SKINNING_TUNING;

const PIPELINE_TUNING = {
    prepare: SKINNING_PREPARE_TUNING,
    ...SHARED_TUNING,
    ...SKINNING_STAGE_TUNING,
};

export const ROLE_TUNING: Record<CharacterRole, DeepPartial<IPipelineTuning>> = {
    player: {},
    enemy: {},
    boss: {},
};

const UNIT_RANGE_TUNING_PATHS = [
    "prepare.propGrowShare",
    "prepare.propPieceMajority",
    "prepare.garmentPieceMajority",
    "rig.garmentArmShare",
    "physics.latticeTop",
    "physics.latticeMinBlend",
    "physics.minWrapFacing",
    "physics.uncoveredBlend",
    "weights.drivenBlend",
    "prepare.debrisFaceFraction",
    "prepare.debrisPropShare",
    "rig.clothBodyShare",
    "rig.thighShare",
    "rig.limbHeatDominance",
    "rig.limbCoreShare",
    "rig.rigidZoneSnap",
    "weights.regionDominance",
    "joints.headTopShare",
    "joints.wristEdgeShare",
    "joints.handEndShare",
    "joints.knuckleAlongHand",
    "physics.colliderShrink",
    "kit.boxProjectionBlend",
] as const;

const SECTOR_PERCENTILE_PATHS = Object.keys(SKINNING_TUNING.physics.colliderSectorPercentile).map(
    (group) => `physics.colliderSectorPercentile.${group}`
);

const TUNING_RULES: readonly ITuningRule[] = [
    {
        paths: [
            "prepare.debrisTinyFaces",
            "prepare.propMinPiece",
            "prepare.propSmoothIterations",
            "prepare.garmentMinIsland",
            "unwrap.padding",
            "unwrap.iterations",
            "kit.highBevelSegments",
            "kit.noiseSamplesPerFeature",
            "weights.smoothingIterations",
            "weights.maxInfluences",
            "detection.minClothFaces",
            "detection.maxPhysicsBodies",
            "physics.minRowVertices",
            "weights.minLiftSamples",
            "glow.growSteps",
        ],
        isValid: (value) => Number.isInteger(value) && value >= 0,
        requirement: () => "must be a whole number of at least 0",
    },
    {
        paths: [
            "prepare.propTouchDistance",
            "prepare.propAxisMargin",
            "prepare.propAxisExtension",
            "physics.seamFadeDistance",
            "detection.clothCellSize",
            "detection.minClothArea",
            "physics.minCell",
            "rig.drapeBlendDistance",
            "physics.garmentFadeDistance",
            "weights.garmentLiftLimit",
            "weights.garmentLiftReach",
            "weights.liftSupportExclusion",
            "prepare.garmentMinIsland",
            "physics.nodeSpacing",
            "physics.colliderClearance",
            "physics.minRowVertices",
            "physics.homeBlendDepth",
            "physics.minWrapFacing",
            "physics.uncoveredBlend",
            ...SECTOR_PERCENTILE_PATHS,
            "weights.drivenBlend",
            "kit.highBevelSegments",
            "kit.bevelAngleDegrees",
            "kit.tileSplitAngleDegrees",
            "kit.noiseSamplesPerFeature",
            "kit.macroVariationTiles",
        ],
        isValid: (value) => value > 0,
        requirement: () => "must be above 0",
    },
    {
        paths: ["glow.seedFence", "glow.growFence"],
        isValid: (value) => value >= 0,
        requirement: () => "must be at least 0",
    },
    {
        paths: ["glow.fromHue", "glow.toHue"],
        isValid: (value) => value >= 0 && value <= 360,
        requirement: () => "must be a hue between 0 and 360 degrees",
    },
    {
        paths: ["detection.minClothFaces"],
        isValid: (value) => value >= 3,
        requirement: () => "must be at least 3",
    },
    {
        paths: SECTOR_PERCENTILE_PATHS,
        isValid: (value) => value <= 100,
        requirement: () => "must be at most 100",
    },
    {
        paths: UNIT_RANGE_TUNING_PATHS,
        isValid: (value) => value >= 0 && value <= 1,
        requirement: (value) => `${value} must be between 0 and 1`,
    },
];

export type DeepPartial<T> = {
    [Key in keyof T]?: T[Key] extends readonly unknown[]
        ? T[Key]
        : T[Key] extends object
          ? DeepPartial<T[Key]>
          : T[Key];
};

type Widened<T> = T extends number
    ? number
    : T extends readonly unknown[]
      ? { readonly [Key in keyof T]: Widened<T[Key]> }
      : { [Key in keyof T]: Widened<T[Key]> };

export type ISharedTuning = Widened<typeof SHARED_TUNING>;

export type IPipelineTuning = ISharedTuning & Widened<typeof SKINNING_TUNING>;

export type IKitTuning = ISharedTuning & Widened<typeof KIT_TUNING>;

interface ITuningRule {
    paths: readonly string[];
    isValid: (value: number) => boolean;
    requirement: (value: number) => string;
}

export class TuningLayer<TTuning extends object> {
    private readonly defaults: TTuning;
    private readonly rules: readonly (Omit<ITuningRule, "paths"> & { path: string })[];

    constructor(defaults: TTuning) {
        this.defaults = defaults;
        const sections = Object.keys(defaults);
        this.rules = TUNING_RULES.flatMap(({ paths, isValid, requirement }) =>
            paths
                .filter((rulePath) => sections.includes(rulePath.split(".")[0]))
                .map((path) => ({ path, isValid, requirement }))
        );
    }

    resolve(...overrides: readonly (DeepPartial<TTuning> | undefined)[]): TTuning {
        return overrides.reduce<TTuning>(
            (merged, layer) => mergeDeep(merged, layer),
            this.defaults
        );
    }

    assert(name: string, tuning: TTuning): void {
        const numbers = new Map(numbersIn(tuning, ""));
        for (const [path, value] of numbers)
            if (!Number.isFinite(value))
                throw new Error(`${name}: tuning ${path} is not a finite number`);
        for (const { path, isValid, requirement } of this.rules) {
            const value = numbers.get(path);
            if (value === undefined) throw new Error(`${name}: tuning ${path} is missing`);
            if (!isValid(value)) throw new Error(`${name}: tuning ${path} ${requirement(value)}`);
        }
    }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const mergeDeep = <T>(base: T, overrides: DeepPartial<T> | undefined): T => {
    if (!overrides) return base;
    const merged: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    for (const [key, value] of Object.entries(overrides)) {
        const current = merged[key];
        merged[key] =
            isPlainObject(value) && isPlainObject(current)
                ? mergeDeep(current, value as never)
                : value;
    }
    return merged as T;
};

const numbersIn = (value: unknown, path: string): [string, number][] => {
    if (typeof value === "number") return [[path, value]];
    if (Array.isArray(value))
        return value.flatMap((item, index) => numbersIn(item, `${path}[${index}]`));
    if (isPlainObject(value))
        return Object.entries(value).flatMap(([key, item]) =>
            numbersIn(item, path ? `${path}.${key}` : key)
        );
    return [];
};

export const SHARED_TUNING_LAYER = new TuningLayer<ISharedTuning>(SHARED_TUNING);

export const KIT_TUNING_LAYER = new TuningLayer<IKitTuning>({ ...SHARED_TUNING, ...KIT_TUNING });

export const CHARACTER_TUNING_LAYER = new TuningLayer<IPipelineTuning>(PIPELINE_TUNING);

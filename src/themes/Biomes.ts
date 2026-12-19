import type {
    CoverAffinity,
    IGroundCoverSpecies,
    GroveCue,
    IBorderProfile,
    IGroveFamily,
    IPreference,
    IThemeBorder,
    IBiomeTheme,
    IThemeGroundCover,
    IThemeLandform,
    IThemeProp,
    IThemeSound,
    IThemeTrees,
    IThemeZones,
} from "@/types/themes";
import type { RingKind } from "@/types/realm";
import { degreesToRadians } from "@/lib/helpers";
import { closedRidgeLimit } from "@/constants/player";
import { BIOME_ENVIRONMENTS } from "@/themes/Environment";
import {
    CANOPY_TREES,
    PINE_TREES,
    TWISTED_TREES,
    DEAD_TREES,
    BOULDERS,
    SCAN_BOULDERS,
    ROCK_SLABS,
    ROCK_CHUNKS,
    BUSHES,
    BROAD_PLANTS,
    GRASS_TUFTS,
    UNDERGROWTH,
    FLOWERS,
    MUSHROOMS,
    PEBBLES,
    FALLEN_PETALS,
    HIGHLANDS_PINE_TREES,
    HIGHLANDS_DEAD_TREES,
    HIGHLANDS_BOULDERS,
    HIGHLANDS_LOOSE_ROCKS,
    HIGHLANDS_SCRUB,
    HIGHLANDS_GRASS,
    RUINS_COLUMNS,
    RUINS_WALLS,
    RUINS_GATEWAYS,
    RUINS_RUBBLE,
    RUINS_MONUMENTS,
} from "@/themes/PropCatalogue";

export const loadThemeRecipes = () => import("@/themes/ThemeRecipes");

const STAND_IN_LANDFORM: IThemeLandform = {
    floorBlendRadius: 44,
    floorRelief: "standIn",
    floorReliefScale: 0.028,
    openGroundReliefHeight: 1.6,
    openGroundReliefScale: 0.05,
    openGroundRampRatio: 0.7,
    minimumOpennessRatio: 0.5,
};

const WOODLAND_LANDFORM: IThemeLandform = {
    ...STAND_IN_LANDFORM,
    floorRelief: "woodland",
    openGroundReliefHeight: 5,
    openGroundReliefScale: 0.018,
};

const RIDGE_BORDER_PROFILE: IBorderProfile = {
    steepestSlopeAngle: degreesToRadians(66),
    profileHeight: 28,
    profileCurve: 1.2,
    crestWidth: 20,
    ridgeNoiseHeight: 4,
    ridgeNoiseScale: 0.012,
};

const CLIFF_BORDER_PROFILE: IBorderProfile = {
    steepestSlopeAngle: degreesToRadians(78),
    profileHeight: 40,
    profileCurve: 2,
    crestWidth: 12,
    ridgeNoiseHeight: 3,
    ridgeNoiseScale: 0.012,
};

const BANK_RIDGE_CLOSURE_SHARE = 0.9;

const BANK_BORDER_PROFILE: IBorderProfile = {
    ...RIDGE_BORDER_PROFILE,
    ridgeNoiseHeight: closedRidgeLimit("bank", RIDGE_BORDER_PROFILE) * BANK_RIDGE_CLOSURE_SHARE,
    ridgeNoiseScale: 0.009,
};

const RING_BORDER_PROFILES: Record<RingKind, IBorderProfile> = {
    vista: RIDGE_BORDER_PROFILE,
    bank: BANK_BORDER_PROFILE,
    wall: CLIFF_BORDER_PROFILE,
};

const STAND_IN_BORDER: IThemeBorder = {
    flatReach: 24,
    treelineDepth: 8,
    treelineDensity: [0.08, 0.4],
    treelineKindWeights: { vista: 0.1, bank: 1, wall: 0.15 },
    waterCourses: ["routeRiver", "spring"],
    riverReach: 0,
    waterDepth: 1.6,
    dropHeight: 70,
    dropSlopeAngle: degreesToRadians(82.7),
    stretches: RING_BORDER_PROFILES,
};

const WOODLAND_BORDER: IThemeBorder = {
    flatReach: 44,
    treelineDepth: 70,
    treelineDensity: [0.85, 1],
    treelineKindWeights: { vista: 0.05, bank: 1, wall: 0.1 },
    waterCourses: ["routeRiver", "spring"],
    riverReach: 0,
    waterDepth: 3.6,
    dropHeight: 110,
    dropSlopeAngle: degreesToRadians(74),
    stretches: RING_BORDER_PROFILES,
};

const HIGHLANDS_BORDER: IThemeBorder = {
    ...STAND_IN_BORDER,
    treelineDepth: 50,
    treelineDensity: [0.95, 1],
    treelineKindWeights: { vista: 0.05, bank: 1, wall: 0.1 },
};

const STAND_IN_ZONES: IThemeZones = {
    forestWavelength: 120,
    forestShare: 0.35,
    forestSoftness: 0.12,
    clearingRatio: 0.6,
    clearingFadeWidth: 12,
    trailForestGap: 3,
    slopeForestFade: [0.6, 1.2],
    bankReach: 14,
};

const WOODLAND_ZONES: IThemeZones = {
    ...STAND_IN_ZONES,
    forestWavelength: 140,
    forestShare: 0.55,
    clearingFadeWidth: 14,
    bankReach: 18,
};

const GROVE_RULES: Omit<IThemeTrees, "families" | "understory"> = {
    groveThreshold: 0.35,
    familyVariety: 0.25,
    bossReach: 60,
};

const ROCKY_SLOPE: [number, number] = [0.35, 0.8];

const grove = (
    species: readonly IThemeProp[],
    ...preferences: IGroveFamily["preferences"]
): IGroveFamily => ({ species, preferences });

const HIGH_GROUND: IPreference<GroveCue> = { cue: "familyBand", target: 1, weight: 1 };

const LOW_GROUND: IPreference<GroveCue> = { cue: "familyBand", target: 0.25, weight: 1 };

const BY_WATER: IPreference<GroveCue> = { cue: "wetness", target: 1, weight: 1.2 };

const NEAR_BOSS: IPreference<GroveCue> = { cue: "bossProximity", target: 1, weight: 2 };

const OPEN_GROUND: CoverAffinity = { forest: [0.35, 0.1] };

const MEADOW: CoverAffinity = { forest: [0.3, 0.05], clearing: [0, 0.6] };

const UNDER_TREES: CoverAffinity = { forest: [0.3, 0.7] };

const DEEP_FOREST: CoverAffinity = { forest: [0.5, 0.85] };

const CONIFER_FLOOR_GRASS: CoverAffinity = { forest: [0.55, 0.15, 0.7] };

const NO_SOUND: IThemeSound = { ambience: null, cues: {} };

const coverPatches = (
    props: readonly IThemeProp[],
    affinity: CoverAffinity,
    patchSpacing: number,
    patchChance: number
): IGroundCoverSpecies => ({ props, affinity, patchSpacing, patchChance });

const GRASS_COVER = coverPatches(GRASS_TUFTS, OPEN_GROUND, 42, 0.5);

const FLOWER_COVER = coverPatches(FLOWERS, MEADOW, 48, 0.4);

const UNDERGROWTH_COVER = coverPatches(UNDERGROWTH, UNDER_TREES, 32, 0.5);

const MUSHROOM_COVER = coverPatches(MUSHROOMS, DEEP_FOREST, 48, 0.35);

const BROADLEAF_UNDERSTORY: readonly IThemeProp[] = [...BUSHES, ...BROAD_PLANTS];

const FOREST_CLUTTER: readonly IThemeProp[] = [...UNDERGROWTH, ...MUSHROOMS];

const STAND_IN_GROUND_COVER: IThemeGroundCover = {
    grass: { forest: [0.55, 0.15, 0.3] },
    flowers: { affinity: OPEN_GROUND, palette: ["#e6cf6e", "#ece6d6", "#a796c4"], coverage: 0.9 },
    forestFloor: { litterColor: "#685638", mossColor: "#55693a", strength: 0.75 },
    windStrength: 1,
    species: [],
    hostClutter: [],
};

const WOODLAND_THEME: IBiomeTheme = {
    zones: WOODLAND_ZONES,
    trees: {
        ...GROVE_RULES,
        families: [
            grove(CANOPY_TREES, LOW_GROUND),
            grove(PINE_TREES, HIGH_GROUND),
            grove(TWISTED_TREES, BY_WATER),
            grove(DEAD_TREES, NEAR_BOSS),
        ],
        understory: BROADLEAF_UNDERSTORY,
    },
    rocks: {
        boulders: [...BOULDERS, ...SCAN_BOULDERS],
        debris: [...ROCK_SLABS, ...ROCK_CHUNKS, ...PEBBLES, ...FALLEN_PETALS],
        rockySlope: ROCKY_SLOPE,
    },
    groundCover: {
        ...STAND_IN_GROUND_COVER,
        flowers: {
            affinity: OPEN_GROUND,
            palette: ["#e3c95f", "#efe9dc", "#9f8fc2"],
            coverage: 0.8,
        },
        forestFloor: { litterColor: "#6e5638", mossColor: "#56703a", strength: 0.8 },
        windStrength: 0.8,
        species: [GRASS_COVER, FLOWER_COVER, UNDERGROWTH_COVER, MUSHROOM_COVER],
        hostClutter: FOREST_CLUTTER,
    },
    eraFit: { pin: "first", weights: { intensity: -1 } },
    landform: WOODLAND_LANDFORM,
    border: WOODLAND_BORDER,
    recipes: () => loadThemeRecipes().then(({ WOODLAND_RECIPES }) => WOODLAND_RECIPES),
    life: ["mist", "lightShafts", "fireflies", "fallingLeaves", "gustLeaves", "butterflies"],
    beacon: "woodlandBeacon",
    sound: NO_SOUND,
    environment: BIOME_ENVIRONMENTS.woodland,
};

const HIGHLANDS_THEME: IBiomeTheme = {
    zones: STAND_IN_ZONES,
    trees: {
        ...GROVE_RULES,
        families: [
            grove(HIGHLANDS_PINE_TREES, HIGH_GROUND),
            grove(HIGHLANDS_DEAD_TREES, LOW_GROUND),
            grove(TWISTED_TREES, BY_WATER),
        ],
        understory: [...HIGHLANDS_SCRUB],
    },
    rocks: {
        boulders: [...HIGHLANDS_BOULDERS],
        debris: [...HIGHLANDS_LOOSE_ROCKS, ...PEBBLES],
        rockySlope: ROCKY_SLOPE,
    },
    groundCover: {
        ...STAND_IN_GROUND_COVER,
        flowers: {
            affinity: OPEN_GROUND,
            palette: ["#9a7aad", "#d4b44c", "#e6e2d6"],
            coverage: 0.7,
        },
        grass: CONIFER_FLOOR_GRASS,
        windStrength: 1.3,
        species: [
            coverPatches([...HIGHLANDS_GRASS, ...GRASS_TUFTS], OPEN_GROUND, 42, 0.5),
            coverPatches([...HIGHLANDS_GRASS, ...HIGHLANDS_SCRUB], UNDER_TREES, 32, 0.5),
        ],
    },
    eraFit: { pin: "last", weights: { intensity: 1 } },
    landform: STAND_IN_LANDFORM,
    border: STAND_IN_BORDER,
    recipes: () => loadThemeRecipes().then(({ HIGHLANDS_RECIPES }) => HIGHLANDS_RECIPES),
    life: ["mist", "lightShafts", "fallingLeaves", "gustLeaves", "butterflies"],
    beacon: "highlandsBeacon",
    sound: NO_SOUND,
    environment: BIOME_ENVIRONMENTS.highlands,
};

const RUINS_THEME: IBiomeTheme = {
    zones: STAND_IN_ZONES,
    trees: {
        ...GROVE_RULES,
        families: [grove(DEAD_TREES, LOW_GROUND), grove(TWISTED_TREES, BY_WATER)],
        understory: BROADLEAF_UNDERSTORY,
    },
    rocks: {
        boulders: [...RUINS_COLUMNS, ...RUINS_WALLS, ...RUINS_GATEWAYS, ...RUINS_MONUMENTS],
        debris: [...RUINS_RUBBLE],
        rockySlope: ROCKY_SLOPE,
    },
    groundCover: {
        ...STAND_IN_GROUND_COVER,
        species: [UNDERGROWTH_COVER, MUSHROOM_COVER, FLOWER_COVER],
        hostClutter: FOREST_CLUTTER,
    },
    eraFit: { pin: null, weights: { vanishedShare: 1 } },
    landform: STAND_IN_LANDFORM,
    border: STAND_IN_BORDER,
    recipes: () => loadThemeRecipes().then(({ RUINS_RECIPES }) => RUINS_RECIPES),
    life: ["lightShafts", "embers", "fallingLeaves", "gustLeaves", "gustDust"],
    beacon: "ruinsBeacon",
    sound: NO_SOUND,
    environment: BIOME_ENVIRONMENTS.ruins,
};

const SETTLEMENT_THEME: IBiomeTheme = {
    zones: STAND_IN_ZONES,
    trees: {
        ...GROVE_RULES,
        families: [grove(CANOPY_TREES, LOW_GROUND), grove(PINE_TREES, HIGH_GROUND)],
        understory: BROADLEAF_UNDERSTORY,
    },
    rocks: { boulders: [], debris: [...ROCK_SLABS, ...PEBBLES], rockySlope: ROCKY_SLOPE },
    groundCover: {
        ...STAND_IN_GROUND_COVER,
        grass: CONIFER_FLOOR_GRASS,
        species: [GRASS_COVER, FLOWER_COVER, UNDERGROWTH_COVER],
    },
    eraFit: { pin: null, weights: { growth: 1 } },
    landform: STAND_IN_LANDFORM,
    border: HIGHLANDS_BORDER,
    recipes: () => loadThemeRecipes().then(({ SETTLEMENT_RECIPES }) => SETTLEMENT_RECIPES),
    life: ["lightShafts", "fallingLeaves", "gustLeaves", "butterflies"],
    beacon: "settlementBeacon",
    sound: NO_SOUND,
    environment: BIOME_ENVIRONMENTS.settlement,
};

export const BIOME_THEMES = {
    woodland: WOODLAND_THEME,
    settlement: SETTLEMENT_THEME,
    ruins: RUINS_THEME,
    highlands: HIGHLANDS_THEME,
} satisfies Record<string, IBiomeTheme>;

export type ThemeId = keyof typeof BIOME_THEMES;

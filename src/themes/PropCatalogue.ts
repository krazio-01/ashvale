import { keysOf } from "@/lib/helpers";
import { PropLayer, type PropColliderShape } from "@/types/world";
import type { IThemeProp } from "@/types/themes";
import { MODELS, type ModelCategory, type ModelName, type ModelPath } from "@/constants/models";

const MODEL_PATHS_BY_NAME = new Map<string, ModelPath>();
for (const path of keysOf(MODELS)) {
    const { category, name } = MODELS[path];
    const key = `${category}/${name}`;
    if (!MODEL_PATHS_BY_NAME.has(key)) MODEL_PATHS_BY_NAME.set(key, path);
}

const propVariants = <TCategory extends ModelCategory>(
    category: TCategory,
    variants: PropVariant<TCategory>[],
    layer: PropLayer,
    footprintRadius: number,
    [minimumScale, maximumScale]: [number, number],
    options: IPropVariantOptions = {}
): IThemeProp[] =>
    variants.map((variant) => {
        const { name, groundOffset } =
            typeof variant === "string"
                ? { name: variant, groundOffset: options.groundOffset }
                : variant;
        const modelPath = modelPathFor(category, name);
        const { unitScale } = MODELS[modelPath];

        return {
            modelPath,
            layer,
            footprintRadius,
            scaleRange: [minimumScale * unitScale, maximumScale * unitScale],
            groundOffset,
            rotationSteps: options.rotationSteps,
            collides: options.collides,
            colliderShape: options.colliderShape,
            slopeLimit: options.slopeLimit,
        };
    });

export const CANOPY_TREES = propVariants(
    "woodland",
    ["CommonTree_1", "CommonTree_2", "CommonTree_3", "CommonTree_4", "CommonTree_5"],
    PropLayer.Canopy,
    0.9,
    [0.8, 1.3]
);

export const PINE_TREES = propVariants(
    "woodland",
    ["Pine_1", "Pine_2", "Pine_3", "Pine_4", "Pine_5"],
    PropLayer.Canopy,
    0.8,
    [0.9, 1.4]
);

export const TWISTED_TREES = propVariants(
    "woodland",
    ["TwistedTree_1", "TwistedTree_2", "TwistedTree_3", "TwistedTree_4", "TwistedTree_5"],
    PropLayer.Canopy,
    0.95,
    [0.7, 1.15]
);

export const DEAD_TREES = propVariants(
    "woodland",
    ["DeadTree_1", "DeadTree_2", "DeadTree_3", "DeadTree_4", "DeadTree_5"],
    PropLayer.Canopy,
    0.7,
    [0.7, 1.1]
);

export const BOULDERS = propVariants(
    "woodland",
    ["Rock_Medium_1", "Rock_Medium_2", "Rock_Medium_3"],
    PropLayer.Rock,
    0.8,
    [0.7, 1.3]
);

export const SCAN_BOULDERS = [
    ...propVariants("nature/boulders", ["BoulderJagged"], PropLayer.Rock, 0.9, [0.6, 1]),
    ...propVariants("nature/boulders", ["BoulderSlab"], PropLayer.Rock, 1.4, [0.5, 0.8]),
];

export const ROCK_SLABS = propVariants(
    "woodland",
    ["RockPath_Round_Wide", "RockPath_Round_Thin", "RockPath_Square_Wide", "RockPath_Square_Thin"],
    PropLayer.Debris,
    1.2,
    [0.8, 1.35]
);

export const ROCK_CHUNKS = propVariants(
    "woodland",
    [
        "RockPath_Round_Small_1",
        "RockPath_Round_Small_2",
        "RockPath_Round_Small_3",
        "RockPath_Square_Small_1",
        "RockPath_Square_Small_2",
        "RockPath_Square_Small_3",
    ],
    PropLayer.Debris,
    0.6,
    [0.7, 1.15]
);

export const BUSHES = propVariants(
    "woodland",
    ["Bush_Common", "Bush_Common_Flowers"],
    PropLayer.Understory,
    0.55,
    [0.8, 1.35],
    { groundOffset: -0.25 }
);

export const BROAD_PLANTS = propVariants(
    "woodland",
    ["Plant_1_Big", "Plant_7_Big"],
    PropLayer.Understory,
    0.4,
    [0.8, 1.25],
    { groundOffset: -0.08 }
);

export const GRASS_TUFTS = propVariants(
    "woodland",
    ["Grass_Common_Short", "Grass_Common_Tall", "Grass_Wispy_Short", "Grass_Wispy_Tall"],
    PropLayer.Groundcover,
    0.25,
    [0.8, 1.4]
);

export const UNDERGROWTH = propVariants(
    "woodland",
    ["Fern_1", "Plant_1", "Clover_1", "Clover_2", { name: "Plant_7", groundOffset: -0.08 }],
    PropLayer.Groundcover,
    0.28,
    [0.8, 1.3]
);

export const FLOWERS = propVariants(
    "woodland",
    ["Flower_3_Group", "Flower_3_Single", "Flower_4_Group", "Flower_4_Single"],
    PropLayer.Groundcover,
    0.22,
    [0.8, 1.3]
);

export const MUSHROOMS = propVariants(
    "woodland",
    ["Mushroom_Common", "Mushroom_Laetiporus"],
    PropLayer.Groundcover,
    0.2,
    [0.7, 1.2]
);

export const PEBBLES = propVariants(
    "woodland",
    [
        "Pebble_Round_1",
        "Pebble_Round_2",
        "Pebble_Round_3",
        "Pebble_Round_4",
        "Pebble_Round_5",
        "Pebble_Square_1",
        "Pebble_Square_2",
        "Pebble_Square_3",
        "Pebble_Square_4",
        "Pebble_Square_5",
        "Pebble_Square_6",
    ],
    PropLayer.Debris,
    0.2,
    [0.7, 1.3]
);

export const FALLEN_PETALS = propVariants(
    "woodland",
    ["Petal_1", "Petal_2", "Petal_3", "Petal_4", "Petal_5"],
    PropLayer.Debris,
    0.15,
    [0.8, 1.4]
);

export const HIGHLANDS_PINE_TREES = propVariants(
    "nature/highlands",
    ["PineTree_1", "PineTree_2", "PineTree_3", "PineTree_4", "PineTree_5"],
    PropLayer.Canopy,
    0.5,
    [1.0, 1.7]
);

export const HIGHLANDS_DEAD_TREES = propVariants(
    "nature/highlands",
    [
        "DeadTree_1",
        "DeadTree_2",
        "DeadTree_3",
        "DeadTree_4",
        "DeadTree_5",
        "DeadTree_6",
        "DeadTree_7",
        "DeadTree_8",
        "DeadTree_9",
        "DeadTree_10",
    ],
    PropLayer.Canopy,
    0.5,
    [0.8, 1.4]
);

const HIGHLANDS_ROCKS: ModelName<"nature/highlands">[] = [
    "Rock_1",
    "Rock_2",
    "Rock_3",
    "Rock_4",
    "Rock_5",
];

export const HIGHLANDS_BOULDER_SCALE: [number, number] = [2.2, 4.2];

export const HIGHLANDS_BOULDERS = propVariants(
    "nature/highlands",
    HIGHLANDS_ROCKS,
    PropLayer.Rock,
    0.22,
    HIGHLANDS_BOULDER_SCALE
);

export const HIGHLANDS_LOOSE_ROCKS = propVariants(
    "nature/highlands",
    HIGHLANDS_ROCKS,
    PropLayer.Debris,
    0.22,
    [0.6, 1.6]
);

export const HIGHLANDS_SCRUB = propVariants(
    "nature/highlands",
    [
        { name: "Bush", groundOffset: 0.08 },
        { name: "Bush_Small", groundOffset: 0.25 },
        { name: "Bush_Large", groundOffset: 0.18 },
    ],
    PropLayer.Understory,
    0.6,
    [0.7, 1.25]
);

export const HIGHLANDS_GRASS = propVariants(
    "nature/highlands",
    ["Grass_Small", "Grass_Large"],
    PropLayer.Groundcover,
    0.25,
    [0.9, 1.7]
);

export const RUINS_COLUMNS = propVariants(
    "buildings/ruins",
    ["Column_Round", "Column_Square"],
    PropLayer.Rock,
    0.3,
    [0.9, 1.1]
);

export const RUINS_WALLS = propVariants(
    "buildings/ruins",
    ["Wall_Broken", "Arch_Gothic", "Arch_Round", "Support_Center", "Support_Left", "Support_Right"],
    PropLayer.Rock,
    1.0,
    [0.9, 1.1],
    { rotationSteps: 4 }
);

export const RUINS_GATEWAYS = propVariants(
    "buildings/ruins",
    ["Wall_ArchRound_Broken", "Wall_ArchRound_Overgrown", "Wall_ArchRound_Overgrown_Broken"],
    PropLayer.Rock,
    2.1,
    [0.9, 1.1],
    { rotationSteps: 4 }
);

export const RUINS_RUBBLE = propVariants(
    "buildings/ruins",
    ["Brick", "Bricks"],
    PropLayer.Debris,
    0.4,
    [0.8, 1.2]
);

export const RUINS_MONUMENTS = propVariants(
    "buildings/ruins",
    ["Statue_Fox", "Statue_Stag"],
    PropLayer.Rock,
    1.2,
    [0.9, 1.15]
);

type PropVariant<TCategory extends ModelCategory> =
    ModelName<TCategory> | { name: ModelName<TCategory>; groundOffset: number };

interface IPropVariantOptions {
    groundOffset?: number;
    rotationSteps?: number;
    collides?: boolean;
    colliderShape?: PropColliderShape;
    slopeLimit?: number;
}

function modelPathFor(category: ModelCategory, name: string): ModelPath {
    const path = MODEL_PATHS_BY_NAME.get(`${category}/${name}`);
    if (path === undefined) throw new Error(`no cooked model ${category}/${name} in MODELS`);
    return path;
}

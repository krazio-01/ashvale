import type { Vector2Tuple, Vector3Tuple } from "three";
import type { KitModuleRole } from "@/types/world";
import { valueInRange } from "@/lib/helpers";
import type {
    IHouseStorey,
    IHouseRow,
    IHouseDesign,
    IKitModule,
    KitMaterial,
    ICutPlan,
    KitPart,
    IKitCutChecks,
    IKitRecipe,
    IKitJitter,
    IKitNoise,
} from "../AssetManifest";
import type { IFarVersion } from "../AssetCategories";
import { prop, goodsSocket, seededBy } from "./KitPartBuilders";

export const timberStorey = (
    windows: IHouseStorey["windows"],
    jettyMetres = 0,
    heightMetres = 2.8
): IHouseStorey => ({ heightMetres, wall: "timber", jettyMetres, windows, door: false });

export const HOUSE_DESIGNS: readonly IHouseRow[] = [
    {
        name: "cottage",
        design: {
            widthMetres: 6,
            depthMetres: 5,
            plinthMetres: 0.35,
            storeys: [
                {
                    heightMetres: 2.9,
                    wall: "stone",
                    jettyMetres: 0,
                    windows: [2, 1, 2],
                    door: true,
                },
            ],
            roof: {
                form: "gable",
                ridge: "across",
                pitchDegrees: 50,
                overhangMetres: 0.5,
                material: "thatch",
            },
            plaster: "plasterCream",
            shutters: "shutterGreen",
            chimneys: [[-1.9, -0.6]],
            sign: false,
            flowerBoxes: false,
            foundation: "plinth",
            condition: "fresh",
        },
    },
    {
        name: "timberHouse",
        design: {
            widthMetres: 7,
            depthMetres: 6,
            plinthMetres: 0.35,
            storeys: [
                { heightMetres: 3, wall: "stone", jettyMetres: 0, windows: [2, 2, 2], door: true },
                timberStorey([3, 2, 3], 0.5),
            ],
            roof: {
                form: "gable",
                ridge: "across",
                pitchDegrees: 48,
                overhangMetres: 0.45,
                material: "tiles",
            },
            plaster: "plasterCream",
            shutters: "shutterGreen",
            chimneys: [[2.4, -0.8]],
            sign: false,
            flowerBoxes: true,
            foundation: "plinth",
            condition: "fresh",
        },
    },
    {
        name: "tallTownhouse",
        design: {
            widthMetres: 5,
            depthMetres: 6,
            plinthMetres: 0.3,
            storeys: [
                { heightMetres: 3, wall: "timber", jettyMetres: 0, windows: [1, 2, 1], door: true },
                timberStorey([2, 2, 2], 0.4),
                timberStorey([2, 2, 2], 0.4, 2.6),
            ],
            roof: {
                form: "gable",
                ridge: "along",
                pitchDegrees: 55,
                overhangMetres: 0.4,
                material: "slate",
            },
            plaster: "plasterOchre",
            shutters: "shutterRed",
            chimneys: [[1.4, -1.6]],
            sign: true,
            flowerBoxes: true,
            foundation: "plinth",
            condition: "fresh",
        },
    },
    {
        name: "shopHouse",
        design: {
            widthMetres: 8,
            depthMetres: 6,
            plinthMetres: 0.3,
            storeys: [
                { heightMetres: 3, wall: "timber", jettyMetres: 0, windows: [3, 2, 2], door: true },
                timberStorey([4, 2, 3], 0.55),
            ],
            roof: {
                form: "gable",
                ridge: "across",
                pitchDegrees: 45,
                overhangMetres: 0.5,
                material: "tiles",
            },
            plaster: "plasterWhite",
            shutters: "shutterBlue",
            chimneys: [[-2.6, -0.7]],
            sign: true,
            flowerBoxes: true,
            foundation: "plinth",
            condition: "fresh",
        },
    },
    {
        name: "millHouse",
        design: {
            widthMetres: 8,
            depthMetres: 7,
            plinthMetres: 0.4,
            storeys: [
                {
                    heightMetres: 3.2,
                    wall: "stone",
                    jettyMetres: 0,
                    windows: [2, 2, 2],
                    door: true,
                },
                {
                    heightMetres: 2.6,
                    wall: "plank",
                    jettyMetres: 0,
                    windows: [2, 1, 2],
                    door: false,
                },
            ],
            roof: {
                form: "gable",
                ridge: "across",
                pitchDegrees: 40,
                overhangMetres: 0.55,
                material: "slate",
            },
            plaster: "plasterCream",
            shutters: "shutterRed",
            roosts: true,
            chimneys: [[-2.8, 0.6]],
            sign: false,
            flowerBoxes: false,
            foundation: "plinth",
            condition: "fresh",
        },
    },
    {
        name: "longHall",
        design: {
            widthMetres: 10,
            depthMetres: 6,
            plinthMetres: 0.35,
            storeys: [
                { heightMetres: 3, wall: "stone", jettyMetres: 0, windows: [4, 2, 4], door: true },
                timberStorey([5, 2, 5]),
            ],
            roof: {
                form: "gable",
                ridge: "across",
                pitchDegrees: 45,
                overhangMetres: 0.5,
                material: "tiles",
            },
            plaster: "plasterOchre",
            shutters: "shutterGreen",
            roosts: true,
            chimneys: [
                [-3.2, -0.7],
                [3.2, -0.7],
            ],
            sign: false,
            flowerBoxes: true,
            foundation: "plinth",
            condition: "fresh",
        },
    },
    {
        name: "bellTower",
        design: {
            widthMetres: 4.6,
            depthMetres: 4.6,
            plinthMetres: 0.5,
            storeys: [
                {
                    heightMetres: 3.4,
                    wall: "stone",
                    jettyMetres: 0,
                    windows: [0, 1, 1],
                    door: true,
                },
                {
                    heightMetres: 3.2,
                    wall: "stone",
                    jettyMetres: 0,
                    windows: [1, 1, 1],
                    door: false,
                },
                {
                    heightMetres: 3.2,
                    wall: "stone",
                    jettyMetres: 0,
                    windows: [1, 1, 1],
                    door: false,
                },
                timberStorey([2, 2, 2], 0, 2.6),
            ],
            roof: {
                form: "gable",
                ridge: "along",
                pitchDegrees: 60,
                overhangMetres: 0.45,
                material: "slate",
            },
            plaster: "plasterWhite",
            shutters: "shutterRed",
            roosts: true,
            chimneys: [],
            sign: false,
            flowerBoxes: false,
            foundation: "plinth",
            condition: "fresh",
        },
    },
    {
        name: "teaHall",
        design: {
            widthMetres: 7,
            depthMetres: 7,
            plinthMetres: 0.9,
            storeys: [
                {
                    heightMetres: 3.4,
                    wall: "lacquer",
                    jettyMetres: 0,
                    windows: [2, 2, 2],
                    door: true,
                },
            ],
            roof: {
                form: "hip",
                ridge: "across",
                pitchDegrees: 28,
                overhangMetres: 1.1,
                material: "greyTiles",
            },
            plaster: "plasterWhite",
            shutters: "shutterRed",
            roosts: true,
            chimneys: [],
            sign: false,
            flowerBoxes: false,
            foundation: "stepped",
            condition: "fresh",
        },
    },
];

export const houseVariant = (
    base: string,
    suffix: string,
    change: (design: IHouseDesign) => IHouseDesign,
    rows: readonly IHouseRow[] = HOUSE_DESIGNS
): IHouseRow => {
    const row = rows.find((candidate) => candidate.name === base);
    if (!row) throw new Error(`no house design ${base}`);
    return { name: `${base}${suffix}`, design: change(row.design) };
};

export const PALISADE = prop("palisade", [
    {
        shape: "cylinder",
        radius: 0.13,
        height: 2.4,
        sides: 7,
        material: "logs",
        at: [-1.69, 0, 0],
        bevelMetres: 0,
        repeat: { mode: "line", count: 14, step: [0.26, 0, 0] },
    },
    {
        shape: "lathe",
        profile: [
            [0.13, 0],
            [0, 0.35],
        ],
        sides: 7,
        material: "logs",
        at: [-1.69, 2.4, 0],
        bevelMetres: 0,
        repeat: { mode: "line", count: 14, step: [0.26, 0, 0] },
    },
    {
        shape: "box",
        size: [3.7, 0.14, 0.12],
        material: "timber",
        at: [0, 0.6, -0.19],
        bevelMetres: 0,
        repeat: { mode: "line", count: 2, step: [0, 1.2, 0] },
    },
]);

export const YARD_GOODS: readonly IKitModule[] = [
    prop(
        "workbench",
        [
            {
                shape: "box",
                size: [1.8, 0.08, 0.7],
                material: "planks",
                at: [0, 0.82, 0],
                bevelMetres: 0,
            },
            {
                shape: "box",
                size: [0.1, 0.82, 0.1],
                material: "timber",
                at: [-0.8, 0, -0.28],
                bevelMetres: 0,
                repeat: {
                    mode: "grid",
                    count: [2, 2],
                    step: [
                        [1.6, 0, 0],
                        [0, 0, 0.56],
                    ],
                },
            },
            {
                shape: "box",
                size: [1.6, 0.05, 0.5],
                material: "planks",
                at: [0, 0.25, 0],
                bevelMetres: 0,
            },
        ],
        [-0.55, 0, 0.55].map((x) => goodsSocket([x, 0.89, 0]))
    ),
    prop("toolRack", [
        {
            shape: "box",
            size: [0.1, 1.8, 0.1],
            material: "timber",
            at: [-0.7, 0, 0],
            bevelMetres: 0,
            repeat: { mode: "line", count: 2, step: [1.4, 0, 0] },
        },
        {
            shape: "box",
            size: [1.6, 0.1, 0.08],
            material: "timber",
            at: [0, 1.5, 0],
            bevelMetres: 0,
        },
        {
            shape: "cylinder",
            radius: 0.025,
            height: 1.15,
            sides: 6,
            material: "timber",
            at: [-0.5, 0.3, 0.07],
            bevelMetres: 0,
            repeat: { mode: "line", count: 5, step: [0.25, 0, 0] },
        },
        {
            shape: "box",
            size: [0.18, 0.1, 0.04],
            material: "iron",
            at: [-0.5, 1.35, 0.07],
            bevelMetres: 0,
            repeat: { mode: "line", count: 5, step: [0.25, 0, 0] },
        },
    ]),
    prop("chopBlock", [
        {
            shape: "cylinder",
            radius: 0.3,
            height: 0.5,
            sides: 10,
            material: "logs",
            at: [0, 0, 0],
            bevelMetres: 0,
        },
        {
            shape: "cylinder",
            radius: 0.025,
            height: 0.7,
            sides: 6,
            material: "timber",
            at: [0.05, 0.48, 0],
            rotationDegrees: [0, 0, -35],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [0.04, 0.12, 0.16],
            material: "iron",
            at: [0.02, 0.46, 0],
            bevelMetres: 0,
        },
    ]),
    prop("crateStack", [
        { shape: "box", size: [0.6, 0.5, 0.6], material: "planks", at: [0, 0, 0], bevelMetres: 0 },
        {
            shape: "box",
            size: [0.6, 0.5, 0.6],
            material: "planks",
            at: [0.66, 0, 0.05],
            rotationDegrees: [0, 8, 0],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [0.55, 0.45, 0.55],
            material: "planks",
            at: [0.3, 0.5, 0],
            rotationDegrees: [0, -6, 0],
            bevelMetres: 0,
        },
    ]),
    prop("waterBarrel", [
        {
            shape: "lathe",
            profile: [
                [0, 0],
                [0.3, 0],
                [0.36, 0.25],
                [0.38, 0.45],
                [0.36, 0.65],
                [0.3, 0.9],
                [0, 0.9],
            ],
            sides: 12,
            material: "planks",
            at: [0, 0, 0],
            bevelMetres: 0,
        },
        {
            shape: "cylinder",
            radius: 0.385,
            height: 0.04,
            sides: 12,
            material: "iron",
            at: [0, 0.2, 0],
            bevelMetres: 0,
            repeat: { mode: "line", count: 2, step: [0, 0.48, 0] },
        },
    ]),
    prop("basket", [
        {
            shape: "lathe",
            profile: [
                [0, 0],
                [0.18, 0],
                [0.24, 0.28],
                [0, 0.28],
            ],
            sides: 10,
            material: "thatch",
            at: [0, 0, 0],
            bevelMetres: 0,
        },
        {
            shape: "lathe",
            profile: [
                [0.22, 0],
                [0.12, 0.1],
                [0, 0.13],
            ],
            sides: 8,
            material: "flowers",
            at: [0, 0.27, 0],
            bevelMetres: 0,
        },
    ]),
    prop("jug", [
        {
            shape: "lathe",
            profile: [
                [0, 0],
                [0.09, 0],
                [0.12, 0.12],
                [0.08, 0.25],
                [0.05, 0.3],
                [0.06, 0.33],
                [0, 0.33],
            ],
            sides: 10,
            material: "tiles",
            at: [0, 0, 0],
            bevelMetres: 0,
        },
    ]),
];

export const ARMS_GOODS: readonly IKitModule[] = [
    prop("weaponRack", [
        {
            shape: "box",
            size: [0.1, 1.6, 0.1],
            material: "timber",
            at: [-0.7, 0, 0],
            bevelMetres: 0,
            repeat: { mode: "line", count: 2, step: [1.4, 0, 0] },
        },
        {
            shape: "box",
            size: [1.6, 0.08, 0.3],
            material: "timber",
            at: [0, 0.25, 0],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [1.6, 0.1, 0.08],
            material: "timber",
            at: [0, 1.4, 0],
            bevelMetres: 0,
        },
        {
            shape: "cylinder",
            radius: 0.025,
            height: 1.9,
            sides: 6,
            material: "timber",
            at: [-0.5, 0.28, 0.08],
            bevelMetres: 0,
            repeat: { mode: "line", count: 5, step: [0.25, 0, 0] },
        },
        {
            shape: "lathe",
            profile: [
                [0.04, 0],
                [0, 0.22],
            ],
            sides: 4,
            material: "iron",
            at: [-0.5, 2.18, 0.08],
            bevelMetres: 0,
            repeat: { mode: "line", count: 5, step: [0.25, 0, 0] },
        },
    ]),
    prop(
        "brazier",
        [
            {
                shape: "box",
                size: [0.06, 0.9, 0.06],
                material: "iron",
                at: [0, 0, 0],
                bevelMetres: 0,
                repeat: { mode: "ring", count: 3, radius: 0.22 },
            },
            {
                shape: "lathe",
                profile: [
                    [0, 0],
                    [0.18, 0],
                    [0.34, 0.22],
                    [0.3, 0.24],
                    [0, 0.06],
                ],
                sides: 10,
                material: "iron",
                at: [0, 0.85, 0],
                bevelMetres: 0,
            },
        ],
        [{ name: "fire", at: [0, 0.95, 0] }]
    ),
];

const STEP_SLAB = {
    widthMetres: 1.2,
    heightMetres: 0.3,
    depthMetres: 0.6,
    chipMetres: [0.03, 0.12] satisfies Vector2Tuple,
};

const stepSlab = (name: string): IKitModule => {
    const nextRandom = seededBy(name);
    const halfWidth = STEP_SLAB.widthMetres / 2;
    const chip = () => valueInRange(STEP_SLAB.chipMetres, nextRandom());
    const top = STEP_SLAB.heightMetres;
    return prop(name, [
        {
            shape: "extrude",
            profile: [
                [-halfWidth, 0],
                [halfWidth, 0],
                [halfWidth, top - chip()],
                [halfWidth - chip(), top],
                [chip() - halfWidth, top - chip() / 3],
                [-halfWidth, top - chip()],
            ],
            depth: STEP_SLAB.depthMetres,
            material: "stone",
            at: [0, 0, -STEP_SLAB.depthMetres / 2],
            bevelMetres: 0.02,
        },
    ]);
};

export const CLIMB_STONES: readonly IKitModule[] = ["stepSlabA", "stepSlabB", "stepSlabC"].map(
    stepSlab
);

export const stoneStorey = (
    windows: IHouseStorey["windows"],
    heightMetres: number,
    door = false
): IHouseStorey => ({ heightMetres, wall: "stone", jettyMetres: 0, windows, door });

export const KIT_FAR_VERSION: IFarVersion = {
    ratio: 0.3,
    errorMetres: 0.2,
    minimumHeightMetres: 0,
};

export const KIT_MATERIALS = {
    hessianCanvas: {
        kind: "baked",
        texture: "hessian_230",
        reliefMetres: 0.003,
        tileScale: 1,
        macroVariation: 0,
    },
    brownBark: {
        kind: "baked",
        texture: "bark_brown_02",
        reliefMetres: 0.01,
        tileScale: 1,
        macroVariation: 0,
    },
    mossyRock: {
        kind: "baked",
        texture: "mossy_rock",
        reliefMetres: 0.008,
        tileScale: 1,
        macroVariation: 0,
    },
    dressedStone: {
        kind: "baked",
        texture: "rock_08",
        reliefMetres: 0.01,
        tileScale: 1,
        macroVariation: 0,
    },
    cliffRock: {
        kind: "baked",
        texture: "rock_face_03",
        reliefMetres: 0.03,
        tileScale: 2.5,
        macroVariation: 0.35,
    },
    treeLeaves: {
        kind: "cutout",
        image: "environment/Stylized Nature MegaKit[Standard]/Textures/Leaves_NormalTree_C.png",
        alphaCutoff: 0.2,
    },
    lacquerWood: {
        kind: "baked",
        texture: "lacquered_cherry_wood",
        reliefMetres: 0.004,
        tileScale: 1,
        macroVariation: 0.15,
        tint: "#a3301f",
    },
    roofTiles: {
        kind: "baked",
        texture: "grey_roof_tiles",
        reliefMetres: 0.02,
        tileScale: 1,
        macroVariation: 0.2,
    },
    templeStone: {
        kind: "baked",
        texture: "japanese_stone_wall",
        reliefMetres: 0.015,
        tileScale: 1,
        macroVariation: 0.25,
    },
    templePaving: {
        kind: "baked",
        texture: "stone_tiles",
        reliefMetres: 0.01,
        tileScale: 1,
        macroVariation: 0.2,
    },
    weatheredPlanks: {
        kind: "baked",
        texture: "weathered_planks",
        reliefMetres: 0.008,
        tileScale: 1,
        macroVariation: 0.2,
    },
} as const satisfies Record<string, KitMaterial>;

const ROCK_SOURCES = {
    face1: { source: "environment/polyhaven/rock_face_01/rock_face_01_1k.gltf", object: 0 },
    face2: { source: "environment/polyhaven/rock_face_02/rock_face_02_1k.gltf", object: 0 },
    mossSet: {
        source: "environment/polyhaven/rock_moss_set_01/rock_moss_set_01_1k.gltf",
        object: 0,
    },
    boulder: { source: "environment/polyhaven/boulder_01/boulder_01_1k.gltf", object: 0 },
} as const;

const rockCut = (
    size: Vector3Tuple,
    plan: ICutPlan,
    placement: { at?: Vector3Tuple; rotationDegrees?: Vector3Tuple } = {}
): KitPart => ({
    shape: "cut",
    size,
    ...plan,
    material: "rock",
    at: placement.at ?? [0, 0, 0],
    ...(placement.rotationDegrees ? { rotationDegrees: placement.rotationDegrees } : {}),
    bevelMetres: 0,
});

const ROCK_CUT_SIZES = {
    narrow: [1.85, 2.41, 1.93],
    wide: [3.65, 3.32, 2.76],
    ledge: [2.31, 1.5, 1.96],
    lip: [3.34, 0.82, 2.22],
    cornerOuter: [2.57, 2.13, 2.14],
    cornerInner: [2.48, 2.24, 3.1],
    overhang: [3.17, 1.56, 3.3],
    pillar: [0.68, 3.29, 0.91],
    scree: [1.5, 1.12, 2.11],
    rock: [2.08, 1.11, 2.12],
    stackLower: [2.31, 1.47, 1.96],
    stackUpper: [1.49, 2.33, 1.51],
} as const satisfies Record<string, Vector3Tuple>;

const ROCK_CUT_PLANS = {
    narrow: {
        ...ROCK_SOURCES.face1,
        alongMetres: [-1.2, 1],
        bottomMetres: 0.7,
        topMetres: 3.3,
        sourceScale: 1.15,
        sourceTiltDegrees: 26,
        triangles: 260,
    },
    wide: {
        ...ROCK_SOURCES.face1,
        alongMetres: [-2.15, 1.75],
        bottomMetres: 0.08,
        topMetres: 3.4,
        sourceTiltDegrees: 30,
        triangles: 400,
    },
    ledge: {
        ...ROCK_SOURCES.face2,
        alongMetres: [-1.3, 1.3],
        bottomMetres: 0.08,
        topMetres: 1.5,
        sourceTiltDegrees: 35,
        sourceScale: 1.5,
        triangles: 260,
    },
    lip: { ...ROCK_SOURCES.mossSet, sourceYawDegrees: 90, topMetres: 0.8, triangles: 220 },
    cornerOuter: {
        ...ROCK_SOURCES.face1,
        alongMetres: [-1.5, 1.5],
        bottomMetres: 0.7,
        topMetres: 3,
        sourceTiltDegrees: 20,
        bendDegrees: -45,
        triangles: 300,
    },
    cornerInner: {
        ...ROCK_SOURCES.face1,
        alongMetres: [-1.5, 1.5],
        bottomMetres: 0.7,
        topMetres: 3,
        sourceTiltDegrees: 20,
        bendDegrees: 45,
        triangles: 300,
    },
    overhang: {
        ...ROCK_SOURCES.mossSet,
        object: 2,
        sourceScale: 1.6,
        sourceYawDegrees: 90,
        bottomMetres: 0.2,
        leanBottom: 0.4,
        triangles: 220,
    },
    pillar: {
        ...ROCK_SOURCES.face1,
        alongMetres: [0.6, 1.6],
        bottomMetres: 0.08,
        topMetres: 3.4,
        sourceTiltDegrees: 10,
        triangles: 220,
    },
    scree: { ...ROCK_SOURCES.boulder, sourceScale: 1.2, triangles: 180 },
    rock: { ...ROCK_SOURCES.mossSet, object: 2, sourceYawDegrees: 90, triangles: 180 },
    stackLower: {
        ...ROCK_SOURCES.face2,
        alongMetres: [-1.3, 1.3],
        bottomMetres: 0.08,
        topMetres: 1.5,
        sourceTiltDegrees: 35,
        sourceScale: 1.5,
        triangles: 180,
    },
    stackUpper: {
        ...ROCK_SOURCES.face1,
        alongMetres: [-1.4, 0.4],
        bottomMetres: 0.08,
        topMetres: 2.4,
        sourceTiltDegrees: 20,
        triangles: 180,
    },
} as const satisfies Record<keyof typeof ROCK_CUT_SIZES, ICutPlan>;

const rockCutModule = (
    name: string,
    role: KitModuleRole,
    parts: readonly KitPart[],
    triangles: number,
    cutChecks?: IKitCutChecks
): IKitModule => ({
    name,
    parts,
    extras: { role, wallRunnable: false, sockets: [] },
    triangleBudget: Math.ceil(triangles * 1.15),
    ...(cutChecks ? { cutChecks } : {}),
});

const rockCutOf = (piece: keyof typeof ROCK_CUT_SIZES, placement?: Parameters<typeof rockCut>[2]) =>
    rockCut(ROCK_CUT_SIZES[piece], ROCK_CUT_PLANS[piece], placement);

export const ROCK_CUT_KIT: IKitRecipe = {
    name: "WoodlandRockCuts",
    themes: ["woodland"],
    textureSize: 512,
    trianglesPerModule: 480,
    sharedMaterial: "rock",
    farVersion: KIT_FAR_VERSION,
    materials: {
        rock: {
            kind: "relief",
            texture: "rock_face_03",
            reliefMetres: 0.08,
            tileScale: 1,
            resolution: 512,
            tint: "#6e675e",
        },
    },
    vertexTint: {
        pieceValue: [0.7, 1],
        heightValue: [0.6, 1],
        albedoValue: [0.25, 1.1],
        valueNoise: 0.5,
        noiseMetres: 1.8,
        bands: [
            {
                colour: "#6b5237",
                depthMetres: 0.8,
                minimumUp: 0.2,
                noiseShare: 0.8,
                patchThreshold: 0.55,
            },
            {
                colour: "#5f6b34",
                depthMetres: 0.45,
                minimumUp: 0.35,
                noiseShare: 0.6,
                patchThreshold: 0.3,
            },
        ],
    },
    modules: [
        rockCutModule("wallNarrow", "wall", [rockCutOf("narrow")], 260, { reliefMetres: 0.4 }),
        rockCutModule("wallWide", "wall", [rockCutOf("wide")], 400, { reliefMetres: 0.4 }),
        rockCutModule("ledgeStrip", "ledge", [rockCutOf("ledge")], 260, { reliefMetres: 0.4 }),
        rockCutModule("takeOffLip", "ledge", [rockCutOf("lip")], 220, {
            reliefMetres: 0.2,
            flatTop: true,
        }),
        rockCutModule("cornerOuter", "cliff", [rockCutOf("cornerOuter")], 360, {
            reliefMetres: 0.4,
        }),
        rockCutModule("cornerInner", "cliff", [rockCutOf("cornerInner")], 360, {
            reliefMetres: 0.4,
        }),
        rockCutModule("overhangSlab", "cliff", [rockCutOf("overhang")], 220, { reliefMetres: 0.3 }),
        rockCutModule("pillar", "cliff", [rockCutOf("pillar")], 220, { reliefMetres: 0.3 }),
        rockCutModule("screePile", "prop", [rockCutOf("scree")], 180, { reliefMetres: 0.2 }),
        rockCutModule("mossRock", "prop", [rockCutOf("rock")], 180, { reliefMetres: 0.2 }),
        rockCutModule(
            "strataStack",
            "wall",
            [
                rockCutOf("stackLower"),
                rockCutOf("stackUpper", {
                    at: [0.3, ROCK_CUT_SIZES.stackLower[1] - 0.25, -0.5],
                }),
            ],
            360,
            { reliefMetres: 0.4 }
        ),
    ],
};

export const edgeRow = (
    material: string,
    size: Vector3Tuple,
    count: number,
    at: Vector3Tuple,
    jitter: IKitJitter,
    noise: IKitNoise
): KitPart => ({
    shape: "box",
    size,
    material,
    at,
    bevelMetres: 0.025,
    noise,
    repeat: { mode: "line", count, step: [size[0] + 0.01, 0, 0], jitter },
});

export const KERB_BLOCK: Vector3Tuple = [0.95, 0.36, 0.62];

export const KERB_JITTER: IKitJitter = { scale: [0.06, 0.12, 0.1], yawDegrees: 4 };

export const KERB_NOISE: IKitNoise = { amplitudeMetres: 0.012, featureMetres: 0.2 };

const MASONRY_NOISE: IKitNoise = { amplitudeMetres: 0.02, featureMetres: 0.3 };

export const MOSS_NOISE: IKitNoise = { amplitudeMetres: 0.02, featureMetres: 0.2 };

export const masonryBox = (
    material: string,
    size: Vector3Tuple,
    at: Vector3Tuple,
    rotationDegrees?: Vector3Tuple
): KitPart => ({
    shape: "box",
    size,
    material,
    at,
    bevelMetres: rotationDegrees ? 0 : 0.03,
    noise: MASONRY_NOISE,
    ...(rotationDegrees ? { rotationDegrees } : {}),
});

export const columnDrum = (
    at: Vector3Tuple,
    height: number,
    rotationDegrees?: Vector3Tuple
): KitPart => ({
    shape: "cylinder",
    radius: 0.34,
    height,
    sides: 10,
    material: "stone",
    at,
    bevelMetres: rotationDegrees ? 0 : 0.015,
    noise: { amplitudeMetres: 0.015, featureMetres: 0.25 },
    ...(rotationDegrees ? { rotationDegrees } : {}),
});

export const SQUARE_PROFILE: Vector2Tuple[] = [
    [-0.02, -0.02],
    [0.02, -0.02],
    [0.02, 0.02],
    [-0.02, 0.02],
];

const SLAB_NOISE: IKitNoise = { amplitudeMetres: 0.05, featureMetres: 0.55 };

const SLAB_THICKNESS = 0.42;

export const SLAB_OUTLINE: readonly Vector2Tuple[] = [
    [-1.35, -0.85],
    [-0.45, -1.0],
    [0.6, -1.04],
    [1.3, -0.95],
    [1.36, -0.1],
    [1.28, 0.8],
    [1.1, 1.03],
    [0.1, 0.98],
    [-0.9, 1.04],
    [-1.32, 0.9],
    [-1.4, 0.1],
];

export const ledgeSlab = (material: string, outline: readonly Vector2Tuple[]): KitPart => ({
    shape: "extrude",
    profile: outline,
    depth: SLAB_THICKNESS,
    material,
    at: [0, SLAB_THICKNESS / 2, 0],
    rotationDegrees: [-90, 0, 0],
    bevelMetres: 0,
    noise: SLAB_NOISE,
});

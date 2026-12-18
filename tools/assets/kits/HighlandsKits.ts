import {
    perchStand,
    prop,
    jaggedWall,
    seededBy,
    turnedParts,
    slantedBeam,
    houseKit,
} from "./KitPartBuilders";
import type {
    IHouseDesign,
    IHouseRow,
    IKitModule,
    KitPart,
    IKitRecipe,
} from "../manifest/AssetManifest";
import {
    stoneStorey,
    houseVariant,
    PALISADE,
    YARD_GOODS,
    ARMS_GOODS,
    CLIMB_STONES,
} from "./SharedKitParts";

const HIGHLANDS_PERCH = perchStand({
    legs: "block",
    legMaterial: "stone",
    floorMaterial: "timber",
    roofMaterial: "slate",
});

const HIGHLAND_HUT: IHouseDesign = {
    widthMetres: 5,
    depthMetres: 4.5,
    plinthMetres: 0.4,
    storeys: [stoneStorey([1, 1, 1], 2.5, true)],
    roof: {
        form: "gable",
        ridge: "across",
        pitchDegrees: 32,
        overhangMetres: 0.5,
        material: "turf",
    },
    plaster: "daub",
    shutters: "shutterBlue",
    chimneys: [[1.4, -0.6]],
    sign: false,
    flowerBoxes: false,
    foundation: "plinth",
    condition: "fresh",
};

const HIGHLAND_TEMPLE: IHouseDesign = {
    widthMetres: 9,
    depthMetres: 7,
    plinthMetres: 0.6,
    storeys: [
        stoneStorey([2, 2, 2], 3.2, true),
        { heightMetres: 2.6, wall: "lacquer", jettyMetres: 0, windows: [3, 2, 3], door: false },
    ],
    roof: {
        form: "hip",
        ridge: "across",
        pitchDegrees: 26,
        overhangMetres: 1,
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
};

const HIGHLAND_STONE_BUILDINGS: readonly IHouseRow[] = [
    { name: "stoneHut", design: HIGHLAND_HUT },
    {
        name: "herderLonghouse",
        design: {
            ...HIGHLAND_HUT,
            widthMetres: 9,
            depthMetres: 5,
            storeys: [stoneStorey([3, 1, 3], 2.6, true)],
            roof: { ...HIGHLAND_HUT.roof, pitchDegrees: 30, overhangMetres: 0.6 },
            chimneys: [
                [-3, -0.5],
                [3, -0.5],
            ],
            roosts: true,
        },
    },
    { name: "monasteryHall", design: HIGHLAND_TEMPLE },
    {
        name: "bellTower",
        design: {
            ...HIGHLAND_TEMPLE,
            widthMetres: 4.2,
            depthMetres: 4.2,
            storeys: [
                stoneStorey([0, 1, 1], 3.2, true),
                stoneStorey([1, 1, 1], 3),
                {
                    heightMetres: 2.6,
                    wall: "lacquer",
                    jettyMetres: 0,
                    windows: [1, 1, 1],
                    door: false,
                },
            ],
            roof: { ...HIGHLAND_TEMPLE.roof, pitchDegrees: 30, overhangMetres: 0.9 },
        },
    },
    {
        name: "watchTower",
        design: {
            ...HIGHLAND_HUT,
            widthMetres: 4,
            depthMetres: 4,
            plinthMetres: 2.6,
            storeys: [
                {
                    heightMetres: 2.4,
                    wall: "plank",
                    jettyMetres: 0,
                    windows: [2, 2, 2],
                    door: true,
                },
            ],
            roof: {
                form: "gable",
                ridge: "along",
                pitchDegrees: 45,
                overhangMetres: 0.5,
                material: "shingle",
            },
            shutters: "shutterGreen",
            chimneys: [],
            roosts: true,
            foundation: "stilts",
        },
    },
    {
        name: "barracks",
        design: {
            ...HIGHLAND_HUT,
            widthMetres: 7,
            depthMetres: 5,
            storeys: [
                { heightMetres: 2.7, wall: "log", jettyMetres: 0, windows: [2, 1, 2], door: true },
            ],
            roof: {
                form: "gable",
                ridge: "across",
                pitchDegrees: 40,
                overhangMetres: 0.6,
                material: "shingle",
            },
            shutters: "shutterGreen",
            chimneys: [[2.4, -0.8]],
        },
    },
];

const HIGHLAND_BUILDINGS: readonly IHouseRow[] = [
    ...HIGHLAND_STONE_BUILDINGS,
    houseVariant(
        "stoneHut",
        "Slate",
        (design) => ({
            ...design,
            roof: { ...design.roof, material: "slate" },
            shutters: "shutterRed",
            condition: "worn",
        }),
        HIGHLAND_STONE_BUILDINGS
    ),
];

const CAIRN_STONES = [
    { radius: 0.55, height: 0.3, yawDegrees: 0 },
    { radius: 0.45, height: 0.28, yawDegrees: 20 },
    { radius: 0.36, height: 0.25, yawDegrees: 45 },
    { radius: 0.28, height: 0.22, yawDegrees: 10 },
    { radius: 0.2, height: 0.2, yawDegrees: 35 },
];

const SPEAR = { lengthMetres: 2.4, footMetres: 0.45, crossMetres: 0.05, count: 6 };

const HIGHLAND_GOODS: readonly IKitModule[] = [
    prop("stupa", [
        { shape: "box", size: [2.6, 0.5, 2.6], material: "stone", at: [0, 0, 0], bevelMetres: 0 },
        {
            shape: "box",
            size: [2.1, 0.45, 2.1],
            material: "stone",
            at: [0, 0.5, 0],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [1.7, 0.4, 1.7],
            material: "plasterWhite",
            at: [0, 0.95, 0],
            bevelMetres: 0,
        },
        {
            shape: "lathe",
            profile: [
                [0, 0],
                [0.8, 0],
                [0.86, 0.35],
                [0.76, 0.75],
                [0.5, 1],
                [0, 1.1],
            ],
            sides: 16,
            material: "plasterWhite",
            at: [0, 1.35, 0],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [0.55, 0.35, 0.55],
            material: "plasterWhite",
            at: [0, 2.35, 0],
            bevelMetres: 0,
        },
        {
            shape: "lathe",
            profile: [
                [0, 0],
                [0.3, 0],
                [0.08, 1.2],
                [0, 1.2],
            ],
            sides: 10,
            material: "gilt",
            at: [0, 2.7, 0],
            bevelMetres: 0,
        },
        {
            shape: "lathe",
            profile: [
                [0, 0],
                [0.32, 0],
                [0, 0.16],
            ],
            sides: 10,
            material: "gilt",
            at: [0, 3.85, 0],
            bevelMetres: 0,
        },
    ]),
    prop("prayerWheels", [
        {
            shape: "box",
            size: [3.2, 1.7, 0.12],
            material: "stone",
            at: [0, 0, -0.32],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [0.12, 2.2, 0.12],
            material: "lacquer",
            at: [-1.5, 0, 0.2],
            bevelMetres: 0,
            repeat: { mode: "line", count: 2, step: [3, 0, 0] },
        },
        {
            shape: "box",
            size: [3.1, 0.1, 0.5],
            material: "timber",
            at: [0, 0.45, 0],
            bevelMetres: 0,
            repeat: { mode: "line", count: 2, step: [0, 1.15, 0] },
        },
        {
            shape: "cylinder",
            radius: 0.2,
            height: 0.95,
            sides: 12,
            material: "lacquer",
            at: [-1.1, 0.58, 0],
            bevelMetres: 0,
            repeat: { mode: "line", count: 5, step: [0.55, 0, 0] },
        },
        {
            shape: "cylinder",
            radius: 0.215,
            height: 0.07,
            sides: 12,
            material: "gilt",
            at: [-1.1, 0.66, 0],
            bevelMetres: 0,
            repeat: {
                mode: "grid",
                count: [5, 2],
                step: [
                    [0.55, 0, 0],
                    [0, 0.72, 0],
                ],
            },
        },
        {
            shape: "box",
            size: [3.6, 0.08, 1.1],
            material: "greyTiles",
            at: [0, 2.15, 0],
            rotationDegrees: [14, 0, 0],
            bevelMetres: 0,
        },
    ]),
    prop("monasteryWall", [
        {
            shape: "box",
            size: [4, 2.4, 0.5],
            material: "plasterWhite",
            at: [0, 0, 0],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [4.02, 0.35, 0.52],
            material: "lacquer",
            at: [0, 1.85, 0],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [4.3, 0.14, 0.85],
            material: "greyTiles",
            at: [0, 2.4, 0],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [4.1, 0.4, 0.62],
            material: "stone",
            at: [0, 0, 0],
            bevelMetres: 0,
        },
    ]),
    prop("dryStoneWall", [
        ...jaggedWall({
            lengthMetres: 4,
            centreMetres: 0,
            heightMetres: 1.3,
            thicknessMetres: 0.7,
            plane: 0.35,
            base: 0,
            material: "stone",
            heightShare: [0.75, 1],
            nextRandom: seededBy("dryStoneWall"),
        }),
    ]),
    prop("cairn", [
        ...CAIRN_STONES.map(({ radius, height, yawDegrees }, index): KitPart => ({
            shape: "cylinder",
            radius,
            height,
            sides: 7,
            material: "stone",
            at: [0, CAIRN_STONES.slice(0, index).reduce((sum, below) => sum + below.height, 0), 0],
            rotationDegrees: [0, yawDegrees, 0],
            bevelMetres: 0,
        })),
        {
            shape: "cylinder",
            radius: 0.15,
            height: 0.12,
            sides: 6,
            material: "stone",
            at: [0, 0, 0],
            bevelMetres: 0,
            repeat: {
                mode: "ring",
                count: 6,
                radius: 0.8,
                jitter: { scale: [0.3, 0.3, 0.3], yawDegrees: 60 },
            },
        },
    ]),
    prop("waystone", [
        {
            shape: "box",
            size: [0.95, 0.25, 0.6],
            material: "stone",
            at: [0, 0, 0],
            bevelMetres: 0.03,
        },
        {
            shape: "box",
            size: [0.55, 1.7, 0.28],
            material: "stone",
            at: [0, 0.25, 0],
            bevelMetres: 0.05,
        },
        {
            shape: "box",
            size: [0.36, 0.7, 0.02],
            material: "bannerRed",
            at: [0, 0.95, 0.14],
            bevelMetres: 0,
        },
    ]),
    prop(
        "spearStack",
        Array.from({ length: SPEAR.count }, (_, index) =>
            turnedParts(
                [
                    slantedBeam({
                        from: [SPEAR.footMetres, 0],
                        to: [-SPEAR.crossMetres, SPEAR.lengthMetres],
                        plane: 0,
                        widthMetres: 0.05,
                        depthMetres: 0.05,
                        material: "timber",
                    }),
                    slantedBeam({
                        from: [-SPEAR.crossMetres, SPEAR.lengthMetres],
                        to: [-SPEAR.crossMetres * 2, SPEAR.lengthMetres + 0.25],
                        plane: 0,
                        widthMetres: 0.08,
                        depthMetres: 0.03,
                        material: "iron",
                    }),
                ],
                (360 / SPEAR.count) * index
            )
        ).flat()
    ),
    prop("fortGate", [
        {
            shape: "cylinder",
            radius: 0.26,
            height: 4.2,
            sides: 8,
            material: "logs",
            at: [-2, 0, 0],
            bevelMetres: 0,
            repeat: { mode: "line", count: 2, step: [4, 0, 0] },
        },
        {
            shape: "box",
            size: [4.8, 0.36, 0.42],
            material: "timber",
            at: [0, 3.3, 0],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [5, 0.08, 1],
            material: "shingle",
            at: [0, 4.05, 0.38],
            rotationDegrees: [28, 0, 0],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [5, 0.08, 1],
            material: "shingle",
            at: [0, 4.05, -0.38],
            rotationDegrees: [-28, 0, 0],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [0.7, 1.3, 0.02],
            material: "bannerRed",
            at: [-2, 1.7, 0.28],
            bevelMetres: 0,
            repeat: { mode: "line", count: 2, step: [4, 0, 0] },
        },
    ]),
];

export const HIGHLANDS_KIT_RECIPES: readonly IKitRecipe[] = [
    houseKit(
        "HighlandsBuildings",
        ["highlands"],
        HIGHLAND_BUILDINGS,
        512,
        { stone: { tint: "#9b988f" } },
        [
            PALISADE,
            ...YARD_GOODS,
            ...ARMS_GOODS,
            ...HIGHLAND_GOODS,
            ...CLIMB_STONES,
            HIGHLANDS_PERCH,
        ]
    ),
];

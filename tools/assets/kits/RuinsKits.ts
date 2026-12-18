import type { IHouseRow, IKitModule, IKitRecipe } from "../manifest/AssetManifest";
import { PIPELINE_CONFIG } from "../../pipeline";
import {
    houseVariant,
    KIT_MATERIALS,
    edgeRow,
    KERB_NOISE,
    MOSS_NOISE,
    masonryBox,
    columnDrum,
    ledgeSlab,
    SLAB_OUTLINE,
    PALISADE,
    ARMS_GOODS,
    CLIMB_STONES,
} from "./SharedKitParts";
import { perchStand, prop, jaggedWall, seededBy, rubble, houseKit } from "./KitPartBuilders";

const RUINED_BUILDINGS: readonly IHouseRow[] = [
    ...["cottage", "timberHouse", "longHall", "bellTower"].map((base) =>
        houseVariant(base, "Ruin", (design) => ({ ...design, condition: "ruined" }))
    ),
    houseVariant("teaHall", "Worn", (design) => ({ ...design, condition: "worn" })),
];

const RUINS_PERCH = perchStand({
    legs: "block",
    legMaterial: "stone",
    floorMaterial: "stone",
    roofMaterial: null,
});

const RUINS_GOODS: readonly IKitModule[] = [
    prop("brokenWall", [
        ...jaggedWall({
            lengthMetres: 4,
            centreMetres: 0,
            heightMetres: 3.2,
            thicknessMetres: 0.6,
            plane: 0.3,
            base: 0,
            material: "stone",
            heightShare: [0.55, 1],
            nextRandom: seededBy("brokenWall"),
        }),
    ]),
    prop(
        "rubblePile",
        rubble({ widthMetres: 0, depthMetres: 0, material: "stone" }, seededBy("rubblePile"))
    ),
    prop("tornBanner", [
        {
            shape: "cylinder",
            radius: 0.06,
            height: 3.4,
            sides: 8,
            material: "timber",
            at: [0, 0, 0],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [1.2, 0.07, 0.07],
            material: "timber",
            at: [0, 3.08, 0.08],
            bevelMetres: 0,
        },
        {
            shape: "extrude",
            profile: [
                [-0.5, 2],
                [-0.3, 1.75],
                [-0.15, 1.9],
                [0.02, 1.6],
                [0.2, 1.95],
                [0.32, 1.7],
                [0.5, 1.9],
                [0.5, 3.05],
                [-0.5, 3.05],
            ],
            depth: 0.02,
            material: "bannerRed",
            at: [0, 0, 0.14],
            bevelMetres: 0,
        },
    ]),
    prop("battleDebris", [
        {
            shape: "cylinder",
            radius: 0.4,
            height: 0.05,
            sides: 12,
            material: "shutterRed",
            at: [-0.6, 0.04, 0.3],
            rotationDegrees: [10, 0, 8],
            bevelMetres: 0,
        },
        {
            shape: "cylinder",
            radius: 0.38,
            height: 0.05,
            sides: 12,
            material: "shutterBlue",
            at: [0.4, 0.38, -0.45],
            rotationDegrees: [70, 25, 0],
            bevelMetres: 0,
        },
        {
            shape: "cylinder",
            radius: 0.025,
            height: 1.3,
            sides: 6,
            material: "timber",
            at: [-0.2, 0.03, 0.75],
            rotationDegrees: [0, 20, 90],
            bevelMetres: 0,
        },
        {
            shape: "cylinder",
            radius: 0.025,
            height: 1.1,
            sides: 6,
            material: "timber",
            at: [-1.1, 0, -0.4],
            rotationDegrees: [0, 0, 18],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [0.06, 0.9, 0.015],
            material: "iron",
            at: [0.9, 0, 0.4],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: [0.32, 0.05, 0.05],
            material: "iron",
            at: [0.9, 0.9, 0.4],
            bevelMetres: 0,
        },
        {
            shape: "cylinder",
            radius: 0.025,
            height: 0.22,
            sides: 6,
            material: "timber",
            at: [0.9, 0.95, 0.4],
            bevelMetres: 0,
        },
    ]),
];

const RUINS_EDGE_RECIPE: IKitRecipe = {
    name: "RuinsEdge",
    themes: ["ruins"],
    textureSize: 512,
    trianglesPerModule: 1_200,
    lodRule: PIPELINE_CONFIG.everyHeightLodRule,
    materials: {
        stone: { ...KIT_MATERIALS.dressedStone, tint: "#8a867d" },
        plinth: KIT_MATERIALS.templePaving,
        moss: KIT_MATERIALS.mossyRock,
    },
    modules: [
        prop("copingRow", [
            edgeRow(
                "stone",
                [1.05, 0.26, 0.66],
                5,
                [-2.2, 0, 0],
                { scale: [0.08, 0.2, 0.1], yawDegrees: 6 },
                KERB_NOISE
            ),
            {
                shape: "box",
                size: [0.9, 0.05, 0.5],
                material: "moss",
                at: [-1.1, 0.26, 0],
                bevelMetres: 0.01,
                noise: MOSS_NOISE,
                repeat: { mode: "line", count: 2, step: [2.2, 0, 0.05] },
            },
        ]),
        prop("brokenColumn", [
            masonryBox("plinth", [1, 0.22, 1], [0, 0, 0]),
            columnDrum([0, 0.22, 0], 1.35),
            masonryBox("stone", [0.78, 0.14, 0.78], [0.05, 1.57, 0], [12, 0, 8]),
            columnDrum([1.35, 0.34, 0.4], 0.85, [0, 25, 90]),
        ]),
        prop("wallStub", [
            masonryBox("stone", [2.4, 0.95, 0.55], [0, 0, 0]),
            masonryBox("stone", [1.5, 0.55, 0.55], [-0.45, 0.95, 0]),
            masonryBox("stone", [0.8, 0.4, 0.55], [-0.75, 1.5, 0]),
            {
                shape: "box",
                size: [1, 0.05, 0.4],
                material: "moss",
                at: [0.65, 0.95, 0],
                bevelMetres: 0.01,
                noise: MOSS_NOISE,
            },
        ]),
        prop("slab", [ledgeSlab("stone", SLAB_OUTLINE)]),
    ],
};

export const RUINS_KIT_RECIPES: readonly IKitRecipe[] = [
    RUINS_EDGE_RECIPE,
    houseKit(
        "RuinsBuildings",
        ["ruins"],
        RUINED_BUILDINGS,
        512,
        {
            stone: { tint: "#8b887f" },
            timber: { tint: "#3e3128" },
            lacquer: { tint: "#5a2a22" },
        },
        [PALISADE, ...ARMS_GOODS, ...RUINS_GOODS, ...CLIMB_STONES, RUINS_PERCH]
    ),
];

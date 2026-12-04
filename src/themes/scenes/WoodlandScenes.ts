import { metresToUnits } from "@/constants/world";
import { PropLayer } from "@/types/world";
import type {
    SceneModel,
    IPlaceStyle,
    IPlaceShape,
    ISceneRecipe,
    IThemeScenes,
} from "@/types/scenes";
import { range, QUARTER_TURN } from "@/lib/helpers";
import { SCENE_LAYOUT } from "@/constants/placement";
import { BOULDERS, BROAD_PLANTS, BUSHES, DEAD_TREES, SCAN_BOULDERS } from "@/themes/PropCatalogue";
import {
    scene,
    STONE_SHRINE_PARTS,
    STONE_SHRINE_FOOTING,
    CAMP_KIT,
    BUILDINGS_KIT,
    OUTPOST_KIT,
    CAMP_TENT,
    TEMPLE_KIT,
    SHRINE_KIT,
    structureProp,
    clutter,
    place,
    CAMP_FIRE_PIT,
    enemySpots,
    ROUTE_PLACE_FOOTING,
    structure,
    MASONRY_KIT,
    marker,
    single,
    LORE_STONE_SCALE,
    FERNS,
    modelsOf,
    CANOPY_KIT,
    GIANT_TREE,
    GIANT_TREE_SCALE,
    GIANT_TREE_ROOT_SINK,
    adaptive,
    EDGE_OUTCROPS,
    STAND_IN_ROCKS,
    STAND_IN_FOLIAGE,
    EDGE_FOOTING,
    row,
    pair,
    FOX_GUARDIAN,
    lanternPair,
    pavedPath,
    bellInFrame,
    ARCHERY_TARGET,
    LOG_CART,
    HOUSE_FOOTING,
    stairScenes,
    flight,
    stepSlabs,
    STAIR_EDGING,
    NARROW_PASSAGE,
    GRAND_STAIR,
    OUTCROP_COVER,
    NO_SCENES,
    waterEdgeScenes,
    MASSIF_FACES,
    blockerBandScene,
    borderWallScenes,
    WOODLAND_EDGE_KIT,
    gapRimScenes,
    puzzleGateScenes,
    perchScene,
    SECRET_WALL_SCENES,
    crossingScenes,
    RUINS_EDGE_PIECES,
} from "@/themes/scenes/SceneRecipeBuilders";

const WOODLAND_SHRINE = scene("stone-shrine", STONE_SHRINE_PARTS, STONE_SHRINE_FOOTING);

const WOODLAND_YARD_GOODS: readonly SceneModel[] = [
    `${CAMP_KIT}#firewoodPile`,
    `${BUILDINGS_KIT}#chopBlock`,
    `${BUILDINGS_KIT}#crateStack`,
    `${BUILDINGS_KIT}#waterBarrel`,
    `${BUILDINGS_KIT}#basket`,
];

const WOODCUTTER_PLACE: IPlaceStyle = {
    floor: null,
    frontage: [
        `${BUILDINGS_KIT}#logCabin`,
        `${BUILDINGS_KIT}#wattleHut`,
        `${BUILDINGS_KIT}#palisade`,
    ],
    oppositeFrontage: null,
    stalls: [`${BUILDINGS_KIT}#workbench`, `${BUILDINGS_KIT}#toolRack`, `${OUTPOST_KIT}#sawhorse`],
    counterGoods: [`${BUILDINGS_KIT}#jug`, `${BUILDINGS_KIT}#basket`],
    groundGoods: WOODLAND_YARD_GOODS,
    overhead: [],
};

const FARMSTEAD_PLACE: IPlaceStyle = {
    ...WOODCUTTER_PLACE,
    frontage: [
        `${BUILDINGS_KIT}#stiltLodge`,
        `${BUILDINGS_KIT}#logCabin`,
        `${BUILDINGS_KIT}#palisade`,
    ],
    oppositeFrontage: null,
};

const HUNTERS_PLACE: IPlaceStyle = {
    floor: null,
    frontage: [
        `${BUILDINGS_KIT}#stiltLodge`,
        CAMP_TENT,
        `${BUILDINGS_KIT}#wattleHut`,
        `${BUILDINGS_KIT}#palisade`,
    ],
    oppositeFrontage: null,
    stalls: [`${CAMP_KIT}#rack`, `${BUILDINGS_KIT}#toolRack`],
    counterGoods: [],
    groundGoods: [...WOODLAND_YARD_GOODS, `${CAMP_KIT}#bedroll`, `${CAMP_KIT}#logSeat`],
    overhead: [],
};

const TENT_CAMP_PLACE: IPlaceStyle = {
    ...HUNTERS_PLACE,
    frontage: [CAMP_TENT, CAMP_TENT, `${BUILDINGS_KIT}#palisade`],
    oppositeFrontage: null,
    stalls: [
        `${CAMP_KIT}#rack`,
        `${BUILDINGS_KIT}#toolRack`,
        `${BUILDINGS_KIT}#workbench`,
        `${CAMP_KIT}#logSeat`,
    ],
    counterGoods: [`${BUILDINGS_KIT}#jug`, `${BUILDINGS_KIT}#basket`],
};

const FOX_TEMPLE_PLACE: IPlaceStyle = {
    floor: null,
    frontage: [`${TEMPLE_KIT}#wall`],
    oppositeFrontage: null,
    stalls: [`${SHRINE_KIT}#lantern`, `${TEMPLE_KIT}#offeringTable`],
    counterGoods: [],
    groundGoods: [`${BUILDINGS_KIT}#jug`, `${BUILDINGS_KIT}#basket`],
    overhead: [`${SHRINE_KIT}#prayerFlags`],
};

const WOODLAND_YARD: IPlaceShape = { width: 14, length: 16 };

const WOODLAND_CAMP: IPlaceShape = { width: 12, length: 12 };

const FOX_TEMPLE_COURT: IPlaceShape = { width: 11, length: 12 };

const OFFERINGS: readonly SceneModel[] = [
    `${BUILDINGS_KIT}#jug`,
    `${BUILDINGS_KIT}#basket`,
    `${TEMPLE_KIT}#incenseBurner`,
];

export const GREAT_ROOT_SHRINE = scene(
    "great-root-shrine",
    [
        ...STONE_SHRINE_PARTS,
        structureProp(`${SHRINE_KIT}#sacredRope`, [0, -2.6]),
        structureProp(`${SHRINE_KIT}#prayerFlags`, [0, 2.6], 0, false),
        clutter(OFFERINGS, 7, [1.6, 3.2], { layer: PropLayer.Structure }),
    ],
    STONE_SHRINE_FOOTING
);

export const WOODLAND_TENT_CAMP = scene(
    "tent-camp",
    [
        ...place(TENT_CAMP_PLACE, WOODLAND_CAMP),
        structureProp(CAMP_FIRE_PIT, [0, 0], 0, false),
        ...enemySpots([
            [-1.7, 2.2],
            [1.7, 2.2],
            [0, -2.4],
        ]),
    ],
    ROUTE_PLACE_FOOTING
);

const WOODLAND_WATCHTOWER = scene(
    "ruined-watchtower",
    [
        structure({
            cells: [
                ["wall", "wall", "wall"],
                ["wall", "floor", "wall"],
                ["wall", "door", "wall"],
            ],
            courses: [
                { wall: [`${MASONRY_KIT}#wallCourse`] },
                { wall: [`${MASONRY_KIT}#wallCourse`, `${MASONRY_KIT}#wallBroken`] },
                { wall: [`${MASONRY_KIT}#wallBroken`] },
            ],
            corner: `${MASONRY_KIT}#corner`,
            floor: `${MASONRY_KIT}#floorSlab`,
            roof: null,
            roofYaw: 0,
            topper: null,
            topperRise: 0,
            doorOpening: 0,
            anchors: [{ cell: [1.5, 1.5], yaw: 0, models: [`${MASONRY_KIT}#stair`] }],
        }),
        clutter([`${MASONRY_KIT}#rubble`], 5, [4.2, 6], { layer: PropLayer.Debris }),
        marker("enemySpot", [0, 6]),
        marker("enemySpot", [-3.5, 5]),
    ],
    { wornGroundMargin: metresToUnits(1), seeksBackdrop: true }
);

export const WOODLAND_LORE_GLADE = scene(
    "lore-glade",
    [
        single(`/models/kits/WoodlandLore.gltf#loreStone`, [0, 0], {
            scale: LORE_STONE_SCALE,
            collides: true,
            layer: PropLayer.Structure,
        }),
        clutter(["/models/scans/BoulderJagged.gltf"], 2, [0.5, 0.9], {
            around: [0, -metresToUnits(1.5)],
            scaleRange: range(0.45, 0.6),
            sink: 0.2,
            layer: PropLayer.Rock,
        }),
        clutter(FERNS, 12, [1.2, 3.5]),
        marker("loreStone", [0, 1.6]),
    ],
    { seeksBackdrop: true }
);

const WOODLAND_FALLS_GLADE = scene(
    "falls-glade",
    [
        clutter(modelsOf(BOULDERS), 7, [1, 3], {
            outsideSite: true,
            layer: PropLayer.Rock,
            scaleRange: range(1.6, 2.6),
            sink: 0.3,
        }),
        clutter(FERNS, 14, [2.5, 5], { outsideSite: true }),
        clutter(modelsOf(BROAD_PLANTS, BUSHES), 6, [3, 5.5], {
            outsideSite: true,
            layer: PropLayer.Understory,
        }),
        marker("landmark"),
    ],
    { zone: "keepOut" }
);

const canopyCluster = (x: number, z: number, heightRatio: number, scale: number, treeFactor = 1) =>
    single(`${CANOPY_KIT}#clusterLarge`, [x, z], {
        scale,
        perch: { on: GIANT_TREE, scale: GIANT_TREE_SCALE * treeFactor, heightRatio },
        layer: PropLayer.Canopy,
    });

const GIANT_CANOPY_CLUSTERS: readonly [number, number, number, number][] = [
    [0, 0, 0.92, 4.5],
    [4, 1.5, 0.82, 3.6],
    [-3.6, 2, 0.84, 3.4],
    [1.5, -4, 0.8, 3.8],
    [-2, -3, 0.88, 3.2],
];

const woodlandBossArena = (factor: number) =>
    scene(
        "giant-roots",
        [
            single(GIANT_TREE, [0, 0], {
                scale: GIANT_TREE_SCALE * factor,
                sink: GIANT_TREE_ROOT_SINK,
                collides: true,
                layer: PropLayer.Canopy,
            }),
            ...GIANT_CANOPY_CLUSTERS.map(([x, z, heightRatio, scale]) =>
                canopyCluster(x * factor, z * factor, heightRatio, scale * factor, factor)
            ),
            clutter(modelsOf(DEAD_TREES), 3, [9 * factor, 14 * factor], {
                layer: PropLayer.Canopy,
            }),
            clutter(FERNS, 16, [5 * factor, 10 * factor]),
            clutter(OFFERINGS, 8, [6 * factor, 8.5 * factor], { layer: PropLayer.Structure }),
            clutter([`${SHRINE_KIT}#lantern`], 4, [8.5 * factor, 10 * factor], {
                layer: PropLayer.Structure,
                scaleRange: range(1, 1.2),
            }),
            marker("landmark"),
        ],
        { maxSteepness: Infinity, maxElevationSpread: Infinity }
    );

export const WOODLAND_BOSS_ARENA = adaptive(woodlandBossArena, SCENE_LAYOUT.landmarkShrink, 1);

const WOODLAND_EDGE_SCREE: readonly ISceneRecipe[] = EDGE_OUTCROPS.map((model) =>
    scene(
        `edge-scree-${model}`,
        [
            single(model, [0, 0], { sink: 0.8, collides: true, layer: PropLayer.Rock }),
            clutter(STAND_IN_ROCKS, 3, [2, 4.5], { layer: PropLayer.Rock }),
            clutter(STAND_IN_FOLIAGE, 5, [2.5, 5.5]),
        ],
        EDGE_FOOTING
    )
);

const WOODLAND_EDGE_GUARD = scene(
    "edge-guard-rocks",
    [
        clutter(STAND_IN_ROCKS, 4, [0, 2.4], { layer: PropLayer.Rock }),
        clutter(FERNS, 3, [0.5, 2.5]),
    ],
    EDGE_FOOTING
);

export const FOX_TEMPLE_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "fox-temple-boundary-walls",
        [
            structureProp(`${TEMPLE_KIT}#wall`, [-2.3, 0]),
            structureProp(`${TEMPLE_KIT}#wall`, [2.3, 0.5], 0.15),
            clutter(FERNS, 6, [1.5, 4]),
            clutter(STAND_IN_FOLIAGE, 3, [3, 5.5]),
        ],
        EDGE_FOOTING
    ),
    scene(
        "fox-temple-boundary-ruin",
        [
            structureProp(`${TEMPLE_KIT}#wall`, [0, 0], -0.2),
            single(EDGE_OUTCROPS[1], [2.8, -1], {
                sink: 0.8,
                collides: true,
                layer: PropLayer.Rock,
            }),
            clutter(FERNS, 5, [1.5, 4]),
        ],
        EDGE_FOOTING
    ),
];

export const HUNTERS_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "hunters-thicket",
        [
            clutter(modelsOf(DEAD_TREES), 2, [0.5, 3], { layer: PropLayer.Canopy }),
            clutter(STAND_IN_FOLIAGE, 7, [1, 5]),
        ],
        EDGE_FOOTING
    ),
    scene(
        "hunters-palisade",
        [
            row(
                [`${BUILDINGS_KIT}#palisade`],
                [
                    [-4, 0],
                    [4, 0],
                ],
                [0, 0.05]
            ),
            structureProp(`${CAMP_KIT}#rack`, [0, -1.6]),
            clutter(STAND_IN_FOLIAGE, 6, [1.5, 5]),
            clutter(STAND_IN_ROCKS, 2, [2, 4], { layer: PropLayer.Rock }),
        ],
        EDGE_FOOTING
    ),
];

export const WOODCUTTER_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "woodcutter-palisade",
        [
            row(
                [`${BUILDINGS_KIT}#palisade`],
                [
                    [-4, 0],
                    [4, 0],
                ],
                [0, 0.05]
            ),
            structureProp(`${CAMP_KIT}#firewoodPile`, [0, -1.8], 0.3),
            clutter(STAND_IN_FOLIAGE, 4, [2.5, 5]),
        ],
        EDGE_FOOTING
    ),
    scene(
        "woodcutter-log-stack",
        [
            structureProp(`${CAMP_KIT}#firewoodPile`, [-1.2, 0]),
            structureProp(`${CAMP_KIT}#firewoodPile`, [1.2, 0.3], 0.5),
            clutter(STAND_IN_FOLIAGE, 5, [2, 5]),
        ],
        EDGE_FOOTING
    ),
];

export const GREAT_ROOT_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "great-root-tangle",
        [
            clutter(modelsOf(DEAD_TREES), 3, [0.5, 3.5], { layer: PropLayer.Canopy }),
            single(EDGE_OUTCROPS[0], [0, -1.5], {
                sink: 0.8,
                collides: true,
                layer: PropLayer.Rock,
            }),
            clutter(FERNS, 8, [1.5, 5]),
        ],
        EDGE_FOOTING
    ),
];

const WOODLAND_OUTCROP_MODELS: readonly SceneModel[] = [
    ...EDGE_OUTCROPS,
    "/models/scans/BoulderSlab.gltf",
];

const WOODLAND_OUTCROPS: readonly ISceneRecipe[] = WOODLAND_OUTCROP_MODELS.map((model) =>
    scene(`outcrop-${model}`, [single(model, [0, 0], { sink: 0.8, layer: PropLayer.Rock })], {
        zone: "keepOut",
    })
);

const TEMPLE_FOOTING: Partial<ISceneRecipe> = {
    wornGroundMargin: metresToUnits(1),
    seeksBackdrop: true,
};

const templeWalls = (halfSpan: number, depth: number) => [
    ...pair(`${TEMPLE_KIT}#wall`, [halfSpan, depth], { yaw: QUARTER_TURN }),
];

export const FOX_TEMPLE_SHRINE = scene(
    "fox-temple-shrine",
    [
        structureProp(`${TEMPLE_KIT}#pavilion`, [0, -2.5]),
        structureProp(`${TEMPLE_KIT}#gate`, [0, 6]),
        ...pair(FOX_GUARDIAN, [2.8, 6.6]),
        structureProp(`${TEMPLE_KIT}#incenseBurner`, [0, 2.6]),
        structureProp(`${TEMPLE_KIT}#offeringTable`, [0, 0.9]),
        ...templeWalls(4.8, -2.5),
        structureProp(`${TEMPLE_KIT}#wall`, [-2.2, -6.4]),
        structureProp(`${TEMPLE_KIT}#wall`, [2.2, -6.4]),
        ...lanternPair,
        clutter(FERNS, 8, [6.5, 8.5]),
        marker("shrine", [0, 4.2]),
        marker("landmark"),
    ],
    TEMPLE_FOOTING
);

export const FOX_TEMPLE_COURTYARD = scene(
    "fox-temple-courtyard",
    [
        ...place(FOX_TEMPLE_PLACE, FOX_TEMPLE_COURT),
        pavedPath(`${SHRINE_KIT}#paving`, [-5, 6]),
        structureProp(`${TEMPLE_KIT}#pavilion`, [0, -8.5]),
        structureProp(`${TEMPLE_KIT}#incenseBurner`, [0, -3]),
        structureProp(`${TEMPLE_KIT}#gate`, [0, 7.5], 0, false),
        ...pair(FOX_GUARDIAN, [2.8, 8]),
        ...bellInFrame([-3.6, -4.6], QUARTER_TURN),
        ...enemySpots([
            [-1.6, 2],
            [1.6, 2],
            [0, 4.5],
        ]),
        marker("landmark"),
    ],
    TEMPLE_FOOTING
);

export const FOX_TEMPLE_WAYSIDE = scene(
    "fox-temple-wayside",
    [
        structureProp(`${TEMPLE_KIT}#wall`, [0, -1.6]),
        structureProp(`${TEMPLE_KIT}#incenseBurner`, [0, 0.6]),
        ...lanternPair,
        clutter(FERNS, 6, [2.8, 4]),
    ],
    TEMPLE_FOOTING
);

const watchPlatform = (x: number) => [
    single(`${OUTPOST_KIT}#watchPlatform`, [x, -1.6], {
        collides: true,
        colliderShape: "trimesh",
        layer: PropLayer.Structure,
    }),
];

export const HUNTERS_WATCH_CAMP = scene(
    "hunters-watch-camp",
    [
        ...place(HUNTERS_PLACE, WOODLAND_YARD),
        ...watchPlatform(4.5).map((piece) => ({
            ...piece,
            at: [piece.at[0], piece.at[1] - metresToUnits(8.5)] satisfies [number, number],
        })),
        structureProp(CAMP_FIRE_PIT, [-2.5, 9.5], 0, false),
        structureProp(ARCHERY_TARGET, [-4.5, -9.5], 0.3),
        ...enemySpots([
            [-1.5, 2],
            [1.5, 2.5],
            [0, 5],
        ]),
        marker("landmark"),
    ],
    ROUTE_PLACE_FOOTING
);

export const HUNTERS_DRYING_YARD = scene(
    "hunters-drying-yard",
    [
        structureProp(`${CAMP_KIT}#rack`, [-1.6, 0]),
        structureProp(`${CAMP_KIT}#rack`, [1.6, 0.3], 0.2),
        structureProp(`${CAMP_KIT}#firewoodPile`, [0, -2]),
        structureProp(`${CAMP_KIT}#bedroll`, [-1, 2], 0.3, false),
        structureProp(`${BUILDINGS_KIT}#toolRack`, [-3.4, -1.2], QUARTER_TURN),
        structureProp(`${BUILDINGS_KIT}#waterBarrel`, [2.6, -1.6]),
        clutter(WOODLAND_YARD_GOODS, 5, [2.4, 3.6], { layer: PropLayer.Structure }),
    ],
    { wornGroundMargin: metresToUnits(0.5) }
);

const logYard = (spots: readonly [number, number][]) => [
    structureProp(LOG_CART, [0, -2], 0.3),
    structureProp(`${CAMP_KIT}#firewoodPile`, [-3, 0]),
    structureProp(`${CAMP_KIT}#firewoodPile`, [-3.4, 1.6], 0.4),
    structureProp(`${CAMP_KIT}#logSeat`, [2.5, 1.5], QUARTER_TURN),
    structureProp(`${BUILDINGS_KIT}#palisade`, [3.6, -3.8]),
    structureProp(`${BUILDINGS_KIT}#crateStack`, [2.6, -1], 0.2),
    structureProp(`${BUILDINGS_KIT}#chopBlock`, [0.8, 2.4]),
    structureProp(`${OUTPOST_KIT}#sawhorse`, [-0.6, 1.8], 0.3),
    ...enemySpots(spots),
];

export const WOODCUTTER_HUT = scene(
    "woodcutter-hut",
    [
        structureProp(`${BUILDINGS_KIT}#logCabin`, [0, -2.5]),
        structureProp(`${BUILDINGS_KIT}#workbench`, [3.4, 1.4], -0.3),
        structureProp(`${BUILDINGS_KIT}#chopBlock`, [-2.4, 1.6]),
        structureProp(`${CAMP_KIT}#firewoodPile`, [-4, -1], QUARTER_TURN),
        structureProp(`${BUILDINGS_KIT}#waterBarrel`, [3.6, -1.4]),
        clutter(WOODLAND_YARD_GOODS, 4, [3.4, 4.6], { layer: PropLayer.Structure }),
        marker("landmark"),
    ],
    HOUSE_FOOTING
);

export const WOODCUTTER_LOG_YARD = scene("woodcutter-log-yard", logYard([]), {
    wornGroundMargin: metresToUnits(1),
});

export const WOODCUTTER_RAIDED_YARD = scene(
    "woodcutter-raided-yard",
    [
        ...place(WOODCUTTER_PLACE, WOODLAND_YARD),
        structureProp(LOG_CART, [3, 9.6], 0.3),
        ...enemySpots([
            [-1.5, 2],
            [1.5, 2.5],
            [0, 5],
        ]),
        marker("landmark"),
    ],
    ROUTE_PLACE_FOOTING
);

export const BANDIT_FARMSTEAD = scene(
    "bandit-farmstead",
    [
        ...place(FARMSTEAD_PLACE, WOODLAND_YARD),
        structureProp(CAMP_FIRE_PIT, [3, 9.6], 0, false),
        ...enemySpots([
            [-1.7, 1.4],
            [1.7, 1.4],
            [0, 4],
        ]),
        marker("landmark"),
    ],
    ROUTE_PLACE_FOOTING
);

const WOODLAND_STAIRS = stairScenes(
    "woodland",
    flight(
        {
            treads: stepSlabs(BUILDINGS_KIT),
            sides: EDGE_OUTCROPS,
            sideLayer: PropLayer.Rock,
            edging: STAIR_EDGING,
            guards: `${SHRINE_KIT}#lantern`,
            crown: null,
        },
        NARROW_PASSAGE
    ),
    flight(
        {
            treads: stepSlabs(BUILDINGS_KIT),
            sides: modelsOf(SCAN_BOULDERS),
            sideLayer: PropLayer.Rock,
            edging: STAIR_EDGING,
            guards: FOX_GUARDIAN,
            crown: `${TEMPLE_KIT}#gate`,
        },
        GRAND_STAIR
    )
);

export const WOODLAND_BAND_FILL: readonly ISceneRecipe[] = [
    ...GREAT_ROOT_BOUNDARY,
    ...WOODLAND_EDGE_SCREE,
    WOODLAND_EDGE_GUARD,
    OUTCROP_COVER,
];

export const WOODLAND_SCENES: IThemeScenes = {
    ...NO_SCENES,
    ...waterEdgeScenes(STAND_IN_ROCKS, STAND_IN_FOLIAGE, modelsOf(DEAD_TREES)),
    shrine: [WOODLAND_SHRINE],
    camp: [WOODLAND_TENT_CAMP, WOODLAND_WATCHTOWER],
    cover: [OUTCROP_COVER],
    side: [WOODLAND_LORE_GLADE],
    waterfall: [WOODLAND_FALLS_GLADE],
    bossArena: [WOODLAND_BOSS_ARENA],
    massifFace: MASSIF_FACES,
    ...WOODLAND_STAIRS,
    slope: WOODLAND_OUTCROPS,
    edgeBlocker: WOODLAND_EDGE_SCREE,
    edgeGuard: [WOODLAND_EDGE_GUARD],
    blockerBand: [blockerBandScene(modelsOf(SCAN_BOULDERS), STAND_IN_FOLIAGE)],
    borderWall: borderWallScenes(WOODLAND_EDGE_KIT),
    gapRim: gapRimScenes(WOODLAND_EDGE_KIT),
    ...puzzleGateScenes("woodland", `${TEMPLE_KIT}#gate`),
    perch: [perchScene("hunter-stand", `${BUILDINGS_KIT}#perchStand`)],
    ...SECRET_WALL_SCENES,
    ...crossingScenes(`${RUINS_EDGE_PIECES}#slab`, "/models/scans/BoulderSlab.gltf"),
};

import { metresToUnits } from "@/constants/world";
import { PropLayer } from "@/types/world";
import type {
    SceneModel,
    IPlaceStyle,
    IPlaceShape,
    ISceneRecipe,
    IThemeScenes,
} from "@/types/scenes";
import { QUARTER_TURN } from "@/lib/helpers";
import { SCENE_LAYOUT } from "@/constants/placement";
import { DEAD_TREES, SCAN_BOULDERS } from "@/themes/PropCatalogue";
import {
    RUINS_KIT,
    BROKEN_WALL,
    SHRINE_KIT,
    CAMP_TENT,
    single,
    routeYard,
    PLACE_ENEMY_SPOTS,
    structureProp,
    FALLEN_KNIGHT,
    pair,
    widened,
    scene,
    place,
    BROKEN_THRONE,
    row,
    clutter,
    marker,
    adaptive,
    FERNS,
    EDGE_FOOTING,
    STAND_IN_FOLIAGE,
    STONE_SHRINE_PARTS,
    TURTLE_STELE,
    STONE_SHRINE_FOOTING,
    GUARDIAN_HEAD,
    SIEGE_WRECK,
    enemySpots,
    MEMORIAL_CAIRN,
    stairScenes,
    flight,
    stepSlabs,
    STAIR_EDGING,
    NARROW_PASSAGE,
    GRAND_STAIR,
    BROKEN_WALL_COVER,
    standInScenes,
    modelsOf,
    blockerBandScene,
    borderWallScenes,
    RUINS_EDGE_KIT,
    gapRimScenes,
    puzzleGateScenes,
    perchScene,
    SECRET_WALL_SCENES,
    crossingScenes,
    RUINS_EDGE_PIECES,
} from "@/themes/scenes/SceneRecipeBuilders";

const TORN_BANNER = `${RUINS_KIT}#tornBanner`;

const RUBBLE_PILE = `${RUINS_KIT}#rubblePile`;

const BATTLE_DEBRIS = `${RUINS_KIT}#battleDebris`;

const SUNKEN_PAGODA_SINK = metresToUnits(2.2);

const GUARDIAN_HEAD_SINK = metresToUnits(1);

const RUIN_GROUND_GOODS: readonly SceneModel[] = [
    RUBBLE_PILE,
    "/models/architecture/Bricks.gltf",
    "/models/architecture/Brick.gltf",
];

const RUINED_HOUSES: readonly SceneModel[] = [
    `${RUINS_KIT}#longHallRuin`,
    `${RUINS_KIT}#cottageRuin`,
    `${RUINS_KIT}#timberHouseRuin`,
];

const KEEP_PLACE: IPlaceStyle = {
    floor: null,
    frontage: RUINED_HOUSES,
    oppositeFrontage: [BROKEN_WALL],
    stalls: [`${RUINS_KIT}#brazier`, `${RUINS_KIT}#weaponRack`],
    counterGoods: [],
    groundGoods: RUIN_GROUND_GOODS,
    overhead: [],
};

const KEEP_LANE_PLACE: IPlaceStyle = {
    ...KEEP_PLACE,
    oppositeFrontage: null,
    stalls: [],
};

const KEEP_HALL_PLACE: IPlaceStyle = {
    ...KEEP_PLACE,
    frontage: [BROKEN_WALL],
    stalls: [],
};

const SUNKEN_TEMPLE_PLACE: IPlaceStyle = {
    floor: null,
    frontage: [BROKEN_WALL],
    oppositeFrontage: null,
    stalls: ["/models/architecture/Column_Round.gltf", `${SHRINE_KIT}#lantern`],
    counterGoods: [],
    groundGoods: RUIN_GROUND_GOODS,
    overhead: [`${SHRINE_KIT}#prayerFlags`],
};

const BATTLE_CAMP_PLACE: IPlaceStyle = {
    floor: null,
    frontage: [CAMP_TENT, `${RUINS_KIT}#palisade`],
    oppositeFrontage: [`${RUINS_KIT}#palisade`],
    stalls: [`${RUINS_KIT}#weaponRack`, `${RUINS_KIT}#brazier`, TORN_BANNER],
    counterGoods: [],
    groundGoods: [
        BATTLE_DEBRIS,
        "/models/architecture/Crate.gltf",
        "/models/architecture/Barrel.gltf",
        "/models/architecture/Chest.gltf",
    ],
    overhead: [],
};

const RUIN_YARD_SHAPE: IPlaceShape = { width: 14, length: 16 };

const RUIN_LANE_SHAPE: IPlaceShape = { width: 14, length: 22 };

const KEEP_HALL_SHAPE: IPlaceShape = { width: 22, length: 24 };

const sunkenPagoda = (at: [number, number], yaw = 0) =>
    single(`${RUINS_KIT}#teaHallWorn`, at, {
        yaw,
        sink: SUNKEN_PAGODA_SINK,
        collides: true,
        layer: PropLayer.Structure,
    });

const RUIN_FOOTING: Partial<ISceneRecipe> = { wornGroundMargin: metresToUnits(1) };

export const KEEP_COURTYARD = routeYard(
    "keep-courtyard",
    KEEP_PLACE,
    RUIN_YARD_SHAPE,
    PLACE_ENEMY_SPOTS,
    [
        structureProp(FALLEN_KNIGHT, [-RUIN_YARD_SHAPE.width / 2 - 2.5, 2], QUARTER_TURN),
        ...pair(TORN_BANNER, [2.6, RUIN_YARD_SHAPE.length / 2 + 0.4]),
    ]
);

export const KEEP_LANE = routeYard("keep-lane", KEEP_LANE_PLACE, RUIN_LANE_SHAPE, []);

const shatteredKeep = (factor: number) => {
    const shape = widened(KEEP_HALL_SHAPE, factor);
    return scene(
        "shattered-keep",
        [
            ...place(KEEP_HALL_PLACE, shape),
            structureProp(`${RUINS_KIT}#bellTowerRuin`, [0, -shape.length / 2 - 2.3]),
            structureProp(BROKEN_THRONE, [0, -shape.length / 2 + 2.5]),
            ...pair(TORN_BANNER, [3, -shape.length / 2 + 2.5]),
            ...pair(TORN_BANNER, [4, shape.length / 2]),
            row(
                [BROKEN_WALL],
                [
                    [-shape.width / 2, -shape.length / 2 - 6],
                    [shape.width / 2, -shape.length / 2 - 6],
                ],
                [0, 0.3]
            ),
            clutter(RUIN_GROUND_GOODS, 10, [4, 9], { layer: PropLayer.Debris }),
            marker("landmark", [0, -shape.length / 2]),
        ],
        { wornGroundMargin: metresToUnits(2), maxElevationSpread: metresToUnits(2) }
    );
};

export const SHATTERED_KEEP = adaptive(shatteredKeep, 1, SCENE_LAYOUT.landmarkStretch);

const RUBBLE_GUARD = scene(
    "rubble-guard",
    [
        clutter(RUIN_GROUND_GOODS, 4, [0, 2.4], { layer: PropLayer.Debris }),
        clutter(FERNS, 3, [0.5, 2.5]),
    ],
    EDGE_FOOTING
);

export const KEEP_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "keep-wall",
        [
            row(
                [BROKEN_WALL],
                [
                    [-6, 0],
                    [6, 0],
                ],
                [0, 0.2],
                { yawJitter: 0.05 }
            ),
            clutter(RUIN_GROUND_GOODS, 4, [1.5, 4], { layer: PropLayer.Debris }),
            clutter(STAND_IN_FOLIAGE, 4, [2.5, 5]),
        ],
        EDGE_FOOTING
    ),
    scene(
        "keep-broken-gate",
        [
            structureProp("/models/architecture/Wall_ArchRound_Broken.gltf", [0, 0]),
            structureProp(BROKEN_WALL, [-4.2, 0.3], 0.1),
            structureProp(TORN_BANNER, [2.6, -1], 0, false),
            clutter(RUIN_GROUND_GOODS, 3, [1.5, 3.5], { layer: PropLayer.Debris }),
        ],
        EDGE_FOOTING
    ),
];

export const BURIED_TEMPLE_SHRINE = scene(
    "buried-temple-shrine",
    [
        ...STONE_SHRINE_PARTS,
        structureProp(TURTLE_STELE, [-2.8, -1.6], 0.3),
        sunkenPagoda([0, -7]),
        clutter(RUIN_GROUND_GOODS, 4, [4.5, 6], { layer: PropLayer.Debris }),
    ],
    STONE_SHRINE_FOOTING
);

export const SUNKEN_TEMPLE_COURT = routeYard(
    "sunken-temple-court",
    SUNKEN_TEMPLE_PLACE,
    RUIN_YARD_SHAPE,
    PLACE_ENEMY_SPOTS,
    [
        single(GUARDIAN_HEAD, [-RUIN_YARD_SHAPE.width / 2 - 1, RUIN_YARD_SHAPE.length / 2 + 4], {
            yaw: QUARTER_TURN * 2,
            sink: GUARDIAN_HEAD_SINK,
            collides: true,
            layer: PropLayer.Structure,
        }),
        sunkenPagoda([RUIN_YARD_SHAPE.width / 2 + 5.5, 1], -QUARTER_TURN),
    ]
);

export const TABLET_GLADE = scene(
    "tablet-glade",
    [
        structureProp(TURTLE_STELE, [0, 0]),
        clutter(RUIN_GROUND_GOODS, 3, [1.2, 2.4], { layer: PropLayer.Debris }),
        clutter(FERNS, 10, [1.5, 3.5]),
        marker("loreStone", [0, 1.6]),
    ],
    { seeksBackdrop: true }
);

export const TEMPLE_RUIN_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "temple-ruin-columns",
        [
            structureProp(BROKEN_WALL, [0, 0]),
            structureProp("/models/architecture/Column_Round.gltf", [-3, 0.8]),
            structureProp("/models/architecture/Column_Square.gltf", [3, 0.6]),
            clutter(FERNS, 6, [1.5, 4]),
        ],
        EDGE_FOOTING
    ),
];

const battleLine = (spots: readonly [number, number][]) => [
    structureProp(SIEGE_WRECK, [0, -1.5], 0.4),
    ...pair(TORN_BANNER, [3.4, 0.5]),
    clutter([BATTLE_DEBRIS], 2, [2.5, 5], { layer: PropLayer.Structure }),
    clutter(RUIN_GROUND_GOODS, 3, [3, 6], { layer: PropLayer.Debris }),
    ...enemySpots(spots),
];

export const BATTLEFIELD_CAMP = routeYard(
    "battlefield-camp",
    BATTLE_CAMP_PLACE,
    RUIN_YARD_SHAPE,
    PLACE_ENEMY_SPOTS,
    [structureProp(SIEGE_WRECK, [RUIN_YARD_SHAPE.width / 2 + 3, 3], 0.4)]
);

export const BATTLE_LINE = scene("battle-line", battleLine([]), RUIN_FOOTING);

export const MEMORIAL_CAIRN_SITE = scene(
    "memorial-cairn",
    [
        structureProp(MEMORIAL_CAIRN, [0, 0]),
        ...pair(TORN_BANNER, [1.8, -0.8]),
        clutter([BATTLE_DEBRIS], 1, [2.2, 4], { layer: PropLayer.Structure }),
        clutter(FERNS, 6, [2.5, 4.5]),
        marker("loreStone", [0, 1.6]),
    ],
    { seeksBackdrop: true }
);

export const BATTLEFIELD_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "battlefield-palisade",
        [
            row(
                [`${RUINS_KIT}#palisade`],
                [
                    [-4, 0],
                    [4, 0],
                ],
                [0.3, 0.8],
                { yawJitter: 0.15 }
            ),
            clutter([BATTLE_DEBRIS], 2, [1.5, 3.5], { layer: PropLayer.Structure }),
            clutter(STAND_IN_FOLIAGE, 4, [2.5, 5]),
        ],
        EDGE_FOOTING
    ),
];

const RUINS_STAIRS = stairScenes(
    "ruins",
    flight(
        {
            treads: stepSlabs(RUINS_KIT),
            sides: [BROKEN_WALL],
            sideLayer: PropLayer.Structure,
            edging: STAIR_EDGING,
            guards: TORN_BANNER,
            crown: null,
        },
        NARROW_PASSAGE
    ),
    flight(
        {
            treads: stepSlabs(RUINS_KIT),
            sides: [BROKEN_WALL],
            sideLayer: PropLayer.Structure,
            edging: STAIR_EDGING,
            guards: TORN_BANNER,
            crown: "/models/architecture/Wall_ArchRound_Broken.gltf",
        },
        GRAND_STAIR
    )
);

export const KEEP_BAND_FILL: readonly ISceneRecipe[] = [
    ...KEEP_BOUNDARY,
    RUBBLE_GUARD,
    BROKEN_WALL_COVER,
];

export const RUINS_SCENES: IThemeScenes = {
    ...standInScenes(modelsOf(DEAD_TREES)),
    ...RUINS_STAIRS,
    shrine: [BURIED_TEMPLE_SHRINE],
    camp: [KEEP_COURTYARD],
    cover: [BROKEN_WALL_COVER],
    side: [TABLET_GLADE],
    settled: [KEEP_LANE],
    bossArena: [SHATTERED_KEEP],
    edgeBlocker: KEEP_BOUNDARY,
    edgeGuard: [RUBBLE_GUARD],
    blockerBand: [blockerBandScene(modelsOf(SCAN_BOULDERS), FERNS)],
    borderWall: borderWallScenes(RUINS_EDGE_KIT),
    gapRim: gapRimScenes(RUINS_EDGE_KIT),
    ...puzzleGateScenes("ruins", "/models/architecture/Wall_ArchRound_Broken.gltf"),
    perch: [perchScene("broken-stand", `${RUINS_KIT}#perchStand`)],
    ...SECRET_WALL_SCENES,
    ...crossingScenes(`${RUINS_EDGE_PIECES}#slab`),
};

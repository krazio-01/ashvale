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
import { SCAN_BOULDERS, GRASS_TUFTS, DEAD_TREES } from "@/themes/PropCatalogue";
import {
    scene,
    structureProp,
    EDGE_FOOTING,
    MARKET_KIT,
    GRAIN_SACKS,
    PRODUCE_BASKET,
    CERAMIC_JARS,
    HOUSES_KIT,
    TOWN_FLOOR,
    MILLSTONE,
    TEA_KIT,
    place,
    enemySpots,
    marker,
    ROUTE_PLACE_FOOTING,
    PLACE_ENEMY_SPOTS,
    routeYard,
    TOWN_YARD_SHAPE,
    widened,
    row,
    adaptive,
    clutter,
    STAND_IN_FOLIAGE,
    single,
    SHRINE_CORE_SCALE,
    pair,
    FERNS,
    STONE_SHRINE_FOOTING,
    pavedPath,
    flight,
    stepSlabs,
    modelsOf,
    stairScenes,
    NARROW_PASSAGE,
    GRAND_STAIR,
    standInScenes,
    OUTCROP_COVER,
    blockerBandScene,
    borderWallScenes,
    SETTLEMENT_EDGE_KIT,
    gapRimScenes,
    puzzleGateScenes,
    perchScene,
    SECRET_WALL_SCENES,
    crossingScenes,
    SETTLEMENT_EDGE_PIECES,
} from "@/themes/scenes/SceneRecipeBuilders";

export const FENCE_GUARD = scene(
    "fence-guard",
    [
        structureProp("/models/medieval-village/Prop_WoodenFence_Single.gltf", [-1, 0]),
        structureProp("/models/medieval-village/Prop_WoodenFence_Extension1.gltf", [1, 0]),
    ],
    EDGE_FOOTING
);

const STALL_GOODS: readonly SceneModel[] = [
    `${MARKET_KIT}#produceCrate`,
    `${MARKET_KIT}#greensCrate`,
    `${MARKET_KIT}#clothBolts`,
    `${MARKET_KIT}#potStack`,
];

const TOWN_GROUND_GOODS: readonly SceneModel[] = [
    GRAIN_SACKS,
    PRODUCE_BASKET,
    CERAMIC_JARS,
    `${HOUSES_KIT}#crateStack`,
    `${HOUSES_KIT}#waterBarrel`,
    `${HOUSES_KIT}#basket`,
    "/models/architecture/Barrel.gltf",
];

const TOWN_FRONTAGE: readonly SceneModel[] = [
    `${HOUSES_KIT}#shopHouse`,
    `${HOUSES_KIT}#shopHouseCream`,
    `${HOUSES_KIT}#tallTownhouse`,
    `${HOUSES_KIT}#tallTownhouseWhite`,
    `${HOUSES_KIT}#timberHouse`,
    `${HOUSES_KIT}#timberHouseOchre`,
    `${HOUSES_KIT}#cottage`,
    `${HOUSES_KIT}#cottageSlate`,
];

const TOWN_WALL = `${HOUSES_KIT}#townWall`;

const MARKET_PLACE: IPlaceStyle = {
    floor: TOWN_FLOOR,
    frontage: TOWN_FRONTAGE,
    oppositeFrontage: null,
    stalls: [`${MARKET_KIT}#marketStall`],
    counterGoods: STALL_GOODS,
    groundGoods: [...TOWN_GROUND_GOODS, ...STALL_GOODS],
    overhead: [`${MARKET_KIT}#bunting`],
};

const TOWN_STREET_PLACE: IPlaceStyle = {
    floor: TOWN_FLOOR,
    frontage: [
        `${HOUSES_KIT}#inn`,
        `${HOUSES_KIT}#longHall`,
        `${HOUSES_KIT}#cottageWorn`,
        `${HOUSES_KIT}#timberHouseWorn`,
        ...TOWN_FRONTAGE,
    ],
    oppositeFrontage: null,
    stalls: ["/models/architecture/Cart.gltf", `${HOUSES_KIT}#workbench`],
    counterGoods: [`${HOUSES_KIT}#jug`, `${HOUSES_KIT}#basket`, CERAMIC_JARS],
    groundGoods: TOWN_GROUND_GOODS,
    overhead: [],
};

const SMITHY_PLACE: IPlaceStyle = {
    floor: null,
    frontage: [`${HOUSES_KIT}#smithy`],
    oppositeFrontage: [TOWN_WALL],
    stalls: [
        `${HOUSES_KIT}#forgeHearth`,
        `${HOUSES_KIT}#anvil`,
        `${HOUSES_KIT}#quenchTrough`,
        `${HOUSES_KIT}#weaponRack`,
        `${HOUSES_KIT}#workbench`,
    ],
    counterGoods: [`${HOUSES_KIT}#jug`, `${HOUSES_KIT}#crateStack`],
    groundGoods: [
        `${HOUSES_KIT}#crateStack`,
        `${HOUSES_KIT}#waterBarrel`,
        `${HOUSES_KIT}#chopBlock`,
        "/models/architecture/Barrel.gltf",
    ],
    overhead: [],
};

const GUARD_POST_PLACE: IPlaceStyle = {
    floor: TOWN_FLOOR,
    frontage: [`${HOUSES_KIT}#guardHouse`],
    oppositeFrontage: [TOWN_WALL],
    stalls: [`${HOUSES_KIT}#weaponRack`, `${HOUSES_KIT}#brazier`],
    counterGoods: [],
    groundGoods: [
        `${HOUSES_KIT}#crateStack`,
        `${HOUSES_KIT}#hayBale`,
        "/models/architecture/Barrel.gltf",
    ],
    overhead: [],
};

const MILL_PLACE: IPlaceStyle = {
    floor: null,
    frontage: [`${HOUSES_KIT}#millHouse`],
    oppositeFrontage: [`${HOUSES_KIT}#barn`],
    stalls: ["/models/architecture/Cart.gltf", `${HOUSES_KIT}#workbench`, MILLSTONE],
    counterGoods: [GRAIN_SACKS, `${HOUSES_KIT}#basket`],
    groundGoods: [
        GRAIN_SACKS,
        PRODUCE_BASKET,
        `${HOUSES_KIT}#hayBale`,
        `${HOUSES_KIT}#crateStack`,
        `${HOUSES_KIT}#waterBarrel`,
    ],
    overhead: [],
};

const TEA_PLACE: IPlaceStyle = {
    floor: null,
    frontage: [`${HOUSES_KIT}#teaHall`],
    oppositeFrontage: [`${TEA_KIT}#courtyardWall`],
    stalls: [`${TEA_KIT}#lowTable`],
    counterGoods: [],
    groundGoods: [CERAMIC_JARS, `${HOUSES_KIT}#jug`],
    overhead: [`${TEA_KIT}#lanternString`],
};

const BELL_SQUARE_PLACE: IPlaceStyle = {
    ...MARKET_PLACE,
    stalls: [],
    overhead: [],
};

const MARKET_SHAPE: IPlaceShape = { width: 16, length: 22 };

const TOWN_STREET_SHAPE: IPlaceShape = { width: 14, length: 22 };

const MILL_SHAPE: IPlaceShape = { width: 14, length: 16 };

const BELL_SQUARE_SHAPE: IPlaceShape = { width: 22, length: 24 };

const marketSquare = (spots: readonly [number, number][]) => [
    ...place(MARKET_PLACE, MARKET_SHAPE),
    structureProp(`${MARKET_KIT}#well`, [5.4, 11.8]),
    structureProp(`${MARKET_KIT}#noticeBoard`, [-5.4, -11.8]),
    ...enemySpots(spots),
    marker("landmark"),
];

export const MARKET_STALLS = scene("market-stalls", marketSquare([]), ROUTE_PLACE_FOOTING);

export const MARKET_BRAWL = scene(
    "market-brawl",
    marketSquare(PLACE_ENEMY_SPOTS),
    ROUTE_PLACE_FOOTING
);

export const TOWN_STREET = scene(
    "town-street",
    [
        ...place(TOWN_STREET_PLACE, TOWN_STREET_SHAPE),
        structureProp(`${MARKET_KIT}#well`, [4.2, 0]),
        marker("landmark"),
    ],
    ROUTE_PLACE_FOOTING
);

export const SMITHY_YARD = routeYard("smithy-yard", SMITHY_PLACE, TOWN_YARD_SHAPE, []);

export const SMITHY_BRAWL = routeYard(
    "smithy-brawl",
    SMITHY_PLACE,
    TOWN_YARD_SHAPE,
    PLACE_ENEMY_SPOTS
);

export const GUARD_POST = routeYard(
    "guard-post",
    GUARD_POST_PLACE,
    TOWN_YARD_SHAPE,
    PLACE_ENEMY_SPOTS
);

export const MARKET_NOTICE = scene(
    "market-notice",
    [
        structureProp(`${MARKET_KIT}#noticeBoard`, [0, 0]),
        structureProp(`${HOUSES_KIT}#crateStack`, [1.5, -0.4], 0.3),
        structureProp("/models/architecture/Barrel.gltf", [-1.4, -0.3]),
        marker("loreStone", [0, 1.4]),
    ],
    { wornGroundMargin: metresToUnits(0.8), seeksBackdrop: true }
);

const bellTowerSquare = (factor: number, includePaving = true) => {
    const shape = widened(BELL_SQUARE_SHAPE, factor);
    return scene(
        "bell-tower-square",
        [
            ...place(BELL_SQUARE_PLACE, shape, includePaving),
            structureProp(`${HOUSES_KIT}#bellTower`, [0, -shape.length / 2 - 2.3]),
            row(
                [TOWN_WALL],
                [
                    [-shape.width / 2, -shape.length / 2 - 6],
                    [shape.width / 2, -shape.length / 2 - 6],
                ],
                [0, 0.1]
            ),
            structureProp(`${MARKET_KIT}#well`, [6.5, 9]),
            marker("landmark", [0, -shape.length / 2]),
        ],
        { wornGroundMargin: metresToUnits(2), maxElevationSpread: metresToUnits(2) }
    );
};

export const BELL_TOWER_SQUARE = adaptive(
    bellTowerSquare,
    1,
    SCENE_LAYOUT.landmarkStretch,
    (factor) => bellTowerSquare(factor, false)
);

export const MARKET_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "town-wall",
        [
            row(
                [TOWN_WALL],
                [
                    [-6, 0],
                    [6, 0],
                ],
                [0, 0.1],
                { yawJitter: 0.05 }
            ),
            clutter(STAND_IN_FOLIAGE, 4, [2.5, 5]),
        ],
        EDGE_FOOTING
    ),
    scene(
        "market-cart-block",
        [
            structureProp("/models/architecture/Cart.gltf", [0, 0], 0.4),
            structureProp("/models/medieval-village/Prop_WoodenFence_Single.gltf", [-2, 0.6]),
            structureProp("/models/medieval-village/Prop_WoodenFence_Extension1.gltf", [2.2, 0.2]),
            structureProp(`${HOUSES_KIT}#hayBale`, [0.4, -1.4], 0.3),
            clutter(STAND_IN_FOLIAGE, 3, [2.5, 5]),
        ],
        EDGE_FOOTING
    ),
];

const MILL_WHEEL = [
    structureProp(`${MARKET_KIT}#waterWheel`, [-MILL_SHAPE.width / 2 - 2.9, -4.9], QUARTER_TURN),
];

export const RIVER_MILL = routeYard("river-mill", MILL_PLACE, MILL_SHAPE, [], MILL_WHEEL);

export const MILL_YARD = routeYard(
    "mill-yard",
    MILL_PLACE,
    MILL_SHAPE,
    PLACE_ENEMY_SPOTS,
    MILL_WHEEL
);

export const MILL_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "mill-fence-line",
        [
            structureProp("/models/medieval-village/Prop_WoodenFence_Single.gltf", [-1, 0]),
            structureProp("/models/medieval-village/Prop_WoodenFence_Extension2.gltf", [1, 0]),
            structureProp(`${HOUSES_KIT}#hayBale`, [0.2, -1.6], 0.2),
            clutter(STAND_IN_FOLIAGE, 5, [2, 5]),
        ],
        EDGE_FOOTING
    ),
];

export const TEA_HOUSE_SHRINE = scene(
    "tea-house-shrine",
    [
        single(`${TEA_KIT}#paving`, [0, 0], { sink: 0.05, layer: PropLayer.Structure }),
        single("/models/sculpts/ShrineCore.gltf", [0, -0.8], {
            scale: SHRINE_CORE_SCALE,
            collides: true,
            layer: PropLayer.Structure,
        }),
        ...pair(`${TEA_KIT}#lanternPost`, [2.4, 1.2]),
        structureProp(`${TEA_KIT}#courtyardWall`, [0, -3.2]),
        clutter(FERNS, 6, [3.6, 5]),
        marker("shrine", [0, 1.6]),
    ],
    STONE_SHRINE_FOOTING
);

export const TEA_COURTYARD = routeYard(
    "tea-courtyard",
    TEA_PLACE,
    TOWN_YARD_SHAPE,
    PLACE_ENEMY_SPOTS,
    [
        pavedPath(`${TEA_KIT}#paving`, [-TOWN_YARD_SHAPE.length / 2, TOWN_YARD_SHAPE.length / 2]),
        ...pair(`${TEA_KIT}#lanternPost`, [2.4, TOWN_YARD_SHAPE.length / 2 + 0.4]),
    ]
);

export const TEA_TERRACE = scene(
    "tea-terrace",
    [
        structureProp(`${TEA_KIT}#lowTable`, [-1.6, 0], 0.1),
        structureProp(`${TEA_KIT}#lowTable`, [1.6, 0.4], -0.2),
        structureProp(`${TEA_KIT}#lanternString`, [0, -1.8], 0, false),
        structureProp(`${TEA_KIT}#lanternPost`, [3.6, -1]),
        structureProp(CERAMIC_JARS, [-3.4, -1], 0.5),
    ],
    { wornGroundMargin: metresToUnits(0.5) }
);

export const TEA_HOUSE_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "tea-courtyard-walls",
        [
            structureProp(`${TEA_KIT}#courtyardWall`, [-2.1, 0]),
            structureProp(`${TEA_KIT}#courtyardWall`, [2.1, 0.3], 0.1),
            clutter(FERNS, 5, [1.5, 4]),
        ],
        EDGE_FOOTING
    ),
];

const SETTLEMENT_FLIGHT: Parameters<typeof flight>[0] = {
    treads: stepSlabs(HOUSES_KIT),
    sides: modelsOf(SCAN_BOULDERS),
    sideLayer: PropLayer.Rock,
    edging: modelsOf(GRASS_TUFTS),
    guards: `${TEA_KIT}#lanternPost`,
    crown: null,
};

const SETTLEMENT_STAIRS = stairScenes(
    "settlement",
    flight(SETTLEMENT_FLIGHT, NARROW_PASSAGE),
    flight(SETTLEMENT_FLIGHT, GRAND_STAIR)
);

export const MARKET_BAND_FILL: readonly ISceneRecipe[] = [...MARKET_BOUNDARY, FENCE_GUARD];

export const SETTLEMENT_SCENES: IThemeScenes = {
    ...standInScenes(modelsOf(DEAD_TREES)),
    ...SETTLEMENT_STAIRS,
    cover: [OUTCROP_COVER],
    settled: [TOWN_STREET],
    edgeBlocker: MARKET_BOUNDARY,
    edgeGuard: [FENCE_GUARD],
    blockerBand: [blockerBandScene(modelsOf(SCAN_BOULDERS), STAND_IN_FOLIAGE)],
    borderWall: borderWallScenes(SETTLEMENT_EDGE_KIT),
    gapRim: gapRimScenes(SETTLEMENT_EDGE_KIT),
    ...puzzleGateScenes("settlement", "/models/architecture/Arch_Round.gltf"),
    perch: [perchScene("watch-stand", `${HOUSES_KIT}#perchStand`)],
    ...SECRET_WALL_SCENES,
    ...crossingScenes(`${SETTLEMENT_EDGE_PIECES}#slab`),
};

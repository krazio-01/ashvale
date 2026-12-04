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
import { HIGHLANDS_BOULDERS, HIGHLANDS_GRASS, DEAD_TREES } from "@/themes/PropCatalogue";
import {
    HIGHLANDS_KIT,
    SHRINE_KIT,
    WEAVING_LOOM,
    SPRING_TROUGH,
    TOWN_FLOOR,
    TEMPLE_KIT,
    PACK_LOAD,
    scene,
    STONE_SHRINE_PARTS,
    structureProp,
    pair,
    STONE_SHRINE_FOOTING,
    routeYard,
    PLACE_ENEMY_SPOTS,
    SIGNAL_HORN,
    widened,
    place,
    bellInFrame,
    marker,
    adaptive,
    row,
    clutter,
    STAND_IN_FOLIAGE,
    EDGE_FOOTING,
    STAND_IN_ROCKS,
    SIGNAL_BEACON,
    TOWN_YARD_SHAPE,
    CLIFF_WINCH,
    BRIDGE_ANCHOR,
    stairScenes,
    flight,
    stepSlabs,
    modelsOf,
    NARROW_PASSAGE,
    GRAND_STAIR,
    HIGHLAND_ROCK_COVER,
    standInScenes,
    blockerBandScene,
    borderWallScenes,
    HIGHLANDS_EDGE_KIT,
    gapRimScenes,
    puzzleGateScenes,
    perchScene,
    SECRET_WALL_SCENES,
    crossingScenes,
    RUINS_EDGE_PIECES,
} from "@/themes/scenes/SceneRecipeBuilders";

const STUPA = `${HIGHLANDS_KIT}#stupa`;

const PRAYER_WHEELS = `${HIGHLANDS_KIT}#prayerWheels`;

const PRAYER_FLAGS = `${SHRINE_KIT}#prayerFlags`;

const CAIRN = `${HIGHLANDS_KIT}#cairn`;

const WAYSTONE = `${HIGHLANDS_KIT}#waystone`;

const HIGHLAND_PALISADE = `${HIGHLANDS_KIT}#palisade`;

const SPEAR_STACK = `${HIGHLANDS_KIT}#spearStack`;

const WATCH_TOWER = `${HIGHLANDS_KIT}#watchTower`;

const MONASTERY_HALL = `${HIGHLANDS_KIT}#monasteryHall`;

const MONASTERY_WALL = `${HIGHLANDS_KIT}#monasteryWall`;

const HIGHLAND_YARD_GOODS: readonly SceneModel[] = [
    `${HIGHLANDS_KIT}#crateStack`,
    `${HIGHLANDS_KIT}#waterBarrel`,
    `${HIGHLANDS_KIT}#basket`,
    `${HIGHLANDS_KIT}#chopBlock`,
];

const HIGHLAND_HUTS: readonly SceneModel[] = [
    `${HIGHLANDS_KIT}#stoneHut`,
    `${HIGHLANDS_KIT}#stoneHutSlate`,
    `${HIGHLANDS_KIT}#herderLonghouse`,
];

const MONASTERY_PLACE: IPlaceStyle = {
    floor: null,
    frontage: [MONASTERY_HALL],
    oppositeFrontage: [PRAYER_WHEELS],
    stalls: [WEAVING_LOOM, `${SHRINE_KIT}#lantern`],
    counterGoods: [],
    groundGoods: [
        `${HIGHLANDS_KIT}#jug`,
        `${HIGHLANDS_KIT}#basket`,
        `${HIGHLANDS_KIT}#waterBarrel`,
    ],
    overhead: [PRAYER_FLAGS],
};

const MONK_CELLS_PLACE: IPlaceStyle = {
    ...MONASTERY_PLACE,
    frontage: [`${HIGHLANDS_KIT}#stoneHut`, `${HIGHLANDS_KIT}#stoneHutSlate`],
    stalls: [WEAVING_LOOM, SPRING_TROUGH],
};

const MONASTERY_SUMMIT_PLACE: IPlaceStyle = {
    floor: TOWN_FLOOR,
    frontage: [MONASTERY_WALL],
    oppositeFrontage: null,
    stalls: [],
    counterGoods: [],
    groundGoods: [`${SHRINE_KIT}#lantern`, `${TEMPLE_KIT}#incenseBurner`],
    overhead: [PRAYER_FLAGS],
};

const FORT_PLACE: IPlaceStyle = {
    floor: null,
    frontage: [`${HIGHLANDS_KIT}#barracks`],
    oppositeFrontage: [HIGHLAND_PALISADE],
    stalls: [`${HIGHLANDS_KIT}#weaponRack`, SPEAR_STACK, `${HIGHLANDS_KIT}#brazier`],
    counterGoods: [],
    groundGoods: HIGHLAND_YARD_GOODS,
    overhead: [],
};

const BEACON_POST_PLACE: IPlaceStyle = {
    ...FORT_PLACE,
    frontage: [WATCH_TOWER],
    stalls: [SPEAR_STACK, `${HIGHLANDS_KIT}#brazier`],
};

const WAYSTATION_PLACE: IPlaceStyle = {
    floor: null,
    frontage: HIGHLAND_HUTS,
    oppositeFrontage: [`${HIGHLANDS_KIT}#dryStoneWall`, `${HIGHLANDS_KIT}#stoneHut`],
    stalls: [PACK_LOAD, SPRING_TROUGH, `${HIGHLANDS_KIT}#workbench`],
    counterGoods: [`${HIGHLANDS_KIT}#jug`, `${HIGHLANDS_KIT}#basket`],
    groundGoods: [...HIGHLAND_YARD_GOODS, PACK_LOAD],
    overhead: [PRAYER_FLAGS],
};

const HIGHLAND_YARD_SHAPE: IPlaceShape = { width: 14, length: 18 };

const SUMMIT_SHAPE: IPlaceShape = { width: 22, length: 24 };

const HIGHLAND_YARD_ENDS = HIGHLAND_YARD_SHAPE.length / 2 + 1;

export const MONASTERY_SHRINE = scene(
    "monastery-shrine",
    [
        ...STONE_SHRINE_PARTS,
        structureProp(STUPA, [0, -4.6]),
        ...pair(PRAYER_WHEELS, [4.4, -0.8], { yaw: QUARTER_TURN }),
        structureProp(PRAYER_FLAGS, [0, 2.6], 0, false),
    ],
    STONE_SHRINE_FOOTING
);

export const MONASTERY_COURT = routeYard(
    "monastery-court",
    MONASTERY_PLACE,
    HIGHLAND_YARD_SHAPE,
    PLACE_ENEMY_SPOTS,
    [
        structureProp(STUPA, [HIGHLAND_YARD_SHAPE.width / 2 + 3, -4]),
        ...pair(SIGNAL_HORN, [3.5, HIGHLAND_YARD_ENDS], { yaw: QUARTER_TURN }),
    ]
);

export const MONK_CELLS = routeYard(
    "monk-cells",
    MONK_CELLS_PLACE,
    HIGHLAND_YARD_SHAPE,
    [],
    [structureProp(STUPA, [-HIGHLAND_YARD_SHAPE.width / 2 - 3, 3])]
);

const spireMonastery = (factor: number, includePaving = true) => {
    const shape = widened(SUMMIT_SHAPE, factor);
    return scene(
        "spire-monastery",
        [
            ...place(MONASTERY_SUMMIT_PLACE, shape, includePaving),
            structureProp(MONASTERY_HALL, [0, -shape.length / 2 - 3]),
            structureProp(`${HIGHLANDS_KIT}#bellTower`, [-shape.width / 2 - 3.5, -6]),
            ...bellInFrame([shape.width / 2 - 3, -shape.length / 2 + 3], -QUARTER_TURN),
            ...pair(STUPA, [6, -shape.length / 2 + 2.5]),
            ...pair(SIGNAL_HORN, [4, shape.length / 2], { yaw: QUARTER_TURN }),
            marker("landmark", [0, -shape.length / 2]),
        ],
        { wornGroundMargin: metresToUnits(2), maxElevationSpread: metresToUnits(2) }
    );
};

export const SPIRE_MONASTERY = adaptive(spireMonastery, 1, SCENE_LAYOUT.landmarkStretch, (factor) =>
    spireMonastery(factor, false)
);

export const MONASTERY_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "monastery-wall",
        [
            row(
                [MONASTERY_WALL],
                [
                    [-6, 0],
                    [6, 0],
                ],
                [0, 0.1]
            ),
            structureProp(PRAYER_FLAGS, [0, 1.6], 0, false),
            clutter(STAND_IN_FOLIAGE, 4, [2.5, 5]),
        ],
        EDGE_FOOTING
    ),
    scene(
        "stupa-terrace",
        [
            structureProp(STUPA, [0, 0]),
            structureProp(PRAYER_WHEELS, [3.4, 0.4], -0.2),
            clutter(STAND_IN_ROCKS, 3, [2.5, 4.5]),
        ],
        EDGE_FOOTING
    ),
];

export const WATCH_FORT = routeYard(
    "watch-fort",
    FORT_PLACE,
    HIGHLAND_YARD_SHAPE,
    PLACE_ENEMY_SPOTS,
    [
        structureProp(`${HIGHLANDS_KIT}#fortGate`, [0, HIGHLAND_YARD_ENDS], 0, false),
        structureProp(WATCH_TOWER, [HIGHLAND_YARD_SHAPE.width / 2 + 3.5, 3], -QUARTER_TURN),
        structureProp(SIGNAL_BEACON, [HIGHLAND_YARD_SHAPE.width / 2 + 3, -5]),
        structureProp(SIGNAL_HORN, [-HIGHLAND_YARD_SHAPE.width / 2 - 2.5, 4], QUARTER_TURN),
    ]
);

export const BEACON_POST = routeYard(
    "beacon-post",
    BEACON_POST_PLACE,
    TOWN_YARD_SHAPE,
    [],
    [
        structureProp(SIGNAL_BEACON, [TOWN_YARD_SHAPE.width / 2 + 2.5, 0]),
        structureProp(CLIFF_WINCH, [-TOWN_YARD_SHAPE.width / 2 - 2.5, 2], QUARTER_TURN),
    ]
);

export const BEACON_LOOKOUT = scene(
    "beacon-lookout",
    [
        structureProp(SIGNAL_BEACON, [0, 0]),
        structureProp(SIGNAL_HORN, [2.8, 1.4], -0.6),
        structureProp(CAIRN, [-2.4, 1]),
        clutter(STAND_IN_ROCKS, 3, [3, 5]),
        marker("landmark"),
    ],
    { seeksBackdrop: true }
);

export const FORT_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "fort-palisade",
        [
            row(
                [HIGHLAND_PALISADE],
                [
                    [-6, 0],
                    [6, 0],
                ],
                [0, 0.1],
                { yawJitter: 0.05 }
            ),
            structureProp(SPEAR_STACK, [2, 1.6]),
            clutter(STAND_IN_FOLIAGE, 4, [2.5, 5]),
        ],
        EDGE_FOOTING
    ),
];

const WAYSTATION_ENDS = [
    structureProp(WAYSTONE, [2.6, HIGHLAND_YARD_ENDS]),
    structureProp(CAIRN, [-2.8, HIGHLAND_YARD_ENDS + 0.2]),
    structureProp(WAYSTONE, [-2.6, -HIGHLAND_YARD_ENDS], Math.PI),
];

export const WAYSTATION = routeYard(
    "waystation",
    WAYSTATION_PLACE,
    HIGHLAND_YARD_SHAPE,
    [],
    WAYSTATION_ENDS
);

export const WAYSTATION_RAID = routeYard(
    "waystation-raid",
    WAYSTATION_PLACE,
    HIGHLAND_YARD_SHAPE,
    PLACE_ENEMY_SPOTS,
    WAYSTATION_ENDS
);

export const WAYSIDE_CAIRNS = scene(
    "wayside-cairns",
    [
        ...STONE_SHRINE_PARTS,
        structureProp(CAIRN, [-3, -1.6]),
        structureProp(CAIRN, [3.2, -1.2]),
        structureProp(WAYSTONE, [0, -3.4]),
        structureProp(PRAYER_FLAGS, [0, 2.6], 0, false),
    ],
    STONE_SHRINE_FOOTING
);

export const ROPE_CROSSING = scene(
    "rope-crossing",
    [
        structureProp(BRIDGE_ANCHOR, [0, 0]),
        structureProp(CLIFF_WINCH, [3.2, 0.8], -0.4),
        structureProp(CAIRN, [-2.8, 1.2]),
        structureProp(PACK_LOAD, [1.6, 2.6], 0.5),
        marker("loreStone", [0, 2.4]),
    ],
    { seeksBackdrop: true }
);

const CAIRN_GUARD = scene(
    "cairn-guard",
    [structureProp(CAIRN, [0, 0]), clutter(STAND_IN_FOLIAGE, 3, [1, 2.5])],
    EDGE_FOOTING
);

export const WAYSTATION_BOUNDARY: readonly ISceneRecipe[] = [
    scene(
        "dry-stone-wall",
        [
            row(
                [`${HIGHLANDS_KIT}#dryStoneWall`],
                [
                    [-6, 0],
                    [6, 0],
                ],
                [0, 0.2],
                { yawJitter: 0.05 }
            ),
            structureProp(CAIRN, [3.5, 1.8]),
            clutter(STAND_IN_ROCKS, 3, [2.5, 5]),
        ],
        EDGE_FOOTING
    ),
];

const HIGHLANDS_STAIRS = stairScenes(
    "highlands",
    flight(
        {
            treads: stepSlabs(HIGHLANDS_KIT),
            sides: modelsOf(HIGHLANDS_BOULDERS),
            sideLayer: PropLayer.Rock,
            edging: modelsOf(HIGHLANDS_GRASS),
            guards: CAIRN,
            crown: PRAYER_FLAGS,
        },
        NARROW_PASSAGE
    ),
    flight(
        {
            treads: stepSlabs(HIGHLANDS_KIT),
            sides: modelsOf(HIGHLANDS_BOULDERS),
            sideLayer: PropLayer.Rock,
            edging: modelsOf(HIGHLANDS_GRASS),
            guards: STUPA,
            crown: PRAYER_FLAGS,
        },
        GRAND_STAIR
    )
);

export const MONASTERY_BAND_FILL: readonly ISceneRecipe[] = [
    ...MONASTERY_BOUNDARY,
    CAIRN_GUARD,
    HIGHLAND_ROCK_COVER,
];

export const HIGHLANDS_SCENES: IThemeScenes = {
    ...standInScenes(modelsOf(DEAD_TREES)),
    ...HIGHLANDS_STAIRS,
    shrine: [WAYSIDE_CAIRNS],
    camp: [WATCH_FORT],
    cover: [HIGHLAND_ROCK_COVER],
    side: [ROPE_CROSSING],
    settled: [WAYSTATION],
    bossArena: [SPIRE_MONASTERY],
    edgeBlocker: WAYSTATION_BOUNDARY,
    edgeGuard: [CAIRN_GUARD],
    blockerBand: [blockerBandScene(modelsOf(HIGHLANDS_BOULDERS), STAND_IN_FOLIAGE)],
    borderWall: borderWallScenes(HIGHLANDS_EDGE_KIT),
    gapRim: gapRimScenes(HIGHLANDS_EDGE_KIT),
    ...puzzleGateScenes("highlands", `${HIGHLANDS_KIT}#fortGate`),
    perch: [perchScene("stone-stand", `${HIGHLANDS_KIT}#perchStand`)],
    ...SECRET_WALL_SCENES,
    ...crossingScenes(`${RUINS_EDGE_PIECES}#slab`, "/models/scans/BoulderSlab.gltf"),
};

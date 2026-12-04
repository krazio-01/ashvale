import {
    BELL_FRAME,
    metresToUnits,
    MODEL_MODULE_SEPARATOR,
    GAP_CROSSING,
    TERRAIN,
} from "@/constants/world";
import { PropLayer } from "@/types/world";
import type { DangerCrossingKind } from "@/types/world";
import type { IThemeProp } from "@/types/themes";
import type {
    IThemeScenes,
    SceneModel,
    ISinglePieceSpec,
    IClutterPieceSpec,
    SceneMarkerKind,
    IMarkerPieceSpec,
    IStructureRecipe,
    IStructurePieceSpec,
    ISceneRecipe,
    IPlaceShape,
    IRowPieceSpec,
    IPlaceStyle,
    IFlightPieceSpec,
    IFlightShape,
    IEdgeKit,
    ScenePieceSpec,
} from "@/types/scenes";
import type { ModelPath } from "@/constants/models";
import { MODELS } from "@/constants/models";
import { range, QUARTER_TURN, FULL_TURN, requireAbove } from "@/lib/helpers";
import { PLAYER } from "@/constants/player";
import {
    singleSpec,
    layerCollides,
    SURFACE_KINDS,
    PLACE_LAYOUT,
    FLIGHT_LAYOUT,
    BLOCKER_BAND,
    PERCH_STAND,
} from "@/constants/placement";
import {
    BOULDERS,
    UNDERGROWTH,
    BUSHES,
    GRASS_TUFTS,
    SCAN_BOULDERS,
    HIGHLANDS_LOOSE_ROCKS,
    HIGHLANDS_GRASS,
    HIGHLANDS_BOULDERS,
    HIGHLANDS_BOULDER_SCALE,
} from "@/themes/PropCatalogue";

export const NO_SCENES: IThemeScenes = {
    start: [],
    shrine: [],
    perch: [],
    camp: [],
    cover: [],
    side: [],
    bossArena: [],
    arenaBand: [],
    settled: [],
    massifFace: [],
    spring: [],
    outflow: [],
    pool: [],
    waterfall: [],
    stairs: [],
    grandStairs: [],
    cliff: [],
    slope: [],
    edgeBlocker: [],
    borderWall: [],
    edgeGuard: [],
    blockerBand: [],
    puzzleGate: [],
    secretWall: [],
    ford: [],
    gapRim: [],
    gorgeLedge: [],
    collapsingBridge: [],
};

const SPRING_REACH_METRES = 2;

const OUTFLOW_STONE_OFFSET_METRES = 1;

const SPRING_STONES: readonly [number, number, number][] = [
    [0.0, 0.1, 2.8],
    [-0.35, 0.0, 2.6],
    [0.35, 0.0, 2.6],
    [-0.7, -0.12, 2.5],
    [0.7, -0.12, 2.5],
    [-1.05, -0.3, 2.3],
    [1.05, -0.3, 2.3],
    [-1.35, -0.5, 2.2],
    [1.35, -0.5, 2.2],
    [0.0, 0.8, 3.6],
    [-0.4, 0.75, 3.4],
    [0.4, 0.75, 3.4],
    [-0.85, 0.6, 3.2],
    [0.85, 0.6, 3.2],
    [-0.2, 1.25, 3.8],
    [0.2, 1.25, 3.8],
    [-0.6, 1.15, 3.5],
    [0.6, 1.15, 3.5],
    [0.0, 1.6, 4.0],
];

const STONE_SINK = 0.3;

const FORD_STONES: readonly [number, number, number][] = [
    [-2.6, 0.3, 0.4],
    [0, -0.3, -0.2],
    [2.6, 0.4, 0.7],
];

const FORD_STONE_SPREAD_METRES = 3;

const SECRET_ARCH_SINK_METRES = 0.4;

const SECRET_WALL_RUBBLE_COUNT = 7;

const SECRET_WALL_RUBBLE_SCALE = range(0.2, 0.35);

const SECRET_WALL_FOLIAGE_COUNT = 8;

const PAVING_SINK = -0.03;

const PAVING_TILE_METRES = 2;

export const SHRINE_KIT = "/models/kits/WoodlandShrine.gltf";

export const CAMP_KIT = "/models/kits/WoodlandCamp.gltf";

export const MASONRY_KIT = "/models/kits/WoodlandMasonry.gltf";

export const CANOPY_KIT = "/models/kits/WoodlandCanopy.gltf";

export const TEMPLE_KIT = "/models/kits/WoodlandTemple.gltf";

export const OUTPOST_KIT = "/models/kits/WoodlandOutpost.gltf";

export const BUILDINGS_KIT = "/models/kits/WoodlandBuildings.gltf";

export const MARKET_KIT = "/models/kits/SettlementMarket.gltf";

export const TEA_KIT = "/models/kits/SettlementTeaHouse.gltf";

export const HOUSES_KIT = "/models/kits/SettlementHouses.gltf";

export const RUINS_KIT = "/models/kits/RuinsBuildings.gltf";

export const FALLEN_KNIGHT = "/models/sculpts/FallenKnight.gltf";

export const GUARDIAN_HEAD = "/models/sculpts/GuardianHead.gltf";

export const TURTLE_STELE = "/models/sculpts/TurtleStele.gltf";

const SEALED_ARCH = "/models/sculpts/SealedArch.gltf";

const STEPPING_STONE = "/models/sculpts/SteppingStone.gltf";

const BRIDGE_PLANK = "/models/sculpts/BridgePlank.gltf";

const BRIDGE_POST = "/models/sculpts/BridgePost.gltf";

const SEALED_DOOR = "/models/sculpts/SealedDoor.gltf";

export const SIEGE_WRECK = "/models/sculpts/SiegeWreck.gltf";

export const MEMORIAL_CAIRN = "/models/sculpts/MemorialCairn.gltf";

export const BROKEN_THRONE = "/models/sculpts/BrokenThrone.gltf";

export const GRAIN_SACKS = "/models/sculpts/GrainSacks.gltf";

export const PRODUCE_BASKET = "/models/sculpts/ProduceBasket.gltf";

export const MILLSTONE = "/models/sculpts/Millstone.gltf";

export const CERAMIC_JARS = "/models/sculpts/CeramicJars.gltf";

export const CAMP_TENT = "/models/sculpts/CampTent.gltf";

export const GIANT_TREE = "/models/sculpts/GiantTreeTrunk.gltf";

export const CAMP_FIRE_PIT = "/models/sculpts/CampFirePit.gltf";

export const FOX_GUARDIAN = "/models/sculpts/FoxGuardian.gltf";

const TEMPLE_BELL = "/models/sculpts/TempleBell.gltf";

export const ARCHERY_TARGET = "/models/sculpts/ArcheryTarget.gltf";

export const LOG_CART = "/models/sculpts/LogCart.gltf";

export const HIGHLANDS_KIT = "/models/kits/HighlandsBuildings.gltf";

export const SIGNAL_BEACON = "/models/sculpts/SignalBeacon.gltf";

export const SIGNAL_HORN = "/models/sculpts/SignalHorn.gltf";

export const CLIFF_WINCH = "/models/sculpts/CliffWinch.gltf";

export const BRIDGE_ANCHOR = "/models/sculpts/BridgeAnchor.gltf";

export const PACK_LOAD = `${HIGHLANDS_KIT}#crateStack`;

export const WEAVING_LOOM = `${HIGHLANDS_KIT}#workbench`;

export const SPRING_TROUGH = "/models/sculpts/SpringTrough.gltf";

export const bellInFrame = (at: [number, number], yaw: number) => [
    structureProp(`${TEMPLE_KIT}#bellFrame`, at, yaw),
    single(TEMPLE_BELL, at, {
        yaw,
        perch: {
            on: `${TEMPLE_KIT}#bellFrame`,
            scale: 1,
            heightMetres:
                BELL_FRAME.beamHeightMetres -
                BELL_FRAME.bellHeightMetres -
                BELL_FRAME.hangGapMetres,
        },
        layer: PropLayer.Structure,
    }),
];

export const GIANT_TREE_SCALE = 2;

export const GIANT_TREE_ROOT_SINK = metresToUnits(0.5);

export const SHRINE_CORE_SCALE = 1.35;

const SHRINE_LANTERN_SCALE = 1.3;

export const LORE_STONE_SCALE = 1.3;

const isModelPath = (path: string): path is ModelPath => Object.hasOwn(MODELS, path);

const isSceneModel = (model: string): model is SceneModel => {
    const [path = "", module] = model.split(MODEL_MODULE_SEPARATOR);
    if (!isModelPath(path)) return false;
    const entry = MODELS[path];
    return (
        module === undefined ||
        ("modules" in entry && entry.modules.some((name) => name === module))
    );
};

export const modelsOf = (...props: IThemeProp[][]): SceneModel[] => {
    const models: SceneModel[] = [];
    for (const group of props)
        for (const { modelPath } of group) if (isModelPath(modelPath)) models.push(modelPath);
    return models;
};

export const single = (
    model: SceneModel,
    [x, z]: [number, number] = [0, 0],
    options: Partial<Omit<ISinglePieceSpec, "piece" | "model" | "at">> = {}
): ISinglePieceSpec => {
    const spec = singleSpec(model, [metresToUnits(x), metresToUnits(z)], options);
    spec.collides = layerCollides(spec.layer, options.collides);
    return spec;
};

export const clutter = (
    models: readonly SceneModel[],
    count: number,
    [innerMetres, outerMetres]: [number, number],
    options: Partial<Omit<IClutterPieceSpec, "piece" | "models" | "count" | "reach">> = {}
): IClutterPieceSpec => {
    const spec: IClutterPieceSpec = {
        piece: "clutter",
        models,
        count,
        reach: [metresToUnits(innerMetres), metresToUnits(outerMetres)],
        around: [0, 0],
        scaleRange: range(0.85, 1.2),
        sink: 0,
        outsideSite: false,
        collides: false,
        isUnseated: false,
        layer: PropLayer.Groundcover,
        ...options,
    };
    spec.collides = layerCollides(spec.layer, options.collides);
    return spec;
};

export const marker = (
    kind: SceneMarkerKind,
    [x, z]: [number, number] = [0, 0],
    yaw = 0
): IMarkerPieceSpec => ({
    piece: "marker",
    marker: kind,
    at: [metresToUnits(x), metresToUnits(z)],
    yaw,
});

export const structure = (recipe: IStructureRecipe): IStructurePieceSpec => ({
    piece: "structure",
    structure: recipe,
    at: [0, 0],
    yaw: 0,
});

export const scene = (
    id: string,
    pieces: ISceneRecipe["pieces"],
    options: Partial<Omit<ISceneRecipe, "id" | "pieces">> = {}
): ISceneRecipe => ({
    id,
    pieces,
    zone: "solidFootprint",
    maxSteepness: 0.3,
    maxElevationSpread: metresToUnits(1),
    wornGroundMargin: null,
    seeksBackdrop: false,
    straddlesTrail: false,
    facesApproach: false,
    adaptive: null,
    ...options,
});

export const adaptive = (
    build: (factor: number) => ISceneRecipe,
    smallest: number,
    largest: number,
    buildForFit?: (factor: number) => ISceneRecipe
): ISceneRecipe => ({ ...build(1), adaptive: { build, smallest, largest, buildForFit } });

export const widened = (shape: IPlaceShape, factor: number): IPlaceShape => ({
    ...shape,
    width: shape.width * factor,
});

export const waterEdgeScenes = (
    rocks: readonly SceneModel[],
    foliage: readonly SceneModel[],
    trees: readonly SceneModel[]
): Pick<IThemeScenes, "spring" | "outflow" | "pool"> => ({
    spring: [
        scene(
            "spring",
            [
                ...SPRING_STONES.flatMap(([cross, back, scale], index) => {
                    const model = rocks[index % rocks.length];
                    return model
                        ? [
                              single(
                                  model,
                                  [cross * SPRING_REACH_METRES, -back * SPRING_REACH_METRES],
                                  {
                                      scale,
                                      sink: STONE_SINK,
                                  }
                              ),
                          ]
                        : [];
                }),
                clutter(foliage, 10, [0.2, 2.2], {
                    around: [0, -metresToUnits(SPRING_REACH_METRES) * 0.6],
                }),
            ],
            { zone: "keepOut" }
        ),
    ],
    outflow: [
        scene(
            "outflow",
            [-1, 1].flatMap((side) =>
                rocks.slice(0, 1).map((model) =>
                    single(model, [side * OUTFLOW_STONE_OFFSET_METRES, 0], {
                        scale: 1.55,
                        sink: STONE_SINK,
                    })
                )
            ),
            { zone: "keepOut" }
        ),
    ],
    pool: [
        scene(
            "pool",
            [
                clutter(rocks, 6, [0.15, 0.85], {
                    outsideSite: true,
                    scaleRange: range(0.8, 1.3),
                    sink: 0.2,
                    layer: PropLayer.Rock,
                }),
                clutter(foliage, 14, [0.1, 1]),
                clutter(trees, 1, [1.5, 2.5], { outsideSite: true, layer: PropLayer.Canopy }),
            ],
            { zone: "keepOut" }
        ),
    ],
});

const massifFaceScene = (models: readonly SceneModel[]): ISceneRecipe =>
    scene("massif-face", [{ piece: "boulderFace", models, crestShare: null }], {
        zone: "keepOut",
    });

export const MASSIF_FACES = [massifFaceScene(SURFACE_KINDS.rock.models)];

export const HOUSE_FOOTING: Partial<ISceneRecipe> = {
    maxSteepness: 0.12,
    maxElevationSpread: 0.35,
    wornGroundMargin: metresToUnits(1.5),
};

const pavedFloor = (
    [widthMetres, lengthMetres]: [number, number],
    tileScale: number,
    floor: SceneModel
) => {
    const tileMetres = PAVING_TILE_METRES * tileScale;
    const across = Math.round(widthMetres / tileMetres);
    const along = Math.round(lengthMetres / tileMetres);
    return Array.from({ length: across * along }, (_, index) =>
        single(
            floor,
            [
                ((index % across) - (across - 1) / 2) * tileMetres,
                (Math.floor(index / across) - (along - 1) / 2) * tileMetres,
            ],
            { scale: tileScale, sink: PAVING_SINK, layer: PropLayer.Structure }
        )
    );
};

export const row = (
    models: readonly SceneModel[],
    [[fromX, fromZ], [toX, toZ]]: [[number, number], [number, number]],
    [nearestGap, widestGap]: readonly [number, number],
    options: Partial<Omit<IRowPieceSpec, "piece" | "models" | "from" | "to" | "gap">> = {}
): IRowPieceSpec => ({
    piece: "row",
    models,
    from: [metresToUnits(fromX), metresToUnits(fromZ)],
    to: [metresToUnits(toX), metresToUnits(toZ)],
    gap: [metresToUnits(nearestGap), metresToUnits(widestGap)],
    yaw: 0,
    yawJitter: 0,
    alignsFront: false,
    fitsWidth: null,
    scale: 1,
    sink: 0,
    collides: true,
    dress: [],
    layer: PropLayer.Structure,
    ...options,
});

export const place = (style: IPlaceStyle, { width, length }: IPlaceShape, includePaving = true) => {
    const layout = PLACE_LAYOUT;
    const halfWidth = width / 2;
    const halfLength = length / 2;
    const sideReach = halfLength - layout.endMarginMetres;
    const edges: {
        line: [[number, number], [number, number]];
        yaw: number;
        frontage: readonly SceneModel[];
    }[] = [
        {
            line: [
                [-halfWidth, -sideReach],
                [-halfWidth, sideReach],
            ],
            yaw: QUARTER_TURN,
            frontage: style.frontage,
        },
        {
            line: [
                [halfWidth, sideReach],
                [halfWidth, -sideReach],
            ],
            yaw: -QUARTER_TURN,
            frontage: style.oppositeFrontage ?? style.frontage,
        },
    ];
    const inset = (
        { line: [[fromX, fromZ], [toX, toZ]], yaw }: (typeof edges)[number],
        metres: number
    ): [[number, number], [number, number]] => {
        const [inwardX, inwardZ] = [Math.sin(yaw) * metres, Math.cos(yaw) * metres];
        return [
            [fromX + inwardX, fromZ + inwardZ],
            [toX + inwardX, toZ + inwardZ],
        ];
    };
    const goods = { yawJitter: FULL_TURN, sink: 0.02 };
    return [
        ...(style.floor && (includePaving || layerCollides(PropLayer.Structure, undefined))
            ? pavedFloor([width, length], layout.floorTileScale, style.floor)
            : []),
        ...edges.flatMap((edge) => [
            row(edge.frontage, edge.line, layout.frontageGapMetres, {
                yaw: edge.yaw,
                alignsFront: true,
            }),
            row(style.groundGoods, inset(edge, layout.goodsInsetMetres), layout.goodsGapMetres, {
                ...goods,
                yaw: edge.yaw,
            }),
            row(style.stalls, inset(edge, layout.stallInsetMetres), layout.stallGapMetres, {
                yaw: edge.yaw,
                alignsFront: true,
                dress: style.counterGoods,
            }),
            row(
                style.groundGoods,
                inset(edge, layout.stallInsetMetres + layout.frontGoodsMetres),
                layout.frontGoodsGapMetres,
                { ...goods, yaw: edge.yaw }
            ),
        ]),
        row(
            style.overhead,
            [
                [0, -sideReach],
                [0, sideReach],
            ],
            layout.overheadGapMetres,
            {
                fitsWidth: metresToUnits(width - layout.overheadInsetMetres * 2),
                collides: false,
            }
        ),
    ];
};

export const structureProp = (model: SceneModel, at: [number, number], yaw = 0, collides = true) =>
    single(model, at, { yaw, collides, layer: PropLayer.Structure });

export const pavedPath = (model: SceneModel, [fromZ, toZ]: [number, number]) =>
    row(
        [model],
        [
            [0, fromZ],
            [0, toZ],
        ],
        [0.05, 0.1],
        { scale: 0.4, sink: PAVING_SINK, collides: false }
    );

export const flight = (
    pieces: Omit<IFlightPieceSpec, "piece" | "pathWidth" | "treadDepth" | "sideLip" | "sideReach">,
    { pathMetres, treadMetres, sideLipMetres, sideReachMetres }: IFlightShape
): IFlightPieceSpec => {
    const pathWidth = metresToUnits(pathMetres);
    requireAbove(
        "stairs tread width",
        pathWidth * FLIGHT_LAYOUT.treadWidthShare[0],
        4 * PLAYER.radius
    );
    return {
        piece: "flight",
        ...pieces,
        pathWidth,
        treadDepth: metresToUnits(treadMetres),
        sideLip: metresToUnits(sideLipMetres),
        sideReach: metresToUnits(sideReachMetres),
    };
};

const STAIRS_SCENE_OPTIONS: Partial<Omit<ISceneRecipe, "id" | "pieces">> = {
    zone: "keepOut",
    wornGroundMargin: metresToUnits(0.5),
};

export const stairScenes = (
    theme: string,
    passage: IFlightPieceSpec,
    grandStair: IFlightPieceSpec
): Pick<IThemeScenes, "stairs" | "grandStairs"> => ({
    stairs: [scene(`${theme}-passage`, [passage], STAIRS_SCENE_OPTIONS)],
    grandStairs: [
        scene(`${theme}-grand-stair`, [grandStair, marker("landmark")], STAIRS_SCENE_OPTIONS),
    ],
});

export const STAND_IN_ROCKS = modelsOf(BOULDERS);

export const STAND_IN_FOLIAGE = modelsOf(UNDERGROWTH, BUSHES);

export const standInScenes = (trees: readonly SceneModel[]): IThemeScenes => ({
    ...NO_SCENES,
    ...waterEdgeScenes(STAND_IN_ROCKS, STAND_IN_FOLIAGE, trees),
    massifFace: MASSIF_FACES,
});

export const FERNS = modelsOf(UNDERGROWTH);

export const pair = (
    model: SceneModel,
    [x, z]: [number, number],
    options: Partial<Omit<ISinglePieceSpec, "piece" | "model" | "at" | "mirrored">> = {}
) =>
    [-1, 1].map((side) =>
        single(model, [side * x, z], {
            collides: true,
            layer: PropLayer.Structure,
            ...options,
            mirrored: side > 0,
        })
    );

export const lanternPair = pair(`${SHRINE_KIT}#lantern`, [2.4, 1.5], {
    scale: SHRINE_LANTERN_SCALE,
});

export const STONE_SHRINE_PARTS = [
    single(`${SHRINE_KIT}#paving`, [0, 0], {
        sink: 0.05,
        layer: PropLayer.Structure,
    }),
    single("/models/sculpts/ShrineCore.gltf", [0, -0.8], {
        scale: SHRINE_CORE_SCALE,
        collides: true,
        layer: PropLayer.Structure,
    }),
    ...lanternPair,
    clutter(FERNS, 8, [3.6, 5]),
    marker("shrine", [0, 1.6]),
];

export const STONE_SHRINE_FOOTING: Partial<ISceneRecipe> = {
    wornGroundMargin: metresToUnits(0.5),
    seeksBackdrop: true,
};

export const ROUTE_PLACE_FOOTING: Partial<ISceneRecipe> = {
    maxElevationSpread: metresToUnits(2),
    wornGroundMargin: metresToUnits(1.5),
    straddlesTrail: true,
};

export const enemySpots = (spots: readonly [number, number][]) =>
    spots.map((spot) => marker("enemySpot", spot));

export const EDGE_FOOTING: Partial<ISceneRecipe> = {
    zone: "keepOut",
    maxSteepness: Infinity,
    maxElevationSpread: Infinity,
};

export const EDGE_OUTCROPS: readonly SceneModel[] = [
    "/models/scans/OutcropLayered.gltf",
    "/models/scans/OutcropStepped.gltf",
    "/models/scans/BoulderJagged.gltf",
];

const coverScene = (
    id: string,
    [first, second]: [SceneModel, SceneModel],
    layer: PropLayer,
    scale = 1
): ISceneRecipe =>
    scene(`cover-${id}`, [
        single(first, [0, 0], { scale, sink: 0.2, collides: true, layer }),
        single(second, [2.4, 0.8], { scale, yaw: 0.6, sink: 0.2, collides: true, layer }),
    ]);

export const OUTCROP_COVER = coverScene(
    "outcrops",
    ["/models/scans/OutcropStepped.gltf", "/models/scans/BoulderJagged.gltf"],
    PropLayer.Rock
);

const BAND_BOULDERS: readonly SceneModel[] = [
    "/models/scans/BandWallLong.gltf",
    "/models/scans/BandWallBroad.gltf",
];

export const blockerBandScene = (
    medium: readonly SceneModel[],
    dressing: readonly SceneModel[]
): ISceneRecipe =>
    scene(
        "blocker-band",
        [
            {
                piece: "boulderFace",
                models: BAND_BOULDERS,
                crestShare: BLOCKER_BAND.crestShare,
                footModels: [...EDGE_OUTCROPS, ...medium],
            },
            clutter(dressing, 6, [3, 11]),
        ],
        EDGE_FOOTING
    );

export const SETTLEMENT_EDGE_PIECES = "/models/kits/SettlementEdge.gltf";

export const RUINS_EDGE_PIECES = "/models/kits/RuinsEdge.gltf";

const WOODLAND_EDGE_PIECES = "/models/kits/WoodlandEdge.gltf";

const BRICKS: readonly SceneModel[] = [
    "/models/medieval-village/Prop_Brick1.gltf",
    "/models/medieval-village/Prop_Brick2.gltf",
    "/models/medieval-village/Prop_Brick3.gltf",
    "/models/medieval-village/Prop_Brick4.gltf",
];

export const SETTLEMENT_EDGE_KIT: IEdgeKit = {
    anchor: [
        `${SETTLEMENT_EDGE_PIECES}#kerbRail`,
        `${SETTLEMENT_EDGE_PIECES}#kerbRun`,
        `${SETTLEMENT_EDGE_PIECES}#kerbRail`,
    ],
    poses: [
        { scale: 1.5, yaw: 0 },
        { scale: 1.5, yaw: 0.05 },
        { scale: 1.5, yaw: -0.05 },
    ],
    neighbour: [`${SETTLEMENT_EDGE_PIECES}#kerbBroken`, `${SETTLEMENT_EDGE_PIECES}#kerbRun`],
    rubble: BRICKS,
    floor: ["/models/architecture/Bricks.gltf", "/models/medieval-village/Prop_Brick3.gltf"],
    dressing: modelsOf(GRASS_TUFTS),
};

export const RUINS_EDGE_KIT: IEdgeKit = {
    anchor: [
        `${RUINS_EDGE_PIECES}#wallStub`,
        `${RUINS_EDGE_PIECES}#brokenColumn`,
        `${RUINS_EDGE_PIECES}#copingRow`,
    ],
    poses: [
        { scale: 1.4, yaw: 0.2 },
        { scale: 1.2, yaw: -0.5 },
        { scale: 1.5, yaw: 0.1 },
    ],
    neighbour: [`${RUINS_EDGE_PIECES}#copingRow`, `${RUINS_EDGE_PIECES}#brokenColumn`],
    rubble: [
        "/models/architecture/Brick.gltf",
        "/models/medieval-village/Prop_Brick1.gltf",
        "/models/medieval-village/Prop_Vine1.gltf",
        "/models/medieval-village/Prop_Vine4.gltf",
    ],
    floor: ["/models/architecture/Bricks.gltf", "/models/architecture/Column_Square.gltf"],
    dressing: [...FERNS, ...modelsOf(GRASS_TUFTS)],
};

export const HIGHLANDS_EDGE_KIT: IEdgeKit = {
    anchor: modelsOf(SCAN_BOULDERS),
    neighbour: modelsOf(SCAN_BOULDERS),
    rubble: modelsOf(HIGHLANDS_LOOSE_ROCKS),
    floor: ["/models/highlands/Rock_1.gltf", "/models/highlands/Rock_2.gltf"],
    dressing: [...modelsOf(HIGHLANDS_GRASS), ...modelsOf(GRASS_TUFTS)],
};

export const WOODLAND_EDGE_KIT: IEdgeKit = {
    anchor: [
        "/models/scans/BoulderSlab.gltf",
        `${WOODLAND_EDGE_PIECES}#fallenLog`,
        "/models/scans/BoulderJagged.gltf",
    ],
    poses: [
        { scale: 1, yaw: 0.15 },
        { scale: 1.5, yaw: -0.3 },
        { scale: 1.3, yaw: 0.8 },
    ],
    neighbour: [`${WOODLAND_EDGE_PIECES}#rootClump`, "/models/scans/BoulderSlab.gltf"],
    rubble: [
        "/models/woodland/Pebble_Round_1.gltf",
        "/models/woodland/Pebble_Round_3.gltf",
        "/models/woodland/Pebble_Square_1.gltf",
        "/models/woodland/Pebble_Square_4.gltf",
    ],
    floor: ["/models/scans/BoulderJagged.gltf"],
    dressing: [...FERNS, ...modelsOf(GRASS_TUFTS)],
};

const BORDER_WALL_MIDDLE: readonly SceneModel[] = [
    "/models/scans/OutcropLayered.gltf",
    "/models/scans/OutcropStepped.gltf",
];

const BORDER_WALL_CAP: readonly SceneModel[] = [
    "/models/scans/BoulderJagged.gltf",
    "/models/scans/BoulderSlab.gltf",
];

export const borderWallScenes = ({ rubble, dressing }: IEdgeKit): ISceneRecipe[] => [
    scene(
        "border-wall",
        [
            {
                piece: "boulderFace",
                models: BORDER_WALL_MIDDLE,
                crestShare: null,
                wall: { base: BAND_BOULDERS, cap: BORDER_WALL_CAP },
            },
            clutter(rubble, 5, [2, 9], { collides: false }),
            ...(dressing ? [clutter(dressing, 8, [2, 10], { collides: false })] : []),
        ],
        EDGE_FOOTING
    ),
];

export const gapRimScenes = (kit: IEdgeKit): ISceneRecipe[] =>
    GAP_CROSSING.rimSlabs.map((slab, index) => {
        const { scale, yaw } = kit.poses?.[index] ?? slab;
        return scene(
            `gap-rim-${index}`,
            [
                single(kit.anchor[index % kit.anchor.length], [0, -GAP_CROSSING.rimSetbackMetres], {
                    scale,
                    yaw,
                    collides: true,
                    isUnseated: true,
                    layer: PropLayer.Rock,
                }),
                single(
                    kit.neighbour[index % kit.neighbour.length],
                    [
                        GAP_CROSSING.rimNeighbourMetres * (index % 2 === 0 ? 1 : -1),
                        -GAP_CROSSING.rimSetbackMetres - 2,
                    ],
                    {
                        scale: scale * GAP_CROSSING.rimNeighbourScale,
                        yaw: -yaw,
                        collides: true,
                        isUnseated: true,
                        layer: PropLayer.Rock,
                    }
                ),
                clutter(kit.rubble, 1, [0, 1.5], {
                    around: [0, metresToUnits(-GAP_CROSSING.rimSetbackMetres + 1)],
                    layer: PropLayer.Debris,
                }),
                ...(kit.dressing
                    ? [
                          clutter(
                              kit.dressing,
                              GAP_CROSSING.rimDressingCount,
                              [
                                  GAP_CROSSING.rimDressingInnerMetres,
                                  GAP_CROSSING.rimDressingOuterMetres,
                              ],
                              {
                                  around: [0, metresToUnits(-GAP_CROSSING.rimSetbackMetres)],
                                  scaleRange: range(
                                      GAP_CROSSING.rimDressingScaleMin,
                                      GAP_CROSSING.rimDressingScaleMax
                                  ),
                                  layer: PropLayer.Debris,
                              }
                          ),
                      ]
                    : []),
                clutter(kit.floor, 1, [0, 2], {
                    around: [0, metresToUnits(GAP_CROSSING.rimFloorRockMetres)],
                    scaleRange: range(1.2, 1.8),
                    isUnseated: true,
                    layer: PropLayer.Rock,
                }),
            ],
            EDGE_FOOTING
        );
    });

export const TOWN_FLOOR = "/models/medieval-village/Floor_UnevenBrick.gltf";

export const TOWN_YARD_SHAPE: IPlaceShape = { width: 12, length: 14 };

export const PLACE_ENEMY_SPOTS: readonly [number, number][] = [
    [-1.6, 2],
    [1.6, 2.4],
    [0, 4.6],
];

export const routeYard = (
    id: string,
    style: IPlaceStyle,
    shape: IPlaceShape,
    spots: readonly [number, number][],
    extras: readonly ScenePieceSpec[] = []
) =>
    scene(
        id,
        [...place(style, shape), ...extras, ...enemySpots(spots), marker("landmark")],
        ROUTE_PLACE_FOOTING
    );

export const BROKEN_WALL = `${RUINS_KIT}#brokenWall`;

export const NARROW_PASSAGE: IFlightShape = {
    pathMetres: TERRAIN.passagePathMetres,
    treadMetres: 0.6,
    sideLipMetres: 1.5,
    sideReachMetres: 4,
};

export const GRAND_STAIR: IFlightShape = {
    pathMetres: TERRAIN.grandPassagePathMetres,
    treadMetres: 0.75,
    sideLipMetres: 1,
    sideReachMetres: 3,
};

export const stepSlabs = (kit: string): readonly SceneModel[] =>
    ["stepSlabA", "stepSlabB", "stepSlabC"].flatMap((slab) => {
        const model = `${kit}#${slab}`;
        return isSceneModel(model) ? [model] : [];
    });

export const STAIR_EDGING: readonly SceneModel[] = [...FERNS, ...modelsOf(GRASS_TUFTS)];

const PUZZLE_LANTERN_SPOTS: readonly [number, number][] = [
    [-2.2, 5],
    [2.2, 8],
    [-2.2, 11],
];

export const puzzleGateScenes = (
    theme: string,
    gate: SceneModel
): Pick<IThemeScenes, "puzzleGate"> => ({
    puzzleGate: [
        scene(
            `${theme}-puzzle-gate`,
            [
                single(gate, [0, 0], {
                    stretchToSite: { uniform: "width", fillsDepth: false, tiled: false },
                    layer: PropLayer.Structure,
                }),
                single(SEALED_DOOR, [0, 0], {
                    stretchToSite: { uniform: null, fillsDepth: false, tiled: true },
                    detached: true,
                    layer: PropLayer.Structure,
                }),
                ...PUZZLE_LANTERN_SPOTS.map((spot) =>
                    single(`${SHRINE_KIT}#lantern`, spot, {
                        scale: SHRINE_LANTERN_SCALE,
                        collides: true,
                        socketMarker: "puzzleSwitch",
                        layer: PropLayer.Structure,
                    })
                ),
                marker("puzzleGate"),
            ],
            { zone: "keepOut" }
        ),
    ],
});

export const perchScene = (id: string, model: SceneModel) =>
    scene(
        `perch-${id}`,
        [
            single(model, [0, 0], {
                collides: true,
                colliderShape: "trimesh",
                layer: PropLayer.Structure,
                frontMarkers: {
                    kind: "guardPost",
                    laneHalfWidth: PERCH_STAND.stairHalfWidth,
                    runMetres: PERCH_STAND.runMetres,
                },
            }),
        ],
        { wornGroundMargin: metresToUnits(0.5), facesApproach: true }
    );

export const SECRET_WALL_SCENES: Pick<IThemeScenes, "secretWall"> = {
    secretWall: [
        scene(
            "secret-wall",
            [
                single(SEALED_ARCH, [0, 0], {
                    stretchToSite: { uniform: null, fillsDepth: false, tiled: false },
                    sink: metresToUnits(SECRET_ARCH_SINK_METRES),
                    collides: true,
                    colliderShape: "trimesh",
                    layer: PropLayer.Structure,
                }),
                single(SEALED_DOOR, [0, 0], {
                    stretchToSite: { uniform: null, fillsDepth: false, tiled: true },
                    sink: metresToUnits(SECRET_ARCH_SINK_METRES),
                    detached: true,
                    layer: PropLayer.Structure,
                }),
                clutter(modelsOf(SCAN_BOULDERS), SECRET_WALL_RUBBLE_COUNT, [1, 3.5], {
                    scaleRange: SECRET_WALL_RUBBLE_SCALE,
                    layer: PropLayer.Debris,
                }),
                clutter(STAND_IN_FOLIAGE, SECRET_WALL_FOLIAGE_COUNT, [3, 7]),
                marker("secretWall"),
            ],
            { zone: "keepOut" }
        ),
    ],
};

const crossingScene = (kind: DangerCrossingKind, models: readonly SceneModel[]): ISceneRecipe =>
    scene(
        kind,
        [
            ...models.map((model) =>
                single(model, [0, 0], { detached: true, layer: PropLayer.Structure })
            ),
            marker(kind),
        ],
        { zone: "keepOut" }
    );

export const crossingScenes = (
    stone: SceneModel,
    support?: SceneModel
): Pick<IThemeScenes, DangerCrossingKind | "ford"> => ({
    ford: [
        scene(
            "ford-stones",
            FORD_STONES.map(([across, along, turn]) =>
                single(STEPPING_STONE, [across, along], {
                    yaw: turn,
                    collides: true,
                    colliderShape: "hull",
                    layer: PropLayer.Rock,
                })
            ),
            {
                zone: "keepOut",
                maxSteepness: 1,
                maxElevationSpread: metresToUnits(FORD_STONE_SPREAD_METRES),
            }
        ),
    ],
    gorgeLedge: [crossingScene("gorgeLedge", support ? [stone, support] : [stone])],
    collapsingBridge: [crossingScene("collapsingBridge", [BRIDGE_PLANK, BRIDGE_POST])],
});

export const BROKEN_WALL_COVER = coverScene(
    "broken-walls",
    [BROKEN_WALL, BROKEN_WALL],
    PropLayer.Structure
);

export const HIGHLAND_ROCK_COVER = coverScene(
    "highland-rocks",
    [modelsOf(HIGHLANDS_BOULDERS)[0], modelsOf(HIGHLANDS_BOULDERS)[1]],
    PropLayer.Rock,
    HIGHLANDS_BOULDER_SCALE[1]
);

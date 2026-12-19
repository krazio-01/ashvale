import { Vector3, Matrix4, MathUtils, Euler } from "three";
import type { Vector2Tuple, Vector3Tuple } from "three";
import { SCALE, PROP_SCALE } from "@/constants/world";
import { SPAN_CLEARANCE } from "@/constants/player";
import { PERCH_STAND, SCENE_LAYOUT } from "@/constants/placement";
import type { ThemeId } from "@/themes/Biomes";
import type { IKitSocket } from "@/types/world";
import { createSeededRandom, hashString, valueInRange } from "@/lib/helpers";
import type { RandomSource } from "@/lib/helpers";
import type {
    IKitCourses,
    IHouseDesign,
    IHouseStorey,
    KitPart,
    IKitModule,
    KitMaterial,
    IPerchDesign,
    KitShape,
    IWallFace,
    IHouseRow,
    IKitRecipe,
} from "../manifest/AssetManifest";

export const UP_AXIS = new Vector3(0, 1, 0);

const SPAN_SAMPLES = 13;

const PRAYER_FLAG_HALF_WIDTH_METRES = 0.12;

const PRAYER_FLAG_LENGTHS_METRES = [0.3, 0.36, 0.33, 0.4];

const PRAYER_FLAG_TAIL_SHARE = 0.35;

export const PAPER_CHARM_PROFILE: Vector2Tuple[] = [
    [-0.06, 0],
    [0.06, 0],
    [0.06, -0.1],
    [0.11, -0.1],
    [0.11, -0.2],
    [0.01, -0.2],
    [0.01, -0.3],
    [0.06, -0.3],
    [0.06, -0.42],
    [-0.04, -0.42],
    [-0.04, -0.3],
    [-0.09, -0.3],
    [-0.09, -0.2],
    [-0.04, -0.2],
    [-0.04, -0.1],
    [-0.06, -0.1],
];

export const PAPER_LANTERN_PROFILE: Vector2Tuple[] = [
    [0, 0],
    [0.09, 0],
    [0.17, 0.08],
    [0.19, 0.18],
    [0.17, 0.28],
    [0.09, 0.35],
    [0.04, 0.35],
    [0.04, 0.38],
    [0, 0.38],
];

const SPAN_CLEARANCE_MODEL_METRES = SPAN_CLEARANCE / SCALE.unitsPerMetre / PROP_SCALE;

export function prayerFlagProfile(index: number): Vector2Tuple[] {
    const length = PRAYER_FLAG_LENGTHS_METRES[index % PRAYER_FLAG_LENGTHS_METRES.length];
    return [
        [-PRAYER_FLAG_HALF_WIDTH_METRES, 0],
        [-PRAYER_FLAG_HALF_WIDTH_METRES, -length],
        [0, -length * (1 - PRAYER_FLAG_TAIL_SHARE)],
        [PRAYER_FLAG_HALF_WIDTH_METRES, -length],
        [PRAYER_FLAG_HALF_WIDTH_METRES, 0],
    ];
}

export const PRAYER_FLAGS_SPAN = clearingSpan({
    halfLengthMetres: 2.4,
    sagMetres: 0.35,
    count: 9,
    dropMetres: 0,
    reachBelowMetres: Math.max(...PRAYER_FLAG_LENGTHS_METRES),
});

export const SACRED_ROPE_SPAN = clearingSpan({
    halfLengthMetres: 1.8,
    sagMetres: 0.3,
    count: 4,
    dropMetres: 0.09,
    reachBelowMetres: profileReachBelow(PAPER_CHARM_PROFILE),
});

export const LANTERN_STRING_SPAN = clearingSpan({
    halfLengthMetres: 3,
    sagMetres: 0.4,
    count: 5,
    dropMetres: 0.42,
    reachBelowMetres: profileReachBelow(PAPER_LANTERN_PROFILE),
});

export const GATE_LINTEL_METRES = 2.85;

export const GATE_RISE_METRES = Math.max(0, SPAN_CLEARANCE_MODEL_METRES - GATE_LINTEL_METRES);

const ROOF_DESIGN = {
    flareLiftMetres: 0.45,
    flarePower: 2.5,
    hipSegmentsPerSide: 8,
    gableProfile: [
        [0.95, 0.05],
        [0.6, 0.2],
        [0.3, 0.42],
        [0, 0.55],
        [-0.3, 0.42],
        [-0.6, 0.2],
        [-0.95, 0.05],
        [-0.95, -0.07],
        [-0.6, 0.08],
        [-0.3, 0.3],
        [0, 0.43],
        [0.3, 0.3],
        [0.6, 0.08],
        [0.95, -0.07],
    ] satisfies Vector2Tuple[],
    gableSurface: [0, 6] satisfies Vector2Tuple,
    ridgeProfile: [
        [0.13, -0.08],
        [0.13, 0.14],
        [-0.13, 0.14],
        [-0.13, -0.08],
    ] satisfies Vector2Tuple[],
    ridgeEndSize: [0.24, 0.42, 0.3] satisfies Vector3Tuple,
    hipProfile: [
        [3.8, 0],
        [3.8, 0.2],
        [2.9, 0.5],
        [2, 0.95],
        [1.15, 1.55],
        [0.45, 2.15],
        [0.25, 2.6],
    ] satisfies Vector2Tuple[],
    courses: (surface: Vector2Tuple): IKitCourses => ({
        spacingMetres: 0.32,
        radiusMetres: 0.055,
        sides: 5,
        surface,
    }),
};

export const HOUSE_DESIGN = {
    trianglesPerModule: 12_000,
    angleRounding: 1e4,
    wallThickness: 0.3,
    proud: 0.04,
    beam: {
        heightMetres: 0.2,
        depthMetres: 0.1,
        widthMetres: 0.22,
        studMetres: 0.14,
        joistMetres: 0.16,
        joistSpacingMetres: 0.6,
    },
    window: {
        widthMetres: 0.8,
        heightMetres: 1.1,
        frameMetres: 0.08,
        sillMetres: 0.07,
        groundSillMetres: 0.95,
        upperSillMetres: 0.8,
    },
    door: [1.1, 2.1] satisfies Vector2Tuple,
    quoin: { longMetres: 0.55, shortMetres: 0.35, heightMetres: 0.3, stepMetres: 0.35 },
    battenMetres: 0.6,
    flowerProfile: [
        [0, 0],
        [0.09, 0.05],
        [0.07, 0.13],
        [0, 0.15],
    ] satisfies Vector2Tuple[],
    roofMetres: 0.12,
    thatchMetres: 0.35,
    tileCourse: { spacingMetres: 0.3, radiusMetres: 0.04 },
    ridgeCapMetres: 0.12,
    chimney: {
        stackMetres: [0.7, 0.6],
        capMetres: [0.84, 0.12, 0.74] satisfies Vector3Tuple,
        aboveRidgeMetres: 0.9,
        belowEaveMetres: 0.5,
        potRadiusMetres: 0.1,
        potHeightMetres: 0.32,
        potSpacingMetres: 0.3,
        smokeSocket: "smoke",
    },
    roostSocket: "roost",
    log: { radiusMetres: 0.14, overhangMetres: 0.28, sides: 8 },
    column: { radiusMetres: 0.15, sides: 10 },
    lattice: { bars: 4, barMetres: 0.04 },
    step: { riseMetres: 0.2, treadMetres: 0.32, sideMetres: 0.3 },
    stilts: { postMetres: 0.24, spacingMetres: 2.2, deckMetres: 0.16, porchMetres: 1.2 },
    worn: { missingShutterShare: 0.5, missingCourseShare: 0.4 },
    ruin: {
        chunkMetres: 1.1,
        heightShare: [0.2, 0.95] satisfies Vector2Tuple,
        rafters: 4,
        leanMetres: 1.4,
        rubble: 16,
        rubbleMetres: [0.2, 0.55] satisfies Vector2Tuple,
        rubbleReachMetres: 1.6,
    },
};

const HOUSE_ROOF_COURSED: Record<IHouseDesign["roof"]["material"], boolean> = {
    tiles: true,
    slate: true,
    shingle: true,
    greyTiles: true,
    thatch: false,
    turf: false,
};

const WALL_BODIES: Record<IHouseStorey["wall"], string | null> = {
    stone: "stone",
    plank: "planks",
    log: null,
    wattle: "daub",
    timber: null,
    lacquer: null,
};

export const prop = (name: string, parts: KitPart[], sockets: IKitSocket[] = []): IKitModule => ({
    name,
    parts,
    extras: { role: "prop", wallRunnable: false, sockets },
});

export const seededBy = (name: string) => createSeededRandom(hashString(name));

export const tiledMaterial = (texture: string, resolution: number, tint?: string): KitMaterial => ({
    kind: "tiled",
    texture,
    tileScale: 1,
    resolution,
    ...(tint ? { tint } : {}),
});

const HOUSE_MATERIALS: Record<string, KitMaterial> = {
    stone: tiledMaterial("medieval_blocks_02", 512, "#a1998b"),
    timber: tiledMaterial("medieval_wood", 512, "#5a4130"),
    planks: tiledMaterial("weathered_planks", 512),
    plasterCream: tiledMaterial("white_plaster_rough_02", 512, "#e2d1ab"),
    plasterOchre: tiledMaterial("white_plaster_rough_02", 512, "#d2a660"),
    plasterWhite: tiledMaterial("white_plaster_rough_02", 512, "#ebe6da"),
    daub: tiledMaterial("white_plaster_rough_02", 512, "#a88d6a"),
    logs: tiledMaterial("bark_brown_02", 512, "#8a6a4c"),
    lacquer: tiledMaterial("lacquered_cherry_wood", 256, "#8e2a1f"),
    paper: tiledMaterial("hessian_230", 128, "#efe6cf"),
    tiles: tiledMaterial("clay_roof_tiles_02", 512),
    slate: tiledMaterial("roof_slates_02", 512),
    shingle: tiledMaterial("weathered_planks", 512, "#6b5a48"),
    greyTiles: tiledMaterial("grey_roof_tiles", 512),
    thatch: tiledMaterial("thatch_roof_angled", 512, "#b39563"),
    turf: tiledMaterial("forrest_ground_01", 512, "#5f6e34"),
    glass: tiledMaterial("weathered_planks", 128, "#1d2328"),
    iron: tiledMaterial("medieval_blocks_02", 128, "#2b2a28"),
    flowers: tiledMaterial("forest_leaves_04", 128, "#5b8a3a"),
    shutterGreen: tiledMaterial("weathered_planks", 256, "#3f5f45"),
    shutterRed: tiledMaterial("weathered_planks", 256, "#8a3a2c"),
    shutterBlue: tiledMaterial("weathered_planks", 256, "#3d5878"),
    bannerRed: tiledMaterial("hessian_230", 128, "#7a2a20"),
    gilt: tiledMaterial("lacquered_cherry_wood", 128, "#b8903c"),
};

export function perchStand({
    legs,
    legMaterial,
    floorMaterial,
    roofMaterial,
}: IPerchDesign): IKitModule {
    const {
        deckHeightMetres: deckTop,
        deckSideMetres: side,
        deckThicknessMetres: thickness,
        stairWidthMetres,
        steps,
        treadMetres,
        railHeightMetres,
        roofClearanceMetres,
        postRadiusMetres,
    } = PERCH_STAND;
    const half = side / 2;
    const roofBase = deckTop + roofClearanceMetres;
    const postSpan = side - postRadiusMetres * 2;
    const railThickness = postRadiusMetres;
    const cornerPosts = (fromMetres: number, toMetres: number, material: string): KitPart[] =>
        [-1, 1].map((row) => ({
            shape: "cylinder",
            radius: postRadiusMetres,
            height: toMetres - fromMetres,
            sides: 8,
            material,
            at: [-postSpan / 2, fromMetres, (row * postSpan) / 2],
            bevelMetres: 0,
            repeat: { mode: "line", count: 2, step: [postSpan, 0, 0] },
        }));
    const supports: KitPart[] =
        legs === "posts"
            ? cornerPosts(0, roofMaterial === null ? deckTop - thickness : roofBase, legMaterial)
            : [
                  {
                      shape: "box",
                      size: [side, deckTop - thickness, side],
                      material: legMaterial,
                      at: [0, 0, 0],
                      bevelMetres: 0.03,
                  },
                  ...(roofMaterial === null ? [] : cornerPosts(deckTop, roofBase, floorMaterial)),
              ];
    return prop("perchStand", [
        ...supports,
        {
            shape: "box",
            size: [side, thickness, side],
            material: floorMaterial,
            at: [0, deckTop - thickness, 0],
            bevelMetres: 0.02,
        },
        {
            shape: "box",
            size: [railThickness, railHeightMetres, side],
            material: floorMaterial,
            at: [-half + railThickness / 2, deckTop, 0],
            bevelMetres: 0.01,
            repeat: { mode: "line", count: 2, step: [side - railThickness, 0, 0] },
        },
        ...stairFlight({
            steps,
            widthMetres: stairWidthMetres,
            riseMetres: deckTop / steps,
            treadMetres,
            material: floorMaterial,
            bevelMetres: 0.01,
            at: [0, 0, half + treadMetres * (steps - 0.5)],
        }),
        ...(roofMaterial === null
            ? []
            : [
                  hipRoof({
                      at: [0, roofBase, 0],
                      material: roofMaterial,
                      scale: (half * Math.SQRT2) / (ROOF_DESIGN.hipProfile[0]?.[0] ?? 1),
                  }),
              ]),
    ]);
}

export function stairFlight({
    steps,
    widthMetres,
    riseMetres,
    treadMetres,
    material,
    bevelMetres,
    at = [0, 0, 0],
}: {
    steps: number;
    widthMetres: number;
    riseMetres: number;
    treadMetres: number;
    material: string;
    bevelMetres: number;
    at?: Vector3Tuple;
}): KitPart[] {
    return Array.from({ length: steps }, (_, step): KitPart => ({
        shape: "box",
        size: [widthMetres, riseMetres * (step + 1), treadMetres],
        material,
        at: [at[0], at[1], at[2] - treadMetres * step],
        bevelMetres,
    }));
}

export function gateRoof({
    at,
    halfLengthMetres,
    material,
}: {
    at: Vector3Tuple;
    halfLengthMetres: number;
    material: string;
}): KitPart[] {
    const path = spanPath(
        halfLengthMetres,
        (along) => ROOF_DESIGN.flareLiftMetres * Math.abs(along) ** ROOF_DESIGN.flarePower
    );
    const ridgeTop = Math.max(...ROOF_DESIGN.gableProfile.map(([, up]) => up));
    const endLift = ROOF_DESIGN.flareLiftMetres;
    return [
        {
            shape: "sweep",
            profile: ROOF_DESIGN.gableProfile,
            path,
            material,
            at,
            bevelMetres: 0,
            courses: ROOF_DESIGN.courses(ROOF_DESIGN.gableSurface),
        },
        {
            shape: "sweep",
            profile: ROOF_DESIGN.ridgeProfile.map(([across, up]): Vector2Tuple => [
                across,
                up + ridgeTop,
            ]),
            path,
            material,
            at,
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: ROOF_DESIGN.ridgeEndSize,
            material,
            at: [
                at[0] - halfLengthMetres + ROOF_DESIGN.ridgeEndSize[0],
                at[1] + ridgeTop + endLift,
                at[2],
            ],
            bevelMetres: 0.02,
            repeat: {
                mode: "line",
                count: 2,
                step: [2 * (halfLengthMetres - ROOF_DESIGN.ridgeEndSize[0]), 0, 0],
            },
        },
    ];
}

function spanPath(halfLengthMetres: number, heightAt: (along: number) => number): Vector3Tuple[] {
    return Array.from({ length: SPAN_SAMPLES }, (_, index): Vector3Tuple => {
        const along = (2 * index) / (SPAN_SAMPLES - 1) - 1;
        return [along * halfLengthMetres, heightAt(along), 0];
    });
}

function sagAt(sagMetres: number): (along: number) => number {
    return (along) => -sagMetres * (1 - along * along);
}

export function roundProfile(radiusMetres: number, sides: number): Vector2Tuple[] {
    return Array.from({ length: sides }, (_, index): Vector2Tuple => {
        const angle = (2 * Math.PI * index) / sides;
        return [radiusMetres * Math.cos(angle), radiusMetres * Math.sin(angle)];
    });
}

export function hungSpan({
    halfLengthMetres,
    heightMetres,
    sagMetres,
    postRadiusMetres,
    ropeRadiusMetres,
    postMaterial,
    ropeMaterial,
}: {
    halfLengthMetres: number;
    heightMetres: number;
    sagMetres: number;
    postRadiusMetres: number;
    ropeRadiusMetres: number;
    postMaterial: string;
    ropeMaterial: string;
}): KitPart[] {
    return [
        {
            shape: "cylinder",
            radius: postRadiusMetres,
            height: heightMetres + ropeRadiusMetres,
            sides: 10,
            material: postMaterial,
            at: [-halfLengthMetres, 0, 0],
            bevelMetres: 0,
            repeat: { mode: "line", count: 2, step: [2 * halfLengthMetres, 0, 0] },
        },
        {
            shape: "sweep",
            profile: roundProfile(ropeRadiusMetres, 8),
            path: spanPath(halfLengthMetres, sagAt(sagMetres)),
            material: ropeMaterial,
            at: [0, heightMetres, 0],
            bevelMetres: 0,
            overhead: true,
        },
    ];
}

export function hangingAlongSpan({
    halfLengthMetres,
    heightMetres,
    sagMetres,
    count,
    dropMetres,
    piece,
}: {
    halfLengthMetres: number;
    heightMetres: number;
    sagMetres: number;
    count: number;
    dropMetres: number;
    piece: (index: number) => KitShape & { material: string; bevelMetres: number };
}): KitPart[] {
    const height = sagAt(sagMetres);
    return Array.from({ length: count }, (_, index): KitPart => {
        const along = spanAlong(index, count);
        return {
            ...piece(index),
            overhead: true,
            at: [along * halfLengthMetres, heightMetres + height(along) - dropMetres, 0],
        };
    });
}

function spanAlong(index: number, count: number): number {
    return (2 * (index + 1)) / (count + 1) - 1;
}

function clearingSpan({
    halfLengthMetres,
    sagMetres,
    count,
    dropMetres,
    reachBelowMetres,
}: {
    halfLengthMetres: number;
    sagMetres: number;
    count: number;
    dropMetres: number;
    reachBelowMetres: number;
}) {
    const sag = sagAt(sagMetres);
    const lowestOffset = Math.min(
        ...Array.from(
            { length: count },
            (_, index) => sag(spanAlong(index, count)) - dropMetres - reachBelowMetres
        )
    );
    return {
        halfLengthMetres,
        sagMetres,
        count,
        dropMetres,
        heightMetres: SPAN_CLEARANCE_MODEL_METRES - lowestOffset,
    };
}

function profileReachBelow(profile: readonly Vector2Tuple[]): number {
    return Math.max(0, -Math.min(...profile.map(([, up]) => up)));
}

export function goodsSocket(at: Vector3Tuple): IKitSocket {
    return { name: SCENE_LAYOUT.dressSocket, at };
}

export function produceCrate(fruit: string): KitPart[] {
    const apple: Vector2Tuple[] = [
        [0, 0],
        [0.035, 0.008],
        [0.048, 0.045],
        [0.035, 0.085],
        [0, 0.09],
    ];
    return [
        {
            shape: "box",
            size: [0.5, 0.25, 0.35],
            material: "planks",
            at: [0, 0, 0],
            bevelMetres: 0.01,
        },
        {
            shape: "lathe",
            profile: apple,
            sides: 6,
            material: fruit,
            at: [-0.165, 0.24, -0.1],
            bevelMetres: 0,
            repeat: {
                mode: "grid",
                count: [4, 3],
                step: [
                    [0.11, 0, 0],
                    [0, 0, 0.1],
                ],
            },
        },
        {
            shape: "lathe",
            profile: apple,
            sides: 6,
            material: fruit,
            at: [-0.11, 0.31, -0.05],
            bevelMetres: 0,
            repeat: {
                mode: "grid",
                count: [3, 2],
                step: [
                    [0.11, 0, 0],
                    [0, 0, 0.1],
                ],
            },
        },
    ];
}

export function turnedParts(
    parts: readonly KitPart[],
    yawDegrees: number,
    shift: Vector3Tuple = [0, 0, 0]
): KitPart[] {
    const turn = new Matrix4().makeRotationY(yawDegrees * MathUtils.DEG2RAD);
    const turned = (vector: Vector3Tuple): Vector3Tuple =>
        new Vector3(...vector).applyMatrix4(turn).toArray();
    const degrees = (radians: number) =>
        Math.round(radians * MathUtils.RAD2DEG * HOUSE_DESIGN.angleRounding) /
        HOUSE_DESIGN.angleRounding;
    return parts.map((part): KitPart => {
        const [x, y, z] = (part.rotationDegrees ?? [0, 0, 0]).map(
            (angle) => angle * MathUtils.DEG2RAD
        );
        const euler = new Euler().setFromRotationMatrix(
            turn.clone().multiply(new Matrix4().makeRotationFromEuler(new Euler(x, y, z)))
        );
        const { repeat } = part;
        return {
            ...part,
            at: new Vector3(...part.at)
                .add(new Vector3(...shift))
                .applyMatrix4(turn)
                .toArray(),
            rotationDegrees: [degrees(euler.x), degrees(euler.y), degrees(euler.z)],
            ...(repeat && {
                repeat:
                    repeat.mode === "line"
                        ? { ...repeat, step: turned(repeat.step) }
                        : repeat.mode === "grid"
                          ? { ...repeat, step: [turned(repeat.step[0]), turned(repeat.step[1])] }
                          : { ...repeat, axis: turned(repeat.axis ?? UP_AXIS.toArray()) },
            }),
        };
    });
}

export function slantedBeam({
    from,
    to,
    plane,
    widthMetres,
    depthMetres,
    material,
}: {
    from: Vector2Tuple;
    to: Vector2Tuple;
    plane: number;
    widthMetres: number;
    depthMetres: number;
    material: string;
}): KitPart {
    const rise: Vector2Tuple = [to[0] - from[0], to[1] - from[1]];
    return {
        shape: "box",
        size: [widthMetres, Math.hypot(...rise), depthMetres],
        material,
        at: [from[0], from[1], plane],
        rotationDegrees: [0, 0, -Math.atan2(rise[0], rise[1]) * MathUtils.RAD2DEG],
        bevelMetres: 0,
    };
}

function wallFace(face: IWallFace): KitPart[] {
    const { lengthMetres: length, centreMetres: centre, plane, base, storey, design } = face;
    const { wallThickness, beam, proud, window } = HOUSE_DESIGN;
    const height = storey.heightMetres;
    const body = WALL_BODIES[storey.wall] ?? design.plaster;
    if (face.isRuined) return ruinedWall(face);
    const isFramed =
        storey.wall === "timber" || storey.wall === "wattle" || storey.wall === "lacquer";
    const frame = storey.wall === "lacquer" ? "lacquer" : "timber";
    const slots = face.windows + Number(face.door);
    const bay = length / Math.max(slots, 1);
    const doorSlot = face.door ? Math.floor(slots / 2) : -1;
    const slotCentre = (slot: number) => centre - length / 2 + bay * (slot + 0.5);
    const sill = base + (face.door ? window.groundSillMetres : window.upperSillMetres);
    const parts: KitPart[] = [];
    if (storey.wall === "log") {
        const { radiusMetres: radius, overhangMetres: overhang, sides } = HOUSE_DESIGN.log;
        const shift = face.courseShift * radius;
        parts.push({
            shape: "cylinder",
            radius,
            height: length + 2 * overhang,
            sides,
            material: "logs",
            at: [centre + length / 2 + overhang, base + radius + shift, plane - radius],
            rotationDegrees: [0, 0, 90],
            bevelMetres: 0,
            repeat: {
                mode: "line",
                count: Math.floor((height - shift) / (2 * radius)),
                step: [0, 2 * radius, 0],
            },
        });
    } else
        parts.push({
            shape: "box",
            size: [length, height, wallThickness],
            material: body,
            at: [centre, base, plane - wallThickness / 2],
            bevelMetres: 0,
        });
    if (isFramed)
        parts.push(
            ...[base, base + height - beam.heightMetres].map((y): KitPart => ({
                shape: "box",
                size: [length + proud, beam.heightMetres, beam.depthMetres],
                material: frame,
                at: [centre, y, plane],
                bevelMetres: 0,
            })),
            storey.wall === "lacquer"
                ? {
                      shape: "cylinder",
                      radius: HOUSE_DESIGN.column.radiusMetres,
                      height,
                      sides: HOUSE_DESIGN.column.sides,
                      material: frame,
                      at: [centre - length / 2, base, plane],
                      bevelMetres: 0,
                      repeat: { mode: "line", count: 2, step: [length, 0, 0] },
                  }
                : {
                      shape: "box",
                      size: [beam.widthMetres, height, beam.depthMetres],
                      material: frame,
                      at: [centre - length / 2 + beam.widthMetres / 2, base, plane],
                      bevelMetres: 0,
                      repeat: { mode: "line", count: 2, step: [length - beam.widthMetres, 0, 0] },
                  },
            ...Array.from({ length: Math.max(slots - 1, 0) }, (_, index): KitPart => ({
                shape: "box",
                size: [beam.studMetres, height - 2 * beam.heightMetres, beam.depthMetres - proud],
                material: frame,
                at: [centre - length / 2 + bay * (index + 1), base + beam.heightMetres, plane],
                bevelMetres: 0,
            }))
        );
    if (storey.wall === "timber")
        parts.push(
            ...Array.from({ length: slots }, (_, slot) => slot)
                .filter((slot) => slot !== doorSlot)
                .flatMap((slot) =>
                    [-1, 1].map((side) =>
                        slantedBeam({
                            from: [slotCentre(slot) + (side * bay) / 2, base + beam.heightMetres],
                            to: [slotCentre(slot), sill - window.sillMetres],
                            plane: plane + proud / 4,
                            widthMetres: beam.studMetres,
                            depthMetres: beam.depthMetres - proud,
                            material: frame,
                        })
                    )
                )
        );
    if (storey.wall === "stone")
        parts.push(
            ...[0, 1].map((row): KitPart => ({
                shape: "box",
                size: [
                    row === 0 ? HOUSE_DESIGN.quoin.longMetres : HOUSE_DESIGN.quoin.shortMetres,
                    HOUSE_DESIGN.quoin.heightMetres,
                    proud * 2,
                ],
                material: "stone",
                at: [
                    centre -
                        length / 2 +
                        (row === 0
                            ? HOUSE_DESIGN.quoin.longMetres
                            : HOUSE_DESIGN.quoin.shortMetres) /
                            2,
                    base + row * HOUSE_DESIGN.quoin.stepMetres,
                    plane,
                ],
                bevelMetres: 0,
                repeat: {
                    mode: "grid",
                    count: [2, Math.floor(height / (2 * HOUSE_DESIGN.quoin.stepMetres))],
                    step: [
                        [
                            length -
                                (row === 0
                                    ? HOUSE_DESIGN.quoin.longMetres
                                    : HOUSE_DESIGN.quoin.shortMetres),
                            0,
                            0,
                        ],
                        [0, 2 * HOUSE_DESIGN.quoin.stepMetres, 0],
                    ],
                },
            }))
        );
    if (storey.wall === "plank")
        parts.push({
            shape: "box",
            size: [beam.studMetres, height, proud],
            material: "timber",
            at: [centre - length / 2 + HOUSE_DESIGN.battenMetres / 2, base, plane],
            bevelMetres: 0,
            repeat: {
                mode: "line",
                count: Math.floor(length / HOUSE_DESIGN.battenMetres),
                step: [HOUSE_DESIGN.battenMetres, 0, 0],
            },
        });
    for (let slot = 0; slot < slots; slot += 1)
        parts.push(
            ...(slot === doorSlot
                ? doorParts(slotCentre(slot), base, plane, design)
                : windowParts(slotCentre(slot), sill, plane, design, {
                      isUpper: !face.door,
                      isLattice: storey.wall === "lacquer",
                      hasShutters:
                          storey.wall !== "lacquer" &&
                          design.condition !== "ruined" &&
                          (design.condition === "fresh" ||
                              face.nextRandom() > HOUSE_DESIGN.worn.missingShutterShare),
                  }))
        );
    return parts;
}

function ruinedWall(face: IWallFace): KitPart[] {
    return jaggedWall({
        lengthMetres: face.lengthMetres,
        centreMetres: face.centreMetres,
        heightMetres: face.storey.heightMetres,
        thicknessMetres: HOUSE_DESIGN.wallThickness,
        plane: face.plane,
        base: face.base,
        material: face.storey.wall === "log" ? "logs" : "stone",
        heightShare: HOUSE_DESIGN.ruin.heightShare,
        nextRandom: face.nextRandom,
    });
}

export function jaggedWall(wall: {
    lengthMetres: number;
    centreMetres: number;
    heightMetres: number;
    thicknessMetres: number;
    plane: number;
    base: number;
    material: string;
    heightShare: Vector2Tuple;
    nextRandom: RandomSource;
}): KitPart[] {
    const { lengthMetres: length, centreMetres: centre, heightShare, nextRandom } = wall;
    const { chunkMetres } = HOUSE_DESIGN.ruin;
    const chunks = Math.max(1, Math.round(length / chunkMetres));
    const width = length / chunks;
    const heights = Array.from(
        { length: chunks + 1 },
        () => wall.heightMetres * valueInRange(heightShare, nextRandom())
    );
    return Array.from({ length: chunks }, (_, index): KitPart => {
        const left = centre - length / 2 + width * index;
        return {
            shape: "extrude",
            profile: [
                [left, 0],
                [left + width, 0],
                [left + width, heights[index + 1] ?? 0],
                [left, heights[index] ?? 0],
            ],
            depth: wall.thicknessMetres,
            material: wall.material,
            at: [0, wall.base, wall.plane - wall.thicknessMetres / 2],
            bevelMetres: 0,
        };
    });
}

function windowParts(
    x: number,
    sill: number,
    plane: number,
    design: IHouseDesign,
    {
        isUpper,
        isLattice,
        hasShutters,
    }: { isUpper: boolean; isLattice: boolean; hasShutters: boolean }
): KitPart[] {
    const {
        widthMetres: width,
        heightMetres: height,
        frameMetres: frame,
        sillMetres,
    } = HOUSE_DESIGN.window;
    const { proud } = HOUSE_DESIGN;
    const frameMaterial = isLattice ? "lacquer" : "timber";
    const box = (
        size: Vector3Tuple,
        material: string,
        at: Vector3Tuple,
        bevelMetres = 0
    ): KitPart => ({ shape: "box", size, material, at, bevelMetres });
    const { bars, barMetres } = HOUSE_DESIGN.lattice;
    return [
        box([width + 2 * frame, height + 2 * frame, proud * 2], frameMaterial, [
            x,
            sill - frame,
            plane,
        ]),
        box([width, height, proud * 2 + 0.01], isLattice ? "paper" : "glass", [x, sill, plane], 0),
        ...(isLattice
            ? [
                  {
                      ...box([barMetres, height, proud * 2 + 0.03], frameMaterial, [
                          x - width / 2 + width / (bars + 1),
                          sill,
                          plane,
                      ]),
                      repeat: { mode: "line", count: bars, step: [width / (bars + 1), 0, 0] },
                  } satisfies KitPart,
                  {
                      ...box([width, barMetres, proud * 2 + 0.03], frameMaterial, [
                          x,
                          sill + height / (bars + 1),
                          plane,
                      ]),
                      repeat: { mode: "line", count: bars, step: [0, height / (bars + 1), 0] },
                  } satisfies KitPart,
              ]
            : [
                  box([frame / 2, height, proud * 2 + 0.03], "timber", [x, sill, plane]),
                  box([width, frame / 2, proud * 2 + 0.03], "timber", [
                      x,
                      sill + height * 0.55,
                      plane,
                  ]),
              ]),
        box([width + 0.3, sillMetres, 0.22], "stone", [x, sill - frame - sillMetres, plane + 0.05]),
        box([width + 0.34, 0.14, proud * 3], frameMaterial, [x, sill + height + frame, plane]),
        ...(hasShutters
            ? [
                  {
                      shape: "box",
                      size: [width / 2, height, proud],
                      material: design.shutters,
                      at: [x - width * 0.75 - frame, sill, plane + proud / 2],
                      bevelMetres: 0,
                      repeat: { mode: "line", count: 2, step: [width * 1.5 + 2 * frame, 0, 0] },
                  } satisfies KitPart,
              ]
            : []),
        ...(design.flowerBoxes && isUpper && design.condition !== "ruined"
            ? flowerBox(x, sill - frame - sillMetres, plane)
            : []),
    ];
}

function flowerBox(x: number, top: number, plane: number): KitPart[] {
    const { widthMetres: width } = HOUSE_DESIGN.window;
    return [
        {
            shape: "box",
            size: [width + 0.1, 0.18, 0.24],
            material: "planks",
            at: [x, top - 0.2, plane + 0.14],
            bevelMetres: 0,
        },
        {
            shape: "lathe",
            profile: HOUSE_DESIGN.flowerProfile,
            sides: 5,
            material: "flowers",
            at: [x - width / 2 + 0.08, top - 0.04, plane + 0.14],
            bevelMetres: 0,
            repeat: { mode: "line", count: 5, step: [(width - 0.16) / 4, 0, 0] },
        },
    ];
}

function doorParts(x: number, base: number, plane: number, design: IHouseDesign): KitPart[] {
    const [width, height] = design.doorMetres ?? HOUSE_DESIGN.door;
    const { proud } = HOUSE_DESIGN;
    return [
        {
            shape: "box",
            size: [width + 0.24, height + 0.14, proud * 2],
            material: "timber",
            at: [x, base, plane],
            bevelMetres: 0,
        },
        ...(design.condition === "ruined"
            ? []
            : [
                  {
                      shape: "box",
                      size: [width, height, proud * 2 + 0.02],
                      material: "planks",
                      at: [x, base, plane - 0.02],
                      bevelMetres: 0,
                  } satisfies KitPart,
                  {
                      shape: "box",
                      size: [width * 0.7, 0.04, proud * 2 + 0.05],
                      material: "iron",
                      at: [x, base + 0.45, plane],
                      bevelMetres: 0,
                      repeat: { mode: "line", count: 2, step: [0, height - 0.9, 0] },
                  } satisfies KitPart,
              ]),
        ...entranceSteps(x, base, plane, width, design),
        ...(design.condition === "ruined"
            ? []
            : [
                  ...pitchedRoof({
                      ridgeAt: [x, base + height + 0.62, plane + 0.12],
                      lengthMetres: width + 0.7,
                      slopeMetres: 0.75,
                      pitchDegrees: 35,
                      thicknessMetres: 0.06,
                      material: HOUSE_ROOF_COURSED[design.roof.material]
                          ? design.roof.material
                          : "planks",
                  }).filter((part) => part.at[2] > plane + 0.12),
                  ...[-1, 1].map((side) =>
                      slantedBeam({
                          from: [x + side * (width / 2 + 0.2), base + height - 0.3],
                          to: [x + side * (width / 2 + 0.2), base + height + 0.3],
                          plane: plane + 0.2,
                          widthMetres: 0.08,
                          depthMetres: 0.4,
                          material: "timber",
                      })
                  ),
              ]),
        ...(design.sign ? hangingSign(x + width / 2 + 0.7, base + height, plane, design) : []),
    ];
}

function entranceSteps(
    x: number,
    base: number,
    plane: number,
    width: number,
    design: IHouseDesign
): KitPart[] {
    const { riseMetres, treadMetres, sideMetres } = HOUSE_DESIGN.step;
    const count = Math.max(1, Math.round(base / riseMetres));
    const rise = base / count;
    const start = plane + (design.foundation === "stilts" ? HOUSE_DESIGN.stilts.porchMetres : 0);
    return Array.from({ length: count }, (_, step): KitPart => ({
        shape: "box",
        size: [width + 2 * sideMetres, rise * (count - step), treadMetres],
        material: design.foundation === "stilts" ? "planks" : "stone",
        at: [x, 0, start + treadMetres * (step + 0.5)],
        bevelMetres: 0,
    }));
}

function hangingSign(x: number, top: number, plane: number, design: IHouseDesign): KitPart[] {
    return [
        {
            shape: "box",
            size: [0.06, 0.06, 1],
            material: "iron",
            at: [x, top + 0.2, plane + 0.5],
            bevelMetres: 0,
        },
        {
            shape: "cylinder",
            radius: 0.012,
            height: 0.16,
            sides: 5,
            material: "iron",
            at: [x, top + 0.05, plane + 0.32],
            bevelMetres: 0,
            repeat: { mode: "line", count: 2, step: [0, 0, 0.56] },
        },
        {
            shape: "box",
            size: [0.05, 0.55, 0.75],
            material: design.shutters,
            at: [x, top - 0.5, plane + 0.6],
            bevelMetres: 0,
        },
    ];
}

function jettyJoists(width: number, plane: number, base: number, jetty: number): KitPart[] {
    const { joistMetres, joistSpacingMetres } = HOUSE_DESIGN.beam;
    const count = Math.floor(width / joistSpacingMetres);
    return [
        {
            shape: "box",
            size: [joistMetres, joistMetres, jetty + 0.15],
            material: "timber",
            at: [
                -((count - 1) * joistSpacingMetres) / 2,
                base - joistMetres,
                plane + jetty / 2 - 0.05,
            ],
            bevelMetres: 0,
            repeat: { mode: "line", count, step: [joistSpacingMetres, 0, 0] },
        },
    ];
}

function houseRoof(
    design: IHouseDesign,
    eave: number,
    front: number,
    back: number
): { parts: KitPart[]; sockets: IKitSocket[] } {
    const across = design.roof.ridge === "across";
    const span = across ? front - back : design.widthMetres;
    const length = across ? design.widthMetres : front - back;
    const centre = (front + back) / 2;
    const { pitchDegrees: pitchDegreesValue, overhangMetres: overhang, material } = design.roof;
    const pitch = pitchDegreesValue * MathUtils.DEG2RAD;
    const run = span / 2 + overhang;
    const rise = (span / 2) * Math.tan(pitch);
    const slope = run / Math.cos(pitch);
    const ridge = eave + rise;
    const thickness = HOUSE_ROOF_COURSED[material]
        ? HOUSE_DESIGN.roofMetres
        : HOUSE_DESIGN.thatchMetres;
    const { spacingMetres, radiusMetres } = HOUSE_DESIGN.tileCourse;
    const courses = Math.floor(slope / spacingMetres);
    const isCoursed = HOUSE_ROOF_COURSED[material];
    if (design.condition === "ruined")
        return { parts: ruinedRafters(design, eave, span, length, centre, across), sockets: [] };
    if (design.roof.form === "hip") {
        const halfSide = Math.max(span, length) / 2 + overhang;
        const { hipProfile } = ROOF_DESIGN;
        const scale = (halfSide * Math.SQRT2) / (hipProfile[0]?.[0] ?? 1);
        const height = (Math.max(span, length) / 2) * Math.tan(pitch);
        return {
            parts: [hipRoof({ at: [0, eave, centre], material, scale, heightMetres: height })],
            sockets: design.roosts
                ? [{ name: HOUSE_DESIGN.roostSocket, at: [0, eave + height * 0.9, centre] }]
                : [],
        };
    }
    const topWall = design.storeys.at(-1)?.wall;
    const gableBody = topWall === "stone" ? "stone" : topWall === "log" ? "logs" : design.plaster;
    const roof: KitPart[] = [
        ...pitchedRoof({
            ridgeAt: [0, ridge, 0],
            lengthMetres: length + 2 * overhang,
            slopeMetres: slope,
            pitchDegrees: pitchDegreesValue,
            thicknessMetres: thickness,
            material,
        }),
        ...(!isCoursed
            ? []
            : [-1, 1].map((side): KitPart => ({
                  shape: "cylinder",
                  radius: radiusMetres,
                  height: length + 2 * overhang,
                  sides: 5,
                  material,
                  at: [
                      length / 2 + overhang,
                      ridge +
                          (thickness + radiusMetres) * Math.cos(pitch) -
                          spacingMetres * 0.5 * Math.sin(pitch),
                      side *
                          ((thickness + radiusMetres) * Math.sin(pitch) +
                              spacingMetres * 0.5 * Math.cos(pitch)),
                  ],
                  rotationDegrees: [0, 0, 90],
                  bevelMetres: 0,
                  repeat: {
                      mode: "line",
                      count:
                          design.condition === "worn" && side > 0
                              ? Math.round(courses * (1 - HOUSE_DESIGN.worn.missingCourseShare))
                              : courses,
                      step: [
                          0,
                          -spacingMetres * Math.sin(pitch),
                          side * spacingMetres * Math.cos(pitch),
                      ],
                  },
              }))),
        {
            shape: "cylinder",
            radius: HOUSE_DESIGN.ridgeCapMetres,
            height: length + 2 * overhang + 0.1,
            sides: 8,
            material: isCoursed ? material : material === "turf" ? "turf" : "timber",
            at: [length / 2 + overhang + 0.05, ridge + thickness, 0],
            rotationDegrees: [0, 0, 90],
            bevelMetres: 0,
        },
        ...[-1, 1].map((side): KitPart => ({
            shape: "extrude",
            profile: [
                [-span / 2, 0],
                [span / 2, 0],
                [0, rise],
            ],
            depth: HOUSE_DESIGN.wallThickness,
            material: gableBody,
            at: [side * (length / 2 - HOUSE_DESIGN.wallThickness / 2), eave, 0],
            rotationDegrees: [0, 90, 0],
            bevelMetres: 0,
        })),
        ...[-1, 1].flatMap((side) =>
            turnedParts(
                [
                    {
                        shape: "box",
                        size: [
                            HOUSE_DESIGN.beam.studMetres,
                            rise - 0.15,
                            HOUSE_DESIGN.beam.depthMetres,
                        ],
                        material: "timber",
                        at: [0, eave, length / 2],
                        bevelMetres: 0,
                    },
                    ...[-1, 1].map((edge) =>
                        slantedBeam({
                            from: [edge * (span / 2 + overhang), eave - overhang * Math.tan(pitch)],
                            to: [0, ridge + 0.05],
                            plane: length / 2 + overhang + 0.02,
                            widthMetres: 0.22,
                            depthMetres: 0.05,
                            material: "timber",
                        })
                    ),
                ],
                side * 90
            )
        ),
    ];
    const chimney = HOUSE_DESIGN.chimney;
    const capTop = ridge + chimney.aboveRidgeMetres;
    const potBase = capTop + chimney.capMetres[1];
    const chimneys = design.chimneys.flatMap(([x, z]): KitPart[] => [
        {
            shape: "box",
            size: [
                chimney.stackMetres[0],
                capTop - eave + chimney.belowEaveMetres,
                chimney.stackMetres[1],
            ],
            material: "stone",
            at: [x, eave - chimney.belowEaveMetres, z],
            bevelMetres: 0,
        },
        {
            shape: "box",
            size: chimney.capMetres,
            material: "stone",
            at: [x, capTop, z],
            bevelMetres: 0,
        },
        {
            shape: "cylinder",
            radius: chimney.potRadiusMetres,
            height: chimney.potHeightMetres,
            sides: 8,
            material: material === "tiles" ? "tiles" : "stone",
            at: [x + chimney.potSpacingMetres / 2, potBase, z],
            bevelMetres: 0,
            repeat: { mode: "line", count: 2, step: [-chimney.potSpacingMetres, 0, 0] },
        },
    ]);
    return {
        parts: [
            ...turnedParts(roof, across ? 0 : 90, [0, 0, 0]).map((part) =>
                shiftedPart(part, [0, 0, centre])
            ),
            ...chimneys,
        ],
        sockets: [
            ...design.chimneys.map(([x, z]): IKitSocket => ({
                name: chimney.smokeSocket,
                at: [x, potBase + chimney.potHeightMetres / 2, z],
            })),
            ...(design.roosts
                ? [
                      {
                          name: HOUSE_DESIGN.roostSocket,
                          at: [0, ridge, centre] satisfies Vector3Tuple,
                      },
                  ]
                : []),
        ],
    };
}

function shiftedPart(part: KitPart, [x, y, z]: Vector3Tuple): KitPart {
    return { ...part, at: [part.at[0] + x, part.at[1] + y, part.at[2] + z] };
}

export function houseKit(
    name: string,
    themes: readonly ThemeId[],
    rows: readonly IHouseRow[],
    resolution: number,
    overrides: Readonly<Record<string, { tint?: string; resolution?: number }>> = {},
    extraModules: readonly IKitModule[] = []
): IKitRecipe {
    const modules = [
        ...rows.map(({ name: moduleName, design }) => {
            const { parts, sockets } = house(moduleName, design);
            return prop(moduleName, parts, sockets);
        }),
        ...extraModules,
    ];
    const used = new Set(
        modules.flatMap((kitModule) => kitModule.parts.map((part) => part.material))
    );
    return {
        name,
        themes,
        textureSize: resolution,
        trianglesPerModule: HOUSE_DESIGN.trianglesPerModule,
        materials: Object.fromEntries(
            Object.entries(HOUSE_MATERIALS)
                .filter(([key]) => used.has(key))
                .map(([key, material]) => [
                    key,
                    material.kind === "tiled"
                        ? {
                              ...material,
                              ...overrides[key],
                              resolution: Math.min(
                                  overrides[key]?.resolution ?? material.resolution,
                                  resolution
                              ),
                          }
                        : material,
                ])
        ),
        modules,
    };
}

function house(name: string, design: IHouseDesign): { parts: KitPart[]; sockets: IKitSocket[] } {
    const { widthMetres: width, depthMetres: depth, plinthMetres: plinth } = design;
    const nextRandom = seededBy(name);
    const back = -depth / 2;
    const parts: KitPart[] = foundationParts(design);
    let base = plinth;
    let front = depth / 2;
    for (const [index, storey] of design.storeys.entries()) {
        if (storey.jettyMetres > 0)
            parts.push(...jettyJoists(width, front, base, storey.jettyMetres));
        front += storey.jettyMetres;
        const sideLength = front - back - 2 * HOUSE_DESIGN.wallThickness;
        const sideCentre = (front + back) / 2;
        const isRuined = design.condition === "ruined" && index === design.storeys.length - 1;
        const face = (
            yaw: number,
            lengthMetres: number,
            plane: number,
            windows: number,
            door: boolean,
            centreMetres = 0
        ) =>
            turnedParts(
                wallFace({
                    lengthMetres,
                    centreMetres,
                    plane,
                    base,
                    storey,
                    windows,
                    door,
                    design,
                    courseShift: Math.abs(yaw) === 90 ? 1 : 0,
                    isRuined,
                    nextRandom,
                }),
                yaw
            );
        parts.push(
            ...face(0, width, front, storey.windows[0], storey.door),
            ...face(180, width, -back, storey.windows[2], false),
            ...face(90, sideLength, width / 2, storey.windows[1], false, -sideCentre),
            ...face(-90, sideLength, width / 2, storey.windows[1], false, sideCentre)
        );
        base += storey.heightMetres;
    }
    if (design.condition === "ruined")
        parts.push(
            ...rubble(
                {
                    widthMetres: width,
                    depthMetres: depth,
                    material: design.storeys.at(-1)?.wall === "log" ? "logs" : "stone",
                },
                nextRandom
            )
        );
    const roof = houseRoof(design, base, front, back);
    return { parts: [...parts, ...roof.parts], sockets: roof.sockets };
}

function foundationParts(design: IHouseDesign): KitPart[] {
    const { widthMetres: width, depthMetres: depth, plinthMetres: plinth } = design;
    if (design.foundation !== "stilts")
        return [
            {
                shape: "box",
                size: [width + 0.16, plinth, depth + 0.16],
                material: "stone",
                at: [0, 0, 0],
                bevelMetres: 0,
            },
        ];
    const { postMetres, spacingMetres, deckMetres, porchMetres } = HOUSE_DESIGN.stilts;
    const across = Math.max(2, Math.round(width / spacingMetres) + 1);
    const along = Math.max(2, Math.round((depth + porchMetres) / spacingMetres) + 1);
    return [
        {
            shape: "box",
            size: [postMetres, plinth, postMetres],
            material: "timber",
            at: [-width / 2, 0, -depth / 2],
            bevelMetres: 0,
            repeat: {
                mode: "grid",
                count: [across, along],
                step: [
                    [width / (across - 1), 0, 0],
                    [0, 0, (depth + porchMetres) / (along - 1)],
                ],
            },
        },
        {
            shape: "box",
            size: [width + 0.3, deckMetres, depth + porchMetres + 0.3],
            material: "planks",
            at: [0, plinth - deckMetres, porchMetres / 2],
            bevelMetres: 0,
        },
    ];
}

export function rubble(
    {
        widthMetres,
        depthMetres,
        material,
        count = HOUSE_DESIGN.ruin.rubble,
    }: { widthMetres: number; depthMetres: number; material: string; count?: number },
    nextRandom: RandomSource
): KitPart[] {
    const { rubbleMetres, rubbleReachMetres } = HOUSE_DESIGN.ruin;
    return Array.from({ length: count }, (): KitPart => {
        const size = valueInRange(rubbleMetres, nextRandom());
        const side = nextRandom() < 0.5 ? -1 : 1;
        const alongFront = nextRandom() < 0.5;
        const spread = nextRandom() - 0.5;
        const reach = nextRandom() * rubbleReachMetres;
        return {
            shape: "box",
            size: [size, size * 0.6, size * 0.8],
            material,
            at: alongFront
                ? [spread * widthMetres, 0, side * (depthMetres / 2 + reach)]
                : [side * (widthMetres / 2 + reach), 0, spread * depthMetres],
            rotationDegrees: [0, nextRandom() * 90, (nextRandom() - 0.5) * 30],
            bevelMetres: 0,
        };
    });
}

function ruinedRafters(
    design: IHouseDesign,
    eave: number,
    span: number,
    length: number,
    centre: number,
    across: boolean
): KitPart[] {
    const { rafters, leanMetres, heightShare } = HOUSE_DESIGN.ruin;
    const wallTop = eave - (design.storeys.at(-1)?.heightMetres ?? 0) * (1 - heightShare[0]);
    return turnedParts(
        Array.from({ length: rafters }, (_, index) => {
            const side = index % 2 === 0 ? -1 : 1;
            return slantedBeam({
                from: [side * (span / 2 + leanMetres), 0],
                to: [side * (span / 2 - HOUSE_DESIGN.wallThickness), wallTop],
                plane: -length / 2 + (length * (index + 0.5)) / rafters,
                widthMetres: HOUSE_DESIGN.beam.widthMetres,
                depthMetres: HOUSE_DESIGN.beam.depthMetres,
                material: "timber",
            });
        }),
        across ? 90 : 0,
        across ? [-centre, 0, 0] : [0, 0, centre]
    );
}

export function pitchedRoof({
    ridgeAt,
    lengthMetres,
    slopeMetres,
    pitchDegrees,
    thicknessMetres,
    material,
}: {
    ridgeAt: Vector3Tuple;
    lengthMetres: number;
    slopeMetres: number;
    pitchDegrees: number;
    thicknessMetres: number;
    material: string;
}): KitPart[] {
    const pitch = pitchDegrees * MathUtils.DEG2RAD;
    const run = (slopeMetres / 2) * Math.cos(pitch);
    const drop = (slopeMetres / 2) * Math.sin(pitch);
    return [-1, 1].map((side): KitPart => ({
        shape: "box",
        size: [lengthMetres, thicknessMetres, slopeMetres],
        material,
        at: [ridgeAt[0], ridgeAt[1] - drop, ridgeAt[2] + side * run],
        rotationDegrees: [side * pitchDegrees, 0, 0],
        bevelMetres: 0,
    }));
}

export function hipRoof({
    at,
    material,
    scale = 1,
    rings = ROOF_DESIGN.hipProfile.length,
    heightMetres,
}: {
    at: Vector3Tuple;
    material: string;
    scale?: number;
    rings?: number;
    heightMetres?: number;
}): KitPart {
    const profile = ROOF_DESIGN.hipProfile.slice(0, rings);
    const top = profile.at(-1)?.[1] ?? 1;
    const rise = heightMetres === undefined ? scale : heightMetres / top;
    return {
        shape: "lathe",
        profile: profile.map(([radius, up]): Vector2Tuple => [radius * scale, up * rise]),
        sides: 4,
        flare: {
            liftMetres: ROOF_DESIGN.flareLiftMetres,
            segmentsPerSide: ROOF_DESIGN.hipSegmentsPerSide,
            power: ROOF_DESIGN.flarePower,
        },
        courses: ROOF_DESIGN.courses([1, rings - 1]),
        material,
        at,
        rotationDegrees: [0, 45, 0],
        bevelMetres: 0,
    };
}

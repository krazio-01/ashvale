import type { Vector2Tuple } from "three";
import type { ModelModuleKey, ModelPath } from "@/constants/models";
import type { AnchoredEffectId } from "@/constants/effects";
import type { IFeatureClaim } from "@/types/realm";
import type {
    PropLayer,
    OccupancyKind,
    IRegionBox,
    ILocalPoint,
    PropColliderShape,
    DangerCrossingKind,
    FieldFooting,
    SurfaceKind,
} from "@/types/world";

export type SceneSlotKind =
    | "start"
    | "shrine"
    | "perch"
    | "camp"
    | "cover"
    | "side"
    | "bossArena"
    | "arenaBand"
    | "settled"
    | "massifFace"
    | "spring"
    | "outflow"
    | "pool"
    | "waterfall"
    | "stairs"
    | "grandStairs"
    | "cliff"
    | "slope"
    | "edgeBlocker"
    | "borderWall"
    | "edgeGuard"
    | "blockerBand"
    | "puzzleGate"
    | "secretWall"
    | "ford"
    | "gapRim"
    | DangerCrossingKind;

export type SceneModel = ModelPath | ModelModuleKey;

type SiteFitAxis = "width" | "height";

export type StructureCellKind = "empty" | "floor" | "wall" | "door" | "window";

export type SceneMarkerKind =
    | "enemySpot"
    | "guardPost"
    | "shrine"
    | "loreStone"
    | "landmark"
    | "puzzleGate"
    | "puzzleSwitch"
    | "secretWall"
    | DangerCrossingKind;

export interface IKeepClearLane {
    fromX: number;
    fromZ: number;
    toX: number;
    toZ: number;
    radius: number;
}

export interface IFootprint {
    at: Vector2Tuple;
    yaw: number;
    halfX: number;
    halfZ: number;
}

export interface IFrontMarkers {
    kind: SceneMarkerKind;
    laneHalfWidth: number;
    runMetres: number;
}

type IPiecePerch = { on: SceneModel; scale: number } & (
    { heightRatio: number } | { heightMetres: number }
);

export interface IStretchFit {
    uniform: SiteFitAxis | null;
    fillsDepth: boolean;
    tiled: boolean;
}

export interface ISinglePieceSpec extends IScenePose {
    piece: "single";
    model: SceneModel;
    mirrored: boolean;
    scale: number;
    sink: number;
    collides: boolean;
    colliderShape: PropColliderShape | null;
    stretchToSite: IStretchFit | null;
    socketMarker: SceneMarkerKind | null;
    detached: boolean;
    isUnseated: boolean;
    perch: IPiecePerch | null;
    frontMarkers: IFrontMarkers | null;
    dress: readonly SceneModel[];
    layer: PropLayer;
}

export interface IClutterPieceSpec {
    piece: "clutter";
    models: readonly SceneModel[];
    around: Vector2Tuple;
    count: number;
    reach: Vector2Tuple;
    outsideSite: boolean;
    scaleRange: Vector2Tuple;
    sink: number;
    collides: boolean;
    isUnseated: boolean;
    layer: PropLayer;
}

export interface IRowPieceSpec {
    piece: "row";
    models: readonly SceneModel[];
    from: Vector2Tuple;
    to: Vector2Tuple;
    yaw: number;
    yawJitter: number;
    gap: Vector2Tuple;
    alignsFront: boolean;
    fitsWidth: number | null;
    scale: number;
    sink: number;
    collides: boolean;
    dress: readonly SceneModel[];
    layer: PropLayer;
}

export interface IFlightPieceSpec {
    piece: "flight";
    treads: readonly SceneModel[];
    pathWidth: number;
    treadDepth: number;
    sides: readonly SceneModel[];
    sideLip: number;
    sideReach: number;
    sideLayer: PropLayer;
    edging: readonly SceneModel[];
    guards: SceneModel | null;
    crown: SceneModel | null;
}

export interface IFlightShape {
    pathMetres: number;
    treadMetres: number;
    sideLipMetres: number;
    sideReachMetres: number;
}

export interface IPlaceStyle {
    floor: SceneModel | null;
    frontage: readonly SceneModel[];
    oppositeFrontage: readonly SceneModel[] | null;
    stalls: readonly SceneModel[];
    counterGoods: readonly SceneModel[];
    groundGoods: readonly SceneModel[];
    overhead: readonly SceneModel[];
}

export interface IPlaceShape {
    width: number;
    length: number;
}

interface IStructureAnchor {
    cell: Vector2Tuple;
    yaw: number;
    models: readonly SceneModel[];
}

export interface IStructureRecipe {
    cells: readonly (readonly StructureCellKind[])[];
    courses: readonly Partial<Record<StructureCellKind, readonly SceneModel[]>>[];
    corner: SceneModel | null;
    floor: SceneModel | null;
    roof: SceneModel | null;
    roofYaw: number;
    topper: SceneModel | null;
    topperRise: number;
    doorOpening: number;
    anchors: readonly IStructureAnchor[];
}

export interface IStructurePieceSpec extends IScenePose {
    piece: "structure";
    structure: IStructureRecipe;
}

export interface IMarkerPieceSpec extends IScenePose {
    piece: "marker";
    marker: SceneMarkerKind;
}

type FieldShape =
    | { form: "blob"; at: Vector2Tuple; radius: number }
    | { form: "band"; points: readonly Vector2Tuple[]; halfWidth: number };

export interface IFieldPieceSpec {
    piece: "field";
    surface: SurfaceKind;
    models: readonly SceneModel[];
    shape: FieldShape;
    footing: FieldFooting;
}

export interface IWallCourses {
    base: readonly SceneModel[];
    cap: readonly SceneModel[];
}

export interface IBoulderFacePieceSpec {
    piece: "boulderFace";
    models: readonly SceneModel[];
    crestShare: Vector2Tuple | null;
    footModels?: readonly SceneModel[];
    wall?: IWallCourses;
}

export interface IScenePieceSpecs {
    single: ISinglePieceSpec;
    clutter: IClutterPieceSpec;
    row: IRowPieceSpec;
    flight: IFlightPieceSpec;
    structure: IStructurePieceSpec;
    marker: IMarkerPieceSpec;
    field: IFieldPieceSpec;
    boulderFace: IBoulderFacePieceSpec;
}

export type ScenePieceSpec = IScenePieceSpecs[keyof IScenePieceSpecs];

interface IAdaptiveShape {
    build: (factor: number) => ISceneRecipe;
    buildForFit?: (factor: number) => ISceneRecipe;
    smallest: number;
    largest: number;
}

export interface ISceneRecipe {
    id: string;
    pieces: readonly ScenePieceSpec[];
    zone: OccupancyKind;
    maxSteepness: number;
    maxElevationSpread: number;
    wornGroundMargin: number | null;
    seeksBackdrop: boolean;
    straddlesTrail: boolean;
    facesApproach: boolean;
    adaptive: IAdaptiveShape | null;
}

export type IThemeScenes = Record<SceneSlotKind, readonly ISceneRecipe[]>;

type ConceptStyle = "medieval" | "mythic" | "mixed";

export interface IConcept {
    id: string;
    style: ConceptStyle;
    scenes: Partial<IThemeScenes>;
}

export interface ISceneSite extends IRegionBox {
    slot: SceneSlotKind;
    yaw: number;
    regionId: string | null;
    isAnchored: boolean;
    baseElevation: number | null;
    topElevation: number | null;
    featureIndex?: number;
}

export interface IEdgeKit {
    anchor: readonly SceneModel[];
    poses?: readonly { scale: number; yaw: number }[];
    neighbour: readonly SceneModel[];
    rubble: readonly SceneModel[];
    floor: readonly SceneModel[];
    dressing?: readonly SceneModel[];
}

export interface IEffectAnchor extends ILocalPoint {
    effect: AnchoredEffectId;
    seats?: readonly ILocalPoint[];
}

export interface ISceneMarker extends ILocalPoint {
    kind: SceneMarkerKind;
    slot: SceneSlotKind;
    sceneIndex: number;
    regionId: string | null;
    yaw: number;
}

interface IScenePose {
    at: Vector2Tuple;
    yaw: number;
}

export interface IOpenRoom {
    regionId: string;
    claim: IFeatureClaim;
    radius: number;
    cameraRoom: number;
    keepsCore: boolean;
}

export interface IArena {
    regionId: string;
    centerX: number;
    centerZ: number;
    radius: number;
    towardEntrance: Vector2Tuple;
    gateX: number;
    gateZ: number;
    sharesSpawn: boolean;
}

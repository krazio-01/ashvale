import type {
    AnimationClip,
    BufferGeometry,
    CanvasTexture,
    ColorRepresentation,
    DataTexture,
    Group,
    KeyframeTrack,
    Material,
    Object3D,
    Vector3,
    IUniform,
    Texture,
    Vector2Tuple,
    Vector3Tuple,
    WebGLRenderer,
} from "three";
import type {
    CANOPY_ROLES,
    GROUND_SURFACES,
    KIT_MODULE_ROLES,
    SHARED_MATERIALS,
    SURFACE_KIND_NAMES,
} from "@/constants/world";
import type { World as PhysicsWorld } from "@dimforge/rapier3d-compat";
import type { IFeatureClaim } from "@/types/realm";
import type { ModelPath } from "@/constants/models";
import type { AssetLibrary } from "@/world/assets/AssetLibrary";
import type { MaterialLibrary, WorldEnvironment } from "@/world/assets/MaterialLibrary";
import type { HazardZones } from "@/world/ChapterGeometry";
import type { AttackCoordinator } from "@/systems/combat/AttackCoordinator";
import type { WorldEffects } from "@/systems/effects/Effects";
import type { ProjectileSystem } from "@/systems/combat/ProjectileSystem";
import type { GameEvents } from "@/events/EventEmitter";
import type { CombatRegistry } from "@/systems/combat/CombatRegistry";
import type { TimeDilation } from "@/systems/combat/TimeDilation";
import type { ScreenFeedback } from "@/systems/effects/ScreenFeedback";
import type { LandMap } from "@/world/terrain/landMap/LandMap";
import type { ColliderNeed } from "@/world/props/PropPlacement";
import type { IGroundMaterials } from "@/world/terrain/TerrainMaterials";
import type { IThemeEnvironment, IThemeBorder, IThemeConfig } from "@/types/themes";

export interface IWorldEntity {
    readonly sceneObject: Object3D;
    fixedUpdate?(fixedTimestep: number): void;
    afterPhysicsStep?(): void;
    update?(deltaSeconds: number, interpolationAlpha: number): void;
    syncToCamera?(): void;
    dispose(): void;
}

export interface IEmissiveLift {
    color: ColorRepresentation;
    intensity: number;
}

export interface IUnlitMaterialSpec {
    color: ColorRepresentation;
    opacity?: number;
    isAdditive?: boolean;
}

export interface IWorldContext {
    readonly renderer: WebGLRenderer;
    readonly physicsWorld: PhysicsWorld;
    readonly sceneRoot: Group;
    readonly assetLibrary: AssetLibrary;
    readonly materialLibrary: MaterialLibrary;
    readonly combatRegistry: CombatRegistry;
    readonly events: GameEvents;
    readonly timeDilation: TimeDilation;
    readonly screenFeedback: ScreenFeedback;
    readonly attackCoordinator: AttackCoordinator;
    readonly projectiles: ProjectileSystem;
    readonly environment: IThemeEnvironment;
    readonly worldEnvironment: WorldEnvironment;
    readonly hazards: HazardZones;
    readonly effects: WorldEffects;
}

export interface IModelPart {
    geometry: BufferGeometry;
    material: Material | Material[];
    role: MaterialRole;
}

export interface IModelTrunk {
    radius: number;
    height: number;
}

export interface IGltfResources {
    buffers?: { uri?: string }[];
    images?: { uri?: string }[];
}

export interface IModelTemplate {
    parts: IModelPart[];
    height: number;
    trunk: IModelTrunk | null;
    baseRadius: number;
    halfExtents: Vector3;
    centerOffset: Vector3;
    leanAngle: number;
    extras: ModelExtras | null;
}

export type LodChain = readonly IModelTemplate[];

export interface IChapterModels {
    props: readonly string[];
    creatures: readonly string[];
}

export interface ISkinnedModel {
    scene: Object3D;
    animations: AnimationClip[];
    height: number;
    rootMotion: ReadonlyMap<string, KeyframeTrack>;
}

export interface IClipLibrary {
    clips: readonly AnimationClip[];
    pelvisLength: number;
}

export type SpawnProgressListener = (stageLabel: string) => void;

export interface ILocalPoint {
    localX: number;
    elevation: number;
    localZ: number;
}

export enum PropLayer {
    Canopy = "canopy",
    Rock = "rock",
    Understory = "understory",
    Groundcover = "groundcover",
    Debris = "debris",
    Structure = "structure",
}

export type KitModuleRole = (typeof KIT_MODULE_ROLES)[number];

export interface IKitSocket {
    name: string;
    at: Vector3Tuple;
}

export interface IKitModuleExtras {
    role: KitModuleRole;
    wallRunnable: boolean;
    sockets: readonly IKitSocket[];
    spanLowestShare?: number;
}

export interface IStaticPieceExtras {
    embedOnly: boolean;
    sockets: readonly IKitSocket[];
}

export type ModelExtras = IKitModuleExtras | IStaticPieceExtras;

export type PropColliderShape = "cylinder" | "cuboid" | "hull" | "trimesh";

export interface IPropGroup {
    modelPath: string;
    layer: PropLayer;
    hasCollider: boolean;
    colliderShape: PropColliderShape;
    footprintRadius: number;
    isTreeline: boolean;
    isSmall: boolean;
    instanceCount: number;
    transforms: Float32Array;
}

export type SharedMaterial = (typeof SHARED_MATERIALS)[number];

export type SurfaceKind = (typeof SURFACE_KIND_NAMES)[number];

export type FieldFooting = "walkable" | "barrier";

interface IFieldFootingRule {
    acrossMetres: [number, number];
    heightLimit: number | null;
}

export interface ISurfaceKindRule {
    material: SharedMaterial;
    models: readonly ModelPath[];
    coverage: number;
    edgeSizeShare: number;
    footings: Record<FieldFooting, IFieldFootingRule>;
}

export type CanopyRole = (typeof CANOPY_ROLES)[number];

export type MaterialRole =
    | "plain"
    | "bark"
    | "cloth"
    | CanopyRole
    | "fallingLeaf"
    | "groundCover"
    | "character"
    | "foliageCard"
    | "evergreenCard"
    | "barkCard";

interface IShaderStagePatch {
    after?: Record<string, string>;
    replace?: Record<string, string>;
}

export interface IShaderPatch {
    uniforms?: Record<string, IUniform>;
    vertex?: IShaderStagePatch;
    fragment?: IShaderStagePatch;
}

export interface IModelEntry {
    category: string;
    name: string;
    unitScale: number;
    modules?: readonly string[];
    lods?: readonly string[];
}

export interface IWaterPoint {
    x: number;
    z: number;
    waterlineElevation: number;
    halfWidth: number;
    bedRatio: number;
}

export interface ISpawnPlacement {
    x: number;
    z: number;
    yaw: number;
}

export interface IWaterCourse {
    points: IWaterPoint[];
    flows: boolean;
    falls: number[];
    featureId: string | null;
    fords: number[];
}

export interface IPlannedWater {
    riverId: string | null;
    band: readonly IFeatureClaim[];
    fords: readonly IFeatureClaim[];
    dryRegions: ReadonlySet<number>;
    exitOutward: readonly [number, number] | null;
}

export interface ISurfaceHeightProbe {
    readonly border: IThemeBorder;
    readonly profileWidth: number;
    readonly crestWidth: number;
    readonly openingFaceRun: number;
    elevationAt(localX: number, localZ: number): number;
    footprintDistanceAt(localX: number, localZ: number): number;
}

export type OccupancyKind =
    "solidFootprint" | "keepOut" | "enemyFree" | "solidFree" | "runLane" | "water";

export type OccupantKind =
    "prop" | "scene" | "camp" | "campSpot" | "enemy" | "groundCover" | "fieldRock" | "openGround";

export interface IRegionBox {
    centerX: number;
    centerZ: number;
    halfWidth: number;
    halfDepth: number;
}

export interface IBoxFrame extends IRegionBox {
    cosine: number;
    sine: number;
}

export interface IOrientedBox {
    box: IRegionBox;
    yaw: number;
}

export interface IEdgeLane {
    lateral: number;
    halfWidth: number;
}

export interface IEdgeStrip {
    lipX: number;
    lipZ: number;
    outwardX: number;
    outwardZ: number;
    halfWidth: number;
    isGuarded: boolean;
}

export interface ISolidSize extends Pick<IRegionBox, "halfWidth" | "halfDepth"> {
    reach: number;
    baseReach: number;
}

export interface IRegionFloor extends IRegionBox {
    floorElevation: number;
    nestingDepth: number;
    sizeRatio: number;
    isBossRegion?: boolean;
}

export enum CorridorClimbStyle {
    Ramp = "ramp",
    Passage = "passage",
    Gated = "gated",
    Hidden = "hidden",
    Crossing = "crossing",
}

export type DangerCrossingKind = "gorgeLedge" | "collapsingBridge";

export type TraversalKind = DangerCrossingKind | "wallRunGap";

export interface ITraversalShape {
    gapRole: StampRole;
    gapSpan: number;
    gapDepth: number;
    faceWidth: number;
    hasLaneAcross: boolean;
    face: { role: StampRole; rise: number } | null;
}

export interface IHillEnd {
    floor: number;
    travel: number;
}

export interface ILinkHill {
    apexTravel: number;
    top: number;
    rise: number;
    halfWidth: number;
}

export interface IStairsProfile {
    flights: number;
    flightRun: number;
    period: number;
    run: number;
}

export interface ILinkPath extends ILinkLane {
    spanCentre: number;
    fromElevation: number;
    toElevation: number;
    climbStyle: CorridorClimbStyle;
    routeDirection: RouteDirection;
    fromRegionId: string;
    toRegionId: string;
    gateRegionId: string | null;
    traversalKind: TraversalKind | null;
    gapCount: number;
    hill: ILinkHill | null;
}

export type RouteDirection = -1 | 0 | 1;

export type StampRole = "wallRunGap" | "wallRunFace" | "crossingGap";

type ReliefProfile = "wall" | "ramp";

export type LookTier = "low" | "medium" | "high";

export interface IStampReliefTier {
    reliefWidthMetres: number;
    outlineInMetres: number;
    outlineWavelengthMetres: number;
    lipMetres: number;
    shelfRiseMetres: Vector2Tuple;
    ledgesMost: number;
    ledgeTreadMetres: Vector2Tuple;
}

export interface IStampRelief {
    laneKeepMetres: number;
    laneBlendMetres: number;
    shelfDegrees: number;
    ledgeRiseMetres: Vector2Tuple;
    floorKeepMetres: number;
    tiers: Record<LookTier, IStampReliefTier>;
}

export interface ICutOutlineSpec {
    centerX: number;
    centerZ: number;
    cosine: number;
    sine: number;
    halfWidth: number;
    halfDepth: number;
    cornerRadius: number;
    growth: number;
    outerGrowth: number;
    outerNoiseScale: number;
    faceSide: number;
    laneEdge: number;
    laneBlend: number;
}

export interface IStampStyle {
    profile: ReliefProfile;
    opensTraversal: boolean;
    growthMetres: number;
    growthWavelengthMetres: number;
    outerGrowthShare: number;
    outerWavelengthShare: number;
    cornerMetres: number;
    crownMetres: number;
    relief: IStampRelief | null;
}

export interface IOpening {
    linkIndex: number;
    regionId: string;
    x: number;
    z: number;
    facingX: number;
    facingZ: number;
    laneHalfWidth: number;
}

export interface IClaimStamp extends IRegionBox {
    yaw: number;
    elevation: number;
    faceWidth: number;
    role: StampRole;
    linkIndex: number;
    faceSide: number;
}

export type RuleShapeKind = "jump" | "walk" | "kill" | "blocker" | "switchable";

export type EyeSpotRole = "lip" | "corner" | "accent";

interface ILookBand {
    inward: number;
    outward: number;
}

export interface IRuleShape extends IRegionBox {
    kind: RuleShapeKind;
    yaw: number;
    bottom: number;
    top: number;
    rim: number;
    collides: boolean;
    lookBand: ILookBand;
}

export interface IEyeSpot {
    x: number;
    z: number;
    yaw: number;
    role: EyeSpotRole;
}

export type LookKind = "crossingGap" | "stairs";

export interface ILookBudget {
    nearTriangles: number;
    farTriangles: number;
    instances: number;
}

export interface ILookCost {
    featureIndex: number;
    look: LookKind;
    nearTriangles: number;
    farTriangles: number;
    instances: number;
}

export interface IFeatureRules {
    stamp: IClaimStamp;
    seed: number;
    shapes: readonly IRuleShape[];
    eyeSpots: readonly IEyeSpot[];
}

interface ILinkLane {
    fromX: number;
    fromZ: number;
    toX: number;
    toZ: number;
    halfWidth: number;
}

export type GroundSurfaceId = keyof typeof GROUND_SURFACES;

export interface IGroundSurfaceRow {
    source: string;
    tileMetres: number;
    detail: number;
    sides: readonly number[];
    contrast?: number;
    tone?: number;
}

interface IGroundCoverFloor {
    coverMap: IUniform<Texture | null>;
    meadow: Record<string, IUniform>;
}

export interface IGroundSurface {
    landMap: LandMap;
    fieldTexture: DataTexture;
    pitTexture: DataTexture;
    groundSplat: CanvasTexture;
    groundDetail: CanvasTexture;
    materials: IGroundMaterials;
    coverFloor: IGroundCoverFloor;
}

export interface IPropFieldInput {
    manifest: IThemeConfig;
    landMap: LandMap;
    sites: IRegionFloor[];
    lanes: ILinkLane[];
    center: Vector3Tuple;
    fieldRadius: number;
    seed: number;
    waterCourses: IWaterCourse[];
    templateOf: (modelPath: string) => IModelTemplate | null;
    placedPieces: readonly IPlacedPiece[];
}

export interface IPlacedPiece {
    modelPath: string;
    transform: [number, number, number, number, number];
    footprintRadius: number;
    trailDistance: number;
    collider: ColliderNeed;
}

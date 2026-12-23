import type { Color, Mesh, Object3D, Vector3, Vector3Tuple } from "three";
import type { EffectCueId, EffectId, PointEffectId, ScreenLayerId } from "@/constants/effects";
import type { MaterialLibrary } from "@/world/assets/MaterialLibrary";
import type { GroundSampler } from "@/world/ChapterGeometry";
import type { MaterialOverride } from "@/systems/effects/Effects";
import type { AttackWarningDanger, Team } from "@/types/combat";
import type { IEmissiveLift } from "@/types/world";

export type SurfaceKind = "meadow" | "path" | "stone" | "water";

type SurfaceTint = "ground" | "cover";

export interface ISurfaceSample {
    kind: SurfaceKind;
    lift: number;
    readonly ground: Color;
    readonly cover: Color;
}

export interface IEffectMoment {
    groundAt: GroundSampler | null;
    readonly point: Vector3;
    readonly direction: Vector3;
    speed: number;
    strength: number;
    scale: number;
    surface: ISurfaceSample | null;
}

export interface IEffectCue {
    cue: EffectCueId;
    readonly point: Vector3;
    readonly direction: Vector3;
    speed: number;
    bodyHeight: number;
    strength: number;
}

export interface ICueLayer {
    effect: PointEffectId;
    heightMetres?: number;
    heightShare?: number;
    surfaces?: readonly SurfaceKind[];
    minimumStrength?: number;
    minimumScale?: number;
}

type ScreenChannel = "overlay" | "vignette" | "aberration" | "radialBlur" | "saturation";

export interface IScreenEnvelope {
    attackSeconds: number;
    holdSeconds: number;
    releaseSeconds: number;
}

type ScreenLayerDrive = { kind: "pulse"; envelope: IScreenEnvelope } | { kind: "slowMotion" };

export interface IScreenLayerSpec {
    channel: ScreenChannel;
    amount: number;
    drive: ScreenLayerDrive;
    color?: number;
    keepsWhenReduced?: boolean;
}

export interface ICueScreenLayer {
    layer: ScreenLayerId;
    scale?: number;
}

export interface IEffectCueSpec {
    layers: readonly ICueLayer[];
    shake?: { amount: number; reachMetres: number };
}

export interface IMoveCue {
    id: EffectCueId;
    delaySeconds?: number;
    atClipMark?: string;
    everySeconds?: number;
    strength?: number;
}

export interface IMaterialFlashSpec extends IEmissiveLift {
    kind: "materialFlash";
    seconds: number;
}

export type ObjectFadeLook = "dither" | "burn";

export interface IPointLook {
    capacity: number;
    lifetimeSeconds: number;
    colorCycle: readonly string[];
    surfaceTint: SurfaceTint | null;
    surfaceShades: readonly number[];
    surfacePaleShare?: number;
    renderOrder: number;
}

export interface IGroundRingSpec extends IPointLook {
    kind: "groundRing";
    radiusCurveMetres: readonly number[];
    startShare: number;
    widthShare: number;
    breakup: number;
    spokes?: number;
    liftMetres: number;
    additive: boolean;
    opacity: number;
}

export interface IDebrisBurstSpec extends IPointLook {
    kind: "debrisBurst";
    countCurve: readonly number[];
    speedCurveMetres: readonly number[];
    liftFraction: number;
    gravityScale: number;
    sizeMetres: [number, number];
    flattening: number;
    spinSpeed: number;
    shrinkShare: number;
    roughness: number;
    momentumMetres?: number;
    bounce?: number;
    skidShare?: number;
}

export interface IParticleBurstSpec extends IPointLook {
    kind: "particleBurst";
    countCurve: readonly number[];
    speedCurveMetres: readonly number[];
    spreadFraction: number;
    liftFraction: number;
    radial: boolean;
    originJitterMetres: number;
    gravityScale: number;
    drag: number;
    sizeMetres: number;
    sizeJitter: number;
    growth: number;
    fadeInShare: number;
    shape: BurstParticleShape;
    additive: boolean;
    opacity: number;
    stretch?: number;
    stretchAlong?: StretchAxis;
    swirlRadiansPerSecond?: number;
    momentumMetres?: number;
}

export interface IAttackWarningFlareSpec {
    kind: "attackWarningFlare";
    ignoreTeam: Team | null;
    poolSize: number;
    seconds: number;
    colors: Readonly<Record<AttackWarningDanger, string>>;
    sizes: Readonly<Record<AttackWarningDanger, number>>;
    textureSize: number;
    renderOrder: number;
}

export interface IRibbonTrailSpec {
    kind: "ribbonTrail";
    maxSamples: number;
    subdivisions: number;
    sampleLifetime: number;
    releaseFadeRate: number;
    innerEdgeFraction: number;
    renderOrder: number;
    look: IRibbonTrailLook;
}

interface IRibbonTrailLook {
    streakLanes: number;
    streakSpeedRange: [number, number];
    streakFrequency: number;
    streakDepth: number;
    coreBand: [rise: number, peak: number];
    glowFocus: number;
    glowGain: number;
    coreGain: number;
    whitening: { core: number; glow: number };
}

export type CombatantRole = "combatant" | "defender" | "victim" | "raiser";

type StretchAxis = "velocity" | "up";

type BurstParticleShape = "spark" | "glow" | "leaf" | "mist" | "dust" | "shaft";

type ContinuousParticleShape = "spark" | "glow" | "leaf" | "mist" | "wings" | "shaft" | "bird";

export type ParticleShape = BurstParticleShape | ContinuousParticleShape;

export type ContinuousAnchor = "camera" | "socket";

type ContinuousFacing = "camera" | "up";

export interface IContinuousSpec {
    kind: "continuous";
    anchor: ContinuousAnchor;
    countPerAnchor: number;
    extentMetres: Vector3Tuple;
    liftMetres: number;
    lifetimeSeconds: number;
    velocityMetres: Vector3Tuple;
    swayMetres: number;
    sizeMetres: [number, number];
    growth: number;
    stretch: number;
    colors: readonly string[];
    opacity: number;
    additive: boolean;
    shape: ContinuousParticleShape;
    gustDriven?: boolean;
    farPull?: boolean;
    facing: ContinuousFacing;
    groundFadeShare?: number;
    flicker: number;
    renderOrder: number;
}

export interface ICanopyFallSpec {
    kind: "canopyFall";
    leavesPerCrown: number;
    reachMetres: number;
    fallSpeedMetres: [number, number];
    driftMetres: number;
    flutterMetres: number;
    flutterSpeeds: [number, number];
    tumbleSpeed: number;
    landingSeconds: number;
    groundLiftMetres: number;
    restSeconds: number;
    shrinkSeconds: number;
    reachFadeShare: number;
    sizeMetres: [number, number];
    colors: readonly string[];
}

export interface ICanopyCrown {
    base: Vector3Tuple;
    bottom: number;
    top: number;
    radius: number;
    seats: Float32Array;
    yaw: number;
    scale: number;
}

export interface IGrassPressSpec {
    kind: "grassPress";
    radiusMetres: number;
    strength: number;
    radialShare: number;
    speedInfluence: number;
}

export interface IGrassTrail {
    press(
        source: number,
        x: number,
        z: number,
        radius: number,
        strength: number,
        directionX: number,
        directionZ: number,
        radialShare: number
    ): void;
    pressCue(
        x: number,
        z: number,
        radius: number,
        strength: number,
        directionX: number,
        directionZ: number,
        radialShare: number
    ): void;
}

export type EffectSpec =
    | IMaterialFlashSpec
    | IParticleBurstSpec
    | IGroundRingSpec
    | IDebrisBurstSpec
    | IAttackWarningFlareSpec
    | IRibbonTrailSpec
    | IContinuousSpec
    | ICanopyFallSpec
    | IGrassPressSpec;

export interface IEffectTarget {
    readonly materialLibrary: MaterialLibrary;
    readonly meshes?: readonly Mesh[];
    readonly materialOverride?: MaterialOverride;
    readonly sceneRoot?: Object3D;
    readonly color?: string;
    readonly grassTrail?: IGrassTrail;
}

export type EffectScales = Partial<Record<EffectId, number>>;

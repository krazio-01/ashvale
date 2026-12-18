import type { Object3D, Vector3, Vector3Tuple } from "three";
import type { ENEMY_ARCHETYPES } from "@/constants/enemies";
import type { MOVE_CONTEXTS } from "@/constants/combat";
import type { ImpactProfileName } from "@/constants/characters";
import type { IMoveCue } from "@/types/effects";
import type { ContactKind, IMotorLaunch } from "@/types/physics";
export type Team = "player" | "enemy";
export type ImpactTier = "light" | "heavy" | "finisher";
export type CombatantRank = "ordinary" | "boss";
export type ReactionTier = "none" | "flinch" | "stagger" | "knockback" | "knockdown";
export type MoveTag =
    "light" | "heavy" | "dodge" | "parry" | "shoot" | "movement" | "jump" | "stance";
export type Stance = "sheathed" | "drawn";
export type DodgeSide = "left" | "right";
export type IntentKind =
    "light" | "heavy" | "dodge" | "parry" | "shoot" | "slide" | "jump" | "draw";
type MoveGround = "grounded" | "recentlyGrounded" | "airborne" | "any";
export type MoveContext = (typeof MOVE_CONTEXTS)[number];
type IntentTable = Partial<Record<IntentKind, string>>;
type HoldCondition = "heavyHeld" | "airborne";
type MoveMotion = "rootMotion" | "momentum" | "physics";
type HitOutcomeKind =
    "ignored" | "evaded" | "perfectEvaded" | "parried" | "damaged" | "staggered" | "killed";
export type AwarenessState = "unaware" | "suspicious" | "alert";
export type AlertPhase = "unaware" | "suspicious" | "alert" | "searching" | "returning";
export type VictimRig = "humanoid" | "creature";
export type FinisherKind = "counter" | "execution" | "backstab" | "airTakedown";
export type EnemyArchetype = (typeof ENEMY_ARCHETYPES)[number];
export type ArchetypeId = EnemyArchetype | "boss";
export type ParryTier = "parry" | "perfect";
export type SwingDirection = "high" | "side";
type ParriedReactions = Readonly<Record<ParryTier, Readonly<Record<SwingDirection, string>>>>;

export interface IParryResult {
    tier: ParryTier;
    staggerSeconds: number;
    knockback: number;
}

export interface IMoveWindow {
    from: number;
    to: number;
}

export type HitShape = { kind: "weapon" } | { kind: "socket"; bone: string; radius: number };

export interface IHitWindow extends IMoveWindow {
    shape: HitShape;
    damageScale: number;
    poiseDamage: number;
    impact: ImpactTier;
    knockback: number;
    parryable: boolean;
    dodgeOnly: boolean;
    swing: SwingDirection;
    forcesStagger: boolean;
    nonLethalTo: CombatantRank | null;
}

export interface ICancelWindow extends IMoveWindow {
    into: readonly MoveTag[];
}

interface ITrackingWindow extends IMoveWindow {
    turnRate: number;
}

export interface ILeap {
    apexRise: number;
}

export interface ILeapLaunch {
    riseSpeed: number;
    groundSpeed: number;
    airSeconds: number;
}

export interface IWarpWindow extends IMoveWindow {
    target?: "opponent";
    maxDistance: number;
    stopDistance: number;
}

export interface ILedgeWarp extends IMoveWindow {
    target: "ledge";
    runOn: { seconds: number; maximum: number };
}

interface IAlongSurface {
    speed: number;
    press: number;
    release: IMotorLaunch;
    parksOnGround?: boolean;
}

interface ILandingBand {
    maxDrop: number;
    move: string;
    movingMove: string | null;
}

export interface ILandingImpact {
    profile: ImpactProfileName;
    fullDrop: number;
    maxScale: number;
}

export interface IMomentum {
    deceleration: number;
    poseReach?: number;
    carryScale?: number;
    minimumSpeed?: number;
    facesTravel?: boolean;
}

export interface ISlowMotionProfile {
    scale: number;
    seconds: number;
    rampInSeconds: number;
    rampOutSeconds: number;
}

export type AttackWarningDanger = "parryable" | "dodgeOnly";
export type ProjectileKind = "bolt" | "blast";

export interface IProjectileLaunch {
    at: number;
    kind: ProjectileKind;
    socket: string;
}

export interface IMoveDefinition {
    id: string;
    cues?: readonly IMoveCue[];
    clip: string;
    clipWindow?: IMoveWindow;
    tags: readonly MoveTag[];
    playbackRate: number;
    fadeSeconds: number;
    staminaCost: number;
    focusGain: number;
    spendsFocus: boolean;
    rootMotionScale: number;
    hits: readonly IHitWindow[];
    cancels: readonly ICancelWindow[];
    invulnerable?: IMoveWindow;
    armor?: IMoveWindow;
    parrySeconds?: number;
    tracking?: ITrackingWindow;
    warp?: IWarpWindow | ILedgeWarp;
    leap?: ILeap;
    hold?: { at: number; while: HoldCondition };
    counterAt?: number;
    yieldsToMovement?: boolean;
    next?: IntentTable;
    followedBy?: string;
    blockedInto?: string;
    momentum?: IMomentum;
    motion: MoveMotion;
    requires?: MoveGround;
    onContact?: Partial<Record<ContactKind, string>>;
    loop?: boolean;
    durationSeconds?: number;
    minimumWindupSeconds?: number;
    launch?: IMotorLaunch;
    gravityScale?: number;
    projectile?: IProjectileLaunch;
    procedural?: { grip?: IMoveWindow; tilt?: IMoveWindow; landing?: ILandingImpact };
    alongSurface?: IAlongSurface;
    prompt?: string;
    mountAt?: { fraction: number; target: WeaponMount };
}

export interface IReactionClips {
    flinch: readonly string[];
    knockback: readonly string[];
    knockdown: readonly string[];
    stagger: string;
    parried: ParriedReactions;
    finisherDeath: string;
    deaths: readonly string[];
}

export interface IMoveSet {
    moves: Readonly<Record<string, IMoveDefinition>>;
    entry: IntentTable;
    contextEntry?: Partial<Record<MoveContext, IntentTable>>;
    sideDodgeEntry?: Record<DodgeSide, string>;
    air?: { airborne: string; landings: readonly ILandingBand[] };
    arrival?: string;
    stanceEntry?: Record<Stance, string>;
    reactions: IReactionClips;
}

export interface ICapsule {
    readonly start: Vector3;
    readonly end: Vector3;
    radius: number;
}

export interface IHitPayload {
    attacker: ICombatant;
    moveId: string;
    damage: number;
    poiseDamage: number;
    impact: ImpactTier;
    knockback: number;
    parryable: boolean;
    dodgeOnly: boolean;
    ranged: boolean;
    swing: SwingDirection;
    forcesStagger: boolean;
    nonLethalTo: CombatantRank | null;
    origin: Vector3;
}

interface IHitOutcomeBase {
    reaction: ReactionTier;
    damageDealt: number;
}

interface IParriedOutcome extends IHitOutcomeBase {
    kind: "parried";
    parry: IParryResult;
}

interface IUnparriedOutcome extends IHitOutcomeBase {
    kind: Exclude<HitOutcomeKind, "parried">;
}

export type IHitOutcome = IParriedOutcome | IUnparriedOutcome;

export interface IAttackThreat {
    moveSerial: number;
    secondsUntilHit: number;
    parryable: boolean;
    dodgeOnly: boolean;
    impact: ImpactTier;
}

export interface IAttackThreatSource {
    readonly attackThreat: IAttackThreat | null;
    readonly currentTarget: ICombatant | null;
}

export interface ICombatant {
    readonly id: string;
    readonly team: Team;
    readonly sceneObject: Object3D;
    readonly position: Vector3;
    readonly feetElevation: number;
    readonly isGrounded: boolean;
    readonly bodyRadius: number;
    readonly standingHeight: number;
    readonly isDead: boolean;
    readonly isInFinisher: boolean;
    readonly isStaggered: boolean;
    readonly isReeling: boolean;
    readonly isAttacking: boolean;
    readonly healthFraction: number;
    readonly awareness: AwarenessState;
    readonly victimRig: VictimRig;
    readonly hurtboxes: readonly ICapsule[];
    readonly boundingRadius: number;
    receiveHit(payload: IHitPayload): IHitOutcome;
}

export interface IFinisherDefinition {
    id: string;
    kind: FinisherKind;
    attackerClip: string;
    finisherVictimClip: string | null;
    distance: number;
    bearing: number;
    relativeYaw: number;
    killAt: number;
    impactAt?: readonly number[];
    victimDeath?: string;
    blendInSeconds?: number;
    isSilent?: boolean;
}

export interface IBoss {
    readonly id: string;
    readonly archetype: IEnemyArchetype;
}

export type Handedness = "right" | "left";

export interface IHandRig {
    hand: Object3D;
    indexBase: Object3D;
    middleBase: Object3D;
    ringBase: Object3D;
    pinkyBase: Object3D | null;
    thumbBase: Object3D;
}

export type WeaponMount = "hand" | "carry";

export interface IWeaponCarry {
    bone: string;
    position: Vector3Tuple;
    rotationDegrees: Vector3Tuple;
}

export interface ICarryRig {
    bone: Object3D;
}

export interface IWeaponSpec {
    id: string;
    modelPath: string;
    gripHand: Handedness;
    handleCentreFraction: number;
    gripRoll: number;
    worldLength: number;
    guardFraction: number;
    damage: number;
    carry?: IWeaponCarry;
}

export interface IMeleeWeaponSpec extends IWeaponSpec {
    kind: "melee";
    bladeRadius: number;
    trailColor: string;
}

export type WeaponDefinition = IMeleeWeaponSpec;

export interface ILookProfile {
    restSeconds: readonly [number, number];
    glanceSeconds: readonly [number, number];
    maxTurn: number;
}

export interface IEnemyArchetype {
    label: string;
    modelPath: string;
    height: number;
    radius: number;
    victimRig: VictimRig;
    vitals: IVitalsSpec;
    attackPower: number;
    tactics: ICombatTactics;
    attacks: readonly IEnemyAttack[];
    weapon: WeaponDefinition | null;
    moveSet: IMoveSet;
    counterAttackMove: string;
    patrolSpeed: number;
    combatSpeed: number;
    wanderRadius: number;
    look: ILookProfile;
    counterKillable: boolean;
    alwaysAware: boolean;
    rank: CombatantRank;
}

export interface IClipMarks {
    marks: Readonly<Record<string, number>>;
    grip: IMoveWindow | null;
}

export interface IProjectileSpec extends Pick<
    IHitWindow,
    "damageScale" | "poiseDamage" | "impact" | "knockback" | "parryable" | "dodgeOnly"
> {
    speed: number;
    radius: number;
    color: string;
}

export interface IVitalsSpec {
    maxHealth: number;
    maxPoise: number;
    maxStamina: number;
    maxFocus: number;
    poiseRegenDelay: number;
    poiseRegenRate: number;
    staminaRegenDelay: number;
    staminaRegenRate: number;
    staggerSeconds: number;
}

export interface IEnemyAttack {
    id: string;
    openingMove: string;
    range: readonly [number, number];
    weight: number;
    cooldownSeconds: number;
    tokenCost: number;
    chain: readonly string[];
    continueChance: number;
}

export interface IDefenseTactics {
    reactionSeconds: number;
    parryChance: number;
    evadeChance: number;
}

export interface IWanderTuning {
    arriveDistance: number;
    pauseSeconds: readonly [number, number];
    maxWalkSeconds: number;
    distanceFraction: readonly [number, number];
}

interface ICombatTactics extends IDefenseTactics {
    preferredRange: number;
    retreatRange: number;
    frenzyBelowHealth: number;
    frenzyCooldownScale: number;
}

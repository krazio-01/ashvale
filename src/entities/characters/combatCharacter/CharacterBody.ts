import { MeshDepthMaterial, Vector3, Mesh, SkinnedMesh } from "three";
import type { Object3D, Skeleton, Vector3Tuple } from "three";
import type {
    Team,
    CombatantRank,
    VictimRig,
    ICapsule,
    IMoveSet,
    ICombatant,
    DodgeSide,
    IAttackThreat,
    AwarenessState,
    Stance,
    IMoveDefinition,
    Handedness,
    IHitPayload,
    IHitOutcome,
    HitShape,
    ReactionTier,
    IParryResult,
    SwingDirection,
    IVitalsSpec,
} from "@/types/combat";
import { HideableGroup } from "@/lib/meshes";
import { Vitals } from "@/systems/combat/Vitals";
import { MoveStateMachine } from "@/systems/combat/actions/MoveStateMachine";
import type { IMoveStateInput } from "@/systems/combat/actions/MoveStateMachine";
import type { IWorldContext, ISkinnedModel } from "@/types/world";
import { CharacterMotor } from "@/systems/combat/CharacterMotor";
import { CharacterAnimator } from "@/entities/characters/CharacterAnimator";
import type {
    LocomotionDefinition,
    IFreeLocomotion,
    IStrafeLocomotion,
    IOneShotOptions,
} from "@/entities/characters/CharacterAnimator";
import { ProceduralRig } from "@/entities/characters/ProceduralRig";
import { MaterialOverride, EffectSet } from "@/systems/effects/Effects";
import { MoveKinematics } from "@/entities/characters/MoveKinematics";
import { HitReception } from "@/entities/characters/HitReception";
import { AttackExecutor } from "@/systems/combat/hit/AttackExecutor";
import type { Weapon } from "@/entities/weapons/Weapon";
import type { ICombatEventMap } from "@/events/CombatEvents";
import { clone as cloneSkinnedModel } from "three/examples/jsm/utils/SkeletonUtils.js";
import { worldTierOf } from "@/store/settingsSlice";
import { store } from "@/store/store";
import { isStrikeMove } from "@/systems/combat/actions/MoveTimeline";
import { PARRY } from "@/constants/combat";
import type { IMotorSpec } from "@/types/physics";
import type { EffectIdOfKind } from "@/constants/effects";

interface ICombatCharacterConfig {
    id: string;
    team: Team;
    rank: CombatantRank;
    context: IWorldContext;
    model: ISkinnedModel;
    motor: IMotorSpec;
    vitals: IVitalsSpec;
    moveSet: IMoveSet;
    freeLocomotion: IFreeLocomotion;
    strafeLocomotion: IStrafeLocomotion;
    sheathedLocomotion?: IFreeLocomotion;
    victimRig: VictimRig;
    turnSmoothing: number;
    modelYawOffset: number;
    spawnPosition: Vector3Tuple;
    spawnYaw: number;
    hitEffect: EffectIdOfKind<"materialFlash"> | null;
    reactionLockout?: Partial<Record<ReactionTier, number>>;
    ignoredReactions?: readonly ReactionTier[];
    reactionDodgeCancelSeconds?: number;
}

export abstract class CharacterBody {
    private static readonly skinnedShadowDepth = new MeshDepthMaterial();

    abstract receiveHit(payload: IHitPayload): IHitOutcome;
    abstract sampleHitShape(shape: HitShape, segment: ICapsule): boolean;
    abstract onHitConfirmed(
        defender: ICombatant,
        outcome: IHitOutcome,
        move: IMoveDefinition
    ): void;
    abstract onAttackParried(
        defender: ICombatant,
        parry: IParryResult,
        swing: SwingDirection
    ): void;
    protected abstract updateHurtbox(position: Vector3): void;

    readonly id: string;
    readonly team: Team;
    readonly rank: CombatantRank;
    readonly victimRig: VictimRig;
    readonly sceneObject = new HideableGroup();
    readonly vitals: Vitals;
    readonly moveStateMachine: MoveStateMachine;
    readonly hurtboxes: readonly ICapsule[];
    readonly boundingRadius: number;

    protected readonly context: IWorldContext;
    protected readonly motor: CharacterMotor;
    protected readonly animator: CharacterAnimator;
    protected readonly moveCueTimers: number[] = [];
    protected readonly travel = new Vector3();
    protected travelSpeed = 0;
    protected lastTravelX = Number.NaN;
    protected lastTravelZ = Number.NaN;
    protected readonly proceduralRig: ProceduralRig;
    protected readonly modelInstance: Object3D;
    protected readonly renderMeshes: readonly Mesh[];
    protected readonly materialOverride: MaterialOverride;
    protected readonly moveSet: IMoveSet;
    protected readonly desiredVelocity = new Vector3();
    protected readonly kinematics: MoveKinematics;
    protected readonly hitReception: HitReception;
    protected readonly attackExecutor: AttackExecutor;
    protected weapon: Weapon | null = null;
    protected target: ICombatant | null = null;
    protected facingYaw: number;
    protected facesTarget = false;
    protected isSprinting = false;
    protected isLockedTargetFar = false;
    protected isRunnableWallInReach = false;

    protected isAbovePlungeHeight = false;
    protected heavyHeld = false;
    protected hasDirectionalInput = false;
    protected dodgeSide: DodgeSide | null = null;
    protected locomotionOverride: LocomotionDefinition | null = null;

    protected readonly hurtbox: ICapsule;
    protected readonly parryCapsule: ICapsule;
    protected readonly bodyHeight: number;
    protected readonly hurtboxHalfSpan: number;
    protected readonly turnSmoothing: number;
    protected readonly freeLocomotion: IFreeLocomotion;
    protected readonly strafeLocomotion: IStrafeLocomotion;
    protected readonly sheathedLocomotion: IFreeLocomotion | null;
    protected readonly hitFlash;
    protected readonly grassSource: number;
    protected readonly skeletons: Skeleton[] = [];
    private readonly bonesByName = new Map<string, Object3D | null>();
    protected readonly moveStateInput: IMoveStateInput;
    private readonly reusableAttackThreat: IAttackThreat = {
        moveSerial: 0,
        secondsUntilHit: 0,
        parryable: false,
        dodgeOnly: false,
        impact: "light",
    };
    protected readonly attackWarningEvent: ICombatEventMap["attackWarning"] = {
        combatant: this,
        moveId: "",
        danger: "parryable",
        shape: { kind: "weapon" },
    };
    protected readonly projectileSocketShape: { kind: "socket"; bone: string; radius: number } = {
        kind: "socket",
        bone: "",
        radius: 0,
    };
    protected previousFacingYaw: number;
    protected deathClip: string | null = null;
    protected deathClipTime = 0;
    protected deathElapsed = 0;
    protected deathHoldSeconds = 0;
    protected diedFalling = false;
    protected finisherClip: string | null = null;
    protected finisherClipTime = 0;
    protected readonly movePlayback: IOneShotOptions = {
        fadeSeconds: 0,
        loop: false,
        timeSetByCaller: true,
        playbackRate: 1,
    };
    protected isDisposed = false;

    protected constructor(config: ICombatCharacterConfig) {
        this.id = config.id;
        this.team = config.team;
        this.rank = config.rank;
        this.victimRig = config.victimRig;
        this.context = config.context;
        this.moveSet = config.moveSet;
        this.bodyHeight = config.motor.height;
        this.hurtboxHalfSpan = Math.max(config.motor.height / 2 - config.motor.radius, 0);
        this.turnSmoothing = config.turnSmoothing;
        this.freeLocomotion = config.freeLocomotion;
        this.strafeLocomotion = config.strafeLocomotion;
        this.sheathedLocomotion = config.sheathedLocomotion ?? null;
        this.facingYaw = config.spawnYaw;
        this.previousFacingYaw = config.spawnYaw;

        const [x, y, z] = config.spawnPosition;
        this.sceneObject.position.set(x, y, z);
        this.sceneObject.rotation.y = config.spawnYaw;

        this.modelInstance = cloneSkinnedModel(config.model.scene);
        this.modelInstance.scale.setScalar(config.motor.height / config.model.height);
        this.modelInstance.position.y = -config.motor.height / 2;
        this.modelInstance.rotation.y = config.modelYawOffset;
        this.sceneObject.add(this.modelInstance);

        this.renderMeshes = this.collectRenderMeshes();
        this.materialOverride = new MaterialOverride(this.renderMeshes);
        this.grassSource = config.context.effects.grassTrail.claimSources();
        this.hitFlash = config.hitEffect
            ? new EffectSet([config.hitEffect], {
                  meshes: this.renderMeshes,
                  materialOverride: this.materialOverride,
                  materialLibrary: config.context.materialLibrary,
              }).get(config.hitEffect)
            : null;
        this.animator = new CharacterAnimator(
            this.modelInstance,
            config.model.animations,
            config.model.rootMotion
        );
        this.animator.setLocomotion(config.freeLocomotion);

        this.motor = new CharacterMotor(
            config.context.physicsWorld,
            config.motor,
            config.spawnPosition
        );
        this.proceduralRig = new ProceduralRig(
            this.modelInstance,
            this.sceneObject,
            this.motor,
            worldTierOf(store.getState().settings.values).clothStepStride
        );
        this.vitals = new Vitals(config.vitals);
        this.moveStateMachine = new MoveStateMachine(config.moveSet, (clip) =>
            this.animator.durationOf(clip)
        );
        this.kinematics = new MoveKinematics(
            this.motor,
            this.animator,
            this.moveStateMachine,
            this
        );
        this.hitReception = new HitReception(config, this.moveStateMachine, this.animator);
        this.moveStateInput = this.createMoveStateInput();
        this.attackExecutor = new AttackExecutor(this, config.context);

        this.hurtbox = { start: new Vector3(), end: new Vector3(), radius: config.motor.radius };
        this.parryCapsule = { start: new Vector3(), end: new Vector3(), radius: 0 };
        this.hurtboxes = [this.hurtbox, this.parryCapsule];
        this.boundingRadius = config.motor.height / 2 + config.motor.radius;
        this.updateHurtbox(this.sceneObject.position);

        config.context.combatRegistry.register(this);
    }

    private collectRenderMeshes(): Mesh[] {
        const meshes: Mesh[] = [];
        this.modelInstance.traverse((object) => {
            if (!(object instanceof Mesh)) return;
            meshes.push(object);
            if (!(object instanceof SkinnedMesh)) return;
            object.customDepthMaterial = CharacterBody.skinnedShadowDepth;
            const own = object.skeleton;
            for (let index = this.skeletons.length - 1; index >= 0; index--) {
                const candidate = this.skeletons[index];
                if (!CharacterBody.sameBindPose(candidate, own)) continue;
                object.skeleton = candidate;
                return;
            }
            this.skeletons.push(own);
        });
        return meshes;
    }

    private static sameBindPose(candidate: Skeleton, own: Skeleton): boolean {
        if (candidate === own) return true;
        const bones = candidate.bones;
        const ownBones = own.bones;
        if (bones.length !== ownBones.length) return false;
        for (let index = 0; index < bones.length; index++)
            if (bones[index] !== ownBones[index]) return false;
        const inverses = candidate.boneInverses;
        const ownInverses = own.boneInverses;
        if (inverses === ownInverses) return true;
        if (inverses.length !== ownInverses.length) return false;
        for (let index = 0; index < inverses.length; index++)
            if (!inverses[index].equals(ownInverses[index])) return false;
        return true;
    }

    private createMoveStateInput(): IMoveStateInput {
        return {
            deltaSeconds: 0,
            realDeltaSeconds: 0,
            heavyHeld: false,
            contexts: {
                ledge: false,
                runnableWall: false,
                plunge: false,
                air: false,
                sprint: false,
                lockedFar: false,
            },
            hasDirectionalInput: false,
            dodgeSide: null,
            isGrounded: true,
            isRecentlyGrounded: true,
            contact: "none",
            touchesGround: false,
            isBlockedAhead: false,
            drop: 0,
            stance: "drawn",
            spendStamina: (cost) => this.vitals.trySpendStamina(cost),
        };
    }

    abstract get attackPower(): number;

    get feetElevation(): number {
        return this.motor.feetElevation;
    }

    get isDead(): boolean {
        return this.vitals.isDead;
    }

    get isStaggered(): boolean {
        return this.moveStateMachine.state === "staggered";
    }

    get isReeling(): boolean {
        return (
            this.moveStateMachine.state === "reaction" ||
            this.moveStateMachine.state === "staggered"
        );
    }

    get isAttacking(): boolean {
        const move = this.moveStateMachine.activeMove;
        return move !== null && isStrikeMove(move);
    }

    get healthFraction(): number {
        return this.vitals.healthFraction;
    }

    get awareness(): AwarenessState {
        return "alert";
    }

    get yaw(): number {
        return this.sceneObject.rotation.y;
    }

    get bodyRadius(): number {
        return this.hurtbox.radius;
    }

    get standingHeight(): number {
        return this.bodyHeight;
    }

    get position(): Vector3 {
        return this.motor.position;
    }

    get isGrounded(): boolean {
        return this.motor.isGrounded;
    }

    get contact(): CharacterMotor["contact"] {
        return this.motor.contact;
    }

    get velocity(): Readonly<Vector3> {
        return this.motor.velocity;
    }

    get isInFinisher(): boolean {
        return this.moveStateMachine.state === "finisher";
    }

    get activeMoveId(): string | null {
        return this.moveStateMachine.activeMove?.id ?? null;
    }

    protected get isJumping(): boolean {
        return this.moveStateMachine.output.isJumping;
    }

    protected get canTurnFreely(): boolean {
        return this.moveStateMachine.output.allowsLocomotion || this.isJumping;
    }

    get currentTarget(): ICombatant | null {
        return this.target;
    }

    protected get liveTarget(): ICombatant | null {
        const target = this.target;
        return target && !target.isDead ? target : null;
    }

    get attackThreat(): IAttackThreat | null {
        return this.moveStateMachine.attackThreat(this.reusableAttackThreat);
    }

    get disposed(): boolean {
        return this.isDisposed;
    }

    get displayName(): string {
        return this.id;
    }

    get canBeCounterKilled(): boolean {
        return false;
    }

    get stance(): Stance {
        return this.weapon && this.weapon.mounted !== "hand" ? "sheathed" : "drawn";
    }

    get stealthVisibility(): number {
        return 1;
    }

    protected abstract decideActions(deltaSeconds: number): void;

    protected onMoveStarted(_move: IMoveDefinition): void {}

    protected updateDrawFade(_deltaSeconds: number): boolean {
        return true;
    }

    protected weaponHand(): Handedness {
        return this.weapon?.spec.gripHand ?? "right";
    }

    protected onDamaged(_payload: IHitPayload, _reaction: ReactionTier): void {}

    protected resolveParry(_elapsedSeconds: number): IParryResult {
        return PARRY.enemyParryResult;
    }

    protected onParrySucceeded(
        _attacker: ICombatant,
        _parry: IParryResult,
        _swing: SwingDirection
    ): void {}

    protected onKilled(_killer: ICombatant | null): void {}

    protected onDeadTick(_elapsed: number, _holdSeconds: number): void {}

    protected tickFinisher(_deltaSeconds: number): void {}

    protected boneNamed(name: string): Object3D | null {
        const cached = this.bonesByName.get(name);
        if (cached !== undefined) return cached;

        const bone = this.modelInstance.getObjectByName(name) ?? null;
        this.bonesByName.set(name, bone);
        return bone;
    }
}

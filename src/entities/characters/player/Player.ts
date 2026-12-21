import { Vector3 } from "three";
import type { Camera, Vector3Tuple } from "three";
import { PHYSICS } from "@/constants/physics";
import type { ICapsuleSource, IMotorSpec } from "@/types/physics";
import { CombatCharacter } from "@/entities/characters/combatCharacter/CombatCharacter";
import {
    finisherKindFor,
    isBehind,
    selectFinisher,
} from "@/systems/combat/finishers/FinisherSelector";
import { FINISHERS } from "@/systems/combat/finishers/finishers";
import {
    finisherCentreDistance,
    FinisherSequence,
    FinisherWindows,
} from "@/systems/combat/finishers/FinisherSequence";
import {
    PLAYER_CROUCH_LOCOMOTION,
    PLAYER_FREE_LOCOMOTION,
    PLAYER_SHEATHED_FREE_LOCOMOTION,
    PLAYER_STRAFE_LOCOMOTION,
} from "@/entities/characters/locomotion";
import {
    PLAYER_STARTING_WEAPON,
    CAMERA,
    PLAYER,
    PLAYER_REACTIONS,
    PLAYER_VITALS,
    STAMINA,
    CAMERA_SHAKE,
    CHARGE_SHAKE,
    KILL_CAMERA,
    DODGE,
    PLAYER_MOTOR_TUNING,
    PLAYER_MOVEMENT,
} from "@/constants/player";
import { PLAYER_ASSETS } from "@/constants/characters";
import {
    COMBAT_TIMING,
    BODY_CONTACT,
    COMBAT_MOVEMENT,
    FINISHER_RULES,
    PARRY,
    SLOW_MOTION,
    TARGETING,
} from "@/constants/combat";
import { SIGHT } from "@/constants/enemies";
import {
    PARRY_DEFLECTS,
    PLAYER_MOVE_IDS,
    PLAYER_MOVES,
} from "@/systems/combat/moveSets/playerMoves";
import { cycleTarget, selectTarget } from "@/systems/combat/TargetSelector";
import { Footsteps } from "@/entities/characters/player/Footsteps";
import type { FootstepGait } from "@/entities/characters/player/Footsteps";
import { chooseKillCamShot, PlayerCamera } from "@/entities/characters/player/PlayerCamera";
import { PlayerInput } from "@/entities/characters/player/PlayerInput";
import { CombatRegistry } from "@/systems/combat/CombatRegistry";
import { vitalsSpecAfter } from "@/systems/combat/Vitals";
import type { IPlayerCommands } from "@/entities/characters/player/PlayerInput";
import { store } from "@/store/store";
import type { IHudSlice } from "@/types/ui";
import {
    emptyArray,
    shortestAngleBetween,
    horizontalDirection,
    horizontalDistance,
    horizontalDistanceSquared,
    yawTowards,
    yawFromDirection,
    forwardFromYaw,
    leapLaunch,
    leapTravel,
} from "@/lib/helpers";
import type {
    FinisherKind,
    ICombatant,
    IFinisherDefinition,
    ILeapLaunch,
    IMoveDefinition,
    IParryResult,
    SwingDirection,
} from "@/types/combat";
import type { IEffectCueSpec } from "@/types/effects";
import type { IWorldContext } from "@/types/world";
import { ERRORS, HUD_TEXT } from "@/constants/strings";
import { metresToUnits, GRAVITY_MAGNITUDE } from "@/constants/world";
import { EFFECT_CUES } from "@/constants/effects";

export class Player extends CombatCharacter implements ICapsuleSource {
    private static readonly PLAYER_MOTOR: IMotorSpec = {
        height: PLAYER.height,
        radius: PLAYER.radius,
        ...PLAYER_MOTOR_TUNING,
        pushesDynamicBodies: true,
    };

    private static clearHudTarget(hud: IHudSlice): void {
        hud.setTarget(false, "", 0, 0);
    }

    private static readonly cameraForward = new Vector3();

    private static readonly cameraRight = new Vector3();

    private static readonly moveDirection = new Vector3();

    private static readonly killCamFocus = new Vector3();

    private static readonly approachDirection = new Vector3();

    private static readonly facingForward = new Vector3();

    private static readonly mouseDelta = { x: 0, y: 0 };

    private static readonly opponents: ICombatant[] = [];

    private static readonly takedownOpponents: ICombatant[] = [];

    private static readonly nearbyOpponents: ICombatant[] = [];

    private static readonly LOCK_BREAK_RANGE_SQUARED = TARGETING.lockBreakRange ** 2;

    private static readonly GAP_CLOSE_DISTANCE_SQUARED = TARGETING.gapCloseMinDistance ** 2;

    private static readonly AIR_TAKEDOWN_RADIUS = FINISHER_RULES.airTakedownReach * Math.SQRT2;

    private static readonly leapOrigin = new Vector3();

    private static readonly leapDirection = new Vector3();

    private static readonly leapStep = new Vector3();

    private static readonly leapStart = new Vector3();

    private static readonly scratchLeap: ILeapLaunch = {
        riseSpeed: 0,
        groundSpeed: 0,
        airSeconds: 0,
    };

    private readonly input = new PlayerInput();
    private readonly followCamera: PlayerCamera;
    private readonly finisherSequence: FinisherSequence;
    private readonly footsteps: Footsteps;
    private readonly spawnPoint = new Vector3();
    private spawnYaw: number;
    private readonly safeGround = new Vector3();
    private safeGroundYaw: number;
    private readonly unsubscribers: (() => void)[] = [];
    private lockTarget: ICombatant | null = null;
    private finisherCandidate: CombatCharacter | null = null;
    private finisherCandidateKind: FinisherKind | null = null;
    private readonly finisherWindows = new FinisherWindows();
    private lastFinisherId: string | null = null;
    private counterKillTarget: ICombatant | null = null;
    private deflectMoveSerial = 0;
    private dodgeYaw = 0;
    private isCrouching = false;
    private isSprintGranted = false;
    private isWinded = false;
    private previousChargeLevel = 0;

    constructor(
        context: IWorldContext,
        camera: Camera,
        spawnPosition: Vector3Tuple,
        spawnYaw: number,
        chapterCrossings: number
    ) {
        const model = context.assetLibrary.getSkinnedModel(PLAYER_ASSETS.modelPath);
        if (!model)
            throw new Error(ERRORS.assetNotLoaded("character model", PLAYER_ASSETS.modelPath));

        super({
            id: "player",
            team: "player",
            rank: "ordinary",
            context,
            model,
            motor: Player.PLAYER_MOTOR,
            vitals: vitalsSpecAfter(PLAYER_VITALS, chapterCrossings),
            moveSet: PLAYER_MOVES,
            freeLocomotion: PLAYER_FREE_LOCOMOTION,
            strafeLocomotion: PLAYER_STRAFE_LOCOMOTION,
            sheathedLocomotion: PLAYER_SHEATHED_FREE_LOCOMOTION,
            victimRig: "humanoid",
            turnSmoothing: PLAYER.turnSmoothing,
            modelYawOffset: PLAYER_ASSETS.modelYawOffset,
            spawnPosition,
            spawnYaw,
            hitEffect: null,
            reactionLockout: PLAYER_REACTIONS.inputLockSeconds,
            ignoredReactions: PLAYER_REACTIONS.ignored,
            reactionDodgeCancelSeconds: PLAYER_REACTIONS.dodgeCancelSeconds,
        });

        this.spawnPoint.fromArray(spawnPosition);
        this.spawnYaw = spawnYaw;
        this.safeGround.copy(this.spawnPoint);
        this.safeGroundYaw = spawnYaw;
        this.equipWeapon(PLAYER_STARTING_WEAPON);
        this.proceduralRig.attachCapsule(PHYSICS.capsuleSlots.carriedWeapon, this);
        this.followCamera = new PlayerCamera(camera, context.physicsWorld, spawnYaw + Math.PI);
        this.finisherSequence = new FinisherSequence(context);
        this.footsteps = new Footsteps(context.events, this.modelInstance, (strength, point) =>
            this.emitCue("footstep", strength, point)
        );
        this.subscribeToCombatEvents();
        this.publishVitals();
        store.getState().hud.setHudValue("isPlayerAlive", true);
    }

    get attackPower(): number {
        return this.weapon?.spec.damage ?? PLAYER.unarmedDamage;
    }

    get stealthVisibility(): number {
        return this.isCrouching ? SIGHT.crouchedVisibility : 1;
    }

    worldCapsule(start: Vector3, end: Vector3): number | null {
        return this.weapon?.mounted === "carry" ? this.weapon.worldCapsule(start, end) : null;
    }

    update(deltaSeconds: number, interpolationAlpha: number): void {
        this.context.combatRegistry.beginFrame(this.position);
        this.applyMouseLook();
        super.update(deltaSeconds, interpolationAlpha);
        this.trackKillCam();
        this.shakeCameraWhileCharging();

        const position = this.sceneObject.position;
        this.followCamera.follow(
            deltaSeconds,
            position.x,
            position.y,
            position.z,
            this.isSprinting
        );
    }

    dispose(): void {
        this.finisherSequence.abort();
        for (const unsubscribe of this.unsubscribers) unsubscribe();
        this.input.dispose();
        const hud = store.getState().hud;
        hud.offerPrompt("finisher", null);
        hud.offerPrompt("jump", null);
        hud.setHudValue("isFadedOut", false);
        Player.clearHudTarget(hud);
        super.dispose();
    }

    override fixedUpdate(fixedTimestep: number): void {
        super.fixedUpdate(fixedTimestep);
        this.rememberSafeGround();
        store
            .getState()
            .hud.offerPrompt("jump", this.moveStateMachine.preview("jump")?.prompt ?? null);
        if (this.motor.isCollidable) this.probeTraversalContacts();
    }

    private rememberSafeGround(): void {
        if (
            !this.motor.isGrounded ||
            this.isDead ||
            !this.context.hazards.isClear(this.position, PLAYER.safeGroundClearance)
        )
            return;
        this.safeGround.copy(this.position);
        this.safeGroundYaw = this.facingYaw;
    }

    private probeTraversalContacts(): void {
        const { mantle, wallKeepReach } = PLAYER_MOVEMENT;
        const probe = this.motor.isGrounded ? mantle.ground : mantle.air;
        this.motor.keepWallContact(wallKeepReach);
        for (const turn of probe.turns) {
            forwardFromYaw(this.facingYaw + turn, Player.facingForward);
            if (this.motor.probeLedge(Player.facingForward.x, Player.facingForward.z, probe)) break;
        }
        this.isRunnableWallInReach =
            this.isSprinting && this.motor.probeRunnableWall(PLAYER_MOVEMENT.wallRun.probe);
        const { plungeFrom } = PLAYER_MOVEMENT.landing;
        this.isAbovePlungeHeight =
            !this.motor.isGrounded && this.motor.verticalClearance(plungeFrom, -1) >= plungeFrom;
    }

    protected decideActions(deltaSeconds: number): void {
        const commands = this.input.read();
        if (!this.moveStateMachine.activeMove) this.finisherWindows.tick(deltaSeconds);
        if (commands.finisher) this.finisherWindows.press();
        if (commands.interact) this.context.events.emit("interactRequested", { actor: this });

        this.computeCameraBasis();
        this.updateLock(commands);
        this.computeMovement(commands, deltaSeconds);
        this.handleCrouchPress(commands.crouchPressed);
        if (commands.jump) this.moveStateMachine.queue("jump");
        this.footsteps.tick(deltaSeconds, this.footstepGait(), this.feetElevation);
        this.context.effects.grassTrail.follow(this.position.x, this.position.z);
        this.updateFinisherPrompt();
        this.queueCombatActions(commands);
        this.tryCounterKillAfterDeflect();
        this.publishVitals();
    }

    private handleCrouchPress(pressed: boolean): void {
        if (!pressed) return;

        if (this.isSprinting) {
            if (this.kinematics.isLowObstacleAhead(PLAYER.slidePoseReach, this.facingYaw)) return;
            this.dodgeYaw = this.facingYaw;
            this.moveStateMachine.queue("slide");
        } else if (this.moveStateMachine.state === "locomotion")
            this.isCrouching = !this.isCrouching;
    }

    protected onMoveStarted(move: IMoveDefinition): void {
        if (move.tags.includes("dodge")) this.faceImmediately(this.dodgeYaw);
    }

    protected resolveParry(elapsedSeconds: number): IParryResult {
        return PARRY.tiers[elapsedSeconds <= PARRY.perfectSeconds ? "perfect" : "parry"];
    }

    protected onParrySucceeded(
        attacker: ICombatant,
        parry: IParryResult,
        swing: SwingDirection
    ): void {
        const parryFeedback = PARRY.tiers[parry.tier];
        this.context.timeDilation.hitstop(this, parryFeedback.hitstopFrames);
        this.context.timeDilation.hitstop(attacker, parryFeedback.hitstopFrames);
        if (parryFeedback.slowMotion)
            this.context.timeDilation.requestSlowMotion(parryFeedback.slowMotion);
        this.followCamera.addShake(parryFeedback.shakeAmount);
        this.target = attacker;
        this.moveStateMachine.startMove(PARRY_DEFLECTS[parry.tier][swing].id, true);
        this.counterKillTarget = parry.tier === "perfect" ? attacker : null;
        this.deflectMoveSerial = this.moveStateMachine.currentMoveSerial;
    }

    private tryCounterKillAfterDeflect(): void {
        const target = this.counterKillTarget;
        if (!target) return;

        const output = this.moveStateMachine.output;
        if (output.moveSerial < this.deflectMoveSerial) return;
        if (output.moveSerial > this.deflectMoveSerial) {
            this.counterKillTarget = null;
            return;
        }
        const counterAt = output.move?.counterAt;
        if (counterAt === undefined || output.progress < counterAt) return;

        this.counterKillTarget = null;
        if (
            target instanceof CombatCharacter &&
            !target.vitals.isDead &&
            !target.isInFinisher &&
            target.canBeCounterKilled &&
            this.startFinisher(target, "counter")
        )
            return;
        this.moveStateMachine.startMove(PLAYER_MOVE_IDS.counter, true);
    }

    placeAt(position: Vector3, yaw: number): void {
        super.placeAt(position, yaw);
        this.followCamera.resetPivot();
    }

    moveSpawn(position: Vector3Tuple): void {
        this.spawnPoint.fromArray(position);
        this.safeGround.fromArray(position);
    }

    protected tickFinisher(deltaSeconds: number): void {
        this.input.discardPresses();
        this.publishVitals();
        if (!this.finisherSequence.tick(deltaSeconds)) return;

        if (this.finisherSequence.hasKilled) this.finisherWindows.openChainKillWindow();
    }

    protected onKilled(): void {
        this.finisherWindows.reset();
        this.lockTarget = null;
        this.followCamera.setLockPoint(null);
        this.followCamera.endKillCam();
        store.getState().hud.offerPrompt("finisher", null);
        store.getState().hud.setHudValue("isPlayerAlive", false);
        store.getState().hud.setHudValue("isFadedOut", this.diedFalling);
    }

    protected onDeadTick(elapsed: number, holdSeconds: number): void {
        this.input.discardPresses();
        const respawnDelay = this.diedFalling
            ? COMBAT_TIMING.fallRespawnDelaySeconds
            : COMBAT_TIMING.respawnDelaySeconds;
        if (elapsed < holdSeconds + respawnDelay) return;
        this.completeRespawn();
    }

    private completeRespawn(): void {
        this.vitals.restore();
        this.isCrouching = false;
        this.moveStateMachine.revive();
        this.motor.enableCollision();
        if (this.diedFalling) this.placeAt(this.safeGround, this.safeGroundYaw);
        else this.placeAt(this.spawnPoint, this.spawnYaw);
        this.emitCue("respawn", 1);
        this.diedFalling = false;
        this.animator.returnToLocomotion(COMBAT_TIMING.locomotionReturnFade);
        this.proceduralRig.freezePhysics(PHYSICS.restart.holdSeconds);
        this.publishVitals();
        store.getState().hud.setHudValue("isPlayerAlive", true);
        store.getState().hud.setHudValue("isFadedOut", false);
    }

    private subscribeToCombatEvents(): void {
        const events = this.context.events;

        this.unsubscribers.push(
            events.on("hitLanded", (event) => {
                if (event.attacker === this) {
                    this.followCamera.addShake(CAMERA_SHAKE.shakeByImpact[event.impact]);
                    if (event.impact !== "light") this.followCamera.punchFov();
                    if (event.impact === "finisher")
                        this.context.timeDilation.requestSlowMotion(SLOW_MOTION.finisherImpact);
                }
                if (event.defender === this)
                    this.followCamera.addShake(CAMERA_SHAKE.shakeByImpact[event.impact] * 1.3);
            }),
            events.on("finisherImpact", (event) => {
                if (event.attacker !== this) return;
                this.followCamera.addShake(CAMERA_SHAKE.shakeByImpact.finisher);
                this.followCamera.punchFov();
                this.context.timeDilation.requestSlowMotion(SLOW_MOTION.finisherImpact);
            }),
            events.on("finisherKill", (event) => {
                if (event.attacker === this)
                    this.followCamera.addShake(CAMERA_SHAKE.shakeByImpact.finisher);
            }),
            events.on("killed", (event) => {
                if (event.killer !== this) return;
                this.finisherWindows.openChainKillWindow();
            }),
            events.on("effectCue", ({ cue, point, strength }) => {
                const spec: IEffectCueSpec = EFFECT_CUES[cue];
                if (!spec.shake) return;
                const reach = metresToUnits(spec.shake.reachMetres);
                const distanceSquared = this.sceneObject.position.distanceToSquared(point);
                if (distanceSquared >= reach * reach) return;
                const falloff = 1 - Math.sqrt(distanceSquared) / reach;
                this.followCamera.addShake(spec.shake.amount * strength * falloff);
            }),
            events.on("shrineRested", ({ restPoint, restYaw }) => {
                this.spawnPoint.copy(restPoint);
                this.spawnYaw = restYaw;
                this.vitals.restore();
                this.publishVitals();
            })
        );
    }

    private applyMouseLook(): void {
        this.input.consumeMouseDelta(Player.mouseDelta);

        const { mouseSensitivity, invertY } = store.getState().settings.values;
        const sensitivity = CAMERA.mouseSensitivity * mouseSensitivity;
        const pitchDelta = invertY ? -Player.mouseDelta.y : Player.mouseDelta.y;
        this.followCamera.turnBy(Player.mouseDelta.x * sensitivity, pitchDelta * sensitivity);
    }

    private computeCameraBasis(): void {
        forwardFromYaw(this.followCamera.yaw, Player.cameraForward, -1);
        Player.cameraRight.set(-Player.cameraForward.z, 0, Player.cameraForward.x);
    }

    private computeMovement(commands: IPlayerCommands, deltaSeconds: number): void {
        Player.moveDirection
            .set(0, 0, 0)
            .addScaledVector(Player.cameraForward, commands.moveForward)
            .addScaledVector(Player.cameraRight, commands.moveRight);

        this.hasDirectionalInput = Player.moveDirection.lengthSq() > 0;
        if (this.hasDirectionalInput) Player.moveDirection.normalize();

        const stamina = this.vitals.stamina;
        if (stamina <= 0) this.isWinded = true;
        else if (stamina >= STAMINA.sprintResumeFraction * this.vitals.spec.maxStamina)
            this.isWinded = false;
        this.isSprintGranted =
            commands.wantsSprint &&
            this.hasDirectionalInput &&
            !this.isWinded &&
            (this.moveStateMachine.output.allowsLocomotion || this.isJumping) &&
            (this.motor.contact.movedFraction < BODY_CONTACT.stalledFraction ||
                this.vitals.drainStamina(STAMINA.sprintPerSecond * deltaSeconds));
        this.isSprinting =
            this.isSprintGranted &&
            !this.isCrouching &&
            (this.moveStateMachine.state === "locomotion" || this.isJumping);
        this.facesTarget = this.lockTarget !== null && !this.lockTarget.isDead && !this.isSprinting;
        if (this.facesTarget) this.target = this.lockTarget;
        this.isLockedTargetFar =
            this.facesTarget &&
            this.lockTarget !== null &&
            horizontalDistanceSquared(
                this.sceneObject.position,
                this.lockTarget.sceneObject.position
            ) > Player.GAP_CLOSE_DISTANCE_SQUARED;

        this.desiredVelocity.copy(Player.moveDirection).multiplyScalar(this.locomotionSpeed());
        this.locomotionOverride =
            this.isCrouching && !this.facesTarget ? PLAYER_CROUCH_LOCOMOTION : null;
        this.heavyHeld = commands.heavyAttackHeld;
    }

    private locomotionSpeed(): number {
        if (this.isSprintGranted && !this.isCrouching) return PLAYER.sprintSpeed;
        if (this.isSprintGranted) return PLAYER.crouchSprintSpeed;
        if (this.isCrouching) return PLAYER.crouchSpeed;
        return this.facesTarget ? PLAYER.strafeSpeed : PLAYER.walkSpeed;
    }

    private footstepGait(): FootstepGait {
        if (!this.motor.isGrounded || !this.hasDirectionalInput) return "still";
        if (this.isSprintGranted && !this.isCrouching) return "sprint";
        return this.isCrouching && !this.isSprintGranted ? "crouch" : "walk";
    }

    private updateLock(commands: IPlayerCommands): void {
        const current = this.lockTarget;

        if (current?.isDead) this.lockTarget = this.acquireLockTarget();
        else if (
            current &&
            horizontalDistanceSquared(this.sceneObject.position, current.sceneObject.position) >
                Player.LOCK_BREAK_RANGE_SQUARED
        )
            this.lockTarget = null;

        if (commands.toggleLock)
            this.lockTarget = this.lockTarget ? null : this.acquireLockTarget();

        if (commands.cycleLock !== 0 && this.lockTarget)
            this.lockTarget = cycleTarget(
                this.sceneObject.position,
                Player.cameraForward,
                this.lockTarget,
                this.opponentsWithin(TARGETING.lockRange, Player.opponents),
                commands.cycleLock > 0 ? 1 : -1,
                TARGETING.lockRange
            );

        this.followCamera.setLockPoint(
            this.lockTarget ? this.lockTarget.sceneObject.position : null
        );
    }

    private acquireLockTarget(): ICombatant | null {
        this.opponentsWithin(TARGETING.lockRange, Player.opponents);
        for (const minDot of TARGETING.lockConeDots) {
            const target = selectTarget(
                this.sceneObject.position,
                Player.cameraForward,
                Player.opponents,
                TARGETING.lockRange,
                minDot
            );
            if (target) return target;
        }
        return null;
    }

    private queueCombatActions(commands: IPlayerCommands): void {
        if (this.motor.isGrounded && this.finisherWindows.isRequested && this.tryFinisher()) return;

        if (commands.drawOrSheathe) this.moveStateMachine.queue("draw");

        if (commands.lightAttack) {
            if (
                this.motor.isGrounded &&
                this.finisherWindows.inChainKillWindow &&
                this.tryFinisher()
            )
                return;
            this.pickAttackTarget();
            this.moveStateMachine.queue("light");
        }

        if (commands.heavyAttack) {
            this.pickAttackTarget();
            this.moveStateMachine.queue("heavy");
        }

        if (commands.dodge) this.queueDodge();
        if (commands.parry) this.moveStateMachine.queue("parry");
    }

    private queueDodge(): void {
        this.dodgeYaw = this.facingYaw;
        this.dodgeSide = null;
        if (this.hasDirectionalInput) {
            const referenceYaw = this.facesTarget
                ? this.facingYaw
                : yawFromDirection(Player.cameraForward.x, Player.cameraForward.z);
            const inputOffset = shortestAngleBetween(
                referenceYaw,
                yawFromDirection(Player.moveDirection.x, Player.moveDirection.z)
            );
            const angle = Math.abs(inputOffset);
            const isSideways = angle >= DODGE.minSideAngle && angle <= DODGE.maxSideAngle;
            if (isSideways) {
                this.dodgeSide = inputOffset > 0 ? "left" : "right";
                this.dodgeYaw = referenceYaw;
            }
        }
        this.moveStateMachine.queue("dodge");
    }

    private pickAttackTarget(): void {
        if (this.lockTarget && !this.lockTarget.isDead) {
            this.target = this.lockTarget;
            return;
        }

        this.opponentsWithin(TARGETING.autoAimRange, Player.opponents);
        this.target = selectTarget(
            this.sceneObject.position,
            this.intentFacing(),
            Player.opponents,
            TARGETING.autoAimRange,
            TARGETING.autoAimMinFacingDot
        );
    }

    private updateFinisherPrompt(): void {
        this.finisherCandidate = null;
        this.finisherCandidateKind = null;

        const state = this.moveStateMachine.state;
        if (state === "locomotion" || state === "move") this.findFinisherCandidate();

        store
            .getState()
            .hud.offerPrompt(
                "finisher",
                this.finisherCandidateKind
                    ? HUD_TEXT.finisherPrompts[this.finisherCandidateKind]
                    : null
            );
    }

    private preferredFinisherTarget(position: Vector3, radius: number): ICombatant | null {
        const { lockTarget } = this;
        if (lockTarget && Player.opponents.includes(lockTarget)) return lockTarget;

        let widestRadius = 0;
        for (const opponent of Player.opponents)
            widestRadius = Math.max(widestRadius, opponent.bodyRadius);
        return selectTarget(
            position,
            this.intentFacing(),
            Player.opponents,
            radius + widestRadius,
            0
        );
    }

    private findFinisherCandidate(): void {
        const inChainKillWindow = this.finisherWindows.inChainKillWindow;
        const reach = inChainKillWindow
            ? FINISHER_RULES.chainKillReach
            : Math.max(FINISHER_RULES.executionReach, FINISHER_RULES.backstabReach);
        const position = this.sceneObject.position;
        const finisherRadius = reach + this.bodyRadius;
        if (this.motor.isGrounded) {
            const nearby = this.opponentsWithin(
                Math.max(finisherRadius, Player.AIR_TAKEDOWN_RADIUS),
                Player.nearbyOpponents
            );
            CombatRegistry.collectLivingWithin(
                nearby,
                position,
                Player.AIR_TAKEDOWN_RADIUS,
                Player.opponents
            );
            if (this.findAirTakedownCandidate()) return;
            CombatRegistry.collectLivingWithin(nearby, position, finisherRadius, Player.opponents);
        } else this.opponentsWithin(finisherRadius, Player.opponents);
        const candidate = this.preferredFinisherTarget(position, finisherRadius);
        if (!(candidate instanceof CombatCharacter)) return;

        const victimPosition = candidate.sceneObject.position;
        const behind = isBehind(
            candidate.yaw,
            victimPosition.x,
            victimPosition.z,
            position.x,
            position.z
        );
        const edgeGap =
            horizontalDistance(position, candidate.sceneObject.position) -
            this.bodyRadius -
            candidate.bodyRadius;
        const kind = finisherKindFor(candidate, edgeGap, behind, inChainKillWindow);
        if (!kind) return;

        this.finisherCandidate = candidate;
        this.finisherCandidateKind = kind;
    }

    private findAirTakedownCandidate(): boolean {
        const { airTakedownReach, airTakedownMinFacingDot } = FINISHER_RULES;
        const feet = this.motor.feetElevation;
        const below = Player.takedownOpponents;
        emptyArray(below);
        for (const opponent of Player.opponents)
            if (
                opponent instanceof CombatCharacter &&
                opponent.rank !== "boss" &&
                feet - opponent.feetElevation >= PLAYER_MOVEMENT.landing.plungeFrom
            )
                below.push(opponent);

        let apexClearance = Number.NaN;
        while (below.length > 0) {
            const candidate = selectTarget(
                this.sceneObject.position,
                this.intentFacing(),
                below,
                airTakedownReach,
                airTakedownMinFacingDot
            );
            if (!(candidate instanceof CombatCharacter)) return false;
            if (Number.isNaN(apexClearance))
                apexClearance = this.motor.verticalClearance(
                    PLAYER_MOVEMENT.plunge.leapApexRise,
                    1
                );
            if (this.hasClearLeapTo(candidate, apexClearance)) {
                this.finisherCandidate = candidate;
                this.finisherCandidateKind = "airTakedown";
                return true;
            }
            below.splice(below.indexOf(candidate), 1);
        }
        return false;
    }

    private hasClearLeapTo(victim: CombatCharacter, apexClearance: number): boolean {
        const { leapApexRise, leapArcSamples } = PLAYER_MOVEMENT.plunge;
        const own = Player.leapStart.copy(this.sceneObject.position);
        const direction = Player.leapDirection;
        const distance = horizontalDirection(own, victim.sceneObject.position, direction);
        const gravity = GRAVITY_MAGNITUDE;
        const launch = leapLaunch(
            leapApexRise,
            apexClearance,
            this.motor.feetElevation - victim.feetElevation,
            leapTravel(distance, this.bodyRadius, victim.bodyRadius),
            gravity,
            Player.scratchLeap
        );
        const floor =
            victim.feetElevation + PLAYER_MOVEMENT.mantle.ground.minimum + PLAYER.height / 2;
        const previous = Player.leapOrigin.copy(own);
        const step = Player.leapStep;
        const velocityX = direction.x * launch.groundSpeed;
        const velocityZ = direction.z * launch.groundSpeed;
        for (let sample = 1; sample <= leapArcSamples; sample += 1) {
            const seconds = (launch.airSeconds * sample) / leapArcSamples;
            step.set(
                own.x + velocityX * seconds,
                own.y + launch.riseSpeed * seconds - (gravity * seconds * seconds) / 2,
                own.z + velocityZ * seconds
            ).sub(previous);
            const length = step.length();
            if (length < COMBAT_MOVEMENT.minimumPlanarLength) continue;

            step.divideScalar(length);
            const travel = this.motor.bodyTravelAlong(previous, step, length);
            if (travel !== null) return previous.y + step.y * travel <= floor;
            previous.addScaledVector(step, length);
        }
        return true;
    }

    private startAirTakedown(victim: CombatCharacter): boolean {
        this.target = victim;
        if (!this.moveStateMachine.startMove("air_takedown")) return false;

        this.finisherWindows.reset();
        return true;
    }

    private tryFinisher(): boolean {
        const victim = this.finisherCandidate;
        const kind = this.finisherCandidateKind;
        if (victim === null || kind === null) return false;
        if (this.stance === "sheathed") {
            if (this.finisherWindows.isRequested) this.finisherWindows.reset();
            if (!this.moveStateMachine.activeMove?.tags.includes("stance"))
                this.moveStateMachine.queue("draw");
            return false;
        }
        return this.startFinisher(victim, kind);
    }

    private startFinisher(victim: CombatCharacter, kind: FinisherKind): boolean {
        if (kind === "airTakedown") return this.startAirTakedown(victim);

        const finisher = selectFinisher(FINISHERS, kind, this.lastFinisherId, Math.random);
        if (!finisher || !this.hasClearApproach(victim, finisher)) return false;
        if (!this.finisherSequence.start(this, victim, finisher)) return false;

        this.lastFinisherId = finisher.id;
        this.finisherWindows.reset();
        this.beginKillCam(victim, finisher);
        return true;
    }

    private beginKillCam(victim: CombatCharacter, finisher: IFinisherDefinition): void {
        const own = this.sceneObject.position;
        const theirs = victim.sceneObject.position;
        Player.killCamFocus.addVectors(own, theirs).multiplyScalar(0.5);
        Player.killCamFocus.y += KILL_CAMERA.focusLift;

        const attackerToVictimYaw = yawTowards(own, theirs);
        const finisherBodySpan = finisherCentreDistance(
            finisher.distance,
            this.bodyRadius,
            victim.bodyRadius
        );
        const shot = chooseKillCamShot(
            attackerToVictimYaw,
            this.followCamera.yaw,
            finisherBodySpan,
            (yaw, pitch, distance) =>
                this.followCamera.isShotClear(Player.killCamFocus, yaw, pitch, distance)
        );
        this.followCamera.beginKillCam(shot, Player.killCamFocus);
    }

    private trackKillCam(): void {
        if (!this.finisherSequence.isActive) {
            this.followCamera.endKillCam();
            return;
        }

        this.finisherSequence.finisherMidpoint(Player.killCamFocus);
        Player.killCamFocus.y += KILL_CAMERA.focusLift;
        this.followCamera.setKillCamFocus(Player.killCamFocus);
        if (this.finisherSequence.isRecovering) this.followCamera.endKillCam();
    }

    private shakeCameraWhileCharging(): void {
        const chargeLevel = this.moveStateMachine.output.chargeLevel;
        if (chargeLevel > this.previousChargeLevel)
            this.followCamera.addShake(
                (chargeLevel - this.previousChargeLevel) * CHARGE_SHAKE.shakeScale
            );
        this.previousChargeLevel = chargeLevel;
    }

    private hasClearApproach(victim: CombatCharacter, finisher: IFinisherDefinition): boolean {
        const own = this.position;
        const theirs = victim.position;
        const distance = horizontalDirection(own, theirs, Player.approachDirection);
        const travel =
            distance -
            finisherCentreDistance(finisher.distance, this.bodyRadius, victim.bodyRadius);
        if (travel <= 0 || distance < COMBAT_MOVEMENT.minimumPlanarLength) return true;

        return !this.isObstacleAhead(
            Player.approachDirection.x,
            Player.approachDirection.z,
            travel
        );
    }

    private publishVitals(): void {
        const hud = store.getState().hud;
        hud.setMeter("health", this.vitals.health, this.vitals.spec.maxHealth);
        hud.setMeter("stamina", this.vitals.stamina, this.vitals.spec.maxStamina);
        hud.setMeter("focus", this.vitals.focus, this.vitals.spec.maxFocus);

        const shown = this.lockTarget ?? this.target;
        if (
            shown instanceof CombatCharacter &&
            !shown.isDead &&
            horizontalDistanceSquared(this.sceneObject.position, shown.sceneObject.position) <
                Player.LOCK_BREAK_RANGE_SQUARED
        )
            hud.setTarget(
                true,
                shown.displayName,
                shown.healthFraction,
                shown.vitals.poiseFraction
            );
        else Player.clearHudTarget(hud);
    }

    private intentFacing(): Vector3 {
        return this.hasDirectionalInput ? Player.moveDirection : Player.cameraForward;
    }

    private opponentsWithin(radius: number, out: ICombatant[]): ICombatant[] {
        return this.context.combatRegistry.collectOpponents(
            this.team,
            this.sceneObject.position,
            radius,
            out
        );
    }
}

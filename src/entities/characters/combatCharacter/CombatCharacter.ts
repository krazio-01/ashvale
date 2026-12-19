import type { IAttackOwner } from "@/systems/combat/hit/AttackExecutor";
import type {
    FinisherRole,
    IFinisherParticipant,
} from "@/systems/combat/finishers/FinisherSequence";
import type { IBladeSource } from "@/types/characters";
import type { IWorldEntity } from "@/types/world";
import type { IOneShotOptions } from "@/entities/characters/CharacterAnimator";
import { COMBAT_TIMING, FOCUS, COMBAT_MOVEMENT, SLOW_MOTION } from "@/constants/combat";
import type {
    IHitPayload,
    IHitOutcome,
    HitShape,
    ICapsule,
    WeaponDefinition,
    IHandRig,
    ICarryRig,
    ICombatant,
    IMoveDefinition,
    IParryResult,
    SwingDirection,
} from "@/types/combat";
import { resolveDefense } from "@/systems/combat/hit/HitResolver";
import { PROCEDURAL_ANIMATION, HAND_BONES, COMBAT_CHARACTER_TUNING } from "@/constants/characters";
import { ERRORS } from "@/constants/strings";
import type { Object3D, Vector3 } from "three";
import { createWeapon } from "@/entities/weapons/Weapon";
import type { IMoveStateInput } from "@/systems/combat/actions/MoveStateMachine";
import { horizontalLength, horizontalDirection, forwardFromYaw, pickRandom } from "@/lib/helpers";
import { CharacterMotion } from "@/entities/characters/combatCharacter/CharacterMotion";

export abstract class CombatCharacter
    extends CharacterMotion
    implements IWorldEntity, IAttackOwner, IFinisherParticipant, IBladeSource
{
    private static readonly DEATH_PLAYBACK: IOneShotOptions = {
        fadeSeconds: COMBAT_TIMING.deathFade,
        loop: false,
        timeSetByCaller: false,
    };

    private static readonly FINISHER_PLAYBACK: IOneShotOptions = {
        fadeSeconds: COMBAT_CHARACTER_TUNING.finisherFade,
        loop: false,
        timeSetByCaller: true,
    };

    private static readonly FINISHER_LOOP_PLAYBACK: IOneShotOptions = {
        fadeSeconds: COMBAT_CHARACTER_TUNING.finisherLoopFade,
        loop: true,
        timeSetByCaller: false,
    };

    receiveHit(payload: IHitPayload): IHitOutcome {
        const defense = resolveDefense(
            this.hitReception.snapshot(this.vitals.isDead),
            payload.parryable,
            payload.dodgeOnly,
            COMBAT_TIMING.perfectDodgeSeconds
        );

        if (defense === "ignored" || defense === "evaded")
            return { kind: defense, reaction: "none", damageDealt: 0 };

        if (defense === "perfectEvaded") {
            this.onPerfectEvade();
            return { kind: defense, reaction: "none", damageDealt: 0 };
        }

        if (defense === "parried") return this.handleParry(payload);
        return this.applyHitReaction(payload);
    }

    private handleParry(payload: IHitPayload): IHitOutcome {
        const parry = this.resolveParry(this.moveStateMachine.output.elapsedSeconds);
        this.vitals.gainFocus(FOCUS.perParry);
        this.context.events.emit("parried", {
            attacker: payload.attacker,
            defender: this,
        });
        this.proceduralRig.applyImpact(
            this.resolvePush(payload.attacker.sceneObject.position),
            parry.tier === "perfect" ? "parryPerfect" : "parry"
        );
        if (!payload.ranged) {
            if (payload.attacker instanceof CombatCharacter)
                this.beginMutualBladeContact(payload.attacker);
            this.onParrySucceeded(payload.attacker, parry, payload.swing);
        }
        return { kind: "parried", reaction: "none", damageDealt: 0, parry };
    }

    private applyHitReaction(payload: IHitPayload): IHitOutcome {
        const result = this.vitals.applyDamage(
            payload.nonLethalTo === this.rank
                ? Math.min(payload.damage, this.vitals.health - 1)
                : payload.damage,
            payload.forcesStagger ? this.vitals.poise : payload.poiseDamage,
            this.isStaggered
        );
        const dealt = result.dealt;
        const push = this.resolvePush(payload.origin, payload.knockback);
        this.proceduralRig.applyImpact(push, payload.impact === "light" ? "hitLight" : "hitHeavy");
        this.hitFlash?.play();

        if (result.killed) {
            this.die(payload.attacker, true);
            return { kind: "killed", reaction: "none", damageDealt: dealt };
        }

        if (result.poiseBroken) {
            this.moveStateMachine.stagger(this.vitals.spec.staggerSeconds);
            this.onDamaged(payload, "stagger");
            return { kind: "staggered", reaction: "stagger", damageDealt: dealt };
        }

        const reaction = this.hitReception.react(payload.impact);
        this.onDamaged(payload, reaction);
        return { kind: "damaged", reaction, damageDealt: dealt };
    }

    private beginMutualBladeContact(attacker: CombatCharacter): void {
        this.proceduralRig.beginBladeContact(
            this,
            attacker,
            this.weaponHand(),
            PROCEDURAL_ANIMATION.bladeContact.maxCorrection
        );
        attacker.proceduralRig.beginBladeContact(
            attacker,
            this,
            attacker.weaponHand(),
            PROCEDURAL_ANIMATION.bladeContact.attackerMaxCorrection
        );
    }

    sampleHitShape(shape: HitShape, segment: ICapsule): boolean {
        if (shape.kind === "weapon") return this.weapon?.getStrikeCapsule(segment) ?? false;

        const bone = this.boneNamed(shape.bone);
        if (!bone) return false;

        bone.getWorldPosition(segment.start);
        segment.end.copy(segment.start);
        segment.radius = shape.radius;
        return true;
    }

    protected equipWeapon(definition: WeaponDefinition): void {
        const template = this.context.assetLibrary.getTemplate(definition.modelPath);
        if (!template) throw new Error(ERRORS.assetNotLoaded("weapon model", definition.modelPath));

        const boneNames = HAND_BONES[definition.gripHand];
        const requireBone = (name: string): Object3D => {
            const bone = this.boneNamed(name);
            if (!bone) throw new Error(ERRORS.missingBone(name, this.id));
            return bone;
        };
        const handRig: IHandRig = {
            hand: requireBone(boneNames.hand),
            indexBase: requireBone(boneNames.indexBase),
            middleBase: requireBone(boneNames.middleBase),
            ringBase: requireBone(boneNames.ringBase),
            pinkyBase: this.boneNamed(boneNames.pinkyBase),
            thumbBase: requireBone(boneNames.thumbBase),
        };

        const carryRig: ICarryRig | undefined = definition.carry
            ? { bone: requireBone(definition.carry.bone) }
            : undefined;

        this.weapon?.dispose();
        this.weapon = createWeapon(definition, template, handRig, this.context, carryRig);
    }

    onHitConfirmed(_defender: ICombatant, _outcome: IHitOutcome, move: IMoveDefinition): void {
        this.vitals.gainFocus(move.focusGain);
    }

    onAttackParried(defender: ICombatant, parry: IParryResult, swing: SwingDirection): void {
        this.proceduralRig.applyImpact(
            this.resolvePush(defender.sceneObject.position),
            parry.tier === "perfect" ? "guardBroken" : "recoil"
        );
        this.vitals.breakPoise();
        this.hitReception.queueParriedStagger(
            this.moveSet.reactions.parried[parry.tier][swing],
            parry.staggerSeconds
        );
        if (parry.knockback === 0 || this.isInFinisher) return;

        this.resolvePush(defender.sceneObject.position, parry.knockback);
    }

    beginFinisher(role: FinisherRole): void {
        this.moveStateMachine.enterFinisher();
        this.motor.stop();
        if (role === "victim") this.motor.disableCollision();
        this.setFinisherClip(null);
        this.kinematics.clearClipMotion();
    }

    playFinisherLoop(clip: string, yaw: number): void {
        this.faceImmediately(yaw);
        this.setFinisherClip(null);
        this.animator.playOneShot(clip, CombatCharacter.FINISHER_LOOP_PLAYBACK);
    }

    playFinisherClip(
        clip: string,
        yaw: number,
        blendInSeconds = CombatCharacter.FINISHER_PLAYBACK.fadeSeconds
    ): void {
        this.faceImmediately(yaw);
        this.setFinisherClip(clip);
        this.animator.playOneShot(clip, {
            ...CombatCharacter.FINISHER_PLAYBACK,
            fadeSeconds: blendInSeconds,
        });
    }

    setFinisherClipTime(clipSeconds: number): void {
        const clip = this.finisherClip;
        if (!clip) return;

        const time = this.kinematics.accumulateClipMotion(
            clip,
            this.finisherClipTime,
            clipSeconds,
            this.facingYaw
        );
        this.animator.setOneShotTime(time);
        this.finisherClipTime = time;
    }

    moveInFinisher(delta: Vector3): void {
        this.kinematics.addClipMotion(delta);
    }

    setFinisherYaw(yaw: number): void {
        this.faceImmediately(yaw);
    }

    placeAt(position: Vector3, yaw: number): void {
        this.motor.teleport(position);
        this.sceneObject.position.copy(position);
        this.resetTravel();
        this.context.effects.grassTrail.breakTails(this.grassSource);
        this.faceImmediately(yaw);
    }

    endFinisher(): void {
        this.finisherClip = null;
        if (!this.isInFinisher) return;

        this.moveStateMachine.exitFinisher();
        this.motor.enableCollision();
        this.animator.returnToLocomotion(COMBAT_CHARACTER_TUNING.finisherReturnFade);
    }

    finishOff(killer: ICombatant, deathClip?: string): void {
        if (this.isDead) return;
        this.die(
            killer,
            this.finisherClip === null,
            deathClip ?? this.moveSet.reactions.finisherDeath
        );
    }

    clipDuration(clip: string): number {
        return this.animator.durationOf(clip);
    }

    fixedUpdate(fixedTimestep: number): void {
        this.previousFacingYaw = this.facingYaw;
        const deltaSeconds = fixedTimestep * this.context.timeDilation.hitstopTimeScale(this);

        if (this.isInFinisher) {
            this.kinematics.clear();
            this.tickFinisher(deltaSeconds);
            this.kinematics.commitClipMotion(deltaSeconds, false);
            return;
        }

        if (this.vitals.isDead) {
            this.kinematics.clear();
            this.tickDeath(deltaSeconds);
            return;
        }

        if (
            this.context.hazards.swallows(
                this.position,
                this.motor.feetElevation,
                this.motor.isGrounded
            )
        ) {
            this.diedFalling = true;
            this.die(null, false);
            return;
        }

        this.vitals.tick(deltaSeconds, this.isStaggered);
        this.desiredVelocity.set(0, 0, 0);
        this.decideActions(deltaSeconds);

        const input = this.populateMoveStateInput(fixedTimestep, deltaSeconds);

        if (
            !input.isGrounded &&
            this.motor.distanceToGround(COMBAT_MOVEMENT.ledgeSnapDistance) ===
                Number.POSITIVE_INFINITY
        )
            this.moveStateMachine.fall();

        const wasStaggered = this.isStaggered;
        const output = this.moveStateMachine.tick(input);
        if (wasStaggered && !this.isStaggered) this.vitals.refillPoise();
        this.applyMoveStateOutput(output, deltaSeconds);
    }

    private populateMoveStateInput(fixedTimestep: number, deltaSeconds: number): IMoveStateInput {
        const input = this.moveStateInput;
        input.deltaSeconds = deltaSeconds;
        input.realDeltaSeconds =
            fixedTimestep /
            Math.max(
                this.context.timeDilation.slowMotionTimeScale,
                COMBAT_CHARACTER_TUNING.minimumTimeScale
            );
        const contact = this.motor.contact;
        input.isGrounded = this.motor.isGrounded;
        input.isRecentlyGrounded =
            this.motor.secondsSinceWalkingOff <= COMBAT_MOVEMENT.groundGraceSeconds;
        input.contact = contact.kind;
        input.touchesGround = contact.touchesGround;
        input.isBlockedAhead = contact.isHeadOn;
        input.drop = contact.drop;
        input.stance = this.stance;
        input.heavyHeld = this.heavyHeld;
        const { contexts } = input;
        contexts.ledge = contact.kind === "ledge";
        contexts.runnableWall = this.isRunnableWallInReach;
        contexts.plunge = this.isAbovePlungeHeight;
        contexts.air = !input.isGrounded;
        contexts.sprint = this.isSprinting;
        contexts.lockedFar = this.isLockedTargetFar;
        input.hasDirectionalInput = this.hasDirectionalInput;
        input.dodgeSide = this.dodgeSide;

        return input;
    }

    private tickDeath(deltaSeconds: number): void {
        this.advanceDeathRootMotion(deltaSeconds);
        this.kinematics.commitClipMotion(deltaSeconds, true);
        this.deathElapsed += deltaSeconds;
        this.onDeadTick(this.deathElapsed, this.deathHoldSeconds);
    }

    private advanceDeathRootMotion(deltaSeconds: number): void {
        const clip = this.deathClip;
        if (!clip) return;

        this.deathClipTime = this.kinematics.accumulateClipMotion(
            clip,
            this.deathClipTime,
            this.deathClipTime + deltaSeconds,
            this.facingYaw
        );
    }

    private setFinisherClip(clip: string | null): void {
        this.finisherClip = clip;
        this.finisherClipTime = 0;
    }

    afterPhysicsStep(): void {
        this.motor.syncPositionFromPhysics();
    }

    update(deltaSeconds: number, interpolationAlpha: number): void {
        const position = this.motor.interpolate(interpolationAlpha);
        this.sceneObject.position.copy(position);
        const dead = this.isDead;
        const isDrawn = !(dead && this.diedFalling) && this.updateDrawFade(deltaSeconds);
        const wasDrawn = this.sceneObject.visible;
        this.sceneObject.visible = isDrawn;
        if (isDrawn && !wasDrawn) this.sceneObject.updateMatrixWorld(true);
        const isInFinisher = this.isInFinisher;
        const canAnimateLocomotion = !dead && !isInFinisher;
        if (canAnimateLocomotion || isDrawn) {
            const scale = this.context.timeDilation.hitstopTimeScale(this);
            const resolved = this.motor.contact.resolvedVelocity;
            const resolvedSpeed = horizontalLength(resolved);
            if (canAnimateLocomotion) {
                this.updateRenderFacing(deltaSeconds, scale, interpolationAlpha);
                this.updateLocomotionAnimation(resolvedSpeed);
            }
            if (isDrawn)
                this.updatePose(
                    deltaSeconds,
                    scale,
                    interpolationAlpha,
                    isInFinisher,
                    resolvedSpeed
                );
        }
        this.updateHurtbox(position);
        this.hitFlash?.update(deltaSeconds);
        this.weapon?.update(
            deltaSeconds,
            this.attackExecutor.isWeaponStriking && this.moveStateMachine.state === "move"
        );
    }

    dispose(): void {
        this.isDisposed = true;
        this.context.combatRegistry.unregister(this);
        this.context.timeDilation.clearHitstop(this);
        this.context.effects.grassTrail.releaseSources(this.grassSource);
        this.weapon?.dispose();
        this.hitFlash?.dispose();
        this.animator.dispose();
        for (const skeleton of this.skeletons) skeleton.dispose();
        this.motor.dispose();
    }

    private resolvePush(source: Vector3, knockback?: number): Vector3 {
        const push = CharacterMotion.scratchPush;
        const distance = horizontalDirection(source, this.sceneObject.position, push);
        if (distance < COMBAT_MOVEMENT.minimumPlanarLength)
            return forwardFromYaw(this.facingYaw, push);
        if (knockback !== undefined) this.motor.addKnockback(push.x, push.z, knockback);
        return push;
    }

    protected onPerfectEvade(): void {
        this.vitals.gainFocus(FOCUS.perPerfectDodge);
        if (this.team === "player")
            this.context.timeDilation.requestSlowMotion(SLOW_MOTION.perfectDodge);
    }

    protected die(killer: ICombatant | null, playDeathClip: boolean, deathClip?: string): void {
        if (this.moveStateMachine.state === "dead") return;

        this.vitals.kill();
        this.moveStateMachine.die();
        this.motor.stop();
        this.motor.disableCollision();
        this.deathElapsed = 0;

        if (playDeathClip) {
            const clip = deathClip ?? pickRandom(this.moveSet.reactions.deaths);
            this.animator.playOneShot(clip, CombatCharacter.DEATH_PLAYBACK);
            this.deathHoldSeconds = this.animator.durationOf(clip);
            this.deathClip = clip;
            this.deathClipTime = 0;
        } else {
            this.deathClip = null;
            this.deathHoldSeconds = this.finisherClip
                ? Math.max(0, this.animator.durationOf(this.finisherClip) - this.finisherClipTime)
                : 0;
        }

        this.context.events.emit("killed", { combatant: this, killer });
        this.onKilled(killer);
    }
}

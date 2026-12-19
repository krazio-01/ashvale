import { Vector3 } from "three";
import { metresToUnits, COLLISION_GROUPS } from "@/constants/world";
import { CUE_MOTION } from "@/constants/effects";
import type { EffectCueId } from "@/constants/effects";
import { GROUND_COVER } from "@/constants/placement";
import {
    shortestAngleBetween,
    smoothingFactor,
    forwardFromYaw,
    clamp,
    horizontalLength,
    yawFromDirection,
    yawTowards,
} from "@/lib/helpers";
import { PROCEDURAL_ANIMATION, COMBAT_CHARACTER_TUNING } from "@/constants/characters";
import type { IMoveStateOutput } from "@/systems/combat/actions/MoveStateMachine";
import { COMBAT_TIMING, BODY_CONTACT, COMBAT_MOVEMENT, PARRY } from "@/constants/combat";
import {
    clipShareAt,
    attackWarningTime,
    hasCrossed,
    isWithin,
    attackWarningDanger,
} from "@/systems/combat/actions/MoveTimeline";
import { emitEffectCue } from "@/events/WorldEvents";
import { PLAYER } from "@/constants/player";
import { clipMark } from "@/systems/combat/moveSets/moveDefinition";
import type { IMoveDefinition, IMoveWindow, IProjectileLaunch } from "@/types/combat";
import { CharacterBody } from "@/entities/characters/combatCharacter/CharacterBody";

export abstract class CharacterMotion extends CharacterBody {
    private static readonly scratchCueDirection = new Vector3();
    private static readonly scratchCuePoint = new Vector3();
    private static readonly scratchGazeHilt = new Vector3();
    private static readonly scratchGazeTip = new Vector3();
    private static readonly FULL_LAND_DROP = metresToUnits(CUE_MOTION.landFullDropMetres);
    private static readonly TRAIL_FULL_SPEED = metresToUnits(GROUND_COVER.trail.fullSpeedMetres);
    private static readonly TRAIL_FOOT_RADIUS = metresToUnits(GROUND_COVER.trail.foot.radiusMetres);
    protected static readonly scratchPush = new Vector3();

    private static readonly scratchLaunchOrigin = new Vector3();

    private static readonly scratchLaunchAim = new Vector3();

    protected updateRenderFacing(
        deltaSeconds: number,
        scale: number,
        interpolationAlpha: number
    ): void {
        const rotation = this.sceneObject.rotation;
        const target = this.facingYaw;
        const current = rotation.y;
        if (this.moveStateMachine.state === "move" && !this.canTurnFreely) {
            const from = this.previousFacingYaw;
            if (from === target && current === target) return;
            rotation.y = from + shortestAngleBetween(from, target) * interpolationAlpha;
        } else if (current !== target) {
            const turn = smoothingFactor(this.turnSmoothing * deltaSeconds, scale);
            rotation.y = current + shortestAngleBetween(current, target) * turn;
        }
    }

    protected updatePose(
        deltaSeconds: number,
        scale: number,
        interpolationAlpha: number,
        isInFinisher: boolean,
        resolvedSpeed: number
    ): void {
        const rig = this.proceduralRig;
        rig.restoreAnimatedPose();
        rig.selectDetailBand(
            this.sceneObject.position.distanceToSquared(this.context.combatRegistry.detailCentre)
        );
        this.animator.update(
            deltaSeconds * scale,
            interpolationAlpha,
            rig.poseStride,
            this.context.combatRegistry.frameIndex
        );
        const frame = rig.beginFrame(
            deltaSeconds,
            scale,
            this.isDead ? "dead" : isInFinisher ? "finisher" : "live"
        );
        frame.weaponHand = this.weaponHand();
        const output = this.moveStateMachine.output;
        const layers = this.moveStateMachine.state === "move" ? output.move?.procedural : undefined;
        frame.twoHandGripWeight = layers?.grip
            ? CharacterMotion.proceduralWeight(
                  layers.grip,
                  output,
                  PROCEDURAL_ANIMATION.grip.rampSeconds
              )
            : 0;
        const { maxRadians, rampSeconds } = PROCEDURAL_ANIMATION.surfaceTilt;
        const tilt = layers?.tilt
            ? CharacterMotion.proceduralWeight(layers.tilt, output, rampSeconds)
            : 0;
        this.kinematics.surfaceTilt(frame.surfaceTilt, maxRadians * tilt);
        frame.grounded = this.motor.isGrounded;
        frame.plantFeet = !(resolvedSpeed > COMBAT_CHARACTER_TUNING.movingSpeed);
        frame.lookTarget = this.liveTarget?.position ?? this.weaponGazePoint();
        rig.update();
        this.stampGrassTrail(frame.grounded);
    }

    private stampGrassTrail(isGrounded: boolean): void {
        if (!isGrounded || this.grassSource < 0) return;
        const lowFeet = this.proceduralRig.footPlanting?.lowFeet;
        if (!lowFeet) return;
        const trail = this.context.effects.grassTrail;
        const { foot, brush, sourcesPerCharacter } = GROUND_COVER.trail;
        const { x: travelX, z: travelZ } = this.travel;
        const speed = this.travelSpeed;
        const isMoving = speed > COMBAT_CHARACTER_TUNING.movingSpeed;
        const speedShare = Math.min(speed / CharacterMotion.TRAIL_FULL_SPEED, 1);
        const footStrength = foot.lightStrength + (1 - foot.lightStrength) * speedShare;
        const directionX = isMoving ? travelX / speed : Math.sin(this.yaw);
        const directionZ = isMoving ? travelZ / speed : Math.cos(this.yaw);
        for (let index = 0; index < lowFeet.length; index += 1) {
            const point = lowFeet[index];
            if (!point) continue;
            trail.press(
                this.grassSource + index,
                point.x,
                point.z,
                CharacterMotion.TRAIL_FOOT_RADIUS,
                footStrength,
                directionX,
                directionZ,
                foot.radialShare
            );
        }
        if (!isMoving) return;
        trail.press(
            this.grassSource + sourcesPerCharacter - 1,
            this.position.x,
            this.position.z,
            this.bodyRadius,
            brush.strength * speedShare,
            directionX,
            directionZ,
            brush.radialShare
        );
    }

    private static proceduralWeight(
        window: IMoveWindow,
        output: IMoveStateOutput,
        rampSeconds: number
    ): number {
        const secondsOutsideWindow = Math.max(
            window.from * output.moveSeconds - output.elapsedSeconds,
            output.elapsedSeconds - window.to * output.moveSeconds,
            0
        );
        return clamp(1 - secondsOutsideWindow / rampSeconds, 0, 1);
    }

    private weaponGazePoint(): Vector3 | null {
        if (
            !this.animator.isLookingAtWeapon ||
            !this.getBladeSegment(CharacterMotion.scratchGazeHilt, CharacterMotion.scratchGazeTip)
        )
            return null;
        return CharacterMotion.scratchGazeHilt.lerp(
            CharacterMotion.scratchGazeTip,
            COMBAT_CHARACTER_TUNING.weaponLookPointBladeFraction
        );
    }

    getBladeSegment(hilt: Vector3, tip: Vector3): boolean {
        return this.weapon?.getBladeSegment(hilt, tip) ?? false;
    }

    protected faceImmediately(yaw: number): void {
        this.facingYaw = yaw;
        this.previousFacingYaw = yaw;
        this.sceneObject.rotation.y = yaw;
    }

    protected applyMoveStateOutput(output: IMoveStateOutput, deltaSeconds: number): void {
        const kinematics = this.kinematics;
        kinematics.releaseOnMoveChange(output);
        const started = output.moveStarted ? output.move : null;
        const startedDuration = started ? this.beginMove(started) : undefined;
        this.emitMotionCues(output, deltaSeconds, startedDuration);
        this.hitReception.playStarted(output);

        if (output.returnedToLocomotion)
            this.animator.returnToLocomotion(COMBAT_TIMING.locomotionReturnFade);

        if (output.mountTarget) this.weapon?.mount(output.mountTarget);

        let displacement: Vector3 | null = null;
        const move = output.move;
        if (!move) kinematics.transferMomentum(this.facingYaw);
        else {
            const clipSeconds = startedDuration ?? this.animator.durationOf(move.clip);
            if (!move.loop)
                this.animator.setOneShotTime(clipShareAt(move, output.progress) * clipSeconds);

            const attackWarningAt = attackWarningTime(
                output.strikeAt,
                output.moveSecondsDuringWindup
            );
            if (
                attackWarningAt !== null &&
                ((output.moveStarted && attackWarningAt === 0) ||
                    hasCrossed(attackWarningAt, output.previousProgress, output.progress))
            )
                this.emitAttackWarning(move);

            this.attackExecutor.checkHitWindows(move, output);
            if (this.isInFinisher || this.isDead) return;

            if (this.moveStateMachine.activeMove === move) {
                const projectile = move.projectile;
                if (
                    projectile &&
                    hasCrossed(projectile.at, output.previousProgress, output.progress)
                )
                    this.launchProjectile(projectile);

                this.turnTowardsTargetDuringMove(move, output.progress, deltaSeconds);
                displacement = kinematics.displacement(
                    move,
                    output,
                    clipSeconds,
                    deltaSeconds,
                    this.facingYaw,
                    this.hasDirectionalInput
                );
            }
        }

        const velocity = kinematics.velocity(
            move,
            output,
            this.desiredVelocity,
            this.hasDirectionalInput
        );
        this.updateFacing(velocity);
        kinematics.stepMove(deltaSeconds, velocity, displacement, move);
    }

    isObstacleAhead(directionX: number, directionZ: number, distance: number): boolean {
        return (
            this.motor.wallAhead(
                directionX,
                directionZ,
                distance,
                BODY_CONTACT.obstacleProbeHeightFraction,
                COLLISION_GROUPS.obstacleProbe
            ) !== null
        );
    }

    protected emitCue(
        cue: EffectCueId,
        strength: number,
        at: Vector3 = this.sceneObject.position
    ): void {
        CharacterMotion.scratchCuePoint.set(at.x, this.feetElevation, at.z);
        const velocity = this.travel;
        const planarSpeed = this.travelSpeed;
        const isMoving = planarSpeed > COMBAT_MOVEMENT.minimumPlanarLength;
        const direction = isMoving
            ? CharacterMotion.scratchCueDirection.set(
                  velocity.x / planarSpeed,
                  0,
                  velocity.z / planarSpeed
              )
            : forwardFromYaw(this.facingYaw, CharacterMotion.scratchCueDirection);
        emitEffectCue(
            this.context.events,
            cue,
            CharacterMotion.scratchCuePoint,
            strength,
            direction,
            isMoving ? clamp(planarSpeed / PLAYER.sprintSpeed, 0, 1) : 0,
            this.bodyHeight
        );
    }

    protected resetTravel(): void {
        this.lastTravelX = Number.NaN;
        this.travel.set(0, 0, 0);
        this.travelSpeed = 0;
    }

    private measureTravel(deltaSeconds: number): void {
        const { x, z } = this.motor.position;
        if (deltaSeconds > 0 && !Number.isNaN(this.lastTravelX)) {
            this.travel.set(
                (x - this.lastTravelX) / deltaSeconds,
                0,
                (z - this.lastTravelZ) / deltaSeconds
            );
            this.travelSpeed = horizontalLength(this.travel);
        }
        this.lastTravelX = x;
        this.lastTravelZ = z;
    }

    private emitMotionCues(
        output: IMoveStateOutput,
        deltaSeconds: number,
        startedDuration: number | undefined
    ): void {
        this.measureTravel(deltaSeconds);
        const drop = this.motor.takeLanding();
        if (drop >= 0) this.emitCue("land", clamp(drop / CharacterMotion.FULL_LAND_DROP, 0, 1));

        const { move } = output;
        const cues = move?.cues;
        if (!move || !cues) return;
        const timers = this.moveCueTimers;
        if (output.moveStarted) {
            for (let index = 0; index < cues.length; index++) {
                const cue = cues[index];
                const delay = cue.atClipMark
                    ? clipMark(move.clip, cue.atClipMark) *
                      (startedDuration ?? this.animator.durationOf(move.clip))
                    : (cue.delaySeconds ?? 0);
                timers[index] = delay / move.playbackRate;
            }
            timers.length = cues.length;
        }
        for (let index = 0; index < cues.length; index++) {
            if (timers[index] === Infinity) continue;
            timers[index] -= deltaSeconds;
            if (timers[index] > 0) continue;
            const cue = cues[index];
            timers[index] = cue.everySeconds ?? Infinity;
            this.emitCue(cue.id, cue.strength ?? 1);
        }
    }

    private beginMove(move: IMoveDefinition): number {
        if (move.momentum?.facesTravel) this.faceTravel();
        this.kinematics.begin(move, this.target);
        this.previousFacingYaw = this.sceneObject.rotation.y;
        this.onMoveStarted(move);
        this.applyLandingImpact(move);
        this.attackExecutor.begin(move, move.spendsFocus ? this.vitals.spendFocus() : 0);
        const playback = this.movePlayback;
        playback.fadeSeconds = move.fadeSeconds;
        playback.playbackRate = move.playbackRate;
        playback.loop = move.loop ?? false;
        playback.timeSetByCaller = !move.loop;
        const duration = this.animator.durationOf(move.clip);
        playback.startSeconds = clipShareAt(move, 0) * duration;
        this.animator.playOneShot(move.clip, playback);
        return duration;
    }

    private faceTravel(): void {
        const velocity = this.motor.velocity;
        if (horizontalLength(velocity) < COMBAT_MOVEMENT.minimumPlanarLength) return;

        this.faceImmediately(yawFromDirection(velocity.x, velocity.z));
    }

    private applyLandingImpact(move: IMoveDefinition): void {
        const landing = move.procedural?.landing;
        if (!landing) return;

        this.proceduralRig.applyImpact(
            forwardFromYaw(this.facingYaw, CharacterMotion.scratchPush),
            landing.profile,
            clamp(this.motor.contact.drop / landing.fullDrop, 0, landing.maxScale)
        );
    }

    private turnTowardsTargetDuringMove(
        move: IMoveDefinition,
        time: number,
        deltaSeconds: number
    ): void {
        const tracking = move.tracking;
        if (!tracking || !isWithin(tracking, time)) return;
        const point = this.kinematics.ledgeTarget ?? this.liveTarget?.position;
        if (!point) return;

        const desired = yawTowards(this.sceneObject.position, point);
        const step = Math.min(1, tracking.turnRate * deltaSeconds);
        this.facingYaw += shortestAngleBetween(this.facingYaw, desired) * step;
    }

    private updateFacing(velocity: Vector3): void {
        if (!this.canTurnFreely) return;

        const target = this.facesTarget ? this.liveTarget : null;
        if (target) {
            this.facingYaw = yawTowards(this.sceneObject.position, target.position);
            return;
        }

        const heading = this.kinematics.heading(velocity);
        if (horizontalLength(heading) > COMBAT_CHARACTER_TUNING.movingSpeed)
            this.facingYaw = yawFromDirection(heading.x, heading.z);
    }

    protected updateLocomotionAnimation(resolvedSpeed: number): void {
        const sheathedLocomotionChoice =
            this.stance === "sheathed" ? this.sheathedLocomotion : null;
        const strafe =
            this.facesTarget && !this.isSprinting && !sheathedLocomotionChoice
                ? this.strafeLocomotion
                : null;

        this.animator.setLocomotion(
            this.locomotionOverride ?? strafe ?? sheathedLocomotionChoice ?? this.freeLocomotion
        );

        const velocity = this.motor.velocity;
        if (resolvedSpeed === 0 || (velocity.x === 0 && velocity.z === 0)) {
            this.animator.setLocomotionInput(0, 0, 0);
            return;
        }

        const intendedSpeed = horizontalLength(velocity);
        const speed = Math.min(intendedSpeed, resolvedSpeed);
        const scale = intendedSpeed > 0 ? speed / intendedSpeed : 0;
        const yaw = this.sceneObject.rotation.y;
        const cosine = Math.cos(yaw);
        const sine = Math.sin(yaw);
        const forward = (velocity.x * sine + velocity.z * cosine) * scale;
        const right = (-velocity.x * cosine + velocity.z * sine) * scale;
        this.animator.setLocomotionInput(right, forward, speed);
    }

    private launchProjectile(launch: IProjectileLaunch): void {
        const socket = this.boneNamed(launch.socket);
        if (socket) socket.getWorldPosition(CharacterMotion.scratchLaunchOrigin);
        else CharacterMotion.scratchLaunchOrigin.copy(this.position);

        const hurtbox = this.liveTarget?.hurtboxes[0];
        if (hurtbox)
            CharacterMotion.scratchLaunchAim
                .addVectors(hurtbox.start, hurtbox.end)
                .multiplyScalar(0.5);
        else
            forwardFromYaw(this.facingYaw, CharacterMotion.scratchLaunchAim).add(
                CharacterMotion.scratchLaunchOrigin
            );

        this.context.projectiles.launch(
            this,
            launch.kind,
            CharacterMotion.scratchLaunchOrigin,
            CharacterMotion.scratchLaunchAim
        );
    }

    private emitAttackWarning(move: IMoveDefinition): void {
        const event = this.attackWarningEvent;
        event.moveId = move.id;
        event.danger = attackWarningDanger(move);
        const firstHit = move.hits[0];
        if (firstHit) event.shape = firstHit.shape;
        else if (move.projectile) {
            this.projectileSocketShape.bone = move.projectile.socket;
            event.shape = this.projectileSocketShape;
        }
        this.context.events.emit("attackWarning", event);
    }

    protected updateHurtbox(position: Vector3): void {
        const halfSpan = this.hurtboxHalfSpan;
        this.hurtbox.start.set(position.x, position.y - halfSpan, position.z);
        this.hurtbox.end.set(position.x, position.y + halfSpan, position.z);

        const guarding =
            this.moveStateMachine.state === "move" &&
            this.moveStateMachine.output.isParrying &&
            this.getBladeSegment(this.parryCapsule.start, this.parryCapsule.end);
        if (guarding) this.parryCapsule.radius = PARRY.guardRadius;
        else {
            this.parryCapsule.start.copy(position);
            this.parryCapsule.end.copy(position);
            this.parryCapsule.radius = 0;
        }
    }
}

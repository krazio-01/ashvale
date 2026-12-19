import { Vector3 } from "three";
import { clipShareAt } from "@/systems/combat/actions/MoveTimeline";
import type { CharacterMotor } from "@/systems/combat/CharacterMotor";
import type { IMoveStateOutput, MoveStateMachine } from "@/systems/combat/actions/MoveStateMachine";
import type { CharacterAnimator } from "@/entities/characters/CharacterAnimator";
import type { ICombatant, ILeap, ILeapLaunch, ILedgeWarp, IMoveDefinition } from "@/types/combat";
import type { IMotorStepRequest } from "@/types/physics";
import { BODY_CONTACT, COMBAT_MOVEMENT } from "@/constants/combat";
import { HAND_BONES } from "@/constants/characters";
import { COLLISION_GROUPS, WORLD, GRAVITY_MAGNITUDE } from "@/constants/world";
import {
    clamp,
    forwardFromYaw,
    horizontalDirection,
    horizontalLength,
    leapLaunch,
    leapTravel,
    sampleCurve,
} from "@/lib/helpers";

const REACH_BONES = [HAND_BONES.right.hand, HAND_BONES.left.hand];

type KinematicBody = Pick<ICombatant, "position" | "bodyRadius">;

export class MoveKinematics {
    private static readonly ZERO_VELOCITY = new Vector3();

    private static readonly WARP_ARRIVAL_SQUARED = COMBAT_MOVEMENT.warpArrivalDistance ** 2;

    private static readonly MINIMUM_SPAN = 1e-4;

    private static readonly scratchDisplacement = new Vector3();
    private static readonly scratchClipMotion = new Vector3();
    private static readonly scratchVelocity = new Vector3();
    private static readonly scratchForward = new Vector3();
    private static readonly scratchWarpDirection = new Vector3();

    private static readonly scratchLeap: ILeapLaunch = {
        riseSpeed: 0,
        groundSpeed: 0,
        airSeconds: 0,
    };

    private readonly motor: CharacterMotor;
    private readonly animator: CharacterAnimator;
    private readonly machine: MoveStateMachine;
    private readonly body: KinematicBody;
    private readonly stepRequest: IMotorStepRequest = {
        desiredVelocity: MoveKinematics.ZERO_VELOCITY,
        displacement: null,
        followGround: false,
        gravityScale: 1,
    };
    private readonly clipMotion = new Vector3();
    private readonly moveVelocity = new Vector3();
    private readonly surfaceTangent = new Vector3();
    private readonly surfaceNormal = new Vector3();
    private momentumSpeed = 0;
    private isRootMotionBlocked = false;
    private warpTarget: ICombatant | null = null;
    private warpMove: IMoveDefinition | null = null;
    private readonly warpStart = new Vector3();
    private readonly warpEnd = new Vector3();
    private readonly warpCarry = new Vector3();
    private reachCurve: Float32Array | null = null;
    private readonly reachCurves = new Map<string, Float32Array>();
    private plantProgress = 0;
    private plantShare = 0;
    private releaseShare = 0;
    private warpShare = 0;
    private surfaceMove: IMoveDefinition | null = null;
    private surfaceSpeed = 0;

    constructor(
        motor: CharacterMotor,
        animator: CharacterAnimator,
        machine: MoveStateMachine,
        body: KinematicBody
    ) {
        this.motor = motor;
        this.animator = animator;
        this.machine = machine;
        this.body = body;
    }

    begin(move: IMoveDefinition, target: ICombatant | null): void {
        const carried = this.moveVelocity.lengthSq() > 0 ? this.moveVelocity : this.motor.velocity;
        const carriedX = carried.x;
        const carriedZ = carried.z;

        if (move.motion === "physics") this.motor.velocity.set(carriedX, 0, carriedZ);
        else this.motor.velocity.set(0, 0, 0);
        this.momentumSpeed =
            move.motion === "momentum"
                ? Math.max(
                      Math.hypot(carriedX, carriedZ) * (move.momentum?.carryScale ?? 1),
                      move.momentum?.minimumSpeed ?? 0
                  )
                : 0;
        this.isRootMotionBlocked = false;
        if (move.alongSurface) this.beginSurface(move);
        if (move.launch) this.motor.launch(move.launch);
        if (move.leap && target && !target.isDead) this.beginLeap(move.leap, target);
        this.warpTarget = null;
        if (move.warp?.target === "ledge") this.beginLedgeWarp(move, move.warp, carriedX, carriedZ);
        else if (move.warp && target && !target.isDead) this.warpTarget = target;
    }

    private beginLeap({ apexRise }: ILeap, target: ICombatant): void {
        const direction = MoveKinematics.scratchWarpDirection;
        const distance = horizontalDirection(this.body.position, target.position, direction);
        const targetGround =
            this.motor.surfaceAlong(target.position, WORLD.down)?.point.y ?? target.position.y;
        const launch = leapLaunch(
            apexRise,
            this.motor.verticalClearance(apexRise, 1),
            this.motor.feetElevation - targetGround,
            leapTravel(distance, this.body.bodyRadius, target.bodyRadius),
            GRAVITY_MAGNITUDE,
            MoveKinematics.scratchLeap
        );
        this.motor.velocity.set(
            direction.x * launch.groundSpeed,
            0,
            direction.z * launch.groundSpeed
        );
        this.motor.launch({ up: launch.riseSpeed });
    }

    releaseOnMoveChange(output: IMoveStateOutput): void {
        if (this.warpMove && output.move !== this.warpMove) this.finishLedgeWarp();

        const surfaceMove = this.surfaceMove;
        if (!surfaceMove || output.move === surfaceMove) return;

        this.surfaceMove = null;
        if (
            output.moveStarted &&
            output.move &&
            !output.move.launch &&
            !this.motor.contact.touchesGround &&
            surfaceMove.alongSurface
        )
            this.motor.launch(surfaceMove.alongSurface.release);
    }

    clear(): void {
        this.surfaceMove = null;
        this.warpMove = null;
    }

    surfaceTilt(out: Vector3, radians: number): void {
        if (!this.surfaceMove) out.set(0, 0, 0);
        else out.set(this.surfaceNormal.z, 0, -this.surfaceNormal.x).multiplyScalar(radians);
    }

    get ledgeTarget(): Vector3 | null {
        return this.warpMove ? this.warpEnd : null;
    }

    heading(velocity: Vector3): Vector3 {
        return this.surfaceMove ? this.surfaceTangent : velocity;
    }

    displacement(
        move: IMoveDefinition,
        output: IMoveStateOutput,
        clipSeconds: number,
        deltaSeconds: number,
        yaw: number,
        hasDirectionalInput: boolean
    ): Vector3 | null {
        if (move.motion === "physics") return null;
        if (move.warp?.target === "ledge")
            return this.warpMove === move ? this.ledgeWarpStep(move.warp, output) : null;

        const displacement = MoveKinematics.scratchDisplacement.set(0, 0, 0);
        const contact = this.motor.contact;
        const isBlockedHeadOn = output.previousProgress > 0 && contact.isHeadOn;
        if (move.motion === "rootMotion") {
            if (
                !this.isRootMotionBlocked &&
                isBlockedHeadOn &&
                contact.movedFraction < BODY_CONTACT.stalledFraction &&
                move.tags.includes("dodge")
            ) {
                this.isRootMotionBlocked = true;
                this.machine.forceCancelsOpen();
            }
            if (!this.isRootMotionBlocked) {
                this.animator.sampleRootMotion(
                    move.clip,
                    clipShareAt(move, output.previousProgress) * clipSeconds,
                    clipShareAt(move, output.progress) * clipSeconds,
                    yaw,
                    displacement
                );
                displacement.y = 0;
                displacement.multiplyScalar(move.rootMotionScale);
            }
        } else if (this.momentumSpeed > 0 && output.allowsLocomotion && hasDirectionalInput) {
            this.transferMomentum(yaw);
        } else if (this.momentumSpeed > 0) {
            const reach = move.momentum?.poseReach;
            if (isBlockedHeadOn || (reach !== undefined && this.isLowObstacleAhead(reach, yaw))) {
                this.momentumSpeed = 0;
                if (move.blockedInto) this.machine.startMove(move.blockedInto, true);
            } else {
                forwardFromYaw(yaw, displacement, this.momentumSpeed * deltaSeconds);
                this.momentumSpeed = Math.max(
                    0,
                    this.momentumSpeed - (move.momentum?.deceleration ?? 0) * deltaSeconds
                );
            }
        }

        this.applyWarp(move, output, displacement, deltaSeconds);
        return displacement;
    }

    velocity(
        move: IMoveDefinition | null,
        output: IMoveStateOutput,
        desiredVelocity: Vector3,
        hasDirectionalInput: boolean
    ): Vector3 {
        const surface = move?.alongSurface;
        if (surface && this.surfaceMove === move)
            return this.surfaceVelocity(MoveKinematics.scratchVelocity, surface.press);
        if (output.allowsLocomotion) return desiredVelocity;
        if (!move || move.motion !== "physics") return MoveKinematics.ZERO_VELOCITY;

        const keepsLaunch = (move.launch?.away ?? 0) !== 0 || move.leap !== undefined;
        if (keepsLaunch || !hasDirectionalInput) return this.retainedPhysicsVelocity(move);

        const inputSpeed = horizontalLength(desiredVelocity);
        if (inputSpeed < COMBAT_MOVEMENT.minimumPlanarLength)
            return this.retainedPhysicsVelocity(move);

        const speed = Math.max(horizontalLength(this.motor.velocity), inputSpeed);
        return MoveKinematics.scratchVelocity
            .copy(desiredVelocity)
            .multiplyScalar(speed / inputSpeed);
    }

    stepMove(
        deltaSeconds: number,
        velocity: Vector3,
        displacement: Vector3 | null,
        move: IMoveDefinition | null
    ): void {
        this.motor.setAutostep(this.machine.state === "locomotion");
        this.step(
            deltaSeconds,
            velocity,
            displacement,
            move !== null && move.motion !== "physics",
            move?.gravityScale
        );
        if (displacement && deltaSeconds > 0)
            this.moveVelocity.set(displacement.x / deltaSeconds, 0, displacement.z / deltaSeconds);
        else this.moveVelocity.set(0, 0, 0);
    }

    transferMomentum(yaw: number): void {
        if (this.momentumSpeed <= 0) return;
        forwardFromYaw(yaw, this.motor.velocity, this.momentumSpeed);
        this.momentumSpeed = 0;
    }

    isLowObstacleAhead(reach: number, yaw: number): boolean {
        const forward = forwardFromYaw(yaw, MoveKinematics.scratchForward);
        return (
            this.motor.wallAhead(
                forward.x,
                forward.z,
                reach + BODY_CONTACT.lowProbeMargin,
                BODY_CONTACT.lowProbeHeightFraction,
                COLLISION_GROUPS.character
            ) !== null
        );
    }

    accumulateClipMotion(
        clip: string,
        fromSeconds: number,
        toSeconds: number,
        yaw: number
    ): number {
        const clampedToSeconds = Math.min(toSeconds, this.animator.durationOf(clip));
        const sample = MoveKinematics.scratchClipMotion;
        this.animator.sampleRootMotion(clip, fromSeconds, clampedToSeconds, yaw, sample);
        sample.y = 0;
        this.clipMotion.add(sample);
        return clampedToSeconds;
    }

    addClipMotion(delta: Vector3): void {
        this.clipMotion.x += delta.x;
        this.clipMotion.z += delta.z;
    }

    clearClipMotion(): void {
        this.clipMotion.set(0, 0, 0);
    }

    commitClipMotion(deltaSeconds: number, followsGround: boolean): void {
        const displacement = this.clipMotion;
        if (followsGround && !this.motor.isCollidable && displacement.lengthSq() > 0)
            this.motor.translateOnGround(displacement);
        else this.step(deltaSeconds, MoveKinematics.ZERO_VELOCITY, displacement, false);
        displacement.set(0, 0, 0);
    }

    private retainedPhysicsVelocity(move: IMoveDefinition): Vector3 {
        if (this.motor.isGrounded && move.launch === undefined && move.leap === undefined)
            return MoveKinematics.ZERO_VELOCITY;
        const velocity = this.motor.velocity;
        return MoveKinematics.scratchVelocity.set(velocity.x, 0, velocity.z);
    }

    private step(
        deltaSeconds: number,
        desiredVelocity: Vector3,
        displacement: Vector3 | null,
        followGround: boolean,
        gravityScale = 1
    ): void {
        if (!this.motor.isCollidable) {
            if (displacement && displacement.lengthSq() > 0) this.motor.translate(displacement);
            else this.motor.holdPosition();
            return;
        }

        const request = this.stepRequest;
        request.desiredVelocity = desiredVelocity;
        request.displacement = displacement;
        request.followGround = followGround;
        request.gravityScale = gravityScale;
        this.motor.step(deltaSeconds, request);
    }

    private beginSurface(move: IMoveDefinition): void {
        const surface = move.alongSurface;
        const normal = this.motor.contact.normal;
        const horizontal = horizontalLength(normal);
        if (!surface || horizontal < COMBAT_MOVEMENT.minimumPlanarLength) return;

        const velocity = this.motor.velocity;
        this.surfaceNormal.set(normal.x / horizontal, 0, normal.z / horizontal);
        const into = velocity.x * this.surfaceNormal.x + velocity.z * this.surfaceNormal.z;
        this.surfaceTangent
            .set(velocity.x, 0, velocity.z)
            .addScaledVector(this.surfaceNormal, -into);
        const alongSpeed = this.surfaceTangent.length();
        if (alongSpeed < COMBAT_MOVEMENT.minimumPlanarLength) return;

        this.surfaceTangent.divideScalar(alongSpeed);
        this.surfaceSpeed = Math.max(alongSpeed, surface.speed);
        this.surfaceMove = move;
        this.surfaceVelocity(velocity, surface.press);
    }

    private surfaceVelocity(out: Vector3, press: number): Vector3 {
        return out
            .copy(this.surfaceTangent)
            .multiplyScalar(this.surfaceSpeed)
            .addScaledVector(this.surfaceNormal, -press);
    }

    private beginLedgeWarp(
        move: IMoveDefinition,
        warp: ILedgeWarp,
        carriedX: number,
        carriedZ: number
    ): void {
        const ledge = this.motor.contact.ledge;
        if (!ledge) return;

        const normalLength = horizontalLength(ledge.normal);
        const into = this.warpCarry.set(
            -ledge.normal.x / normalLength,
            0,
            -ledge.normal.z / normalLength
        );
        const carriedSpeed = Math.max(0, carriedX * into.x + carriedZ * into.z);
        const runOn = this.motor.ledgeRunOn(
            Math.min(carriedSpeed * warp.runOn.seconds, warp.runOn.maximum)
        );
        this.warpStart.copy(this.motor.position);
        this.warpEnd.copy(ledge.stand).addScaledVector(into, runOn);
        into.multiplyScalar(carriedSpeed);
        this.warpMove = move;
        this.warpShare = 0;
        this.motor.disableCollision();

        const curve = this.reachCurveOf(move.clip);
        this.reachCurve = curve;
        if (!curve) return;

        this.plantProgress = this.findPlantProgress(curve, warp);
        this.plantShare = this.handShareAt(this.plantProgress);
        this.releaseShare = this.handShareAt(warp.to);
    }

    private findPlantProgress(curve: Float32Array, warp: ILedgeWarp): number {
        let bestProgress = warp.from;
        let bestReach = sampleCurve(curve, bestProgress);
        const lastIndex = curve.length - 1;

        for (let index = 0; index < curve.length; index += 1) {
            const progress = index / lastIndex;
            if (progress < warp.from || progress > warp.to) continue;
            const reach = sampleCurve(curve, progress);
            if (reach > bestReach) {
                bestReach = reach;
                bestProgress = progress;
            }
        }
        return bestProgress;
    }

    private reachCurveOf(clip: string): Float32Array | null {
        const cached = this.reachCurves.get(clip);
        if (cached) return cached;

        const curve = this.animator.measureReachCurve(
            clip,
            REACH_BONES,
            COMBAT_MOVEMENT.ledgeReachSamples
        );
        if (curve) this.reachCurves.set(clip, curve);
        return curve;
    }

    private reachAt(progress: number): number {
        return this.reachCurve ? sampleCurve(this.reachCurve, progress) : 0;
    }

    private handShareAt(progress: number): number {
        const rise = this.warpEnd.y - this.warpStart.y;
        if (!(rise > 0)) return 1;
        return clamp(1 - this.reachAt(progress) / rise, 0, 1);
    }

    private ledgeRiseShare(warp: ILedgeWarp, progress: number): number {
        if (!this.reachCurve) return clamp((progress - warp.from) / (warp.to - warp.from), 0, 1);
        if (progress <= this.plantProgress)
            return (
                this.plantShare *
                clamp(
                    (progress - warp.from) /
                        Math.max(this.plantProgress - warp.from, MoveKinematics.MINIMUM_SPAN),
                    0,
                    1
                )
            );

        const release = clamp(
            (progress - this.plantProgress) /
                Math.max(warp.to - this.plantProgress, MoveKinematics.MINIMUM_SPAN),
            0,
            1
        );
        return clamp(this.handShareAt(progress) + (1 - this.releaseShare) * release, 0, 1);
    }

    private ledgeWarpStep(warp: ILedgeWarp, output: IMoveStateOutput): Vector3 {
        this.warpShare = Math.max(this.warpShare, this.ledgeRiseShare(warp, output.progress));
        return MoveKinematics.scratchDisplacement
            .lerpVectors(this.warpStart, this.warpEnd, this.warpShare)
            .sub(this.motor.position);
    }

    private finishLedgeWarp(): void {
        this.warpMove = null;
        if (
            this.motor.position.distanceToSquared(this.warpEnd) >
            MoveKinematics.WARP_ARRIVAL_SQUARED
        )
            this.motor.teleport(this.warpEnd);
        this.motor.enableCollision();
        this.motor.velocity.copy(this.warpCarry);
    }

    private applyWarp(
        move: IMoveDefinition,
        output: IMoveStateOutput,
        displacement: Vector3,
        deltaSeconds: number
    ): void {
        const warp = move.warp;
        const target = this.warpTarget;
        if (!warp || warp.target === "ledge" || !target || target.isDead) return;

        const from = Math.max(output.previousProgress, warp.from);
        const to = Math.min(output.progress, warp.to);
        if (to <= from) return;

        const direction = MoveKinematics.scratchWarpDirection;
        const centreDistance = horizontalDirection(this.body.position, target.position, direction);
        const gap = centreDistance - target.bodyRadius - this.body.bodyRadius;
        if (centreDistance < 1e-6 || gap > warp.maxDistance) return;

        const shortfall = gap - warp.stopDistance;
        const frameShare = (to - from) / (warp.to - from);
        const clipTravelThisFrame = Math.max(0, displacement.dot(direction));
        const correction = clamp(
            shortfall * frameShare - clipTravelThisFrame,
            -clipTravelThisFrame,
            COMBAT_MOVEMENT.warpMaxSpeed * deltaSeconds
        );
        displacement.addScaledVector(direction, correction);
    }
}

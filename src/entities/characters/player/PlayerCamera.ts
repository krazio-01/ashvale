import RAPIER from "@dimforge/rapier3d-compat";
import type { Ray, World as PhysicsWorld } from "@dimforge/rapier3d-compat";
import { Matrix4, Vector3 } from "three";
import type { Camera, PerspectiveCamera } from "three";
import { CAMERA, CAMERA_SHAKE, KILL_CAMERA, LOCK_CAMERA } from "@/constants/player";
import {
    shortestAngleBetween,
    clamp,
    lerp,
    smoothstep,
    smoothingFactor,
    lerpAngle,
    moveTowards,
    yawFromDirection,
} from "@/lib/helpers";
import { store } from "@/store/store";
import { COLLISION_GROUPS, WORLD } from "@/constants/world";
import { castSurfaceRay } from "@/systems/physics/RapierWorld";
import type { ISurfaceHit, IVector3 } from "@/types/physics";

interface IKillCamShot {
    yaw: number;
    pitch: number;
    distance: number;
}

export class PlayerCamera {
    private static setOrbitDirection(out: Vector3, yaw: number, pitch: number): Vector3 {
        const horizontal = Math.cos(pitch);
        return out.set(Math.sin(yaw) * horizontal, Math.sin(pitch), Math.cos(yaw) * horizontal);
    }

    private static readonly orbitDirection = new Vector3();

    private static readonly candidateShotDirection = new Vector3();

    private static readonly targetPivot = new Vector3();

    private static readonly head = new Vector3();

    private static readonly headToCamera = new Vector3();

    private static readonly lookTarget = new Vector3();

    private static readonly lookRotation = new Matrix4();

    private static readonly MAXIMUM_KILL_CAM_BLEND_STEP_SECONDS = 1 / 30;

    private readonly camera: PerspectiveCamera;
    private readonly physicsWorld: PhysicsWorld;
    private readonly cameraRay: Ray;
    private readonly cameraHit: ISurfaceHit = {
        distance: 0,
        point: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 0 },
        groups: 0,
    };
    private readonly smoothedPivot = new Vector3();
    private readonly blendedPivot = new Vector3();
    private readonly killCamFocus = new Vector3();
    private readonly lockPoint = new Vector3();
    private orbitYaw = 0;
    private orbitPitch = CAMERA.startPitch;
    private followDistance = CAMERA.targetFollowDistance;
    private sprintBlend = 0;
    private ceilingPitch = CAMERA.pitchRange[1];
    private hasPivot = false;
    private fovPunchAmount = 0;
    private isLocked = false;
    private killCamShot: IKillCamShot = { yaw: 0, pitch: 0, distance: 0 };
    private isKillCamActive = false;
    private killCamBlend = 0;
    private shakeLevel = 0;
    private shakeClock = 0;

    constructor(camera: Camera, physicsWorld: PhysicsWorld, startYaw: number) {
        this.camera = camera as PerspectiveCamera;
        this.physicsWorld = physicsWorld;
        this.orbitYaw = startYaw;
        this.cameraRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
    }

    get yaw(): number {
        return this.orbitYaw;
    }

    punchFov(): void {
        this.fovPunchAmount = 1;
    }

    addShake(amount: number): void {
        this.shakeLevel = Math.min(1, this.shakeLevel + amount);
    }

    resetPivot(): void {
        this.hasPivot = false;
    }

    setLockPoint(point: Vector3 | null): void {
        this.isLocked = point !== null;
        if (point) this.lockPoint.copy(point);
    }

    beginKillCam(shot: IKillCamShot, focus: Vector3): void {
        this.killCamShot = shot;
        this.killCamFocus.copy(focus);
        this.isKillCamActive = true;
    }

    setKillCamFocus(focus: Vector3): void {
        this.killCamFocus.copy(focus);
    }

    endKillCam(): void {
        this.isKillCamActive = false;
    }

    isShotClear(focus: Vector3, yaw: number, pitch: number, distance: number): boolean {
        PlayerCamera.setOrbitDirection(PlayerCamera.candidateShotDirection, yaw, pitch);
        return this.castCameraRay(focus, PlayerCamera.candidateShotDirection, distance) === null;
    }

    turnBy(yawDelta: number, pitchDelta: number): void {
        if (this.isLocked || this.killCamBlend > 0) return;
        this.orbitYaw -= yawDelta;
        this.orbitPitch = clamp(
            this.orbitPitch + pitchDelta,
            CAMERA.pitchRange[0],
            CAMERA.pitchRange[1]
        );
    }

    follow(
        deltaSeconds: number,
        targetX: number,
        targetY: number,
        targetZ: number,
        isSprinting: boolean
    ): void {
        this.orbitTowardsLockTarget(deltaSeconds, targetX, targetZ);

        const yawCos = Math.cos(this.orbitYaw);
        const yawSin = Math.sin(this.orbitYaw);
        const head = PlayerCamera.head.set(targetX, targetY + CAMERA.headHeight, targetZ);
        this.trackShoulderPivot(deltaSeconds, head, yawCos, yawSin);

        const blendStepSeconds = this.advanceKillCamBlend(deltaSeconds);
        const weight = smoothstep(0, 1, this.killCamBlend);
        const sprintTarget = isSprinting ? 1 : 0;
        if (this.sprintBlend !== sprintTarget)
            this.sprintBlend = lerp(
                this.sprintBlend,
                sprintTarget,
                smoothingFactor(CAMERA.sprintBlendSmoothing, deltaSeconds)
            );
        let desiredDistance = lerp(
            CAMERA.targetFollowDistance,
            CAMERA.sprintFollowDistance,
            this.sprintBlend
        );
        let yaw = this.orbitYaw;
        let pitch = this.orbitPitch;
        if (weight === 0) {
            this.blendedPivot.copy(this.smoothedPivot);
        } else {
            const shot = this.killCamShot;
            desiredDistance = lerp(desiredDistance, shot.distance, weight);
            yaw = lerpAngle(yaw, shot.yaw, weight);
            pitch = lerp(pitch, shot.pitch, weight);
            this.blendedPivot.lerpVectors(this.smoothedPivot, this.killCamFocus, weight);
        }
        pitch = Math.min(pitch, this.easeCeilingPitch(deltaSeconds, desiredDistance));
        if (weight === 0) {
            const horizontal = Math.cos(pitch);
            PlayerCamera.orbitDirection.set(
                yawSin * horizontal,
                Math.sin(pitch),
                yawCos * horizontal
            );
        } else {
            PlayerCamera.setOrbitDirection(PlayerCamera.orbitDirection, yaw, pitch);
        }

        this.updateFieldOfView(deltaSeconds);

        this.easeToUnobstructedDistance(
            weight > 0 ? blendStepSeconds : deltaSeconds,
            desiredDistance,
            weight > 0
        );

        this.updateCameraTransform(head, desiredDistance, weight);
        this.applyShake(deltaSeconds);
        this.camera.updateMatrixWorld();
    }

    private trackShoulderPivot(
        deltaSeconds: number,
        head: Vector3,
        yawCos: number,
        yawSin: number
    ): void {
        const pivotRise = CAMERA.pivotHeight - CAMERA.headHeight;
        const ceiling = this.castCameraRay(head, WORLD.up, pivotRise + CAMERA.collisionPadding);
        const rise = ceiling ? Math.max(ceiling.distance - CAMERA.collisionPadding, 0) : pivotRise;
        this.trackPivot(
            deltaSeconds,
            head.x + yawCos * CAMERA.shoulderOffset,
            head.y + rise,
            head.z - yawSin * CAMERA.shoulderOffset
        );
    }

    private updateCameraTransform(head: Vector3, desiredDistance: number, weight: number): void {
        this.camera.position
            .copy(this.blendedPivot)
            .addScaledVector(PlayerCamera.orbitDirection, this.followDistance);
        const closeness = clamp(1 - this.followDistance / desiredDistance, 0, 1) * (1 - weight);
        this.camera.quaternion.setFromRotationMatrix(
            PlayerCamera.lookRotation.lookAt(
                this.camera.position,
                PlayerCamera.lookTarget.lerpVectors(this.blendedPivot, head, closeness),
                this.camera.up
            )
        );
    }

    private advanceKillCamBlend(deltaSeconds: number): number {
        const blendStepSeconds = Math.min(
            deltaSeconds,
            PlayerCamera.MAXIMUM_KILL_CAM_BLEND_STEP_SECONDS
        );
        const target = this.isKillCamActive ? 1 : 0;
        if (this.killCamBlend === target) return blendStepSeconds;
        const blendSeconds = this.isKillCamActive
            ? KILL_CAMERA.blendInSeconds
            : KILL_CAMERA.blendOutSeconds;
        this.killCamBlend = moveTowards(this.killCamBlend, target, blendStepSeconds / blendSeconds);
        return blendStepSeconds;
    }

    private updateFieldOfView(deltaSeconds: number): void {
        if (this.fovPunchAmount !== 0)
            this.fovPunchAmount *= Math.exp(-CAMERA.hitPunchDecay * deltaSeconds);
        const fov =
            store.getState().settings.values.fov +
            CAMERA.sprintFovBoost * this.sprintBlend +
            CAMERA.hitPunchFov * this.fovPunchAmount;
        if (fov === this.camera.fov) return;
        this.camera.fov = fov;
        this.camera.updateProjectionMatrix();
    }

    private orbitTowardsLockTarget(deltaSeconds: number, targetX: number, targetZ: number): void {
        if (!this.isLocked) return;

        const desiredYaw = yawFromDirection(targetX - this.lockPoint.x, targetZ - this.lockPoint.z);
        const yawFactor = smoothingFactor(LOCK_CAMERA.yawSmoothing, deltaSeconds);
        const pitchFactor = smoothingFactor(LOCK_CAMERA.pitchSmoothing, deltaSeconds);
        this.orbitYaw += shortestAngleBetween(this.orbitYaw, desiredYaw) * yawFactor;
        this.orbitPitch = lerp(this.orbitPitch, LOCK_CAMERA.pitch, pitchFactor);
    }

    private applyShake(deltaSeconds: number): void {
        if (this.shakeLevel <= 0) return;

        this.shakeClock += deltaSeconds;
        this.shakeLevel = Math.max(0, this.shakeLevel - CAMERA_SHAKE.decay * deltaSeconds);
        if (this.shakeLevel === 0) return;

        const intensity = this.shakeLevel * this.shakeLevel;
        const phase = this.shakeClock * CAMERA_SHAKE.frequency;
        const offsetX = Math.sin(phase) * Math.sin(phase * 0.37 + 1.3);
        const offsetY = Math.sin(phase * 1.21 + 2.1) * Math.sin(phase * 0.53);
        const roll = Math.sin(phase * 0.83 + 0.7);

        this.camera.translateX(offsetX * CAMERA_SHAKE.maxOffset * intensity);
        this.camera.translateY(offsetY * CAMERA_SHAKE.maxOffset * intensity);
        this.camera.rotateZ(roll * CAMERA_SHAKE.maxRoll * intensity);
    }

    private trackPivot(deltaSeconds: number, pivotX: number, pivotY: number, pivotZ: number): void {
        if (!this.hasPivot) {
            this.smoothedPivot.set(pivotX, pivotY, pivotZ);
            this.hasPivot = true;
            return;
        }

        const pivotFactor = smoothingFactor(CAMERA.pivotSmoothing, deltaSeconds);
        this.smoothedPivot.lerp(PlayerCamera.targetPivot.set(pivotX, pivotY, pivotZ), pivotFactor);
    }

    private castCameraRay(
        origin: IVector3,
        direction: IVector3,
        distance: number
    ): ISurfaceHit | null {
        return castSurfaceRay(
            this.physicsWorld,
            this.cameraRay,
            origin,
            direction,
            distance,
            COLLISION_GROUPS.sightLine,
            this.cameraHit,
            undefined,
            false
        );
    }

    private easeCeilingPitch(deltaSeconds: number, distance: number): number {
        const ceiling = this.castCameraRay(this.blendedPivot, WORLD.up, distance);
        const limit = ceiling
            ? Math.asin(clamp((ceiling.distance - CAMERA.collisionPadding) / distance, -1, 1))
            : CAMERA.pitchRange[1];
        if (this.ceilingPitch !== limit)
            this.ceilingPitch = lerp(
                this.ceilingPitch,
                limit,
                smoothingFactor(CAMERA.ceilingSmoothing, deltaSeconds)
            );
        return Math.max(this.ceilingPitch, CAMERA.pitchRange[0]);
    }

    private distanceKeepingHeadInView(distance: number): number {
        if (distance === 0) return 0;
        const head = PlayerCamera.head;
        const towardsCamera = PlayerCamera.headToCamera;
        for (let step = 0; step < CAMERA.headViewSteps; step += 1) {
            const candidate = distance * (1 - step / CAMERA.headViewSteps);
            towardsCamera
                .copy(this.blendedPivot)
                .addScaledVector(PlayerCamera.orbitDirection, candidate)
                .sub(head);
            const length = towardsCamera.length();
            if (length === 0) return candidate;
            towardsCamera.divideScalar(length);
            if (this.castCameraRay(head, towardsCamera, length) === null) return candidate;
        }
        return 0;
    }

    private easeToUnobstructedDistance(
        deltaSeconds: number,
        desiredDistance: number,
        easesInward: boolean
    ): void {
        const hit = this.castCameraRay(
            this.blendedPivot,
            PlayerCamera.orbitDirection,
            desiredDistance
        );
        const unobstructedDistance = this.distanceKeepingHeadInView(
            hit ? Math.max(hit.distance - CAMERA.collisionPadding, 0) : desiredDistance
        );
        const isPullingIn = unobstructedDistance <= this.followDistance;

        if (isPullingIn && !easesInward) {
            this.followDistance = unobstructedDistance;
            return;
        }

        const smoothing =
            unobstructedDistance < desiredDistance
                ? KILL_CAMERA.occlusionPullInSmoothing
                : CAMERA.pullOutSmoothing;
        const easeFactor = smoothingFactor(smoothing, deltaSeconds);
        this.followDistance = lerp(this.followDistance, unobstructedDistance, easeFactor);
    }
}

export function chooseKillCamShot(
    attackerToVictimYaw: number,
    currentYaw: number,
    finisherBodySpan: number,
    isClear: (yaw: number, pitch: number, distance: number) => boolean
): IKillCamShot {
    let bestYaw = currentYaw;
    let bestPitch: number = KILL_CAMERA.fallbackPitch;
    let bestDistance: number = CAMERA.targetFollowDistance;
    let bestScore = Number.POSITIVE_INFINITY;

    for (const candidate of KILL_CAMERA.cameraAngles) {
        const yaw = attackerToVictimYaw + candidate.yawOffset;
        const score = Math.abs(shortestAngleBetween(currentYaw, yaw)) + candidate.penalty;
        if (score >= bestScore) continue;

        const distance = KILL_CAMERA.baseDistance + finisherBodySpan * candidate.distanceScale;
        if (!isClear(yaw, candidate.pitch, distance)) continue;

        bestScore = score;
        bestYaw = yaw;
        bestPitch = candidate.pitch;
        bestDistance = distance;
    }

    return { yaw: bestYaw, pitch: bestPitch, distance: bestDistance };
}

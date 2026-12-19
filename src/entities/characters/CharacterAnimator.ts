import { AnimationClip, AnimationMixer, LinearInterpolant, Matrix3, Matrix4, Vector3 } from "three";
import type { AnimationAction, Interpolant, KeyframeTrack, Object3D } from "three";
import {
    shortestAngleBetween,
    clamp,
    emptyArray,
    lerp,
    smoothstep,
    moveTowards,
    yawFromDirection,
} from "@/lib/helpers";
import { LOG_MESSAGES } from "@/constants/strings";
import { ANIMATOR_TUNING } from "@/constants/characters";

const LOCOMOTION = "locomotion";

const DUPLICATE_CLIPS = new WeakMap<AnimationClip, AnimationClip>();

interface IGaitClip {
    clip: string;
    speed: number;
}

export interface IDirectionalClip {
    clip: string;
    angle: number;
}

interface IIdleVariation {
    clips: readonly string[];
    afterSeconds: number;
    weaponGazeClips?: readonly string[];
}

export interface IFreeLocomotion {
    kind: "free";
    idle: string;
    idleVariation?: IIdleVariation;
    gaits: readonly IGaitClip[];
}

export interface IStrafeLocomotion {
    kind: "strafe";
    idle: string;
    directions: readonly IDirectionalClip[];
    speed: number;
}

export type LocomotionDefinition = IFreeLocomotion | IStrafeLocomotion;

export interface IOneShotOptions {
    fadeSeconds: number;
    loop: boolean;
    timeSetByCaller: boolean;
    playbackRate?: number;
    startSeconds?: number;
}

interface ILocomotionChannel {
    action: AnimationAction;
    slot: number;
    weight: number;
    referenceSpeed: number;
    angle: number;
    synced: boolean;
}

interface IFadingLocomotionChannel {
    slot: number;
    weight: number;
}

type BlendSource = AnimationAction | typeof LOCOMOTION;

export class CharacterAnimator {
    private static readonly scratchRootStart = new Vector3();

    private static readonly scratchSpaceMatrix = new Matrix4();

    private static readonly scratchReachPoint = new Vector3();

    private static nextPosePhase = 0;

    private static safeDurationOf(action: AnimationAction): number {
        return Math.max(action.getClip().duration, 1e-3);
    }

    private readonly root: Object3D;
    private readonly mixer: AnimationMixer;
    private readonly clipsByName = new Map<string, AnimationClip>();
    private readonly actionsByClipName = new Map<string, AnimationAction[]>();
    private readonly allActions: AnimationAction[] = [];
    private readonly rootTracks: ReadonlyMap<string, KeyframeTrack>;
    private readonly rootInterpolants = new Map<string, Interpolant>();
    private readonly rootToBody = new Matrix3();
    private readonly rootSpaceToBody = new Matrix4();
    private readonly hasRootSpace: boolean;
    private readonly warnedClips = new Set<string>();
    private readonly locomotionChannels: ILocomotionChannel[] = [];
    private readonly fadingLocomotionChannels: IFadingLocomotionChannel[] = [];
    private readonly weightsBeforeBlend = new Map<BlendSource, number>();
    private readonly weightsAtBlendStart = new Map<BlendSource, number>();
    private readonly slotByAction = new Map<AnimationAction, number>();
    private weightBySlot = new Float64Array(0);
    private weightedSlots: number[] = [];
    private nextWeightedSlots: number[] = [];
    private locomotion: LocomotionDefinition | null = null;
    private locomotionSwapProgress = 1;
    private blendTarget: BlendSource = LOCOMOTION;
    private blendProgress = 1;
    private blendSeconds = 0;
    private fullyWeightedAction: AnimationAction | null = null;
    private gaitCyclePhase = 0;
    private oneShot: AnimationAction | null = null;
    private oneShotLoops = false;
    private oneShotRate = 1;
    private isOneShotTimeSetByCaller = false;
    private callerTimeFrom = 0;
    private callerTimeTo = 0;
    private inputRight = 0;
    private inputForward = 0;
    private inputSpeed = 0;
    private idleVariant: AnimationAction | null = null;
    private idleVariantBlend = 0;
    private isIdleVariantWeaponGaze = false;
    private idleVariantCount = 0;
    private standingSeconds = 0;
    private readonly posePhase = CharacterAnimator.nextPosePhase++;

    constructor(
        root: Object3D,
        clips: readonly AnimationClip[],
        rootTracks: ReadonlyMap<string, KeyframeTrack>
    ) {
        this.root = root;
        this.mixer = new AnimationMixer(root);
        this.rootTracks = rootTracks;

        const rootSpace = root.getObjectByName("root")?.parent ?? null;
        this.hasRootSpace = rootSpace !== null;
        if (rootSpace) {
            root.updateWorldMatrix(true, true);
            CharacterAnimator.scratchSpaceMatrix
                .copy(root.matrixWorld)
                .invert()
                .multiply(rootSpace.matrixWorld)
                .premultiply(root.matrix);
            this.rootToBody.setFromMatrix4(CharacterAnimator.scratchSpaceMatrix);
            this.rootSpaceToBody.copy(CharacterAnimator.scratchSpaceMatrix);
        }

        for (const clip of clips) this.clipsByName.set(clip.name, clip);
    }

    durationOf(clip: string): number {
        return this.clipFor(clip)?.duration ?? 0;
    }

    get isLookingAtWeapon(): boolean {
        return (
            this.idleVariant !== null && this.idleVariantBlend > 0 && this.isIdleVariantWeaponGaze
        );
    }

    measureReachCurve(
        clip: string,
        boneNames: readonly string[],
        samples: number
    ): Float32Array | null {
        const source = this.clipFor(clip);
        if (!source || !this.hasRootSpace) return null;
        const skeletonRoot = this.root.getObjectByName("root");
        if (!skeletonRoot) return null;

        const copy = skeletonRoot.clone();
        const bones: Object3D[] = [];
        for (const name of boneNames) {
            const bone = copy.getObjectByName(name);
            if (bone) bones.push(bone);
        }
        if (bones.length === 0) return null;

        const mixer = new AnimationMixer(copy);
        mixer.clipAction(source).play();
        const curve = new Float32Array(samples);
        const point = CharacterAnimator.scratchReachPoint;
        for (let index = 0; index < samples; index++) {
            mixer.setTime((source.duration * index) / (samples - 1));
            copy.updateMatrixWorld(true);
            let highest = -Infinity;
            for (let boneIndex = 0; boneIndex < bones.length; boneIndex += 1)
                highest = Math.max(
                    highest,
                    point
                        .setFromMatrixPosition(bones[boneIndex].matrixWorld)
                        .applyMatrix4(this.rootSpaceToBody).y
                );
            curve[index] = highest;
        }
        mixer.uncacheRoot(copy);
        return curve;
    }

    setLocomotion(definition: LocomotionDefinition): void {
        if (definition === this.locomotion) return;

        this.fadeOutLocomotionChannels();
        this.locomotion = definition;
        this.addChannel(definition.idle, 0, 0, false);

        if (definition.kind === "free") {
            for (const gait of definition.gaits) this.addChannel(gait.clip, gait.speed, 0, true);
            return;
        }

        for (const direction of definition.directions)
            this.addChannel(direction.clip, definition.speed, direction.angle, true);
    }

    setLocomotionInput(localRight: number, localForward: number, speed: number): void {
        this.inputRight = localRight;
        this.inputForward = localForward;
        this.inputSpeed = speed;
    }

    playOneShot(clip: string, options: IOneShotOptions): void {
        const action = this.leastUsedActionFor(clip);
        if (!action) return;

        this.oneShot = action;
        this.oneShotLoops = options.loop;
        this.oneShotRate = options.playbackRate ?? 1;
        this.isOneShotTimeSetByCaller = options.timeSetByCaller;
        const startSeconds = options.startSeconds ?? 0;
        action.time = startSeconds;
        this.callerTimeFrom = startSeconds;
        this.callerTimeTo = startSeconds;
        this.startBlend(action, options.fadeSeconds);
    }

    setOneShotTime(clipSeconds: number): void {
        this.callerTimeFrom = this.callerTimeTo;
        this.callerTimeTo = clipSeconds;
    }

    returnToLocomotion(fadeSeconds: number): void {
        this.oneShot = null;
        this.startBlend(LOCOMOTION, fadeSeconds);
    }

    sampleRootMotion(
        clip: string,
        fromSeconds: number,
        toSeconds: number,
        yaw: number,
        out: Vector3
    ): Vector3 {
        out.set(0, 0, 0);

        if (!this.hasRootSpace || toSeconds <= fromSeconds) return out;
        const interpolant = this.rootInterpolantFor(clip);
        if (!interpolant) return out;

        CharacterAnimator.scratchRootStart.fromArray(interpolant.evaluate(fromSeconds));
        out.fromArray(interpolant.evaluate(toSeconds))
            .sub(CharacterAnimator.scratchRootStart)
            .applyMatrix3(this.rootToBody);
        const cosine = Math.cos(yaw);
        const sine = Math.sin(yaw);
        const bodyX = out.x;
        out.x = bodyX * cosine + out.z * sine;
        out.z = out.z * cosine - bodyX * sine;
        return out;
    }

    update(
        deltaSeconds: number,
        interpolationAlpha: number,
        poseStride: number,
        frameIndex: number
    ): void {
        this.advanceBlendTransitions(deltaSeconds);

        const oneShot = this.oneShot;
        if (oneShot) {
            if (this.isOneShotTimeSetByCaller)
                oneShot.time = lerp(this.callerTimeFrom, this.callerTimeTo, interpolationAlpha);
            else this.advanceOneShot(oneShot, deltaSeconds);
        }

        this.advanceLocomotion(deltaSeconds);
        this.applyWeights();
        if ((frameIndex + this.posePhase) % poseStride === 0) this.mixer.update(deltaSeconds);
    }

    dispose(): void {
        this.mixer.stopAllAction();
        this.mixer.uncacheRoot(this.root);
    }

    private advanceBlendTransitions(deltaSeconds: number): void {
        if (this.blendProgress < 1)
            this.blendProgress =
                this.blendSeconds > 0
                    ? moveTowards(this.blendProgress, 1, deltaSeconds / this.blendSeconds)
                    : 1;
        if (this.blendProgress >= 1 && this.weightsBeforeBlend.size > 0)
            this.weightsBeforeBlend.clear();

        if (this.locomotionSwapProgress < 1)
            this.locomotionSwapProgress = moveTowards(
                this.locomotionSwapProgress,
                1,
                deltaSeconds / ANIMATOR_TUNING.locomotionSwapSeconds
            );
        if (this.locomotionSwapProgress >= 1 && this.fadingLocomotionChannels.length)
            this.fadingLocomotionChannels.length = 0;
    }

    private incomingBlendWeight(): number {
        return this.blendProgress === 1 ? 1 : smoothstep(0, 1, this.blendProgress);
    }

    private currentWeightOf(source: BlendSource, incomingWeight: number): number {
        const held = (this.weightsBeforeBlend.get(source) ?? 0) * (1 - incomingWeight);
        return source === this.blendTarget ? held + incomingWeight : held;
    }

    private startBlend(target: BlendSource, fadeSeconds: number): void {
        const incomingWeight = this.incomingBlendWeight();
        const shares = this.weightsAtBlendStart;
        shares.clear();
        for (const source of this.weightsBeforeBlend.keys())
            shares.set(source, this.currentWeightOf(source, incomingWeight));
        shares.set(this.blendTarget, this.currentWeightOf(this.blendTarget, incomingWeight));

        let keptTotal = 0;
        for (const weight of shares.values())
            if (weight > ANIMATOR_TUNING.weightEpsilon) keptTotal += weight;

        this.weightsBeforeBlend.clear();
        for (const [source, weight] of shares)
            if (weight > ANIMATOR_TUNING.weightEpsilon)
                this.weightsBeforeBlend.set(source, weight / keptTotal);

        this.blendTarget = target;
        this.blendSeconds = fadeSeconds;
        this.blendProgress = fadeSeconds > 0 ? 0 : 1;
    }

    private applyWeights(): void {
        const solo =
            this.blendProgress >= 1 && this.blendTarget !== LOCOMOTION ? this.blendTarget : null;
        if (solo && solo === this.fullyWeightedAction) return;
        this.fullyWeightedAction = solo;

        const incomingWeight = this.incomingBlendWeight();
        const locomotionShare = this.currentWeightOf(LOCOMOTION, incomingWeight);
        if (locomotionShare > 0) this.accumulateLocomotionWeights(locomotionShare);

        const outgoingWeight = 1 - incomingWeight;
        for (const [source, weight] of this.weightsBeforeBlend) {
            if (source !== LOCOMOTION) this.addActionWeight(source, weight * outgoingWeight);
        }
        if (this.blendTarget !== LOCOMOTION) this.addActionWeight(this.blendTarget, incomingWeight);

        this.commitWeights();
    }

    private commitWeights(): void {
        const actions = this.allActions;
        const weights = this.weightBySlot;
        const previous = this.weightedSlots;
        const next = this.nextWeightedSlots;

        for (const slot of previous) {
            if (weights[slot] !== 0) continue;
            const action = actions[slot];
            if (action.weight !== 0) action.setEffectiveWeight(0);
        }
        for (const slot of next) {
            const action = actions[slot];
            const weight = weights[slot];
            if (action.weight !== weight) action.setEffectiveWeight(weight);
            weights[slot] = 0;
        }

        emptyArray(previous);
        this.weightedSlots = next;
        this.nextWeightedSlots = previous;
    }

    private accumulateLocomotionWeights(locomotionShare: number): void {
        const swap = this.locomotionSwapProgress;
        const variant = this.idleVariant;
        const channels = this.locomotionChannels;
        for (let index = 0; index < channels.length; index += 1) {
            const channel = channels[index];
            if (channel.weight <= 0) continue;
            const variantShare = index === 0 && variant ? this.idleVariantBlend : 0;
            const weight = channel.weight * locomotionShare * swap;
            this.addSlotWeight(channel.slot, weight * (1 - variantShare));
            if (variant && variantShare > 0) this.addActionWeight(variant, weight * variantShare);
        }
        const fadingShare = 1 - swap;
        for (const retired of this.fadingLocomotionChannels) {
            this.addSlotWeight(retired.slot, retired.weight * locomotionShare * fadingShare);
        }
    }

    private addActionWeight(action: AnimationAction, weight: number): void {
        if (weight > 0) this.addSlotWeight(this.slotByAction.get(action)!, weight);
    }

    private addSlotWeight(slot: number, weight: number): void {
        if (!(weight > 0)) return;
        const weights = this.weightBySlot;
        if (weights[slot] === 0) this.nextWeightedSlots.push(slot);
        weights[slot] += weight;
    }

    private fadeOutLocomotionChannels(): void {
        const swap = this.locomotionSwapProgress;
        const fading = this.fadingLocomotionChannels;
        let keptCount = 0;
        for (let index = 0; index < fading.length; index += 1) {
            const channel = fading[index];
            channel.weight *= 1 - swap;
            if (channel.weight > 0) fading[keptCount++] = channel;
        }
        fading.length = keptCount;

        const variant = this.idleVariant;
        const variantShare = variant ? this.idleVariantBlend : 0;
        for (let index = 0; index < this.locomotionChannels.length; index += 1) {
            const channel = this.locomotionChannels[index];
            const share = index === 0 ? 1 - variantShare : 1;
            this.addFadingChannel(channel.slot, channel.weight * share * swap);
        }
        const idleWeight = this.locomotionChannels[0]?.weight ?? 0;
        if (variant && variantShare > 0) {
            this.addFadingChannel(
                this.slotByAction.get(variant)!,
                idleWeight * variantShare * swap
            );
        }

        this.idleVariant = null;
        this.idleVariantBlend = 0;
        this.standingSeconds = 0;
        this.locomotionChannels.length = 0;
        this.locomotionSwapProgress = fading.length > 0 ? 0 : 1;
    }

    private addFadingChannel(slot: number, weight: number): void {
        if (weight > 0) this.fadingLocomotionChannels.push({ slot, weight });
    }

    private advanceOneShot(action: AnimationAction, step: number): void {
        const duration = CharacterAnimator.safeDurationOf(action);
        const time = action.time + step * this.oneShotRate;
        action.time = this.oneShotLoops ? time % duration : Math.min(time, duration);
    }

    private advanceLocomotion(step: number): void {
        const definition = this.locomotion;
        if (!definition) return;

        this.computeChannelWeights(definition);
        this.advanceIdleVariation(definition, step);

        let phaseRate = 0;
        let syncedWeight = 0;

        for (const channel of this.locomotionChannels) {
            if (!channel.synced || channel.weight <= 0) continue;

            const duration = CharacterAnimator.safeDurationOf(channel.action);

            const rate = clamp(
                this.inputSpeed / channel.referenceSpeed,
                ANIMATOR_TUNING.minPlaybackRate,
                ANIMATOR_TUNING.maxPlaybackRate
            );
            phaseRate += (channel.weight * rate) / duration;
            syncedWeight += channel.weight;
        }

        if (syncedWeight > 0)
            this.gaitCyclePhase = (this.gaitCyclePhase + (phaseRate / syncedWeight) * step) % 1;

        for (const channel of this.locomotionChannels) {
            const action = channel.action;
            const duration = CharacterAnimator.safeDurationOf(action);
            action.time = channel.synced
                ? this.gaitCyclePhase * duration
                : (action.time + step) % duration;
        }
    }

    private advanceIdleVariation(definition: LocomotionDefinition, step: number): void {
        const variation = definition.kind === "free" ? definition.idleVariation : undefined;
        if (!variation) return;

        const standing =
            this.inputSpeed < ANIMATOR_TUNING.movingEpsilon && this.blendTarget === LOCOMOTION;
        const variant = this.idleVariant;

        if (!variant) {
            this.standingSeconds = standing ? this.standingSeconds + step : 0;
            if (this.standingSeconds < variation.afterSeconds) return;

            this.standingSeconds = 0;
            const clip = variation.clips[this.idleVariantCount % variation.clips.length];
            this.idleVariantCount += 1;
            const action = this.actionFor(clip);
            if (!action) return;

            action.time = 0;
            this.idleVariant = action;
            this.idleVariantBlend = 0;
            this.isIdleVariantWeaponGaze = variation.weaponGazeClips?.includes(clip) === true;
            return;
        }

        const duration = variant.getClip().duration;
        variant.time = Math.min(variant.time + step, duration);
        const fadeStep = step / ANIMATOR_TUNING.idleVariantFadeSeconds;
        const fadingOut =
            !standing || duration - variant.time <= ANIMATOR_TUNING.idleVariantFadeSeconds;
        this.idleVariantBlend = moveTowards(this.idleVariantBlend, fadingOut ? 0 : 1, fadeStep);
        if (fadingOut && this.idleVariantBlend === 0) this.idleVariant = null;
    }

    private computeChannelWeights(definition: LocomotionDefinition): void {
        const movingEpsilon = ANIMATOR_TUNING.movingEpsilon;
        const strafeFullSpeed =
            definition.kind === "strafe"
                ? definition.speed * ANIMATOR_TUNING.strafeFullWeightSpeedFraction
                : 0;

        for (const channel of this.locomotionChannels) channel.weight = 0;

        const idle = this.locomotionChannels[0];
        if (!idle) return;

        if (this.inputSpeed < movingEpsilon) {
            idle.weight = 1;
            return;
        }

        if (definition.kind === "free") this.setGaitWeights(idle);
        else this.setDirectionWeights(idle, strafeFullSpeed);
    }

    private setGaitWeights(idle: ILocomotionChannel): void {
        let lower = idle;

        for (let index = 1; index < this.locomotionChannels.length; index += 1) {
            const channel = this.locomotionChannels[index];

            if (this.inputSpeed <= channel.referenceSpeed) {
                const span = channel.referenceSpeed - lower.referenceSpeed;
                const blend = span > 0 ? (this.inputSpeed - lower.referenceSpeed) / span : 1;
                lower.weight = 1 - blend;
                channel.weight = blend;
                return;
            }

            lower = channel;
        }

        lower.weight = 1;
    }

    private setDirectionWeights(idle: ILocomotionChannel, strafeFullSpeed: number): void {
        const angle = yawFromDirection(this.inputRight, this.inputForward);
        let nearest: ILocomotionChannel | null = null;
        let second: ILocomotionChannel | null = null;
        let nearestGap = Number.POSITIVE_INFINITY;
        let secondGap = Number.POSITIVE_INFINITY;

        for (let index = 1; index < this.locomotionChannels.length; index += 1) {
            const channel = this.locomotionChannels[index];

            const gap = Math.abs(shortestAngleBetween(channel.angle, angle));

            if (gap < nearestGap) {
                second = nearest;
                secondGap = nearestGap;
                nearest = channel;
                nearestGap = gap;
            } else if (gap < secondGap) {
                second = channel;
                secondGap = gap;
            }
        }

        if (!nearest) {
            idle.weight = 1;
            return;
        }

        const movingWeight = clamp(this.inputSpeed / strafeFullSpeed, 0, 1);
        const totalGap = nearestGap + secondGap;

        if (!second || totalGap < 1e-5) {
            nearest.weight = movingWeight;
        } else {
            nearest.weight = movingWeight * (secondGap / totalGap);
            second.weight = movingWeight * (nearestGap / totalGap);
        }

        idle.weight = 1 - movingWeight;
    }

    private addChannel(clip: string, referenceSpeed: number, angle: number, synced: boolean): void {
        const action = this.actionFor(clip);
        if (!action) return;

        this.locomotionChannels.push({
            action,
            slot: this.slotByAction.get(action)!,
            weight: 0,
            referenceSpeed,
            angle,
            synced,
        });
    }

    private leastUsedActionFor(clip: string): AnimationAction | null {
        const primary = this.actionFor(clip);
        if (!primary) return null;
        const primaryWeight = primary.getEffectiveWeight();
        if (primaryWeight <= ANIMATOR_TUNING.weightEpsilon) return primary;

        const secondary = this.duplicateActionFor(clip, primary);
        return secondary.getEffectiveWeight() < primaryWeight ? secondary : primary;
    }

    private duplicateActionFor(clip: string, primary: AnimationAction): AnimationAction {
        const slots = this.actionsByClipName.get(clip)!;
        const existing = slots[1];
        if (existing) return existing;

        const source = primary.getClip();
        let duplicate = DUPLICATE_CLIPS.get(source);
        if (!duplicate) {
            duplicate = new AnimationClip(
                source.name,
                source.duration,
                source.tracks,
                source.blendMode
            );
            DUPLICATE_CLIPS.set(source, duplicate);
        }
        const secondary = this.registerManuallyTimedAction(this.mixer.clipAction(duplicate));
        slots[1] = secondary;
        return secondary;
    }

    private actionFor(clip: string): AnimationAction | null {
        const existing = this.actionsByClipName.get(clip)?.[0];
        if (existing) return existing;

        const source = this.clipFor(clip);
        if (!source) return null;

        const action = this.registerManuallyTimedAction(this.mixer.clipAction(source));
        this.actionsByClipName.set(clip, [action]);
        return action;
    }

    private registerManuallyTimedAction(action: AnimationAction): AnimationAction {
        action.timeScale = 0;
        action.setEffectiveWeight(0);
        action.play();
        this.slotByAction.set(action, this.allActions.length);
        this.allActions.push(action);
        if (this.weightBySlot.length < this.allActions.length) {
            const weights = new Float64Array(this.allActions.length * 2);
            weights.set(this.weightBySlot);
            this.weightBySlot = weights;
        }
        return action;
    }

    private clipFor(clip: string): AnimationClip | null {
        const found = this.clipsByName.get(clip);

        if (!found && !this.warnedClips.has(clip)) {
            this.warnedClips.add(clip);
            console.warn(LOG_MESSAGES.missingAnimationClip(clip));
        }

        return found ?? null;
    }

    private rootInterpolantFor(clip: string): Interpolant | null {
        const cached = this.rootInterpolants.get(clip);
        if (cached) return cached;

        const track = this.rootTracks.get(clip);
        if (!track) return null;

        const valueSize = track.getValueSize();
        const interpolant = new LinearInterpolant(
            track.times,
            track.values,
            valueSize,
            new Float32Array(valueSize)
        );
        this.rootInterpolants.set(clip, interpolant);
        return interpolant;
    }
}

import { Bone, Quaternion, Vector3 } from "three";
import type { Object3D } from "three";
import {
    DETAIL_BANDS,
    PROCEDURAL_ANIMATION,
    PROCEDURAL_DETAIL_RANK,
    SKELETON_BONES,
} from "@/constants/characters";
import type { ImpactProfileName } from "@/constants/characters";
import { PHYSICS } from "@/constants/physics";
import { BoneMath } from "@/lib/boneMath";
import {
    BreathingAndLookLayer,
    BladeContactLayer,
    FootPlantingLayer,
    OffHandGripLayer,
    ImpactSpringLayer,
    ProceduralLayer,
} from "@/entities/characters/ProceduralLayers";
import { ClothSimulation } from "@/systems/physics/ClothSimulation";
import type { ICapsuleSource } from "@/types/physics";
import type { IBladeSource, ISurfaceProbe, IProceduralFrame, PoseMode } from "@/types/characters";
import type { Handedness } from "@/types/combat";

export class ProceduralRig {
    private static readonly REACH_SQUARED = DETAIL_BANDS.reach.map((reach) => reach * reach);

    private static bandOf(distanceSquared: number): number {
        const reachSquared = ProceduralRig.REACH_SQUARED;
        for (let band = 0; band < reachSquared.length; band += 1)
            if (distanceSquared <= reachSquared[band]) return band;
        return reachSquared.length;
    }

    readonly frame: IProceduralFrame = {
        deltaSeconds: 0,
        detail: "full",
        physicsDetail: "full",
        weaponHand: "right",
        twoHandGripWeight: 0,
        grounded: false,
        plantFeet: false,
        lookTarget: null,
        surfaceTilt: new Vector3(),
    };
    readonly footPlanting: FootPlantingLayer | null;
    private readonly model: Object3D;
    private readonly pelvis: Object3D | null;
    private readonly impactSprings: ImpactSpringLayer;
    private readonly bladeContact: BladeContactLayer | null;
    private readonly cloth: ClothSimulation | null;
    private readonly layersByRank: ProceduralLayer[][];
    private readonly captureLayersByRank: ProceduralLayer[][];
    private readonly boneRotations: Quaternion[] = [];
    private readonly animatedRotations: Quaternion[] = [];
    private readonly animatedPelvisPosition = new Vector3();
    private isPoseModified = false;
    private previousRank = PROCEDURAL_DETAIL_RANK.none;
    private physicsFreezeSeconds = 0;
    private previousMode: PoseMode = "live";
    private band = 0;

    constructor(model: Object3D, body: Object3D, probe: ISurfaceProbe, clothStepStride: number) {
        this.model = model;
        model.traverse((object) => {
            if (!(object instanceof Bone)) return;
            if (object.name.startsWith(PHYSICS.boneNamePrefix)) return;
            this.boneRotations.push(object.quaternion);
            this.animatedRotations.push(new Quaternion());
        });
        this.pelvis = model.getObjectByName(SKELETON_BONES.pelvis) ?? null;
        this.impactSprings = new ImpactSpringLayer(model);
        const arms = BoneMath.findLimbs(model, SKELETON_BONES.arms);
        this.bladeContact = arms ? new BladeContactLayer(arms) : null;
        this.footPlanting = FootPlantingLayer.create(model, probe);
        const layers: (ProceduralLayer | null)[] = [
            this.impactSprings,
            new BreathingAndLookLayer(model, body),
            this.footPlanting,
            this.bladeContact,
            arms ? new OffHandGripLayer(arms) : null,
        ];
        const boundLayers = layers.filter((layer): layer is ProceduralLayer => layer !== null);
        this.layersByRank = [];
        this.captureLayersByRank = [];
        for (const rank of Object.values(PROCEDURAL_DETAIL_RANK)) {
            const activeLayers = boundLayers.filter(
                (layer) => PROCEDURAL_DETAIL_RANK[layer.minimumDetail] <= rank
            );
            this.layersByRank[rank] = activeLayers;
            this.captureLayersByRank[rank] = activeLayers.filter(
                (layer) =>
                    layer.captureAnimatedPose !== ProceduralLayer.prototype.captureAnimatedPose
            );
        }
        this.cloth = ClothSimulation.create(model, body, probe, clothStepStride);
    }

    applyImpact(push: Vector3, profile: ImpactProfileName, scale = 1): void {
        this.impactSprings.addImpulse(push, profile, scale);
        this.cloth?.applyHitImpulse(push, PROCEDURAL_ANIMATION.impacts[profile].strength * scale);
    }

    beginBladeContact(
        own: IBladeSource,
        other: IBladeSource,
        hand: Handedness,
        maxCorrection: number
    ): void {
        this.bladeContact?.begin(own, other, hand, maxCorrection);
    }

    restoreAnimatedPose(): void {
        if (!this.isPoseModified) return;
        const { boneRotations, animatedRotations } = this;
        for (let index = 0; index < boneRotations.length; index++)
            boneRotations[index].copy(animatedRotations[index]);
        if (this.pelvis) this.pelvis.position.copy(this.animatedPelvisPosition);
        this.isPoseModified = false;
    }

    freezePhysics(seconds: number): void {
        this.physicsFreezeSeconds = seconds;
    }

    get poseStride(): number {
        return DETAIL_BANDS.poseStride[this.band];
    }

    selectDetailBand(distanceSquared: number): void {
        this.band = ProceduralRig.bandOf(distanceSquared);
    }

    beginFrame(realDeltaSeconds: number, timeScale: number, mode: PoseMode): IProceduralFrame {
        const frame = this.frame;
        const band = this.band;
        frame.deltaSeconds = realDeltaSeconds * timeScale;
        frame.detail = mode === "live" ? DETAIL_BANDS.animation[band] : "none";
        frame.physicsDetail = DETAIL_BANDS.physics[band];
        if (this.physicsFreezeSeconds > 0) {
            this.physicsFreezeSeconds -= realDeltaSeconds;
            frame.physicsDetail = "frozen";
        }
        if (mode === "finisher" && this.previousMode !== "finisher") this.resetPhysics();
        this.previousMode = mode;
        return frame;
    }

    update(): void {
        const frame = this.frame;
        const rank = PROCEDURAL_DETAIL_RANK[frame.detail];
        const previousRank = this.previousRank;
        this.previousRank = rank;
        if (rank < previousRank) this.resetDroppedLayers(rank, previousRank);
        const isPoseCurrent = rank !== PROCEDURAL_DETAIL_RANK.none;
        if (isPoseCurrent) this.updatePose(frame, rank, previousRank);
        this.cloth?.update(frame.deltaSeconds, frame.physicsDetail, isPoseCurrent);
    }

    attachCapsule(slot: number, source: ICapsuleSource): void {
        this.cloth?.attachCapsule(slot, source);
    }

    resetPhysics(): void {
        this.cloth?.reset();
    }

    private resetDroppedLayers(rank: number, previousRank: number): void {
        const activeLayers = this.layersByRank[previousRank];
        for (const layer of activeLayers)
            if (rank < PROCEDURAL_DETAIL_RANK[layer.minimumDetail]) layer.reset();
    }

    private updatePose(frame: IProceduralFrame, rank: number, previousRank: number): void {
        const { boneRotations, animatedRotations } = this;
        for (let index = 0; index < boneRotations.length; index++)
            animatedRotations[index].copy(boneRotations[index]);
        if (this.pelvis) this.animatedPelvisPosition.copy(this.pelvis.position);
        this.isPoseModified = true;
        this.model.updateWorldMatrix(true, true);

        const activeLayers = this.layersByRank[rank];
        if (rank > previousRank) {
            for (const layer of activeLayers) {
                if (previousRank < PROCEDURAL_DETAIL_RANK[layer.minimumDetail]) layer.reset();
                layer.captureAnimatedPose(frame);
            }
        } else {
            for (const layer of this.captureLayersByRank[rank]) layer.captureAnimatedPose(frame);
        }
        for (const layer of activeLayers) layer.apply(frame);
    }
}

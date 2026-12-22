import type { Document } from "@gltf-transform/core";
import { Object3D, Quaternion, Vector3 } from "three";
import { HAND_BONES, SKELETON_BONES } from "@/constants/characters";
import { PLAYER_STARTING_WEAPON } from "@/constants/player";
import { metresToUnits } from "@/constants/world";
import { BoneMath } from "@/lib/boneMath";
import { clamp } from "@/lib/helpers";
import type { ILimb } from "@/types/characters";
import type { Handedness } from "@/types/combat";

const BLADE_METRES = PLAYER_STARTING_WEAPON.worldLength / metresToUnits(1);

export const SIDES = ["left", "right"] as const satisfies readonly Handedness[];

const KNUCKLES = bySide((side) => {
    const { indexBase, middleBase, ringBase, pinkyBase } = HAND_BONES[side];
    return [indexBase, middleBase, ringBase, pinkyBase];
});

const BLADE_CLEARANCE = { metres: 0.02, softness: 0.08, steepest: 0.98, flattest: 0.05 };

const CERTAIN_BEND_METRES = 0.06;

export interface IPose {
    rotations: Map<string, Quaternion>;
    root: Vector3;
    pelvis: Vector3;
}

export interface IFootTarget {
    position: Vector3;
    rotation: Quaternion;
}

interface IBlade {
    grip: Vector3;
    direction: Vector3;
    tip: Vector3;
}

export class PoseRig {
    private readonly scene = new Object3D();
    private readonly bones: Object3D[] = [];
    private readonly rest = new Map<string, IFootTarget>();
    private readonly byName = new Map<string, Object3D>();
    private readonly legs: Record<Handedness, ILimb>;
    private readonly arms: Record<Handedness, ILimb>;

    constructor(document: Document) {
        const objects = new Map(
            document
                .getRoot()
                .listNodes()
                .map((node) => {
                    const object = new Object3D();
                    object.name = node.getName();
                    object.position.fromArray(node.getTranslation());
                    object.quaternion.fromArray(node.getRotation());
                    object.scale.fromArray(node.getScale());
                    return [node, object] as const;
                })
        );
        for (const [node, object] of objects) {
            const parent = node.getParentNode();
            (parent ? objects.get(parent) : this.scene)?.add(object);
        }
        this.scene.traverse((object) => this.byName.set(object.name, object));
        this.bone(SKELETON_BONES.root).traverse((bone) => {
            this.bones.push(bone);
            this.rest.set(bone.name, {
                position: bone.position.clone(),
                rotation: bone.quaternion.clone(),
            });
        });
        this.legs = this.findLimbs(SKELETON_BONES.legs);
        this.arms = this.findLimbs(SKELETON_BONES.arms);
    }

    private findLimbs(names: Parameters<typeof BoneMath.findLimbs>[1]): Record<Handedness, ILimb> {
        const limbs = BoneMath.findLimbs(this.scene, names);
        if (!limbs) throw new Error(`the baked skeleton lacks a limb of ${JSON.stringify(names)}`);
        return limbs;
    }

    private static bendOf({ upper, lower, end }: ILimb): Vector3 {
        const root = BoneMath.worldPosition(upper, new Vector3());
        const reach = BoneMath.worldPosition(end, new Vector3()).sub(root).normalize();
        const joint = BoneMath.worldPosition(lower, new Vector3()).sub(root);
        return joint.addScaledVector(reach, -joint.dot(reach));
    }

    private static steadyBendOf(limb: ILimb, fallback: Vector3): Vector3 {
        const bend = PoseRig.bendOf(limb);
        const certainty = clamp(bend.length() / CERTAIN_BEND_METRES, 0, 1);
        return bend
            .setLength(certainty)
            .addScaledVector(fallback, (1 - certainty) / fallback.length());
    }

    get boneNames(): string[] {
        return this.bones.map((bone) => bone.name);
    }

    bone(name: string): Object3D {
        const bone = this.byName.get(name);
        if (!bone) throw new Error(`the baked skeleton has no ${name} bone`);
        return bone;
    }

    restOf(name: string): IFootTarget {
        const rest = this.rest.get(name);
        if (!rest) throw new Error(`the baked skeleton has no ${name} bone`);
        return rest;
    }

    apply(pose: IPose): void {
        for (const bone of this.bones) {
            bone.quaternion.copy(rotationIn(pose, bone.name));
            bone.position.copy(this.restOf(bone.name).position);
        }
        this.bone(SKELETON_BONES.root).position.copy(pose.root);
        this.bone(SKELETON_BONES.pelvis).position.copy(pose.pelvis);
        this.scene.updateMatrixWorld(true);
    }

    applyRest(): void {
        for (const bone of this.bones) {
            const { position, rotation } = this.restOf(bone.name);
            bone.position.copy(position);
            bone.quaternion.copy(rotation);
        }
        this.scene.updateMatrixWorld(true);
    }

    capture(): IPose {
        return {
            rotations: new Map(this.bones.map((bone) => [bone.name, bone.quaternion.clone()])),
            root: this.bone(SKELETON_BONES.root).position.clone(),
            pelvis: this.bone(SKELETON_BONES.pelvis).position.clone(),
        };
    }

    position(name: string): Vector3 {
        return BoneMath.worldPosition(this.bone(name), new Vector3());
    }

    rotation(name: string): Quaternion {
        return BoneMath.worldRotation(this.bone(name), new Quaternion());
    }

    place(name: string, world: Vector3): void {
        const bone = this.bone(name);
        bone.position.copy(bone.parent ? bone.parent.worldToLocal(world.clone()) : world);
        bone.updateMatrixWorld(true);
    }

    turnTo(name: string, world: Quaternion): void {
        const bone = this.bone(name);
        BoneMath.setWorldRotation(bone, world);
        bone.updateMatrixWorld(true);
    }

    turnBy(name: string, axis: Vector3, radians: number): void {
        BoneMath.rotateByRotationVector(this.bone(name), axis.clone().multiplyScalar(radians));
    }

    shoulderYaw(): number {
        const { left, right } = this.arms;
        const across = BoneMath.worldPosition(left.upper, new Vector3()).sub(
            BoneMath.worldPosition(right.upper, new Vector3())
        );
        return Math.atan2(-across.z, across.x);
    }

    foot(side: Handedness): IFootTarget {
        const { name } = this.legs[side].end;
        return { position: this.position(name), rotation: this.rotation(name) };
    }

    kneeBend(side: Handedness): Vector3 {
        return PoseRig.bendOf(this.legs[side]);
    }

    plantFoot(
        side: Handedness,
        { position, rotation }: IFootTarget,
        knee = PoseRig.steadyBendOf(this.legs[side], BoneMath.FORWARD)
    ): void {
        BoneMath.solveLimbIk(this.legs[side], position, rotation, 1, knee);
    }

    blade(side: Handedness = "right"): IBlade {
        const knuckles = KNUCKLES[side].map((name) => this.position(name));
        const direction = knuckles[0]
            .clone()
            .sub(knuckles[knuckles.length - 1])
            .normalize();
        const grip = knuckles
            .reduce((sum, knuckle) => sum.add(knuckle), new Vector3())
            .divideScalar(knuckles.length);
        return { grip, direction, tip: grip.clone().addScaledVector(direction, BLADE_METRES) };
    }

    keepBladeAboveGround(): void {
        const { grip, direction, tip } = this.blade();
        const heading = PoseRig.clearOfGround(grip, direction, tip);
        const hand = SKELETON_BONES.hands.right;
        this.turnTo(
            hand,
            new Quaternion().setFromUnitVectors(direction, heading).multiply(this.rotation(hand))
        );
    }

    static clearOfGround(
        grip: Vector3,
        direction: Vector3,
        tip = grip.clone().addScaledVector(direction, BLADE_METRES)
    ): Vector3 {
        const { metres, softness, steepest, flattest } = BLADE_CLEARANCE;
        const softEdge = metres + softness;
        if (tip.y >= softEdge) return direction;
        const height = metres + softness * Math.exp((tip.y - softEdge) / softness);
        const slope = clamp((height - grip.y) / BLADE_METRES, -steepest, steepest);
        const heading = new Vector3(direction.x, 0, direction.z);
        if (heading.length() < flattest) heading.copy(BoneMath.FORWARD);
        return heading.setLength(Math.sqrt(1 - slope * slope)).setY(slope);
    }
}

export function bySide<Value>(valueOf: (side: Handedness) => Value): Record<Handedness, Value> {
    return { left: valueOf("left"), right: valueOf("right") };
}

export function rotationIn(pose: IPose, bone: string): Quaternion {
    const rotation = pose.rotations.get(bone);
    if (!rotation) throw new Error(`the pose has no rotation for ${bone}`);
    return rotation;
}

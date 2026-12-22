import { Quaternion, Vector3 } from "three";
import type { Object3D } from "three";
import { PROCEDURAL_ANIMATION, PROCEDURAL_EPSILON } from "@/constants/characters";
import { clamp } from "@/lib/helpers";
import type { ILimb } from "@/types/characters";
import type { Handedness } from "@/types/combat";

type LimbNames = readonly [string, string, string];

export class BoneMath {
    static readonly UP = new Vector3(0, 1, 0);
    static readonly FORWARD = new Vector3(0, 0, 1);

    private static readonly decomposed = { position: new Vector3(), scale: new Vector3() };
    private static readonly rotation = {
        parent: new Quaternion(),
        world: new Quaternion(),
        turn: new Quaternion(),
        turnAxis: new Vector3(),
    };
    private static readonly limb = {
        root: new Vector3(),
        joint: new Vector3(),
        tip: new Vector3(),
        goal: new Vector3(),
        reach: new Vector3(),
        bendAxis: new Vector3(),
        bent: new Vector3(),
        from: new Vector3(),
        to: new Vector3(),
        swing: new Quaternion(),
        endRotation: new Quaternion(),
    };
    private static readonly chain: Object3D[] = [];

    static findBones(model: Object3D, names: readonly string[]): Object3D[] {
        const bones: Object3D[] = [];
        for (const name of names) {
            const bone = model.getObjectByName(name);
            if (bone) bones.push(bone);
        }
        return bones;
    }

    private static findLimb(model: Object3D, names: LimbNames): ILimb | null {
        const upper = model.getObjectByName(names[0]);
        if (!upper) return null;
        const lower = model.getObjectByName(names[1]);
        if (!lower) return null;
        const end = model.getObjectByName(names[2]);
        return end ? { upper, lower, end, bend: new Vector3() } : null;
    }

    static findLimbs(
        model: Object3D,
        names: Record<Handedness, LimbNames>
    ): Record<Handedness, ILimb> | null {
        const left = BoneMath.findLimb(model, names.left);
        if (!left) return null;
        const right = BoneMath.findLimb(model, names.right);
        return right ? { left, right } : null;
    }

    static hierarchyDepth(bone: Object3D): number {
        let depth = 0;
        for (let parent = bone.parent; parent; parent = parent.parent) depth++;
        return depth;
    }

    static worldPosition(object: Object3D, out: Vector3): Vector3 {
        return out.setFromMatrixPosition(object.matrixWorld);
    }

    static worldRotation(object: Object3D, out: Quaternion): Quaternion {
        const { position, scale } = BoneMath.decomposed;
        object.matrixWorld.decompose(position, out, scale);
        return out;
    }

    static setWorldRotation(bone: Object3D, world: Quaternion): void {
        const { parent } = BoneMath.rotation;
        if (bone.parent) BoneMath.worldRotation(bone.parent, parent).invert();
        else parent.identity();
        bone.quaternion.multiplyQuaternions(parent, world);
    }

    private static rotateInWorld(bone: Object3D, rotation: Quaternion): void {
        BoneMath.setWorldRotation(
            bone,
            BoneMath.worldRotation(bone, BoneMath.rotation.world).premultiply(rotation)
        );
    }

    private static updateChain(from: Object3D, to: Object3D | null): void {
        const { chain } = BoneMath;
        for (let bone = to; bone && bone !== from; bone = bone.parent) chain.push(bone);
        from.updateWorldMatrix(false, false);
        for (let bone = chain.pop(); bone; bone = chain.pop()) bone.updateWorldMatrix(false, false);
    }

    private static updateBranches(from: Object3D, to: Object3D): void {
        to.updateMatrixWorld(true);
        for (
            let bone = to, parent = to.parent;
            parent && bone !== from;
            bone = parent, parent = parent.parent
        )
            for (const sibling of parent.children)
                if (sibling !== bone) sibling.updateMatrixWorld(true);
    }

    static rotationFromVector(turn: Vector3, out: Quaternion): Quaternion {
        const angle = turn.length();
        return out.setFromAxisAngle(
            BoneMath.rotation.turnAxis.copy(turn).divideScalar(angle || 1),
            angle
        );
    }

    static rotateByRotationVector(bone: Object3D, turn: Vector3): void {
        if (turn.length() < PROCEDURAL_EPSILON.turnRadians) return;
        BoneMath.rotateInWorld(bone, BoneMath.rotationFromVector(turn, BoneMath.rotation.turn));
        bone.updateMatrixWorld(true);
    }

    static solveLimbIk(
        limb: ILimb,
        target: Vector3,
        endRotation: Quaternion,
        weight: number,
        bendTowards?: Vector3
    ): void {
        if (weight <= 0) return;
        const { upper, lower, end, bend } = limb;
        const { root, joint, tip, goal, reach, bendAxis, bent, from, to, swing } = BoneMath.limb;
        BoneMath.worldPosition(upper, root);
        BoneMath.worldPosition(lower, joint);
        BoneMath.worldPosition(end, tip);
        BoneMath.worldRotation(end, BoneMath.limb.endRotation).slerp(endRotation, weight);
        goal.copy(tip).lerp(target, weight);

        const upperLength = joint.distanceTo(root);
        const lowerLength = tip.distanceTo(joint);
        reach.subVectors(goal, root);
        const reachLength = reach.length();
        const distance = clamp(
            reachLength,
            PROCEDURAL_EPSILON.reach,
            (upperLength + lowerLength) * PROCEDURAL_ANIMATION.ik.reachLimit
        );
        reach.divideScalar(reachLength || 1);

        from.subVectors(joint, root);
        if (bendTowards) bendAxis.crossVectors(reach, bendTowards);
        else bendAxis.subVectors(tip, root).cross(from);
        bendAxis.addScaledVector(reach, -bendAxis.dot(reach));
        if (bendAxis.lengthSq() > PROCEDURAL_EPSILON.bend) bend.copy(bendAxis).normalize();
        else if (bend.lengthSq() > PROCEDURAL_EPSILON.bend) bendAxis.copy(bend);
        else bendAxis.crossVectors(reach, BoneMath.UP);
        bendAxis.addScaledVector(reach, -bendAxis.dot(reach)).normalize();
        const elbowCosine = clamp(
            (upperLength * upperLength + distance * distance - lowerLength * lowerLength) /
                (2 * upperLength * distance),
            -1,
            1
        );
        bent.copy(reach).applyAxisAngle(bendAxis, Math.acos(elbowCosine));

        from.normalize();
        swing.setFromUnitVectors(from, bent);
        BoneMath.rotateInWorld(upper, swing);
        BoneMath.updateChain(upper, end);

        BoneMath.worldPosition(lower, joint);
        BoneMath.worldPosition(end, tip);
        from.subVectors(tip, joint).normalize();
        to.copy(root).addScaledVector(reach, distance).sub(joint).normalize();
        swing.setFromUnitVectors(from, to);
        BoneMath.rotateInWorld(lower, swing);
        BoneMath.updateChain(lower, end.parent);

        BoneMath.setWorldRotation(end, BoneMath.limb.endRotation);
        BoneMath.updateBranches(upper, end);
    }
}

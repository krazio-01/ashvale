import { Matrix4, Quaternion, SkinnedMesh, Vector3 } from "three";
import type { Bone, Object3D, Skeleton } from "three";
import { PHYSICS } from "@/constants/physics";
import { sheetTangents } from "@/systems/physics/ClothBody";
import type { IPhysicsBinding, IPhysicsBodyDefinition, IPhysicsDefinition } from "@/types/physics";
import { ERRORS } from "@/constants/strings";

interface ISkinBone {
    bone: Object3D;
    inverse: Matrix4;
    matrix: Matrix4;
    used: boolean;
}

interface ISkinBlend {
    matrix: Matrix4;
    influences: { matrix: Matrix4; weight: number }[];
}

interface IBodyBinding {
    columns: number;
    rows: number;
    bones: Object3D[];
    nodeBindWorld: Matrix4[];
    nodeSkin: Matrix4[];
    blends: ISkinBlend[];
    restPositions: Float64Array;
    restNormals: Float64Array;
    homes: Float64Array;
    normals: Float64Array;
    nodesOnAttachment: Matrix4[];
}

export class SkeletonBinding implements IPhysicsBinding {
    private static readonly DEGENERATE_LENGTH_SQ = PHYSICS.epsilon.geometry;
    private static readonly SKIN_INFLUENCES = 4;

    private static readonly scratchBasisDown = new Vector3();
    private static readonly scratchBasisAcross = new Vector3();
    private static readonly scratchBasisNormal = new Vector3();
    private static readonly scratchBasisMatrix = new Matrix4();
    private static readonly scratchPoint = new Vector3();
    private static readonly scratchHomeDown = new Vector3();
    private static readonly scratchHomeAcross = new Vector3();
    private static readonly scratchRotationMatrix = new Matrix4();
    private static readonly scratchHomeRotation = new Quaternion();
    private static readonly scratchDelta = new Quaternion();
    private static readonly scratchScale = new Vector3();
    private static readonly scratchAttachInverse = new Matrix4();
    private static readonly scratchSkin = new Matrix4();

    private static basisQuaternion(across: Vector3, down: Vector3, out: Quaternion): Quaternion {
        const x = SkeletonBinding.scratchBasisAcross;
        const y = SkeletonBinding.scratchBasisDown;
        const z = SkeletonBinding.scratchBasisNormal;
        if (down.lengthSq() < SkeletonBinding.DEGENERATE_LENGTH_SQ) y.set(0, -1, 0);
        else y.copy(down).normalize();
        x.copy(across).addScaledVector(y, -across.dot(y));
        if (x.lengthSq() < SkeletonBinding.DEGENERATE_LENGTH_SQ) {
            if (Math.abs(y.x) > 0.9) x.set(0, 1, 0);
            else x.set(1, 0, 0);
            x.addScaledVector(y, -x.dot(y));
        }
        x.normalize();
        z.crossVectors(x, y);
        return out.setFromRotationMatrix(SkeletonBinding.scratchBasisMatrix.makeBasis(x, y, z));
    }

    private static composeAnimatedNode(body: IBodyBinding, node: number): Matrix4 {
        return body.bones[node].matrixWorld.multiplyMatrices(
            body.nodeSkin[node],
            body.nodeBindWorld[node]
        );
    }

    private readonly model: Object3D;
    private readonly definition: IPhysicsDefinition;
    private readonly attachBones: Object3D[];
    private readonly colliderBones: Object3D[];
    private readonly referenceBone: Object3D;
    private readonly skinBones: ISkinBone[] = [];
    private readonly bodies: IBodyBinding[];
    private skinReady = false;
    private homesReady = false;

    constructor(model: Object3D, definition: IPhysicsDefinition) {
        this.model = model;
        this.definition = definition;
        const byName = new Map<string, Object3D>();
        const skeletons: Skeleton[] = [];
        model.traverse((bone) => {
            if (bone instanceof SkinnedMesh) skeletons.push(bone.skeleton);
            if (!byName.has(bone.name)) byName.set(bone.name, bone);
        });
        const find = (name: string): Object3D => {
            const bone = byName.get(name);
            if (!bone) throw new Error(ERRORS.physicsBoneMissing(name));
            return bone;
        };
        const firstNode = find(definition.bodies[0].nodeBones[0]);
        const skeleton = skeletons.find((candidate) => candidate.bones.includes(firstNode as Bone));
        if (!skeleton) throw new Error(ERRORS.latticeWithoutSkin);
        this.referenceBone = find(definition.referenceBone);
        const inverses = new Map<Object3D, Matrix4>();
        skeleton.bones.forEach((bone, index) => {
            if (!inverses.has(bone)) inverses.set(bone, skeleton.boneInverses[index]);
        });
        const slots = new Map<string, number>();
        this.attachBones = definition.bodies.map((body) => find(body.attachBone));
        this.colliderBones = definition.colliders.map((collider) => find(collider.bone));
        this.bodies = definition.bodies.map((body) => this.bindBody(body, inverses, find, slots));
        this.skinBones = this.skinBones.filter((skin) => skin.used);
        for (const body of this.bodies)
            for (const bone of body.bones) {
                bone.matrixAutoUpdate = false;
                bone.matrixWorldAutoUpdate = false;
            }
    }

    prepareFrame(includeHomes = true, isPoseCurrent = false): void {
        if (!isPoseCurrent) this.model.updateWorldMatrix(true, true);
        let changed = !this.skinReady;
        const current = SkeletonBinding.scratchSkin;
        for (const skin of this.skinBones) {
            current.multiplyMatrices(skin.bone.matrixWorld, skin.inverse);
            if (current.equals(skin.matrix)) continue;
            skin.matrix.copy(current);
            changed = true;
        }
        if (changed) {
            for (const body of this.bodies)
                for (const blend of body.blends) SkeletonBinding.blendSkin(blend);
            this.skinReady = true;
            this.homesReady = false;
        }
        if (!includeHomes || this.homesReady) return;
        for (const body of this.bodies)
            for (let node = 0; node < body.nodeSkin.length; node++) this.placeHome(body, node);
        this.homesReady = true;
    }

    referenceWorld(outPosition: Vector3, outRotation: Quaternion): void {
        this.referenceBone.matrixWorld.decompose(
            outPosition,
            outRotation,
            SkeletonBinding.scratchScale
        );
    }

    unitScale(bodyIndex: number): number {
        return this.attachBones[bodyIndex].matrixWorld.getMaxScaleOnAxis();
    }

    homeWorld(
        bodyIndex: number,
        nodeIndex: number,
        outPosition: Vector3,
        outNormal: Vector3
    ): void {
        const body = this.bodies[bodyIndex];
        outPosition.fromArray(body.homes, nodeIndex * 3);
        outNormal.fromArray(body.normals, nodeIndex * 3);
    }

    colliderWorld(colliderIndex: number, outStart: Vector3, outEnd: Vector3): number {
        const collider = this.definition.colliders[colliderIndex];
        const bone = this.colliderBones[colliderIndex];
        outStart.fromArray(collider.start).applyMatrix4(bone.matrixWorld);
        outEnd.fromArray(collider.end).applyMatrix4(bone.matrixWorld);
        return collider.radius * bone.matrixWorld.getMaxScaleOnAxis();
    }

    writeAnimatedNode(bodyIndex: number, nodeIndex: number): void {
        SkeletonBinding.composeAnimatedNode(this.bodies[bodyIndex], nodeIndex);
    }

    writeNode(
        bodyIndex: number,
        nodeIndex: number,
        position: Vector3,
        down: Vector3,
        across: Vector3
    ): void {
        const body = this.bodies[bodyIndex];
        sheetTangents(
            body,
            nodeIndex,
            body.homes,
            0,
            SkeletonBinding.scratchHomeDown,
            SkeletonBinding.scratchHomeAcross
        );
        SkeletonBinding.basisQuaternion(
            SkeletonBinding.scratchHomeAcross,
            SkeletonBinding.scratchHomeDown,
            SkeletonBinding.scratchHomeRotation
        ).invert();
        SkeletonBinding.basisQuaternion(across, down, SkeletonBinding.scratchDelta).multiply(
            SkeletonBinding.scratchHomeRotation
        );
        const world = SkeletonBinding.composeAnimatedNode(body, nodeIndex);
        world.premultiply(
            SkeletonBinding.scratchRotationMatrix.makeRotationFromQuaternion(
                SkeletonBinding.scratchDelta
            )
        );
        SkeletonBinding.scratchPoint
            .fromArray(body.homes, nodeIndex * 3)
            .applyQuaternion(SkeletonBinding.scratchDelta);
        world.elements[12] += position.x - SkeletonBinding.scratchPoint.x;
        world.elements[13] += position.y - SkeletonBinding.scratchPoint.y;
        world.elements[14] += position.z - SkeletonBinding.scratchPoint.z;
    }

    pinNodesToAttachments(): void {
        const inverse = SkeletonBinding.scratchAttachInverse;
        for (let bodyIndex = 0; bodyIndex < this.bodies.length; bodyIndex++) {
            const body = this.bodies[bodyIndex];
            const local = body.nodesOnAttachment;
            inverse.copy(this.attachBones[bodyIndex].matrixWorld).invert();
            for (let node = 0; node < body.bones.length; node++)
                local[node].multiplyMatrices(inverse, body.bones[node].matrixWorld);
        }
    }

    moveNodesWithAttachments(isPoseCurrent: boolean): void {
        if (!isPoseCurrent) this.model.updateWorldMatrix(true, true);
        for (let bodyIndex = 0; bodyIndex < this.bodies.length; bodyIndex++) {
            const body = this.bodies[bodyIndex];
            const attachment = this.attachBones[bodyIndex].matrixWorld;
            const local = body.nodesOnAttachment;
            for (let node = 0; node < body.bones.length; node++)
                body.bones[node].matrixWorld.multiplyMatrices(attachment, local[node]);
        }
    }

    private static blendSkin({ matrix, influences }: ISkinBlend): void {
        const out = matrix.elements;
        const count = out.length;
        if (!influences.length) {
            out.fill(0);
            return;
        }
        const first = influences[0].matrix.elements;
        const firstWeight = influences[0].weight;
        if (influences.length === 1) {
            for (let element = 0; element < count; element++)
                out[element] = first[element] * firstWeight;
            return;
        }
        const second = influences[1].matrix.elements;
        const secondWeight = influences[1].weight;
        if (influences.length === 2) {
            for (let element = 0; element < count; element++)
                out[element] = first[element] * firstWeight + second[element] * secondWeight;
            return;
        }
        const third = influences[2].matrix.elements;
        const thirdWeight = influences[2].weight;
        if (influences.length === 3) {
            for (let element = 0; element < count; element++)
                out[element] =
                    first[element] * firstWeight +
                    second[element] * secondWeight +
                    third[element] * thirdWeight;
            return;
        }
        const fourth = influences[3].matrix.elements;
        const fourthWeight = influences[3].weight;
        for (let element = 0; element < count; element++)
            out[element] =
                first[element] * firstWeight +
                second[element] * secondWeight +
                third[element] * thirdWeight +
                fourth[element] * fourthWeight;
    }

    private placeHome(body: IBodyBinding, node: number): void {
        const e = body.nodeSkin[node].elements;
        const offset = node * 3;
        const x = body.restPositions[offset];
        const y = body.restPositions[offset + 1];
        const z = body.restPositions[offset + 2];
        const w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
        body.homes[offset] = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w;
        body.homes[offset + 1] = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w;
        body.homes[offset + 2] = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w;

        const rx = body.restNormals[offset];
        const ry = body.restNormals[offset + 1];
        const rz = body.restNormals[offset + 2];
        const nx = e[0] * rx + e[4] * ry + e[8] * rz;
        const ny = e[1] * rx + e[5] * ry + e[9] * rz;
        const nz = e[2] * rx + e[6] * ry + e[10] * rz;
        const inverseLength = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
        body.normals[offset] = nx * inverseLength;
        body.normals[offset + 1] = ny * inverseLength;
        body.normals[offset + 2] = nz * inverseLength;
    }

    private bindBody(
        body: IPhysicsBodyDefinition,
        inverses: ReadonlyMap<Object3D, Matrix4>,
        find: (name: string) => Object3D,
        slots: Map<string, number>
    ): IBodyBinding {
        const nodes = body.columns * body.rows;
        const bones = body.nodeBones.map(find);
        const nodeBindWorld = bones.map((bone) => {
            const inverse = inverses.get(bone);
            if (!inverse) throw new Error(ERRORS.latticeBoneMissing(bone.name));
            return inverse.clone().invert();
        });
        const { nodeSkin, blends } = this.bindSkin(body, inverses, find, slots);
        return {
            columns: body.columns,
            rows: body.rows,
            bones,
            nodeBindWorld,
            nodeSkin,
            blends,
            restPositions: Float64Array.from(body.restPositions),
            restNormals: Float64Array.from(body.restNormals),
            homes: new Float64Array(nodes * 3),
            normals: new Float64Array(nodes * 3),
            nodesOnAttachment: bones.map(() => new Matrix4()),
        };
    }

    private bindSkin(
        body: IPhysicsBodyDefinition,
        inverses: ReadonlyMap<Object3D, Matrix4>,
        find: (name: string) => Object3D,
        slots: Map<string, number>
    ): Pick<IBodyBinding, "nodeSkin" | "blends"> {
        const nodeSkin: Matrix4[] = [];
        const blends: ISkinBlend[] = [];
        const groups = new Map<string, Matrix4>();
        const weights = body.skinWeights;
        const indices = body.skinBones.map((name) => this.skinSlot(name, inverses, find, slots));
        for (let first = 0; first < indices.length; first += SkeletonBinding.SKIN_INFLUENCES) {
            const end = first + SkeletonBinding.SKIN_INFLUENCES;
            let key = "";
            for (let slot = first; slot < end; slot++)
                if (weights[slot] !== 0) key += `${indices[slot]}:${weights[slot]}|`;
            let matrix = groups.get(key);
            if (!matrix) {
                const influences: ISkinBlend["influences"] = [];
                for (let slot = first; slot < end; slot++) {
                    const weight = weights[slot];
                    if (weight === 0) continue;
                    const skin = this.skinBones[indices[slot]];
                    skin.used = true;
                    influences.push({ matrix: skin.matrix, weight });
                }
                if (influences.length === 1 && influences[0].weight === 1)
                    matrix = influences[0].matrix;
                else {
                    matrix = new Matrix4();
                    blends.push({ matrix, influences });
                }
                groups.set(key, matrix);
            }
            nodeSkin.push(matrix);
        }
        return { nodeSkin, blends };
    }

    private skinSlot(
        name: string,
        inverses: ReadonlyMap<Object3D, Matrix4>,
        find: (name: string) => Object3D,
        slots: Map<string, number>
    ): number {
        const known = slots.get(name);
        if (known !== undefined) return known;
        const bone = find(name);
        const inverse = inverses.get(bone);
        if (!inverse) throw new Error(ERRORS.skinBoneMissing(bone.name));
        slots.set(name, this.skinBones.length);
        this.skinBones.push({ bone, inverse, matrix: new Matrix4(), used: false });
        return this.skinBones.length - 1;
    }
}

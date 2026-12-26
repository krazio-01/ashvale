import type { Accessor, Document, Node as GltfNode, Skin } from "@gltf-transform/core";
import { Line3, MathUtils, Matrix4, Quaternion, Vector2, Vector3 } from "three";
import { FINGERS, HAND_BONES, SKELETON_BONES, SKELETONS } from "@/constants/characters";
import { PHYSICS } from "@/constants/physics";
import { degreesToRadians, smoothstep } from "@/lib/helpers";
import type { Handedness } from "@/types/combat";
import type { IPhysicsBodyDefinition } from "@/types/physics";
import { SIDES } from "../clips/PoseRig";

const CURLING_FINGERS = FINGERS.filter((finger) => finger !== "thumb");

const PHALANGES = ["01", "02", "03", "04_leaf"];

const PALM_END_SHARE = 0.8;

const JOINT_BLEND_SHARES = [0.4, 0.25, 0.25];

const BEND_FIT = { widest: 60, step: 4, tipShare: 0.7, offsetShare: 0.4, offsetSteps: 4 };

const FINGER_DEPTH_SHARE = 0.6;

const THUMB_CUT = { from: 0.8, to: 1.5, step: 0.02, leastVertices: 6 };

const INFLUENCES = 4;

const WELD_DECIMALS = 5;

const ROBE = {
    clearFrom: 0.18,
    clearTo: 0.34,
    thighShare: 0.5,
    clothFrom: 1.2,
    clothTo: 0.6,
    sleeveFrom: 0.35,
    sleeveTo: 0.7,
    softenRounds: 60,
    softenShare: 0.5,
    stiffShare: 0.8,
    foldFrom: 1.15,
    foldHipShare: 0.45,
};

interface IInfluences {
    joints: Accessor;
    weights: Accessor;
}

interface IHandVertex {
    index: number;
    spot: Vector3;
}

interface IFinger {
    joints: readonly number[];
    knots: readonly Vector3[];
}

interface IBend {
    angles: readonly number[];
    offset: number;
    error: number;
}

class HandAxes {
    readonly along: Vector3;
    readonly across: Vector3;
    readonly palm: Vector3;

    constructor(fingers: readonly IFinger[], thumb: Vector3) {
        const knuckles = fingers.map(({ knots }) => knots[0]);
        this.along = knuckles.reduce((sum, knuckle) => sum.add(knuckle), new Vector3()).normalize();
        this.across = knuckles[0].clone().sub(knuckles[knuckles.length - 1]);
        this.across.addScaledVector(this.along, -this.across.dot(this.along)).normalize();
        this.palm = this.along.clone().cross(this.across);
        if (this.palm.dot(thumb) < 0) this.palm.negate();
    }

    flat(spot: Vector3): Vector2 {
        return new Vector2(spot.dot(this.along), spot.dot(this.palm));
    }

    flexion(radians: number): Quaternion {
        const axis = this.along.clone().cross(this.palm);
        return new Quaternion().setFromAxisAngle(axis, radians);
    }
}

abstract class MeshSkinner {
    private readonly joints: readonly GltfNode[];
    private readonly inverseBinds: Accessor;

    protected static eachSkin(
        document: Document,
        visit: (skin: Skin, positions: Accessor, indices: Accessor, influences: IInfluences) => void
    ): void {
        for (const node of document.getRoot().listNodes()) {
            const skin = node.getSkin();
            const mesh = node.getMesh();
            if (!skin || !mesh) continue;
            for (const primitive of mesh.listPrimitives()) {
                const positions = primitive.getAttribute("POSITION");
                const joints = primitive.getAttribute("JOINTS_0");
                const weights = primitive.getAttribute("WEIGHTS_0");
                const indices = primitive.getIndices();
                if (!positions || !joints || !weights || !indices)
                    throw new Error(`${node.getName()} has no indexed skin`);
                visit(skin, positions, indices, { joints, weights });
            }
        }
    }

    protected constructor(
        skin: Skin,
        protected readonly positions: Accessor,
        protected readonly indices: Accessor,
        protected readonly influences: IInfluences
    ) {
        this.joints = skin.listJoints();
        const inverseBinds = skin.getInverseBindMatrices();
        if (!inverseBinds) throw new Error("the skin has no bind matrices");
        this.inverseBinds = inverseBinds;
    }

    protected jointIndex(name: string): number {
        const index = this.joints.findIndex((joint) => joint.getName() === name);
        if (index < 0) throw new Error(`${name} is not in the skin`);
        return index;
    }

    protected jointNames(): string[] {
        return this.joints.map((joint) => joint.getName());
    }

    protected world(joint: number): Matrix4 {
        return new Matrix4().fromArray(this.joints[joint].getWorldMatrix());
    }

    protected inverseBind(joint: number): Matrix4 {
        return new Matrix4().fromArray(elementOf(this.inverseBinds, joint));
    }

    protected rebind(joint: number, matrix: Matrix4): void {
        this.inverseBinds.setElement(joint, matrix.toArray());
    }

    protected shareOf(vertex: number, owners: ReadonlySet<number>): number {
        const joints = elementOf(this.influences.joints, vertex);
        const weights = elementOf(this.influences.weights, vertex);
        return joints.reduce((sum, own, slot) => (owners.has(own) ? sum + weights[slot] : sum), 0);
    }

    protected reweigh(
        vertex: number,
        added: readonly [number, number][],
        keptShare: (joint: number) => number
    ): void {
        const own = elementOf(this.influences.joints, vertex);
        const weights = elementOf(this.influences.weights, vertex);
        const merged = new Map<number, number>(added);
        own.forEach((joint, slot) => {
            const weight = weights[slot] * keptShare(joint);
            if (weight > 0) merged.set(joint, (merged.get(joint) ?? 0) + weight);
        });
        const kept = [...merged]
            .sort(([, first], [, second]) => second - first)
            .slice(0, INFLUENCES);
        const total = kept.reduce((sum, [, weight]) => sum + weight, 0);
        const slots = Array.from({ length: INFLUENCES }, (_, slot) => kept[slot] ?? [0, 0]);
        this.influences.joints.setElement(
            vertex,
            slots.map(([joint, weight]) => (weight > 0 ? joint : 0))
        );
        this.influences.weights.setElement(
            vertex,
            slots.map(([, weight]) => weight / total)
        );
    }
}

export class HandSkinner extends MeshSkinner {
    static skinAll(document: Document): void {
        MeshSkinner.eachSkin(document, (skin, positions, indices, influences) => {
            const skinner = new HandSkinner(skin, positions, indices, influences);
            for (const side of SIDES) skinner.skinHand(side);
        });
    }

    private skinHand(side: Handedness): void {
        const hand = this.jointIndex(SKELETON_BONES.hands[side]);
        const toHand = this.world(hand).invert();
        const spotOf = (joint: number): Vector3 =>
            new Vector3().setFromMatrixPosition(this.world(joint)).applyMatrix4(toHand);
        const fingers = CURLING_FINGERS.map((finger): IFinger => {
            const joints = PHALANGES.map((part) =>
                this.jointIndex(`${finger}_${part}_${SKELETONS.ual.sides[side]}`)
            );
            return { joints, knots: joints.map(spotOf) };
        });
        const axes = new HandAxes(fingers, spotOf(this.jointIndex(HAND_BONES[side].thumbBase)));
        const inverseBind = this.inverseBind(hand);
        const owners = new Set([hand, ...fingers.flatMap(({ joints }) => joints)]);
        const pastPalm = this.verticesPastPalm(owners, inverseBind, axes, fingers);
        const thumb = this.thumbTip(pastPalm, axes, fingers);
        const vertices = pastPalm.filter(
            (vertex) => !thumb.tip.has(vertex) && !isThumbRoot(vertex, thumb.cut, axes, fingers)
        );
        const bend = fittedBend(vertices, axes, fingers);
        for (const finger of fingers) this.bindFinger(finger, bend, axes, toHand, inverseBind);
        for (const vertex of vertices)
            this.weigh(vertex, owners, hand, nearestFinger(vertex, axes, fingers), bend, axes);
        console.log(
            `HAND ${side}: ${vertices.length} finger vertices, modelled bend ` +
                `${bend.angles.map((angle) => MathUtils.radToDeg(angle).toFixed(0)).join("/")}°, ` +
                `${(Math.sqrt(bend.error) * 100).toFixed(1)} cm from the finger bones`
        );
    }

    private verticesPastPalm(
        owners: ReadonlySet<number>,
        inverseBind: Matrix4,
        axes: HandAxes,
        fingers: readonly IFinger[]
    ): IHandVertex[] {
        const palmEnd =
            PALM_END_SHARE * Math.min(...fingers.map(({ knots }) => knots[0].dot(axes.along)));
        return Array.from({ length: this.positions.getCount() }, (_, index) => ({
            index,
            spot: new Vector3()
                .fromArray(elementOf(this.positions, index))
                .applyMatrix4(inverseBind),
        })).filter(
            ({ index, spot }) => spot.dot(axes.along) >= palmEnd && this.shareOf(index, owners) > 0
        );
    }

    private thumbTip(
        vertices: readonly IHandVertex[],
        axes: HandAxes,
        fingers: readonly IFinger[]
    ): { tip: ReadonlySet<IHandVertex>; cut: number } {
        const reach = ({ spot }: IHandVertex): number => spot.dot(axes.along);
        const knuckles = Math.min(...fingers.map(({ knots }) => knots[0].dot(axes.along)));
        const index = fingers[0].knots[0];
        const thumbSide = index.dot(axes.across) / 2;
        const { from, to, step, leastVertices } = THUMB_CUT;
        for (let share = from; share <= to; share += step) {
            const cut = share * knuckles;
            const tip = this.pieces(vertices.filter((vertex) => reach(vertex) >= cut)).find(
                (piece) => {
                    const centre = piece
                        .reduce((sum, { spot }) => sum.add(spot), new Vector3())
                        .divideScalar(piece.length);
                    return (
                        piece.length >= leastVertices &&
                        centre.dot(axes.across) > thumbSide &&
                        centre.dot(axes.palm) > fingerDepth(fingers[0])
                    );
                }
            );
            if (tip) return { tip: new Set(tip), cut };
        }
        throw new Error("the thumb never parts from the fingers");
    }

    private pieces(vertices: readonly IHandVertex[]): IHandVertex[][] {
        const places = new Map<string, number>();
        const welded = new Map<number, number>();
        for (const { index } of vertices) {
            const place = elementOf(this.positions, index)
                .map((value) => value.toFixed(WELD_DECIMALS))
                .join();
            const twin = places.get(place) ?? index;
            places.set(place, twin);
            welded.set(index, twin);
        }
        const parents = new Map([...places.values()].map((vertex) => [vertex, vertex]));
        const rootOf = (vertex: number): number => {
            const parent = parents.get(vertex) ?? vertex;
            return parent === vertex ? vertex : rootOf(parent);
        };
        for (let first = 0; first < this.indices.getCount(); first += 3) {
            const corners = [0, 1, 2].flatMap(
                (corner) => welded.get(this.indices.getScalar(first + corner)) ?? []
            );
            for (const corner of corners) parents.set(rootOf(corner), rootOf(corners[0]));
        }
        return [
            ...Map.groupBy(vertices, ({ index }) => rootOf(welded.get(index) ?? index)).values(),
        ];
    }

    private bindFinger(
        { joints, knots }: IFinger,
        { angles }: IBend,
        axes: HandAxes,
        toHand: Matrix4,
        inverseBind: Matrix4
    ): void {
        const spot = knots[0].clone();
        let turned = 0;
        angles.forEach((angle, part) => {
            turned += angle;
            const flexion = axes.flexion(turned);
            const rest = toHand.clone().multiply(this.world(joints[part])).setPosition(0, 0, 0);
            const bound = new Matrix4()
                .makeRotationFromQuaternion(flexion)
                .multiply(rest)
                .setPosition(spot);
            this.rebind(joints[part], bound.invert().multiply(inverseBind));
            spot.add(knots[part + 1].clone().sub(knots[part]).applyQuaternion(flexion));
        });
    }

    private weigh(
        { index, spot }: IHandVertex,
        owners: ReadonlySet<number>,
        hand: number,
        { joints, knots }: IFinger,
        bend: IBend,
        axes: HandAxes
    ): void {
        const { reached } = nearestOnFinger(axes.flat(spot), bentKnots(knots, bend, axes));
        const lengths = [0, 1, 2].map((part) => knots[part].distanceTo(knots[part + 1]));
        const starts = [0, lengths[0], lengths[0] + lengths[1]];
        const bent = starts.map((start, part) => {
            const half = JOINT_BLEND_SHARES[part] * lengths[part];
            return smoothstep(start - half, start + half, reached);
        });
        const share = this.shareOf(index, owners);
        const split: [number, number][] = [
            [hand, 1 - bent[0]],
            [joints[0], bent[0] * (1 - bent[1])],
            [joints[1], bent[1] * (1 - bent[2])],
            [joints[2], bent[2]],
        ];
        this.reweigh(
            index,
            split.map(([joint, part]): [number, number] => [joint, part * share]),
            (joint) => (owners.has(joint) ? 0 : 1)
        );
    }
}

export class RobeSkinner extends MeshSkinner {
    static skinAll(
        document: Document,
        bodies: readonly IPhysicsBodyDefinition[]
    ): IPhysicsBodyDefinition[] {
        let pinned = [...bodies];
        MeshSkinner.eachSkin(document, (skin, positions, indices, influences) => {
            const skinner = new RobeSkinner(skin, positions, indices, influences);
            pinned = pinned.map((body) => skinner.pinFront(body));
            skinner.hang();
            skinner.freeSleeves();
            skinner.soften();
            skinner.fold();
        });
        return pinned;
    }

    private bindSpot(name: string): Vector3 {
        return new Vector3().setFromMatrixPosition(
            this.inverseBind(this.jointIndex(name)).invert()
        );
    }

    private pinFront(body: IPhysicsBodyDefinition): IPhysicsBodyDefinition {
        const { pelvis, feet } = SKELETON_BONES;
        const forward = SIDES.reduce((sum, side) => {
            const [foot, ball] = feet[side].map((bone) => this.bindSpot(bone));
            return sum.add(ball.sub(foot).setY(0));
        }, new Vector3());
        const hips = this.bindSpot(pelvis);
        const spot = new Vector3();
        const pinned = body.pinned.map(
            (isPinned, node) =>
                isPinned ||
                spot
                    .fromArray(body.restPositions, node * 3)
                    .sub(hips)
                    .dot(forward) > 0
        );
        console.log(`ROBE ${body.name} pinned ${pinned.filter(Boolean).length}/${pinned.length}`);
        return { ...body, pinned };
    }

    private hang(): void {
        const { pelvis, legs, feet } = SKELETON_BONES;
        const hips = this.jointIndex(pelvis);
        const limbs = SIDES.map((side) => {
            const bones = [...legs[side], feet[side][1]];
            const [thigh, ...lower] = bones.map((bone) => this.jointIndex(bone));
            const spots = bones.map((bone) => this.bindSpot(bone));
            return {
                thigh,
                lower,
                shin: spots[1].distanceTo(spots[2]),
                lines: spots.slice(1).map((end, part) => new Line3(spots[part], end)),
            };
        });
        const legOwners = new Set(limbs.flatMap(({ lower }) => lower));
        const clothOwners = new Set(
            this.jointNames().flatMap((name, joint) =>
                name.startsWith(PHYSICS.boneNamePrefix) ? [joint] : []
            )
        );
        const knee = this.bindSpot(legs.left[1]).y;
        const [near, far] = [ROBE.clearFrom, ROBE.clearTo].map((share) => share * limbs[0].shin);
        const spot = new Vector3();
        const closest = new Vector3();
        let hung = 0;
        for (let index = 0; index < this.positions.getCount(); index++) {
            const legShare = this.shareOf(index, legOwners);
            const clothShare = this.shareOf(index, clothOwners);
            if (legShare === 0 && clothShare === 0) continue;
            spot.fromArray(elementOf(this.positions, index));
            const [left, right] = limbs.map(({ lines }) =>
                Math.min(
                    ...lines.map((line) =>
                        line.closestPointToPoint(spot, true, closest).distanceTo(spot)
                    )
                )
            );
            const hanging = smoothstep(near, far, Math.min(left, right));
            const low = smoothstep(ROBE.clothFrom * knee, ROBE.clothTo * knee, spot.y);
            const moved = legShare * hanging + clothShare * low;
            if (moved === 0) continue;
            const thighs = (moved * ROBE.thighShare) / (left + right);
            this.reweigh(
                index,
                [
                    [hips, moved * (1 - ROBE.thighShare)],
                    [limbs[0].thigh, thighs * right],
                    [limbs[1].thigh, thighs * left],
                ],
                (joint) => {
                    if (legOwners.has(joint)) return 1 - hanging;
                    return clothOwners.has(joint) ? 1 - low : 1;
                }
            );
            hung++;
        }
        console.log(`ROBE ${hung} hem vertices moved to the hips`);
    }

    private handJoints(side: Handedness): number[] {
        return [
            SKELETON_BONES.hands[side],
            ...FINGERS.flatMap((finger) =>
                PHALANGES.map((part) => `${finger}_${part}_${SKELETONS.ual.sides[side]}`)
            ),
        ].map((bone) => this.jointIndex(bone));
    }

    private freeSleeves(): void {
        const { arms, pelvis, spine } = SKELETON_BONES;
        const trunk = [pelvis, ...spine].map((bone) => ({
            joint: this.jointIndex(bone),
            height: this.bindSpot(bone).y,
        }));
        const owners = new Set(
            SIDES.flatMap((side) => [
                ...arms[side].map((bone) => this.jointIndex(bone)),
                ...this.handJoints(side),
            ])
        );
        const lines = SIDES.flatMap((side) => {
            const spots = [...arms[side], HAND_BONES[side].middleBase].map((bone) =>
                this.bindSpot(bone)
            );
            return spots.slice(1).map((end, part) => new Line3(spots[part], end));
        });
        const [near, far] = [ROBE.sleeveFrom, ROBE.sleeveTo].map(
            (share) => share * lines[0].distance()
        );
        const spot = new Vector3();
        const closest = new Vector3();
        let freed = 0;
        for (let index = 0; index < this.positions.getCount(); index++) {
            const share = this.shareOf(index, owners);
            if (share === 0) continue;
            spot.fromArray(elementOf(this.positions, index));
            const reach = Math.min(
                ...lines.map((line) =>
                    line.closestPointToPoint(spot, true, closest).distanceTo(spot)
                )
            );
            const away = smoothstep(near, far, reach);
            if (away === 0) continue;
            const { joint } = trunk.findLast(({ height }) => height < spot.y) ?? trunk[0];
            this.reweigh(index, [[joint, share * away]], (own) => (owners.has(own) ? 1 - away : 1));
            freed++;
        }
        console.log(`ROBE ${freed} vertices freed from the arms`);
    }

    private soften(): void {
        const places = new Map<string, number>();
        const placeOf = Array.from({ length: this.positions.getCount() }, (_, index) => {
            const place = elementOf(this.positions, index)
                .map((value) => value.toFixed(WELD_DECIMALS))
                .join();
            const known = places.get(place) ?? places.size;
            places.set(place, known);
            return known;
        });
        const joints = this.jointNames();
        const stiff = new Set([
            this.jointIndex(SKELETON_BONES.head),
            ...SIDES.flatMap((side) => [
                ...SKELETON_BONES.feet[side].map((bone) => this.jointIndex(bone)),
                ...this.handJoints(side),
            ]),
        ]);
        const width = joints.length;
        let shares = new Float32Array(places.size * width);
        const isHeld = new Uint8Array(places.size);
        placeOf.forEach((place, index) => {
            if (this.shareOf(index, stiff) > ROBE.stiffShare) isHeld[place] = 1;
            const row = place * width;
            shares.fill(0, row, row + width);
            const weights = elementOf(this.influences.weights, index);
            elementOf(this.influences.joints, index).forEach((joint, slot) => {
                shares[row + joint] += weights[slot];
            });
        });
        const neighbours = Array.from({ length: places.size }, () => new Set<number>());
        for (let first = 0; first < this.indices.getCount(); first += 3) {
            const corners = [0, 1, 2].map(
                (corner) => placeOf[this.indices.getScalar(first + corner)]
            );
            for (const corner of corners)
                for (const other of corners) if (other !== corner) neighbours[corner].add(other);
        }
        for (let round = 0; round < ROBE.softenRounds; round++) {
            const next = shares.slice();
            neighbours.forEach((around, place) => {
                if (isHeld[place] || around.size === 0) return;
                const row = place * width;
                const part = ROBE.softenShare / around.size;
                for (let joint = 0; joint < width; joint++) {
                    let sum = 0;
                    for (const other of around) sum += shares[other * width + joint];
                    next[row + joint] = shares[row + joint] * (1 - ROBE.softenShare) + sum * part;
                }
            });
            shares = next;
        }
        placeOf.forEach((place, index) => {
            const row = shares.subarray(place * width, (place + 1) * width);
            const own = [...row].flatMap((share, joint): [number, number][] =>
                share > 0 ? [[joint, share]] : []
            );
            this.reweigh(index, own, () => 0);
        });
        console.log(`ROBE softened ${places.size} places`);
    }

    private fold(): void {
        const { pelvis, legs, feet } = SKELETON_BONES;
        const hips = this.jointIndex(pelvis);
        const limbs = SIDES.map((side) => {
            const [thigh, shin] = legs[side].map((bone) => this.jointIndex(bone));
            return { shin, upper: new Set([thigh]) };
        });
        const hipOwners = new Set([hips]);
        const top = ROBE.foldFrom * this.bindSpot(legs.left[1]).y;
        const ankle = this.bindSpot(feet.left[0]).y;
        let folded = 0;
        for (let index = 0; index < this.positions.getCount(); index++) {
            const low = 1 - smoothstep(ankle, top, elementOf(this.positions, index)[1]);
            const uppers = limbs.map(({ upper }) => this.shareOf(index, upper));
            const upperShare = uppers[0] + uppers[1];
            if (low === 0 || upperShare === 0) continue;
            const hipShare = ROBE.foldHipShare * this.shareOf(index, hipOwners);
            const moved = low * (1 + hipShare / upperShare);
            this.reweigh(
                index,
                limbs.map(({ shin }, side): [number, number] => [shin, uppers[side] * moved]),
                (joint) => {
                    if (joint === hips) return 1 - low * ROBE.foldHipShare;
                    return limbs.some(({ upper }) => upper.has(joint)) ? 1 - low : 1;
                }
            );
            folded++;
        }
        console.log(`ROBE ${folded} hem vertices folded with the shins`);
    }
}

function elementOf(accessor: Accessor, index: number): number[] {
    return accessor.getElement(index, []);
}

function bentKnots(
    knots: readonly Vector3[],
    { angles, offset }: Omit<IBend, "error">,
    axes: HandAxes
): Vector2[] {
    const flat = knots.map((knot) => axes.flat(knot));
    const bent = [flat[0].clone().add(new Vector2(0, offset))];
    let turned = 0;
    angles.forEach((angle, part) => {
        turned += angle;
        const length = flat[part].distanceTo(flat[part + 1]);
        bent.push(
            bent[part]
                .clone()
                .add(new Vector2(Math.cos(turned), Math.sin(turned)).multiplyScalar(length))
        );
    });
    return bent;
}

function nearestOnFinger(
    spot: Vector2,
    knots: readonly Vector2[]
): { distance: number; reached: number } {
    const nearest = { distance: Infinity, reached: 0 };
    let start = 0;
    for (let part = 0; part < knots.length - 1; part += 1) {
        const bone = knots[part + 1].clone().sub(knots[part]);
        const length = bone.length();
        const along = spot.clone().sub(knots[part]).dot(bone) / length;
        const held = MathUtils.clamp(along, part === 0 ? -Infinity : 0, length);
        const away = spot
            .clone()
            .sub(knots[part])
            .addScaledVector(bone, -held / length);
        const distance = away.length();
        if (distance < nearest.distance) {
            nearest.distance = distance;
            nearest.reached = start + held;
        }
        start += length;
    }
    return nearest;
}

function fittedBend(
    vertices: readonly IHandVertex[],
    axes: HandAxes,
    fingers: readonly IFinger[]
): IBend {
    const { widest, step, tipShare, offsetShare, offsetSteps } = BEND_FIT;
    const span = offsetShare * fingers[0].knots[0].distanceTo(fingers[0].knots[1]);
    const degrees = Array.from({ length: widest / step + 1 }, (_, index) => index * step);
    const slots = Array.from({ length: 2 * offsetSteps + 1 }, (_, index) => index - offsetSteps);
    let best: IBend = { angles: [0, 0, 0], offset: 0, error: Infinity };
    for (const first of degrees)
        for (const second of degrees)
            for (const slot of slots) {
                const bend = {
                    angles: [first, second, second * tipShare].map(degreesToRadians),
                    offset: (span * slot) / offsetSteps,
                };
                const error =
                    vertices.reduce((sum, vertex) => {
                        const { knots } = nearestFinger(vertex, axes, fingers);
                        const chain = bentKnots(knots, bend, axes);
                        return sum + nearestOnFinger(axes.flat(vertex.spot), chain).distance ** 2;
                    }, 0) / vertices.length;
                if (error < best.error) best = { ...bend, error };
            }
    return best;
}

function nearestFinger(
    { spot }: IHandVertex,
    { across }: HandAxes,
    fingers: readonly IFinger[]
): IFinger {
    const aside = (finger: IFinger): number =>
        Math.abs(finger.knots[1].dot(across) - spot.dot(across));
    return fingers.reduce((nearest, finger) => (aside(finger) < aside(nearest) ? finger : nearest));
}

function fingerDepth({ knots }: IFinger): number {
    return FINGER_DEPTH_SHARE * knots[0].distanceTo(knots[1]);
}

function isThumbRoot(
    vertex: IHandVertex,
    cut: number,
    axes: HandAxes,
    fingers: readonly IFinger[]
): boolean {
    const { x: reach, y: depth } = axes.flat(vertex.spot);
    const finger = nearestFinger(vertex, axes, fingers);
    return reach < cut && finger === fingers[0] && depth > fingerDepth(finger);
}

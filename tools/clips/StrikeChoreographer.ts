import { MathUtils, Quaternion, Vector3 } from "three";
import { SKELETON_BONES } from "@/constants/characters";
import { BoneMath } from "@/lib/boneMath";
import { clamp, degreesToRadians } from "@/lib/helpers";
import type { Handedness } from "@/types/combat";
import { OUTPUT_FPS } from "./combatClipManifest";
import { ArmPlanner, LegSolver, type IArmGoal, type IArmPose, type IArmStrain } from "./BodySolver";
import { bySide, PoseRig, SIDES, type IPose } from "./PoseRig";
import type { FootPlace, IStrikeKey, IStrikeRoutine } from "./strikeRoutines";

export const KEYS_PER_SECOND = OUTPUT_FPS * 2;

export const KEY_SECONDS = 1 / KEYS_PER_SECOND;

const LEAD_SECONDS = { hips: 0.035, chest: 0.015, freeHand: -0.03 };

const GAZE = { widest: 70, releaseFrom: 105, releaseTo: 165, lean: 6, neckShare: 0.45 };

const CLAVICLE = {
    lowest: -30,
    highest: 75,
    raise: 26,
    forward: 16,
    reach: 0.5,
};

const STEP = { lift: 0.09, toePitch: 16 };

const HIP_LOWERING = { step: 0.005, smoothingKeys: 3 };

const SPINE_SHARES = [0.36, 0.7, 1];

const ARM_REACH = { folded: { sword: 0.27, free: 0.42 }, stretched: 0.6, softness: 0.06 };

const KNEE = { footShare: 0.65, outwardDegrees: 8 };

export const SIDEWAYS = new Vector3(1, 0, 0);

type TrackShape = "monotone" | "flowing";

interface IBodyKey {
    pose: IPose;
    chest: Quaternion;
    shoulders: Record<Handedness, Vector3>;
    chestCentre: Vector3;
}

interface IPerformance {
    poses: IPose[];
    gripShares: number[];
    strains: IArmStrain[];
}

interface IPlacedFoot {
    ankle: Vector3;
    heading: number;
    pitch: number;
}

export class SmoothTrack {
    private readonly slopes: number[][];

    constructor(
        private readonly times: readonly number[],
        private readonly values: readonly (readonly number[])[],
        {
            restsAtEnds = true,
            shape = "monotone",
        }: { restsAtEnds?: boolean; shape?: TrackShape } = {}
    ) {
        const last = times.length - 1;
        this.slopes = values.map((value, index) =>
            value.map((_, axis) => {
                const rate = (from: number): number =>
                    (values[from + 1][axis] - values[from][axis]) / (times[from + 1] - times[from]);
                if (index === 0 || index === last)
                    return restsAtEnds ? 0 : rate(Math.min(index, last - 1));
                const before = times[index] - times[index - 1];
                const after = times[index + 1] - times[index];
                const rateBefore = rate(index - 1);
                const rateAfter = rate(index);
                if (shape === "flowing")
                    return (rateBefore * after + rateAfter * before) / (before + after);
                if (rateBefore * rateAfter <= 0) return 0;
                const beforeWeight = 2 * after + before;
                const afterWeight = after + 2 * before;
                return (
                    (beforeWeight + afterWeight) /
                    (beforeWeight / rateBefore + afterWeight / rateAfter)
                );
            })
        );
    }

    at(seconds: number): number[] {
        const { times, values, slopes } = this;
        const time = clamp(seconds, times[0], times[times.length - 1]);
        const following = times.findIndex((key) => key >= time);
        const index = Math.max(following, 1) - 1;
        const span = times[index + 1] - times[index];
        const ratio = (time - times[index]) / span;
        const squared = ratio * ratio;
        const cubed = squared * ratio;
        return values[index].map(
            (from, axis) =>
                (2 * cubed - 3 * squared + 1) * from +
                (cubed - 2 * squared + ratio) * span * slopes[index][axis] +
                (3 * squared - 2 * cubed) * values[index + 1][axis] +
                (cubed - squared) * span * slopes[index + 1][axis]
        );
    }
}

export class StrikeChoreographer {
    private readonly arms: Record<Handedness, ArmPlanner>;
    private readonly legs: LegSolver;
    private readonly restRotations: Map<string, Quaternion>;
    private readonly neckBase: Vector3;
    private readonly shoulderReach: number;
    private readonly hiltSpacing: number;
    private readonly ankleHeight: number;
    private readonly standing: Vector3;

    constructor(
        private readonly rig: PoseRig,
        private readonly ready: IPose,
        twoHanded: IPose
    ) {
        rig.apply(twoHanded);
        const { grip, direction } = rig.blade();
        this.hiltSpacing = grip.sub(rig.blade("left").grip).dot(direction);
        rig.apply(ready);
        this.standing = rig.position(SKELETON_BONES.pelvis);
        rig.applyRest();
        this.restRotations = new Map(rig.boneNames.map((bone) => [bone, rig.rotation(bone)]));
        const { chest, arms, hands, legs, feet } = SKELETON_BONES;
        this.shoulderReach = rig.position(arms.left[0]).x;
        this.neckBase = rig
            .position(arms.left[0])
            .add(rig.position(arms.right[0]))
            .multiplyScalar(0.5)
            .sub(rig.position(chest));
        const lengths = ([upper, lower, end]: readonly [string, string, string]) => ({
            upperLength: rig.position(upper).distanceTo(rig.position(lower)),
            lowerLength: rig.position(lower).distanceTo(rig.position(end)),
        });
        this.arms = bySide(
            (side) =>
                new ArmPlanner(side, {
                    ...lengths(arms[side]),
                    gripFromWrist: rig.blade(side).grip.sub(rig.position(hands[side])),
                })
        );
        const ankle = rig.position(feet.left[0]);
        this.ankleHeight = ankle.y;
        this.legs = new LegSolver({
            ...lengths(legs.left),
            ankleFromBall: ankle.sub(rig.position(feet.left[1])),
        });
    }

    perform({ keys, start, steps }: IStrikeRoutine): IPerformance {
        const times = keys.map((key) => key.at);
        const track = (valueOf: (key: IStrikeKey) => readonly number[]): SmoothTrack =>
            new SmoothTrack(times, keys.map(valueOf), { shape: "flowing" });
        const hips = track((key) => key.hips);
        const pelvis = track((key) => key.pelvis);
        const chest = track((key) => key.chest);
        const hilt = track((key) => key.hilt);
        const blade = track((key) => new Vector3(...key.blade).normalize().toArray());
        const free = track((key) => key.free);
        const grip = new SmoothTrack(
            times,
            keys.map((key) => [key.grip ?? 0])
        );
        const seconds = Array.from(
            { length: Math.round(times[times.length - 1] * KEYS_PER_SECOND) + 1 },
            (_, key) => key * KEY_SECONDS
        );
        const placed = seconds.map((time) => bySide((side) => placeFoot(start, steps, side, time)));
        const hipTrack = this.reachableHips(
            seconds.map((time) => hips.at(time + LEAD_SECONDS.hips)),
            seconds.map((time) => turnOf(pelvis.at(time + LEAD_SECONDS.hips))),
            placed.map((feet) => bySide((side) => this.foot(feet[side])))
        );

        const bodies = seconds.map((time, key) =>
            this.torso(
                hipTrack[key],
                turnOf(pelvis.at(time + LEAD_SECONDS.hips)),
                chest.at(time + LEAD_SECONDS.chest),
                new Vector3(...hilt.at(time)),
                new Vector3(...free.at(time + LEAD_SECONDS.freeHand))
            )
        );
        const inWorld = (body: IBodyKey, offset: readonly number[]): Vector3 =>
            new Vector3(...offset)
                .add(this.neckBase)
                .applyQuaternion(body.chest)
                .add(body.chestCentre);
        const grips = bodies.map((body, key) =>
            withinReach(
                body.shoulders.right,
                inWorld(body, hilt.at(seconds[key])),
                ARM_REACH.folded.sword
            )
        );
        const blades = seconds.map((time, key) =>
            PoseRig.clearOfGround(grips[key], new Vector3(...blade.at(time)).normalize())
                .clone()
                .normalize()
        );
        const sweeps = blades.map((_, key) =>
            blades[Math.min(key + 1, blades.length - 1)].clone().sub(blades[Math.max(key - 1, 0)])
        );
        const fastest = Math.max(...sweeps.map((sweep) => sweep.length()));
        const goals = (
            side: Handedness,
            gripAt: (key: number) => Vector3,
            holds: boolean
        ): IArmGoal[] =>
            bodies.map((body, key) => ({
                shoulder: body.shoulders[side],
                chest: body.chest,
                chestCentre: body.chestCentre,
                grip: gripAt(key),
                blade: holds ? blades[key] : null,
                edge: sweeps[key].lengthSq() > 0 ? sweeps[key] : BoneMath.FORWARD,
                edgeWeight: side === "right" ? sweeps[key].length() / fastest : 0,
            }));
        const right = this.arms.right.plan(goals("right", (key) => grips[key], true));
        bodies.forEach((body, key) => {
            this.rig.apply(body.pose);
            this.setArm("right", right.poses[key]);
            const { grip: held, direction } = this.rig.blade();
            grips[key].copy(held);
            blades[key].copy(direction);
        });
        const holding = this.arms.left.plan(
            goals(
                "left",
                (key) => grips[key].clone().addScaledVector(blades[key], -this.hiltSpacing),
                true
            )
        );
        const loose = this.arms.left.plan(
            goals(
                "left",
                (key) =>
                    withinReach(
                        bodies[key].shoulders.left,
                        inWorld(bodies[key], free.at(seconds[key] + LEAD_SECONDS.freeHand)),
                        ARM_REACH.folded.free
                    ),
                false
            )
        );
        const gripShares = seconds.map((time) => grip.at(time)[0]);
        const isTwoHanded = gripShares.some((share) => share > 0);
        const poses = bodies.map((body, key) => {
            this.rig.apply(body.pose);
            this.setArm("right", right.poses[key]);
            this.setArm("left", loose.poses[key]);
            if (gripShares[key] > 0) this.blendArm(holding.poses[key], gripShares[key]);
            for (const side of SIDES)
                this.setLeg(side, placed[key][side], pelvis.at(seconds[key])[0]);
            return this.rig.capture();
        });
        return {
            poses,
            gripShares,
            strains: [
                ...right.strains.map((strain) => ({ ...strain, joint: `right ${strain.joint}` })),
                ...(isTwoHanded
                    ? holding.strains.map((strain) => ({
                          ...strain,
                          joint: `left ${strain.joint}`,
                      }))
                    : []),
            ],
        };
    }

    private turnBone(bone: string, turn: Quaternion): void {
        const rest = this.restRotations.get(bone);
        if (!rest) throw new Error(`the skeleton has no ${bone} bone`);
        this.rig.turnTo(bone, turn.clone().multiply(rest));
    }

    private torso(
        hips: Vector3,
        pelvisTurn: Quaternion,
        chestAngles: readonly number[],
        hilt: Vector3,
        free: Vector3
    ): IBodyKey {
        const { rig } = this;
        const { root, pelvis, spine, neck, head, clavicles, arms, chest } = SKELETON_BONES;
        rig.apply(this.ready);
        rig.place(root, new Vector3(0, 0, hips.z));
        rig.place(pelvis, new Vector3(hips.x, hips.y, hips.z + this.standing.z));
        this.turnBone(pelvis, pelvisTurn);
        const chestTurn = turnOf(chestAngles);
        spine.forEach((bone, index) =>
            this.turnBone(bone, pelvisTurn.clone().slerp(chestTurn, SPINE_SHARES[index]))
        );
        const facing = Math.atan2(
            Math.sin(degreesToRadians(chestAngles[0])),
            Math.cos(degreesToRadians(chestAngles[0]))
        );
        const widest = degreesToRadians(GAZE.widest);
        const held =
            1 -
            MathUtils.smoothstep(
                Math.abs(facing),
                degreesToRadians(GAZE.releaseFrom),
                degreesToRadians(GAZE.releaseTo)
            );
        const look = new Quaternion()
            .setFromAxisAngle(BoneMath.UP, facing + clamp(-facing, -widest, widest) * held)
            .multiply(new Quaternion().setFromAxisAngle(SIDEWAYS, degreesToRadians(GAZE.lean)));
        this.turnBone(neck, chestTurn.clone().slerp(look, GAZE.neckShare));
        this.turnBone(head, look);

        const shoulders = bySide((side) => {
            const mirror = side === "left" ? 1 : -1;
            const goal = side === "left" ? free : hilt;
            const across = new Vector3(goal.x - mirror * this.shoulderReach, goal.y, goal.z);
            const elevation = MathUtils.radToDeg(
                Math.atan2(across.y, Math.hypot(across.x, across.z))
            );
            const raise = degreesToRadians(
                CLAVICLE.raise * MathUtils.smoothstep(elevation, CLAVICLE.lowest, CLAVICLE.highest)
            );
            const forward = degreesToRadians(
                CLAVICLE.forward * clamp(across.z / CLAVICLE.reach, -1, 1)
            );
            this.turnBone(
                clavicles[side],
                chestTurn
                    .clone()
                    .multiply(new Quaternion().setFromAxisAngle(BoneMath.UP, -mirror * forward))
                    .multiply(new Quaternion().setFromAxisAngle(BoneMath.FORWARD, mirror * raise))
            );
            return rig.position(arms[side][0]);
        });
        return {
            pose: rig.capture(),
            chest: chestTurn,
            shoulders,
            chestCentre: rig.position(chest),
        };
    }

    private setArm(side: Handedness, { upper, lower, hand }: IArmPose): void {
        const [upperBone, lowerBone, handBone] = SKELETON_BONES.arms[side];
        this.turnBone(upperBone, upper);
        this.turnBone(lowerBone, lower);
        this.turnBone(handBone, hand);
    }

    private blendArm({ upper, lower, hand }: IArmPose, share: number): void {
        const { rig } = this;
        const bones = SKELETON_BONES.arms.left;
        const free = bones.map((bone) => rig.bone(bone).quaternion.clone());
        this.setArm("left", { upper, lower, hand });
        bones.forEach((bone, index) => {
            const { quaternion } = rig.bone(bone);
            quaternion.copy(free[index].slerp(quaternion, share));
        });
        rig.bone(bones[0]).updateMatrixWorld(true);
    }

    private foot({ ankle, heading, pitch }: IPlacedFoot): IPlacedFoot {
        return { ankle: ankle.clone().setY(ankle.y + this.ankleHeight), heading, pitch };
    }

    private hipJoint(side: Handedness): Vector3 {
        return this.rig.position(SKELETON_BONES.legs[side][0]);
    }

    private reachableHips(
        hips: readonly number[][],
        turns: readonly Quaternion[],
        feet: readonly Record<Handedness, IPlacedFoot>[]
    ): Vector3[] {
        const { rig, legs, standing } = this;
        const { pelvis } = SKELETON_BONES;
        rig.applyRest();
        const centre = rig.position(pelvis);
        const joints = bySide((side) => this.hipJoint(side).sub(centre));
        const wanted = hips.map(
            ([side, drop, ahead]) => new Vector3(side, standing.y - drop, ahead)
        );
        const lowering = wanted.map((position, key) => {
            let lowered = 0;
            const reaches = (): boolean =>
                SIDES.every((side) => {
                    const hip = joints[side].clone().applyQuaternion(turns[key]).add(position);
                    hip.y -= lowered;
                    hip.z += standing.z;
                    return (
                        legs.heelPitchToReach({
                            ...feet[key][side],
                            hip,
                            knee: BoneMath.FORWARD,
                        }) !== null
                    );
                });
            while (!reaches() && lowered < position.y) lowered += HIP_LOWERING.step;
            return lowered;
        });
        const { smoothingKeys } = HIP_LOWERING;
        return wanted.map((position, key) => {
            let smooth = 0;
            for (let other = 0; other < lowering.length; other += 1)
                smooth = Math.max(
                    smooth,
                    lowering[other] * Math.exp(-(((other - key) / smoothingKeys) ** 2) / 2)
                );
            return position.setY(position.y - smooth);
        });
    }

    private setLeg(side: Handedness, placed: IPlacedFoot, pelvisTurn: number): void {
        const { legs, feet } = SKELETON_BONES;
        const mirror = side === "left" ? 1 : -1;
        const { ankle, heading, pitch } = this.foot(placed);
        const kneeHeading =
            heading * KNEE.footShare +
            degreesToRadians(pelvisTurn) * (1 - KNEE.footShare) +
            degreesToRadians(mirror * KNEE.outwardDegrees);
        const { upper, lower, foot, toes } = this.legs.solve({
            hip: this.hipJoint(side),
            ankle,
            heading,
            pitch,
            knee: new Vector3(Math.sin(kneeHeading), 0, Math.cos(kneeHeading)),
        });
        const [thigh, calf, ankleBone] = legs[side];
        this.turnBone(thigh, upper);
        this.turnBone(calf, lower);
        this.turnBone(ankleBone, foot);
        this.turnBone(feet[side][1], toes);
    }
}

function withinReach(shoulder: Vector3, grip: Vector3, folded: number): Vector3 {
    const { stretched, softness } = ARM_REACH;
    const offset = grip.clone().sub(shoulder);
    const distance = offset.length();
    const near = softness * Math.log1p(Math.exp((distance - folded) / softness)) + folded;
    const reach = stretched - softness * Math.log1p(Math.exp((stretched - near) / softness));
    return offset.setLength(reach).add(shoulder);
}

function turnOf([turn, lean, tilt]: readonly number[]): Quaternion {
    return new Quaternion()
        .setFromAxisAngle(BoneMath.UP, degreesToRadians(turn))
        .multiply(new Quaternion().setFromAxisAngle(SIDEWAYS, degreesToRadians(lean)))
        .multiply(new Quaternion().setFromAxisAngle(BoneMath.FORWARD, degreesToRadians(tilt)));
}

function placeFoot(
    start: IStrikeRoutine["start"],
    steps: IStrikeRoutine["steps"],
    foot: Handedness,
    seconds: number
): IPlacedFoot {
    let place: FootPlace = start[foot];
    let height = 0;
    let pitch = 0;
    for (const step of steps) {
        if (step.foot !== foot || seconds <= step.from) continue;
        const share = Math.min(1, (seconds - step.from) / (step.to - step.from));
        const moved = MathUtils.smoothstep(share, 0, 1);
        const from = place;
        place = [
            MathUtils.lerp(from[0], step.place[0], moved),
            MathUtils.lerp(from[1], step.place[1], moved),
            MathUtils.lerp(from[2], step.place[2], moved),
        ];
        const arc = Math.sin(Math.PI * share);
        height = (step.lift ?? STEP.lift) * arc;
        pitch = STEP.toePitch * Math.sin(2 * Math.PI * share);
    }
    return {
        ankle: new Vector3(place[0], height, place[1]),
        heading: degreesToRadians(place[2]),
        pitch: Math.max(0, pitch),
    };
}

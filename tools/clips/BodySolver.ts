import { MathUtils, Matrix4, Quaternion, Vector3 } from "three";
import { BoneMath } from "@/lib/boneMath";
import { clamp, degreesToRadians, radiansToDegrees } from "@/lib/helpers";
import type { Handedness } from "@/types/combat";

const ARM_LIMITS = {
    wristFlex: { comfortable: 14, hardest: 42 },
    wristExtend: { comfortable: 40, hardest: 68 },
    wristRadial: { comfortable: 12, hardest: 32 },
    wristUlnar: { comfortable: 30, hardest: 55 },
    pronation: { comfortable: 55, hardest: 88 },
    supination: { comfortable: 65, hardest: 95 },
    inwardTurn: { comfortable: 70, hardest: 95 },
    outwardTurn: { comfortable: 45, hardest: 90 },
} satisfies Record<string, IJointRange>;

const ARM_COST = {
    comfortable: 0.12,
    strained: 6,
    beyond: 60,
    elbowPole: 0.5,
    edge: 1.1,
    insideTorso: 12,
    swivelChange: 9,
    rollChange: 5,
};

const ARM_SEARCH = { swivels: 48, rolls: 48, largestStep: 3, smoothingKeys: 2.2 };

const ELBOW_POLE = new Vector3(0.55, -0.85, -0.3).normalize();

const TORSO = { radii: new Vector3(0.21, 0.42, 0.17), below: 0.2 };

const ARM_REACH_SHARE = 0.985;

const LEG_REACH_SHARE = 0.992;

const HEEL = { highest: 62, step: 1 };

const FOREARM_TWIST_SHARE = 0.55;

const OVERHEAD = { from: 0.2, width: 0.5 };

const TURN_AROUND = 2 * Math.PI;

const BLADE_REST = new Vector3(0, 0, 1);

const RIGHTWARDS = new Vector3(-1, 0, 0);

const DOWN = new Vector3(0, -1, 0);

const TORSO_PROBES = [0, 0.5, 1];

interface IJointRange {
    comfortable: number;
    hardest: number;
}

export interface IArmGoal {
    shoulder: Vector3;
    chest: Quaternion;
    chestCentre: Vector3;
    grip: Vector3;
    blade: Vector3 | null;
    edge: Vector3;
    edgeWeight: number;
}

export interface IArmPose {
    upper: Quaternion;
    lower: Quaternion;
    hand: Quaternion;
}

export interface IArmStrain {
    joint: string;
    degrees: number;
    key: number;
}

interface IArmFrame {
    reach: Vector3;
    swivelZero: Vector3;
    rollZero: Vector3;
}

interface IArmCandidate extends IArmPose {
    cost: number;
    strain: Record<string, number>;
}

interface ILegGoal {
    hip: Vector3;
    ankle: Vector3;
    heading: number;
    pitch: number;
    knee: Vector3;
}

interface ILegPose {
    upper: Quaternion;
    lower: Quaternion;
    foot: Quaternion;
    toes: Quaternion;
}

interface IRestArm {
    upperLength: number;
    lowerLength: number;
    gripFromWrist: Vector3;
}

interface IRestLeg {
    upperLength: number;
    lowerLength: number;
    ankleFromBall: Vector3;
}

export class ArmPlanner {
    private readonly mirror: number;
    private readonly outward: Vector3;
    private readonly hinge: Vector3;

    constructor(
        side: Handedness,
        private readonly rest: IRestArm
    ) {
        this.mirror = side === "right" ? 1 : -1;
        this.outward = new Vector3(-this.mirror, 0, 0);
        this.hinge = new Vector3(0, this.mirror, 0);
    }

    plan(goals: readonly IArmGoal[]): { poses: IArmPose[]; strains: IArmStrain[] } {
        const { swivels, rolls, largestStep } = ARM_SEARCH;
        const states = swivels * rolls;
        const frames = this.steadyFrames(goals);
        const history: Int32Array[] = [];
        let totals = new Float64Array(states);
        goals.forEach((goal, key) => {
            const own = new Float64Array(states);
            for (let state = 0; state < states; state += 1)
                own[state] = this.candidate(
                    goal,
                    frames[key],
                    (Math.floor(state / rolls) * TURN_AROUND) / swivels,
                    ((state % rolls) * TURN_AROUND) / rolls
                ).cost;
            if (key === 0) {
                totals = own;
                return;
            }
            const next = new Float64Array(states).fill(Infinity);
            const from = new Int32Array(states);
            for (let state = 0; state < states; state += 1) {
                const swivel = Math.floor(state / rolls);
                const roll = state % rolls;
                for (let ds = -largestStep; ds <= largestStep; ds += 1)
                    for (let dr = -largestStep; dr <= largestStep; dr += 1) {
                        const earlier =
                            ((swivel + ds + swivels) % swivels) * rolls +
                            ((roll + dr + rolls) % rolls);
                        const cost =
                            totals[earlier] +
                            (ARM_COST.swivelChange * (ds / swivels) ** 2 +
                                ARM_COST.rollChange * (dr / rolls) ** 2) *
                                swivels;
                        if (cost >= next[state]) continue;
                        next[state] = cost;
                        from[state] = earlier;
                    }
                next[state] += own[state];
            }
            history.push(from);
            totals = next;
        });

        let state = totals.indexOf(Math.min(...totals));
        const path = [state];
        for (let key = history.length - 1; key >= 0; key -= 1) {
            state = history[key][state];
            path.push(state);
        }
        path.reverse();
        const swivelTrack = smoothedAngles(
            path.map((step) => (Math.floor(step / rolls) * TURN_AROUND) / swivels)
        );
        const rollTrack = smoothedAngles(
            path.map((step) => ((step % rolls) * TURN_AROUND) / rolls)
        );
        const worst = new Map<string, IArmStrain>();
        const poses = goals.map((goal, key) => {
            const pose = this.candidate(goal, frames[key], swivelTrack[key], rollTrack[key]);
            for (const [joint, { hardest }] of Object.entries(ARM_LIMITS)) {
                const degrees = pose.strain[joint];
                if (degrees > (worst.get(joint)?.degrees ?? hardest))
                    worst.set(joint, { joint, degrees, key });
            }
            return pose;
        });
        return { poses, strains: [...worst.values()] };
    }

    private steadyFrames(goals: readonly IArmGoal[]): IArmFrame[] {
        const swivelZero = this.poleOf(goals[0]);
        const rollZero = goals[0].edge.clone();
        return goals.map(({ shoulder, grip, blade }) => {
            const reach = grip.clone().sub(shoulder).normalize();
            swivelZero.copy(perpendicularTo(reach, swivelZero));
            if (blade) rollZero.copy(perpendicularTo(blade, rollZero));
            return { reach, swivelZero: swivelZero.clone(), rollZero: rollZero.clone() };
        });
    }

    private poleOf({ chest }: IArmGoal): Vector3 {
        const pole = ELBOW_POLE.clone();
        pole.x *= -this.mirror;
        return pole.applyQuaternion(chest);
    }

    private candidate(
        goal: IArmGoal,
        frame: IArmFrame,
        swivel: number,
        roll: number
    ): IArmCandidate {
        const { upperLength, lowerLength, gripFromWrist } = this.rest;
        const { mirror } = this;
        const held = goal.blade && {
            blade: goal.blade,
            fingers: frame.rollZero.clone().applyAxisAngle(goal.blade, roll),
        };
        const wrist = goal.grip.clone();
        if (held)
            wrist.sub(
                gripFromWrist
                    .clone()
                    .applyQuaternion(basisTurn(this.outward, BLADE_REST, held.fingers, held.blade))
            );

        const reach = wrist.sub(goal.shoulder);
        const longest = (upperLength + lowerLength) * ARM_REACH_SHARE;
        const distance = Math.min(reach.length(), longest);
        reach.normalize();
        const side = perpendicularTo(
            reach,
            frame.swivelZero.clone().applyAxisAngle(frame.reach, swivel)
        );
        const along =
            (upperLength ** 2 + distance ** 2 - lowerLength ** 2) / (2 * upperLength * distance);
        const opening = Math.acos(clamp(along, -1, 1));
        const upperDirection = reach
            .clone()
            .multiplyScalar(Math.cos(opening))
            .addScaledVector(side, Math.sin(opening));
        const elbow = upperDirection.clone().multiplyScalar(upperLength);
        const lowerDirection = reach.clone().multiplyScalar(distance).sub(elbow).normalize();
        const hinge = upperDirection.clone().cross(lowerDirection).normalize();
        const upper = basisTurn(this.outward, this.hinge, upperDirection, hinge);
        const straightLower = basisTurn(this.outward, this.hinge, lowerDirection, hinge);

        const neutralThumb = hinge.clone().cross(lowerDirection);
        const { blade, fingers } = held ?? { blade: neutralThumb, fingers: lowerDirection };
        const straighten = new Quaternion().setFromUnitVectors(fingers, lowerDirection);
        const thumb = blade.clone().applyQuaternion(straighten);
        const twist = signedAngle(neutralThumb, thumb, lowerDirection);
        const palm = lowerDirection.clone().cross(thumb).multiplyScalar(-mirror);
        const flex = Math.atan2(fingers.dot(palm), fingers.dot(lowerDirection));
        const deviation = Math.atan2(fingers.dot(thumb), fingers.dot(lowerDirection));

        const hangingHinge = goal.chest.clone();
        const hanging = DOWN.clone().applyQuaternion(hangingHinge);
        const neutralHinge = RIGHTWARDS.clone()
            .applyQuaternion(hangingHinge)
            .applyQuaternion(new Quaternion().setFromUnitVectors(hanging, upperDirection));
        const inward = -mirror * signedAngle(neutralHinge, hinge, upperDirection);
        const chestUpper = upperDirection.clone().applyQuaternion(goal.chest.clone().invert());
        const certain =
            1 - MathUtils.smoothstep(chestUpper.y, OVERHEAD.from, OVERHEAD.from + OVERHEAD.width);

        const pronation = -mirror * twist;
        const strain: Record<string, number> = {
            wristFlex: Math.max(0, radiansToDegrees(flex)),
            wristExtend: Math.max(0, radiansToDegrees(-flex)),
            wristRadial: Math.max(0, radiansToDegrees(deviation)),
            wristUlnar: Math.max(0, radiansToDegrees(-deviation)),
            pronation: Math.max(0, radiansToDegrees(pronation)),
            supination: Math.max(0, radiansToDegrees(-pronation)),
            inwardTurn: Math.max(0, radiansToDegrees(inward)) * certain,
            outwardTurn: Math.max(0, radiansToDegrees(-inward)) * certain,
        };
        let cost =
            ARM_COST.elbowPole * (1 - side.dot(perpendicularTo(reach, this.poleOf(goal)))) +
            (goal.blade
                ? ARM_COST.edge *
                  goal.edgeWeight *
                  (1 - fingers.dot(perpendicularTo(goal.blade, goal.edge)) ** 2)
                : 0);
        for (const [joint, { comfortable, hardest }] of Object.entries(ARM_LIMITS)) {
            const degrees = strain[joint];
            const past = Math.max(0, degrees - comfortable) / (hardest - comfortable);
            cost +=
                ARM_COST.comfortable * (degrees / comfortable) ** 2 +
                ARM_COST.strained * past ** 2 +
                (degrees > hardest ? ARM_COST.beyond * (degrees / hardest - 1) : 0);
        }
        const unlean = goal.chest.clone().invert();
        for (const share of TORSO_PROBES) {
            const probe = elbow
                .clone()
                .lerp(wrist.clone().normalize().multiplyScalar(distance), share)
                .add(goal.shoulder)
                .sub(goal.chestCentre)
                .applyQuaternion(unlean);
            probe.y += TORSO.below;
            const depth = 1 - probe.divide(TORSO.radii).length();
            if (depth > 0) cost += ARM_COST.insideTorso * depth;
        }
        const allowed = {
            twist:
                -mirror *
                degreesToRadians(
                    clamp(
                        radiansToDegrees(pronation),
                        -ARM_LIMITS.supination.hardest,
                        ARM_LIMITS.pronation.hardest
                    )
                ),
            flex: degreesToRadians(
                clamp(
                    radiansToDegrees(flex),
                    -ARM_LIMITS.wristExtend.hardest,
                    ARM_LIMITS.wristFlex.hardest
                )
            ),
            deviation: degreesToRadians(
                clamp(
                    radiansToDegrees(deviation),
                    -ARM_LIMITS.wristUlnar.hardest,
                    ARM_LIMITS.wristRadial.hardest
                )
            ),
        };
        return {
            cost,
            strain,
            upper,
            lower: new Quaternion()
                .setFromAxisAngle(lowerDirection, allowed.twist * FOREARM_TWIST_SHARE)
                .multiply(straightLower),
            hand: held
                ? this.yieldedHand(lowerDirection, neutralThumb, allowed)
                : basisTurn(this.outward, BLADE_REST, fingers, blade),
        };
    }

    private yieldedHand(
        forearm: Vector3,
        neutralThumb: Vector3,
        { twist, flex, deviation }: { twist: number; flex: number; deviation: number }
    ): Quaternion {
        const thumb = neutralThumb.clone().applyAxisAngle(forearm, twist);
        const palm = forearm.clone().cross(thumb).multiplyScalar(-this.mirror);
        const fingers = forearm
            .clone()
            .addScaledVector(palm, Math.tan(flex))
            .addScaledVector(thumb, Math.tan(deviation))
            .normalize();
        return basisTurn(
            this.outward,
            BLADE_REST,
            fingers,
            thumb.applyQuaternion(new Quaternion().setFromUnitVectors(forearm, fingers))
        );
    }
}

export class LegSolver {
    private static readonly HANGING = new Vector3(0, -1, 0);
    private static readonly HINGE = new Vector3(1, 0, 0);

    constructor(private readonly rest: IRestLeg) {}

    get longest(): number {
        return (this.rest.upperLength + this.rest.lowerLength) * LEG_REACH_SHARE;
    }

    heelPitchToReach({ hip, ankle, heading, pitch }: ILegGoal): number | null {
        for (let extra = pitch; extra <= HEEL.highest; extra += HEEL.step)
            if (this.liftedAnkle(ankle, heading, extra).distanceTo(hip) <= this.longest)
                return extra;
        return null;
    }

    private liftedAnkle(ankle: Vector3, heading: number, pitch: number): Vector3 {
        const turn = new Quaternion().setFromAxisAngle(BoneMath.UP, heading);
        const flat = this.rest.ankleFromBall.clone().applyQuaternion(turn);
        const lifted = this.rest.ankleFromBall
            .clone()
            .applyAxisAngle(LegSolver.HINGE, degreesToRadians(pitch))
            .applyQuaternion(turn);
        return ankle.clone().sub(flat).add(lifted);
    }

    solve(goal: ILegGoal): ILegPose {
        const { upperLength, lowerLength } = this.rest;
        const pitch = this.heelPitchToReach(goal) ?? HEEL.highest;
        const ankle = this.liftedAnkle(goal.ankle, goal.heading, pitch);
        const reach = ankle.sub(goal.hip);
        const distance = clamp(reach.length(), Number.EPSILON, this.longest);
        reach.normalize();
        const side = reach.clone().cross(BoneMath.UP.clone().cross(goal.knee)).normalize();
        const along =
            (upperLength ** 2 + distance ** 2 - lowerLength ** 2) / (2 * upperLength * distance);
        const opening = Math.acos(clamp(along, -1, 1));
        const upperDirection = reach
            .clone()
            .multiplyScalar(Math.cos(opening))
            .addScaledVector(side, Math.sin(opening));
        const lowerDirection = reach
            .clone()
            .multiplyScalar(distance)
            .addScaledVector(upperDirection, -upperLength)
            .normalize();
        const hinge = upperDirection.clone().cross(lowerDirection).normalize();
        const toes = new Quaternion().setFromAxisAngle(BoneMath.UP, goal.heading);
        return {
            upper: basisTurn(LegSolver.HANGING, LegSolver.HINGE, upperDirection, hinge),
            lower: basisTurn(LegSolver.HANGING, LegSolver.HINGE, lowerDirection, hinge),
            foot: toes
                .clone()
                .multiply(
                    new Quaternion().setFromAxisAngle(LegSolver.HINGE, degreesToRadians(pitch))
                ),
            toes,
        };
    }
}

function perpendicularTo(axis: Vector3, towards: Vector3): Vector3 {
    const side = towards.clone().addScaledVector(axis, -towards.dot(axis));
    if (side.lengthSq() < Number.EPSILON) side.set(axis.y, axis.z, axis.x).projectOnPlane(axis);
    return side.normalize();
}

function basisTurn(
    restFirst: Vector3,
    restSecond: Vector3,
    first: Vector3,
    second: Vector3
): Quaternion {
    const from = new Matrix4().makeBasis(
        restFirst,
        restSecond,
        restFirst.clone().cross(restSecond)
    );
    const to = new Matrix4().makeBasis(first, second, first.clone().cross(second));
    return new Quaternion().setFromRotationMatrix(to.multiply(from.transpose()));
}

function signedAngle(from: Vector3, to: Vector3, axis: Vector3): number {
    return Math.atan2(from.clone().cross(to).dot(axis), from.dot(to));
}

function smoothedAngles(angles: number[]): number[] {
    for (let index = 1; index < angles.length; index += 1)
        angles[index] -=
            TURN_AROUND * Math.round((angles[index] - angles[index - 1]) / TURN_AROUND);
    const { smoothingKeys } = ARM_SEARCH;
    const reach = Math.ceil(smoothingKeys * 3);
    return angles.map((_, centre) => {
        let sum = 0;
        let weights = 0;
        for (let offset = -reach; offset <= reach; offset += 1) {
            const weight = Math.exp(-((offset / smoothingKeys) ** 2) / 2);
            sum += weight * angles[clamp(centre + offset, 0, angles.length - 1)];
            weights += weight;
        }
        return sum / weights;
    });
}

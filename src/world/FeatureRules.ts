import type {
    EyeSpotRole,
    IClaimStamp,
    IEyeSpot,
    IFeatureRules,
    ILookCost,
    IRuleShape,
    RuleShapeKind,
    StampRole,
} from "@/types/world";
import { EYE_SPOTS, LOOK_BUDGETS } from "@/constants/world";
import { PLAYER } from "@/constants/player";
import { ERRORS } from "@/constants/strings";
import { cutShapeOf, distanceOutsideOrientedBox, isInsideOrientedBox } from "@/lib/groundBoxes";
import { createSeededRandom, derivedSeed, keysOf, yawFromDirection } from "@/lib/helpers";
import { yawFrame } from "@/lib/lineGeometry";
import {
    crossingHalfDepthOf,
    forEachStampSample,
    gapWalkElevationOf,
    STAMP_SAMPLE_SPACING,
    TRAVERSAL_LANE_HALF_WIDTH,
    TRAVERSAL_SHAPES,
    type GroundSampler,
} from "@/world/ChapterGeometry";

interface IRuleInput {
    cellSize: number;
    seed: number;
}

abstract class RuleEmitter {
    emit(stamp: IClaimStamp, index: number, input: IRuleInput): IFeatureRules {
        const seed = derivedSeed(input.seed, stamp.role, index);
        const shapes = this.shapesOf(stamp, input);
        return {
            stamp,
            seed,
            shapes,
            eyeSpots: eyeSpotsOf(shapes, seed),
        };
    }

    protected abstract shapesOf(stamp: IClaimStamp, input: IRuleInput): IRuleShape[];

    protected static killOf(stamp: IClaimStamp, takeOff: number): IRuleShape {
        return RuleEmitter.gapShapeOf(stamp, "kill", stamp.elevation, takeOff, {
            inward: Math.min(stamp.halfWidth, stamp.halfDepth),
            outward:
                stamp.faceWidth +
                cutShapeOf(stamp.role, stamp.halfWidth, stamp.halfDepth).outerReach,
        });
    }

    protected static jumpOf(stamp: IClaimStamp, takeOff: number): IRuleShape {
        return RuleEmitter.gapShapeOf(stamp, "jump", takeOff, takeOff, {
            inward: PLAYER.radius,
            outward: 0,
        });
    }

    private static gapShapeOf(
        stamp: IClaimStamp,
        kind: RuleShapeKind,
        bottom: number,
        takeOff: number,
        lookBand: IRuleShape["lookBand"]
    ): IRuleShape {
        return {
            kind,
            centerX: stamp.centerX,
            centerZ: stamp.centerZ,
            halfWidth: stamp.halfWidth,
            halfDepth: stamp.halfDepth,
            yaw: stamp.yaw,
            bottom,
            top: takeOff,
            rim: takeOff,
            collides: false,
            lookBand,
        };
    }
}

class PlainRules extends RuleEmitter {
    protected shapesOf(): IRuleShape[] {
        return [];
    }
}

class CrossingGapRules extends RuleEmitter {
    protected shapesOf(stamp: IClaimStamp, { cellSize }: IRuleInput): IRuleShape[] {
        const takeOff = gapWalkElevationOf(stamp.elevation);
        return [
            RuleEmitter.killOf(stamp, takeOff),
            RuleEmitter.jumpOf(stamp, takeOff),
            {
                kind: "walk",
                centerX: stamp.centerX,
                centerZ: stamp.centerZ,
                halfWidth: Math.max(TRAVERSAL_LANE_HALF_WIDTH, cellSize),
                halfDepth: crossingHalfDepthOf(stamp.halfDepth),
                yaw: stamp.yaw,
                bottom: takeOff - cellSize,
                top: takeOff,
                rim: takeOff,
                collides: false,
                lookBand: { inward: 0, outward: 0 },
            },
        ];
    }
}

class WallRunGapRules extends RuleEmitter {
    protected shapesOf(stamp: IClaimStamp): IRuleShape[] {
        const takeOff = stamp.elevation + TRAVERSAL_SHAPES.wallRunGap.gapDepth;
        return [RuleEmitter.killOf(stamp, takeOff), RuleEmitter.jumpOf(stamp, takeOff)];
    }
}

export function buildFeatureRules(
    stamps: readonly IClaimStamp[],
    input: IRuleInput
): IFeatureRules[] {
    return stamps.map((stamp, index) => RULE_EMITTERS[stamp.role].emit(stamp, index, input));
}

export function ruleShapeAt(
    rules: readonly IFeatureRules[],
    kind: RuleShapeKind,
    localX: number,
    localZ: number
): IRuleShape {
    for (const { shapes } of rules)
        for (const shape of shapes)
            if (shape.kind === kind && isInsideOrientedBox(localX, localZ, shape, shape.yaw))
                return shape;
    throw new Error(ERRORS.missingRuleShape(kind, localX, localZ));
}

export function settleKillRims(
    rules: readonly IFeatureRules[],
    elevationAt: GroundSampler,
    panelReach: number
): void {
    for (const { shapes } of rules)
        for (const kill of shapes) {
            if (kill.kind !== "kill") continue;
            const cosine = Math.cos(kill.yaw);
            const sine = Math.sin(kill.yaw);
            const rimReach = kill.lookBand.outward + panelReach;
            let rim = Infinity;
            forEachStampSample(kill, rimReach + STAMP_SAMPLE_SPACING * 2, (x, z) => {
                if (
                    distanceOutsideOrientedBox(
                        x - kill.centerX,
                        z - kill.centerZ,
                        cosine,
                        sine,
                        kill.halfWidth,
                        kill.halfDepth
                    ) > rimReach
                )
                    rim = Math.min(rim, elevationAt(x, z));
            });
            kill.rim = rim;
        }
}

function eyeSpotsOf(shapes: readonly IRuleShape[], seed: number): IEyeSpot[] {
    const spots: IEyeSpot[] = [];
    const nextRandom = createSeededRandom(seed);
    for (const shape of shapes) {
        if (shape.kind !== "jump" && shape.kind !== "kill") continue;
        const { alongX, alongZ, acrossX, acrossZ } = yawFrame(shape.yaw);
        const spotAt = (
            across: number,
            along: number,
            role: EyeSpotRole,
            facingAcross: number,
            facingAlong: number
        ) =>
            spots.push({
                x: shape.centerX + acrossX * across + alongX * along,
                z: shape.centerZ + acrossZ * across + alongZ * along,
                yaw: yawFromDirection(
                    acrossX * facingAcross + alongX * facingAlong,
                    acrossZ * facingAcross + alongZ * facingAlong
                ),
                role,
            });
        if (shape.kind === "jump") {
            for (let end = -1; end <= 1; end += 2)
                for (const share of EYE_SPOTS.lipAcrossShares)
                    spotAt(share * shape.halfWidth, end * shape.halfDepth, "lip", 0, -end);
            continue;
        }
        for (let acrossSide = -1; acrossSide <= 1; acrossSide += 2)
            for (let alongSide = -1; alongSide <= 1; alongSide += 2)
                spotAt(
                    acrossSide * shape.halfWidth,
                    alongSide * shape.halfDepth,
                    "corner",
                    acrossSide,
                    alongSide
                );
        for (let accent = 0; accent < EYE_SPOTS.accentsPerKill; accent += 1) {
            const side = nextRandom() < 0.5 ? -1 : 1;
            const along = (nextRandom() * 2 - 1) * shape.halfDepth * EYE_SPOTS.accentAlongShare;
            spotAt(side * shape.halfWidth, along, "accent", -side, 0);
        }
    }
    return spots;
}

export function lookBudgetOverruns(costs: readonly ILookCost[]): string[] {
    const overruns: string[] = [];
    for (const cost of costs) {
        const budget = LOOK_BUDGETS[cost.look];
        for (const field of keysOf(budget))
            if (cost[field] > budget[field])
                overruns.push(ERRORS.lookBudget(cost.look, field, cost[field], budget[field]));
    }
    return overruns;
}

const PLAIN_RULES = new PlainRules();

const RULE_EMITTERS: Record<StampRole, RuleEmitter> = {
    wallRunGap: new WallRunGapRules(),
    wallRunFace: PLAIN_RULES,
    crossingGap: new CrossingGapRules(),
};

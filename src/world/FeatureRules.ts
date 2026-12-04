import type {
    EyeSpotRole,
    IClaimStamp,
    IEyeSpot,
    IFeatureRules,
    ILinkPath,
    ILookCost,
    IRuleShape,
    LookKind,
    RuleShapeKind,
    StampRole,
    LookTier,
} from "@/types/world";
import { EYE_SPOTS, LOOK_BUDGETS } from "@/constants/world";
import { CROSSING_SPAN, PLAYER } from "@/constants/player";
import { ERRORS } from "@/constants/strings";
import { cutShapeOf, distanceOutsideOrientedBox } from "@/lib/groundBoxes";
import { createSeededRandom, derivedSeed, yawFromDirection } from "@/lib/helpers";
import { yawFrame } from "@/lib/lineGeometry";
import {
    crossingHalfDepthOf,
    forEachStampSample,
    gapWalkElevationOf,
    STAMP_SAMPLE_SPACING,
    TRAVERSAL_SHAPES,
    traversalCutOf,
    type GroundSampler,
} from "@/world/ChapterGeometry";

interface IRuleInput {
    linkPaths: readonly ILinkPath[];
    cellSize: number;
    seed: number;
}

abstract class RuleEmitter {
    abstract readonly look: LookKind | null;

    emit(stamp: IClaimStamp, index: number, input: IRuleInput): IFeatureRules {
        const seed = derivedSeed(input.seed, stamp.role, index);
        const shapes = this.shapesOf(stamp, input);
        return {
            stamp,
            seed,
            shapes,
            eyeSpots: eyeSpotsOf(shapes, seed),
            look: this.look,
        };
    }

    protected abstract shapesOf(stamp: IClaimStamp, input: IRuleInput): IRuleShape[];

    protected static killOf(stamp: IClaimStamp, takeOff: number): IRuleShape {
        return {
            kind: "kill",
            centerX: stamp.centerX,
            centerZ: stamp.centerZ,
            halfWidth: stamp.halfWidth,
            halfDepth: stamp.halfDepth,
            yaw: stamp.yaw,
            bottom: stamp.elevation,
            top: takeOff,
            rim: takeOff,
            collides: false,
            lookBand: {
                inward: Math.min(stamp.halfWidth, stamp.halfDepth),
                outward:
                    stamp.faceWidth +
                    cutShapeOf(stamp.role, stamp.halfWidth, stamp.halfDepth).outerReach,
            },
        };
    }

    protected static jumpOf(stamp: IClaimStamp, takeOff: number): IRuleShape {
        return {
            kind: "jump",
            centerX: stamp.centerX,
            centerZ: stamp.centerZ,
            halfWidth: stamp.halfWidth,
            halfDepth: stamp.halfDepth,
            yaw: stamp.yaw,
            bottom: takeOff,
            top: takeOff,
            rim: takeOff,
            collides: false,
            lookBand: { inward: PLAYER.radius, outward: 0 },
        };
    }
}

class PlainRules extends RuleEmitter {
    readonly look = null;

    protected shapesOf(): IRuleShape[] {
        return [];
    }
}

class CrossingGapRules extends RuleEmitter {
    readonly look = "crossingGap";

    protected shapesOf(stamp: IClaimStamp, { linkPaths, cellSize }: IRuleInput): IRuleShape[] {
        const takeOff = gapWalkElevationOf(stamp.elevation);
        const shapes = [RuleEmitter.killOf(stamp, takeOff), RuleEmitter.jumpOf(stamp, takeOff)];
        const corridor = stamp.linkIndex === null ? undefined : linkPaths[stamp.linkIndex];
        if (!corridor) return shapes;
        const { laneHalfWidth } = traversalCutOf(corridor, CROSSING_SPAN);
        shapes.push({
            kind: "walk",
            centerX: stamp.centerX,
            centerZ: stamp.centerZ,
            halfWidth: Math.max(laneHalfWidth, cellSize),
            halfDepth: crossingHalfDepthOf(stamp.halfDepth),
            yaw: stamp.yaw,
            bottom: takeOff - cellSize,
            top: takeOff,
            rim: takeOff,
            collides: false,
            lookBand: { inward: 0, outward: 0 },
        });
        return shapes;
    }
}

class CrossingFlankRules extends RuleEmitter {
    readonly look = "crossingGap";

    protected shapesOf(stamp: IClaimStamp): IRuleShape[] {
        return [RuleEmitter.killOf(stamp, gapWalkElevationOf(stamp.elevation))];
    }
}

class WallRunGapRules extends RuleEmitter {
    readonly look = null;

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
            if (
                shape.kind === kind &&
                distanceOutsideOrientedBox(
                    localX - shape.centerX,
                    localZ - shape.centerZ,
                    Math.cos(shape.yaw),
                    Math.sin(shape.yaw),
                    shape.halfWidth,
                    shape.halfDepth
                ) <= 0
            )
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
        if (shape.kind === "jump")
            for (const end of [-1, 1])
                for (const share of EYE_SPOTS.lipAcrossShares)
                    spotAt(share * shape.halfWidth, end * shape.halfDepth, "lip", 0, -end);
        if (shape.kind === "jump") continue;
        for (const acrossSide of [-1, 1])
            for (const alongSide of [-1, 1])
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

export function lookBudgetOverruns(costs: readonly ILookCost[], lookTier: LookTier): string[] {
    const overruns: string[] = [];
    for (const { look, nearTriangles, farTriangles, instances } of costs) {
        const budget = LOOK_BUDGETS[look][lookTier];
        const checks: [string, number, number][] = [
            ["nearTriangles", nearTriangles, budget.nearTriangles],
            ["farTriangles", farTriangles, budget.farTriangles],
            ["instances", instances, budget.instances],
        ];
        for (const [field, value, limit] of checks)
            if (value > limit) overruns.push(ERRORS.lookBudget(look, field, value, limit));
    }
    return overruns;
}

const PLAIN_RULES = new PlainRules();

const RULE_EMITTERS: Record<StampRole, RuleEmitter> = {
    wallRunGap: new WallRunGapRules(),
    linkGrade: PLAIN_RULES,
    wallRunFace: PLAIN_RULES,
    corridorBank: PLAIN_RULES,
    sealRing: PLAIN_RULES,
    sealTier: PLAIN_RULES,
    gateOpening: PLAIN_RULES,
    crossingGap: new CrossingGapRules(),
    crossingFlank: new CrossingFlankRules(),
};

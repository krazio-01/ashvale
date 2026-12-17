import { CLIP } from "@/constants/characters";
import { PARRY, ATTACK_WARNING } from "@/constants/combat";
import {
    defineMove,
    hitWindow,
    SHARED_REACTIONS,
    WEAPON_HIT_SHAPE,
} from "@/systems/combat/moveSets/moveDefinition";
import type { MoveDefaults } from "@/systems/combat/moveSets/moveDefinition";
import type {
    HitShape,
    ICancelWindow,
    IMoveDefinition,
    IMoveSet,
    IMoveWindow,
    ImpactTier,
    MoveTag,
    IProjectileLaunch,
    IWarpWindow,
    SwingDirection,
} from "@/types/combat";

export const ENEMY_DEFENSE_MOVE_IDS = {
    parry: "enemy_parry",
    dodge: "enemy_dodge",
};

const RECOVERY_CANCEL_AFTER = 0.25;
const LATEST_MOVEMENT_CANCEL = 0.95;
const CHAIN_INTO: readonly MoveTag[] = ["light", "heavy"];
const TRACKING_TURN_RATE = 6;
const ENEMY_MOVE_DEFAULTS: MoveDefaults = {
    fadeSeconds: 0.08,
    requires: "any",
    minimumWindupSeconds: ATTACK_WARNING.minimumWindupSeconds,
};

interface IStrikeSpec {
    id: string;
    clip: string;
    playbackRate?: number;
    window: readonly [number, number];
    shape?: HitShape;
    damageScale: number;
    poiseDamage: number;
    impact: ImpactTier;
    knockback: number;
    swing: SwingDirection;
    dodgeOnly?: boolean;
    armor?: IMoveWindow;
    chainAt?: number;
    followedBy?: string;
    warp?: IWarpWindow;
}

interface IProjectileMoveSpec {
    id: string;
    clip: string;
    playbackRate?: number;
    projectile: IProjectileLaunch;
    chainAt?: number;
}

function baseMove(id: string, clip: string, playbackRate = 1): IMoveDefinition {
    return defineMove(ENEMY_MOVE_DEFAULTS, { id, clip, tags: ["light"], playbackRate });
}

function attackTracking(to: number): NonNullable<IMoveDefinition["tracking"]> {
    return { from: 0, to, turnRate: TRACKING_TURN_RATE };
}

function attackCancels(committedUntil: number, chainAt?: number): ICancelWindow[] {
    const movementCancel: ICancelWindow = {
        from: Math.min(committedUntil + RECOVERY_CANCEL_AFTER, LATEST_MOVEMENT_CANCEL),
        to: 1,
        into: ["movement"],
    };

    return chainAt === undefined
        ? [movementCancel]
        : [{ from: chainAt, to: 1, into: CHAIN_INTO }, movementCancel];
}

export function strike(spec: IStrikeSpec): IMoveDefinition {
    return buildStrike(spec, spec.followedBy);
}

function buildStrike(spec: IStrikeSpec, followedBy: string | undefined): IMoveDefinition {
    const [from, to] = spec.window;
    const { shape = WEAPON_HIT_SHAPE, dodgeOnly = false } = spec;
    return Object.assign(baseMove(spec.id, spec.clip, spec.playbackRate), {
        armor: spec.armor,
        warp: spec.warp,
        followedBy,
        tracking: attackTracking(from),
        hits: [
            hitWindow(from, to, {
                shape,
                damageScale: spec.damageScale,
                poiseDamage: spec.poiseDamage,
                impact: spec.impact,
                knockback: spec.knockback,
                parryable: !dodgeOnly,
                dodgeOnly,
                swing: spec.swing,
            }),
        ],
        cancels: attackCancels(to, spec.chainAt),
    });
}

export function strikeWithRecovery(
    spec: Omit<IStrikeSpec, "followedBy">,
    recoveryClip: string
): IMoveDefinition[] {
    const recoveryId = `${spec.id}_recover`;
    return [buildStrike(spec, recoveryId), recovery(recoveryId, recoveryClip)];
}

export function projectileMove(spec: IProjectileMoveSpec): IMoveDefinition {
    return Object.assign(baseMove(spec.id, spec.clip, spec.playbackRate), {
        tracking: attackTracking(spec.projectile.at),
        projectile: spec.projectile,
        cancels: attackCancels(spec.projectile.at, spec.chainAt),
    });
}

function recovery(id: string, clip: string): IMoveDefinition {
    const move = baseMove(id, clip);
    move.tags = [];
    move.cancels = [{ from: 0.5, to: 1, into: ["movement", "dodge", "parry"] }];
    return move;
}

export function enemyMoveSet(
    moves: readonly IMoveDefinition[],
    dodgeClip: string = CLIP.dodgeBackstep
): IMoveSet {
    const byId: Record<string, IMoveDefinition> = {
        [ENEMY_DEFENSE_MOVE_IDS.parry]: {
            ...baseMove(ENEMY_DEFENSE_MOVE_IDS.parry, CLIP.parry),
            tags: ["parry"],
            fadeSeconds: 0.03,
            parrySeconds: PARRY.windowSeconds,
            cancels: [{ from: 0.55, to: 1, into: ["movement"] }],
        },
        [ENEMY_DEFENSE_MOVE_IDS.dodge]: {
            ...baseMove(ENEMY_DEFENSE_MOVE_IDS.dodge, dodgeClip),
            tags: ["dodge"],
            fadeSeconds: 0.04,
            rootMotionScale: 0.5,
            invulnerable: { from: 0.02, to: 0.55 },
            cancels: [{ from: 0.5, to: 1, into: ["movement"] }],
        },
    };
    for (const move of moves) byId[move.id] = move;

    return {
        moves: byId,
        entry: {},
        reactions: {
            flinch: [CLIP.reactFlinch],
            knockback: [CLIP.reactKnockback],
            stagger: CLIP.reactStagger,
            parried: {
                parry: { high: CLIP.reactParriedHigh, side: CLIP.reactParriedSide },
                perfect: { high: CLIP.reactGuardBrokenHigh, side: CLIP.reactGuardBrokenSide },
            },
            ...SHARED_REACTIONS,
        },
    };
}

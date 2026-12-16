import { metresToUnits } from "@/constants/world";
import { CLIP, SKELETON_BONES } from "@/constants/characters";
import {
    enemyMoveSet,
    strike,
    strikeWithRecovery,
    projectileMove,
} from "@/systems/combat/moveSets/enemyMoveBuilders";
import type { HitShape, IMoveDefinition, ProjectileKind } from "@/types/combat";

const WRAITH_LAUNCH_AT = 0.3;
const LUNGE_HIT_START = 0.17;
const LUNGE_HIT_END = 0.26;

export const GOLEM_MOVE_IDS = {
    greatCleave: "golem_great_cleave",
    backhand: "golem_backhand",
    lowSweep: "golem_low_sweep",
    slam: "golem_slam",
};

export const GOLEM_MOVES = enemyMoveSet([
    strike({
        id: GOLEM_MOVE_IDS.greatCleave,
        clip: CLIP.enemyGreatCleave,
        window: [0.31, 0.4],
        damageScale: 1.6,
        poiseDamage: 40,
        impact: "heavy",
        knockback: 8,
        swing: "high",
        armor: { from: 0.1, to: 0.4 },
    }),
    strike({
        id: GOLEM_MOVE_IDS.backhand,
        clip: CLIP.enemyBackhand,
        window: [0.21, 0.3],
        shape: socketHit(SKELETON_BONES.hands.left, 0.45),
        damageScale: 1,
        poiseDamage: 25,
        impact: "light",
        knockback: 6,
        swing: "side",
    }),
    strike({
        id: GOLEM_MOVE_IDS.lowSweep,
        clip: CLIP.enemyLowSweep,
        window: [0.26, 0.4],
        damageScale: 1.8,
        poiseDamage: 50,
        impact: "heavy",
        knockback: 9,
        swing: "side",
        dodgeOnly: true,
        armor: { from: 0.1, to: 0.4 },
    }),
    strike({
        id: GOLEM_MOVE_IDS.slam,
        clip: CLIP.enemySwipe,
        playbackRate: 1.6,
        window: [0.42, 0.48],
        damageScale: 1.6,
        poiseDamage: 40,
        impact: "heavy",
        knockback: 8,
        swing: "high",
        armor: { from: 0.2, to: 0.48 },
    }),
]);

export const GREMLIN_MOVE_IDS = {
    jab: "gremlin_jab",
    stab: "gremlin_stab",
    hook: "gremlin_hook",
    scratch: "gremlin_scratch",
    pounce: "gremlin_pounce",
};

export const GREMLIN_MOVES = enemyMoveSet(
    [
        strike({
            id: GREMLIN_MOVE_IDS.jab,
            clip: CLIP.enemyJab,
            playbackRate: 1.2,
            window: [0.16, 0.24],
            shape: socketHit(SKELETON_BONES.hands.left, 0.3),
            damageScale: 0.8,
            poiseDamage: 8,
            impact: "light",
            knockback: 2,
            swing: "side",
            chainAt: 0.24,
        }),
        strike({
            id: GREMLIN_MOVE_IDS.stab,
            clip: CLIP.enemyPunch,
            playbackRate: 1.2,
            window: [0.17, 0.27],
            damageScale: 1,
            poiseDamage: 10,
            impact: "light",
            knockback: 3,
            swing: "side",
            chainAt: 0.27,
        }),
        ...strikeWithRecovery(
            {
                id: GREMLIN_MOVE_IDS.hook,
                clip: CLIP.enemyHook,
                window: [0.5, 0.64],
                damageScale: 1.2,
                poiseDamage: 14,
                impact: "light",
                knockback: 4,
                swing: "side",
            },
            CLIP.enemyHookRecover
        ),
        strike({
            id: GREMLIN_MOVE_IDS.scratch,
            clip: CLIP.enemyScratch,
            playbackRate: 1.2,
            window: [0.3, 0.39],
            damageScale: 1.1,
            poiseDamage: 12,
            impact: "light",
            knockback: 3,
            swing: "side",
        }),
        strike({
            id: GREMLIN_MOVE_IDS.pounce,
            clip: CLIP.enemyLunge,
            window: [LUNGE_HIT_START, LUNGE_HIT_END],
            damageScale: 1.2,
            poiseDamage: 14,
            impact: "light",
            knockback: 4,
            swing: "side",
            warp: lungeWarp(2.5, 0.5),
        }),
    ],
    CLIP.dodgeRoll
);

export const SENTINEL_MOVE_IDS = {
    slashA: "sentinel_slash_a",
    slashB: "sentinel_slash_b",
    slashC: "sentinel_slash_c",
    cleave: "sentinel_cleave",
    risingCut: "sentinel_rising_cut",
    lunge: "sentinel_lunge",
    thrust: "sentinel_thrust",
};

export const SENTINEL_MOVES = enemyMoveSet([
    ...strikeWithRecovery(
        {
            id: SENTINEL_MOVE_IDS.slashA,
            clip: CLIP.enemySlashA,
            window: [0.5, 0.75],
            damageScale: 1,
            poiseDamage: 14,
            impact: "light",
            knockback: 3,
            swing: "side",
            chainAt: 0.75,
        },
        CLIP.enemySlashARecover
    ),
    ...strikeWithRecovery(
        {
            id: SENTINEL_MOVE_IDS.slashB,
            clip: CLIP.enemySlashB,
            window: [0.4, 0.67],
            damageScale: 1,
            poiseDamage: 14,
            impact: "light",
            knockback: 3,
            swing: "side",
            chainAt: 0.67,
        },
        CLIP.enemySlashBRecover
    ),
    strike({
        id: SENTINEL_MOVE_IDS.slashC,
        clip: CLIP.enemySlashC,
        window: [0.3, 0.35],
        damageScale: 1.4,
        poiseDamage: 24,
        impact: "heavy",
        knockback: 6,
        swing: "side",
    }),
    strike({
        id: SENTINEL_MOVE_IDS.cleave,
        clip: CLIP.enemyCleave,
        window: [0.22, 0.29],
        damageScale: 1.5,
        poiseDamage: 30,
        impact: "heavy",
        knockback: 7,
        swing: "high",
    }),
    strike({
        id: SENTINEL_MOVE_IDS.risingCut,
        clip: CLIP.enemyRisingCut,
        window: [0.21, 0.3],
        damageScale: 1.1,
        poiseDamage: 18,
        impact: "light",
        knockback: 4,
        swing: "high",
    }),
    strike({
        id: SENTINEL_MOVE_IDS.lunge,
        clip: CLIP.enemyLunge,
        window: [LUNGE_HIT_START, LUNGE_HIT_END],
        damageScale: 1.2,
        poiseDamage: 18,
        impact: "light",
        knockback: 5,
        swing: "side",
        warp: lungeWarp(3, 0.6),
    }),
    strike({
        id: SENTINEL_MOVE_IDS.thrust,
        clip: CLIP.enemyThrust,
        window: [0.24, 0.32],
        damageScale: 1.8,
        poiseDamage: 40,
        impact: "heavy",
        knockback: 8,
        swing: "side",
        dodgeOnly: true,
    }),
]);

export const WRAITH_MOVE_IDS = {
    bolt: "wraith_bolt",
    followUpBolt: "wraith_bolt_2",
    blast: "wraith_blast",
    scratch: "wraith_scratch",
};

export const WRAITH_MOVES = enemyMoveSet([
    wraithHurl({ id: WRAITH_MOVE_IDS.bolt, kind: "bolt", playbackRate: 1.2, chainAt: 0.5 }),
    wraithHurl({ id: WRAITH_MOVE_IDS.followUpBolt, kind: "bolt", playbackRate: 1.2 }),
    wraithHurl({ id: WRAITH_MOVE_IDS.blast, kind: "blast", playbackRate: 0.75 }),
    strike({
        id: WRAITH_MOVE_IDS.scratch,
        clip: CLIP.enemyScratch,
        playbackRate: 1.2,
        window: [0.3, 0.39],
        shape: socketHit(SKELETON_BONES.hands.right, 0.35),
        damageScale: 1,
        poiseDamage: 12,
        impact: "light",
        knockback: 3,
        swing: "side",
    }),
]);

interface IWraithHurlSpec {
    id: string;
    kind: ProjectileKind;
    playbackRate: number;
    chainAt?: number;
}

function socketHit(bone: string, radiusMetres: number): HitShape {
    return { kind: "socket", bone, radius: metresToUnits(radiusMetres) };
}

function lungeWarp(maxMetres: number, stopMetres: number) {
    return {
        from: 0,
        to: LUNGE_HIT_START,
        maxDistance: metresToUnits(maxMetres),
        stopDistance: metresToUnits(stopMetres),
    };
}

function wraithHurl({ id, kind, playbackRate, chainAt }: IWraithHurlSpec): IMoveDefinition {
    return projectileMove({
        id,
        playbackRate,
        chainAt,
        clip: CLIP.enemyHurl,
        projectile: { at: WRAITH_LAUNCH_AT, kind, socket: SKELETON_BONES.hands.right },
    });
}

import { metresToUnits } from "@/constants/world";
import { CLIP, SKELETON_BONES } from "@/constants/characters";
import { HUD_TEXT } from "@/constants/strings";
import { PARRY, TARGETING } from "@/constants/combat";
import { CUE_MOTION } from "@/constants/effects";
import { ATTACK, DODGE, JUMP_RISE_SECONDS, PLAYER, PLAYER_MOVEMENT } from "@/constants/player";
import {
    clipGripWindow,
    clipMark,
    defineMove,
    SHARED_REACTIONS,
    hitWindow,
    progressAtClipShare,
    type MoveSpec,
} from "@/systems/combat/moveSets/moveDefinition";
import type {
    ICancelWindow,
    IHitWindow,
    IMomentum,
    ImpactTier,
    IMoveDefinition,
    IMoveSet,
    IWarpWindow,
    MoveTag,
    ParryTier,
    SwingDirection,
} from "@/types/combat";

const EVERYTHING: readonly MoveTag[] = [
    "light",
    "heavy",
    "dodge",
    "parry",
    "shoot",
    "movement",
    "jump",
    "stance",
];

const PLUNGE_RAISE = { from: 0.73, to: 0.84 };

const PLUNGE_SLAM = { from: 0.84, to: 1 };

const SWORD_GAP_CLOSE = { maxDistance: metresToUnits(5), stopDistance: metresToUnits(0.45) };

const SLIDE_GLIDE: IMomentum = { deceleration: PLAYER.height, poseReach: PLAYER.slidePoseReach };

const SLIDE_BRAKE: IMomentum = { ...SLIDE_GLIDE, deceleration: PLAYER.height * 3 };

const SLIDE_FOLLOW_UP = { light: "sword_dash_attack" };

const LAND_SECONDS = 0.4;

const LAND_MOVEMENT_UNLOCK_SECONDS = LAND_SECONDS * 0.25;

const LANDING = PLAYER_MOVEMENT.landing;

const WALL_RUN_MOVEMENT = PLAYER_MOVEMENT.wallRun;

const MANTLE_RISE_END = PLAYER_MOVEMENT.mantle.riseEnd;

const MANTLE_TURN_END = 0.3;

const PARRY_TIERS: readonly ParryTier[] = ["parry", "perfect"];

const SWING_DIRECTIONS: readonly SwingDirection[] = ["high", "side"];

export const PARRY_DEFLECTS: Record<
    ParryTier,
    Record<SwingDirection, { id: string; clip: string }>
> = {
    parry: {
        high: { id: "parry_deflect_high", clip: CLIP.parryDeflectHigh },
        side: { id: "parry_deflect_side", clip: CLIP.parryDeflectSide },
    },
    perfect: {
        high: { id: "parry_perfect_high", clip: CLIP.parryPerfectHigh },
        side: { id: "parry_perfect_side", clip: CLIP.parryPerfectSide },
    },
};

const STANCE_MOVES = {
    draw: { clip: CLIP.swordDraw, target: "hand", cue: "swordDraw" },
    sheathe: { clip: CLIP.swordSheathe, target: "carry", cue: "swordSheathe" },
} as const;

export const PLAYER_MOVE_IDS = {
    counter: "sword_counter",
};

export const PLAYER_MOVES: IMoveSet = {
    moves: Object.fromEntries(
        [
            trackedStrike(
                {
                    id: "sword_light_1",
                    clip: CLIP.swordLight1,
                    tags: ["light"],
                    playbackRate: attackRate(2),
                    focusGain: 0.18,
                    cancels: comboCancels(0.63, 0.53, 0.84),
                    next: { light: "sword_light_2", heavy: "sword_heavy_finisher" },
                },
                hitWindow(0.37, 0.59),
                14,
                { from: 0.04, ...SWORD_GAP_CLOSE }
            ),
            trackedStrike(
                {
                    id: "sword_light_2",
                    clip: CLIP.swordLight2,
                    tags: ["light"],
                    playbackRate: attackRate(1.85),
                    focusGain: 0.18,
                    cancels: comboCancels(0.62, 0.52, 0.83),
                    next: { light: "sword_light_3", heavy: "sword_heavy_finisher" },
                },
                hitWindow(0.33, 0.58),
                14,
                { from: 0.04, ...SWORD_GAP_CLOSE }
            ),
            trackedStrike(
                {
                    id: "sword_light_3",
                    clip: CLIP.swordLight3,
                    tags: ["light"],
                    playbackRate: attackRate(2),
                    focusGain: 0.2,
                    cancels: comboCancels(0.78, 0.68, 0.95),
                    next: { light: "sword_light_4", heavy: "sword_heavy_finisher" },
                },
                hitWindow(0.41, 0.74, { poiseDamage: 14 }),
                14,
                { from: 0.1, ...SWORD_GAP_CLOSE }
            ),
            trackedStrike(
                {
                    id: "sword_light_4",
                    clip: CLIP.swordLight4,
                    tags: ["light"],
                    playbackRate: attackRate(1.85),
                    focusGain: 0.3,
                    cancels: comboCancels(0.46, 0.36, 0.8),
                    next: { light: "sword_light_1" },
                },
                hitWindow(0.21, 0.42, {
                    damageScale: 1.6,
                    poiseDamage: 26,
                    impact: "heavy",
                    knockback: 6,
                }),
                12,
                { from: 0, ...SWORD_GAP_CLOSE }
            ),
            trackedStrike(
                {
                    id: "sword_heavy",
                    clip: CLIP.swordHeavy,
                    tags: ["heavy"],
                    playbackRate: attackRate(2.9),
                    staminaCost: 12,
                    spendsFocus: true,
                    hold: { at: 0.44, while: "heavyHeld" },
                    armor: { from: 0.05, to: 0.74 },
                    cancels: comboCancels(0.8, 0.74, 0.9),
                },
                hitWindow(0.51, 0.72, {
                    damageScale: 2.2,
                    poiseDamage: 38,
                    impact: "heavy",
                    knockback: 7,
                    parryable: false,
                }),
                10,
                { from: 0.3, maxDistance: metresToUnits(4), stopDistance: 0 }
            ),
            trackedStrike(
                {
                    id: "sword_heavy_finisher",
                    clip: CLIP.swordHeavyFinisher,
                    tags: ["heavy"],
                    playbackRate: attackRate(2.8),
                    staminaCost: 14,
                    spendsFocus: true,
                    armor: { from: 0.1, to: 0.9 },
                    cancels: comboCancels(0.94, 0.84, 0.97),
                },
                hitWindow(0.86, 0.9, {
                    damageScale: 2.6,
                    poiseDamage: 46,
                    impact: "heavy",
                    knockback: 8,
                    parryable: false,
                }),
                10,
                { from: 0.55, ...SWORD_GAP_CLOSE }
            ),
            move({
                id: "sword_dash_attack",
                cues: [{ id: "dash" }],
                clip: CLIP.swordLight3,
                tags: ["light"],
                playbackRate: attackRate(2),
                staminaCost: 8,
                focusGain: 0.2,
                hits: [
                    hitWindow(0.41, 0.74, { damageScale: 1.3, poiseDamage: 20, parryable: false }),
                ],
                cancels: comboCancels(0.78, 0.68, 0.95),
                warp: {
                    from: 0,
                    to: 0.41,
                    maxDistance: metresToUnits(7),
                    stopDistance: metresToUnits(0.45),
                },
                next: { light: "sword_light_4", heavy: "sword_heavy_finisher" },
            }),
            trackedStrike(
                {
                    id: "sword_gap_closer",
                    cues: [{ id: "dash" }],
                    clip: CLIP.enemyLunge,
                    tags: ["light"],
                    staminaCost: 12,
                    focusGain: 0.2,
                    cancels: comboCancels(0.4, 0.3, 0.8),
                    next: { light: "sword_light_2", heavy: "sword_heavy_finisher" },
                },
                hitWindow(0.17, 0.26, { damageScale: 1.2, poiseDamage: 18, knockback: 5 }),
                20,
                {
                    from: 0,
                    maxDistance: TARGETING.gapCloseMaxDistance,
                    stopDistance: SWORD_GAP_CLOSE.stopDistance,
                }
            ),
            move({
                id: PLAYER_MOVE_IDS.counter,
                clip: CLIP.swordCounter,
                tags: ["light"],
                fadeSeconds: 0.03,
                focusGain: 0.3,
                invulnerable: { from: 0, to: 0.6 },
                hits: [
                    hitWindow(0.15, 0.33, {
                        damageScale: 1.8,
                        poiseDamage: 60,
                        impact: "heavy",
                        knockback: 7,
                        parryable: false,
                    }),
                ],
                cancels: comboCancels(0.37, 0.27, 0.8),
                tracking: { from: 0, to: 0.25, turnRate: 20 },
                warp: {
                    from: 0,
                    to: 0.25,
                    maxDistance: metresToUnits(3),
                    stopDistance: metresToUnits(0.45),
                },
                next: { light: "sword_light_2" },
            }),
            dodgeMove("dodge_backstep", CLIP.dodgeBackstep, 0.05, 0.75),
            dodgeMove("dodge_left", CLIP.dodgeLeft, 0.1, 0.8, {
                rootMotionScale: DODGE.targetTravelMetres / DODGE.leftClipTravelMetres,
            }),
            dodgeMove("dodge_right", CLIP.dodgeRight, 0.12, 0.8, {
                rootMotionScale: DODGE.targetTravelMetres / DODGE.rightClipTravelMetres,
            }),
            slideMove({
                id: "slide_start",
                cues: [
                    {
                        id: "slideStart",
                        delaySeconds: CUE_MOTION.slideDropClipSeconds,
                    },
                    {
                        id: "slideSpray",
                        delaySeconds: CUE_MOTION.slideSprayDelayClipSeconds,
                        everySeconds: CUE_MOTION.slideSpraySeconds,
                    },
                ],
                clip: CLIP.slideStart,
                playbackRate: 1.2,
                staminaCost: 12,
                fadeSeconds: 0.08,
                blockedInto: "slide_exit",
                invulnerable: { from: 0.35, to: 0.7 },
                cancels: [
                    { from: 0, to: 1, into: ["jump"] },
                    { from: 0.55, to: 1, into: ["light"] },
                ],
                followedBy: "slide_hold",
            }),
            slideMove({
                id: "slide_hold",
                cues: [{ id: "slideSpray", everySeconds: CUE_MOTION.slideSpraySeconds }],
                clip: CLIP.slideHold,
                fadeSeconds: 0.1,
                blockedInto: "slide_exit",
                cancels: [{ from: 0, to: 1, into: ["light", "dodge", "jump"] }],
                followedBy: "slide_exit",
            }),
            slideMove({
                id: "slide_exit",
                cues: [{ id: "slideEnd" }],
                clip: CLIP.slideExit,
                fadeSeconds: 0.1,
                momentum: SLIDE_BRAKE,
                cancels: [
                    { from: 0, to: 1, into: ["jump"] },
                    { from: 0.35, to: 1, into: EVERYTHING },
                ],
            }),
            airMove({
                id: "jump_start",
                cues: [{ id: "jumpKick" }],
                clip: CLIP.jumpStart,
                requires: "recentlyGrounded",
                launch: { up: PLAYER.jumpForce },
                durationSeconds: JUMP_RISE_SECONDS,
                fadeSeconds: 0.03,
                cancels: [{ from: 0.3, to: 1, into: ["light"] }],
                onContact: { ledge: "mantle", runnableWall: "wall_run" },
                followedBy: "airborne",
            }),
            airMove({
                id: "airborne",
                clip: CLIP.jumpLoop,
                requires: "airborne",
                loop: true,
                fadeSeconds: 0.12,
                cancels: [{ from: 0, to: 1, into: ["light", "jump"] }],
                onContact: { ledge: "mantle" },
            }),
            landMove("land"),
            landMove("arrival", {
                clip: CLIP.jumpLand,
                durationSeconds: LANDING.arrival.seconds,
                fadeSeconds: 0,
                clipWindow: { from: LANDING.arrival.clipFrom, to: 1 },
                cues: [{ id: "land", strength: LANDING.arrival.strength }],
            }),
            landMove("land_drop", { procedural: { landing: LANDING.impact } }),
            hardLandMove("hard_land", LANDING.hardSeconds),
            hardLandMove("hard_land_danger", LANDING.dangerSeconds),
            move({
                id: "landing_roll",
                cues: [{ id: "rollLand" }],
                clip: CLIP.landingRollForward,
                tags: ["jump"],
                motion: "momentum",
                momentum: { deceleration: PLAYER.height, ...LANDING.roll },
                playbackRate: LANDING.rollPlaybackRate,
                fadeSeconds: 0.05,
                procedural: { landing: LANDING.impact },
                cancels: [{ from: LANDING.rollRisenAt, to: 1, into: EVERYTHING }],
                yieldsToMovement: true,
            }),
            move({
                id: "mantle",
                cues: [{ id: "mantle" }],
                clip: CLIP.mantle,
                tags: [],
                fadeSeconds: 0.08,
                warp: {
                    target: "ledge",
                    from: 0,
                    to: MANTLE_RISE_END,
                    runOn: PLAYER_MOVEMENT.mantle.runOn,
                },
                armor: { from: 0, to: 1 },
                tracking: { from: 0, to: MANTLE_TURN_END, turnRate: 20 },
                prompt: HUD_TEXT.movementPrompts.climb,
                cancels: [{ from: MANTLE_RISE_END, to: 1, into: ["movement"] }],
                yieldsToMovement: true,
            }),
            airMove({
                id: "wall_run_start",
                cues: [{ id: "wallRunStart" }],
                clip: CLIP.wallRunStart,
                requires: "any",
                launch: { up: PLAYER.jumpForce, away: -WALL_RUN_MOVEMENT.seek },
                durationSeconds: WALL_RUN_MOVEMENT.reachSeconds,
                fadeSeconds: 0.1,
                cancels: [{ from: 0.3, to: 1, into: ["light"] }],
                onContact: { runnableWall: "wall_run" },
                followedBy: "airborne",
            }),
            airMove({
                id: "wall_run",
                cues: [{ id: "wallStep", everySeconds: CUE_MOTION.wallStepSeconds }],
                clip: CLIP.sprint,
                requires: "airborne",
                loop: true,
                durationSeconds: WALL_RUN_MOVEMENT.durationSeconds,
                playbackRate: WALL_RUN_MOVEMENT.speed / PLAYER.sprintSpeed,
                fadeSeconds: 0.1,
                launch: { up: WALL_RUN_MOVEMENT.lift, maxUp: WALL_RUN_MOVEMENT.lift },
                gravityScale: WALL_RUN_MOVEMENT.gravityScale,
                alongSurface: {
                    speed: WALL_RUN_MOVEMENT.speed,
                    press: WALL_RUN_MOVEMENT.press,
                    release: WALL_RUN_MOVEMENT.release,
                    parksOnGround: true,
                },
                procedural: { tilt: { from: 0, to: 1 } },
                cancels: [{ from: 0, to: 1, into: ["jump", "light", "dodge"] }],
                next: { jump: "wall_kick", light: "air_slash" },
                followedBy: "airborne",
            }),
            airMove({
                id: "wall_kick",
                cues: [{ id: "wallKick" }],
                clip: CLIP.jumpStart,
                requires: "airborne",
                launch: WALL_RUN_MOVEMENT.kick,
                durationSeconds: WALL_RUN_MOVEMENT.kickSeconds,
                fadeSeconds: 0.05,
                prompt: HUD_TEXT.movementPrompts.kickOff,
                cancels: [{ from: 0.3, to: 1, into: ["light"] }],
                followedBy: "airborne",
            }),
            airMove({
                id: "air_slash",
                clip: CLIP.swordLight1,
                tags: ["light"],
                requires: "airborne",
                playbackRate: 1.2,
                focusGain: 0.15,
                hits: [hitWindow(0.37, 0.59)],
                tracking: { from: 0, to: 0.37, turnRate: 14 },
                followedBy: "airborne",
            }),
            diveMove("plunge", {
                staminaCost: 12,
                launch: { up: -PLAYER_MOVEMENT.plunge.diveSpeed },
                onContact: { ground: "plunge_slam" },
            }),
            slamMove("plunge_slam", 2.6, "heavy", 7),
            airMove({
                id: "air_takedown",
                clip: CLIP.jumpStart,
                tags: ["light"],
                requires: "recentlyGrounded",
                leap: { apexRise: PLAYER_MOVEMENT.plunge.leapApexRise },
                durationSeconds: JUMP_RISE_SECONDS / 2,
                fadeSeconds: 0.03,
                followedBy: "takedown_dive",
            }),
            diveMove("takedown_dive", {
                onContact: { ground: "takedown_slam", ledge: "takedown_slam" },
            }),
            slamMove("takedown_slam", Number.POSITIVE_INFINITY, "finisher", 0),
            stanceMove("draw"),
            stanceMove("sheathe"),
            guardMove("parry", CLIP.parryGuard, PARRY.guardFadeSeconds),
            guardMove("parry_reguard", CLIP.parryReguard, PARRY.reguardFadeSeconds),
            ...PARRY_TIERS.flatMap((tier) =>
                SWING_DIRECTIONS.map((swing) => deflectMove(tier, swing))
            ),
        ].map((definition) => [definition.id, definition])
    ),
    entry: {
        light: "sword_light_1",
        heavy: "sword_heavy",
        dodge: "dodge_backstep",
        parry: "parry",
        slide: "slide_start",
        jump: "jump_start",
    },
    contextEntry: {
        ledge: { jump: "mantle" },
        runnableWall: { jump: "wall_run_start" },
        plunge: { light: "plunge" },
        air: { light: "air_slash" },
        sprint: { light: "sword_dash_attack" },
        lockedFar: { light: "sword_gap_closer" },
    },
    sideDodgeEntry: { left: "dodge_left", right: "dodge_right" },
    arrival: "arrival",
    air: {
        airborne: "airborne",
        landings: [
            { maxDrop: LANDING.rollFrom, move: "land", movingMove: null },
            { maxDrop: LANDING.hardFrom, move: "land_drop", movingMove: "landing_roll" },
            { maxDrop: LANDING.dangerFrom, move: "hard_land", movingMove: "landing_roll" },
            {
                maxDrop: Number.POSITIVE_INFINITY,
                move: "hard_land_danger",
                movingMove: "hard_land_danger",
            },
        ],
    },
    stanceEntry: { sheathed: "sword_draw", drawn: "sword_sheathe" },
    reactions: {
        flinch: [CLIP.reactFlinch, CLIP.reactHitHead],
        knockback: [CLIP.reactCombatDamage],
        stagger: CLIP.reactCombatDamage,
        parried: {
            parry: { high: CLIP.reactParried, side: CLIP.reactParried },
            perfect: { high: CLIP.reactParried, side: CLIP.reactParried },
        },
        ...SHARED_REACTIONS,
    },
};

type DefaultedTagsSpec = Omit<MoveSpec, "tags"> & Partial<Pick<IMoveDefinition, "tags">>;

function stanceMove(direction: keyof typeof STANCE_MOVES): IMoveDefinition {
    const { clip, target, cue } = STANCE_MOVES[direction];
    const fraction = clipMark(clip, "mount");
    return move({
        id: `sword_${direction}`,
        cues: [{ id: cue, atClipMark: "mount" }],
        clip,
        tags: ["stance"],
        mountAt: { fraction, target },
        cancels: [
            { from: 0, to: fraction, into: ["dodge"] },
            { from: fraction, to: 1, into: EVERYTHING },
        ],
        yieldsToMovement: true,
    });
}

function guardMove(id: string, clip: string, fadeSeconds: number): IMoveDefinition {
    return move({
        id,
        clip,
        tags: ["parry"],
        fadeSeconds,
        parrySeconds: PARRY.windowSeconds,
        cancels: [{ from: clipMark(clip, "lowering"), to: 1, into: EVERYTHING }],
        procedural: { grip: clipGripWindow(clip) },
        yieldsToMovement: true,
    });
}

function deflectMove(tier: ParryTier, swing: SwingDirection): IMoveDefinition {
    const { id, clip } = PARRY_DEFLECTS[tier][swing];
    const cancels: ICancelWindow[] =
        tier === "perfect"
            ? [{ from: clipMark(clip, "counter"), to: 1, into: EVERYTHING }]
            : [
                  { from: clipMark(clip, "out"), to: 1, into: ["parry", "dodge"] },
                  { from: clipMark(clip, "idle"), to: 1, into: EVERYTHING },
              ];
    return move({
        id,
        clip,
        tags: [],
        fadeSeconds: 0,
        cancels,
        next: { parry: "parry_reguard" },
        procedural: { grip: clipGripWindow(clip) },
        ...(tier === "perfect"
            ? { counterAt: clipMark(clip, "counter") }
            : { yieldsToMovement: true }),
    });
}

function attackRate(clipRate: number): number {
    return clipRate * ATTACK.animationSpeedScale;
}

function comboCancels(chain: number, defensive: number, movement: number): ICancelWindow[] {
    return [
        { from: chain, to: 1, into: ["light", "heavy", "shoot"] },
        { from: defensive, to: 1, into: ["dodge", "parry", "jump"] },
        { from: movement, to: 1, into: ["movement", "stance"] },
    ];
}

function move(spec: MoveSpec): IMoveDefinition {
    return defineMove({ fadeSeconds: 0.06 }, spec);
}

function dodgeMove(
    id: string,
    clip: string,
    invulnerableFrom: number,
    invulnerableTo: number,
    spec: Partial<IMoveDefinition> = {}
): IMoveDefinition {
    return move({
        id,
        cues: [{ id: "dodge" }],
        clip,
        durationSeconds: DODGE.durationSeconds,
        tags: ["dodge"],
        staminaCost: DODGE.staminaCost,
        fadeSeconds: 0.04,
        invulnerable: { from: invulnerableFrom, to: invulnerableTo },
        cancels: [{ from: 0.5, to: 1, into: EVERYTHING }],
        ...spec,
    });
}

function slideMove(spec: DefaultedTagsSpec): IMoveDefinition {
    return move({
        motion: "momentum",
        tags: ["dodge"],
        momentum: SLIDE_GLIDE,
        next: SLIDE_FOLLOW_UP,
        ...spec,
    });
}

function airMove(spec: DefaultedTagsSpec): IMoveDefinition {
    return move({ tags: ["jump"], motion: "physics", ...spec });
}

function landMove(id: string, spec: Partial<IMoveDefinition> = {}): IMoveDefinition {
    const durationSeconds = spec.durationSeconds ?? LAND_SECONDS;
    return airMove({
        id,
        clip: CLIP.jumpAbsorb,
        durationSeconds,
        fadeSeconds: 0.05,
        cancels: [
            {
                from: 0,
                to: 1,
                into: ["light", "heavy", "dodge", "parry", "shoot", "jump", "stance"],
            },
            { from: LAND_MOVEMENT_UNLOCK_SECONDS / durationSeconds, to: 1, into: ["movement"] },
        ],
        yieldsToMovement: true,
        ...spec,
    });
}

function hardLandMove(id: string, durationSeconds: number): IMoveDefinition {
    return airMove({
        id,
        clip: CLIP.jumpLand,
        durationSeconds,
        fadeSeconds: 0.05,
        procedural: { landing: LANDING.impact },
        cancels: [
            { from: 0, to: 0.6, into: ["dodge"] },
            { from: 0.7, to: 1, into: ["movement"] },
            { from: 0.85, to: 1, into: EVERYTHING },
        ],
        yieldsToMovement: true,
    });
}

function diveMove(id: string, spec: Partial<IMoveDefinition>): IMoveDefinition {
    return airMove({
        id,
        cues: [{ id: "plunge" }],
        clip: CLIP.swordHeavyFinisher,
        clipWindow: PLUNGE_RAISE,
        tags: ["light"],
        requires: "airborne",
        hold: { at: 0.95, while: "airborne" },
        tracking: { from: 0, to: 1, turnRate: 14 },
        ...spec,
    });
}

function slamMove(
    id: string,
    damageScale: number,
    impact: ImpactTier,
    knockback: number
): IMoveDefinition {
    return move({
        id,
        cues: [{ id: "plungeSlam" }],
        clip: CLIP.swordHeavyFinisher,
        clipWindow: PLUNGE_SLAM,
        tags: ["heavy"],
        fadeSeconds: 0.04,
        hits: [
            hitWindow(0, progressAtClipShare(PLUNGE_SLAM, 0.92), {
                shape: {
                    kind: "socket",
                    bone: SKELETON_BONES.pelvis,
                    radius: PLAYER_MOVEMENT.plunge.slamRadius,
                },
                damageScale,
                poiseDamage: 40,
                impact,
                knockback,
                parryable: false,
                forcesStagger: true,
                nonLethalTo: "boss",
            }),
        ],
        cancels: comboCancels(
            progressAtClipShare(PLUNGE_SLAM, 0.94),
            progressAtClipShare(PLUNGE_SLAM, 0.93),
            progressAtClipShare(PLUNGE_SLAM, 0.97)
        ),
    });
}

function trackedStrike(
    spec: MoveSpec,
    hit: IHitWindow,
    turnRate: number,
    warp: Omit<IWarpWindow, "to">
): IMoveDefinition {
    return move({
        ...spec,
        hits: [hit],
        tracking: { from: 0, to: hit.from, turnRate },
        warp: { ...warp, to: hit.from },
    });
}

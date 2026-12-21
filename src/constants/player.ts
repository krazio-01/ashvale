import { degreesToRadians, range, requireAbove } from "@/lib/helpers";
import { vec3 } from "@/lib/meshes";
import { GAIT_SPEED_PER_HEIGHT } from "@/constants/characters";
import { COMBAT_MOVEMENT, COMBAT_TIMING, WEAPONS } from "@/constants/combat";
import { ENEMY_MOVEMENT } from "@/constants/enemies";
import { MOTOR_BASE_TUNING } from "@/constants/physics";
import {
    GAP_CROSSING,
    SCALE,
    STYLE,
    VIEW_DISTANCE,
    WALL_RUN,
    metresToUnits,
    GRAVITY_MAGNITUDE,
} from "@/constants/world";
import type { WeaponDefinition, ILandingImpact, ImpactTier, ReactionTier } from "@/types/combat";
import type { ILedgeProbe, IRunnableWallProbe, MotorTuning } from "@/types/physics";
import type { RingKind } from "@/types/realm";
import type { IBorderProfile } from "@/types/themes";
import type { IControlGroup } from "@/types/ui";
import { CONTROL_TEXT } from "@/constants/strings";

const PLAYER_HEIGHT = metresToUnits(SCALE.heroHeightMetres);

export const PLAYER = {
    height: PLAYER_HEIGHT,
    radius: PLAYER_HEIGHT * 0.24,
    walkSpeed: PLAYER_HEIGHT * GAIT_SPEED_PER_HEIGHT.walk,
    sprintSpeed: PLAYER_HEIGHT * 5,
    jumpForce: 11,
    unarmedDamage: 5,
    strafeSpeed: PLAYER_HEIGHT * GAIT_SPEED_PER_HEIGHT.strafe,
    crouchSpeed: PLAYER_HEIGHT * 1.0,
    crouchSprintSpeed: PLAYER_HEIGHT * 1.8,
    slidePoseReach: PLAYER_HEIGHT * 0.33,
    safeGroundClearance: PLAYER_HEIGHT * 2,
    turnSmoothing: 15,
};

const JUMP_APEX = (PLAYER.jumpForce * PLAYER.jumpForce) / (2 * GRAVITY_MAGNITUDE);

export const SPAN_CLEARANCE = PLAYER.height + JUMP_APEX;

export const SPAN_CLEARANCE_SLACK = PLAYER.radius;

export const JUMP_RISE_SECONDS = PLAYER.jumpForce / GRAVITY_MAGNITUDE;

export const SPRINT_JUMP_REACH = PLAYER.sprintSpeed * 2 * JUMP_RISE_SECONDS;

export const CROSSING_SPAN = SPRINT_JUMP_REACH * GAP_CROSSING.spanOfSprintJump;

export const WALL_RUN_SPAN = SPRINT_JUMP_REACH * WALL_RUN.spanOfSprintJump;

export const CROSSING_CUT_DEPTH = CROSSING_SPAN + 2 * metresToUnits(GAP_CROSSING.apronMetres);

const START_FLOOR_SECONDS = 4;

const SPAWN_CLEAR_SECONDS = 1;

export const START_FLOOR_RADIUS = PLAYER.sprintSpeed * START_FLOOR_SECONDS;

export const SPAWN_CLEARANCE = PLAYER.sprintSpeed * SPAWN_CLEAR_SECONDS;

const EARLY_JUMP_SECONDS = COMBAT_TIMING.inputBufferSeconds;

const LATE_JUMP_SECONDS = COMBAT_MOVEMENT.groundGraceSeconds;

const JUMP_WINDOW_SECONDS = EARLY_JUMP_SECONDS + LATE_JUMP_SECONDS;

const SHORTEST_RUN_SECONDS = JUMP_WINDOW_SECONDS + EARLY_JUMP_SECONDS;

const GROUND_STINT_SECONDS = SHORTEST_RUN_SECONDS + LATE_JUMP_SECONDS;

const BRIDGE_COLLAPSE_SPEED = PLAYER.sprintSpeed + SPRINT_JUMP_REACH / GROUND_STINT_SECONDS;

const BRIDGE_GAP_UNITS =
    SPRINT_JUMP_REACH - PLAYER.sprintSpeed * EARLY_JUMP_SECONDS - PLAYER.radius;

const BRIDGE_SHORTEST_RUN_UNITS = PLAYER.sprintSpeed * SHORTEST_RUN_SECONDS;

export const BRIDGE_DEMAND = {
    gapUnits: BRIDGE_GAP_UNITS,
    shortestRunUnits: BRIDGE_SHORTEST_RUN_UNITS,
    endRunUnits: (CROSSING_SPAN - BRIDGE_GAP_UNITS) / 2,
    gapStepUnits: BRIDGE_GAP_UNITS + BRIDGE_SHORTEST_RUN_UNITS,
    collapseSpeed: BRIDGE_COLLAPSE_SPEED,
    spareSecondsPerGap: LATE_JUMP_SECONDS,
    tellReachUnits: BRIDGE_COLLAPSE_SPEED * JUMP_WINDOW_SECONDS,
};

const WALL_KICK_UP = PLAYER.jumpForce * 1.131;
const WALL_SEEK_SPEED = PLAYER.sprintSpeed * 0.5;
const WALL_RUN_TURNS = [0, 30, -30, 60, -60, 90, -90].map(degreesToRadians);
const WALL_RUN_SPEED = PLAYER.sprintSpeed * 1.03;
const WALL_RUN_REACH = SPRINT_JUMP_REACH * 1.9;
const WALL_RUN_SECONDS = WALL_RUN_REACH / WALL_RUN_SPEED;
const WALL_RUN_PEAK = PLAYER_HEIGHT * 0.4;
const WALL_RUN_DROP = PLAYER_HEIGHT;
const WALL_RUN_LIFT =
    ((2 * WALL_RUN_PEAK) / WALL_RUN_SECONDS) * (1 + Math.sqrt(1 + WALL_RUN_DROP / WALL_RUN_PEAK));
const HARD_LANDING_DROP = PLAYER_HEIGHT * 2.22;

const AUTOSTEP_HEIGHT = PLAYER_HEIGHT * 0.26;
const AIR_MANTLE_REACH = PLAYER_HEIGHT * 0.81;

export const JUMP_CLIMB = {
    stepRise: JUMP_APEX * 0.7,
    climbReach: JUMP_APEX + AIR_MANTLE_REACH,
};

const LEDGE_FIT = {
    reach: PLAYER_HEIGHT * 0.4,
    flatTopNormalY: Math.cos(degreesToRadians(20)),
    steepFaceNormalY: Math.sin(degreesToRadians(25)),
    levelTolerance: metresToUnits(0.08),
    levelSpread: 0.6,
};

export const PLAYER_MOVEMENT = {
    mantle: {
        ground: {
            ...LEDGE_FIT,
            minimum: AUTOSTEP_HEIGHT,
            maximum: JUMP_APEX,
            turns: [0, 25, -25, 50, -50].map(degreesToRadians),
            requiresWallTouch: false,
        } satisfies ILedgeProbe,
        air: {
            ...LEDGE_FIT,
            minimum: PLAYER_HEIGHT * 0.17,
            maximum: AIR_MANTLE_REACH,
            turns: [0, 25, -25].map(degreesToRadians),
            requiresWallTouch: true,
        } satisfies ILedgeProbe,
        riseEnd: 0.667 / 0.7,
        runOn: { seconds: 0.3, maximum: PLAYER_HEIGHT * 0.6 },
    },
    wallKeepReach: PLAYER_HEIGHT * 0.08,
    plunge: {
        diveSpeed: PLAYER.jumpForce * 1.5,
        slamRadius: PLAYER_HEIGHT * 0.7,
        leapApexRise: PLAYER_HEIGHT * 0.3,
        leapArcSamples: 8,
    },
    landing: {
        rollFrom: PLAYER_HEIGHT * 0.89,
        hardFrom: HARD_LANDING_DROP,
        dangerFrom: PLAYER_HEIGHT * 5,
        hardSeconds: 0.8,
        dangerSeconds: 1.44,
        roll: { carryScale: 0.7, minimumSpeed: PLAYER.sprintSpeed * 0.485, facesTravel: true },
        rollPlaybackRate: 1.5,
        rollRisenAt: 0.8,
        arrival: { strength: 0.45, clipFrom: 0.15, seconds: 1 },
        plungeFrom: PLAYER_HEIGHT * 1.2,
        impact: {
            profile: "landing",
            fullDrop: HARD_LANDING_DROP,
            maxScale: 1.5,
        } satisfies ILandingImpact,
    },
    wallRun: {
        reachSeconds: JUMP_RISE_SECONDS,
        seek: WALL_SEEK_SPEED,
        probe: {
            reachSeconds: JUMP_RISE_SECONDS,
            entryGraceSeconds: JUMP_RISE_SECONDS,
            seekReach: WALL_SEEK_SPEED * JUMP_RISE_SECONDS,
            minimumAlongSpeed: WALL_SEEK_SPEED,
            turnCosines: WALL_RUN_TURNS.map((turn) => Math.cos(turn)),
            turnSines: WALL_RUN_TURNS.map((turn) => Math.sin(turn)),
        } satisfies IRunnableWallProbe,
        speed: WALL_RUN_SPEED,
        press: PLAYER.sprintSpeed * 0.152,
        lift: WALL_RUN_LIFT,
        gravityScale: (WALL_RUN_LIFT * WALL_RUN_LIFT) / (2 * WALL_RUN_PEAK * GRAVITY_MAGNITUDE),
        durationSeconds: WALL_RUN_SECONDS,
        release: { away: PLAYER.sprintSpeed * 0.227, along: 0.9 },
        kick: { up: WALL_KICK_UP, away: PLAYER.sprintSpeed * 0.35, along: 1 },
        kickSeconds: WALL_KICK_UP / GRAVITY_MAGNITUDE,
    },
};

export const WADING = {
    maxDepth: PLAYER_HEIGHT * 0.55,
};

export const PLAYER_MOTOR_TUNING: MotorTuning = {
    ...MOTOR_BASE_TUNING,
    maxSlopeClimbAngle: degreesToRadians(45),
    minSlopeSlideAngle: degreesToRadians(38),
    autostepMaxHeight: AUTOSTEP_HEIGHT,
    autostepMinWidth: PLAYER_HEIGHT * 0.12,
    snapToGroundDistance: PLAYER_HEIGHT * 0.3,
    groundResponse: 34,
};

export const PLAYER_REACH = {
    slope: Math.tan(PLAYER_MOTOR_TUNING.maxSlopeClimbAngle),
    autostepRise: PLAYER_MOTOR_TUNING.autostepMaxHeight,
    leapReach: SPRINT_JUMP_REACH,
    leapRise: JUMP_CLIMB.climbReach,
    dropLimit: PLAYER_MOVEMENT.landing.dangerFrom,
    wadeDepth: WADING.maxDepth,
};

export const DODGE = {
    durationSeconds: 0.55,
    staminaCost: 16,
    minSideAngle: degreesToRadians(45),
    maxSideAngle: degreesToRadians(135),
    targetTravelMetres: 0.9,
    leftClipTravelMetres: 0.28,
    rightClipTravelMetres: 0.31,
};

export const ATTACK = {
    animationSpeedScale: 0.75,
};

export const STAMINA = {
    sprintPerSecond: 14,
    sprintResumeFraction: 0.3,
    fullBarSprintSeconds: 10,
};

export const STAMINA_GROWTH = {
    firstGain: 15,
    gainStep: 3,
    bonusCapShare: 0.75,
};

export const PLAYER_REACTIONS: {
    inputLockSeconds: Partial<Record<ReactionTier, number>>;
    ignored: readonly ReactionTier[];
    dodgeCancelSeconds: number;
} = {
    inputLockSeconds: { knockback: 0.55, knockdown: 1 },
    ignored: ["flinch"],
    dodgeCancelSeconds: 0.1,
};

export const PLAYER_VITALS = {
    maxHealth: 100,
    maxPoise: 60,
    maxStamina: STAMINA.sprintPerSecond * STAMINA.fullBarSprintSeconds,
    maxFocus: 3,
    poiseRegenDelay: 2,
    poiseRegenRate: 25,
    staminaRegenDelay: 0.6,
    staminaRegenRate: 38,
    staggerSeconds: 0.6,
};

export const PLAYER_STARTING_WEAPON: WeaponDefinition = WEAPONS.sword;

export const CAMERA = {
    near: 0.1,
    far: VIEW_DISTANCE,
    startPosition: vec3(0, 5, 10),
    targetFollowDistance: PLAYER.height * 2.3,
    sprintFollowDistance: PLAYER.height * 2.4,
    collisionPadding: metresToUnits(0.125),
    pullOutSmoothing: 4,
    ceilingSmoothing: 10,
    pivotHeight: PLAYER.height * 0.7,
    headHeight: PLAYER.height * 0.4,
    headViewSteps: 5,
    shoulderOffset: metresToUnits(0.35),
    pivotSmoothing: 12,
    sprintFovBoost: 2,
    sprintBlendSmoothing: 6,
    hitPunchFov: 3.5,
    hitPunchDecay: 16,
    mouseSensitivity: 0.0023,
    fovRange: range(55, 80),
    pitchRange: range(-0.45, 1.25),
    startPitch: 0.21,
};

const CAMERA_EYE_RISE =
    CAMERA.pivotHeight + CAMERA.targetFollowDistance * Math.sin(CAMERA.pitchRange[1]);

export const LONGEST_FOLLOW_DISTANCE = Math.max(
    CAMERA.targetFollowDistance,
    CAMERA.sprintFollowDistance
);

export const CLEAR_VIEW_DISTANCE = CAMERA.far * STYLE.fogFarFadeShare;

export const VIEWABLE_RISE_LIMIT = Math.tan(degreesToRadians(CAMERA.fovRange[1]) / 2);

export const SIGHT_EYES = {
    hidden:
        CAMERA.pivotHeight +
        LONGEST_FOLLOW_DISTANCE *
            Math.sin(
                degreesToRadians(CAMERA.fovRange[1] + CAMERA.sprintFovBoost + CAMERA.hitPunchFov) /
                    2
            ),
    seen: CAMERA.pivotHeight + CAMERA.targetFollowDistance * Math.sin(CAMERA.startPitch),
};

export const BLOCKER_RISE = JUMP_CLIMB.climbReach + CAMERA_EYE_RISE;

export const UNCLIMBABLE_RISE = JUMP_CLIMB.climbReach + JUMP_CLIMB.stepRise;

const DESIGN_LEVEL_HEIGHT = 9;

export const LEVEL_HEIGHT = requireAbove("level height", DESIGN_LEVEL_HEIGHT, UNCLIMBABLE_RISE);

export const GATE_HALF_WIDTH = PLAYER.height;

export const STEEPEST_WALKABLE_ANGLE = Math.max(
    PLAYER_MOTOR_TUNING.maxSlopeClimbAngle,
    ENEMY_MOVEMENT.motor.maxSlopeClimbAngle
);

const MINIMUM_RISE_BY_RING_KIND: Record<RingKind, number> = {
    vista: UNCLIMBABLE_RISE,
    bank: UNCLIMBABLE_RISE,
    wall: BLOCKER_RISE,
};

export const CAMERA_SHAKE = {
    maxOffset: metresToUnits(0.18),
    maxRoll: 0.04,
    decay: 1.8,
    frequency: 24,
    shakeByImpact: { light: 0.2, heavy: 0.38, finisher: 0.6 } satisfies Record<ImpactTier, number>,
};

export const CHARGE_SHAKE = {
    shakeScale: 0.6,
};

export const LOCK_CAMERA = {
    yawSmoothing: 8,
    pitch: 0.28,
    pitchSmoothing: 5,
};

export const KILL_CAMERA = {
    blendInSeconds: 0.35,
    blendOutSeconds: 0.6,
    baseDistance: metresToUnits(2.8),
    focusLift: metresToUnits(0.15),
    occlusionPullInSmoothing: 18,
    fallbackPitch: 0.2,
    cameraAngles: [
        { yawOffset: Math.PI * 0.75, pitch: 0.2, distanceScale: 0.9, penalty: 0 },
        { yawOffset: -Math.PI * 0.75, pitch: 0.2, distanceScale: 0.9, penalty: 0 },
        { yawOffset: Math.PI / 2, pitch: 0.12, distanceScale: 1.15, penalty: 0.35 },
        { yawOffset: -Math.PI / 2, pitch: 0.12, distanceScale: 1.15, penalty: 0.35 },
    ],
};

export const INPUT_BINDINGS = {
    forward: ["KeyW", "ArrowUp"],
    backward: ["KeyS", "ArrowDown"],
    left: ["KeyA", "ArrowLeft"],
    right: ["KeyD", "ArrowRight"],
    jump: ["Space"],
    sprint: ["ShiftLeft"],
    dodge: ["KeyV"],
    crouch: ["KeyC"],
    parry: ["KeyQ"],
    shoot: ["KeyF"],
    finisher: ["KeyE"],
    interact: ["KeyE"],
    draw: ["KeyR"],
};

export const MOUSE_BINDINGS = {
    light: 0,
    lock: 1,
    heavy: 2,
};

const keyEntry = <T extends object>(binding: keyof typeof INPUT_BINDINGS, text: T) => ({
    keys: [keyLabel(INPUT_BINDINGS[binding][0])],
    ...text,
});

const mouseEntry = <T extends object>(button: keyof typeof MOUSE_BINDINGS, text: T) => ({
    keys: [CONTROL_TEXT.mouseButtons[MOUSE_BINDINGS[button]]],
    ...text,
});

export const CONTROL_REFERENCE: readonly IControlGroup[] = [
    {
        title: CONTROL_TEXT.groups.movement,
        entries: [
            {
                keys: [
                    keyLabel(INPUT_BINDINGS.forward[0]),
                    keyLabel(INPUT_BINDINGS.left[0]),
                    keyLabel(INPUT_BINDINGS.backward[0]),
                    keyLabel(INPUT_BINDINGS.right[0]),
                ],
                ...CONTROL_TEXT.move,
            },
            keyEntry("jump", CONTROL_TEXT.jump),
            keyEntry("sprint", CONTROL_TEXT.sprint),
            keyEntry("dodge", CONTROL_TEXT.dodge),
            keyEntry("crouch", CONTROL_TEXT.crouch),
            keyEntry("crouch", CONTROL_TEXT.slide),
        ],
    },
    {
        title: CONTROL_TEXT.groups.combat,
        entries: [
            mouseEntry("light", CONTROL_TEXT.lightAttack),
            mouseEntry("heavy", CONTROL_TEXT.heavyAttack),
            keyEntry("parry", CONTROL_TEXT.parry),
            keyEntry("draw", CONTROL_TEXT.draw),
            keyEntry("finisher", CONTROL_TEXT.finisher),
        ],
    },
    {
        title: CONTROL_TEXT.groups.world,
        entries: [keyEntry("interact", CONTROL_TEXT.interact)],
    },
    {
        title: CONTROL_TEXT.groups.camera,
        entries: [
            { keys: [CONTROL_TEXT.mouse], ...CONTROL_TEXT.look },
            mouseEntry("lock", CONTROL_TEXT.lockOn),
            {
                keys: [CONTROL_TEXT.scroll],
                ...CONTROL_TEXT.cycleTarget,
            },
        ],
    },
];

export function keyLabel(code: string): string {
    return CONTROL_TEXT.keyLabels[code] ?? code.replace(/^(Key|Digit)/, "");
}

export function levelElevation(level: number): number {
    return level * LEVEL_HEIGHT;
}

export function gapSpanFor(baseSpan: number, gapCount: number): number {
    return baseSpan + (gapCount - 1) * BRIDGE_DEMAND.gapStepUnits;
}

export function gapCountOf(baseSpan: number, span: number): number {
    return Math.round((span - baseSpan) / BRIDGE_DEMAND.gapStepUnits) + 1;
}

export function closedRidgeLimit(
    kind: RingKind,
    { steepestSlopeAngle, profileHeight }: IBorderProfile
): number {
    const walkableShare = Math.tan(STEEPEST_WALKABLE_ANGLE) / Math.tan(steepestSlopeAngle);

    return Math.min(
        (profileHeight * (1 - walkableShare)) / (1 + walkableShare),
        profileHeight - MINIMUM_RISE_BY_RING_KIND[kind]
    );
}

import type { IQualityReport, SettingSection } from "@/types/ui";
export const STORAGE_KEYS = {
    game: "ashvale_game_v2",
};

export const DEV_OVERRIDE_PARAMS = {
    chapter: "chapter",
};

export const APP_TEXT = {
    title: "Ashvale",
    description:
        "Explore any GitHub repository as a procedurally generated realm — its structure becomes terrain, its history becomes enemies.",
};

export const LANDING_TEXT = {
    tagline: "any public repository, rendered as a realm to explore",
    repoPrefix: "realm/",
    repoPlaceholder: "owner/repo",
    repoInputLabel: "GitHub repository",
    invalidRepo: "Enter a GitHub URL or owner/repo, like facebook/react",
    orbitHint: "drag or scroll to orbit",
    openRealm: "Open the Realm",
    divider: "or",
    quickPlay: "Quick Play",
    openingRealm: (owner: string, name: string) => `opening realm/${owner}/${name}`,
    settings: "Settings",
    closeSettings: "Close",
};

export const LOADING_TEXT = {
    openingRealm: "Opening the realm",
    warmingShaders: "Warming the shaders",
    generatingRealm: "Generating your realm",
    unknownError: "Unknown error",
    stages: {
        inhabitants: "Waking the inhabitants",
        terrain: "Sculpting the terrain",
        soil: "Weathering the soil",
        ground: "Laying the ground",
        river: "Letting the river in",
        scenes: "Raising the landmarks",
        trees: "Planting the trees",
        groundCover: "Sowing the grass and flowers",
    },
};

export const INTERLUDE_TEXT = {
    continueHint: "Click to enter the era",
    endingTitle: "The realm is at rest",
    endingBody: (realmTitle: string) =>
        `Every era of ${realmTitle} has been walked, and every keeper has fallen.`,
    returnHint: "Click to return to the gate of realms",
    failedTitle: "The way is blocked",
    failedBody: "This era could not be raised. Return to the gate and try the realm again.",
};

export const PAUSE_TEXT = {
    title: "Paused",
    resume: "Resume",
    resumeKey: "Esc",
    menuKey: "Tab",
    menuHint: "menu",
    settingsLabel: "Game settings",
    unsavedChanges: "Unsaved changes",
    discardChanges: "Discard unsaved changes?",
    presetSetAutomatically: "Set automatically when options don't match a preset",
    resetDefaults: "Reset to defaults",
    quitToTitle: "Quit to title",
    saveChanges: "Save changes",
};

export const QUALITY_TEXT = {
    probing: "Tuning graphics for this device",
    copy: "Copy",
    report: ({ picked, worldTier, refreshMs, targetMs, results }: IQualityReport) =>
        `Auto quality picked ${picked} graphics on a ${worldTier} world: refresh ${refreshMs.toFixed(1)} ms, target ${targetMs.toFixed(1)} ms, ${results
            .map(
                ({ tier, intervalMs, missedFrames }) =>
                    `${tier} ${intervalMs.toFixed(1)} ms ${missedFrames} missed`
            )
            .join(", ")}`,
};

export const OPTION_TEXT = {
    on: "On",
    off: "Off",
    low: "Low",
    medium: "Medium",
    high: "High",
    ultra: "Ultra",
    custom: "Custom",
    shown: "Shown",
    hidden: "Hidden",
    inverted: "Inverted",
    normal: "Normal",
    smaa: "SMAA",
    msaa2: "MSAA 2x",
    multiplier: (value: number) => `${value.toFixed(1)}x`,
    degrees: (value: number) => `${value}°`,
};

export const SETTINGS_TEXT = {
    sections: {
        display: "Display",
        graphics: "Graphics",
        controls: "Controls",
        journal: "Journal",
    } satisfies Record<SettingSection, string>,
    frameRateLimit: {
        label: "Frame rate limit",
        description: "Caps how many frames are drawn each second",
    },
    showFps: {
        label: "Frame rate counter",
        description: "Shows the current frame rate on screen",
    },
    resolutionScale: {
        label: "Resolution scale",
        description: "Renders above or below your display resolution, then scales to fit",
    },
    autoQuality: {
        label: "Auto quality",
        description:
            "Measures this device while each chapter loads and picks the best preset that holds the frame rate",
    },
    qualityPreset: {
        label: "Quality preset",
        description: "Sets every graphics option below at once",
    },
    shadows: {
        label: "Shadows",
        description: "Resolution of shadows cast by the sun",
    },
    bloom: {
        label: "Bloom",
        description: "Spreads a soft glow from the brightest parts of the scene",
    },
    screenEffects: {
        label: "Screen effects",
        description: "Flashes, blur and colour shifts on impacts and slow motion",
    },
    antiAliasing: {
        label: "Anti-aliasing",
        description: "Smooths jagged edges along geometry",
    },
    mouseSensitivity: {
        label: "Look sensitivity",
        description: "How far the camera turns for a given mouse movement",
    },
    invertY: {
        label: "Invert vertical look",
        description: "Moving the mouse up looks down instead",
    },
    fov: {
        label: "Field of view",
        description: "Widens or narrows the camera's view angle",
    },
};

export const CONTROL_TEXT = {
    groups: {
        movement: "Movement",
        combat: "Combat",
        world: "World",
        camera: "Camera & Targeting",
    },
    keyLabels: { ShiftLeft: "Shift" } as Record<string, string>,
    mouseButtons: ["LMB", "MMB", "RMB"],
    mouse: "Mouse",
    scroll: "Scroll",
    move: { action: "Move", description: "Walk in any direction" },
    jump: { action: "Jump", description: "Leap over obstacles" },
    sprint: { action: "Sprint", description: "Hold to sprint" },
    dodge: {
        action: "Dodge",
        description: "Sidestep when moving left or right, otherwise step back",
    },
    crouch: { action: "Crouch", description: "Crouch and move quietly" },
    slide: { action: "Slide", description: "Press while sprinting to slide forward" },
    lightAttack: { action: "Light attack", description: "Fast strike, chains into a combo" },
    heavyAttack: { action: "Heavy attack", description: "Slow, powerful strike" },
    parry: {
        action: "Parry",
        description: "Deflect an incoming attack and open it up for a counter-kill",
    },
    draw: {
        action: "Draw / sheathe",
        description: "Draw or put away the sword; attacking draws it first",
    },
    finisher: {
        action: "Finisher",
        description: "Execute, backstab or counter-kill a vulnerable enemy",
    },
    interact: {
        action: "Interact",
        description: "Rest at a shrine, read a lore stone or pass through an open gate",
    },
    look: { action: "Look", description: "Aim the camera" },
    lockOn: { action: "Lock-on", description: "Lock the camera onto the nearest enemy" },
    cycleTarget: {
        action: "Cycle target",
        description: "Switch between nearby enemies while locked on",
    },
};

export const HUD_TEXT = {
    framesPerSecondUnit: "FPS",
    gpuLabel: "GPU",
    millisecondsUnit: "ms",
    vitality: "Vitality",
    stamina: "Stamina",
    finisherPrompts: {
        backstab: "Assassinate",
        execution: "Execute",
        counter: "Counter",
        airTakedown: "Air takedown",
    },
    movementPrompts: {
        climb: "Climb",
        kickOff: "Kick off",
    },
    interactPrompts: {
        shrine: "Rest",
        loreStone: "Read",
        gate: "Leave the era",
        lantern: "Light the lantern",
    },
};

export const LORE_TEXT = {
    stoneTitle: (chapterTitle: string, index: number) => `${chapterTitle}: stone ${index + 1}`,
    bossTitle: (login: string) => login,
    bossLines: (commitSharePercent: number, appearanceCount: number) => [
        `Wrote ${commitSharePercent}% of this era's commits.`,
        appearanceCount > 1
            ? `Has stood guard over ${appearanceCount} eras.`
            : "Guards this era alone.",
    ],
    enemies: {
        sentinel: ["Steady keepers of the folders most walked through."],
        wraith: ["Born where files change the most and settle the least."],
        golem: ["Grown slow and heavy in the widest, oldest folders."],
        gremlin: ["Small folders breed quick, restless things."],
    },
    journal: {
        empty: "Nothing recorded yet. Read lore stones and defeat enemies to fill the journal.",
        kinds: { stone: "Lore stones", enemy: "Enemies", boss: "Bosses" },
    },
    dismiss: "Walk away to close",
};

export const ENEMY_NAMES = {
    sentinel: "Sentinel",
    golem: "Golem",
    gremlin: "Gremlin",
    wraith: "Wraith",
    boss: "Boss",
};

export const CHAPTER_TEXT = {
    arc: [
        "The Founding",
        "The First Expansion",
        "The Long Climb",
        "The Reckoning",
        "The Great Refactor",
        "The Widening",
        "The Present Day",
    ],
    rootRegionName: "root",
    story: {
        foundingSmall: (repositoryName: string, timespan: string) =>
            `In the beginning ${repositoryName} was small enough to hold in one hand. ${timespan}.`,
        foundingVast: (repositoryName: string, timespan: string) =>
            `${repositoryName} was already vast when this era opened. ${timespan}.`,
        middle: (timespan: string) => `The realm had grown, and grown uneasy. ${timespan}.`,
        present: (timespan: string) =>
            `This is where the realm stands now. ${timespan}, and it has not stopped.`,
        commits: (commitCount: number) =>
            `${commitCount} commits reshaped the land in this chapter.`,
        bossWill: (login: string, regionId: string) =>
            `As it closed, its will belonged to ${login}, who waits at ${regionId}.`,
        lasted: (year: number) => `It lasted through ${year}`,
        stretched: (startYear: number, endYear: number) =>
            `It stretched from ${startYear} to ${endYear}`,
    },
};

export const API_MESSAGES = {
    success: "Success",
    realmForged: "Realm forged",
    featuredRealmsListed: "Featured realms listed",
    somethingWentWrong: "Something went wrong",
    unexpectedError: "An unexpected error occurred",
};

export const ERRORS = {
    effectTargetMissing: (name: string) => `effect target is missing ${name}`,
    httpTimedOut: (timeoutMs: number) => `timed out after ${timeoutMs}ms`,
    httpFailed: (url: string, reason: string) => `GET ${url} failed: ${reason}`,
    missingEnvironmentVariable: (key: string) => `Missing required environment variable: ${key}`,
    reserveLaneRadius: "reserveLane radius must be greater than zero",
    animationFrameOutsideLoop: "useAnimationFrame must be used inside AnimationFrameLoop",
    assetNotLoaded: (kind: string, path: string) => `${kind} not loaded: ${path}`,
    materialCopyUnsupported: (materialKind: string) =>
        `a styled material copy needs one styled standard material per mesh, got ${materialKind}`,
    shaderHookMissing: (chunk: string) =>
        `three shader chunk changed, style hook missing in ${chunk}`,
    shaderHookConflict: (chunk: string) => `two shader patches replace ${chunk}`,
    missingBone: (bone: string, owner: string) => `no ${bone} bone on ${owner}`,
    emptyBladeSpan: "no vertices inside the blade span, cannot measure thickness",
    missingWeaponMount: (weapon: string, mount: string) => `${weapon} has no ${mount} mount`,
    missingRuleShape: (kind: string, localX: number, localZ: number) =>
        `no ${kind} rule shape at ${localX}, ${localZ}`,
    lookBudget: (kind: string, field: string, value: number, limit: number) =>
        `${kind} look cost ${field} is ${value}, over its budget of ${limit}`,
    repositoryEmpty: "this repository has no commits yet",
    repositoryNameInvalid: "that is not a github repository name",
    worldPlanFailed: "the world plan failed its checks after every re-plan",
    githubCommitTotalMissing: "github would not report a commit total",
    commitPositionMissing: (position: number) => `no commit at position ${position}`,
    githubUnknownComparison: "github returned an unknown comparison status",
    githubNotFound: (path: string) => `github resource not found: ${path}`,
    githubUnprocessable: (path: string) => `github could not process the request: ${path}`,
    githubDenied: (path: string) => `github denied the request: ${path}`,
    githubRateLimited: "github rate limit exhausted",
    githubRateLimitedUntil: (resetsAt: string) =>
        `github rate limit exhausted, resets at ${resetsAt}`,
    githubResponded: (status: number, path: string) => `github responded ${status}: ${path}`,
    foundingHistoryCommitMissing: (plannedPosition: number, newestAllowedPosition: number) =>
        `no commit on the founding history between positions ${plannedPosition} and ${newestAllowedPosition}`,
    pickFromEmptyList: "pickRandom called with an empty list",
    valueBelowFloor: (name: string, value: number, floor: number) =>
        `${name} is ${value} and must be above ${floor}`,
    missingClipMarks: (clip: string) => `no clip marks for "${clip}" in CLIP_MARKS`,
    missingClipMark: (clip: string, mark: string) => `clip "${clip}" has no mark "${mark}"`,
    missingGripWindow: (clip: string) => `clip "${clip}" has no baked grip window`,
    unknownMove: (id: string) => `unknown move id "${id}"`,
    physicsDataVersion: (found: number, expected: number) =>
        `physics data version ${found} is not ${expected}: re-import and cook the model`,
    sheetTooSmall: (body: string) =>
        `physics body ${body}: a sheet needs at least 2 columns and 2 rows`,
    sheetNodeMismatch: (body: string, columns: number, rows: number) =>
        `physics body ${body}: node data does not match ${columns}x${rows}`,
    sheetNodeUnpinned: (body: string, node: number) =>
        `physics body ${body}: node ${node} has no pinned anchor`,
    unknownPhysicsBodyKind: (body: string, kind: string) =>
        `physics body ${body}: unknown kind ${kind}`,
    physicsBoneMissing: (bone: string) => `physics data names bone ${bone} but the model has none`,
    latticeBoneMissing: (bone: string) =>
        `physics lattice bone ${bone} is not in the model skeleton`,
    skinBoneMissing: (bone: string) => `physics skin bone ${bone} is not in the model skeleton`,
    latticeWithoutSkin: "physics lattice bones belong to no skinned mesh",
    tooManyColliders: (supported: number, requested: number) =>
        `solver supports ${supported} colliders, asked for ${requested}`,
};

export const LOG_MESSAGES = {
    missingAnimationClip: (clip: string) => `no animation clip named "${clip}"`,
    contributorsUnavailable: (sha: string) => `contributors unavailable for chapter ending ${sha}:`,
    subtreeUnavailable: (path: string) => `subtree unavailable for ${path}:`,
    propModelsFailed: (paths: string[]) =>
        `[AssetLibrary] ${paths.length} prop model(s) failed to load and will not render:\n  ${paths.join("\n  ")}`,
};

export const PLAN_CHECK_TEXT = {
    overlap: "a claim overlaps another claim",
    oneRoute: "the far side is reachable without this link",
    laneBlocked: "this link cannot be walked from end to end",
    levels: "a level step is outside the allowed steps",
    noClearSpot: "no clear spot after every repair step",
    built: "no scene that serves this feature stands in its room",
    guards: "a perch guard post is missing or not free",
    sceneInOpening: "a scene stands in the cut of an edge opening",
    noOpenCircle: "no open circle of the contract radius is free of solids",
    enemyAtEntrance: "an enemy stands in an entrance",
    noArena: "the arena has no claim or no arena layout",
    bossOutsideFight: "the boss spawns outside the fight circle",
    seenFromRoute: "the arena is visible from the route",
    seenBeforeOpen: "the far room is visible before the way opens",
    seenBeforeHill: "the far room is visible from the room before its hill",
    unseenFromHill: "the far room is not visible from its hill top",
    noHill: "the link planned a hill but its ground has none",
    noRiver: "the planned river has no water course",
    noFord: "no ford lies where the river crosses this path",
    fordTooDeep: "the ford is deeper than the player can wade",
    riverInClaim: "the river runs into a lane, a boss room or a fight circle",
};

export enum HttpStatus {
    OK = 200,
    BAD_REQUEST = 400,
    FORBIDDEN = 403,
    NOT_FOUND = 404,
    CONFLICT = 409,
    UNPROCESSABLE_ENTITY = 422,
    TOO_MANY_REQUESTS = 429,
    INTERNAL_ERROR = 500,
    BAD_GATEWAY = 502,
}

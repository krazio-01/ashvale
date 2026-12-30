import { focalPixelsOf, keysOf, range } from "@/lib/helpers";
import { vec3 } from "@/lib/meshes";
import type {
    AntiAliasingQuality,
    PromptAction,
    IGameSettings,
    IHudVitalDescriptor,
    IQualityPreset,
    ISettingControlDescriptor,
    PresetQuality,
    SettingControlsMap,
    SettingSection,
    ShadowQuality,
} from "@/types/ui";
import { HUD_TEXT, OPTION_TEXT, SETTINGS_TEXT } from "@/constants/strings";
import { ATMOSPHERE, LIGHT, VIEW_DISTANCE, metresToUnits } from "@/constants/world";
import { ARCHETYPES } from "@/constants/enemies";
import { CAMERA } from "@/constants/player";
import type { IEnvironmentOverrides } from "@/types/themes";
import type { IChapterLook } from "@/themes/Themes";

const PALETTE = {
    ember: "#ff7a3c",
    gold: "#d4af37",
};

export const FRAME_RATE_METER = {
    strugglingBelow: 30,
    smoothFrom: 55,
    sampleWindowMs: 500,
    startingFps: 60,
    maxPendingGpuQueries: 4,
};

export const HUD = {
    chaseCatchUpPerSecond: 5,
    chaseSnapThreshold: 0.002,
    vignetteHitGain: 2.4,
    vignetteDecayPerSecond: 5,
    vignetteLowFraction: 0.35,
    vignetteLowStrength: 0.45,
    damageNumberSeconds: 0.9,
    damageNumberRise: 0.06,
    damageNumberPool: 20,
    alertMarkerPool: 12,
    alertMarkerRange: metresToUnits(40),
    alertMarkerScreenMargin: 1.05,
    damageNumberScreenMargin: 1.1,
    alertMarkerLift: 0.62,
    alertFlashSeconds: 1.6,
    styleRoundingSteps: 1000,
    promptPriority: { finisher: 2, interact: 1, jump: 0 } satisfies Record<PromptAction, number>,
};

export const HUD_VITALS: IHudVitalDescriptor[] = [
    {
        id: "health",
        label: HUD_TEXT.vitality,
        lowFraction: 0.3,
    },
    {
        id: "stamina",
        label: HUD_TEXT.stamina,
        lowFraction: 0.25,
    },
];

export const LANDING_ISLAND = {
    lowSoilRockShare: 0.6,
    ringNoiseStep: { x: 11.7, z: 5.3 },
    topRadius: metresToUnits(6),
    radialSegments: 14,
    ringRadiusRatios: [1, 0.82, 0.5, 0.22],
    ringDepths: [0, metresToUnits(1), metresToUnits(2.4), metresToUnits(3.6)],
    apexDepth: metresToUnits(4.6),
    edgeJitterRatio: 0.18,
    craggingGrowthPerRing: 0.06,
    noiseSeed: 1337,
    surfaceNoiseScale: 0.16,
    surfaceNoiseAmplitude: metresToUnits(0.3),
    edgeNoiseScale: 0.22,
};

export const LANDING_PROPS = {
    seed: 4242,
    scatterRadius: metresToUnits(4.4),
    minSpacing: metresToUnits(2.8),
    placementAttempts: 80,
    instanceCount: 7,
    modelPaths: [
        "/models/woodland/CommonTree_1.gltf",
        "/models/woodland/CommonTree_3.gltf",
        "/models/woodland/Pine_2.gltf",
        "/models/woodland/Bush_Common_Flowers.gltf",
        "/models/woodland/Rock_Medium_2.gltf",
        "/models/woodland/Flower_3_Group.gltf",
        "/models/woodland/Grass_Wispy_Tall.gltf",
    ],
    scaleRange: range(0.85, 1.2),
};

export const LANDING_CHARACTER = {
    position: vec3(0, 0, metresToUnits(2.6)),
    reservedClearance: metresToUnits(2.2),
    reactionClipName: "Interact",
    reactionFadeSeconds: 0.18,
    hoverBounceAmplitude: 0.018,
    hoverBounceSpeed: 8,
};

export const LANDING_EMBERS = {
    count: 42,
    seed: 917,
    color: PALETTE.ember,
    radius: metresToUnits(5.5),
    minHeight: 0,
    maxHeight: metresToUnits(7),
    riseSpeed: metresToUnits(0.35),
    speedScaleRange: range(0.6, 1.4),
    driftAmplitude: metresToUnits(0.5),
    driftSpeed: 0.6,
    size: 0.16,
    opacity: 0.85,
};

export const LANDING_FIREFLIES = {
    count: 24,
    seed: 2831,
    color: PALETTE.gold,
    radius: metresToUnits(4.6),
    minHeight: metresToUnits(0.15),
    maxHeight: metresToUnits(1.5),
    wanderSpeed: 0.45,
    speedScaleRange: range(0.6, 1.4),
    wanderAmplitude: metresToUnits(0.9),
    verticalWander: { rate: 1.3, share: 0.4 },
    size: 0.1,
    opacity: 0.9,
};

export const LANDING_LOOK: IChapterLook = { themeId: "woodland", seasonId: "summer" };

export const LANDING_ENVIRONMENT: IEnvironmentOverrides = {
    sky: {
        zenith: "#0a0e1c",
        middle: "#161d38",
        horizon: "#2b3a66",
        belowHorizonColor: "#07090f",
        glow: PALETTE.ember,
        sun: "#fff0dc",
        sunElevation: 0.4,
        sunAzimuth: 0.9,
        sunSize: 0.03,
        glowFalloff: 28,
        hazeStrength: 3.4,
        cloudCover: 0,
    },
    lighting: {
        sunLightColor: "#d8e2ff",
        sunLightIntensity: 2.8,
        rim: { color: PALETTE.ember, intensity: 1.2 },
        sunToFill: 1.75,
    },
    atmosphere: {
        density: 0.0011,
        heightFalloff: 0.006,
        base: 0,
        sunColor: "#2b3a66",
        sunStrength: 0.4,
    },
};

export const LANDING_MOUNTAINS = {
    layers: [
        {
            radius: metresToUnits(70),
            segments: 26,
            peakHeightMin: metresToUnits(6),
            peakHeightMax: metresToUnits(16),
            baseY: -metresToUnits(30),
            color: "#0b0f1f",
            noiseSeed: 5501,
            noiseScale: 0.42,
        },
        {
            radius: metresToUnits(115),
            segments: 30,
            peakHeightMin: metresToUnits(10),
            peakHeightMax: metresToUnits(24),
            baseY: -metresToUnits(30),
            color: "#374a82",
            noiseSeed: 7703,
            noiseScale: 0.3,
        },
    ],
};

export const LANDING_CLOUDS = {
    count: 7,
    seed: 4471,
    radiusMin: metresToUnits(55),
    radiusMax: metresToUnits(95),
    minHeight: metresToUnits(6),
    maxHeight: metresToUnits(14),
    puffsPerClusterMin: 3,
    puffsPerClusterMax: 6,
    clusterSpread: metresToUnits(3.5),
    heightJitter: metresToUnits(0.6125),
    puffRadiusMin: metresToUnits(1.6),
    puffRadiusMax: metresToUnits(3.2),
    color: "#3a4570",
    opacity: 0.85,
    driftSpeed: 0.012,
};

export const LANDING_STARS = {
    count: 220,
    seed: 6161,
    radius: metresToUnits(220),
    minElevationAngle: -0.05,
    size: 1.1,
    color: "#fdf6ff",
    twinkleSpeedRange: range(0.5, 2.2),
    twinkleFloor: 0.35,
};

export const LANDING_CAMERA = {
    minimumPointerSeconds: 1 / 240,
    fov: 42,
    near: 0.1,
    far: ATMOSPHERE.skyRadius + 50,
    orbitRadius: metresToUnits(16),
    orbitHeight: metresToUnits(2.4),
    lookHeight: metresToUnits(0.2),
    orbitSpeed: 0.045,
    parallaxYaw: 0.3,
    parallaxHeight: metresToUnits(1),
    smoothing: 2.2,
    wheelSensitivity: 0.0022,
    dragSensitivity: 0.006,
    inputVelocityDecay: 2.4,
    maxInputVelocity: 4.5,
    diveDuration: 0.85,
    diveRadius: metresToUnits(2.2),
    diveHeight: metresToUnits(1.4),
    diveLookHeight: metresToUnits(0.56),
    diveSwoopSpeed: 0.09,
};

export const QUALITY_PRESETS: Record<PresetQuality, IQualityPreset> = {
    low: {
        graphics: {
            shadows: "off",
            bloom: false,
            screenEffects: true,
            antiAliasing: "off",
            resolutionScale: 1,
        },
        world: {
            lookTier: "low",
            maximumPixelRatio: 1,
            colliderLimit: 700,
            farTreeDistance: 450,
            groundCoverReach: 0.75,
            groundCoverSpacing: 1.45,
            specular: false,
            shadowRange: metresToUnits(20),
            effectsScale: 0.35,
            grassTrailSide: 256,
            enemyDrawDistance: metresToUnits(70),
            clothStepStride: 2,
            lodErrorScale: 3,
        },
    },
    medium: {
        graphics: {
            shadows: "low",
            bloom: true,
            screenEffects: true,
            antiAliasing: "smaa",
            resolutionScale: 1,
        },
        world: {
            lookTier: "medium",
            maximumPixelRatio: 1,
            colliderLimit: 900,
            farTreeDistance: 550,
            groundCoverReach: 0.85,
            groundCoverSpacing: 1.25,
            specular: true,
            shadowRange: metresToUnits(25),
            effectsScale: 0.6,
            grassTrailSide: 256,
            enemyDrawDistance: metresToUnits(90),
            clothStepStride: 1,
            lodErrorScale: 2,
        },
    },
    high: {
        graphics: {
            shadows: "medium",
            bloom: true,
            screenEffects: true,
            antiAliasing: "smaa",
            resolutionScale: 1,
        },
        world: {
            lookTier: "high",
            maximumPixelRatio: 1.5,
            colliderLimit: 1200,
            farTreeDistance: 650,
            groundCoverReach: 0.92,
            groundCoverSpacing: 1.15,
            specular: true,
            shadowRange: metresToUnits(30),
            effectsScale: 0.85,
            grassTrailSide: 384,
            enemyDrawDistance: metresToUnits(110),
            clothStepStride: 1,
            lodErrorScale: 2,
        },
    },
    ultra: {
        graphics: {
            shadows: "high",
            bloom: true,
            screenEffects: true,
            antiAliasing: "msaa2",
            resolutionScale: 1,
        },
        world: {
            lookTier: "high",
            maximumPixelRatio: 1.5,
            colliderLimit: 1500,
            farTreeDistance: VIEW_DISTANCE,
            groundCoverReach: 1,
            groundCoverSpacing: 1,
            specular: true,
            shadowRange: metresToUnits(40),
            effectsScale: 1,
            grassTrailSide: 512,
            enemyDrawDistance: metresToUnits(140),
            clothStepStride: 1,
            lodErrorScale: 2,
        },
    },
};

export const GRAPHICS_PRESET_KEYS = keysOf(QUALITY_PRESETS.low.graphics);

export const HIGHEST_PIXEL_RATIO = Math.max(
    ...keysOf(QUALITY_PRESETS).map((tier) => QUALITY_PRESETS[tier].world.maximumPixelRatio)
);

const LOD_REFERENCE_HEIGHT = 1080;

export const LOD_ALLOWED_PIXEL_ERROR = 1;

export const LOD_REFERENCE_FOCAL_PIXELS = focalPixelsOf(
    LOD_REFERENCE_HEIGHT * HIGHEST_PIXEL_RATIO,
    CAMERA.fovRange[0]
);

export const QUALITY_PROBE = {
    tolerance: 0.03,
    missMargin: 0.5,
    missedFramesAllowed: 1,
    refreshSampleFrames: 20,
    rampFrames: 30,
    warmupFrames: 8,
    warmupLimitSeconds: 5,
    measuredFrames: 48,
};

export const SHADOW_MAP_SIZES: Record<ShadowQuality, number> = {
    off: 0,
    low: Math.floor(LIGHT.shadowMapSize / 2),
    medium: LIGHT.shadowMapSize,
    high: LIGHT.shadowMapSize * 1.3125,
};

export const SHADOW_CASTER_ERROR_HEIGHT_SHARE =
    Math.min(
        ...Object.values(QUALITY_PRESETS)
            .filter(({ graphics }) => graphics.shadows !== "off")
            .map(
                ({ graphics, world }) =>
                    (2 * world.shadowRange) / SHADOW_MAP_SIZES[graphics.shadows]
            )
    ) / Math.max(...Object.values(ARCHETYPES).map(({ height }) => height));

export const ANTI_ALIASING_MODES: Record<AntiAliasingQuality, { samples: number; smaa: boolean }> =
    {
        off: { samples: 0, smaa: false },
        smaa: { samples: 0, smaa: true },
        msaa2: { samples: 2, smaa: false },
    };

export const DEFAULT_SETTINGS: IGameSettings = {
    frameRateLimit: 60,
    showFps: false,

    autoQuality: true,
    autoQualityMeasured: false,
    qualityPreset: "medium",
    worldTier: "medium",
    ...QUALITY_PRESETS.medium.graphics,

    mouseSensitivity: 1.0,
    invertY: false,
    fov: CAMERA.fovRange[0],
};

export const SETTING_CONTROLS: SettingControlsMap = {
    frameRateLimit: {
        section: "display",
        type: "choice",
        ...SETTINGS_TEXT.frameRateLimit,
        options: ([30, 60, 120] as const).map((value) => ({ label: `${value}`, value })),
    },
    showFps: {
        section: "display",
        type: "toggle",
        ...SETTINGS_TEXT.showFps,
        onLabel: OPTION_TEXT.shown,
        offLabel: OPTION_TEXT.hidden,
    },

    autoQuality: {
        section: "graphics",
        type: "toggle",
        ...SETTINGS_TEXT.autoQuality,
        onLabel: OPTION_TEXT.on,
        offLabel: OPTION_TEXT.off,
    },
    qualityPreset: {
        section: "graphics",
        type: "choice",
        ...SETTINGS_TEXT.qualityPreset,
        options: [
            ...keysOf(QUALITY_PRESETS).map((tier) => ({ label: OPTION_TEXT[tier], value: tier })),
            { label: OPTION_TEXT.custom, value: "custom", isDerivedOnly: true },
        ],
    },
    resolutionScale: {
        section: "graphics",
        type: "choice",
        ...SETTINGS_TEXT.resolutionScale,
        options: ([0.6, 0.75, 1, 1.25, 1.5] as const).map((value) => ({
            label: `${value * 100}%`,
            value,
        })),
    },
    shadows: {
        section: "graphics",
        type: "choice",
        ...SETTINGS_TEXT.shadows,
        options: keysOf(SHADOW_MAP_SIZES).map((quality) => ({
            label: OPTION_TEXT[quality],
            value: quality,
        })),
    },
    bloom: {
        section: "graphics",
        type: "toggle",
        ...SETTINGS_TEXT.bloom,
        onLabel: OPTION_TEXT.on,
        offLabel: OPTION_TEXT.off,
    },
    screenEffects: {
        section: "graphics",
        type: "toggle",
        ...SETTINGS_TEXT.screenEffects,
        onLabel: OPTION_TEXT.on,
        offLabel: OPTION_TEXT.off,
    },
    antiAliasing: {
        section: "graphics",
        type: "choice",
        ...SETTINGS_TEXT.antiAliasing,
        options: keysOf(ANTI_ALIASING_MODES).map((mode) => ({
            label: OPTION_TEXT[mode],
            value: mode,
        })),
    },
    mouseSensitivity: {
        section: "controls",
        type: "slider",
        ...SETTINGS_TEXT.mouseSensitivity,
        min: 0.2,
        max: 3.0,
        step: 0.1,
        formatValue: OPTION_TEXT.multiplier,
    },
    invertY: {
        section: "controls",
        type: "toggle",
        ...SETTINGS_TEXT.invertY,
        onLabel: OPTION_TEXT.inverted,
        offLabel: OPTION_TEXT.normal,
    },
    fov: {
        section: "controls",
        type: "slider",
        ...SETTINGS_TEXT.fov,
        min: CAMERA.fovRange[0],
        max: CAMERA.fovRange[1],
        step: 1,
        formatValue: OPTION_TEXT.degrees,
    },
};

export const SETTING_SECTIONS: readonly SettingSection[] = [
    "display",
    "graphics",
    "controls",
    "journal",
];

const CONTROLS_BY_SECTION = new Map<SettingSection, ISettingControlDescriptor[]>();
for (const [key, descriptor] of Object.entries(SETTING_CONTROLS)) {
    const controls = CONTROLS_BY_SECTION.get(descriptor.section) ?? [];
    controls.push({ ...descriptor, key } as ISettingControlDescriptor);
    CONTROLS_BY_SECTION.set(descriptor.section, controls);
}

const NO_CONTROLS: readonly ISettingControlDescriptor[] = [];

export function getControlsForSection(
    section: SettingSection
): readonly ISettingControlDescriptor[] {
    return CONTROLS_BY_SECTION.get(section) ?? NO_CONTROLS;
}

import type { EffectScales } from "@/types/effects";
import { Color, Vector3 } from "three";
import { ATMOSPHERE, LIGHT, SCALE, metresToUnits } from "@/constants/world";
import type {
    IEnvironmentOverrides,
    IFill,
    IRockSurface,
    ISeasonProfile,
    ISeasonTint,
    ISkyGradient,
    IThemeAtmosphere,
    IThemeEnvironment,
    IThemeLighting,
    ITerrainProfile,
    SeasonId,
    SeasonTarget,
} from "@/types/themes";
import { NO_CANOPY_TINTS, SEASONS } from "@/themes/Seasons";
import { clamp, keysOf, mapFields } from "@/lib/helpers";
import { blendColors, shiftColorPerceptual, tintKeepingLightness } from "@/lib/color";

const SKY_TINTED_KEYS = [
    "zenith",
    "middle",
    "horizon",
    "belowHorizonColor",
    "glow",
    "sun",
    "cloudLit",
    "cloudShade",
] as const satisfies readonly (keyof ISkyGradient)[];

const GROUND_SHIFTED_KEYS = ["grassColor", "rockColor", "peakColor"] as const;

const SNOW_COLOR = "#eef2f6";

const ALL_SEASON_TARGETS: readonly SeasonTarget[] = ["canopy", "ground", "air"];

const NATURAL_CLOUDS: Pick<
    ISkyGradient,
    "cloudCover" | "cloudSoftness" | "cloudLit" | "cloudShade"
> = {
    cloudCover: 0.38,
    cloudSoftness: 0.36,
    cloudLit: "#fffaf0",
    cloudShade: "#a8a9b3",
};

const NATURAL_LIGHT: Pick<IThemeLighting, "rim" | "sunToFill"> = {
    rim: null,
    sunToFill: LIGHT.sunToFill,
};

const NATURAL_BIOME: Pick<IThemeEnvironment, "seasonTargets" | "canopyTints" | "lifeScale"> = {
    seasonTargets: ALL_SEASON_TARGETS,
    canopyTints: NO_CANOPY_TINTS,
    lifeScale: {},
};

const SUN_DIRECTIONS = new WeakMap<ISkyGradient, Vector3>();

const RANGE_SHADE_MIDDLE = new Color();

const atmosphereOf = (
    densityPerMetre: number,
    heightFalloffPerMetre: number,
    baseMetres: number,
    sunColor: string,
    sunStrength: number
): IThemeAtmosphere => ({
    density: densityPerMetre / SCALE.unitsPerMetre,
    heightFalloff: heightFalloffPerMetre / SCALE.unitsPerMetre,
    base: metresToUnits(baseMetres),
    sunColor,
    sunStrength,
});

const rockSurfaceOf = (
    mossColor: string,
    mossAmount: number,
    dustColor: string,
    dustAmount: number
): IRockSurface => ({
    mossColor,
    mossAmount,
    dustColor,
    dustAmount,
    snowColor: SNOW_COLOR,
    snowAmount: 0,
});

const applyTint = (tint: ISeasonTint) => (hex: string) =>
    blendColors(hex, tint.color, tint.strength);

export const BIOME_ENVIRONMENTS = {
    woodland: {
        sky: {
            zenith: "#5a8fc8",
            middle: "#9db8cf",
            horizon: "#dde3e2",
            belowHorizonColor: "#c9d3d8",
            glow: "#ffd8a6",
            sun: "#fff1d8",
            sunElevation: 0.5,
            sunAzimuth: 0.7,
            sunSize: 0.026,
            glowFalloff: 9,
            hazeStrength: 3,
            ...NATURAL_CLOUDS,
        },
        lighting: {
            sunLightColor: "#ffe2ba",
            sunLightIntensity: 3.8,
            ...NATURAL_LIGHT,
        },
        atmosphere: atmosphereOf(0.0031, 0.014, -12, "#ffdcae", 0.9),
        skyline: { sharpness: 0.25, heightScale: 1 },
        terrain: {
            grassColor: "#4f7230",
            rockColor: "#8c8786",
            peakColor: "#aaa293",
            soilColor: "#9c8566",
            grasslandHeight: 11,
            mountainHeight: 30,
            slopeShade: 0.45,
        },
        water: {
            shallowColor: "#4f8a84",
            deepColor: "#123f4f",
        },
        rockSurface: rockSurfaceOf("#5f7d33", 0.6, "#918781", 0.25),
        ...NATURAL_BIOME,
    },
    settlement: {
        sky: {
            zenith: "#5b8cc0",
            middle: "#a7c0d2",
            horizon: "#e8e2d4",
            belowHorizonColor: "#d8d4c8",
            glow: "#ffd29a",
            sun: "#fff0d4",
            sunElevation: 0.6,
            sunAzimuth: 2.1,
            sunSize: 0.022,
            glowFalloff: 7,
            hazeStrength: 2.4,
            ...NATURAL_CLOUDS,
            cloudCover: 0.34,
        },
        lighting: {
            sunLightColor: "#ffe0b4",
            sunLightIntensity: 3.9,
            ...NATURAL_LIGHT,
        },
        atmosphere: atmosphereOf(0.0026, 0.012, -12, "#ffd9a6", 1),
        skyline: { sharpness: 0.2, heightScale: 0.85 },
        terrain: {
            grassColor: "#5f7a34",
            rockColor: "#9b979b",
            peakColor: "#c2b8a4",
            soilColor: "#a08a66",
            grasslandHeight: 8,
            mountainHeight: 20,
            slopeShade: 0.4,
        },
        water: {
            shallowColor: "#4f8c86",
            deepColor: "#134451",
        },
        rockSurface: rockSurfaceOf("#647a38", 0.35, "#a9a5a9", 0.3),
        ...NATURAL_BIOME,
    },
    ruins: {
        sky: {
            zenith: "#6c8aa6",
            middle: "#a6b6c2",
            horizon: "#d6dadb",
            belowHorizonColor: "#c4cacd",
            glow: "#f2dcc0",
            sun: "#fff6e8",
            sunElevation: 0.3,
            sunAzimuth: 4.2,
            sunSize: 0.03,
            glowFalloff: 10,
            hazeStrength: 3.6,
            ...NATURAL_CLOUDS,
            cloudCover: 0.46,
            cloudSoftness: 0.42,
            cloudShade: "#a3a6ab",
        },
        lighting: {
            sunLightColor: "#ffd9a8",
            sunLightIntensity: 3.4,
            ...NATURAL_LIGHT,
        },
        atmosphere: atmosphereOf(0.0042, 0.02, -10, "#f4e4cc", 0.6),
        skyline: { sharpness: 0.5, heightScale: 1 },
        terrain: {
            grassColor: "#587a35",
            rockColor: "#a09ca0",
            peakColor: "#c4bfb4",
            soilColor: "#8a8270",
            grasslandHeight: 10,
            mountainHeight: 26,
            slopeShade: 0.55,
        },
        water: {
            shallowColor: "#4a7f7c",
            deepColor: "#123844",
        },
        rockSurface: rockSurfaceOf("#5e6e3a", 0.45, "#b9b5b9", 0.35),
        ...NATURAL_BIOME,
        seasonOverrides: {
            winter: {
                lifeScale: { embers: 0.5 },
                lightTint: { color: "#c4d8f2", strength: 0.9 },
                skyTint: { color: "#c9dbef", strength: 0.35 },
                sunElevationDelta: -0.05,
            },
        },
    },
    highlands: {
        sky: {
            zenith: "#5a8fc8",
            middle: "#9db8cf",
            horizon: "#dde3e2",
            belowHorizonColor: "#d8dee0",
            glow: "#ffd8a6",
            sun: "#fff4dc",
            sunElevation: 0.6,
            sunAzimuth: 5.4,
            sunSize: 0.02,
            glowFalloff: 6,
            hazeStrength: 2,
            ...NATURAL_CLOUDS,
            cloudCover: 0.42,
            cloudSoftness: 0.3,
        },
        lighting: {
            sunLightColor: "#ffe2ba",
            sunLightIntensity: 3.8,
            ...NATURAL_LIGHT,
        },
        atmosphere: atmosphereOf(0.0034, 0.016, -12, "#ffdcae", 0.9),
        skyline: { sharpness: 0.9, heightScale: 1.5 },
        terrain: {
            grassColor: "#4f7230",
            rockColor: "#8d898d",
            peakColor: "#e2e9ee",
            soilColor: "#9c8566",
            grasslandHeight: 15,
            mountainHeight: 46,
            slopeShade: 0.5,
        },
        water: {
            shallowColor: "#4f8a84",
            deepColor: "#123f4f",
        },
        rockSurface: rockSurfaceOf("#5c7a31", 0.5, "#b2adb2", 0.2),
        ...NATURAL_BIOME,
    },
} satisfies Record<string, IThemeEnvironment>;

function seasonalSky(sky: ISkyGradient, season: ISeasonProfile): ISkyGradient {
    const tinted = mapFields(sky, SKY_TINTED_KEYS, applyTint(season.skyTint));
    tinted.cloudCover = clamp(
        sky.cloudCover * season.cloudCoverScale,
        ...ATMOSPHERE.clouds.coverRange
    );
    tinted.sunElevation = clamp(
        sky.sunElevation + season.sunElevationDelta,
        ...ATMOSPHERE.seasonalSunElevationRange
    );
    return tinted;
}

function seasonalLighting(lighting: IThemeLighting, season: ISeasonProfile): IThemeLighting {
    const tint = applyTint(season.lightTint);

    return {
        ...lighting,
        sunLightColor: tint(lighting.sunLightColor),
        rim: lighting.rim && { ...lighting.rim, color: tint(lighting.rim.color) },
        sunLightIntensity: lighting.sunLightIntensity * season.keyIntensityScale,
        sunToFill: (lighting.sunToFill * season.keyIntensityScale) / season.fillScale,
    };
}

function seasonalTerrain(terrain: ITerrainProfile, season: ISeasonProfile): ITerrainProfile {
    const { groundColorShift, soilTint } = season;
    const tinted = mapFields(terrain, GROUND_SHIFTED_KEYS, (hex) =>
        shiftColorPerceptual(hex, groundColorShift)
    );
    tinted.soilColor = tintKeepingLightness(
        terrain.soilColor,
        soilTint.color,
        soilTint.strength,
        soilTint.lightnessShift
    );
    return tinted;
}

function combineLifeScales(base: EffectScales, seasonal: EffectScales): EffectScales {
    const combined = { ...base, ...seasonal };
    for (const id of keysOf(combined)) {
        combined[id] = (base[id] ?? 1) * (seasonal[id] ?? 1);
    }
    return combined;
}

export function seasonalEnvironment(
    environment: IThemeEnvironment,
    season: ISeasonProfile
): IThemeEnvironment {
    const { seasonTargets, atmosphere, terrain } = environment;
    const tintsAir = seasonTargets.includes("air");
    const tintsGround = seasonTargets.includes("ground");

    return {
        ...environment,
        sky: tintsAir ? seasonalSky(environment.sky, season) : environment.sky,
        lighting: tintsAir ? seasonalLighting(environment.lighting, season) : environment.lighting,
        atmosphere: tintsAir
            ? {
                  ...atmosphere,
                  density: atmosphere.density * season.fogDensityScale,
              }
            : atmosphere,
        terrain: tintsGround ? seasonalTerrain(terrain, season) : terrain,
        canopyTints: seasonTargets.includes("canopy") ? season.canopyTints : NO_CANOPY_TINTS,
        lifeScale: combineLifeScales(environment.lifeScale, season.lifeScale),
        rockSurface: {
            ...environment.rockSurface,
            snowAmount: tintsGround ? season.snowCover : 0,
        },
    };
}

export function seasonFor(environment: IThemeEnvironment, id: SeasonId): ISeasonProfile {
    const base = SEASONS[id];
    const override = environment.seasonOverrides?.[id];
    return override
        ? { ...base, ...override, lifeScale: { ...base.lifeScale, ...override.lifeScale } }
        : base;
}

export function overrideEnvironment(
    environment: IThemeEnvironment,
    { sky, lighting, ...rest }: IEnvironmentOverrides
): IThemeEnvironment {
    return {
        ...environment,
        sky: { ...environment.sky, ...sky },
        lighting: { ...environment.lighting, ...lighting },
        ...rest,
    };
}

export function fillOf({ sky, terrain, lighting }: IThemeEnvironment): IFill {
    return {
        skyColor: sky.middle,
        groundColor: terrain.grassColor,
        intensity: lighting.sunLightIntensity / lighting.sunToFill,
    };
}

export function rangeShadeOf(sky: ISkyGradient, target: Color): Color {
    const { middleShare, shadeOfSky } = ATMOSPHERE.silhouettes;
    return target
        .set(sky.horizon)
        .lerp(RANGE_SHADE_MIDDLE.set(sky.middle), middleShare)
        .multiplyScalar(shadeOfSky);
}

export function sunDirectionFromSky(sky: ISkyGradient): Readonly<Vector3> {
    const cached = SUN_DIRECTIONS.get(sky);
    if (cached) return cached;
    const horizontalScale = Math.cos(sky.sunElevation);
    const direction = new Vector3(
        horizontalScale * Math.sin(sky.sunAzimuth),
        Math.sin(sky.sunElevation),
        horizontalScale * Math.cos(sky.sunAzimuth)
    ).normalize();
    SUN_DIRECTIONS.set(sky, direction);
    return direction;
}

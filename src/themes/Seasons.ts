import { keysOf } from "@/lib/helpers";
import type { CanopyTints, ISeasonProfile, ISeasonTint, SeasonId } from "@/types/themes";

const NO_TINT: ISeasonTint = { color: "#ffffff", strength: 0 };

export const NO_CANOPY_TINTS: CanopyTints = { foliage: NO_TINT, evergreen: NO_TINT };

export const SEASONS = {
    spring: {
        canopyTints: {
            foliage: { color: "#9ccf58", strength: 1.6 },
            evergreen: { color: "#86b04c", strength: 0.15 },
        },
        snowCover: 0,
        groundColorShift: { hueShift: -0.02, saturationScale: 1, lightnessShift: 0.06 },
        soilTint: { color: "#e3efcf", strength: 0.08, lightnessShift: 0.03 },
        skyTint: { color: "#eaf3ff", strength: 0.1 },
        lightTint: { color: "#f4ffe9", strength: 0.08 },
        keyIntensityScale: 1,
        fillScale: 1.05,
        fogDensityScale: 0.8,
        cloudCoverScale: 1.1,
        lifeScale: { fallingLeaves: 0.6 },
        sunElevationDelta: 0.03,
        bloom: {
            coverageScale: 1.6,
            colorShift: { hueShift: 0, saturationScale: 1, lightnessShift: 0.04 },
        },
    },
    summer: {
        canopyTints: { foliage: { color: "#5a8a1e", strength: 2 }, evergreen: NO_TINT },
        snowCover: 0,
        groundColorShift: { hueShift: 0.01, saturationScale: 1, lightnessShift: -0.04 },
        soilTint: { color: "#ffeec0", strength: 0.12, lightnessShift: 0 },
        skyTint: { color: "#fff8e0", strength: 0.11 },
        lightTint: { color: "#fff2cc", strength: 0.09 },
        keyIntensityScale: 1.12,
        fillScale: 1,
        fogDensityScale: 0.6,
        cloudCoverScale: 1,
        lifeScale: { fallingLeaves: 0.4 },
        sunElevationDelta: 0.08,
        bloom: {
            coverageScale: 1,
            colorShift: { hueShift: 0, saturationScale: 1, lightnessShift: 0 },
        },
    },
    autumn: {
        canopyTints: {
            foliage: { color: "#d0702a", strength: 0.75 },
            evergreen: { color: "#6f7a3a", strength: 0.15 },
        },
        snowCover: 0,
        groundColorShift: { hueShift: -0.04, saturationScale: 0.85, lightnessShift: 0.01 },
        soilTint: { color: "#d98f3f", strength: 0.12, lightnessShift: -0.02 },
        skyTint: { color: "#ffc68f", strength: 0.1 },
        lightTint: { color: "#ffc07a", strength: 0.11 },
        keyIntensityScale: 0.95,
        fillScale: 0.95,
        fogDensityScale: 0.95,
        cloudCoverScale: 1.25,
        lifeScale: { fallingLeaves: 1.6 },
        sunElevationDelta: -0.05,
        bloom: {
            coverageScale: 0.4,
            colorShift: { hueShift: -0.03, saturationScale: 0.8, lightnessShift: -0.06 },
        },
    },
    winter: {
        canopyTints: {
            foliage: { color: "#9a9484", strength: 0.9 },
            evergreen: { color: "#7d8a78", strength: 0.3 },
        },
        snowCover: 0.75,
        groundColorShift: { hueShift: -0.05, saturationScale: 0.42, lightnessShift: 0.12 },
        soilTint: { color: "#e9eef3", strength: 0.42, lightnessShift: 0.16 },
        skyTint: { color: "#c9dbef", strength: 0.22 },
        lightTint: { color: "#c4d8f2", strength: 0.24 },
        keyIntensityScale: 0.8,
        fillScale: 1.15,
        fogDensityScale: 1,
        cloudCoverScale: 1.45,
        lifeScale: { fallingLeaves: 0.15, gustLeaves: 0.15 },
        sunElevationDelta: -0.15,
        bloom: {
            coverageScale: 0,
            colorShift: { hueShift: 0, saturationScale: 0.5, lightnessShift: 0.1 },
        },
    },
} satisfies Record<SeasonId, ISeasonProfile>;

export const SEASON_ORDER: readonly SeasonId[] = keysOf(SEASONS);

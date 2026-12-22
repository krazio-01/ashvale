import {
    DEFAULT_SETTINGS,
    GRAPHICS_PRESET_KEYS,
    LOD_REFERENCE_FOCAL_PIXELS,
    QUALITY_PRESETS,
    SETTING_CONTROLS,
} from "@/constants/ui";
import type {
    ControlledSetting,
    GraphicsPresetValues,
    GraphicsQuality,
    IGameSettings,
    ISettingsSlice,
    IWorldTierValues,
    PresetQuality,
} from "@/types/ui";
import type { IStoreState, SetState } from "@/types/store";
import { focalPixelsOf, isRecord, keysOf } from "@/lib/helpers";

const SETTING_KEYS = keysOf(DEFAULT_SETTINGS);
const PRESET_TIERS = keysOf(QUALITY_PRESETS);

const lastLodScreenShare: {
    values: IGameSettings | null;
    drawingBufferHeight: number;
    share: number;
} = { values: null, drawingBufferHeight: 0, share: 0 };

function isAllowedSetting<Key extends keyof IGameSettings>(
    key: Key,
    value: unknown
): value is IGameSettings[Key] {
    if (typeof value !== typeof DEFAULT_SETTINGS[key]) return false;
    if (!isControlledSetting(key))
        return typeof value === "boolean" || PRESET_TIERS.some((tier) => tier === value);
    const descriptor = SETTING_CONTROLS[key];

    switch (descriptor.type) {
        case "choice":
            return descriptor.options.some((option) => option.value === value);
        case "slider":
            return typeof value === "number" && value >= descriptor.min && value <= descriptor.max;
        case "toggle":
            return true;
    }
}

function isControlledSetting(key: keyof IGameSettings): key is ControlledSetting {
    return key in SETTING_CONTROLS;
}

function detectMatchingPreset(values: GraphicsPresetValues): GraphicsQuality {
    for (const tier of PRESET_TIERS) {
        const preset = QUALITY_PRESETS[tier].graphics;
        const matches = GRAPHICS_PRESET_KEYS.every((key) => values[key] === preset[key]);
        if (matches) return tier;
    }

    return "custom";
}

export function withSettingChange(
    current: IGameSettings,
    partial: Partial<IGameSettings>
): IGameSettings {
    const next = { ...current, ...partial };

    const touchedGraphics = GRAPHICS_PRESET_KEYS.some((key) => key in partial);
    if (touchedGraphics && !("qualityPreset" in partial)) {
        next.qualityPreset = detectMatchingPreset(next);
    }
    if (touchedGraphics && !("autoQuality" in partial)) next.autoQuality = false;

    const turnsAutoOn = partial.autoQuality === true && !current.autoQuality;
    const movesFrameBudget =
        next.autoQuality &&
        partial.frameRateLimit !== undefined &&
        partial.frameRateLimit !== current.frameRateLimit;
    if (turnsAutoOn || movesFrameBudget) next.autoQualityMeasured = false;
    return next;
}

function withGraphicsPreset(current: IGameSettings, preset: PresetQuality): IGameSettings {
    return { ...current, qualityPreset: preset, ...QUALITY_PRESETS[preset].graphics };
}

export function withQualityPreset(current: IGameSettings, preset: PresetQuality): IGameSettings {
    return { ...withGraphicsPreset(current, preset), worldTier: preset, autoQuality: false };
}

export function worldTierOf(values: IGameSettings): IWorldTierValues {
    return QUALITY_PRESETS[values.worldTier].world;
}

export function lodScreenShareOf(values: IGameSettings, drawingBufferHeight: number): number {
    const last = lastLodScreenShare;
    if (last.values !== values || last.drawingBufferHeight !== drawingBufferHeight) {
        last.values = values;
        last.drawingBufferHeight = drawingBufferHeight;
        last.share =
            focalPixelsOf(drawingBufferHeight, values.fov) /
            (LOD_REFERENCE_FOCAL_PIXELS * worldTierOf(values).lodErrorScale);
    }
    return last.share;
}

export function areSettingsEqual(a: IGameSettings, b: IGameSettings): boolean {
    return a === b || SETTING_KEYS.every((key) => a[key] === b[key]);
}

export function restoreSavedSettings(saved: unknown): IGameSettings {
    const restored = { ...DEFAULT_SETTINGS };
    if (!isRecord(saved)) return restored;
    for (const key of SETTING_KEYS) restoreSetting(restored, key, saved[key]);
    if (!("worldTier" in saved) && restored.qualityPreset !== "custom")
        restored.worldTier = restored.qualityPreset;
    return restored;
}

export function createSettingsSlice(set: SetState<IStoreState>): ISettingsSlice {
    return {
        values: { ...DEFAULT_SETTINGS },
        restorePoint: null,

        update(partial) {
            commitValues(set, (current) => withSettingChange(current, partial));
        },

        applyGraphicsPreset(tier) {
            commitValues(set, (current) => withGraphicsPreset(current, tier));
        },

        beginProbe() {
            set((state) => ({
                settings: { ...state.settings, restorePoint: state.settings.values },
            }));
        },

        endProbe(keepsProbedTier) {
            set((state) =>
                state.settings.restorePoint === null
                    ? state
                    : {
                          settings: {
                              ...state.settings,
                              values: keepsProbedTier
                                  ? state.settings.values
                                  : state.settings.restorePoint,
                              restorePoint: null,
                          },
                      }
            );
        },
    };
}

function commitValues(
    set: SetState<IStoreState>,
    derive: (current: IGameSettings) => IGameSettings
): void {
    set((state) => {
        const values = derive(state.settings.values);
        return areSettingsEqual(values, state.settings.values)
            ? state
            : { settings: { ...state.settings, values } };
    });
}

function restoreSetting<Key extends keyof IGameSettings>(
    settings: IGameSettings,
    key: Key,
    value: unknown
): void {
    if (isAllowedSetting(key, value)) settings[key] = value;
}

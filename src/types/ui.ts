import type { LookTier } from "@/types/world";
import type { ILoreEntry } from "@/types/store";

type HudVitalId = "health" | "stamina";
type HudMeterId = HudVitalId | "focus";
type HudValueKey = "isPlayerAlive" | "isFadedOut" | "reading";

export type PromptAction = "finisher" | "interact" | "jump";

interface IActionPrompt {
    action: PromptAction;
    label: string;
}

export interface IHudMeter {
    current: number;
    maximum: number;
}

interface IHudTarget {
    visible: boolean;
    label: string;
    health: number;
    poise: number;
}

interface IHudDamageNumber {
    active: boolean;
    worldX: number;
    worldY: number;
    worldZ: number;
    screenX: number;
    screenY: number;
    onScreen: boolean;
    value: number;
    age: number;
    emphasis: boolean;
    spawnId: number;
}

export type AlertMarkerKind = "suspicious" | "alert" | "marked";

export interface IHudAlertMarker {
    active: boolean;
    kind: AlertMarkerKind;
    fill: number;
    screenX: number;
    screenY: number;
}

export interface IScreenFrame {
    isActive: boolean;
    overlayRed: number;
    overlayGreen: number;
    overlayBlue: number;
    overlayAlpha: number;
    vignette: number;
    aberration: number;
    radialBlur: number;
    saturation: number;
}

interface IHudLiveState {
    meters: Record<HudMeterId, IHudMeter>;
    target: IHudTarget;
    damageNumbers: IHudDamageNumber[];
    activeDamageNumbers: number;
    alertMarkers: IHudAlertMarker[];
    activeAlertMarkers: number;
    renderedFrames: number;
    gpuMsSum: number;
    gpuMsCount: number;
    isStillFrameDue: boolean;
    screen: IScreenFrame;
}

export interface IHudSlice {
    isPlayerAlive: boolean;
    isFadedOut: boolean;
    prompt: IActionPrompt | null;
    reading: ILoreEntry | null;
    readonly frame: IHudLiveState;
    setHudValue: <Key extends HudValueKey>(key: Key, value: IHudSlice[Key]) => void;
    offerPrompt: (action: PromptAction, label: string | null) => void;
    setMeter: (id: HudMeterId, current: number, maximum: number) => void;
    setTarget: (visible: boolean, label: string, health: number, poise: number) => void;
    spawnDamageNumber: (x: number, y: number, z: number, value: number, emphasis: boolean) => void;
    ageDamageNumbers: (deltaSeconds: number) => void;
    showAlertMarker: (
        slot: number,
        kind: AlertMarkerKind,
        fill: number,
        screenX: number,
        screenY: number
    ) => void;
    hideAlertMarkersFrom: (slot: number) => void;
}

export interface IHudVitalDescriptor {
    id: HudVitalId;
    label: string;
    lowFraction: number;
}

export type GraphicsQuality = "low" | "medium" | "high" | "ultra" | "custom";
type FrameRateLimit = 30 | 60 | 120;
type ResolutionScale = 0.6 | 0.75 | 1 | 1.25 | 1.5;
export type ShadowQuality = "off" | "low" | "medium" | "high";
export type AntiAliasingQuality = "off" | "smaa" | "msaa2";

export interface IGameSettings {
    frameRateLimit: FrameRateLimit;
    showFps: boolean;
    resolutionScale: ResolutionScale;

    autoQuality: boolean;
    autoQualityMeasured: boolean;
    qualityPreset: GraphicsQuality;
    worldTier: PresetQuality;
    shadows: ShadowQuality;
    bloom: boolean;
    screenEffects: boolean;
    antiAliasing: AntiAliasingQuality;

    mouseSensitivity: number;
    invertY: boolean;
    fov: number;
}

export type PresetQuality = Exclude<GraphicsQuality, "custom">;

export type GraphicsPresetValues = Pick<
    IGameSettings,
    "shadows" | "bloom" | "screenEffects" | "antiAliasing" | "resolutionScale"
>;

export interface IWorldTierValues {
    lookTier: LookTier;
    maximumPixelRatio: number;
    colliderLimit: number;
    farTreeDistance: number;
    groundCoverReach: number;
    groundCoverSpacing: number;
    specular: boolean;
    shadowRange: number;
    effectsScale: number;
    grassTrailSide: number;
    enemyDrawDistance: number;
    clothStepStride: number;
    lodErrorScale: number;
}

export interface IQualityPreset {
    graphics: GraphicsPresetValues;
    world: IWorldTierValues;
}

export interface IFrameCost {
    intervalMs: number;
    missedFrames: number;
    drawCalls: number;
    triangles: number;
}

export interface IQualityTierResult extends IFrameCost {
    tier: PresetQuality;
}

export interface IQualityReport {
    refreshMs: number;
    targetMs: number;
    results: IQualityTierResult[];
    picked: PresetQuality;
    worldTier: PresetQuality;
}

export interface ISettingsSlice {
    values: IGameSettings;
    restorePoint: IGameSettings | null;
    update: (partial: Partial<IGameSettings>) => void;
    applyGraphicsPreset: (tier: PresetQuality) => void;
    beginProbe: () => void;
    endProbe: (keepsProbedTier: boolean) => void;
}

export type SettingSection = "display" | "graphics" | "controls" | "journal";

interface IChoiceOption<T> {
    label: string;
    value: T;
    isDerivedOnly?: boolean;
}

interface IBaseControlDescriptor<K extends keyof IGameSettings> {
    key: K;
    section: SettingSection;
    label: string;
    description: string;
}

export interface ISliderControlDescriptor<
    K extends keyof IGameSettings,
> extends IBaseControlDescriptor<K> {
    type: "slider";
    min: number;
    max: number;
    step: number;
    formatValue: (value: number) => string;
}

interface IToggleControlDescriptor<
    K extends keyof IGameSettings,
> extends IBaseControlDescriptor<K> {
    type: "toggle";
    onLabel: string;
    offLabel: string;
}

export interface IChoiceControlDescriptor<
    K extends keyof IGameSettings,
> extends IBaseControlDescriptor<K> {
    type: "choice";
    options: IChoiceOption<IGameSettings[K]>[];
}

export type ISettingControlDescriptor<K extends keyof IGameSettings = keyof IGameSettings> =
    ISliderControlDescriptor<K> | IToggleControlDescriptor<K> | IChoiceControlDescriptor<K>;

export type ControlledSetting = Exclude<keyof IGameSettings, "worldTier" | "autoQualityMeasured">;

export type SettingControlsMap = {
    [K in ControlledSetting]: ISettingControlDescriptor<K> extends infer Descriptor
        ? Descriptor extends unknown
            ? Omit<Descriptor, "key">
            : never
        : never;
};

interface IControlEntry {
    keys: readonly string[];
    action: string;
    description: string;
}

export interface IControlGroup {
    title: string;
    entries: readonly IControlEntry[];
}

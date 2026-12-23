import { Color } from "three";
import { SCREEN_LAYERS } from "@/constants/effects";
import { keysOf } from "@/lib/helpers";
import { REST_SCREEN_FRAME } from "@/lib/hud";
import { motionPreference } from "@/lib/motionPreference";
import { store } from "@/store/store";
import type { TimeDilation } from "@/systems/combat/TimeDilation";
import type { ICueScreenLayer, IScreenEnvelope, IScreenLayerSpec } from "@/types/effects";
import type { IScreenFrame } from "@/types/ui";

const LAYER_IDS = keysOf(SCREEN_LAYERS);

const LAYER_SPECS: readonly IScreenLayerSpec[] = LAYER_IDS.map((id) => SCREEN_LAYERS[id]);

const LAYER_COLOURS = LAYER_SPECS.map((spec) => new Color(spec.color ?? 0));

class LayerSlot {
    age = Infinity;
    strength = 0;
}

export class ScreenFeedback {
    private readonly slots = LAYER_SPECS.map(() => new LayerSlot());

    constructor(
        private readonly frame: IScreenFrame,
        private readonly timeDilation: TimeDilation
    ) {}

    play(layers: readonly ICueScreenLayer[], strength: number): void {
        for (const { layer, scale = 1 } of layers) {
            const index = LAYER_IDS.indexOf(layer);
            const { drive } = LAYER_SPECS[index];
            if (drive.kind !== "pulse") continue;
            const slot = this.slots[index];
            const visible = slot.strength * envelopeLevel(drive.envelope, slot.age);
            slot.strength = Math.max(visible, Math.min(1, strength * scale));
            slot.age = 0;
        }
    }

    update(deltaSeconds: number): void {
        const frame = this.frame;
        const isEnabled = store.getState().settings.values.screenEffects;
        const isReduced = motionPreference.isReduced;
        let overlayAlpha = 0;
        let overlayWeight = 0;
        let overlayRed = 0;
        let overlayGreen = 0;
        let overlayBlue = 0;
        let vignette = 0;
        let aberration = 0;
        let radialBlur = 0;
        let saturationShift = 0;
        let isActive = false;

        for (let index = 0; index < LAYER_SPECS.length; index++) {
            const spec = LAYER_SPECS[index];
            const slot = this.slots[index];
            let level = 0;
            if (spec.drive.kind === "slowMotion") level = this.timeDilation.slowMotionDepth;
            else {
                slot.age += deltaSeconds;
                level = slot.strength * envelopeLevel(spec.drive.envelope, slot.age);
            }
            if (level <= 0 || !isEnabled) continue;
            if (isReduced && !spec.keepsWhenReduced) continue;
            isActive = true;
            const value = spec.amount * level;
            switch (spec.channel) {
                case "overlay": {
                    const colour = LAYER_COLOURS[index];
                    overlayAlpha = Math.max(overlayAlpha, value);
                    overlayWeight += value;
                    overlayRed += colour.r * value;
                    overlayGreen += colour.g * value;
                    overlayBlue += colour.b * value;
                    break;
                }
                case "vignette":
                    vignette = Math.max(vignette, value);
                    break;
                case "aberration":
                    aberration = Math.max(aberration, value);
                    break;
                case "radialBlur":
                    radialBlur = Math.max(radialBlur, value);
                    break;
                case "saturation":
                    if (Math.abs(value) > Math.abs(saturationShift)) saturationShift = value;
                    break;
            }
        }

        if (!isActive) {
            if (frame.isActive) Object.assign(frame, REST_SCREEN_FRAME);
            return;
        }
        frame.isActive = true;
        frame.overlayAlpha = overlayAlpha;
        frame.overlayRed = overlayWeight > 0 ? overlayRed / overlayWeight : 0;
        frame.overlayGreen = overlayWeight > 0 ? overlayGreen / overlayWeight : 0;
        frame.overlayBlue = overlayWeight > 0 ? overlayBlue / overlayWeight : 0;
        frame.vignette = vignette;
        frame.aberration = aberration;
        frame.radialBlur = radialBlur;
        frame.saturation = 1 + saturationShift;
    }

    clear(): void {
        for (const slot of this.slots) {
            slot.age = Infinity;
            slot.strength = 0;
        }
        Object.assign(this.frame, REST_SCREEN_FRAME);
    }
}

function envelopeLevel(envelope: IScreenEnvelope, age: number): number {
    if (age < envelope.attackSeconds) return age / envelope.attackSeconds;
    const afterAttack = age - envelope.attackSeconds;
    if (afterAttack < envelope.holdSeconds) return 1;
    const released = afterAttack - envelope.holdSeconds;
    return released < envelope.releaseSeconds ? 1 - released / envelope.releaseSeconds : 0;
}

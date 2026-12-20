"use client";
import { useRef } from "react";
import { useAnimationFrame } from "@/hooks/useAnimationFrame";
import { HUD } from "@/constants/ui";
import { roundForCss, meterFillRatio, hudWriter } from "@/lib/hud";
import { motionPreference } from "@/lib/motionPreference";
import "./damageVignette.scss";

export const DamageVignette = () => {
    const vignetteRef = useRef<HTMLDivElement>(null);
    const previousFraction = useRef(-1);
    const intensity = useRef(0);

    useAnimationFrame(({ hud: { frame } }, deltaSeconds) => {
        const vital = frame.meters.health;
        const fraction = meterFillRatio(vital);

        if (previousFraction.current < 0) previousFraction.current = fraction;

        const lost = previousFraction.current - fraction;
        previousFraction.current = fraction;

        if (motionPreference.isReduced) intensity.current = 0;
        else if (lost > 0)
            intensity.current = Math.min(1, intensity.current + lost * HUD.vignetteHitGain);
        else intensity.current *= Math.exp(-HUD.vignetteDecayPerSecond * deltaSeconds);

        const lowPressure =
            vital.maximum > 0 && fraction < HUD.vignetteLowFraction
                ? (HUD.vignetteLowFraction - fraction) / HUD.vignetteLowFraction
                : 0;

        const opacity = Math.min(1, intensity.current + lowPressure * HUD.vignetteLowStrength);
        hudWriter.opacity(vignetteRef.current, roundForCss(opacity));
    });

    return <div className="damage-vignette" ref={vignetteRef} />;
};

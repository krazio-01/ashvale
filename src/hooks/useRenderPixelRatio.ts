"use client";
import { useEffect, useState } from "react";
import { HIGHEST_PIXEL_RATIO } from "@/constants/ui";
import { useGameStore } from "@/hooks/useGameStore";
import { worldTierOf } from "@/store/settingsSlice";

export function useRenderPixelRatio(): number {
    const resolutionScale = useGameStore((state) => state.settings.values.resolutionScale);
    const maximumPixelRatio = useGameStore(
        (state) => worldTierOf(state.settings.values).maximumPixelRatio
    );
    const [devicePixelRatio, setDevicePixelRatio] = useState(() => window.devicePixelRatio);

    useEffect(() => {
        const resolutionQuery = window.matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
        const handleChange = () => setDevicePixelRatio(window.devicePixelRatio);

        resolutionQuery.addEventListener("change", handleChange);
        return () => resolutionQuery.removeEventListener("change", handleChange);
    }, [devicePixelRatio]);

    return Math.min(
        Math.min(devicePixelRatio, maximumPixelRatio) * resolutionScale,
        HIGHEST_PIXEL_RATIO
    );
}

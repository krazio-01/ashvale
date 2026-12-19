"use client";
import { useEffect } from "react";
import { useStore, useThree } from "@react-three/fiber";
import { store as gameStore } from "@/store/store";
import { useGameStore } from "@/hooks/useGameStore";
import { advanceBy, clamp, isFrameHeld } from "@/lib/helpers";
import { RENDER } from "@/constants/world";
import { GpuFrameTimer } from "@/lib/gpuFrameTimer";
import { ShaderWarmer } from "@/world/ShaderWarmer";

const VSYNC_TOLERANCE_MS = 2;

export const FrameLimiter = ({ rendersOnlyWhilePlaying }: { rendersOnlyWhilePlaying: boolean }) => {
    const store = useStore();
    const sessionSnapshot = useGameStore((state) => state.session);
    const settingsSnapshot = useGameStore((state) => state.settings.values);
    const canvasSize = useThree((state) => state.size);
    const pixelRatio = useThree((state) => state.viewport.dpr);
    useEffect(() => {
        gameStore.getState().hud.frame.isStillFrameDue = true;
    }, [sessionSnapshot, settingsSnapshot, canvasSize, pixelRatio]);

    useEffect(() => {
        const controller = new AbortController();
        let rafId = 0;
        let lastScheduleMs = performance.now();
        let lastRenderMs = lastScheduleMs;
        const gpuTimer = GpuFrameTimer.create(store.getState().gl);

        const resetTimers = () => {
            const nowMs = performance.now();
            lastScheduleMs = nowMs;
            lastRenderMs = nowMs;
        };

        const tick = (nowMs: number) => {
            rafId = requestAnimationFrame(tick);

            const { settings, session, hud } = gameStore.getState();
            if (session.phase === "probing") return;

            const targetIntervalMs = 1000 / settings.values.frameRateLimit;
            const elapsedScheduleMs = nowMs - lastScheduleMs;

            if (elapsedScheduleMs < targetIntervalMs - VSYNC_TOLERANCE_MS) return;

            lastScheduleMs =
                elapsedScheduleMs > targetIntervalMs * 2
                    ? nowMs
                    : lastScheduleMs + targetIntervalMs;

            if (isFrameHeld(session, rendersOnlyWhilePlaying)) {
                if (!hud.frame.isStillFrameDue) {
                    lastRenderMs = nowMs;
                    return;
                }
                hud.frame.isStillFrameDue = false;
            }

            const deltaMs = nowMs - lastRenderMs;
            lastRenderMs = nowMs;
            hud.frame.renderedFrames += 1;

            if (settings.values.showFps) gpuTimer?.begin();
            try {
                advanceBy(
                    store.getState(),
                    clamp(deltaMs, 0, RENDER.maximumFrameDeltaSeconds * 1000) / 1000
                );
            } finally {
                gpuTimer?.end();
            }
            gpuTimer?.collect(hud.frame);
        };

        const warmFirstFrame = async () => {
            const { gl, scene, camera } = store.getState();
            await ShaderWarmer.warm(
                gl,
                scene,
                camera,
                scene,
                controller.signal,
                ShaderWarmer.shadowVariantsFor(gameStore.getState().settings.values)
            );
            controller.signal.throwIfAborted();
            resetTimers();
            rafId = requestAnimationFrame(tick);
        };

        document.addEventListener("visibilitychange", resetTimers);
        window.addEventListener("focus", resetTimers);
        rafId = requestAnimationFrame(() =>
            warmFirstFrame().catch((error: unknown) => {
                if (!controller.signal.aborted) throw error;
            })
        );

        return () => {
            controller.abort();
            cancelAnimationFrame(rafId);
            gpuTimer?.dispose();
            document.removeEventListener("visibilitychange", resetTimers);
            window.removeEventListener("focus", resetTimers);
        };
    }, [store, rendersOnlyWhilePlaying]);

    return null;
};

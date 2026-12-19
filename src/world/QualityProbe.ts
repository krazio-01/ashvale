import { Vector3 } from "three";
import type { Camera, Quaternion, WebGLRenderer } from "three";
import { QUALITY_PRESETS, QUALITY_PROBE } from "@/constants/ui";
import { FULL_TURN, keysOf, median } from "@/lib/helpers";
import type { IFrameCost, IQualityReport, IQualityTierResult, PresetQuality } from "@/types/ui";

export class QualityProbe {
    private static readonly worldUp = new Vector3(0, 1, 0);

    private static sampleFrames(
        frameCount: number,
        signal: AbortSignal,
        sample: (intervalMs: number) => boolean,
        frameLimit = frameCount
    ): Promise<boolean> {
        if (signal.aborted || document.hidden) return Promise.resolve(false);
        return new Promise((resolve, reject) => {
            let previous: number | undefined;
            let sampledFrames = 0;
            let countedFrames = 0;
            let frameId: number;
            let active = true;
            const cleanup = () => {
                active = false;
                cancelAnimationFrame(frameId);
                document.removeEventListener("visibilitychange", onVisibility);
                signal.removeEventListener("abort", cancel);
            };
            const cancel = () => {
                cleanup();
                resolve(false);
            };
            const onVisibility = () => {
                if (document.hidden) cancel();
            };
            let timestamp = 0;
            const onFrame = (time: number) => {
                timestamp = time;
                queueMicrotask(processFrame);
            };
            const processFrame = () => {
                if (!active) return;
                if (signal.aborted || document.hidden) {
                    cancel();
                    return;
                }
                try {
                    if (previous !== undefined) {
                        const counts = sample(timestamp - previous);
                        if (!active) return;
                        sampledFrames += 1;
                        if (counts) countedFrames += 1;
                    }
                    if (countedFrames === frameCount || sampledFrames === frameLimit) {
                        cleanup();
                        resolve(countedFrames === frameCount);
                        return;
                    }
                    previous = timestamp;
                    frameId = requestAnimationFrame(onFrame);
                } catch (error) {
                    cleanup();
                    reject(error);
                }
            };
            frameId = requestAnimationFrame(onFrame);
            document.addEventListener("visibilitychange", onVisibility);
            signal.addEventListener("abort", cancel);
        });
    }

    private readonly sweep = (intervalMs: number) => {
        this.renderSweepFrame(intervalMs);
        return true;
    };

    constructor(
        private readonly renderer: WebGLRenderer,
        private readonly camera: Camera,
        private readonly advanceFrame: (deltaSeconds: number) => void,
        private readonly applyTier: (tier: PresetQuality) => void
    ) {}

    async run(
        frameRateLimit: number,
        worldTier: PresetQuality,
        signal: AbortSignal
    ): Promise<IQualityReport | null> {
        const refreshIntervals: number[] = [];
        const refreshed = await QualityProbe.sampleFrames(
            QUALITY_PROBE.refreshSampleFrames,
            signal,
            (intervalMs) => {
                refreshIntervals.push(intervalMs);
                return true;
            }
        );
        if (!refreshed) return null;

        const refreshMs = median(refreshIntervals);
        const targetMs = Math.max(refreshMs, 1000 / frameRateLimit);
        const missThresholdMs = targetMs * (1 + QUALITY_PROBE.missMargin);
        const warmupLimitFrames = Math.ceil((QUALITY_PROBE.warmupLimitSeconds * 1000) / refreshMs);
        const holdsTarget = ({ intervalMs, missedFrames }: IFrameCost) =>
            intervalMs <= targetMs * (1 + QUALITY_PROBE.tolerance) &&
            missedFrames <= QUALITY_PROBE.missedFramesAllowed;
        const tiers = keysOf(QUALITY_PRESETS);
        const startRotation: Quaternion = this.camera.quaternion.clone();
        const results: IQualityTierResult[] = [];
        let highestHolding = 0;
        let lowestFailing = tiers.length;
        let pickedWorldTier = worldTier;
        const middleTier = () => Math.floor((highestHolding + lowestFailing) / 2);

        try {
            this.applyTier(tiers[middleTier()]);
            const rampedUp = await QualityProbe.sampleFrames(
                QUALITY_PROBE.rampFrames,
                signal,
                this.sweep
            );
            if (!rampedUp) return null;

            while (lowestFailing - highestHolding > 1) {
                const tier = middleTier();
                const result = await this.measureTier(
                    tiers[tier],
                    missThresholdMs,
                    warmupLimitFrames,
                    signal
                );
                if (!result) return null;

                results.push(result);
                if (holdsTarget(result)) highestHolding = tier;
                else lowestFailing = tier;
            }

            if (highestHolding === 0 && worldTier !== tiers[0]) {
                const result = await this.measureTier(
                    tiers[0],
                    missThresholdMs,
                    warmupLimitFrames,
                    signal
                );
                if (!result) return null;

                results.push(result);
                if (!holdsTarget(result)) pickedWorldTier = tiers[0];
            }
        } finally {
            this.camera.quaternion.copy(startRotation);
            this.camera.updateMatrixWorld();
        }

        const picked = tiers[highestHolding];
        this.applyTier(picked);
        return { refreshMs, targetMs, results, picked, worldTier: pickedWorldTier };
    }

    private async measureTier(
        tier: PresetQuality,
        missThresholdMs: number,
        warmupLimitFrames: number,
        signal: AbortSignal
    ): Promise<IQualityTierResult | null> {
        this.applyTier(tier);
        const rendererStats = this.renderer.info;
        const resetsEachRender = rendererStats.autoReset;
        rendererStats.autoReset = false;

        try {
            const warmed = await QualityProbe.sampleFrames(
                QUALITY_PROBE.warmupFrames,
                signal,
                (intervalMs) => {
                    rendererStats.reset();
                    this.renderSweepFrame(intervalMs);
                    return rendererStats.render.calls > 0;
                },
                warmupLimitFrames
            );
            if (!warmed) return null;

            let missedFrames = 0;
            const intervals: number[] = [];
            const drawCalls: number[] = [];
            const triangles: number[] = [];
            const measured = await QualityProbe.sampleFrames(
                QUALITY_PROBE.measuredFrames,
                signal,
                (intervalMs) => {
                    rendererStats.reset();
                    this.renderSweepFrame(intervalMs);
                    if (intervalMs > missThresholdMs) missedFrames += 1;
                    intervals.push(intervalMs);
                    drawCalls.push(rendererStats.render.calls);
                    triangles.push(rendererStats.render.triangles);
                    return true;
                }
            );
            if (!measured) return null;

            return {
                tier,
                intervalMs: median(intervals),
                missedFrames,
                drawCalls: median(drawCalls),
                triangles: median(triangles),
            };
        } finally {
            rendererStats.autoReset = resetsEachRender;
        }
    }

    private renderSweepFrame(intervalMs: number): void {
        this.camera.rotateOnWorldAxis(
            QualityProbe.worldUp,
            FULL_TURN / QUALITY_PROBE.measuredFrames
        );
        this.camera.updateMatrixWorld();
        this.advanceFrame(intervalMs / 1000);
    }
}

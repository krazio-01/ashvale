"use client";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, SMAA, ToneMapping } from "@react-three/postprocessing";
import { EffectPass, ToneMappingMode } from "postprocessing";
import type { EffectComposer as PostEffectComposer } from "postprocessing";
import { createColourEffects, createScreenEffects } from "@/world/postProcessing/PostProcessPasses";
import { ShaderWarmer } from "@/world/ShaderWarmer";
import { STYLE } from "@/constants/world";
import { ANTI_ALIASING_MODES } from "@/constants/ui";
import { useGameStore } from "@/hooks/useGameStore";
import { store } from "@/store/store";

const TONE_MAPPING_MODE = ToneMappingMode.NEUTRAL;

const COMPOSER_RENDER_PRIORITY = 1;

const PostProcessing = () => {
    const bloom = useGameStore((state) => state.settings.values.bloom);
    const antiAliasing = useGameStore((state) => state.settings.values.antiAliasing);
    const colour = useMemo(() => createColourEffects(), []);
    const camera = useThree((state) => state.camera);
    const screen = useMemo(() => createScreenEffects(camera), [camera]);
    const composer = useRef<PostEffectComposer>(null);
    const renderer = useThree((state) => state.gl);

    useEffect(
        () => () => {
            for (const effect of [...Object.values(colour), ...Object.values(screen)])
                effect.dispose();
        },
        [colour, screen]
    );

    const effects = useMemo(() => {
        const list: ReactElement[] = [];
        list.push(<primitive key="warp" object={screen.warp} dispose={null} />);
        if (bloom)
            list.push(
                <Bloom
                    key="bloom"
                    mipmapBlur
                    intensity={STYLE.bloom.intensity}
                    luminanceThreshold={STYLE.bloom.threshold}
                    luminanceSmoothing={STYLE.bloom.smoothing}
                    radius={STYLE.bloom.radius}
                />
            );
        list.push(<primitive key="grade" object={colour.grade} dispose={null} />);
        list.push(<ToneMapping key="tonemapping" mode={TONE_MAPPING_MODE} />);
        list.push(<primitive key="punch" object={colour.punch} dispose={null} />);
        list.push(<primitive key="tint" object={screen.tint} dispose={null} />);
        if (ANTI_ALIASING_MODES[antiAliasing].smaa) list.push(<SMAA key="smaa" />);
        return list;
    }, [bloom, antiAliasing, colour, screen]);

    useEffect(() => {
        const effectPasses = (composer.current?.passes ?? []).filter(
            (pass): pass is EffectPass => pass instanceof EffectPass
        );
        for (const pass of effectPasses) pass.dithering = pass === effectPasses.at(-1);
    }, [effects]);

    const samples = ANTI_ALIASING_MODES[antiAliasing].samples;
    useEffect(() => {
        const built = composer.current;
        return () => built?.dispose();
    }, [samples]);

    const [warmEffects, setWarmEffects] = useState<ReactElement[] | null>(null);
    const isWarm = warmEffects === effects;
    useFrame(() => {}, isWarm ? 0 : COMPOSER_RENDER_PRIORITY);

    useEffect(() => {
        if (isWarm) store.getState().hud.frame.isStillFrameDue = true;
    }, [isWarm]);

    useEffect(() => {
        const warming = composer.current;
        if (!warming) return;
        const controller = new AbortController();
        screen.warp
            .drawnDuring(() =>
                ShaderWarmer.warmRenders(renderer, () => warming.render(0), controller.signal)
            )
            .then(
                () => setWarmEffects(effects),
                (error: unknown) => {
                    if (!controller.signal.aborted) throw error;
                }
            );
        return () => controller.abort();
    }, [effects, renderer, screen]);

    return (
        <EffectComposer
            ref={composer}
            enabled={isWarm}
            renderPriority={COMPOSER_RENDER_PRIORITY}
            multisampling={samples}
        >
            {effects}
        </EffectComposer>
    );
};

export default memo(PostProcessing);

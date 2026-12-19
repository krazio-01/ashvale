"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { GameSession, World, chapterModelsOf } from "@/world/World";
import { spawnChapterWorld } from "@/world/ChapterSpawner";
import { QualityProbe } from "@/world/QualityProbe";
import { ShaderWarmer } from "@/world/ShaderWarmer";
import { pickChapterLooks, resolveTheme } from "@/themes/Themes";
import { loadThemeRecipes } from "@/themes/Biomes";
import { isRequestCancellation, useRequest } from "@/hooks/useRequest";
import { INTERLUDE_TEXT, LOADING_TEXT, PAUSE_TEXT, QUALITY_TEXT } from "@/constants/strings";
import { CAMERA } from "@/constants/player";
import type { ChapterResponse, RealmResponse } from "@/responses/realm/RealmResponse";
import type { IThemeConfig } from "@/types/themes";
import { advanceBy, clamp } from "@/lib/helpers";
import { InlineLoader } from "generative-loaders";
import { useRouter } from "next/navigation";
import { RenderCanvas } from "@/components/RenderCanvas/RenderCanvas";
import { store } from "@/store/store";
import { realmKeyFor } from "@/store/progressionSlice";
import { useGameStore } from "@/hooks/useGameStore";
import { Interlude } from "@/components/Interlude/Interlude";
import { AnimationFrameLoop } from "@/components/AnimationFrameLoop/AnimationFrameLoop";
import { Hud } from "@/components/Hud/Hud";
import { PauseMenu } from "@/components/PauseMenu/PauseMenu";
import { useHotkey } from "@/hooks/useHotkey";
import "./scene.scss";

const WorldRuntime = ({
    chapter,
    manifest,
    realmKey,
    chapterCount,
    onStageChange,
    isRunning,
    canvasRef,
}: {
    chapter: ChapterResponse;
    manifest: IThemeConfig;
    realmKey: string;
    chapterCount: number;
    onStageChange: (stageLabel: string | null) => void;
    isRunning: boolean;
    canvasRef: RefObject<HTMLCanvasElement | null>;
}) => {
    const camera = useThree((state) => state.camera);
    const glRenderer = useThree((state) => state.gl);
    const scene = useThree((state) => state.scene);
    const getRootState = useThree((state) => state.get);
    const [session, setSession] = useState<GameSession | null>(null);
    const runningWorld = useRef<World | null>(null);
    const chapterTeardown = useRef<Promise<void>>(Promise.resolve());
    const firstManifest = useRef(manifest);

    useEffect(() => {
        if (!session) return;

        const controller = new AbortController();
        const previousTeardown = chapterTeardown.current;
        let builtWorld: World | null = null;
        let markSettled: () => void = () => {};
        const settled = new Promise<void>((resolve) => (markSettled = resolve));

        const runProbe = async (measure: (probe: QualityProbe) => Promise<boolean>) => {
            store.getState().settings.beginProbe();
            store.getState().session.setPhase("probing");
            onStageChange(QUALITY_TEXT.probing);
            let keepsProbedTier = false;

            try {
                keepsProbedTier = await measure(
                    new QualityProbe(
                        glRenderer,
                        camera,
                        (deltaSeconds) => {
                            builtWorld?.syncToCamera();
                            advanceBy(getRootState(), deltaSeconds);
                        },
                        (tier) => store.getState().settings.applyGraphicsPreset(tier)
                    )
                );
            } finally {
                store.getState().settings.endProbe(keepsProbedTier);
                if (store.getState().session.phase === "probing")
                    store.getState().session.setPhase("loading");
            }
            controller.signal.throwIfAborted();
        };

        const probeQualityIfAuto = async () => {
            const { settings } = store.getState();
            if (!settings.values.autoQuality || settings.values.autoQualityMeasured) return;

            await runProbe(async (probe) => {
                const report = await probe.run(
                    settings.values.frameRateLimit,
                    settings.values.worldTier,
                    controller.signal
                );
                if (controller.signal.aborted) return false;
                store.getState().session.setQualityReport(report);
                if (report)
                    store.getState().settings.update({
                        worldTier: report.worldTier,
                        autoQualityMeasured: true,
                    });
                return report !== null;
            });
        };

        const discardWorld = () => {
            if (!builtWorld) return;

            scene.remove(builtWorld.root);
            builtWorld.dispose();
            builtWorld = null;
        };

        const assembleWorld = async () => {
            const assembled = await World.create(session, manifest, controller.signal);
            builtWorld = assembled;
            controller.signal.throwIfAborted();

            await spawnChapterWorld(
                assembled,
                camera,
                chapter,
                manifest,
                { realmKey, chapterCount },
                controller.signal,
                onStageChange
            );

            assembled.prime();
            onStageChange(LOADING_TEXT.warmingShaders);
            await ShaderWarmer.warm(
                glRenderer,
                assembled.root,
                camera,
                scene,
                controller.signal,
                ShaderWarmer.shadowVariantsFor(store.getState().settings.values)
            );
            controller.signal.throwIfAborted();
            scene.add(assembled.root);
            runningWorld.current = assembled;
        };

        const buildChapter = async () => {
            try {
                onStageChange(LOADING_TEXT.openingRealm);
                await previousTeardown;
                controller.signal.throwIfAborted();
                const builtTier = store.getState().settings.values.worldTier;
                await assembleWorld();
                await probeQualityIfAuto();
                if (store.getState().settings.values.worldTier !== builtTier) {
                    runningWorld.current = null;
                    discardWorld();
                    onStageChange(LOADING_TEXT.openingRealm);
                    await assembleWorld();
                }
                onStageChange(null);
                store.getState().session.setPhase("ready");
            } finally {
                markSettled();
            }
        };

        void buildChapter().catch((error: unknown) => {
            if (error === controller.signal.reason) return;
            onStageChange(null);
            store.getState().session.setPhase("failed");
            throw error;
        });

        return () => {
            controller.abort();
            runningWorld.current = null;
            chapterTeardown.current = settled.then(discardWorld);
        };
    }, [
        session,
        camera,
        glRenderer,
        scene,
        getRootState,
        chapter,
        manifest,
        realmKey,
        chapterCount,
        onStageChange,
    ]);

    useEffect(() => {
        let createdSession: GameSession | null = null;
        const controller = new AbortController();

        void GameSession.create(
            glRenderer,
            chapterModelsOf(firstManifest.current),
            controller.signal
        ).then(
            (created) => {
                if (controller.signal.aborted) return created.dispose();
                createdSession = created;
                setSession(created);
            },
            (error: unknown) => {
                if (!controller.signal.aborted) throw error;
            }
        );

        return () => {
            controller.abort();
            setSession(null);
            void chapterTeardown.current.finally(() => createdSession?.dispose());
        };
    }, [glRenderer]);

    useEffect(() => session?.materialLibrary.followRenderCamera(scene), [session, scene]);

    useEffect(() => {
        const canvas = glRenderer.domElement;
        const handleClick = () => requestLock(canvas);

        canvasRef.current = canvas;
        canvas.addEventListener("click", handleClick);
        return () => canvas.removeEventListener("click", handleClick);
    }, [glRenderer, canvasRef]);

    useFrame((_, deltaSeconds) => {
        if (isRunning) runningWorld.current?.update(deltaSeconds);
    });

    return null;
};

const Scene = ({
    owner,
    name,
    chapterOverride,
}: {
    owner: string;
    name: string;
    chapterOverride: number | null;
}) => {
    const router = useRouter();
    const { isPending, error, sendRequest } = useRequest();
    const [realm, setRealm] = useState<RealmResponse | null>(null);
    const manifestAt = useMemo(() => realm && chapterManifestResolver(realm.chapters), [realm]);
    const [stageLabel, setStageLabel] = useState<string | null>(LOADING_TEXT.openingRealm);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const isPaused = useGameStore((state) => state.session.isPaused);
    const phase = useGameStore((state) => state.session.phase);
    const chapterIndex = useGameStore((state) => state.session.chapterIndex);
    const isPlaying = phase === "playing";
    const realmTitle = `${owner}/${name}`;

    const handleResume = () => {
        store.getState().session.setPaused(false);
        requestLock(canvasRef.current);
    };

    const handleQuit = () => router.push("/");

    const handleContinue = () => {
        if (phase === "ended" || phase === "failed") {
            router.push("/");
            return;
        }

        requestLock(canvasRef.current);
        store.getState().session.setPhase("playing");
    };

    useHotkey("Tab", (e) => {
        if (!isPlaying) return;
        if (isPaused && e.target instanceof Element && e.target.closest(".pause-menu-shell"))
            return;

        e.preventDefault();

        if (isPaused) {
            handleResume();
        } else {
            store.getState().session.setPaused(true);
            releaseLock();
        }
    });

    useEffect(() => {
        if (!isPlaying) releaseLock();
    }, [isPlaying]);

    useEffect(() => {
        void loadThemeRecipes();
        const fetchRealm = async () => {
            try {
                const response = await sendRequest<RealmResponse>(`/realms/${owner}/${name}`);
                const lastChapterIndex = response.chapters.length - 1;
                const { progression, session } = store.getState();
                const chapterReached =
                    progression.records[realmKeyFor(owner, name, response.version)]
                        ?.chapterReached ?? 0;

                setRealm(response);
                session.beginChapter(
                    clamp(
                        chapterOverride ?? Math.min(chapterReached, lastChapterIndex),
                        0,
                        lastChapterIndex
                    )
                );
            } catch (caughtError) {
                if (!isRequestCancellation(caughtError)) setRealm(null);
            }
        };

        void fetchRealm();
    }, [owner, name, chapterOverride, sendRequest]);

    if (isPending) {
        return (
            <div className="scene-status">
                <InlineLoader variant="matrix" size={32} color="#fff" />
                <p>{LOADING_TEXT.generatingRealm}</p>
            </div>
        );
    }

    if (error) {
        return (
            <div className="scene-status">
                <p>{error.message || LOADING_TEXT.unknownError}</p>
            </div>
        );
    }

    const chapter = realm?.chapters[chapterIndex];
    const manifest = manifestAt?.(chapterIndex);
    if (!realm || !chapter || !manifest) return null;
    const realmKey = realmKeyFor(owner, name, realm.version);

    const isEnded = phase === "ended";
    const hasFailed = phase === "failed";

    return (
        <div className="scene-canvas-container">
            <RenderCanvas
                rendersOnlyWhilePlaying
                environment={manifest.environment}
                camera={{
                    fov: store.getState().settings.values.fov,
                    near: CAMERA.near,
                    far: CAMERA.far,
                    position: CAMERA.startPosition,
                }}
            >
                <WorldRuntime
                    chapter={chapter}
                    manifest={manifest}
                    realmKey={realmKey}
                    chapterCount={realm.chapters.length}
                    onStageChange={setStageLabel}
                    isRunning={isPlaying && !isPaused}
                    canvasRef={canvasRef}
                />
            </RenderCanvas>

            {isPlaying && (
                <AnimationFrameLoop>
                    <Hud />
                </AnimationFrameLoop>
            )}

            {isPlaying && !isPaused && (
                <div className="scene-menu-hint">
                    <kbd>{PAUSE_TEXT.menuKey}</kbd> {PAUSE_TEXT.menuHint}
                </div>
            )}

            {!isPlaying && (
                <Interlude
                    title={
                        hasFailed
                            ? INTERLUDE_TEXT.failedTitle
                            : isEnded
                              ? INTERLUDE_TEXT.endingTitle
                              : chapter.title
                    }
                    paragraphs={
                        hasFailed
                            ? [INTERLUDE_TEXT.failedBody]
                            : isEnded
                              ? [INTERLUDE_TEXT.endingBody(realmTitle)]
                              : chapter.interludeParagraphs
                    }
                    stageLabel={stageLabel}
                    phase={phase}
                    onContinue={handleContinue}
                />
            )}

            {isPaused && (
                <PauseMenu
                    onResume={handleResume}
                    onQuit={handleQuit}
                    realmTitle={realmTitle}
                    realmKey={realmKey}
                    dismissKey={PAUSE_TEXT.resumeKey}
                />
            )}
        </div>
    );
};

const requestLock = (canvas: HTMLCanvasElement | null) => canvas?.requestPointerLock();

const releaseLock = () => {
    if (document.pointerLockElement) document.exitPointerLock();
};

function chapterManifestResolver(
    chapters: readonly ChapterResponse[]
): (index: number) => IThemeConfig | undefined {
    const looks = pickChapterLooks(chapters);
    const manifests: IThemeConfig[] = [];
    return (index: number) => {
        const look = looks[index];
        return look ? (manifests[index] ??= resolveTheme(look)) : undefined;
    };
}

export default Scene;

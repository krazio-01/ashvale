import { OBSTACLES } from "@/world/Obstacles";
import { Matrix4, Vector3 } from "three";
import type { Camera, Mesh, Vector3Tuple } from "three";
import { PropChunk } from "@/world/props/PropChunk";
import { InstancePool } from "@/world/props/InstancePool";
import { TerrainSurface } from "@/world/terrain/TerrainSurface";
import { GroundCoverField } from "@/world/vegetation/GroundCoverField";
import { GROUND_COVER_KINDS } from "@/world/vegetation/GroundCoverKinds";
import { Player } from "@/entities/characters/player/Player";
import {
    bossLoreOf,
    layOutBossArena,
    spawnBoss,
    type IBossArena,
} from "@/entities/characters/bosses/BossComposer";
import {
    AlertMarkerTracker,
    DamageNumberTracker,
    InteractionPromptTracker,
} from "@/world/HudTrackers";
import {
    ChapterGate,
    INTERACTABLE_MARKERS,
    shrineIdOf,
    type Interactable,
} from "@/world/Interactables";
import { ProgressionRecorder, emitEffectCue } from "@/events/WorldEvents";
import { ContinuousEffects } from "@/systems/effects/Effects";
import { perchPointsOf } from "@/world/assets/ModelPreparation";
import {
    CHASM_EFFECTS,
    CONTINUOUS_MOTION,
    EFFECTS,
    FALLS_EFFECTS,
    PERCH_SEATS,
    PERCHED_EFFECTS,
    type AnchoredEffectId,
} from "@/constants/effects";
import { CombatNoiseEmitter } from "@/systems/enemyBehaviour/perception/CombatNoiseEmitter";
import {
    CampRoster,
    placeCamps,
    SpawnSettler,
    type ICampSite,
    type ISettleTarget,
} from "@/entities/characters/enemies/EnemySpawner";
import { ENEMY_MARKERS } from "@/constants/placement";
import { canopyCrownsOf, scatterProps } from "@/world/props/PropField";
import { scatterGroundCover } from "@/world/props/PropScatter";
import type { IPropScatterContext } from "@/world/props/PropPlacement";
import { TerrainHeightField } from "@/world/terrain/TerrainGeneration";
import { LandMap } from "@/world/terrain/landMap/LandMap";
import { TerrainBorder, type EdgeOpening } from "@/world/terrain/TerrainBorder";
import { proveLanesSettlingRocks, solidTopsOf } from "@/world/terrain/ReachabilityChecker";
import { plotWaterCourses } from "@/world/water/WaterCourse";
import { WaterSurface } from "@/world/water/WaterSurface";
import { Skyline } from "@/world/terrain/Skyline";
import type { World } from "@/world/World";
import type { ChapterResponse } from "@/responses/realm/RealmResponse";
import type { IChapterBoss } from "@/types/realm";
import type {
    ISpawnPlacement,
    SpawnProgressListener,
    IPropGroup,
    IPropFieldInput,
    IWaterCourse,
    IGroundSurface,
    IRegionFloor,
    ILinkPath,
    ILocalPoint,
} from "@/types/world";
import type { IThemeConfig } from "@/types/themes";
import type { IEffectAnchor, ISceneMarker } from "@/types/scenes";
import type { ICanopyCrown } from "@/types/effects";
import type { IChapterProgress } from "@/types/store";
import { store } from "@/store/store";
import { worldTierOf } from "@/store/settingsSlice";
import {
    ComposedScenes,
    layOutScenes,
    recipeSizeCache,
    sceneModelCosts,
    sceneTemplateSource,
    type IOpenArea,
    type ISceneLayout,
} from "@/world/composition/SceneLayout";
import {
    arenasOf,
    assignRegionConcepts,
    directionToLinkedRegion,
} from "@/world/composition/SceneSlots";
import { DEV_OVERRIDES_ENABLED, FEATURE_CONTRACTS, linkIdOf } from "@/constants/realm";
import { SPAWNING } from "@/constants/enemies";
import { WORLD_BUILD, metresToUnits } from "@/constants/world";
import {
    CAMERA,
    PLAYER,
    SIGHT_EYES,
    VIEWABLE_RISE_LIMIT,
    levelElevation,
} from "@/constants/player";
import {
    TimeSlice,
    keysOf,
    lerp,
    yawFromDirection,
    derivedSeed,
    runSliced,
    yieldToEventLoop,
} from "@/lib/helpers";
import { worldPointOf } from "@/lib/meshes";
import { FractalNoise } from "@/lib/noise";
import { TerrainBounds } from "@/world/terrain/TerrainBounds";
import {
    buildGroundDetailTexture,
    buildGroundSplatTexture,
    createPitTexture,
    GroundSurfaces,
    deriveGroundMaterials,
    meadowUniforms,
} from "@/world/terrain/TerrainMaterials";
import { LOADING_TEXT } from "@/constants/strings";
import { buildFeatureRules, lookBudgetOverruns, settleKillRims } from "@/world/FeatureRules";
import {
    groundPositionOf,
    type IChapterGround,
    buildRegionGeometry,
    buildLinkGeometry,
    planTraversalCuts,
    edgeHazardVolumes,
    floorsByRegionId,
    killHazardVolumes,
    plannedClimbs,
    BlockerPlanner,
    spawnAndBossPoints,
} from "@/world/ChapterGeometry";
import {
    bossSpotOf,
    entranceOpeningsOf,
    traversalLanesOf,
    openRoomsOf,
    checkEdgeOpenings,
    checkFeatures,
    plannedWaterOf,
    openCircleOf,
    resolveFeatures,
    routeSamplesOf,
    terrainRadiusOf,
} from "@/world/composition/FeatureBuilds";

const seatReachBySeats = new WeakMap<Float32Array, number>();

const WORLD_LAYERS: readonly IWorldLayer[] = [
    {
        stage: LOADING_TEXT.stages.river,
        isPresent: (build) => build.waterCourses.length > 0,
        build: (build) => {
            build.waterSurface = new WaterSurface(
                build.world.context,
                build.center,
                build.waterCourses,
                build.surface.landMap
            );
            build.world.addEntity(build.waterSurface);
        },
    },
    {
        build: ({ world, center, terrainRadius, regionSites, chapter }) => {
            world.addEntity(
                new Skyline(
                    world.context,
                    center,
                    terrainRadius,
                    regionSites,
                    derivedSeed(chapter.seed, "farHills")
                )
            );
        },
    },
    {
        stage: LOADING_TEXT.stages.scenes,
        build: async ({ world, center, sceneLayout, signal, staticPool }) => {
            const scenes = new ComposedScenes(world.context, center, staticPool);
            world.addEntity(scenes);
            await runSliced(scenes.assemble(sceneLayout), WORLD_BUILD.sliceMs, signal);
        },
    },
    {
        stage: LOADING_TEXT.stages.trees,
        build: async (build) => {
            build.propScatter = await runSliced(
                scatterProps(propFieldInputOf(build)),
                WORLD_BUILD.sliceMs,
                build.signal
            );
        },
    },
    {
        stage: LOADING_TEXT.stages.groundCover,
        build: async (build) => {
            const { world, camera, center, surface, manifest, chapter, propScatter } = build;
            const tier = worldTierOf(store.getState().settings.values);
            world.addEntity(
                await GroundCoverField.create(
                    Object.values(GROUND_COVER_KINDS),
                    world.context,
                    camera,
                    center,
                    surface,
                    manifest.groundCover,
                    tier,
                    derivedSeed(chapter.seed, "groundCover")
                )
            );
            if (!propScatter) return;

            await runSliced(
                scatterGroundCover(propFieldInputOf(build), propScatter),
                WORLD_BUILD.sliceMs,
                build.signal
            );
            const chunks = propScatter.collector.toField(tier.colliderLimit);
            build.canopyCrowns = canopyCrownsOf(
                entriesOf(chunks),
                entriesOf(build.sceneLayout.meshesBySite),
                build.center,
                world.context.assetLibrary
            );
            await runSliced(
                buildPropChunks(world, camera, chunks, build.staticPool),
                WORLD_BUILD.sliceMs,
                build.signal
            );
        },
    },
];

interface IWorldBuild {
    readonly world: World;
    readonly camera: Camera;
    readonly chapter: ChapterResponse;
    readonly manifest: IThemeConfig;
    readonly center: Vector3Tuple;
    readonly terrainRadius: number;
    readonly signal: AbortSignal;
    readonly regionSites: IRegionFloor[];
    readonly linkPaths: ILinkPath[];
    readonly surface: IGroundSurface;
    readonly waterCourses: IWaterCourse[];
    waterSurface: WaterSurface | null;
    canopyCrowns: ICanopyCrown[];
    propScatter: IPropScatterContext | null;
    readonly sceneLayout: ISceneLayout;
    readonly staticPool: InstancePool;
}

interface IWorldLayer {
    stage?: string;
    isPresent?(build: IWorldBuild): boolean;
    build(build: IWorldBuild): void | Promise<void>;
}

type StageReporter = (stageLabel: string) => Promise<void>;

interface ISpawnInput {
    chapter: ChapterResponse;
    positionsByRegionId: Map<string, Vector3Tuple>;
    chapterGround: IChapterGround;
    restingShrineId: string | null;
    chapterCrossings: number;
}

function yieldToBrowser(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const frameHandle = requestAnimationFrame(() => {
            timer = setTimeout(() => {
                signal.removeEventListener("abort", onAbort);
                resolve();
            }, 0);
        });
        function onAbort() {
            cancelAnimationFrame(frameHandle);
            clearTimeout(timer);
            reject(signal.reason);
        }
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

export async function spawnChapterWorld(
    world: World,
    camera: Camera,
    chapter: ChapterResponse,
    manifest: IThemeConfig,
    progress: IChapterProgress,
    signal: AbortSignal,
    reportProgress?: SpawnProgressListener
): Promise<void> {
    signal.throwIfAborted();
    const reportStage: StageReporter = async (label) => {
        signal.throwIfAborted();
        reportProgress?.(label);
        await yieldToBrowser(signal);
    };
    const positionsByRegionId = new Map<string, Vector3Tuple>();

    for (const region of chapter.regions) {
        const [x, z] = region.mapPosition;
        positionsByRegionId.set(region.regionId, [x, levelElevation(region.level), z]);
    }

    const chapterGround = await spawnTerrain(
        world,
        camera,
        chapter,
        manifest,
        positionsByRegionId,
        signal,
        reportStage
    );

    await reportStage(LOADING_TEXT.stages.inhabitants);
    const slice = new TimeSlice(WORLD_BUILD.sliceMs);

    world.context.hazards.replace([
        ...killHazardVolumes(chapterGround.rules, chapterGround.center),
        ...edgeHazardVolumes(chapterGround.edgeOpenings, chapterGround.center),
    ]);
    const anchors = [...chapterGround.sceneLayout.effectAnchors];
    appendFallsAnchors(anchors, chapterGround.waterCourses);
    appendChasmAnchors(anchors, chapterGround.edgeOpenings, chapterGround.center);
    appendTreeRoosts(anchors, chapterGround.canopyCrowns, chapterGround.center);
    const life = new ContinuousEffects(
        world.context.materialLibrary,
        chapterGround.center,
        manifest.life,
        anchors,
        chapterGround.canopyCrowns,
        worldTierOf(store.getState().settings.values).effectsScale,
        manifest.environment.lifeScale
    );
    world.addEntity(life);
    world.context.effects.useSurfaces(
        new GroundSurfaces(chapterGround.landMap, chapterGround.center, world.context.environment)
    );
    if (slice.isDue) await slice.pause(signal);

    const recorder = new ProgressionRecorder(
        world.context.events,
        progress.realmKey,
        chapter.chapterIndex
    );
    world.addEntity(recorder);

    const savedProgress = store.getState().progression.records[progress.realmKey];
    const savedLoreIds = new Set(savedProgress?.lore.map(({ id }) => id));
    const restingShrine = savedProgress?.restingShrine;
    const restingShrineId =
        restingShrine?.chapterIndex === chapter.chapterIndex ? restingShrine.shrineId : null;
    const player = spawnPlayer(world, camera, {
        chapter,
        positionsByRegionId,
        chapterGround,
        restingShrineId,
        chapterCrossings: Math.max(savedProgress?.chapterReached ?? 0, chapter.chapterIndex),
    });

    if (player) {
        chapterGround.waterSurface?.follow(player.sceneObject, PLAYER.height / 2);
        life.follow(player.sceneObject);
        emitEffectCue(
            world.context.events,
            "arrival",
            new Vector3(
                player.sceneObject.position.x,
                player.feetElevation,
                player.sceneObject.position.z
            )
        );
    }
    if (slice.isDue) await slice.pause(signal);
    world.addEntity(new CombatNoiseEmitter(world.context.events));
    world.addEntity(new DamageNumberTracker(world.context.events, camera));

    const alertMarkers = new AlertMarkerTracker(camera, player);
    world.addEntity(alertMarkers);
    const camps = new CampRoster(
        world,
        placeCamps(chapter, campSitesOf(chapterGround), chapterGround),
        chapter.chapterIndex,
        player,
        {
            spawned: (enemy, lore) => {
                alertMarkers.track(enemy);
                recorder.track(enemy, lore);
            },
            removed: (enemy) => {
                alertMarkers.untrack(enemy);
                recorder.untrack(enemy);
            },
        }
    );
    world.addEntity(camps);
    if (slice.isDue) await slice.pause(signal);

    const arenaIn = (regionId: string | null) => {
        const arena = chapterGround.arenas.find((candidate) => candidate.regionId === regionId);
        return arena
            ? layOutBossArena(
                  arena,
                  bossSpotOf(arena, chapterGround.sceneLayout.openCircles),
                  chapterGround.center,
                  chapterGround.groundHeightAt
              )
            : null;
    };
    const spawnTrackedBoss = (bossData: IChapterBoss | null, arena: IBossArena | null) => {
        if (!bossData || !arena) return null;
        const lore = bossLoreOf(bossData, chapter.chapterIndex);
        if (savedLoreIds.has(lore.id)) return null;
        const enemy = spawnBoss(
            world,
            bossData,
            chapter.chapterIndex,
            arena,
            chapterGround.groundHeightAt,
            player
        );
        recorder.track(enemy, lore);
        return enemy;
    };
    const arena = arenaIn(chapter.bossRegionId);
    const boss = spawnTrackedBoss(chapter.boss, arena);
    const hiddenBoss = spawnTrackedBoss(chapter.hiddenBoss, arenaIn(chapter.hiddenBossRegionId));
    const persistentTargets: ISettleTarget[] = [];
    if (boss) persistentTargets.push({ character: boss });
    if (hiddenBoss) persistentTargets.push({ character: hiddenBoss });
    if (player)
        persistentTargets.push({ character: player, moved: (center) => player.moveSpawn(center) });
    world.addEntity(
        new SpawnSettler(world.context.physicsWorld, () =>
            camps.targets().concat(persistentTargets)
        )
    );

    if (slice.isDue) await slice.pause(signal);

    if (player) {
        const prompts = new InteractionPromptTracker(player, world.context.events);
        world.addEntity(prompts);
        const addInteractable = (interactable: Interactable) => {
            world.addEntity(interactable);
            prompts.track(interactable);
        };
        spawnInteractables(world, chapter, chapterGround, addInteractable);
        if (slice.isDue) await slice.pause(signal);
        spawnObstacles(world, chapterGround, addInteractable);
        if (arena)
            addInteractable(
                new ChapterGate(world.context, arena.gatePosition, boss ? [boss] : [], progress)
            );
    }
}

function propFieldInputOf(build: IWorldBuild): IPropFieldInput {
    return {
        manifest: build.manifest,
        landMap: build.surface.landMap,
        sites: build.regionSites,
        lanes: build.linkPaths,
        center: build.center,
        fieldRadius: build.terrainRadius,
        seed: derivedSeed(build.chapter.seed, "props"),
        waterCourses: build.waterCourses,
        templateOf: (modelPath) => build.world.context.assetLibrary.getTemplate(modelPath),
        placedPieces: build.sceneLayout.placedPieces,
    };
}

async function spawnTerrain(
    world: World,
    camera: Camera,
    chapter: ChapterResponse,
    manifest: IThemeConfig,
    positionsByRegionId: Map<string, Vector3Tuple>,
    signal: AbortSignal,
    reportStage: StageReporter
): Promise<IChapterGround> {
    const { plan } = chapter;
    const { centerX, centerZ } = plan.boundary;
    const features = resolveFeatures(plan.features, plan.boundary);
    const { regionFloors, edgeStrips } = buildRegionGeometry(
        chapter.regions,
        centerX,
        centerZ,
        chapter.bossRegionId
    );
    const { seed } = chapter;
    const openingNoise = new FractalNoise(derivedSeed(seed, "opening"));
    const terrainSeed = derivedSeed(seed, "terrain");
    const terrainBorder = new TerrainBorder(
        manifest.border,
        plan.boundary,
        terrainSeed,
        edgeStrips,
        openingNoise
    );
    const { openings: edgeOpenings } = terrainBorder;
    const linkPaths = buildLinkGeometry(
        chapter.links,
        chapter.regions,
        positionsByRegionId,
        centerX,
        centerZ,
        plannedClimbs(features)
    );
    const floorByRegionId = floorsByRegionId(chapter.regions, regionFloors);
    const bossAnchors: string[] = [];
    for (const { kind, anchorId } of features)
        if (FEATURE_CONTRACTS[kind].hostsBoss) bossAnchors.push(anchorId);
    const arenas = arenasOf(chapter, floorByRegionId, bossAnchors);

    const center: Vector3Tuple = [centerX, 0, centerZ];

    await reportStage(LOADING_TEXT.stages.terrain);
    const { lookTier } = worldTierOf(store.getState().settings.values);
    const reliefFreeHeightField = new TerrainHeightField(
        regionFloors,
        linkPaths,
        [],
        null,
        manifest,
        terrainBorder,
        terrainSeed,
        lookTier
    );
    const waterCourses = plotWaterCourses(
        regionFloors,
        linkPaths,
        reliefFreeHeightField,
        derivedSeed(seed, "waterCourses"),
        plannedWaterOf(features, chapter.regions)
    );
    const { outerReach } = reliefFreeHeightField;
    const terrainRadius = terrainRadiusOf(plan.boundary, outerReach);
    const cellSize = LandMap.cellSizeFor(terrainRadius);
    const stamps = planTraversalCuts(linkPaths, cellSize, reliefFreeHeightField);
    const rules = buildFeatureRules(stamps, {
        cellSize,
        seed: derivedSeed(seed, "rules"),
    });
    const openings = entranceOpeningsOf(features, linkPaths);
    const heightField =
        waterCourses.length > 0 || stamps.length > 0
            ? new TerrainHeightField(
                  regionFloors,
                  linkPaths,
                  rules,
                  waterCourses,
                  manifest,
                  terrainBorder,
                  terrainSeed,
                  lookTier
              )
            : reliefFreeHeightField;
    const elevationAt = (localX: number, localZ: number) => heightField.elevationAt(localX, localZ);
    const footprintDistanceAt = (localX: number, localZ: number) =>
        heightField.footprintDistanceAt(localX, localZ);
    settleKillRims(rules, elevationAt, cellSize);
    for (const opening of edgeOpenings)
        opening.settleRim(elevationAt, footprintDistanceAt, cellSize);
    const landMap = await runSliced(
        LandMap.build(heightField, terrainRadius),
        WORLD_BUILD.sliceMs,
        signal
    );
    const bands = new BlockerPlanner(
        chapter.regions.map(({ regionId }) => regionId),
        regionFloors,
        linkPaths,
        landMap,
        edgeOpenings,
        terrainRadius
    ).bandsOf(features);
    landMap.describeZones(manifest.zones, regionFloors, derivedSeed(seed, "zones"));
    const { scenes, concepts } = await manifest.recipes();
    const templates = sceneTemplateSource(world.context.assetLibrary);
    const sizeOf = recipeSizeCache(templates);
    const openRoomByRegionId = openRoomsOf(features);
    const sceneLayout = await runSliced(
        layOutScenes({
            chapter,
            scenes,
            modelCosts: sceneModelCosts(world.context.assetLibrary),
            regionConcepts: assignRegionConcepts(chapter, concepts, derivedSeed(seed, "concepts"), {
                floorByRegionId,
                openRoomByRegionId,
                reachOf: (recipe) => sizeOf(recipe).reach,
            }),
            regionFloors,
            floorByRegionId,
            linkPaths,
            openings,
            openRoomByRegionId,
            arenas,
            bands,
            rules,
            edgeOpenings,
            landform: manifest.landform,
            landMap,
            waterCourses,
            spawnPoints: spawnAndBossPoints(chapter, positionsByRegionId, centerX, centerZ),
            templates,
            sizeOf,
            seed: derivedSeed(seed, "scenes"),
        }),
        WORLD_BUILD.sliceMs,
        signal
    );
    const laneReachabilities = await runSliced(
        proveLanesSettlingRocks(
            landMap,
            sceneLayout,
            rules,
            traversalLanesOf(features, linkPaths, landMap.cellSize)
        ),
        WORLD_BUILD.sliceMs,
        signal
    );
    await reportStage(LOADING_TEXT.stages.soil);
    const { surface, terrainMesh } = await spawnGroundSurface(
        world,
        center,
        manifest,
        landMap,
        seed,
        reportStage,
        signal
    );
    world.addEntity(new TerrainBounds(world.context, center, landMap, edgeOpenings));
    const build: IWorldBuild = {
        world,
        camera,
        chapter,
        manifest,
        center,
        terrainRadius,
        signal,
        regionSites: regionFloors,
        linkPaths,
        surface,
        waterCourses,
        waterSurface: null,
        canopyCrowns: [],
        propScatter: null,
        sceneLayout,
        staticPool: new InstancePool(
            "static",
            camera,
            world.context.renderer,
            world.context.materialLibrary
        ),
    };
    world.addEntity(build.staticPool);

    for (const layer of WORLD_LAYERS) {
        if (layer.isPresent && !layer.isPresent(build)) continue;
        if (layer.stage) await reportStage(layer.stage);
        await layer.build(build);
    }
    if (DEV_OVERRIDES_ENABLED)
        for (const overrun of lookBudgetOverruns(sceneLayout.lookCosts)) console.warn(overrun);
    const solidTops = await runSliced(
        solidTopsOf(landMap, sceneLayout.colliders),
        WORLD_BUILD.sliceMs,
        signal
    );
    const checks = DEV_OVERRIDES_ENABLED
        ? [
              ...(await runSliced(
                  checkFeatures({
                      features,
                      waterCourses,
                      landMap,
                      sceneLayout,
                      arenas,
                      routeSamples: routeSamplesOf(features, linkPaths),
                      laneReachabilities,
                      solidTops,
                      linkById: new Map(linkPaths.map((path) => [linkIdOf(path), path])),
                      openRooms: openRoomByRegionId,
                  }),
                  WORLD_BUILD.sliceMs,
                  signal
              )),
              ...checkEdgeOpenings(edgeOpenings, sceneLayout),
          ]
        : [];
    const landmark = sceneLayout.markers.find(
        ({ kind, regionId }) => kind === "landmark" && regionId === chapter.bossRegionId
    );
    if (landmark)
        sceneLayout.effectAnchors.push(
            ...beaconAnchorsOf(
                manifest.beacon,
                landmark,
                features.flatMap(({ kind, anchorId }) => {
                    const circle =
                        FEATURE_CONTRACTS[kind].sight === "seen"
                            ? openCircleOf(anchorId, sceneLayout, openRoomByRegionId)
                            : undefined;
                    return circle ? [circle] : [];
                }),
                landMap,
                solidTops
            )
        );

    return {
        center,
        landMap,
        waterCourses,
        waterSurface: build.waterSurface,
        canopyCrowns: build.canopyCrowns,
        groundHeightAt: (worldX, worldZ) =>
            landMap.surfaceElevationAt(worldX - centerX, worldZ - centerZ),
        isEnemySpotOpen: (worldX, worldZ, occupant) =>
            landMap.isEnemySpotOpen(worldX - centerX, worldZ - centerZ, occupant),
        sceneLayout,
        terrainMesh,
        stamps,
        rules,
        edgeOpenings,
        linkPaths,
        laneReachabilities: [...laneReachabilities.values()],
        checks,
        arenas,
        bands,
    };
}

async function spawnGroundSurface(
    world: World,
    center: Vector3Tuple,
    manifest: IThemeConfig,
    landMap: LandMap,
    seed: number,
    reportStage: StageReporter,
    signal: AbortSignal
): Promise<{ surface: IGroundSurface; terrainMesh: Mesh }> {
    const materials = deriveGroundMaterials(world.context.environment.terrain);
    const fieldTexture = landMap.createShaderTexture();
    const pitTexture = createPitTexture(landMap);
    let groundSplat: IGroundSurface["groundSplat"] | undefined;
    let groundDetail: IGroundSurface["groundDetail"] | undefined;
    let surface: IGroundSurface;
    let terrainEntity: TerrainSurface;
    try {
        groundSplat = buildGroundSplatTexture(derivedSeed(seed, "groundSplat"));
        groundDetail = buildGroundDetailTexture(derivedSeed(seed, "groundDetail"));
        await reportStage(LOADING_TEXT.stages.ground);
        surface = {
            landMap,
            fieldTexture,
            pitTexture,
            groundSplat,
            groundDetail,
            materials,
            coverFloor: {
                coverMap: { value: null },
                meadow: meadowUniforms(world.context.environment.terrain.grassColor),
            },
        };
        await world.context.assetLibrary.useLookTier(
            world.context.renderer,
            worldTierOf(store.getState().settings.values).lookTier
        );
        terrainEntity = new TerrainSurface(world.context, center, surface, manifest.groundCover);
    } catch (error) {
        fieldTexture.dispose();
        pitTexture.dispose();
        groundSplat?.dispose();
        groundDetail?.dispose();
        throw error;
    }
    world.addEntity(terrainEntity);
    await yieldToEventLoop(signal);
    await runSliced(terrainEntity.attachColliders(), WORLD_BUILD.sliceMs, signal);
    return { surface, terrainMesh: terrainEntity.sceneObject };
}

function* entriesOf<T>(groups: readonly (readonly T[])[]): Generator<T> {
    for (const group of groups) yield* group;
}

function* buildPropChunks(
    world: World,
    camera: Camera,
    propChunks: IPropGroup[][],
    pool: InstancePool
): Generator<void> {
    for (const bucket of propChunks) {
        const chunk = new PropChunk(world.context, camera, bucket, pool);
        world.addEntity(chunk);
        yield* chunk.attachColliders();
        yield;
    }
}

function spawnPlayer(world: World, camera: Camera, spawn: ISpawnInput): Player | null {
    const placement = spawnPlacementOf(spawn);
    const { chapterGround, chapterCrossings } = spawn;
    if (!placement) return null;

    const player = new Player(
        world.context,
        camera,
        [
            placement.x,
            chapterGround.groundHeightAt(placement.x, placement.z) + SPAWNING.playerSpawnHeight,
            placement.z,
        ],
        placement.yaw,
        chapterCrossings
    );

    world.addEntity(player);

    return player;
}

function spawnPlacementOf({
    chapter,
    positionsByRegionId,
    chapterGround,
    restingShrineId,
}: ISpawnInput): ISpawnPlacement | null {
    const shrine =
        restingShrineId !== null &&
        chapterGround.sceneLayout.markers.find(
            (marker) => marker.kind === "shrine" && shrineIdOf(marker) === restingShrineId
        );
    if (shrine) {
        const [x, , z] = worldPointOf(shrine, chapterGround.center);
        return { x, z, yaw: shrine.yaw };
    }

    const position = positionsByRegionId.get(chapter.spawnRegionId);
    if (!position) return null;
    const towardLinked = directionToLinkedRegion(
        chapter,
        groundPositionOf(positionsByRegionId),
        chapter.spawnRegionId
    );
    return {
        x: position[0],
        z: position[2],
        yaw: towardLinked ? yawFromDirection(...towardLinked) : 0,
    };
}

function appendFallsAnchors(anchors: IEffectAnchor[], courses: readonly IWaterCourse[]): void {
    for (const { points, falls } of courses)
        for (const index of falls) {
            const point = points[Math.min(index + 1, points.length - 1)];
            if (point)
                for (const effect of FALLS_EFFECTS)
                    anchors.push({
                        effect,
                        localX: point.x,
                        elevation: point.waterlineElevation,
                        localZ: point.z,
                    });
        }
}

function appendTreeRoosts(
    anchors: IEffectAnchor[],
    crowns: readonly ICanopyCrown[],
    [originX, , originZ]: Vector3Tuple
): void {
    const perchable = crowns.filter(({ seats }) => seats.length > 0);
    const cell = metresToUnits(PERCH_SEATS.cellMetres);
    const reachSquared = new Float64Array(perchable.length);
    for (let index = 0; index < perchable.length; index++) {
        const { seats, scale } = perchable[index];
        const reach = seatReachOf(seats) * scale + Math.SQRT2 * cell;
        reachSquared[index] = reach * reach;
    }
    const wanted = CONTINUOUS_MOTION.flock.treeRoosts;
    const stride = Math.max(1, Math.ceil(perchable.length / wanted));
    const scaling = new Vector3();
    const matrix = new Matrix4();
    let roosts = 0;
    for (let offset = 0; offset < stride && roosts < wanted; offset += 1)
        for (let index = offset; index < perchable.length && roosts < wanted; index += stride) {
            const crown = perchable[index];
            const {
                base: [x, y, z],
                yaw,
                scale,
                seats,
            } = crown;
            matrix
                .makeRotationY(yaw)
                .scale(scaling.setScalar(scale))
                .setPosition(x - originX, y, z - originZ);
            const points = perchPointsOf(seats, matrix, null);
            if (
                points.some(({ localX, elevation, localZ }) =>
                    isUnderCrown(
                        perchable,
                        reachSquared,
                        cell,
                        crown,
                        localX + originX,
                        elevation,
                        localZ + originZ
                    )
                )
            )
                continue;
            for (const effect of PERCHED_EFFECTS)
                anchors.push({ ...points[0], effect, seats: points });
            roosts += 1;
        }
}

function seatReachOf(seats: Float32Array): number {
    const cached = seatReachBySeats.get(seats);
    if (cached !== undefined) return cached;
    let reach = 0;
    for (let slot = 0; slot < seats.length; slot += PERCH_SEATS.stride)
        reach = Math.max(reach, Math.hypot(seats[slot], seats[slot + 2]));
    seatReachBySeats.set(seats, reach);
    return reach;
}

function isUnderCrown(
    crowns: readonly ICanopyCrown[],
    reachSquared: Float64Array,
    cell: number,
    own: ICanopyCrown,
    x: number,
    y: number,
    z: number
): boolean {
    const { stride } = PERCH_SEATS;
    for (let index = 0; index < crowns.length; index += 1) {
        const crown = crowns[index];
        if (crown === own) continue;
        const { base, seats, scale, yaw } = crown;
        const gapX = x - base[0];
        const gapZ = z - base[2];
        if (gapX * gapX + gapZ * gapZ > reachSquared[index]) continue;
        const sin = Math.sin(yaw);
        const cos = Math.cos(yaw);
        const localX = (cos * gapX - sin * gapZ) / scale;
        const localZ = (sin * gapX + cos * gapZ) / scale;
        const localCell = cell / scale;
        for (let slot = 0; slot < seats.length; slot += stride)
            if (
                Math.abs(seats[slot] - localX) <= localCell &&
                Math.abs(seats[slot + 2] - localZ) <= localCell &&
                base[1] + seats[slot + 1] * scale > y
            )
                return true;
    }
    return false;
}

function beaconAnchorsOf(
    effect: AnchoredEffectId,
    { localX, localZ }: ILocalPoint,
    viewpoints: readonly IOpenArea[],
    landMap: LandMap,
    solidTops: Float32Array
): IEffectAnchor[] {
    const base = landMap.surfaceElevationAt(localX, localZ);
    let top = base;
    for (const { x, z } of viewpoints) {
        const eye = landMap.surfaceElevationAt(x, z) + SIGHT_EYES.seen;
        const distance = Math.hypot(localX - x, localZ - z);
        const reach = Math.min(distance, CAMERA.far) / distance;
        const horizon = landMap.steepestRise(
            x,
            z,
            eye,
            lerp(x, localX, reach),
            lerp(z, localZ, reach),
            solidTops
        );
        if (horizon > VIEWABLE_RISE_LIMIT) continue;
        top = Math.max(top, eye + (horizon + CONTINUOUS_MOTION.farPullRiseSlope) * distance);
    }
    const layer = metresToUnits(EFFECTS[effect].extentMetres[1]);
    return Array.from({ length: Math.max(1, Math.ceil((top - base) / layer)) }, (_, index) => ({
        effect,
        localX,
        elevation: base + layer * (index + 0.5),
        localZ,
    }));
}

function appendChasmAnchors(
    anchors: IEffectAnchor[],
    edgeOpenings: readonly EdgeOpening[],
    [, originY]: Vector3Tuple
): void {
    for (const effect of CHASM_EFFECTS) {
        const [tileWidth, layerHeight, tileDepth] = EFFECTS[effect].extentMetres.map(metresToUnits);
        for (const { frame, rim, dropHeight } of edgeOpenings) {
            const acrossTiles = Math.max(1, Math.round((frame.halfWidth * 2) / tileWidth));
            const alongTiles = Math.max(1, Math.round((frame.halfDepth * 2) / tileDepth));
            const elevation = originY + rim - dropHeight / 2 + PLAYER.height - layerHeight / 2;
            for (let row = 0; row < alongTiles; row += 1) {
                const along = lerp(-frame.halfDepth, frame.halfDepth, (row + 0.5) / alongTiles);
                for (let column = 0; column < acrossTiles; column += 1) {
                    const across = lerp(
                        -frame.halfWidth,
                        frame.halfWidth,
                        (column + 0.5) / acrossTiles
                    );
                    anchors.push({
                        effect,
                        localX: frame.centerX + across * frame.cosine + along * frame.sine,
                        elevation,
                        localZ: frame.centerZ - across * frame.sine + along * frame.cosine,
                    });
                }
            }
        }
    }
}

function campSitesOf({ sceneLayout, center }: IChapterGround): ICampSite[] {
    const sites = new Map<number, ICampSite>();

    for (const marker of sceneLayout.markers) {
        if (!ENEMY_MARKERS.includes(marker.kind) || marker.regionId === null) continue;
        const scene = sceneLayout.scenes[marker.sceneIndex];

        let site = sites.get(marker.sceneIndex);
        if (!site) {
            site = {
                regionId: marker.regionId,
                centre: [center[0] + scene.x, center[2] + scene.z],
                spots: [],
                holdsPost: marker.kind === "guardPost",
            };
            sites.set(marker.sceneIndex, site);
        }
        const [spotX, , spotZ] = worldPointOf(marker, center);
        site.spots.push([spotX, spotZ]);
    }

    return [...sites.values()];
}

function spawnInteractables(
    world: World,
    chapter: ChapterResponse,
    { sceneLayout, center }: IChapterGround,
    add: (interactable: Interactable) => void
): void {
    const markersByKind = new Map<ISceneMarker["kind"], ISceneMarker[]>();
    for (const marker of sceneLayout.markers) {
        if (!INTERACTABLE_MARKERS[marker.kind]) continue;
        const markers = markersByKind.get(marker.kind);
        if (markers) markers.push(marker);
        else markersByKind.set(marker.kind, [marker]);
    }
    for (const kind of keysOf(INTERACTABLE_MARKERS)) {
        const create = INTERACTABLE_MARKERS[kind];
        const markers = markersByKind.get(kind);
        if (!create || !markers) continue;
        markers.forEach((marker, index) => {
            const interactable = create({
                context: world.context,
                chapter,
                marker,
                center,
                index,
                count: markers.length,
            });
            if (interactable) add(interactable);
        });
    }
}

function spawnObstacles(
    world: World,
    { sceneLayout, center, landMap, groundHeightAt, rules }: IChapterGround,
    addInteractable: (interactable: Interactable) => void
): void {
    for (const marker of sceneLayout.markers) {
        const create = OBSTACLES[marker.kind];
        if (create)
            world.addEntity(
                create({
                    context: world.context,
                    marker,
                    markers: sceneLayout.markers,
                    detachedMeshes: sceneLayout.detachedMeshes.get(marker.sceneIndex) ?? [],
                    center,
                    cellSize: landMap.cellSize,
                    groundAt: groundHeightAt,
                    rules,
                    addInteractable,
                })
            );
    }
}

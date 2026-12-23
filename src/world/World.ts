import RAPIER from "@dimforge/rapier3d-compat";
import type { World as PhysicsWorld } from "@dimforge/rapier3d-compat";
import { Group } from "three";
import type { WebGLRenderer } from "three";
import { MaterialLibrary } from "@/world/assets/MaterialLibrary";
import type { WorldEnvironment } from "@/world/assets/MaterialLibrary";
import { AssetLibrary } from "@/world/assets/AssetLibrary";
import { EventEmitter } from "@/events/EventEmitter";
import type { GameEvents } from "@/events/EventEmitter";
import { CombatRegistry } from "@/systems/combat/CombatRegistry";
import { TimeDilation } from "@/systems/combat/TimeDilation";
import { ScreenFeedback } from "@/systems/effects/ScreenFeedback";
import { AttackCoordinator } from "@/systems/combat/AttackCoordinator";
import { ProjectileSystem } from "@/systems/combat/ProjectileSystem";
import { WorldEffects } from "@/systems/effects/Effects";
import type { IChapterModels, IWorldContext, IWorldEntity } from "@/types/world";
import type { IThemeEnvironment, IThemeConfig } from "@/types/themes";
import { WORLD } from "@/constants/world";
import { CREATURE_MODELS } from "@/constants/characters";
import { isSegmentBlocked } from "@/systems/physics/RapierWorld";
import { scatterModelsOf } from "@/world/props/PropField";
import { sceneModelsOf } from "@/world/composition/SceneLayout";
import { HazardZones } from "@/world/ChapterGeometry";
import { store } from "@/store/store";
import { worldTierOf } from "@/store/settingsSlice";
import { yieldToEventLoop } from "@/lib/helpers";

interface IEntityRegistration {
    readonly serial: number;
    readonly fixed: boolean;
    readonly afterPhysics: boolean;
    readonly animated: boolean;
    readonly cameraSynced: boolean;
}

interface IEntitySnapshot {
    serial: number;
    animated: IWorldEntity[];
    fixed: IWorldEntity[];
    afterPhysics: IWorldEntity[];
    cameraSynced: IWorldEntity[];
}

export class GameSession {
    readonly events: GameEvents = new EventEmitter();
    readonly worldEffects: WorldEffects;

    private constructor(
        readonly renderer: WebGLRenderer,
        readonly materialLibrary: MaterialLibrary,
        readonly assetLibrary: AssetLibrary
    ) {
        this.worldEffects = new WorldEffects(this.events, materialLibrary, renderer);
    }

    static async create(
        renderer: WebGLRenderer,
        chapterModels: Promise<IChapterModels>,
        signal: AbortSignal
    ): Promise<GameSession> {
        await yieldToEventLoop(signal);
        const materialLibrary = new MaterialLibrary();
        const [physics, assets] = await Promise.allSettled([
            RAPIER.init(),
            AssetLibrary.create(
                materialLibrary,
                renderer,
                worldTierOf(store.getState().settings.values).lookTier,
                chapterModels,
                signal
            ),
        ]);
        let session: GameSession | null = null;
        try {
            if (physics.status === "rejected") throw physics.reason;
            if (assets.status === "rejected") throw assets.reason;
            session = new GameSession(renderer, materialLibrary, assets.value);
            await session.worldEffects.grassTrail.warm();
            signal.throwIfAborted();
            return session;
        } catch (error) {
            if (session) session.dispose();
            else {
                if (assets.status === "fulfilled") assets.value.dispose();
                materialLibrary.dispose();
            }
            throw error;
        }
    }

    dispose(): void {
        this.worldEffects.dispose();
        this.assetLibrary.dispose();
        this.materialLibrary.dispose();
    }
}

export class World {
    private readonly physicsWorld: PhysicsWorld;
    private readonly sceneRoot = new Group();
    private readonly timeDilation = new TimeDilation();
    private readonly screenFeedback = new ScreenFeedback(
        store.getState().hud.frame.screen,
        this.timeDilation
    );
    private readonly attackCoordinator = new AttackCoordinator();
    private readonly projectiles: ProjectileSystem;
    private readonly projectileRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
    private readonly worldEnvironment: WorldEnvironment;
    private readonly worldContext: IWorldContext;
    private readonly entities = new Map<IWorldEntity, IEntityRegistration>();
    private registrationSerial = 0;
    private cachedSnapshot: IEntitySnapshot | null = null;
    private unsimulatedTime = 0;
    private isDisposed = false;

    private constructor(
        private readonly session: GameSession,
        environment: IThemeEnvironment
    ) {
        this.worldEnvironment = session.materialLibrary.worldEnvironment;
        this.physicsWorld = new RAPIER.World({ x: 0, y: WORLD.gravity, z: 0 });
        this.physicsWorld.timestep = WORLD.fixedTimestep;
        const combatRegistry = new CombatRegistry();
        this.projectiles = new ProjectileSystem(
            combatRegistry,
            session.events,
            session.materialLibrary,
            (from, to) => isSegmentBlocked(this.physicsWorld, this.projectileRay, from, to)
        );
        this.sceneRoot.add(this.projectiles.sceneObject);
        this.sceneRoot.add(session.worldEffects.sceneObject);

        this.worldContext = {
            renderer: session.renderer,
            physicsWorld: this.physicsWorld,
            sceneRoot: this.sceneRoot,
            assetLibrary: session.assetLibrary,
            materialLibrary: session.materialLibrary,
            combatRegistry,
            events: session.events,
            timeDilation: this.timeDilation,
            screenFeedback: this.screenFeedback,
            attackCoordinator: this.attackCoordinator,
            projectiles: this.projectiles,
            environment,
            worldEnvironment: this.worldEnvironment,
            hazards: new HazardZones(),
            effects: session.worldEffects,
        };
    }

    static async create(
        session: GameSession,
        manifest: IThemeConfig,
        signal: AbortSignal
    ): Promise<World> {
        await session.assetLibrary.prepare(await chapterModelsOf(manifest), signal);
        session.materialLibrary.applyEnvironment(
            manifest.environment,
            worldTierOf(store.getState().settings.values).specular
        );
        return new World(session, manifest.environment);
    }

    get root(): Group {
        return this.sceneRoot;
    }

    get context(): IWorldContext {
        return this.worldContext;
    }

    addEntity(entity: IWorldEntity): void {
        if (this.isDisposed) return;

        if (!this.entities.has(entity)) {
            this.entities.set(entity, {
                serial: ++this.registrationSerial,
                fixed: Boolean(entity.fixedUpdate),
                afterPhysics: Boolean(entity.afterPhysicsStep),
                animated: Boolean(entity.update),
                cameraSynced: Boolean(entity.syncToCamera),
            });
            this.cachedSnapshot = null;
        }
        if (entity.sceneObject.parent !== this.sceneRoot) this.sceneRoot.add(entity.sceneObject);
    }

    removeEntity(entity: IWorldEntity): void {
        if (this.isDisposed || !this.entities.delete(entity)) return;
        this.cachedSnapshot = null;
        this.sceneRoot.remove(entity.sceneObject);
        entity.dispose();
    }

    update(deltaSeconds: number): void {
        if (this.isDisposed) return;

        const fixedTimestep = WORLD.fixedTimestep;
        const maximumStepsPerFrame = WORLD.maximumStepsPerFrame;
        const realFrameDelta = Math.min(deltaSeconds, WORLD.maximumFrameDelta);
        const frameDelta = realFrameDelta * this.timeDilation.slowMotionTimeScale;
        this.timeDilation.tick(realFrameDelta);

        this.unsimulatedTime += frameDelta;

        let stepsTaken = 0;
        while (this.unsimulatedTime >= fixedTimestep && stepsTaken < maximumStepsPerFrame) {
            this.stepPhysics(fixedTimestep);
            if (this.isDisposed) return;
            this.unsimulatedTime -= fixedTimestep;
            stepsTaken += 1;
        }

        const isCatchingUp = stepsTaken === maximumStepsPerFrame;
        if (isCatchingUp) this.unsimulatedTime = 0;

        const interpolationAlpha = isCatchingUp ? 1 : this.unsimulatedTime / fixedTimestep;
        this.worldEnvironment.update(frameDelta);
        const updateSnapshot = this.currentSnapshot();
        for (const entity of updateSnapshot.animated) {
            if (this.isStillRegistered(updateSnapshot, entity))
                entity.update?.(frameDelta, interpolationAlpha);
        }
        this.syncToCamera();
        if (!this.isDisposed) {
            this.session.worldEffects.update(frameDelta);
            this.screenFeedback.update(realFrameDelta);
        }
    }

    prime(): void {
        this.physicsWorld.step();
        this.notifyAfterPhysicsStep();
        this.update(WORLD.fixedTimestep);
    }

    syncToCamera(): void {
        if (this.isDisposed) return;

        const syncSnapshot = this.currentSnapshot();
        for (const entity of syncSnapshot.cameraSynced) {
            if (this.isStillRegistered(syncSnapshot, entity)) entity.syncToCamera?.();
        }
    }

    dispose(): void {
        if (this.isDisposed) return;
        this.isDisposed = true;

        for (const entity of this.entities.keys()) entity.dispose();
        this.entities.clear();
        this.cachedSnapshot = null;
        this.session.worldEffects.useSurfaces(null);
        this.session.worldEffects.clear();
        this.screenFeedback.clear();
        this.projectiles.dispose();

        this.sceneRoot.clear();
        this.physicsWorld.free();
    }

    private stepPhysics(deltaSeconds: number): void {
        const snapshot = this.currentSnapshot();
        for (const entity of snapshot.fixed)
            if (this.isStillRegistered(snapshot, entity)) entity.fixedUpdate?.(deltaSeconds);
        if (this.isDisposed) return;
        this.attackCoordinator.tick(deltaSeconds);
        this.projectiles.tick(deltaSeconds);
        if (this.isDisposed) return;
        this.physicsWorld.step();
        this.notifyAfterPhysicsStep();
    }

    private notifyAfterPhysicsStep(): void {
        const snapshot = this.currentSnapshot();
        for (const entity of snapshot.afterPhysics) {
            if (this.isStillRegistered(snapshot, entity)) entity.afterPhysicsStep?.();
        }
    }

    private isStillRegistered(snapshot: IEntitySnapshot, entity: IWorldEntity): boolean {
        if (snapshot === this.cachedSnapshot) return true;
        const registration = this.entities.get(entity);
        return registration !== undefined && registration.serial <= snapshot.serial;
    }

    private currentSnapshot(): IEntitySnapshot {
        if (this.cachedSnapshot) return this.cachedSnapshot;
        const snapshot: IEntitySnapshot = {
            serial: this.registrationSerial,
            fixed: [],
            afterPhysics: [],
            animated: [],
            cameraSynced: [],
        };
        for (const [entity, registration] of this.entities) {
            if (registration.animated) snapshot.animated.push(entity);
            if (registration.fixed) snapshot.fixed.push(entity);
            if (registration.afterPhysics) snapshot.afterPhysics.push(entity);
            if (registration.cameraSynced) snapshot.cameraSynced.push(entity);
        }
        this.cachedSnapshot = snapshot;
        return snapshot;
    }
}

export async function chapterModelsOf(manifest: IThemeConfig): Promise<IChapterModels> {
    const props = new Set(scatterModelsOf(manifest));
    for (const path of manifest.extraPreloadModelPaths) props.add(path);
    for (const path of sceneModelsOf(await manifest.recipes())) props.add(path);
    return { props: [...props], creatures: Object.values(CREATURE_MODELS) };
}

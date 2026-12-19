import { Material, Mesh, Object3D, RepeatWrapping, LoaderUtils } from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { CompressedTexture, Texture, WebGLRenderer } from "three";
import type { MaterialLibrary } from "@/world/assets/MaterialLibrary";
import type {
    IChapterModels,
    IClipLibrary,
    IGltfResources,
    IKitModuleExtras,
    IKitSocket,
    IModelTemplate,
    LodChain,
    ISkinnedModel,
    KitModuleRole,
    ModelExtras,
    IModelEntry,
    GroundSurfaceId,
    LookTier,
} from "@/types/world";
import { PLAYER_ASSETS } from "@/constants/characters";
import { ERRORS, LOG_MESSAGES } from "@/constants/strings";
import {
    GROUND_SURFACE,
    GROUND_SURFACES,
    KIT_MODULE_ROLES,
    MODEL_MODULE_SEPARATOR,
    groundSurfaceFile,
    groundSurfaceSide,
    WORLD_BUILD,
} from "@/constants/world";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { TimeSlice, isRecord, keysOf, runSliced, yieldToEventLoop } from "@/lib/helpers";
import { releaseCpuCopyOnUpload } from "@/lib/meshes";
import { MODELS } from "@/constants/models";
import { LOD_DISTANCES } from "@/constants/placement";
import { StandInBaker } from "@/world/assets/StandInBaker";
import {
    measureHeight,
    prepareSkinnedModel,
    flattenForInstancing,
    toClipLibrary,
} from "@/world/assets/ModelPreparation";

const MODEL_ENTRIES: ReadonlyMap<string, IModelEntry> = new Map(Object.entries(MODELS));

const KIT_MODULE_ROLE_SET: ReadonlySet<unknown> = new Set(KIT_MODULE_ROLES);

const MODEL_LOAD_CONCURRENCY = 6;

const TRANSCODER_PATH = "/vendor/basis/";

let ktx2Loader: KTX2Loader | null = null;

let areMeshoptWorkersStarted = false;

interface ILoadedProp {
    modelPath: string;
    gltf: GLTF | null;
}

interface IEarlyLoads {
    props: Map<string, ILoadedProp>;
    creatures: Map<string, GLTF>;
}

interface IImageTexture {
    texture: Promise<CompressedTexture>;
    uses: number;
}

class ModelTextureLoader extends KTX2Loader {
    private readonly imageTextures = new Map<string, IImageTexture>();

    constructor(private readonly decoder: KTX2Loader) {
        super();
    }

    override load(
        url: string,
        onLoad: (texture: CompressedTexture) => void,
        _onProgress?: (event: ProgressEvent) => void,
        onError?: (error: unknown) => void
    ): void {
        let imageTexture = this.imageTextures.get(url);
        if (!imageTexture) {
            imageTexture = { texture: this.decode(url), uses: 0 };
            this.imageTextures.set(url, imageTexture);
        }
        imageTexture.texture.then(onLoad, onError);
    }

    hold(url: string): void {
        const imageTexture = this.imageTextures.get(url);
        if (imageTexture) imageTexture.uses += 1;
    }

    release(url: string): void {
        const imageTexture = this.imageTextures.get(url);
        if (imageTexture) imageTexture.uses -= 1;
    }

    sweep(): void {
        for (const [url, imageTexture] of this.imageTextures) {
            if (imageTexture.uses > 0) continue;
            this.imageTextures.delete(url);
            void imageTexture.texture.then(
                (texture) => texture.dispose(),
                () => undefined
            );
        }
    }

    private async decode(url: string): Promise<CompressedTexture> {
        try {
            const response = await fetch(url);
            if (!response.ok) throw new Error(ERRORS.assetNotLoaded("texture", url));
            const buffer = await response.arrayBuffer();
            const texture = await new Promise<CompressedTexture>((resolve, reject) =>
                this.decoder.parse(buffer, resolve, reject)
            );
            releaseCpuCopyOnUpload(texture);
            return texture;
        } catch (error) {
            this.imageTextures.delete(url);
            throw error;
        }
    }
}

class ModelLoader extends GLTFLoader {
    private static imageUrlsOf(modelPath: string, { images = [] }: IGltfResources): string[] {
        const base = LoaderUtils.extractUrlBase(modelPath);
        const urls = new Set<string>();
        for (const { uri } of images) if (uri) urls.add(LoaderUtils.resolveURL(uri, base));
        return [...urls];
    }

    private readonly textures: ModelTextureLoader;
    private readonly imageUrlsByFile = new Map<string, readonly string[]>();

    constructor(decoder: KTX2Loader) {
        super();
        this.textures = new ModelTextureLoader(decoder);
        this.setKTX2Loader(this.textures).setMeshoptDecoder(MeshoptDecoder);
    }

    holds(modelPath: string): boolean {
        return this.imageUrlsByFile.has(modelPath);
    }

    hold(modelPath: string, gltf: GLTF): void {
        if (this.imageUrlsByFile.has(modelPath)) return;
        const urls = ModelLoader.imageUrlsOf(modelPath, gltf.parser.json);
        this.imageUrlsByFile.set(modelPath, urls);
        for (const url of urls) this.textures.hold(url);
    }

    discard(modelPath: string, gltf: GLTF): void {
        if (this.holds(modelPath)) return;
        this.hold(modelPath, gltf);
        this.release(modelPath);
    }

    release(modelPath: string): void {
        for (const url of this.imageUrlsByFile.get(modelPath) ?? []) this.textures.release(url);
        this.imageUrlsByFile.delete(modelPath);
    }

    releaseAll(): void {
        for (const modelPath of this.imageUrlsByFile.keys()) this.release(modelPath);
        this.sweep();
    }

    sweep(): void {
        this.textures.sweep();
    }
}

export class AssetLibrary {
    static fileOf(modelKey: string): string {
        const separatorIndex = modelKey.indexOf(MODEL_MODULE_SEPARATOR);
        return separatorIndex < 0 ? modelKey : modelKey.slice(0, separatorIndex);
    }

    static entryOf(modelKey: string): IModelEntry | null {
        return MODEL_ENTRIES.get(AssetLibrary.fileOf(modelKey)) ?? null;
    }

    static chainKeysOf(modelKey: string): string[] {
        const keys = [modelKey];
        const lods = AssetLibrary.entryOf(modelKey)?.lods;
        if (lods?.length) {
            const suffix = modelKey.slice(AssetLibrary.fileOf(modelKey).length);
            for (const path of lods) keys.push(path + suffix);
        }
        return keys;
    }

    static withChainFiles(modelPaths: readonly string[]): string[] {
        const paths = new Set<string>();
        for (const modelPath of modelPaths) {
            paths.add(modelPath);
            for (const path of AssetLibrary.entryOf(modelPath)?.lods ?? []) paths.add(path);
        }
        return [...paths];
    }

    private static readonly isKitModuleRole = (value: unknown): value is KitModuleRole =>
        KIT_MODULE_ROLE_SET.has(value);

    private static readonly isKitSocket = (value: unknown): value is IKitSocket =>
        isRecord(value) &&
        typeof value.name === "string" &&
        Array.isArray(value.at) &&
        value.at.length === 3 &&
        value.at.every((coordinate) => typeof coordinate === "number");

    private static readExtras(userData: Record<string, unknown>): ModelExtras | null {
        const { role, wallRunnable, sockets, embedOnly, spanLowestShare } = userData;
        const knownSockets = Array.isArray(sockets) ? sockets.filter(AssetLibrary.isKitSocket) : [];
        if (AssetLibrary.isKitModuleRole(role) && typeof wallRunnable === "boolean")
            return typeof spanLowestShare === "number"
                ? { role, wallRunnable, sockets: knownSockets, spanLowestShare }
                : { role, wallRunnable, sockets: knownSockets };
        if (typeof embedOnly === "boolean") return { embedOnly, sockets: knownSockets };
        return null;
    }

    private static readModuleExtras(node: Object3D): IKitModuleExtras | null {
        const extras = AssetLibrary.readExtras(node.userData);
        return extras && "role" in extras ? extras : null;
    }

    private static async loadPropScene(
        loader: GLTFLoader,
        modelPath: string
    ): Promise<ILoadedProp> {
        try {
            return { modelPath, gltf: await loader.loadAsync(modelPath) };
        } catch {
            return { modelPath, gltf: null };
        }
    }

    private readonly templatesByKey = new Map<string, IModelTemplate>();
    private readonly chainsByKey = new Map<string, LodChain>();
    private readonly templateKeysByFile = new Map<string, readonly string[]>();
    private readonly skinnedModelsByPath = new Map<string, ISkinnedModel>();
    private lastPrepare: Promise<void> = Promise.resolve();
    private hasPrepared = false;

    private constructor(
        private readonly loader: ModelLoader,
        private readonly materialLibrary: MaterialLibrary,
        private readonly creatureClipLibraries: readonly IClipLibrary[],
        private readonly mannequinHeight: number,
        private readonly groundSurfaces: Map<GroundSurfaceId, Texture>,
        private lookTier: LookTier,
        private readonly earlyLoads: IEarlyLoads,
        private readonly standIns: StandInBaker
    ) {}

    private static async loadGroundSurface(
        renderer: WebGLRenderer,
        surfaceId: GroundSurfaceId,
        lookTier: LookTier
    ): Promise<Texture> {
        const texture = await sharedKtx2Loader(renderer).loadAsync(
            `${GROUND_SURFACE.folder}/${groundSurfaceFile(
                surfaceId,
                groundSurfaceSide(GROUND_SURFACES[surfaceId], lookTier)
            )}`
        );
        texture.wrapS = RepeatWrapping;
        texture.wrapT = RepeatWrapping;
        texture.anisotropy = Math.min(
            GROUND_SURFACE.maxAnisotropy,
            renderer.capabilities.getMaxAnisotropy()
        );
        return texture;
    }

    private static async loadGroundSurfaces(
        renderer: WebGLRenderer,
        lookTier: LookTier
    ): Promise<Map<GroundSurfaceId, Texture>> {
        const loaded = await Promise.all(
            keysOf(GROUND_SURFACES).map(async (surfaceId): Promise<[GroundSurfaceId, Texture]> => [
                surfaceId,
                await AssetLibrary.loadGroundSurface(renderer, surfaceId, lookTier),
            ])
        );
        return new Map(loaded);
    }

    private static async loadEarly(
        loader: GLTFLoader,
        chapterModels: Promise<IChapterModels>,
        earlyLoads: IEarlyLoads
    ): Promise<void> {
        try {
            const { props, creatures } = await chapterModels;
            await AssetLibrary.runBounded([
                ...[...new Set(props.map(AssetLibrary.fileOf))].map((modelPath) => async () => {
                    earlyLoads.props.set(
                        modelPath,
                        await AssetLibrary.loadPropScene(loader, modelPath)
                    );
                }),
                ...[...new Set(creatures)].map((modelPath) => async () => {
                    earlyLoads.creatures.set(modelPath, await loader.loadAsync(modelPath));
                }),
            ]);
        } catch {
            return;
        }
    }

    async useLookTier(renderer: WebGLRenderer, lookTier: LookTier): Promise<void> {
        if (lookTier === this.lookTier) return;
        for (const surfaceId of keysOf(GROUND_SURFACES)) {
            const row = GROUND_SURFACES[surfaceId];
            if (groundSurfaceSide(row, lookTier) === groundSurfaceSide(row, this.lookTier))
                continue;
            const replaced = this.groundSurfaces.get(surfaceId);
            this.groundSurfaces.set(
                surfaceId,
                await AssetLibrary.loadGroundSurface(renderer, surfaceId, lookTier)
            );
            replaced?.dispose();
        }
        this.lookTier = lookTier;
    }

    static async create(
        materialLibrary: MaterialLibrary,
        renderer: WebGLRenderer,
        lookTier: LookTier,
        chapterModels: Promise<IChapterModels>,
        signal: AbortSignal
    ): Promise<AssetLibrary> {
        const loader = createGltfLoader(renderer);
        const earlyLoads: IEarlyLoads = { props: new Map(), creatures: new Map() };
        const [characterModel, clipFiles, groundSurfaces] = await Promise.all([
            loader.loadAsync(PLAYER_ASSETS.modelPath),
            Promise.all(PLAYER_ASSETS.clipLibraryPaths.map((path) => loader.loadAsync(path))),
            AssetLibrary.loadGroundSurfaces(renderer, lookTier),
            AssetLibrary.loadEarly(loader, chapterModels, earlyLoads),
        ]);
        let mannequinHeight = 0;
        for (const clipFile of clipFiles) {
            const height = measureHeight(clipFile.scene);
            if (height > 0) {
                mannequinHeight = height;
                break;
            }
        }
        const clipLibraries = clipFiles.map(toClipLibrary);
        const library = new AssetLibrary(
            loader,
            materialLibrary,
            [toClipLibrary(characterModel), ...clipLibraries],
            mannequinHeight,
            groundSurfaces,
            lookTier,
            earlyLoads,
            new StandInBaker(renderer, materialLibrary)
        );

        library.loader.hold(PLAYER_ASSETS.modelPath, characterModel);
        for (const [index, clipPath] of PLAYER_ASSETS.clipLibraryPaths.entries())
            library.loader.hold(clipPath, clipFiles[index]);
        try {
            await yieldToEventLoop(signal);
            library.skinnedModelsByPath.set(
                PLAYER_ASSETS.modelPath,
                await runSliced(
                    prepareSkinnedModel(characterModel, clipLibraries, materialLibrary),
                    WORLD_BUILD.sliceMs,
                    signal
                )
            );
        } catch (error) {
            library.dispose();
            throw error;
        }
        return library;
    }

    prepare({ props, creatures }: IChapterModels, signal: AbortSignal): Promise<void> {
        const requestedProps = [...props];
        const requestedCreatures = [...creatures];
        const preparation = this.lastPrepare
            .then(() => this.prepareChapter(requestedProps, requestedCreatures, signal))
            .finally(() => {
                this.discardEarlyLoads();
                this.loader.sweep();
            });
        this.lastPrepare = preparation.catch(() => undefined);
        return preparation;
    }

    private async prepareChapter(
        props: readonly string[],
        creatures: readonly string[],
        signal: AbortSignal
    ): Promise<void> {
        signal.throwIfAborted();
        const propFiles = new Set<string>();
        for (const key of props) propFiles.add(AssetLibrary.fileOf(key));
        const creatureFiles = new Set(creatures);
        const removed = this.releaseUnlisted(propFiles, creatureFiles);

        const missingProps: string[] = [];
        for (const path of propFiles)
            if (!this.templateKeysByFile.has(path)) missingProps.push(path);
        const missingCreatures: string[] = [];
        for (const path of creatureFiles)
            if (!this.skinnedModelsByPath.has(path)) missingCreatures.push(path);
        if (
            this.hasPrepared &&
            !removed &&
            missingProps.length === 0 &&
            missingCreatures.length === 0
        )
            return;

        const loadedProps = new Array<ILoadedProp>(missingProps.length);
        const loadedCreatures = new Array<GLTF>(missingCreatures.length);
        const loadedFiles: [string, GLTF][] = [];
        const tasks: (() => Promise<void>)[] = [
            ...missingProps.map((modelPath, index) => async () => {
                const loaded =
                    AssetLibrary.takeEarly(this.earlyLoads.props, modelPath) ??
                    (await AssetLibrary.loadPropScene(this.loader, modelPath));
                loadedProps[index] = loaded;
                if (loaded.gltf) loadedFiles.push([modelPath, loaded.gltf]);
            }),
            ...missingCreatures.map((modelPath, index) => async () => {
                const gltf =
                    AssetLibrary.takeEarly(this.earlyLoads.creatures, modelPath) ??
                    (await this.loader.loadAsync(modelPath));
                loadedCreatures[index] = gltf;
                loadedFiles.push([modelPath, gltf]);
            }),
        ];
        try {
            await AssetLibrary.runBounded(tasks);
            signal.throwIfAborted();
            await this.addPropTemplates(loadedProps, signal);
            for (const [index, modelPath] of missingCreatures.entries()) {
                const gltf = loadedCreatures[index];
                this.skinnedModelsByPath.set(
                    modelPath,
                    await runSliced(
                        prepareSkinnedModel(
                            gltf,
                            this.creatureClipLibraries,
                            this.materialLibrary,
                            true,
                            this.mannequinHeight
                        ),
                        WORLD_BUILD.sliceMs,
                        signal
                    )
                );
                this.loader.hold(modelPath, gltf);
            }
        } catch (error) {
            for (const [modelPath, gltf] of loadedFiles) this.loader.discard(modelPath, gltf);
            throw error;
        }

        this.materialLibrary.disposeUnused(this.materialsInUse());
        this.hasPrepared = true;
    }

    private static async runBounded(tasks: readonly (() => Promise<void>)[]): Promise<void> {
        let nextTaskIndex = 0;
        let failed = false;
        const worker = async (): Promise<void> => {
            while (!failed) {
                const index = nextTaskIndex++;
                if (index >= tasks.length) return;
                try {
                    await tasks[index]();
                } catch (error) {
                    failed = true;
                    throw error;
                }
            }
        };
        const results = await Promise.allSettled(
            Array.from({ length: Math.min(MODEL_LOAD_CONCURRENCY, tasks.length) }, worker)
        );
        for (const result of results) if (result.status === "rejected") throw result.reason;
    }

    getGroundSurface(surfaceId: GroundSurfaceId): Texture {
        const texture = this.groundSurfaces.get(surfaceId);
        if (!texture) throw new Error(ERRORS.assetNotLoaded("ground surface", surfaceId));
        return texture;
    }

    getTemplate(modelKey: string): IModelTemplate | null {
        return this.templatesByKey.get(modelKey) ?? null;
    }

    chainOf(modelKey: string): LodChain {
        const cached = this.chainsByKey.get(modelKey);
        if (cached) return cached;
        const chain: IModelTemplate[] = [];
        for (const key of AssetLibrary.chainKeysOf(modelKey)) {
            const template = this.templatesByKey.get(key);
            if (!template) break;
            chain.push(template);
        }
        const entry = AssetLibrary.entryOf(modelKey);
        const standIn =
            entry?.lods && chain.length > 0 && this.standIns.standInOf(chain[0], entry.unitScale);
        if (standIn) {
            chain.length = Math.min(chain.length, LOD_DISTANCES.length);
            while (chain.length < LOD_DISTANCES.length) chain.push(chain[chain.length - 1]);
            chain.push(standIn);
        }
        this.chainsByKey.set(modelKey, chain);
        return chain;
    }

    getSkinnedModel(modelPath: string): ISkinnedModel | null {
        return this.skinnedModelsByPath.get(modelPath) ?? null;
    }

    dispose(): void {
        this.discardEarlyLoads();
        for (const template of this.templatesByKey.values()) disposeModelTemplate(template);
        for (const model of this.skinnedModelsByPath.values()) disposeSkinnedModel(model);
        this.standIns.dispose();

        for (const texture of this.groundSurfaces.values()) texture.dispose();

        this.loader.releaseAll();

        this.templatesByKey.clear();
        this.chainsByKey.clear();
        this.templateKeysByFile.clear();
        this.skinnedModelsByPath.clear();
    }

    private static takeEarly<Entry>(
        entries: Map<string, Entry>,
        modelPath: string
    ): Entry | undefined {
        const entry = entries.get(modelPath);
        entries.delete(modelPath);
        return entry;
    }

    private discardEarlyLoads(): void {
        for (const [path, { gltf }] of this.earlyLoads.props)
            if (gltf) this.loader.discard(path, gltf);
        for (const [path, gltf] of this.earlyLoads.creatures) this.loader.discard(path, gltf);
        this.earlyLoads.props.clear();
        this.earlyLoads.creatures.clear();
    }

    private releaseUnlisted(
        propFiles: ReadonlySet<string>,
        creatureFiles: ReadonlySet<string>
    ): boolean {
        let removed = false;
        for (const [modelPath, keys] of this.templateKeysByFile) {
            if (propFiles.has(modelPath)) continue;
            for (const key of keys) {
                const template = this.templatesByKey.get(key);
                if (template) {
                    this.standIns.release(template);
                    disposeModelTemplate(template);
                }
                this.templatesByKey.delete(key);
            }
            this.templateKeysByFile.delete(modelPath);
            this.loader.release(modelPath);
            removed = true;
        }
        if (removed) this.chainsByKey.clear();
        for (const [modelPath, model] of this.skinnedModelsByPath) {
            if (modelPath === PLAYER_ASSETS.modelPath || creatureFiles.has(modelPath)) continue;
            disposeSkinnedModel(model);
            this.skinnedModelsByPath.delete(modelPath);
            this.loader.release(modelPath);
            removed = true;
        }
        return removed;
    }

    private async addPropTemplates(
        loaded: readonly ILoadedProp[],
        signal: AbortSignal
    ): Promise<void> {
        const slice = new TimeSlice(WORLD_BUILD.sliceMs);
        const unavailablePaths: string[] = [];
        for (const { modelPath, gltf } of loaded) {
            if (!gltf) {
                unavailablePaths.push(modelPath);
                continue;
            }
            const templates = this.splitIntoTemplates(modelPath, gltf.scene);
            for (const [key, template] of templates) this.templatesByKey.set(key, template);
            this.chainsByKey.clear();
            this.templateKeysByFile.set(
                modelPath,
                templates.map(([key]) => key)
            );
            this.loader.hold(modelPath, gltf);
            if (slice.isDue) await slice.pause(signal);
        }
        if (unavailablePaths.length > 0)
            console.error(LOG_MESSAGES.propModelsFailed(unavailablePaths));
    }

    private splitIntoTemplates(modelPath: string, scene: Object3D): [string, IModelTemplate][] {
        const modules: { node: Object3D; extras: IKitModuleExtras }[] = [];
        for (const node of scene.children) {
            const extras = AssetLibrary.readModuleExtras(node);
            if (extras) modules.push({ node, extras });
        }
        if (modules.length > 0) {
            const entries: [string, IModelTemplate][] = [];
            for (const { node, extras } of modules)
                entries.push([
                    `${modelPath}${MODEL_MODULE_SEPARATOR}${node.name}`,
                    { ...flattenForInstancing(node, this.materialLibrary), extras },
                ]);
            return entries;
        }

        const [onlyNode] = scene.children;
        const pieceNode = scene.children.length === 1 && onlyNode ? onlyNode : scene;
        return [
            [
                modelPath,
                {
                    ...flattenForInstancing(scene, this.materialLibrary),
                    extras: AssetLibrary.readExtras(pieceNode.userData),
                },
            ],
        ];
    }

    private materialsInUse(): Set<Material> {
        const materials = new Set<Material>();
        const collect = (value: Material | Material[]) => {
            if (Array.isArray(value)) for (const item of value) materials.add(item);
            else materials.add(value);
        };
        for (const template of this.templatesByKey.values())
            for (const part of template.parts) collect(part.material);
        for (const model of this.skinnedModelsByPath.values())
            model.scene.traverse((object) => {
                if (object instanceof Mesh) collect(object.material);
            });
        return materials;
    }
}

export function disposeModelTemplate(template: IModelTemplate): void {
    for (const part of template.parts) part.geometry.dispose();
}

export function disposeSkinnedModel(model: ISkinnedModel): void {
    model.scene.traverse((object) => {
        if (object instanceof Mesh) object.geometry.dispose();
    });
}

function startMeshoptWorkers(): void {
    if (areMeshoptWorkersStarted) return;
    areMeshoptWorkersStarted = true;

    const { useWorkers: startWorkers } = MeshoptDecoder;
    startWorkers(Math.max(1, navigator.hardwareConcurrency - 1));
}

function sharedKtx2Loader(renderer: WebGLRenderer): KTX2Loader {
    if (!ktx2Loader) ktx2Loader = new KTX2Loader().setTranscoderPath(TRANSCODER_PATH);
    ktx2Loader.detectSupport(renderer);
    return ktx2Loader;
}

export function createGltfLoader(renderer: WebGLRenderer): ModelLoader {
    startMeshoptWorkers();
    return new ModelLoader(sharedKtx2Loader(renderer));
}

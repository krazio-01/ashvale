import {
    BatchedMesh,
    DepthTexture,
    DirectionalLight,
    InstancedMesh,
    Matrix4,
    Mesh,
    RedFormat,
    SkinnedMesh,
    UnsignedShortType,
    Vector3,
    WebGLRenderTarget,
} from "three";
import type { BufferGeometry, Frustum, Object3D, Scene, Vector3Tuple, WebGLRenderer } from "three";
import { LIGHT } from "@/constants/world";

const DEPTH_TYPE = UnsignedShortType;

const ATTACHED_BIND_MODE = "attached";

interface IStaticShadowCasters {
    readonly casters: Scene;
    readonly casterVersion: number;
    readonly tallestCaster: number;
    packCasters(frustum: Frustum): void;
}

type ShadowMapRender = WebGLRenderer["shadowMap"]["render"];

interface IDepthTarget {
    readonly target: WebGLRenderTarget;
    readonly depth: DepthTexture;
}

interface IFramebufferProperties {
    readonly __webglFramebuffer: WebGLFramebuffer;
}

interface IDirtyRect {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

class TexelReach {
    minX = Infinity;
    minY = Infinity;
    maxX = -Infinity;
    maxY = -Infinity;

    reset(): void {
        this.minX = Infinity;
        this.minY = Infinity;
        this.maxX = -Infinity;
        this.maxY = -Infinity;
    }

    include(x: number, y: number, radiusX: number, radiusY: number): void {
        this.minX = Math.min(this.minX, x - radiusX);
        this.maxX = Math.max(this.maxX, x + radiusX);
        this.minY = Math.min(this.minY, y - radiusY);
        this.maxY = Math.max(this.maxY, y + radiusY);
    }
}

export class ShadowGeometrySwaps {
    private static readonly byRenderer = new WeakMap<WebGLRenderer, ShadowGeometrySwaps>();

    static of(renderer: WebGLRenderer): ShadowGeometrySwaps {
        let swaps = ShadowGeometrySwaps.byRenderer.get(renderer);
        if (!swaps) {
            swaps = new ShadowGeometrySwaps();
            ShadowGeometrySwaps.byRenderer.set(renderer, swaps);
        }
        return swaps;
    }

    private readonly meshes: Mesh[] = [];
    private readonly shadowGeometries: BufferGeometry[] = [];
    private readonly drawnGeometries: BufferGeometry[] = [];

    add(mesh: Mesh, shadowGeometry: BufferGeometry): void {
        this.meshes.push(mesh);
        this.shadowGeometries.push(shadowGeometry);
        this.drawnGeometries.push(mesh.geometry);
    }

    remove(mesh: Mesh): void {
        const index = this.meshes.indexOf(mesh);
        if (index < 0) return;
        const last = this.meshes.length - 1;
        this.meshes[index] = this.meshes[last];
        this.shadowGeometries[index] = this.shadowGeometries[last];
        this.drawnGeometries[index] = this.drawnGeometries[last];
        this.meshes.length = last;
        this.shadowGeometries.length = last;
        this.drawnGeometries.length = last;
    }

    apply(): void {
        const { meshes, shadowGeometries, drawnGeometries } = this;
        for (let index = 0; index < meshes.length; index += 1) {
            drawnGeometries[index] = meshes[index].geometry;
            meshes[index].geometry = shadowGeometries[index];
        }
    }

    restore(): void {
        const { meshes, drawnGeometries } = this;
        for (let index = 0; index < meshes.length; index += 1)
            meshes[index].geometry = drawnGeometries[index];
    }
}

export class ShadowLight extends DirectionalLight {
    private static readonly scratchPoint = new Vector3();
    private static readonly scratchLocal = new Vector3();
    private static readonly scratchReach = new TexelReach();

    private staticCasters: IStaticShadowCasters | null = null;
    private cached: IDepthTarget | null = null;
    private cachedVersion = Number.NaN;
    private readonly cachedView = new Matrix4();
    private readonly cachedProjection = new Matrix4();
    private isRefreshing = false;
    private trustedMap: WebGLRenderTarget | null = null;
    private restoredMap: WebGLRenderTarget | null = null;
    private readonly dirtyRects: IDirtyRect[] = [];
    private dirtyCount = 0;
    private dirtyArea = 0;
    private lastBoundedObject: Object3D | null = null;
    private isWholeMapDirty = false;
    private mapWidth = 0;
    private mapHeight = 0;
    private readonly lightViewProjection = new Matrix4();
    private readonly boneReachByGeometry = new WeakMap<BufferGeometry, Float32Array>();
    private readonly liveClear: WebGLRenderer["clear"];
    private readonly liveDraw: WebGLRenderer["renderBufferDirect"];
    private originalRender: ShadowMapRender | null = null;

    static findIn(object: Object3D): ShadowLight | null {
        let root = object;
        while (root.parent) root = root.parent;
        return ShadowLight.searchFrom(root);
    }

    private static searchFrom(node: Object3D): ShadowLight | null {
        if (node instanceof ShadowLight) return node;
        for (const child of node.children) {
            const found = ShadowLight.searchFrom(child);
            if (found) return found;
        }
        return null;
    }

    constructor(private readonly renderer: WebGLRenderer) {
        super();
        const { shadow } = this;
        const updateLiveMatrices = shadow.updateMatrices.bind(shadow);
        shadow.updateMatrices = (light) => {
            updateLiveMatrices(light);
            if (!this.isRefreshing) this.drawStaticCasters();
        };

        const clear = renderer.clear.bind(renderer);
        const drawBuffer = renderer.renderBufferDirect.bind(renderer);
        this.liveClear = (color, depth, stencil) => {
            if (this.isRefreshing) clear(color, depth, stencil);
        };
        this.liveDraw = (camera, scene, geometry, material, object, group) => {
            if (!this.isRefreshing && object !== this.lastBoundedObject) {
                this.lastBoundedObject = object;
                this.addDirtyBounds(object);
            }
            drawBuffer(camera, scene, geometry, material, object, group);
        };
    }

    get tallestCaster(): number {
        return this.staticCasters?.tallestCaster ?? 0;
    }

    fitDepth(sunDirection: Vector3Tuple, reach: number): number {
        const sunHeight = sunDirection[1];
        const sunGround = Math.hypot(sunDirection[0], sunDirection[2]);
        const tallest = this.tallestCaster;
        const distance = reach * sunGround + tallest / sunHeight;
        const far = distance + reach * sunGround + tallest;
        const { camera } = this.shadow;
        if (camera.far !== far) {
            camera.far = far;
            camera.updateProjectionMatrix();
        }
        return distance;
    }

    bindShadowMap(): void {
        const { shadowMap } = this.renderer;
        this.originalRender = shadowMap.render;
        shadowMap.render = this.renderWithCache(this.originalRender.bind(shadowMap));
    }

    setStaticCasters(staticCasters: IStaticShadowCasters): void {
        this.staticCasters = staticCasters;
        this.cachedVersion = Number.NaN;
    }

    clearStaticCasters(staticCasters: IStaticShadowCasters): void {
        if (this.staticCasters !== staticCasters) return;
        this.staticCasters = null;
        this.releaseCache();
    }

    override dispose(): void {
        super.dispose();
        if (this.originalRender) {
            this.renderer.shadowMap.render = this.originalRender;
            this.originalRender = null;
        }
        this.shadow.map = null;
        this.releaseCache();
    }

    private renderWithCache(nativeRender: ShadowMapRender): ShadowMapRender {
        const { renderer } = this;
        const swaps = ShadowGeometrySwaps.of(renderer);
        return (lights, scene, camera) => {
            if (this.isRefreshing) {
                nativeRender(lights, scene, camera);
                return;
            }
            swaps.apply();
            try {
                if (!this.staticCasters) {
                    this.trustedMap = null;
                    nativeRender(lights, scene, camera);
                    return;
                }
                this.restoredMap = null;
                const { clear: nativeClear, renderBufferDirect: nativeDraw } = renderer;
                renderer.clear = this.liveClear;
                renderer.renderBufferDirect = this.liveDraw;
                try {
                    nativeRender(lights, scene, camera);
                } finally {
                    renderer.clear = nativeClear;
                    renderer.renderBufferDirect = nativeDraw;
                }
                if (this.restoredMap) this.trustedMap = this.restoredMap;
            } finally {
                swaps.restore();
            }
        };
    }

    private drawStaticCasters(): void {
        const { staticCasters, shadow } = this;
        const { map, camera } = shadow;
        if (!staticCasters || !(map instanceof WebGLRenderTarget) || !map.depthTexture) return;
        if (map.depthTexture.type !== DEPTH_TYPE) {
            shadow.map = this.shortDepthLike(map, map.depthTexture);
            this.drawStaticCasters();
            return;
        }

        const cached = this.cachedLike(map);
        const isCacheStale =
            staticCasters.casterVersion !== this.cachedVersion ||
            !this.cachedView.equals(camera.matrixWorldInverse) ||
            !this.cachedProjection.equals(camera.projectionMatrix);
        if (isCacheStale) this.refresh(map, cached.target, staticCasters);
        this.restoreMap(
            map,
            map.depthTexture,
            cached,
            !isCacheStale && !this.isWholeMapDirty && this.trustedMap === map
        );
        this.trustedMap = null;
        this.restoredMap = map;
        this.dirtyCount = 0;
        this.dirtyArea = 0;
        this.lastBoundedObject = null;
        this.isWholeMapDirty = false;
        this.mapWidth = map.width;
        this.mapHeight = map.height;
        this.lightViewProjection.multiplyMatrices(
            camera.projectionMatrix,
            camera.matrixWorldInverse
        );
        this.renderer.setRenderTarget(map);
    }

    private restoreMap(
        map: WebGLRenderTarget,
        mapDepth: DepthTexture,
        cached: IDepthTarget,
        isRestoringTouchedOnly: boolean
    ): void {
        if (
            isRestoringTouchedOnly &&
            (this.dirtyCount === 0 || this.blitDirtyRects(cached.target, map))
        )
            return;
        this.renderer.copyTextureToTexture(cached.depth, mapDepth);
    }

    private blitDirtyRects(source: WebGLRenderTarget, destination: WebGLRenderTarget): boolean {
        const { renderer, dirtyRects, dirtyCount } = this;
        const gl = renderer.getContext();
        const read = this.framebufferOf(source);
        const draw = this.framebufferOf(destination);
        if (!(gl instanceof WebGL2RenderingContext) || !read || !draw) return false;

        renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
        renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw);
        for (let index = 0; index < dirtyCount; index += 1) {
            const { minX, minY, maxX, maxY } = dirtyRects[index];
            gl.blitFramebuffer(
                minX,
                minY,
                maxX,
                maxY,
                minX,
                minY,
                maxX,
                maxY,
                gl.DEPTH_BUFFER_BIT,
                gl.NEAREST
            );
        }
        renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        return true;
    }

    private framebufferOf(target: WebGLRenderTarget): WebGLFramebuffer | null {
        const properties = this.renderer.properties.get(target);
        return isFramebufferProperties(properties) ? properties.__webglFramebuffer : null;
    }

    private addDirtyBounds(object: Object3D): void {
        if (this.isWholeMapDirty) return;
        if (!object.frustumCulled || !(object instanceof Mesh) || object instanceof BatchedMesh) {
            this.isWholeMapDirty = true;
            return;
        }

        const reach = ShadowLight.scratchReach;
        reach.reset();
        if (object instanceof SkinnedMesh) {
            if (object.bindMode !== ATTACHED_BIND_MODE) {
                this.isWholeMapDirty = true;
                return;
            }
            const boneReach = this.boneReachOf(object);
            const { bones } = object.skeleton;
            for (let index = 0; index < bones.length; index += 1) {
                if (boneReach[index] === 0) continue;
                const { matrixWorld } = bones[index];
                const { elements } = matrixWorld;
                this.includeSphere(
                    elements[12],
                    elements[13],
                    elements[14],
                    boneReach[index] * matrixWorld.getMaxScaleOnAxis()
                );
            }
        } else {
            const sphere = this.boundingSphereOf(object);
            if (!sphere) {
                this.isWholeMapDirty = true;
                return;
            }
            const { center } = sphere;
            const point = ShadowLight.scratchPoint.copy(center).applyMatrix4(object.matrixWorld);
            this.includeSphere(
                point.x,
                point.y,
                point.z,
                sphere.radius * object.matrixWorld.getMaxScaleOnAxis()
            );
        }
        this.pushDirtyRect();
    }

    private boundingSphereOf(mesh: Mesh) {
        if (mesh instanceof InstancedMesh) {
            if (!mesh.boundingSphere) mesh.computeBoundingSphere();
            return mesh.boundingSphere;
        }
        const { geometry } = mesh;
        if (!geometry.boundingSphere) geometry.computeBoundingSphere();
        return geometry.boundingSphere;
    }

    private includeSphere(x: number, y: number, z: number, radius: number): void {
        const { elements } = this.shadow.camera.projectionMatrix;
        const { mapWidth: width, mapHeight: height } = this;
        const point = ShadowLight.scratchPoint.set(x, y, z).applyMatrix4(this.lightViewProjection);
        ShadowLight.scratchReach.include(
            (point.x * 0.5 + 0.5) * width,
            (point.y * 0.5 + 0.5) * height,
            radius * Math.abs(elements[0]) * 0.5 * width,
            radius * Math.abs(elements[5]) * 0.5 * height
        );
    }

    private pushDirtyRect(): void {
        const { dirtyRects, mapWidth, mapHeight } = this;
        const reach = ShadowLight.scratchReach;
        const pad = LIGHT.shadowRestorePadTexels;
        const minX = Math.max(0, Math.floor(reach.minX) - pad);
        const minY = Math.max(0, Math.floor(reach.minY) - pad);
        const maxX = Math.min(mapWidth, Math.ceil(reach.maxX) + pad);
        const maxY = Math.min(mapHeight, Math.ceil(reach.maxY) + pad);
        if (maxX <= minX || maxY <= minY) return;

        const rect = (dirtyRects[this.dirtyCount] ??= { minX, minY, maxX, maxY });
        rect.minX = minX;
        rect.minY = minY;
        rect.maxX = maxX;
        rect.maxY = maxY;
        this.dirtyCount += 1;
        this.dirtyArea += (maxX - minX) * (maxY - minY);
        if (this.dirtyArea >= mapWidth * mapHeight) this.isWholeMapDirty = true;
    }

    private boneReachOf(mesh: SkinnedMesh): Float32Array {
        const known = this.boneReachByGeometry.get(mesh.geometry);
        if (known) return known;

        const { geometry, skeleton, bindMatrix } = mesh;
        const { position, skinIndex, skinWeight } = geometry.attributes;
        const influenceCount = skinIndex.itemSize;
        const reachByBone = new Float32Array(skeleton.bones.length);
        const local = ShadowLight.scratchLocal;
        for (let vertex = 0; vertex < position.count; vertex += 1) {
            const bindPoint = ShadowLight.scratchPoint.fromBufferAttribute(position, vertex);
            bindPoint.applyMatrix4(bindMatrix);
            for (let influence = 0; influence < influenceCount; influence += 1) {
                if (skinWeight.getComponent(vertex, influence) <= 0) continue;
                const bone = skinIndex.getComponent(vertex, influence);
                local.copy(bindPoint).applyMatrix4(skeleton.boneInverses[bone]);
                reachByBone[bone] = Math.max(reachByBone[bone], local.length());
            }
        }
        this.boneReachByGeometry.set(geometry, reachByBone);
        return reachByBone;
    }

    private shortDepthLike(map: WebGLRenderTarget, mapDepth: DepthTexture): WebGLRenderTarget {
        const depth = new DepthTexture(map.width, map.height, DEPTH_TYPE);
        depth.format = mapDepth.format;
        depth.compareFunction = mapDepth.compareFunction;
        depth.minFilter = mapDepth.minFilter;
        depth.magFilter = mapDepth.magFilter;
        depth.name = mapDepth.name;
        const target = new WebGLRenderTarget(map.width, map.height, {
            format: RedFormat,
            depthTexture: depth,
        });
        target.texture.name = map.texture.name;
        mapDepth.dispose();
        map.depthTexture = null;
        map.dispose();
        this.renderer.setRenderTarget(target);
        return target;
    }

    private cachedLike(map: WebGLRenderTarget): IDepthTarget {
        const { cached } = this;
        if (cached?.target.width === map.width && cached.target.height === map.height)
            return cached;

        this.releaseCache();
        const depth = new DepthTexture(map.width, map.height, DEPTH_TYPE);
        const target = new WebGLRenderTarget(map.width, map.height, {
            format: RedFormat,
            depthTexture: depth,
        });
        this.cached = { target, depth };
        this.cachedVersion = Number.NaN;
        return this.cached;
    }

    private refresh(
        map: WebGLRenderTarget,
        cache: WebGLRenderTarget,
        staticCasters: IStaticShadowCasters
    ): void {
        const { shadow } = this;
        staticCasters.packCasters(shadow.getFrustum());
        const { casters } = staticCasters;
        this.isRefreshing = true;
        shadow.map = cache;
        casters.visible = true;
        try {
            this.renderer.shadowMap.render([this], casters, shadow.camera);
        } finally {
            casters.visible = false;
            shadow.map = map;
            this.isRefreshing = false;
        }
        this.cachedVersion = staticCasters.casterVersion;
        this.cachedView.copy(shadow.camera.matrixWorldInverse);
        this.cachedProjection.copy(shadow.camera.projectionMatrix);
    }

    private releaseCache(): void {
        this.cached?.target.dispose();
        this.cached = null;
        this.trustedMap = null;
    }
}

function isFramebufferProperties(value: unknown): value is IFramebufferProperties {
    return (
        typeof value === "object" &&
        value !== null &&
        "__webglFramebuffer" in value &&
        value.__webglFramebuffer instanceof WebGLFramebuffer
    );
}

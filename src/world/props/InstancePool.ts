import {
    BufferGeometry,
    Camera,
    DynamicDrawUsage,
    Frustum,
    Group,
    InstancedBufferAttribute,
    InstancedMesh,
    Matrix4,
    Scene,
    Sphere,
    Vector2,
    WebGLRenderer,
} from "three";
import type { IUniform, Material } from "three";
import type { IModelPart, IModelTemplate, IWorldEntity, LodChain } from "@/types/world";
import { FAR_MESH_LEVEL, LOD_DISTANCES, PROP_SCATTER, TRANSITION } from "@/constants/placement";
import { LOD_REFERENCE_FOCAL_PIXELS } from "@/constants/ui";
import { metresToUnits, SHARED_MATERIAL_RENDER_ORDER } from "@/constants/world";
import { clamp, emptyArray, focalPixelsOf } from "@/lib/helpers";
import { COLOR_SIZE, freezeTransform, templateTriangleCount } from "@/lib/meshes";
import { FADE_ATTRIBUTE, FADE_DIRECTION } from "@/shaders/materialPatches";
import { worldTierOf } from "@/store/settingsSlice";
import { store } from "@/store/store";
import { MaterialLibrary } from "@/world/assets/MaterialLibrary";
import { ShadowLight } from "@/world/ShadowLight";

const MATRIX_SIZE = 16;
const BOUNDS_STRIDE = 4;
const MIN_CAPACITY = 8;
const UNSET_SOURCE = 0xffffffff;
const MIXED_LEVEL = -1;
const FADE_STATE_SIZE = 2;
const NOT_DRAWN = 0xff;
const NO_FADE = 0xfe;

const OUTSIDE = -1;
const INTERSECTING = 0;
const INSIDE = 1;

export interface IPoolRange {
    readonly slices: readonly IRangeSlice[];
    readonly matrices: Float32Array;
    readonly colors: Float32Array | null;
    readonly bounds: Float32Array;
    readonly sphere: Sphere;
    readonly levels: Uint8Array;
    readonly transition: IRangeTransition | null;
    uniformLevel: number;
    visible: boolean;
    casting: boolean;
}

interface IRangeTransition {
    readonly shown: Uint8Array;
    readonly fadeFrom: Uint8Array;
    readonly fadeStart: Float32Array;
    shownUniform: number;
    activeFades: number;
    deferred: number;
    appearing: boolean;
    disappearing: boolean;
}

interface IRangeSlice {
    readonly entry: IPoolEntry;
    readonly start: number;
}

interface IPoolEntry {
    readonly template: IModelTemplate;
    readonly castsShadow: boolean;
    readonly isTinted: boolean;
    readonly triangles: number;
    batches: IPoolBatch[];
    fading: IPoolBatch | null;
    capacity: number;
    total: number;
}

interface IPoolBatch {
    readonly meshes: PooledInstancedMesh[];
    readonly matrices: Float32Array;
    readonly colors: Float32Array | null;
    readonly sources: Uint32Array;
    readonly fadeState: Float32Array | null;
    readonly fadeAttribute: InstancedBufferAttribute | null;
    count: number;
    firstChanged: number;
    lastChanged: number;
}

class PooledInstancedMesh extends InstancedMesh {
    declare instanceColor: InstancedBufferAttribute;

    constructor(
        part: IModelPart,
        instanceMatrix: InstancedBufferAttribute,
        instanceColor: InstancedBufferAttribute,
        castsShadow: boolean
    ) {
        super(part.geometry, part.material, 0);
        this.instanceMatrix = instanceMatrix;
        this.instanceColor = instanceColor;
        this.count = instanceMatrix.count;
        this.receiveShadow = true;
        this.castShadow = castsShadow;
        this.frustumCulled = false;
        this.matrixAutoUpdate = false;
        this.matrixWorldAutoUpdate = false;
        if (PooledInstancedMesh.hasSharedMaterial(part.material))
            this.renderOrder = SHARED_MATERIAL_RENDER_ORDER;
    }

    private static hasSharedMaterial(material: IModelPart["material"]): boolean {
        return Array.isArray(material)
            ? material.some((item) => MaterialLibrary.sharedMaterialOf(item) !== null)
            : MaterialLibrary.sharedMaterialOf(material) !== null;
    }
}

export class InstancePool implements IWorldEntity {
    private static readonly frustum = new Frustum();
    private static readonly viewProjection = new Matrix4();
    private static readonly instanceSphere = new Sphere();
    private static readonly bufferSize = new Vector2();
    private static largestRadius = 0;

    private static classifyBounds(
        planes: Frustum["planes"],
        x: number,
        y: number,
        z: number,
        radius: number
    ): number {
        if (radius < 0) return OUTSIDE;

        let fullyInside = true;
        for (let planeIndex = 0; planeIndex < 6; planeIndex += 1) {
            const plane = planes[planeIndex];
            const { normal } = plane;
            const distance = normal.x * x + normal.y * y + normal.z * z + plane.constant;
            if (distance < -radius) return OUTSIDE;
            if (distance < radius) fullyInside = false;
        }
        return fullyInside ? INSIDE : INTERSECTING;
    }

    private static classifySphere(frustum: Frustum, { center, radius }: Sphere): number {
        return InstancePool.classifyBounds(frustum.planes, center.x, center.y, center.z, radius);
    }

    private static intersectsBounds(
        planes: Frustum["planes"],
        bounds: Float32Array,
        offset: number
    ): boolean {
        const x = bounds[offset];
        const y = bounds[offset + 1];
        const z = bounds[offset + 2];
        const radius = bounds[offset + 3];
        if (radius < 0) return false;
        for (const { normal, constant } of planes)
            if (normal.x * x + normal.y * y + normal.z * z + constant < -radius) return false;
        return true;
    }

    private static measureBounds(
        template: IModelTemplate,
        matrices: Float32Array,
        enclosing: Sphere
    ): Float32Array {
        const count = matrices.length / MATRIX_SIZE;
        const bounds = new Float32Array(count * BOUNDS_STRIDE);
        const { centerOffset, halfExtents } = template;
        const centerX = centerOffset.x;
        const centerY = centerOffset.y;
        const centerZ = centerOffset.z;
        const halfX = halfExtents.x;
        const halfY = halfExtents.y;
        const halfZ = halfExtents.z;
        const { instanceSphere } = InstancePool;

        for (let instance = 0; instance < count; instance += 1) {
            const matrixOffset = instance * MATRIX_SIZE;
            const boundsOffset = instance * BOUNDS_STRIDE;

            const x =
                matrices[matrixOffset] * centerX +
                matrices[matrixOffset + 4] * centerY +
                matrices[matrixOffset + 8] * centerZ +
                matrices[matrixOffset + 12];
            const y =
                matrices[matrixOffset + 1] * centerX +
                matrices[matrixOffset + 5] * centerY +
                matrices[matrixOffset + 9] * centerZ +
                matrices[matrixOffset + 13];
            const z =
                matrices[matrixOffset + 2] * centerX +
                matrices[matrixOffset + 6] * centerY +
                matrices[matrixOffset + 10] * centerZ +
                matrices[matrixOffset + 14];

            const axisXX = matrices[matrixOffset] * halfX;
            const axisXY = matrices[matrixOffset + 1] * halfX;
            const axisXZ = matrices[matrixOffset + 2] * halfX;
            const axisYX = matrices[matrixOffset + 4] * halfY;
            const axisYY = matrices[matrixOffset + 5] * halfY;
            const axisYZ = matrices[matrixOffset + 6] * halfY;
            const axisZX = matrices[matrixOffset + 8] * halfZ;
            const axisZY = matrices[matrixOffset + 9] * halfZ;
            const axisZZ = matrices[matrixOffset + 10] * halfZ;

            const sumX = axisXX + axisYX;
            const sumY = axisXY + axisYY;
            const sumZ = axisXZ + axisYZ;
            const differenceX = axisXX - axisYX;
            const differenceY = axisXY - axisYY;
            const differenceZ = axisXZ - axisYZ;
            const radius = Math.sqrt(
                Math.max(
                    (sumX + axisZX) ** 2 + (sumY + axisZY) ** 2 + (sumZ + axisZZ) ** 2,
                    (sumX - axisZX) ** 2 + (sumY - axisZY) ** 2 + (sumZ - axisZZ) ** 2,
                    (differenceX + axisZX) ** 2 +
                        (differenceY + axisZY) ** 2 +
                        (differenceZ + axisZZ) ** 2,
                    (differenceX - axisZX) ** 2 +
                        (differenceY - axisZY) ** 2 +
                        (differenceZ - axisZZ) ** 2
                )
            );

            bounds[boundsOffset] = x;
            bounds[boundsOffset + 1] = y;
            bounds[boundsOffset + 2] = z;
            bounds[boundsOffset + 3] = radius;
            if (radius > InstancePool.largestRadius) InstancePool.largestRadius = radius;
            instanceSphere.center.set(
                bounds[boundsOffset],
                bounds[boundsOffset + 1],
                bounds[boundsOffset + 2]
            );
            instanceSphere.radius = bounds[boundsOffset + 3];
            enclosing.union(instanceSphere);
        }
        return bounds;
    }

    private static appendRun(
        batch: IPoolBatch,
        matrices: Float32Array,
        colors: Float32Array | null,
        sourceStart: number,
        runStart: number,
        runEnd: number
    ): void {
        const length = runEnd - runStart;
        if (length === 0) return;

        const slot = batch.count;
        batch.count += length;
        const { sources } = batch;
        let unchanged = 0;
        while (
            unchanged < length &&
            sources[slot + unchanged] === sourceStart + runStart + unchanged
        ) {
            unchanged += 1;
        }
        if (unchanged === length) return;

        let changedEnd = length;
        while (
            changedEnd > unchanged + 1 &&
            sources[slot + changedEnd - 1] === sourceStart + runStart + changedEnd - 1
        )
            changedEnd -= 1;

        const firstChanged = slot + unchanged;
        const sourceEnd = runStart + changedEnd;
        batch.matrices.set(
            matrices.subarray((runStart + unchanged) * MATRIX_SIZE, sourceEnd * MATRIX_SIZE),
            firstChanged * MATRIX_SIZE
        );
        if (batch.colors && colors) {
            batch.colors.set(
                colors.subarray((runStart + unchanged) * COLOR_SIZE, sourceEnd * COLOR_SIZE),
                firstChanged * COLOR_SIZE
            );
        }
        for (let index = unchanged; index < changedEnd; index += 1)
            sources[slot + index] = sourceStart + runStart + index;
        if (batch.firstChanged < 0) batch.firstChanged = firstChanged;
        batch.lastChanged = slot + changedEnd - 1;
    }

    private static createTransition(count: number): IRangeTransition {
        return {
            shown: new Uint8Array(count).fill(NOT_DRAWN),
            fadeFrom: new Uint8Array(count).fill(NO_FADE),
            fadeStart: new Float32Array(count),
            shownUniform: NOT_DRAWN,
            activeFades: 0,
            deferred: 0,
            appearing: false,
            disappearing: false,
        };
    }

    private static resetTransition(transition: IRangeTransition): void {
        if (transition.shownUniform === NOT_DRAWN && transition.activeFades === 0) return;
        transition.shown.fill(NOT_DRAWN);
        transition.fadeFrom.fill(NO_FADE);
        transition.shownUniform = NOT_DRAWN;
        transition.activeFades = 0;
    }

    private static endFade(transition: IRangeTransition, index: number): void {
        if (transition.fadeFrom[index] === NO_FADE) return;
        transition.fadeFrom[index] = NO_FADE;
        transition.activeFades -= 1;
    }

    private static writeFading(
        batch: IPoolBatch,
        range: IPoolRange,
        index: number,
        startTime: number,
        direction: number
    ): void {
        const slot = batch.count;
        batch.count += 1;
        const matrixSource = index * MATRIX_SIZE;
        const matrixTarget = slot * MATRIX_SIZE;
        for (let element = 0; element < MATRIX_SIZE; element += 1)
            batch.matrices[matrixTarget + element] = range.matrices[matrixSource + element];
        if (batch.colors && range.colors) {
            const colorSource = index * COLOR_SIZE;
            const colorTarget = slot * COLOR_SIZE;
            for (let element = 0; element < COLOR_SIZE; element += 1)
                batch.colors[colorTarget + element] = range.colors[colorSource + element];
        }
        if (batch.fadeState) {
            batch.fadeState[slot * FADE_STATE_SIZE] = startTime;
            batch.fadeState[slot * FADE_STATE_SIZE + 1] = direction;
        }
        batch.firstChanged = 0;
        batch.lastChanged = slot;
    }

    private static resetBatch(batch: IPoolBatch): void {
        batch.count = 0;
        batch.firstChanged = -1;
        batch.lastChanged = -1;
    }

    private static isFadeCopy(source: Material | Material[], copy: Material | Material[]): boolean {
        return Array.isArray(source) && Array.isArray(copy)
            ? source.every((material, index) => material !== copy[index])
            : source !== copy;
    }

    private static fadeGeometryOf(
        source: BufferGeometry,
        fadeAttribute: InstancedBufferAttribute
    ): BufferGeometry {
        const geometry = new BufferGeometry();
        geometry.setIndex(source.index);
        for (const [name, attribute] of Object.entries(source.attributes))
            geometry.setAttribute(name, attribute);
        geometry.morphAttributes = source.morphAttributes;
        geometry.morphTargetsRelative = source.morphTargetsRelative;
        for (const { start, count, materialIndex } of source.groups)
            geometry.addGroup(start, count, materialIndex);
        geometry.drawRange.start = source.drawRange.start;
        geometry.drawRange.count = source.drawRange.count;
        geometry.setAttribute(FADE_ATTRIBUTE, fadeAttribute);
        return geometry;
    }

    private static disposeBatch(batch: IPoolBatch): void {
        for (const mesh of batch.meshes) {
            if (batch.fadeAttribute) {
                const { geometry } = mesh;
                for (const name of Object.keys(geometry.attributes))
                    if (name !== FADE_ATTRIBUTE) geometry.deleteAttribute(name);
                geometry.setIndex(null);
                geometry.morphAttributes = {};
                geometry.dispose();
            }
            mesh.dispose();
        }
    }

    readonly sceneObject = new Group();
    readonly casters = new Scene();

    private readonly entries = new Map<IModelTemplate, (IPoolEntry | undefined)[]>();
    private readonly orderedEntries: IPoolEntry[] = [];
    private readonly ranges: IPoolRange[] = [];
    private readonly pendingRanges: IPoolRange[] = [];
    private readonly lastCameraWorld = new Matrix4();
    private readonly lastProjection = new Matrix4();
    private readonly switchDown = new Float64Array(LOD_DISTANCES.length);
    private readonly switchUp = new Float64Array(LOD_DISTANCES.length);
    private readonly switchDownSquared = new Float64Array(LOD_DISTANCES.length);
    private readonly switchUpSquared = new Float64Array(LOD_DISTANCES.length);
    private screenShare = 0;
    private hasNewEntries = false;
    private hasDirtyEntries = false;
    private shadowCasterVersion = 0;
    private casterHeight = 0;
    private shadowLight: ShadowLight | null = null;
    private readonly fadesEnabled = TRANSITION.fadeSeconds > 0;
    private readonly clock: IUniform<number>;
    private readonly fadeSeconds: IUniform<number>;
    private fadesAllowed = false;
    private hasPackedView = false;
    private fadeNow = 0;
    private fadeBudgetLeft = 0;
    private nextFadeEnd = 0;
    private poolTriangles = 0;

    constructor(
        name: string,
        private readonly camera: Camera,
        private readonly renderer: WebGLRenderer,
        private readonly materialLibrary: MaterialLibrary
    ) {
        this.clock = materialLibrary.worldEnvironment.uniforms.time;
        this.fadeSeconds = materialLibrary.worldEnvironment.uniforms.transitionSeconds;
        this.sceneObject.name = name;
        freezeTransform(this.sceneObject);
        this.casters.visible = false;
        freezeTransform(this.casters);
        this.sceneObject.add(this.casters);
    }

    get casterVersion(): number {
        return this.shadowCasterVersion;
    }

    get tallestCaster(): number {
        return this.casterHeight;
    }

    register(
        chain: LodChain,
        matrices: Float32Array,
        castsShadow: boolean,
        colors: Float32Array | null
    ): IPoolRange {
        const isTinted = colors !== null;
        const count = matrices.length / MATRIX_SIZE;
        const slices = chain.map((template) => {
            const entry = this.entryOf(template, castsShadow, isTinted);
            const slice = { entry, start: entry.total };
            entry.total += count;
            return slice;
        });
        const sphere = new Sphere();
        InstancePool.largestRadius = 0;
        const bounds = InstancePool.measureBounds(chain[0], matrices, sphere);
        if (castsShadow)
            this.casterHeight = Math.max(this.casterHeight, 2 * InstancePool.largestRadius);
        const range: IPoolRange = {
            slices,
            matrices,
            colors,
            bounds,
            sphere,
            levels: new Uint8Array(count),
            transition: this.fadesEnabled ? InstancePool.createTransition(count) : null,
            uniformLevel: MIXED_LEVEL,
            visible: false,
            casting: false,
        };
        this.ranges.push(range);
        this.hasDirtyEntries = true;
        return range;
    }

    show(range: IPoolRange, visible: boolean, fades = false): void {
        if (range.visible === visible) return;
        range.visible = visible;
        this.hasDirtyEntries = true;
        const { transition } = range;
        if (fades && transition) {
            transition.appearing = visible;
            transition.disappearing = !visible;
            return;
        }
        range.casting = visible;
        if (transition) {
            transition.appearing = false;
            transition.disappearing = false;
            if (!visible) InstancePool.resetTransition(transition);
        }
        this.refreshShadow(range);
    }

    syncToCamera(): void {
        if (!this.shadowLight?.parent) this.attachToShadowLight();
        const levelsChanged = this.updateSwitchDistances();
        const { camera } = this;
        const hasCameraMoved =
            !this.lastCameraWorld.equals(camera.matrixWorld) ||
            !this.lastProjection.equals(camera.projectionMatrix);
        const isFadeEnding = this.nextFadeEnd > 0 && this.clock.value >= this.nextFadeEnd;
        if (!levelsChanged && !hasCameraMoved && !this.hasDirtyEntries && !isFadeEnding) return;
        this.hasDirtyEntries = false;

        const { elements } = camera.matrixWorld;
        const travelX = elements[12] - this.lastCameraWorld.elements[12];
        const travelY = elements[13] - this.lastCameraWorld.elements[13];
        const travelZ = elements[14] - this.lastCameraWorld.elements[14];
        this.fadesAllowed =
            this.fadesEnabled &&
            this.hasPackedView &&
            !levelsChanged &&
            travelX * travelX + travelY * travelY + travelZ * travelZ <=
                PROP_SCATTER.deactivationMargin * PROP_SCATTER.deactivationMargin;
        this.hasPackedView = true;
        this.lastCameraWorld.copy(camera.matrixWorld);
        this.lastProjection.copy(camera.projectionMatrix);
        InstancePool.viewProjection.multiplyMatrices(
            camera.projectionMatrix,
            camera.matrixWorldInverse
        );
        InstancePool.frustum.setFromProjectionMatrix(InstancePool.viewProjection);
        this.pack(InstancePool.frustum, viewBatchOf, false);
    }

    packCasters(frustum: Frustum): void {
        this.pack(frustum, casterBatchOf, true);
    }

    dispose(): void {
        for (const entry of this.orderedEntries) {
            for (const batch of entry.batches) InstancePool.disposeBatch(batch);
            if (entry.fading) InstancePool.disposeBatch(entry.fading);
        }
        this.entries.clear();
        this.orderedEntries.length = 0;
        this.ranges.length = 0;
        this.sceneObject.clear();
        this.hasNewEntries = false;
        this.hasDirtyEntries = false;
        this.shadowLight?.clearStaticCasters(this);
        this.shadowLight = null;
    }

    private static flush(batch: IPoolBatch): void {
        const firstMesh = batch.meshes[0];
        if (!firstMesh) return;
        if (batch.firstChanged >= 0) {
            const changed = batch.lastChanged - batch.firstChanged + 1;
            firstMesh.instanceMatrix.addUpdateRange(
                batch.firstChanged * MATRIX_SIZE,
                changed * MATRIX_SIZE
            );
            firstMesh.instanceMatrix.needsUpdate = true;
            if (batch.colors) {
                firstMesh.instanceColor.addUpdateRange(
                    batch.firstChanged * COLOR_SIZE,
                    changed * COLOR_SIZE
                );
                firstMesh.instanceColor.needsUpdate = true;
            }
            if (batch.fadeAttribute) {
                batch.fadeAttribute.addUpdateRange(
                    batch.firstChanged * FADE_STATE_SIZE,
                    changed * FADE_STATE_SIZE
                );
                batch.fadeAttribute.needsUpdate = true;
            }
        }
        for (const mesh of batch.meshes) {
            mesh.count = batch.count;
            mesh.visible = batch.count > 0;
        }
    }

    private pack(
        frustum: Frustum,
        batchOf: (entry: IPoolEntry) => IPoolBatch,
        castersOnly: boolean
    ): void {
        if (this.hasNewEntries) {
            this.hasNewEntries = false;
            this.orderedEntries.length = 0;
            for (const variants of this.entries.values()) {
                for (const entry of variants) if (entry) this.orderedEntries.push(entry);
            }
        }

        const isFading = !castersOnly && this.fadesEnabled;
        if (isFading) {
            this.fadeNow = this.clock.value;
            this.fadeBudgetLeft = TRANSITION.fadeBudget * this.poolTriangles;
            this.nextFadeEnd = 0;
        }
        for (const entry of this.orderedEntries) {
            if (entry.total === 0 || (castersOnly && !entry.castsShadow)) continue;
            this.ensureCapacity(entry);
            InstancePool.resetBatch(batchOf(entry));
            if (isFading && entry.fading) InstancePool.resetBatch(entry.fading);
        }

        const { elements } = this.camera.matrixWorld;
        const cameraX = elements[12];
        const cameraY = elements[13];
        const cameraZ = elements[14];
        for (const range of this.ranges) {
            const isDrawn = castersOnly
                ? range.casting && range.slices[0].entry.castsShadow
                : range.visible || range.transition?.disappearing === true;
            if (!isDrawn) continue;
            const transition = isFading ? range.transition : null;
            if (transition && (transition.appearing || transition.disappearing)) {
                this.pendingRanges.push(range);
                continue;
            }
            this.packRange(
                range,
                frustum,
                batchOf,
                cameraX,
                cameraY,
                cameraZ,
                transition,
                castersOnly
            );
        }
        for (const range of this.pendingRanges)
            this.packRange(
                range,
                frustum,
                batchOf,
                cameraX,
                cameraY,
                cameraZ,
                range.transition,
                castersOnly
            );
        emptyArray(this.pendingRanges);

        let drawnTriangles = 0;
        for (const entry of this.orderedEntries) {
            if (entry.total === 0 || (castersOnly && !entry.castsShadow)) continue;
            const batch = batchOf(entry);
            InstancePool.flush(batch);
            if (!isFading) continue;
            let drawnInstances = batch.count;
            if (entry.fading) {
                InstancePool.flush(entry.fading);
                drawnInstances += entry.fading.count;
            }
            drawnTriangles += drawnInstances * entry.triangles;
        }
        if (isFading) this.poolTriangles = drawnTriangles;
    }

    private entryOf(template: IModelTemplate, castsShadow: boolean, isTinted: boolean): IPoolEntry {
        let variants = this.entries.get(template);
        if (!variants) {
            variants = [];
            this.entries.set(template, variants);
        }
        const index = (castsShadow ? 2 : 0) + (isTinted ? 1 : 0);
        let entry = variants[index];
        if (!entry) {
            entry = {
                template,
                castsShadow,
                isTinted,
                triangles: templateTriangleCount(template),
                batches: [],
                fading: null,
                capacity: 0,
                total: 0,
            };
            variants[index] = entry;
            this.hasNewEntries = true;
        }
        return entry;
    }

    private ensureCapacity(entry: IPoolEntry): void {
        const { total } = entry;
        if (entry.capacity >= total) return;

        for (const batch of [...entry.batches, ...(entry.fading ? [entry.fading] : [])]) {
            for (const mesh of batch.meshes) mesh.removeFromParent();
            InstancePool.disposeBatch(batch);
        }
        const capacity = Math.max(total, entry.capacity ? entry.capacity * 2 : MIN_CAPACITY);
        entry.capacity = capacity;
        const batchShadows = entry.castsShadow ? [true, false] : [false];
        entry.batches = batchShadows.map((castsShadow) => {
            const matrices = new Float32Array(capacity * MATRIX_SIZE);
            const instanceMatrix = new InstancedBufferAttribute(matrices, MATRIX_SIZE);
            instanceMatrix.setUsage(DynamicDrawUsage);
            const colors = new Float32Array(capacity * COLOR_SIZE);
            const instanceColor = new InstancedBufferAttribute(colors, COLOR_SIZE);
            if (entry.isTinted) instanceColor.setUsage(DynamicDrawUsage);
            else colors.fill(1);
            const meshes = entry.template.parts.map((part) => {
                const mesh = new PooledInstancedMesh(
                    part,
                    instanceMatrix,
                    instanceColor,
                    castsShadow
                );
                (castsShadow ? this.casters : this.sceneObject).add(mesh);
                return mesh;
            });
            return {
                meshes,
                matrices,
                colors: entry.isTinted ? colors : null,
                sources: new Uint32Array(capacity).fill(UNSET_SOURCE),
                fadeState: null,
                fadeAttribute: null,
                count: 0,
                firstChanged: -1,
                lastChanged: -1,
            };
        });
        entry.fading = this.fadesEnabled ? this.createFadingBatch(entry, capacity) : null;
    }

    private createFadingBatch(entry: IPoolEntry, capacity: number): IPoolBatch | null {
        const { parts } = entry.template;
        const fadeMaterials = parts.map((part) =>
            this.materialLibrary.getFadeCopies(part.material)
        );
        if (
            !parts.every((part, index) =>
                InstancePool.isFadeCopy(part.material, fadeMaterials[index])
            )
        )
            return null;

        const matrices = new Float32Array(capacity * MATRIX_SIZE);
        const instanceMatrix = new InstancedBufferAttribute(matrices, MATRIX_SIZE);
        instanceMatrix.setUsage(DynamicDrawUsage);
        const colors = new Float32Array(capacity * COLOR_SIZE);
        const instanceColor = new InstancedBufferAttribute(colors, COLOR_SIZE);
        if (entry.isTinted) instanceColor.setUsage(DynamicDrawUsage);
        else colors.fill(1);
        const fadeState = new Float32Array(capacity * FADE_STATE_SIZE);
        const fadeAttribute = new InstancedBufferAttribute(fadeState, FADE_STATE_SIZE);
        fadeAttribute.setUsage(DynamicDrawUsage);
        const meshes = parts.map((part, index) => {
            const mesh = new PooledInstancedMesh(
                {
                    ...part,
                    geometry: InstancePool.fadeGeometryOf(part.geometry, fadeAttribute),
                    material: fadeMaterials[index],
                },
                instanceMatrix,
                instanceColor,
                false
            );
            mesh.count = 0;
            mesh.visible = false;
            this.sceneObject.add(mesh);
            return mesh;
        });
        return {
            meshes,
            matrices,
            colors: entry.isTinted ? colors : null,
            sources: new Uint32Array(0),
            fadeState,
            fadeAttribute,
            count: 0,
            firstChanged: -1,
            lastChanged: -1,
        };
    }

    private attachToShadowLight(): void {
        this.shadowLight = ShadowLight.findIn(this.sceneObject);
        this.shadowLight?.setStaticCasters(this);
    }

    private updateSwitchDistances(): boolean {
        const height = this.renderer.getDrawingBufferSize(InstancePool.bufferSize).y;
        const { values } = store.getState().settings;
        const screenShare =
            focalPixelsOf(height, values.fov) /
            (LOD_REFERENCE_FOCAL_PIXELS * worldTierOf(values).lodErrorScale);
        if (screenShare === this.screenShare) return false;
        this.screenShare = screenShare;
        for (let level = 0; level < LOD_DISTANCES.length; level += 1) {
            const down = metresToUnits(LOD_DISTANCES[level]) * screenShare;
            const up = down + PROP_SCATTER.deactivationMargin;
            this.switchDown[level] = down;
            this.switchUp[level] = up;
            this.switchDownSquared[level] = down * down;
            this.switchUpSquared[level] = up * up;
        }
        return true;
    }

    private uniformLevelOf(
        range: IPoolRange,
        cameraX: number,
        cameraY: number,
        cameraZ: number
    ): number {
        const lastLevel = range.slices.length - 1;
        if (lastLevel === 0) return 0;
        const { center, radius } = range.sphere;
        const offsetX = center.x - cameraX;
        const offsetY = center.y - cameraY;
        const offsetZ = center.z - cameraZ;
        const distance = Math.sqrt(offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ);
        const nearest = distance - radius;
        const farthest = distance + radius;
        for (let level = 0; level <= lastLevel; level += 1) {
            if (level > 0 && nearest <= this.switchUp[level - 1]) return MIXED_LEVEL;
            if (level === lastLevel || farthest <= this.switchDown[level]) return level;
        }
        return MIXED_LEVEL;
    }

    private levelOf(distanceSquared: number, current: number, lastLevel: number): number {
        let level = Math.min(current, lastLevel);
        while (level < lastLevel && distanceSquared > this.switchUpSquared[level]) level += 1;
        while (level > 0 && distanceSquared <= this.switchDownSquared[level - 1]) level -= 1;
        return level;
    }

    private packRange(
        range: IPoolRange,
        frustum: Frustum,
        batchOf: (entry: IPoolEntry) => IPoolBatch,
        cameraX: number,
        cameraY: number,
        cameraZ: number,
        transition: IRangeTransition | null,
        castersOnly: boolean
    ): void {
        const { matrices, colors, bounds, sphere, levels, slices } = range;
        const instanceCount = levels.length;
        if (instanceCount === 0) return;

        const rangeState = InstancePool.classifySphere(frustum, sphere);
        if (rangeState === OUTSIDE) {
            if (transition) {
                InstancePool.resetTransition(transition);
                if (transition.appearing || transition.disappearing)
                    this.finishPending(range, transition);
            }
            return;
        }
        const isHiding = transition !== null && !range.visible;

        const lastLevel = slices.length - 1;
        const uniformLevel = castersOnly
            ? Math.min(FAR_MESH_LEVEL, lastLevel)
            : this.uniformLevelOf(range, cameraX, cameraY, cameraZ);
        if (uniformLevel !== MIXED_LEVEL) {
            if (!castersOnly) {
                if (range.uniformLevel !== uniformLevel) levels.fill(uniformLevel);
                range.uniformLevel = uniformLevel;
            }
            if (
                rangeState === INSIDE &&
                !isHiding &&
                (!transition ||
                    (!transition.appearing && this.settleUniform(transition, uniformLevel)))
            ) {
                const { entry, start } = slices[uniformLevel];
                InstancePool.appendRun(batchOf(entry), matrices, colors, start, 0, instanceCount);
                return;
            }
        } else range.uniformLevel = MIXED_LEVEL;

        const { planes } = frustum;
        let currentBatch: IPoolBatch | null = null;
        let currentStart = 0;
        let runStart = 0;
        let commonShown = NOT_DRAWN;
        if (transition) transition.deferred = 0;
        for (let i = 0; i < instanceCount; i += 1) {
            const offset = i * BOUNDS_STRIDE;
            let level = uniformLevel;
            if (uniformLevel === MIXED_LEVEL) {
                const offsetX = bounds[offset] - cameraX;
                const offsetY = bounds[offset + 1] - cameraY;
                const offsetZ = bounds[offset + 2] - cameraZ;
                level = this.levelOf(
                    offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ,
                    levels[i],
                    lastLevel
                );
                levels[i] = level;
            }
            const isInView =
                rangeState === INSIDE || InstancePool.intersectsBounds(planes, bounds, offset);
            let drawnLevel = isInView && !isHiding ? level : NOT_DRAWN;
            let isFading = false;
            if (transition) {
                isFading = this.stepTransition(range, transition, i, level, isInView);
                drawnLevel = transition.shown[i];
                if (i === 0) commonShown = drawnLevel;
                else if (commonShown !== drawnLevel) commonShown = MIXED_LEVEL;
            }
            let batch: IPoolBatch | null = null;
            let start = 0;
            if (drawnLevel !== NOT_DRAWN && !isFading) {
                const slice = slices[drawnLevel];
                batch = batchOf(slice.entry);
                start = slice.start;
            }
            if (batch === currentBatch && start === currentStart) continue;
            if (currentBatch)
                InstancePool.appendRun(currentBatch, matrices, colors, currentStart, runStart, i);
            currentBatch = batch;
            currentStart = start;
            runStart = i;
        }
        if (currentBatch)
            InstancePool.appendRun(
                currentBatch,
                matrices,
                colors,
                currentStart,
                runStart,
                instanceCount
            );
        if (!transition) return;
        transition.shownUniform = commonShown;
        if (transition.deferred > 0) this.hasDirtyEntries = true;
        if (
            (transition.appearing || transition.disappearing) &&
            transition.activeFades === 0 &&
            transition.deferred === 0
        )
            this.finishPending(range, transition);
    }

    private finishPending(range: IPoolRange, transition: IRangeTransition): void {
        transition.appearing = false;
        transition.disappearing = false;
        if (range.casting === range.visible) return;
        range.casting = range.visible;
        this.refreshShadow(range);
    }

    private refreshShadow(range: IPoolRange): void {
        if (range.slices[0].entry.castsShadow) this.shadowCasterVersion += 1;
    }

    private settleUniform(transition: IRangeTransition, level: number): boolean {
        if (!this.fadesAllowed) {
            transition.shown.fill(level);
            transition.fadeFrom.fill(NO_FADE);
            transition.activeFades = 0;
            transition.shownUniform = level;
            return true;
        }
        if (transition.activeFades > 0) return false;
        if (transition.shownUniform === level) return true;
        if (transition.shownUniform !== NOT_DRAWN) return false;
        transition.shown.fill(level);
        transition.shownUniform = level;
        return true;
    }

    private stepTransition(
        range: IPoolRange,
        transition: IRangeTransition,
        index: number,
        level: number,
        isInView: boolean
    ): boolean {
        const { shown, fadeFrom, fadeStart } = transition;
        const previous = shown[index];
        const origin = fadeFrom[index];
        let target = isInView && range.visible ? level : NOT_DRAWN;
        const isSwitch = previous !== NOT_DRAWN && target !== NOT_DRAWN;
        const hasFade =
            this.fadesAllowed &&
            (target === NOT_DRAWN ? isInView : previous !== NOT_DRAWN || transition.appearing);
        if (hasFade && isSwitch && previous !== target && this.fadeBudgetLeft <= 0) {
            target = previous;
            transition.deferred += 1;
        }
        shown[index] = target;
        if (!hasFade) {
            InstancePool.endFade(transition, index);
            return false;
        }
        if (previous === target && origin === NO_FADE) return false;

        const now = this.fadeNow;
        const seconds = this.fadeSeconds.value;
        let from = origin;
        let startTime = fadeStart[index];
        if (previous !== target) {
            from = previous;
            startTime = now;
            if (origin !== NO_FADE && target === origin)
                startTime = now - seconds * (1 - clamp((now - fadeStart[index]) / seconds, 0, 1));
        }
        if (now - startTime >= seconds) {
            InstancePool.endFade(transition, index);
            return false;
        }

        const { slices } = range;
        const fadingOut = from === NOT_DRAWN ? null : slices[from].entry.fading;
        const fadingIn = target === NOT_DRAWN ? null : slices[target].entry.fading;
        const cost = slices[from === NOT_DRAWN ? target : from].entry.triangles;
        if (
            (from !== NOT_DRAWN && !fadingOut) ||
            (target !== NOT_DRAWN && !fadingIn) ||
            (!isSwitch && previous !== target && this.fadeBudgetLeft < cost)
        ) {
            InstancePool.endFade(transition, index);
            return false;
        }
        this.fadeBudgetLeft -= cost;
        if (origin === NO_FADE) transition.activeFades += 1;
        fadeFrom[index] = from;
        fadeStart[index] = startTime;
        this.nextFadeEnd = Math.max(this.nextFadeEnd, startTime + seconds);
        if (fadingOut)
            InstancePool.writeFading(fadingOut, range, index, startTime, FADE_DIRECTION.out);
        if (fadingIn)
            InstancePool.writeFading(fadingIn, range, index, startTime, FADE_DIRECTION.in);
        return true;
    }
}

function casterBatchOf(entry: IPoolEntry): IPoolBatch {
    return entry.batches[0];
}

function viewBatchOf(entry: IPoolEntry): IPoolBatch {
    return entry.batches[entry.batches.length - 1];
}

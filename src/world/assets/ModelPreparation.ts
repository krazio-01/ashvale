import {
    AnimationClip,
    AnimationMixer,
    Bone,
    Box3,
    BufferAttribute,
    Material,
    Mesh,
    MeshStandardMaterial,
    Object3D,
    SkinnedMesh,
    Sphere,
    Vector3,
    VectorKeyframeTrack,
} from "three";
import { clone as cloneSkinnedModel } from "three/examples/jsm/utils/SkeletonUtils.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { BufferGeometry, KeyframeTrack, Matrix4, Vector3Tuple } from "three";
import type { MaterialLibrary } from "@/world/assets/MaterialLibrary";
import type {
    IClipLibrary,
    ILocalPoint,
    IModelPart,
    IModelTemplate,
    ISkinnedModel,
    IModelTrunk,
    MaterialRole,
} from "@/types/world";
import { CLIP, SKELETON_BONES } from "@/constants/characters";
import { CONTINUOUS_MOTION, PERCH_SEATS } from "@/constants/effects";
import { MODEL_LEAN, STANDABLE } from "@/constants/placement";
import { STYLE, metresToUnits } from "@/constants/world";
import { isCanopy } from "@/shaders/materialPatches";
import { asArray } from "@/lib/helpers";
import { LeanAccumulator, triangleCountOf } from "@/lib/meshes";

const TRUNK_SAMPLE_BAND: readonly [number, number] = [0.15, 0.5];

const BASE_SAMPLE_SHARE = 0.08;

const USED_CLIP_NAMES = new Set<string>(Object.values(CLIP));

const ROOT_POSITION_TRACK = `${SKELETON_BONES.root}.position`;

const PELVIS_POSITION_TRACK = `${SKELETON_BONES.pelvis}.position`;

const PELVIS_RATIO_EPSILON = 1e-4;

const POSITION_VARIANCE_EPSILON = 1e-4;

const PERCH_TRIANGLE_EPSILON = 1e-9;

const perchSeatsByTemplate = new WeakMap<IModelTemplate, Float32Array>();

interface IFootprintMeasure {
    baseRadius: number;
    trunk: IModelTrunk | null;
}

const boundsHeight = (bounds: Box3): number => (bounds.isEmpty() ? 0 : bounds.max.y - bounds.min.y);

export const measureHeight = (scene: Object3D): number =>
    boundsHeight(new Box3().setFromObject(scene));

export const toClipLibrary = ({ animations, scene }: GLTF): IClipLibrary => ({
    clips: animations.filter((clip) => USED_CLIP_NAMES.has(clip.name)),
    pelvisLength: scene.getObjectByName(SKELETON_BONES.pelvis)?.position.length() ?? 0,
});

export function* prepareSkinnedModel(
    gltf: GLTF,
    clipLibraries: readonly IClipLibrary[],
    materialLibrary: MaterialLibrary,
    clipsAreForeign = false,
    mannequinHeight = 0
): Generator<void, ISkinnedModel> {
    gltf.scene.traverse((object) => {
        if (!(object instanceof SkinnedMesh)) return;

        object.material = toStyledMaterial(
            object.material,
            materialLibrary,
            object.geometry,
            "character"
        );
        object.castShadow = true;
        object.receiveShadow = true;
    });

    const height = measureHeight(gltf.scene);
    yield;
    const foreignScaleFactor =
        clipsAreForeign && mannequinHeight > 0 ? height / mannequinHeight : 1;
    const modelPelvis = gltf.scene.getObjectByName(SKELETON_BONES.pelvis);
    const mergedClips = gltf.animations.filter((clip) => USED_CLIP_NAMES.has(clip.name));
    for (const { clips, pelvisLength } of clipLibraries) {
        const pelvisRatio =
            clipsAreForeign || !modelPelvis || pelvisLength < PELVIS_RATIO_EPSILON
                ? 1
                : modelPelvis.position.length() / pelvisLength;
        for (const clip of clips) mergedClips.push(scalePelvisMotion(clip, pelvisRatio));
    }

    const rootMotion = new Map<string, KeyframeTrack>();
    const clipsWithoutRoot = mergedClips.map((clip) => {
        const rootTrack = clip.tracks.find((track) => track.name === ROOT_POSITION_TRACK);
        if (!rootTrack) return clip;

        if (hasVaryingValues(rootTrack))
            rootMotion.set(clip.name, scaleTrack(rootTrack, foreignScaleFactor));

        return new AnimationClip(
            clip.name,
            clip.duration,
            clip.tracks.filter((track) => track !== rootTrack)
        );
    });

    const animations = retargetClips(
        clipsWithoutRoot,
        gltf.scene,
        clipsAreForeign,
        foreignScaleFactor
    );
    yield* fitSkinnedBounds(gltf.scene, animations);
    return { scene: gltf.scene, animations, height, rootMotion };
}

function* fitSkinnedBounds(scene: Object3D, clips: readonly AnimationClip[]): Generator<void> {
    const originals = skinnedMeshesOf(scene);
    if (originals.length === 0) return;

    const sampled = cloneSkinnedModel(scene);
    sampled.updateMatrixWorld(true);
    const meshes = skinnedMeshesOf(sampled);

    const point = new Vector3();
    const toLocal = meshes.map((mesh) => mesh.matrixWorld.clone().invert());
    const spheres = meshes.map(({ geometry }) => {
        geometry.computeBoundingSphere();
        return geometry.boundingSphere ?? new Sphere();
    });
    const centres = spheres.map(({ center }) => center.clone());
    const radii = spheres.map(({ radius }) => radius);
    const reaches = meshes.map((mesh, meshIndex) => {
        const bones = mesh.skeleton.bones;
        const rest = bones.map((bone) =>
            bone.getWorldPosition(new Vector3()).applyMatrix4(toLocal[meshIndex])
        );
        const reach = new Float32Array(bones.length);
        const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
        for (let vertex = 0; vertex < position.count; vertex += 1) {
            point.fromBufferAttribute(position, vertex);
            for (let component = 0; component < skinWeight.itemSize; component += 1) {
                if (skinWeight.getComponent(vertex, component) <= 0) continue;
                const bone = skinIndex.getComponent(vertex, component);
                reach[bone] = Math.max(reach[bone], point.distanceTo(rest[bone]));
            }
        }
        return reach;
    });

    const measure = (): void => {
        sampled.updateMatrixWorld(true);
        for (let meshIndex = 0; meshIndex < meshes.length; meshIndex += 1) {
            const bones = meshes[meshIndex].skeleton.bones;
            for (let boneIndex = 0; boneIndex < bones.length; boneIndex += 1) {
                if (reaches[meshIndex][boneIndex] === 0) continue;
                point
                    .setFromMatrixPosition(bones[boneIndex].matrixWorld)
                    .applyMatrix4(toLocal[meshIndex]);
                radii[meshIndex] = Math.max(
                    radii[meshIndex],
                    point.distanceTo(centres[meshIndex]) + reaches[meshIndex][boneIndex]
                );
            }
        }
    };

    measure();
    const mixer = new AnimationMixer(sampled);
    for (const clip of clips) {
        const action = mixer.clipAction(clip).play();
        let longest: ArrayLike<number> = [];
        for (const track of clip.tracks)
            if (track.times.length > longest.length) longest = track.times;
        for (let index = 0; index < longest.length; index += 1) {
            mixer.setTime(longest[index]);
            measure();
            yield;
        }
        action.stop();
    }

    for (let meshIndex = 0; meshIndex < originals.length; meshIndex += 1)
        originals[meshIndex].boundingSphere = new Sphere(centres[meshIndex], radii[meshIndex]);
}

function scalePelvisMotion(clip: AnimationClip, ratio: number): AnimationClip {
    if (
        Math.abs(ratio - 1) < PELVIS_RATIO_EPSILON ||
        !clip.tracks.some((track) => track.name === PELVIS_POSITION_TRACK)
    )
        return clip;
    return new AnimationClip(
        clip.name,
        clip.duration,
        clip.tracks.map((track) =>
            track.name === PELVIS_POSITION_TRACK ? scaleTrack(track, ratio) : track
        )
    );
}

function scaleTrack(track: KeyframeTrack, scaleFactor: number): KeyframeTrack {
    const scaled = track.clone();
    for (let index = 0; index < scaled.values.length; index++) scaled.values[index] *= scaleFactor;
    return scaled;
}

function hasVaryingValues(track: KeyframeTrack): boolean {
    const values = track.values;
    const stride = track.getValueSize();

    if (!Number.isFinite(stride) || stride <= 0) return false;

    for (let index = stride; index < values.length; index += stride)
        for (let component = 0; component < stride; component += 1)
            if (Math.abs(values[index + component] - values[component]) > POSITION_VARIANCE_EPSILON)
                return true;

    return false;
}

function retargetClips(
    clips: AnimationClip[],
    scene: Object3D,
    clipsAreForeign: boolean,
    foreignScaleFactor: number
): AnimationClip[] {
    if (!clips.length) return clips;
    const boneRestPositions = new Map<string, Vector3>();
    scene.traverse((object) => {
        if (object instanceof Bone) boneRestPositions.set(object.name, object.position);
    });

    if (boneRestPositions.size === 0) return clips;

    const targets = new Map<string, { restPosition: Vector3; isPosition: boolean } | null>();
    return clips.map((clip) => {
        const tracks: KeyframeTrack[] = [];
        let changed = false;

        for (const track of clip.tracks) {
            let target = targets.get(track.name);
            if (target === undefined) {
                const separatorIndex = track.name.lastIndexOf(".");
                const restPosition = boneRestPositions.get(track.name.slice(0, separatorIndex));
                target = restPosition
                    ? {
                          restPosition,
                          isPosition: track.name.slice(separatorIndex + 1) === "position",
                      }
                    : null;
                targets.set(track.name, target);
            }

            if (!target) {
                changed = true;
                continue;
            }
            if (!target.isPosition) {
                tracks.push(track);
                continue;
            }
            if (!hasVaryingValues(track)) {
                changed = true;
                continue;
            }
            if (!clipsAreForeign) {
                tracks.push(track);
                continue;
            }
            tracks.push(remapPositionTrack(track, target.restPosition, foreignScaleFactor));
            changed = true;
        }

        return changed ? new AnimationClip(clip.name, clip.duration, tracks) : clip;
    });
}

function remapPositionTrack(
    track: KeyframeTrack,
    restPosition: Vector3,
    scaleFactor: number
): KeyframeTrack {
    const values = new Float32Array(track.values.length);
    const [baseX, baseY, baseZ] = track.values;
    for (let index = 0; index < values.length; index += 3) {
        values[index] = restPosition.x + (track.values[index] - baseX) * scaleFactor;
        values[index + 1] = restPosition.y + (track.values[index + 1] - baseY) * scaleFactor;
        values[index + 2] = restPosition.z + (track.values[index + 2] - baseZ) * scaleFactor;
    }
    return new VectorKeyframeTrack(track.name, track.times, values);
}

export function flattenForInstancing(
    root: Object3D,
    materialLibrary: MaterialLibrary
): IModelTemplate {
    const parts: IModelPart[] = [];
    const foliage: IModelPart[] = [];
    const bounds = new Box3();
    const crown = new Box3();
    const lean = new LeanAccumulator();

    root.updateWorldMatrix(true, true);
    root.traverse((object) => {
        if (!(object instanceof Mesh)) return;

        const geometry = object.geometry.clone();
        expandQuantizedAttributes(geometry);
        geometry.applyMatrix4(object.matrixWorld);

        const role = materialRoleOf(object.material, geometry);

        geometry.computeBoundingBox();
        if (geometry.boundingBox) bounds.union(geometry.boundingBox);
        const positions = geometry.attributes.position;
        lean.addTriangles(positions.array, geometry.index?.array ?? null, positions.count);

        const part: IModelPart = {
            geometry,
            material: toStyledMaterial(object.material, materialLibrary, geometry, role),
            role,
        };
        parts.push(part);
        if (isCanopy(role)) {
            foliage.push(part);
            if (geometry.boundingBox) crown.union(geometry.boundingBox);
        }
    });

    if (foliage.length > 0) {
        const halfSize = crown.getSize(new Vector3()).multiplyScalar(0.5);
        const center = crown.getCenter(new Vector3());
        center.y += halfSize.y * STYLE.canopy.crownLift;
        const inverseHalfSize = new Vector3(
            1 / (halfSize.x || 1),
            1 / (halfSize.y || 1),
            1 / (halfSize.z || 1)
        );
        for (const part of foliage) applyCanopyNormals(part.geometry, center, inverseHalfSize);
    }

    const halfExtents = new Vector3();
    const centerOffset = new Vector3();

    if (!bounds.isEmpty()) {
        bounds.getSize(halfExtents).multiplyScalar(0.5);
        bounds.getCenter(centerOffset);
    }

    const { baseRadius, trunk } = measureFootprint(parts, bounds, crown.min.y);

    return {
        parts: mergeSameMaterialParts(parts),
        height: boundsHeight(bounds),
        trunk,
        baseRadius,
        halfExtents,
        centerOffset,
        leanAngle: lean.angle(MODEL_LEAN.minShare),
        extras: null,
    };
}

function mergeSameMaterialParts(parts: readonly IModelPart[]): IModelPart[] {
    const groups = new Map<string | IModelPart, IModelPart[]>();
    for (const part of parts) {
        const key = mergeKeyOf(part) ?? part;
        const group = groups.get(key);
        if (group) group.push(part);
        else groups.set(key, [part]);
    }
    return [...groups.values()].flatMap((group) => {
        if (group.length === 1) return group;
        const geometry = mergeGeometries(group.map((part) => part.geometry));
        if (!geometry) return group;
        geometry.computeBoundingBox();
        return [{ geometry, material: group[0].material, role: group[0].role }];
    });
}

function mergeKeyOf({ geometry, material, role }: IModelPart): string | null {
    if (
        Array.isArray(material) ||
        geometry.groups.length > 0 ||
        Object.keys(geometry.morphAttributes).length > 0
    )
        return null;
    const layout = Object.keys(geometry.attributes)
        .sort()
        .map((name) => {
            const { itemSize, normalized, array } = geometry.getAttribute(name);
            return `${name}:${itemSize}:${normalized}:${array.constructor.name}`;
        });
    return `${material.uuid}|${role}|${geometry.index ? "indexed" : "plain"}|${layout.join(",")}`;
}

function measureFootprint(
    parts: readonly IModelPart[],
    bounds: Box3,
    foliageBottom: number
): IFootprintMeasure {
    if (bounds.isEmpty()) return { baseRadius: 0, trunk: null };
    const baseTop = bounds.min.y + boundsHeight(bounds) * BASE_SAMPLE_SHARE;
    const trunkHeight = foliageBottom - bounds.min.y;
    const measuresTrunk = Number.isFinite(trunkHeight) && trunkHeight > 0;
    const [lowRatio, highRatio] = TRUNK_SAMPLE_BAND;
    const trunkLow = bounds.min.y + trunkHeight * lowRatio;
    const trunkHigh = bounds.min.y + trunkHeight * highRatio;
    let baseRadiusSquared = 0;
    let baseX = 0;
    let baseZ = 0;
    let trunkRadiusSquared = 0;
    let trunkX = 0;
    let trunkZ = 0;
    for (const part of parts) {
        const samplesTrunk = measuresTrunk && !isCanopy(part.role);
        const positions = part.geometry.getAttribute("position");
        for (let index = 0; index < positions.count; index += 1) {
            const y = positions.getY(index);
            const inBase = y <= baseTop;
            const inTrunk = samplesTrunk && !(y < trunkLow || y > trunkHigh);
            if (!inBase && !inTrunk) continue;
            const x = positions.getX(index);
            const z = positions.getZ(index);
            const radiusSquared = x * x + z * z;
            if (inBase && radiusSquared > baseRadiusSquared) {
                baseRadiusSquared = radiusSquared;
                baseX = x;
                baseZ = z;
            }
            if (inTrunk && radiusSquared > trunkRadiusSquared) {
                trunkRadiusSquared = radiusSquared;
                trunkX = x;
                trunkZ = z;
            }
        }
    }
    const trunkRadius = Math.hypot(trunkX, trunkZ);
    return {
        baseRadius: Math.hypot(baseX, baseZ),
        trunk: trunkRadius > 0 ? { radius: trunkRadius, height: trunkHeight } : null,
    };
}

export function perchSeatsOf(template: IModelTemplate): Float32Array {
    const cached = perchSeatsByTemplate.get(template);
    if (cached) return cached;
    const seats = rasteriseTopSeats(template);
    perchSeatsByTemplate.set(template, seats);
    return seats;
}

export function perchPointsOf(
    seats: Float32Array,
    matrix: Matrix4,
    socketAt: Vector3Tuple | null
): ILocalPoint[] {
    if (seats.length === 0) return [];
    const { stride } = PERCH_SEATS;
    const seatCount = seats.length / stride;
    let highest = 0;
    if (!socketAt)
        for (let seat = 1; seat < seatCount; seat += 1)
            if (seats[seat * stride + 1] > seats[highest * stride + 1]) highest = seat;
    const centreX = socketAt ? socketAt[0] : seats[highest * stride];
    const centreZ = socketAt ? socketAt[2] : seats[highest * stride + 2];
    const radius =
        metresToUnits(CONTINUOUS_MOTION.flock.perchSpreadMetres) / matrix.getMaxScaleOnAxis();
    const distancesSquared = new Float64Array(seatCount);
    const nearest: number[] = [];
    const radiusSquared = radius * radius;
    for (let seat = 0; seat < seatCount; seat += 1) {
        distancesSquared[seat] =
            (seats[seat * stride] - centreX) ** 2 + (seats[seat * stride + 2] - centreZ) ** 2;
        if (distancesSquared[seat] <= radiusSquared) nearest.push(seat);
    }
    const needsFallback = nearest.length < PERCH_SEATS.minimumSeats;
    if (needsFallback) {
        nearest.length = 0;
        for (let seat = 0; seat < seatCount; seat += 1) nearest.push(seat);
    }
    nearest.sort((left, right) => distancesSquared[left] - distancesSquared[right]);
    if (needsFallback && nearest.length > PERCH_SEATS.minimumSeats)
        nearest.length = PERCH_SEATS.minimumSeats;
    const point = new Vector3();
    return nearest.map((seat) => {
        point.fromArray(seats, seat * stride).applyMatrix4(matrix);
        return { localX: point.x, elevation: point.y, localZ: point.z };
    });
}

function rasteriseTopSeats({ parts, halfExtents, centerOffset }: IModelTemplate): Float32Array {
    const { stride } = PERCH_SEATS;
    const cell = metresToUnits(PERCH_SEATS.cellMetres);
    const originX = centerOffset.x - halfExtents.x;
    const originZ = centerOffset.z - halfExtents.z;
    const columns = Math.floor((halfExtents.x * 2) / cell) + 1;
    const rows = Math.floor((halfExtents.z * 2) / cell) + 1;
    const grid = new Float32Array(columns * rows * stride);
    for (let slot = 1; slot < grid.length; slot += stride) grid[slot] = -Infinity;
    const columnOf = (x: number): number =>
        Math.min(columns - 1, Math.max(0, Math.floor((x - originX) / cell)));
    const rowOf = (z: number): number =>
        Math.min(rows - 1, Math.max(0, Math.floor((z - originZ) / cell)));

    for (const { geometry } of parts) {
        const positions = geometry.getAttribute("position");
        const { index } = geometry;
        const triangleCount = triangleCountOf(geometry);
        for (let triangle = 0; triangle < triangleCount; triangle += 1) {
            const corner = triangle * 3;
            const first = index ? index.getX(corner) : corner;
            const second = index ? index.getX(corner + 1) : corner + 1;
            const third = index ? index.getX(corner + 2) : corner + 2;
            const ax = positions.getX(first);
            const ay = positions.getY(first);
            const az = positions.getZ(first);
            const bx = positions.getX(second);
            const by = positions.getY(second);
            const bz = positions.getZ(second);
            const cx = positions.getX(third);
            const cy = positions.getY(third);
            const cz = positions.getZ(third);

            const abX = bx - ax;
            const abY = by - ay;
            const abZ = bz - az;
            const acX = cx - ax;
            const acY = cy - ay;
            const acZ = cz - az;
            const crossX = abY * acZ - abZ * acY;
            const crossY = abZ * acX - abX * acZ;
            const crossZ = abX * acY - abY * acX;
            const length = Math.sqrt(crossX * crossX + crossY * crossY + crossZ * crossZ);
            if (length < PERCH_TRIANGLE_EPSILON) continue;
            const orientation = (crossY < 0 ? -1 : 1) / length;
            const normalX = crossX * orientation;
            const normalY = crossY * orientation;
            const normalZ = crossZ * orientation;

            const determinant = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
            if (Math.abs(determinant) < PERCH_TRIANGLE_EPSILON) continue;
            const lastRow = rowOf(Math.max(az, bz, cz));
            const lastColumn = columnOf(Math.max(ax, bx, cx));
            for (let row = rowOf(Math.min(az, bz, cz)); row <= lastRow; row += 1) {
                const z = originZ + (row + 0.5) * cell;
                for (
                    let column = columnOf(Math.min(ax, bx, cx));
                    column <= lastColumn;
                    column += 1
                ) {
                    const x = originX + (column + 0.5) * cell;
                    const weightA = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / determinant;
                    const weightB = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / determinant;
                    const weightC = 1 - weightA - weightB;
                    if (weightA < 0 || weightB < 0 || weightC < 0) continue;
                    depositPerchSeat(
                        grid,
                        row * columns + column,
                        x,
                        weightA * ay + weightB * by + weightC * cy,
                        z,
                        normalX,
                        normalY,
                        normalZ
                    );
                }
            }
        }
    }

    let seatCount = 0;
    for (let slot = 0; slot < grid.length; slot += stride) {
        if (grid[slot + 1] === -Infinity || grid[slot + 4] < STANDABLE.minimumNormalY) continue;
        grid.copyWithin(seatCount * stride, slot, slot + stride);
        seatCount += 1;
    }
    return grid.slice(0, seatCount * stride);
}

function depositPerchSeat(
    grid: Float32Array,
    cell: number,
    x: number,
    y: number,
    z: number,
    normalX: number,
    normalY: number,
    normalZ: number
): void {
    const slot = cell * PERCH_SEATS.stride;
    if (y <= grid[slot + 1]) return;
    grid[slot] = x;
    grid[slot + 1] = y;
    grid[slot + 2] = z;
    grid[slot + 3] = normalX;
    grid[slot + 4] = normalY;
    grid[slot + 5] = normalZ;
}

function expandQuantizedAttributes(geometry: BufferGeometry): void {
    for (const name of Object.keys(geometry.attributes)) {
        const attribute = geometry.attributes[name];
        if (
            attribute instanceof BufferAttribute &&
            !attribute.normalized &&
            attribute.array instanceof Float32Array
        )
            continue;

        const itemSize = attribute.itemSize;
        let values: Float32Array;
        if (attribute instanceof BufferAttribute && !attribute.normalized) {
            values = new Float32Array(attribute.array);
        } else {
            values = new Float32Array(attribute.count * itemSize);
            for (let index = 0; index < attribute.count; index += 1)
                for (let component = 0; component < itemSize; component += 1)
                    values[index * itemSize + component] = attribute.getComponent(index, component);
        }
        geometry.setAttribute(name, new BufferAttribute(values, itemSize));
    }
}

function materialRoleOf(source: Material | Material[], geometry: BufferGeometry): MaterialRole {
    const materials = asArray(source);
    const anyNamed = (pattern: RegExp) => materials.some((material) => pattern.test(material.name));
    if (!materials.some((material) => material.userData.foliage === true))
        return anyNamed(STYLE.bark.materialPattern)
            ? "bark"
            : keepsSwayWeights(geometry)
              ? "cloth"
              : "plain";

    return anyNamed(STYLE.canopy.evergreenMaterialPattern) ? "evergreen" : "foliage";
}

function applyCanopyNormals(
    geometry: BufferGeometry,
    center: Vector3,
    inverseHalfSize: Vector3
): void {
    const positions = geometry.getAttribute("position");
    const normals = geometry.getAttribute("normal");
    const blend = STYLE.canopy.sphereBlend;

    for (let index = 0; index < positions.count; index += 1) {
        let radialX = (positions.getX(index) - center.x) * inverseHalfSize.x;
        let radialY = (positions.getY(index) - center.y) * inverseHalfSize.y;
        let radialZ = (positions.getZ(index) - center.z) * inverseHalfSize.z;
        const radialLength = Math.hypot(radialX, radialY, radialZ);
        if (radialLength > 0) {
            radialX /= radialLength;
            radialY /= radialLength;
            radialZ /= radialLength;
        }
        const ownX = normals.getX(index);
        const ownY = normals.getY(index);
        const ownZ = normals.getZ(index);
        let normalX = ownX + (radialX - ownX) * blend;
        let normalY = ownY + (radialY - ownY) * blend;
        let normalZ = ownZ + (radialZ - ownZ) * blend;
        const normalLength = Math.hypot(normalX, normalY, normalZ);
        if (normalLength > 0) {
            normalX /= normalLength;
            normalY /= normalLength;
            normalZ /= normalLength;
        }
        normals.setXYZ(index, normalX, normalY, normalZ);
    }
    normals.needsUpdate = true;
}

function toStyledMaterial(
    source: Material | Material[],
    materialLibrary: MaterialLibrary,
    geometry: BufferGeometry,
    role: MaterialRole
): Material | Material[] {
    if (!Array.isArray(source) && !(source instanceof MeshStandardMaterial)) return source;
    const surface = {
        role,
        hasUvs: geometry.hasAttribute("uv"),
        hasVertexColors: carriesVertexColor(geometry),
    };
    if (!Array.isArray(source)) return materialLibrary.getStyledMaterialForSource(source, surface);

    const styledMaterials = source.map((material) =>
        material instanceof MeshStandardMaterial
            ? materialLibrary.getStyledMaterialForSource(material, surface)
            : material
    );
    return styledMaterials.length === 1 ? styledMaterials[0] : styledMaterials;
}

function keepsSwayWeights(geometry: BufferGeometry): boolean {
    const weights = geometry.getAttribute(STYLE.cloth.swayAttribute);
    if (!weights) return false;
    for (let index = 0; index < weights.count; index += 1) if (weights.getX(index) > 0) return true;
    geometry.deleteAttribute(STYLE.cloth.swayAttribute);
    return false;
}

function carriesVertexColor(geometry: BufferGeometry): boolean {
    const colors = geometry.getAttribute("color");
    if (!colors) return false;
    if (
        colors instanceof BufferAttribute &&
        colors.itemSize === 3 &&
        colors.array instanceof Float32Array
    ) {
        const values = colors.array;
        for (let offset = 0; offset < values.length; offset += 3)
            if (Math.max(values[offset], values[offset + 1], values[offset + 2]) > 0) return true;
        return false;
    }
    for (let index = 0; index < colors.count; index += 1)
        if (Math.max(colors.getX(index), colors.getY(index), colors.getZ(index)) > 0) return true;
    return false;
}

function skinnedMeshesOf(root: Object3D): SkinnedMesh[] {
    const meshes: SkinnedMesh[] = [];
    root.traverse((object) => {
        if (object instanceof SkinnedMesh) meshes.push(object);
    });
    return meshes;
}

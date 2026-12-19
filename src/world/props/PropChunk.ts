import {
    addStaticColliderSteps,
    createStaticBody,
    templateShapeCollider,
} from "@/systems/physics/RapierWorld";
import type { RigidBody, World as PhysicsWorld } from "@dimforge/rapier3d-compat";
import { Group, type Camera } from "three";
import type { IModelTemplate, IPropGroup, IWorldContext, IWorldEntity } from "@/types/world";
import type { StaticCollider } from "@/types/physics";
import type { IGameSettings } from "@/types/ui";
import { store } from "@/store/store";
import { worldTierOf } from "@/store/settingsSlice";
import { PROP_SCATTER, PROP_LAYER_RULES, PROP_TRANSFORM_STRIDE } from "@/constants/placement";
import { createSeededRandom, hashString, lerp } from "@/lib/helpers";
import { freezeTransform } from "@/lib/meshes";
import type { IPoolRange, InstancePool } from "@/world/props/InstancePool";

const MATRIX_SIZE = 16;

type ChunkDetail = "near" | "far" | "hidden";

interface IFootprintBounds {
    minimumX: number;
    maximumX: number;
    minimumZ: number;
    maximumZ: number;
}

export class PropChunk implements IWorldEntity {
    private static farTreeSettings: IGameSettings | null = null;

    private static farTreeDistance = 0;

    private static placeInstances(
        group: IPropGroup,
        template: IModelTemplate | null,
        colliders: StaticCollider[],
        footprint: IFootprintBounds
    ): Float32Array {
        const { transforms, instanceCount, footprintRadius } = group;
        const matrices = new Float32Array(template ? instanceCount * MATRIX_SIZE : 0);
        const colliderShape = group.hasCollider ? group.colliderShape : null;
        const trunkHeight = template?.trunk?.height ?? template?.height ?? 0;
        const trunkRadius = Math.min(template?.trunk?.radius ?? footprintRadius, footprintRadius);

        for (let instance = 0; instance < instanceCount; instance += 1) {
            const offset = instance * PROP_TRANSFORM_STRIDE;
            const x = transforms[offset];
            const y = transforms[offset + 1];
            const z = transforms[offset + 2];
            const yaw = transforms[offset + 3];
            const scale = transforms[offset + 4];
            const radius = footprintRadius * scale;
            if (x - radius < footprint.minimumX) footprint.minimumX = x - radius;
            if (x + radius > footprint.maximumX) footprint.maximumX = x + radius;
            if (z - radius < footprint.minimumZ) footprint.minimumZ = z - radius;
            if (z + radius > footprint.maximumZ) footprint.maximumZ = z + radius;
            if (!template) continue;

            const halfSine = Math.sin(yaw / 2);
            const doubleSine = halfSine + halfSine;
            const turn = Math.cos(yaw / 2) * doubleSine * scale;
            const diagonal = (1 - halfSine * doubleSine) * scale;
            const element = instance * MATRIX_SIZE;
            matrices[element] = diagonal;
            matrices[element + 2] = -turn;
            matrices[element + 5] = scale;
            matrices[element + 8] = turn;
            matrices[element + 10] = diagonal;
            matrices[element + 12] = x;
            matrices[element + 13] = y;
            matrices[element + 14] = z;
            matrices[element + 15] = 1;

            if (colliderShape === null) continue;
            if (colliderShape !== "cylinder") {
                const collider = templateShapeCollider(
                    colliderShape,
                    template,
                    [x, y, z],
                    yaw,
                    [scale, scale, scale],
                    false
                );
                if (collider) colliders.push(collider);
                continue;
            }

            const halfHeight = (trunkHeight * scale) / 2;
            const cylinderRadius = trunkRadius * scale;
            if (!(halfHeight > 0) || !(cylinderRadius > 0)) continue;

            colliders.push({
                kind: "cylinder",
                halfHeight,
                radius: cylinderRadius,
                at: [x, y + halfHeight, z],
                wallRunnable: false,
            });
        }

        return matrices;
    }

    readonly sceneObject = new Group();

    private readonly physicsWorld: PhysicsWorld;
    private readonly camera: Camera;
    private readonly rigidBody: RigidBody | null;
    private pendingColliders: readonly StaticCollider[];
    private readonly nearRanges: IPoolRange[] = [];
    private readonly distantRanges: IPoolRange[] = [];
    private readonly smallRanges: IPoolRange[] = [];

    private isDisposed = false;
    private detail: ChunkDetail = "hidden";
    private showsSmall = false;
    private footprintCenterX = 0;
    private footprintCenterZ = 0;
    private footprintReach = 0;
    private readonly nearEnterSquared: number;
    private readonly nearKeepSquared: number;
    private readonly smallEnterSquared: number;
    private readonly smallKeepSquared: number;

    constructor(
        context: IWorldContext,
        camera: Camera,
        groups: IPropGroup[],
        private readonly pool: InstancePool
    ) {
        this.camera = camera;
        this.physicsWorld = context.physicsWorld;
        const colliders: StaticCollider[] = [];
        const footprint: IFootprintBounds = {
            minimumX: Infinity,
            maximumX: -Infinity,
            minimumZ: Infinity,
            maximumZ: -Infinity,
        };

        for (const group of groups) {
            if (group.instanceCount === 0) continue;

            const chain = context.assetLibrary.chainOf(group.modelPath);
            const template = chain.length > 0 ? chain[0] : null;
            const matrices = PropChunk.placeInstances(group, template, colliders, footprint);
            if (!template) continue;

            if (group.isSmall && !group.isTreeline) {
                this.smallRanges.push(pool.register(chain, matrices, false, null));
                continue;
            }

            const castsShadow = group.isTreeline
                ? false
                : PROP_LAYER_RULES[group.layer].castsShadow;
            const range = pool.register(chain, matrices, castsShadow, null);
            if (chain.length > 1 || group.isTreeline) this.distantRanges.push(range);
            else this.nearRanges.push(range);
        }

        this.pendingColliders = colliders;
        this.rigidBody = colliders.length ? createStaticBody(this.physicsWorld) : null;
        freezeTransform(this.sceneObject);

        const nearDistance = this.settleFootprint(footprint);
        const { deactivationMargin, smallProps } = PROP_SCATTER;
        const nearKeep = nearDistance + deactivationMargin;
        const smallEnter = smallProps.viewDistance + this.footprintReach;
        const smallKeep = smallEnter + deactivationMargin;
        this.nearEnterSquared = nearDistance * nearDistance;
        this.nearKeepSquared = nearKeep * nearKeep;
        this.smallEnterSquared = smallEnter * smallEnter;
        this.smallKeepSquared = smallKeep * smallKeep;
        this.update();
    }

    *attachColliders(): Generator<void> {
        if (this.isDisposed || !this.rigidBody || this.pendingColliders.length === 0) return;
        const colliders = this.pendingColliders;
        this.pendingColliders = [];
        for (const step of addStaticColliderSteps(this.physicsWorld, this.rigidBody, colliders)) {
            yield step;
            if (this.isDisposed) return;
        }
        this.physicsWorld.step();
    }

    update(): void {
        if (this.isDisposed) return;
        if (!this.nearRanges.length && !this.distantRanges.length && !this.smallRanges.length)
            return;
        const cameraElements = this.camera.matrixWorld.elements;
        const offsetX = cameraElements[12] - this.footprintCenterX;
        const offsetZ = cameraElements[14] - this.footprintCenterZ;
        const distanceSquared = offsetX * offsetX + offsetZ * offsetZ;

        let detail: ChunkDetail = "near";
        if (
            distanceSquared >
            (this.detail === "near" ? this.nearKeepSquared : this.nearEnterSquared)
        ) {
            detail = this.distantDetail(distanceSquared);
        }
        const showsSmall =
            detail === "near" &&
            distanceSquared <= (this.showsSmall ? this.smallKeepSquared : this.smallEnterSquared);
        if (detail !== this.detail || showsSmall !== this.showsSmall)
            this.showDetail(detail, showsSmall);
    }

    dispose(): void {
        if (this.isDisposed) return;
        this.isDisposed = true;
        this.pendingColliders = [];
        this.showDetail("hidden", false);
        this.nearRanges.length = 0;
        this.distantRanges.length = 0;
        this.smallRanges.length = 0;
        if (this.rigidBody) this.physicsWorld.removeRigidBody(this.rigidBody);
    }

    private distantDetail(distanceSquared: number): ChunkDetail {
        if (!this.distantRanges.length) return "hidden";
        const settings = store.getState().settings.values;
        if (settings !== PropChunk.farTreeSettings) {
            PropChunk.farTreeSettings = settings;
            PropChunk.farTreeDistance = worldTierOf(settings).farTreeDistance;
        }
        const farReach =
            PropChunk.farTreeDistance +
            this.footprintReach +
            (this.detail === "hidden" ? 0 : PROP_SCATTER.deactivationMargin);
        return distanceSquared <= farReach * farReach ? "far" : "hidden";
    }

    private showDetail(detail: ChunkDetail, showsSmall: boolean): void {
        const previous = this.detail;
        const isNear = detail === "near";
        const isVisible = detail !== "hidden";
        if (showsSmall !== this.showsSmall)
            for (const range of this.smallRanges) this.pool.show(range, showsSmall, true);
        if (isNear !== (previous === "near"))
            for (const range of this.nearRanges) this.pool.show(range, isNear, true);
        if (isVisible !== (previous !== "hidden"))
            for (const range of this.distantRanges) this.pool.show(range, isVisible, true);
        this.detail = detail;
        this.showsSmall = showsSmall;
    }

    private settleFootprint({ minimumX, maximumX, minimumZ, maximumZ }: IFootprintBounds): number {
        if (minimumX > maximumX) return Infinity;

        this.footprintCenterX = (minimumX + maximumX) / 2;
        this.footprintCenterZ = (minimumZ + maximumZ) / 2;
        this.footprintReach = Math.hypot(maximumX - minimumX, maximumZ - minimumZ) / 2;

        const jitterSeed = hashString(
            `${this.footprintCenterX.toFixed(1)},${this.footprintCenterZ.toFixed(1)}`
        );
        const jitterRatio = createSeededRandom(jitterSeed)();
        return (
            PROP_SCATTER.activationRadius *
                lerp(
                    1 - PROP_SCATTER.activationJitter,
                    1 + PROP_SCATTER.activationJitter,
                    jitterRatio
                ) +
            this.footprintReach
        );
    }
}

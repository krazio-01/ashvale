import {
    Box3,
    CatmullRomCurve3,
    InstancedBufferAttribute,
    DynamicDrawUsage,
    LineCurve3,
    Euler,
    Group,
    InstancedMesh,
    Matrix4,
    Mesh,
    MeshStandardMaterial,
    Quaternion,
    TubeGeometry,
    Vector3,
} from "three";
import type { Vector3Tuple } from "three";
import type { RigidBody } from "@dimforge/rapier3d-compat";
import {
    clamp,
    createSeededRandom,
    FULL_TURN,
    hashString,
    lerp,
    mirroredYaw,
    QUARTER_TURN,
    randomOffset,
    type RandomSource,
} from "@/lib/helpers";
import { COLOR_SIZE, freezeTransform, worldPointOf } from "@/lib/meshes";
import { yawFrame, type ISegmentFrame } from "@/lib/lineGeometry";
import {
    metresToUnits,
    GATE_RULES,
    GAP_CROSSING,
    TERRAIN,
    GRAVITY_MAGNITUDE,
} from "@/constants/world";
import { HITSTOP } from "@/constants/combat";
import { PROP_LAYER_RULES } from "@/constants/placement";
import type { EffectCueId } from "@/constants/effects";
import {
    BRIDGE_DEMAND,
    CROSSING_SPAN,
    JUMP_CLIMB,
    PLAYER,
    PLAYER_MOTOR_TUNING,
    SPRINT_JUMP_REACH,
    gapCountOf,
} from "@/constants/player";
import {
    createStaticColliders,
    templateBoxCollider,
    templateShapeCollider,
} from "@/systems/physics/RapierWorld";

import { PuzzleSwitch, type Interactable } from "@/world/Interactables";
import { ruleShapeAt } from "@/world/FeatureRules";
import { pitTransmissionAt } from "@/world/terrain/TerrainMaterials";
import type { ISceneMesh } from "@/world/composition/pieces/ScenePieceKind";
import type { ICombatEventMap } from "@/events/CombatEvents";
import { emitEffectCue } from "@/events/WorldEvents";
import type { IWorldEventMap } from "@/events/WorldEvents";
import type { ICombatant } from "@/types/combat";
import type {
    IFeatureRules,
    IModelTemplate,
    IWorldContext,
    IWorldEntity,
    PropColliderShape,
} from "@/types/world";
import { yawedPointX, yawedPointZ } from "@/lib/groundBoxes";
import type { StaticCollider } from "@/types/physics";
import type { ISceneMarker, SceneMarkerKind } from "@/types/scenes";

interface IObstacleSpawn {
    context: IWorldContext;
    marker: ISceneMarker;
    markers: readonly ISceneMarker[];
    detachedMeshes: readonly ISceneMesh[];
    center: Vector3Tuple;
    cellSize: number;
    groundAt: (x: number, z: number) => number;
    addInteractable: (interactable: Interactable) => void;
    rules: readonly IFeatureRules[];
}

interface IFootholdPose {
    along: number;
    lift: number;
    across: number;
    turn: number;
    tilt: number;
}

interface ICrossingMeasure {
    reach: number;
    footLength: number;
    footHeight: number;
    nextRandom: RandomSource;
    span: number;
}

interface IPiecePlacement {
    matrix: Matrix4;
    at: Vector3Tuple;
    yaw: number;
    tint?: number;
}

type ObstacleFactory = (spawn: IObstacleSpawn) => Obstacle;

type RopeMesh = Mesh<TubeGeometry, MeshStandardMaterial>;

interface IBridgeRun {
    middle: number;
    beamIndices: number[];
    hangers: RopeMesh[];
    fallSeconds: number;
}

abstract class Obstacle implements IWorldEntity {
    readonly sceneObject = new Group();

    constructor(protected readonly context: IWorldContext) {
        freezeTransform(this.sceneObject);
    }

    abstract dispose(): void;
}

abstract class GateBarrier extends Obstacle {
    private static coverOf(
        context: IWorldContext,
        meshes: readonly ISceneMesh[],
        center: Vector3Tuple
    ): Group {
        const cover = new Group();
        cover.position.set(center[0], 0, center[2]);
        for (const { model, matrix, layer } of meshes) {
            const template = context.assetLibrary.getTemplate(model);
            if (!template) continue;
            for (const part of template.parts) {
                const { geometry, material } = part;
                const sourceMaterial =
                    Array.isArray(material) && !geometry.groups.length ? material[0] : material;
                if (
                    !sourceMaterial ||
                    (Array.isArray(sourceMaterial) && sourceMaterial.length === 0)
                )
                    continue;
                const mesh = new Mesh(
                    geometry,
                    context.materialLibrary.getPlainMeshCopies(sourceMaterial)
                );
                mesh.matrix.copy(matrix);
                mesh.matrixAutoUpdate = false;
                mesh.castShadow = PROP_LAYER_RULES[layer].castsShadow;
                mesh.receiveShadow = true;
                cover.add(mesh);
            }
        }
        return cover;
    }

    private static localBoundsOf(cover: Group, marker: ISceneMarker): Box3 {
        const toLocal = new Matrix4()
            .makeRotationY(-marker.yaw)
            .multiply(new Matrix4().makeTranslation(-marker.localX, 0, -marker.localZ));
        const bounds = new Box3();
        const localChildBox = new Box3();
        const childToLocal = new Matrix4();
        for (const child of cover.children) {
            if (!(child instanceof Mesh)) continue;
            if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
            const box = child.geometry.boundingBox;
            if (box) {
                childToLocal.multiplyMatrices(toLocal, child.matrix);
                bounds.union(localChildBox.copy(box).applyMatrix4(childToLocal));
            }
        }
        return bounds;
    }

    protected readonly origin: Vector3;
    protected readonly door: Group;
    protected readonly bounds: Box3;
    protected readonly doorHeight: number;
    private barrier: RigidBody | null;
    private readonly passableProgress: number;
    private openProgress = 0;
    private isOpening = false;

    constructor({ context, marker, detachedMeshes, center }: IObstacleSpawn) {
        super(context);
        const [x, y, z] = worldPointOf(marker, center);
        this.origin = new Vector3(x, y, z);
        this.door = GateBarrier.coverOf(context, detachedMeshes, center);
        this.bounds = GateBarrier.localBoundsOf(this.door, marker);
        this.doorHeight = Math.max(0, this.bounds.max.y - y);
        const middle = this.bounds.getCenter(new Vector3());
        const cos = Math.cos(marker.yaw);
        const sin = Math.sin(marker.yaw);
        const size = this.bounds.getSize(new Vector3());
        this.sceneObject.add(this.door);
        this.barrier = null;
        if (size.x > 0 && size.z > 0 && this.doorHeight > 0) {
            this.barrier = createStaticColliders(context.physicsWorld, [
                {
                    kind: "cuboid",
                    at: [
                        yawedPointX(x, middle.x, middle.z, cos, sin),
                        y + this.doorHeight / 2,
                        yawedPointZ(z, middle.x, middle.z, cos, sin),
                    ],
                    halfExtents: [size.x / 2, this.doorHeight / 2, size.z / 2],
                    yaw: marker.yaw,
                    wallRunnable: false,
                },
            ]);
        }
        this.passableProgress = this.barrier
            ? Math.max(0, 1 - PLAYER_MOTOR_TUNING.autostepMaxHeight / this.doorHeight)
            : 0;
    }

    protected get isOpen(): boolean {
        return this.isOpening;
    }

    update(deltaSeconds: number): void {
        if (!this.isOpening || !this.door.visible) return;
        this.openProgress = Math.min(this.openProgress + deltaSeconds / GATE_RULES.openSeconds, 1);
        this.showOpening(this.openProgress);
        if (this.openProgress >= this.passableProgress) this.removeBarrier();
        this.door.visible = this.openProgress < 1;
    }

    dispose(): void {
        this.removeBarrier();
    }

    protected open(): void {
        if (this.isOpening) return;
        this.isOpening = true;
        this.context.events.emit("gateOpened", { point: this.origin });
    }

    protected showOpening(progress: number): void {
        this.door.position.y = -this.doorHeight * progress;
    }

    private removeBarrier(): void {
        if (!this.barrier) return;
        this.context.physicsWorld.removeRigidBody(this.barrier);
        this.barrier = null;
    }
}

class PuzzleGate extends GateBarrier {
    private unlitSwitches: number;

    constructor(spawn: IObstacleSpawn) {
        super(spawn);
        const { context, marker, markers, center, addInteractable } = spawn;
        const switches = markers.filter(
            (candidate) =>
                candidate.kind === "puzzleSwitch" && candidate.sceneIndex === marker.sceneIndex
        );
        this.unlitSwitches = switches.length;
        for (const switchMarker of switches)
            addInteractable(
                new PuzzleSwitch(context, switchMarker, center, () => this.lightSwitch())
            );
        if (this.unlitSwitches === 0) this.open();
    }

    private lightSwitch(): void {
        this.unlitSwitches -= 1;
        if (this.unlitSwitches === 0) this.open();
    }
}

class SecretWall extends GateBarrier {
    private static readonly scratchLocal = new Vector3();

    private readonly cosYaw: number;
    private readonly sinYaw: number;
    private readonly strike: IWorldEventMap["propStruck"];
    private readonly unsubscribe: () => void;
    private strikes: number;
    private lastSwingId: number;

    constructor(spawn: IObstacleSpawn) {
        super(spawn);
        const { context, marker } = spawn;
        this.cosYaw = Math.cos(marker.yaw);
        this.sinYaw = Math.sin(marker.yaw);
        this.strike = { point: new Vector3(), direction: new Vector3(), impact: "heavy" };
        this.strikes = 0;
        this.lastSwingId = -1;
        this.unsubscribe = context.events.on("weaponSwept", (swept) => this.onSwept(swept));
    }

    override dispose(): void {
        this.unsubscribe();
        super.dispose();
    }

    private onSwept({ attacker, segment, swingId }: ICombatEventMap["weaponSwept"]): void {
        if (this.isOpen || attacker.team !== "player" || swingId === this.lastSwingId) return;
        const reach = segment.radius + metresToUnits(GATE_RULES.strikeReachMetres);
        const local = SecretWall.scratchLocal.subVectors(segment.end, this.origin);
        const across = local.x * this.cosYaw - local.z * this.sinYaw;
        const depth = local.x * this.sinYaw + local.z * this.cosYaw;
        if (
            across < this.bounds.min.x - reach ||
            across > this.bounds.max.x + reach ||
            depth < this.bounds.min.z - reach ||
            depth > this.bounds.max.z + reach ||
            segment.end.y < this.origin.y - reach ||
            segment.end.y > this.bounds.max.y + reach
        )
            return;

        this.lastSwingId = swingId;
        this.strikes += 1;
        const breaks = this.strikes >= GATE_RULES.strikesToBreak;
        this.strike.impact = breaks ? "finisher" : "heavy";
        this.strike.point.copy(segment.end);
        this.strike.direction.subVectors(attacker.position, segment.end).setY(0).normalize();
        this.context.events.emit("propStruck", this.strike);
        this.context.timeDilation.hitstop(attacker, HITSTOP.frames[this.strike.impact].attacker);
        if (breaks) this.open();
    }
}

class PlacedPieces {
    private static readonly hidden = new Matrix4().makeScale(0, 0, 0);

    private static readonly scratchEuler = new Euler();
    private static readonly scratchRotation = new Quaternion();
    private static readonly scratchOffset = new Vector3();
    private static readonly scratchOrigin = new Vector3();
    private static readonly scratchScale = new Vector3();
    private static readonly fallReach = (GRAVITY_MAGNITUDE * GAP_CROSSING.fallSeconds ** 2) / 2;

    private readonly matrices: InstancedBufferAttribute;
    private firstChanged = Infinity;
    private lastChanged = -1;
    readonly meshes: InstancedMesh[];
    private readonly bodies: (RigidBody | null)[];

    constructor(
        private readonly context: IWorldContext,
        private readonly template: IModelTemplate,
        private readonly scale: number,
        private readonly placements: readonly IPiecePlacement[],
        private readonly colliderShape: PropColliderShape | null
    ) {
        const tints = new Float32Array(placements.length * COLOR_SIZE);
        for (const [index, { tint = 1 }] of placements.entries())
            tints.fill(tint, index * COLOR_SIZE, (index + 1) * COLOR_SIZE);
        const instanceColor = new InstancedBufferAttribute(tints, COLOR_SIZE);
        this.matrices = new InstancedBufferAttribute(
            new Float32Array(placements.length * 16),
            16
        ).setUsage(DynamicDrawUsage);
        this.meshes = template.parts.map((part) => {
            const mesh = new InstancedMesh(part.geometry, part.material, 0);
            mesh.instanceMatrix = this.matrices;
            mesh.count = placements.length;
            mesh.instanceColor = instanceColor;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            freezeTransform(mesh);
            return mesh;
        });
        this.bodies = new Array<RigidBody | null>(placements.length).fill(null);
        for (const index of placements.keys()) this.restore(index);
        this.flushMatrices();
        for (const mesh of this.meshes) {
            mesh.computeBoundingSphere();
            if (mesh.boundingSphere) mesh.boundingSphere.radius += PlacedPieces.fallReach;
        }
    }

    static measure(template: IModelTemplate, scale: number, lengthwise: boolean) {
        const longX = template.halfExtents.x >= template.halfExtents.z;
        const long = Math.max(template.halfExtents.x, template.halfExtents.z) * 2 * scale;
        const short = Math.min(template.halfExtents.x, template.halfExtents.z) * 2 * scale;
        return {
            length: lengthwise ? long : short,
            width: lengthwise ? short : long,
            baseTurn: longX === lengthwise ? QUARTER_TURN : 0,
        };
    }

    static place(
        template: IModelTemplate,
        scale: number,
        centre: Vector3,
        yaw: number,
        tilt: number,
        topElevation: number,
        stretch: Vector3Tuple = [1, 1, 1]
    ): IPiecePlacement {
        const rotation = PlacedPieces.scratchRotation.setFromEuler(
            PlacedPieces.scratchEuler.set(tilt, yaw, 0, "YXZ")
        );
        const [stretchX, stretchY, stretchZ] = stretch;
        const offset = PlacedPieces.scratchOffset
            .copy(template.centerOffset)
            .multiply(PlacedPieces.scratchScale.set(stretchX, stretchY, stretchZ))
            .multiplyScalar(scale)
            .applyQuaternion(rotation);
        const origin = PlacedPieces.scratchOrigin
            .set(centre.x, topElevation - template.halfExtents.y * scale * stretchY, centre.z)
            .sub(offset);
        return {
            matrix: new Matrix4().compose(
                origin,
                rotation,
                PlacedPieces.scratchScale.set(scale * stretchX, scale * stretchY, scale * stretchZ)
            ),
            at: origin.toArray(),
            yaw,
        };
    }

    restore(index: number): void {
        const placement = this.placements[index];
        this.show(index, placement.matrix);
        if (this.bodies[index] || !this.colliderShape) return;
        const collider = templateShapeCollider(
            this.colliderShape,
            this.template,
            placement.at,
            placement.yaw,
            [this.scale, this.scale, this.scale],
            false
        );
        this.bodies[index] = collider
            ? createStaticColliders(this.context.physicsWorld, [collider])
            : null;
    }

    release(index: number): void {
        const body = this.bodies[index];
        if (!body) return;
        this.context.physicsWorld.removeRigidBody(body);
        this.bodies[index] = null;
    }

    show(index: number, matrix: Matrix4): void {
        matrix.toArray(this.matrices.array, index * 16);
        this.firstChanged = Math.min(this.firstChanged, index);
        this.lastChanged = Math.max(this.lastChanged, index);
    }

    flushMatrices(): void {
        if (this.lastChanged < 0) return;
        const start = this.firstChanged * 16;
        const end = (this.lastChanged + 1) * 16;
        this.matrices.addUpdateRange(start, end - start);
        this.matrices.needsUpdate = true;
        this.firstChanged = Infinity;
        this.lastChanged = -1;
    }

    hide(index: number): void {
        this.show(index, PlacedPieces.hidden);
    }

    placementOf(index: number): IPiecePlacement {
        return this.placements[index];
    }

    dispose(): void {
        for (const index of this.bodies.keys()) this.release(index);
        for (const mesh of this.meshes) mesh.dispose();
    }
}

abstract class GapCrossing extends Obstacle {
    protected readonly origin: Vector3;
    protected readonly frame: ISegmentFrame;
    protected readonly reach: number;
    protected readonly footholds: PlacedPieces | null;
    protected readonly poses: readonly IFootholdPose[];
    protected readonly footWidth: number;
    protected readonly footLength: number;
    protected readonly footHeight: number;
    private readonly nearElevation: number;
    private readonly farElevation: number;

    constructor(
        spawn: IObstacleSpawn,
        lengthwise: boolean,
        colliderShape: PropColliderShape,
        layOut: (measure: ICrossingMeasure) => IFootholdPose[]
    ) {
        super(spawn.context);
        const { context, marker, center, cellSize, groundAt, detachedMeshes } = spawn;
        const [x, , z] = worldPointOf(marker, center);
        this.origin = new Vector3(x, 0, z);
        this.frame = yawFrame(marker.yaw);
        const groundAlong = (along: number) =>
            groundAt(x + this.frame.alongX * along, z + this.frame.alongZ * along);
        const halfSpan = ruleShapeAt(spawn.rules, "jump", marker.localX, marker.localZ).halfDepth;
        const outer = halfSpan + TERRAIN.linkStepFaceWidth + cellSize * 2;
        const probeSteps = Math.ceil((outer - halfSpan) / GAP_CROSSING.rimProbeUnits);
        this.nearElevation = groundAlong(-outer);
        this.farElevation = groundAlong(outer);
        const rimOf = (side: number, bank: number) => {
            const threshold = bank - JUMP_CLIMB.stepRise * GAP_CROSSING.rimDropOfStepRise;
            for (let step = 0; step < probeSteps; step += 1) {
                const along = outer - step * GAP_CROSSING.rimProbeUnits;
                if (groundAlong(side * along) < threshold) return along;
            }
            return halfSpan;
        };
        this.reach = Math.max(rimOf(-1, this.nearElevation), rimOf(1, this.farElevation)) * 2;
        this.origin.y = this.walkElevationAt(0);

        const [foothold] = detachedMeshes;
        const template = foothold ? context.assetLibrary.getTemplate(foothold.model) : null;
        if (!foothold || !template) {
            this.poses = [];
            this.footholds = null;
            this.footWidth = 0;
            this.footLength = 0;
            this.footHeight = 0;
            return;
        }
        const scale = foothold.matrix.getMaxScaleOnAxis();
        const { length, width, baseTurn } = PlacedPieces.measure(template, scale, lengthwise);
        this.footWidth = width;
        this.footLength = length;
        this.footHeight = template.halfExtents.y * 2 * scale;
        this.poses = layOut({
            reach: this.reach,
            footLength: length,
            footHeight: this.footHeight,
            nextRandom: createSeededRandom(hashString(`${marker.localX}:${marker.localZ}`)),
            span: halfSpan * 2,
        });
        this.footholds = new PlacedPieces(
            context,
            template,
            scale,
            this.poses.map((pose) => {
                const point = this.pointAt(pose.along, pose.across);
                return PlacedPieces.place(
                    template,
                    scale,
                    point,
                    marker.yaw + baseTurn + pose.turn,
                    pose.tilt,
                    point.y + pose.lift
                );
            }),
            colliderShape
        );
        this.sceneObject.add(...this.footholds.meshes);
    }

    dispose(): void {
        this.footholds?.dispose();
    }

    protected walkElevationAt(along: number): number {
        return lerp(this.nearElevation, this.farElevation, along / this.reach + 0.5);
    }

    protected pointAt(along: number, across: number): Vector3 {
        return new Vector3(
            this.origin.x + this.frame.alongX * along + this.frame.acrossX * across,
            this.walkElevationAt(along),
            this.origin.z + this.frame.alongZ * along + this.frame.acrossZ * across
        );
    }
}

class GorgeLedge extends GapCrossing {
    private readonly columns: PlacedPieces | null;
    private readonly columnBody: RigidBody | null;

    constructor(spawn: IObstacleSpawn) {
        super(spawn, true, "hull", ({ reach, footLength, footHeight, nextRandom }) => {
            const gap = SPRINT_JUMP_REACH * GAP_CROSSING.ledgeGapOfSprintJump;
            const run = (reach - gap) / 2;
            const pitch = footLength * GAP_CROSSING.ledgePitchOfLength;
            const perRun = Math.max(Math.ceil((run - footLength) / pitch), 1) + 1;
            return [-1, 1].flatMap((end) =>
                Array.from({ length: perRun }, (_, index) => ({
                    along: -end * spreadAlong(-reach / 2, run, footLength, perRun, index),
                    lift: randomOffset(nextRandom, footHeight * GAP_CROSSING.ledgeLiftOfFoot),
                    across: 0,
                    turn:
                        index === perRun - 1
                            ? 0
                            : randomOffset(nextRandom, GAP_CROSSING.ledgeTurnRadians),
                    tilt: 0,
                }))
            );
        });
        const columns = this.raiseSupports(spawn);
        this.columns = columns?.pieces ?? null;
        this.columnBody = columns?.body ?? null;
        if (this.columns) this.sceneObject.add(...this.columns.meshes);
    }

    override dispose(): void {
        super.dispose();
        this.columns?.dispose();
        if (this.columnBody) this.context.physicsWorld.removeRigidBody(this.columnBody);
    }

    private wallAlongAt(
        side: number,
        level: number,
        groundAt: (x: number, z: number) => number
    ): number {
        const outer = this.reach / 2 + GAP_CROSSING.supportReachMarginUnits;
        let along = outer;
        while (along > 0) {
            const point = this.pointAt(side * along, 0);
            if (groundAt(point.x, point.z) < level) return along;
            along -= GAP_CROSSING.rimProbeUnits;
        }
        return 0;
    }

    private raiseSupports(
        spawn: IObstacleSpawn
    ): { pieces: PlacedPieces; body: RigidBody | null } | null {
        const { context, groundAt, marker } = spawn;
        const [foothold, rockMesh = foothold] = spawn.detachedMeshes;
        const template = rockMesh ? context.assetLibrary.getTemplate(rockMesh.model) : null;
        if (!rockMesh || !template) return null;
        const scale = rockMesh.matrix.getMaxScaleOnAxis();
        const {
            length: rockLength,
            width: rockWidth,
            baseTurn,
        } = PlacedPieces.measure(template, scale, true);
        const rockHeight = template.halfExtents.y * 2 * scale;
        const alongOnX = template.halfExtents.x >= template.halfExtents.z;
        const nextRandom = createSeededRandom(
            hashString(`${marker.localX}:${marker.localZ}:support`)
        );
        const { support } = GAP_CROSSING;
        const rim = this.walkElevationAt(-this.reach / 2);
        const placements: IPiecePlacement[] = [];
        const colliders: StaticCollider[] = [];
        for (const end of [-1, 1]) {
            let nearest = Infinity;
            let stoneTop = -Infinity;
            let floor = Infinity;
            for (const { along, across } of this.poses) {
                if (along * end <= 0) continue;
                nearest = Math.min(nearest, Math.abs(along));
                stoneTop = Math.max(stoneTop, this.walkElevationAt(along));
                for (let share = -0.5; share <= 0.5; share += 0.5) {
                    const point = this.pointAt(along + share * this.footLength, across);
                    floor = Math.min(floor, groundAt(point.x, point.z));
                }
            }
            if (nearest === Infinity) continue;
            const innerEdge = nearest - this.footLength / 2;
            const span = this.reach / 2 - innerEdge;
            if (stoneTop - floor <= this.footHeight * support.groundedOfFoot) continue;
            const shelfTop = stoneTop - this.footHeight * support.topBelowStone;
            const rootDepth = Math.min(shelfTop - floor, support.rootDepthOfSpan * span);
            const tipThickness = Math.max(
                this.footHeight * support.tipOfFoot,
                rockHeight * support.thinnestStretch
            );
            const fullThickness = rockHeight * support.heightStretch;
            const width = this.footWidth * support.widthOfFoot;
            let layerTop = shelfTop;
            for (let layer = 0; layer < support.layersMost; layer += 1) {
                const depthShare = Math.min((shelfTop - layerTop) / rootDepth, 1);
                const thickness = lerp(tipThickness, fullThickness, depthShare);
                const bottom = layerTop - thickness;
                const setback =
                    span * depthShare * (1 + randomOffset(nextRandom, support.setbackJitter));
                const innerEnd =
                    innerEdge + clamp(setback, 0, span - rockLength * support.shortestOfRock);
                const rootEnd =
                    this.wallAlongAt(end, layerTop, groundAt) + rockLength * support.sinkOfRock;
                const length = rootEnd - innerEnd;
                if (length > rockLength * support.shortestOfRock) {
                    const count = Math.max(
                        1,
                        Math.round(length / (rockLength * support.pieceOfRock))
                    );
                    const pieceLength = length / (1 + (count - 1) * (1 - support.pieceOverlap));
                    const alongStretch = pieceLength / rockLength;
                    const acrossStretch = width / rockWidth;
                    const stretch: Vector3Tuple = alongOnX
                        ? [alongStretch, thickness / rockHeight, acrossStretch]
                        : [acrossStretch, thickness / rockHeight, alongStretch];
                    for (let piece = 0; piece < count; piece += 1) {
                        const along =
                            end *
                            (innerEnd +
                                pieceLength / 2 +
                                piece * pieceLength * (1 - support.pieceOverlap));
                        const yaw = marker.yaw + baseTurn + ((layer + piece) % 2) * Math.PI;
                        const centre = this.pointAt(along, 0);
                        const placed = PlacedPieces.place(
                            template,
                            scale,
                            centre,
                            yaw,
                            0,
                            layerTop,
                            stretch
                        );
                        const body = templateBoxCollider(
                            template,
                            placed.at,
                            yaw,
                            [stretch[0] * scale, stretch[1] * scale, stretch[2] * scale],
                            false
                        );
                        if (body) colliders.push(body);
                        placements.push({
                            ...placed,
                            tint:
                                support.shade *
                                pitTransmissionAt(
                                    (rim - (layerTop - thickness / 2)) / (rim - floor)
                                ),
                        });
                    }
                }
                layerTop = bottom + thickness * support.overlapOfLayer;
                if (bottom <= shelfTop - rootDepth) break;
            }
        }
        return placements.length
            ? {
                  pieces: new PlacedPieces(context, template, scale, placements, null),
                  body: colliders.length
                      ? createStaticColliders(context.physicsWorld, colliders)
                      : null,
              }
            : null;
    }
}

class CollapsingBridge extends GapCrossing {
    private static readonly drop = new Matrix4();
    private static readonly spin = new Matrix4();

    private readonly posts: PlacedPieces | null;
    private readonly ropes: RopeMesh[];
    private readonly spans: [number, number][];
    private readonly beams: PlacedPieces | null;
    private readonly runs: IBridgeRun[];
    private readonly fallSeconds: number[];
    private readonly riders: ICombatant[] = [];
    private readonly cuePoint = new Vector3();
    private readonly deckRider = { isOnDeck: false, along: 0 };
    private firstUnfinished = 0;
    private trembledCount = 0;
    private front = -Infinity;
    private direction = 1;
    private idleSeconds = 0;
    private elapsedSeconds = 0;

    constructor(spawn: IObstacleSpawn) {
        super(spawn, false, "cuboid", ({ reach, span, footLength, nextRandom }) => {
            const { gapUnits, shortestRunUnits, endRunUnits } = BRIDGE_DEMAND;
            const gapCount = gapCountOf(CROSSING_SPAN, span);
            const stretch =
                (reach - gapCount * gapUnits) /
                (2 * endRunUnits + (gapCount - 1) * shortestRunUnits);
            const pitch = footLength + metresToUnits(GAP_CROSSING.plankGapMetres);
            const poses: IFootholdPose[] = [];
            let start = -reach / 2;
            for (let runIndex = 0; runIndex <= gapCount; runIndex += 1) {
                const isEnd = runIndex === 0 || runIndex === gapCount;
                const run = (isEnd ? endRunUnits : shortestRunUnits) * stretch;
                const perRun = Math.max(Math.floor((run - footLength) / pitch) + 1, 1);
                for (let index = 0; index < perRun; index += 1)
                    poses.push({
                        along: spreadAlong(start, run, footLength, perRun, index),
                        lift: 0,
                        across: 0,
                        turn: randomOffset(nextRandom, GAP_CROSSING.plankTurnRadians),
                        tilt: randomOffset(nextRandom, GAP_CROSSING.plankTiltRadians),
                    });
                start += run + gapUnits;
            }
            return poses;
        });
        this.fallSeconds = this.poses.map(() => -1);
        this.spans = [];
        for (const [index, { along }] of this.poses.entries())
            if (index > 0 && along - this.poses[index - 1].along < BRIDGE_DEMAND.gapUnits / 2)
                this.spans[this.spans.length - 1][1] = along;
            else this.spans.push([along, along]);
        const [plank, post] = spawn.detachedMeshes;
        const template = post ? spawn.context.assetLibrary.getTemplate(post.model) : null;
        const plankTemplate = plank ? spawn.context.assetLibrary.getTemplate(plank.model) : null;
        const posts =
            post && template
                ? this.placePosts(spawn, template, post.matrix.getMaxScaleOnAxis())
                : null;
        this.posts = posts?.pieces ?? null;
        const sag = posts ? this.ropeSagFor(posts.ropeAnchors) : 0;
        this.ropes = posts ? this.hangRopes(posts.ropeAnchors, sag) : [];
        const rig =
            posts && plank && plankTemplate
                ? this.rigRuns(
                      spawn,
                      plankTemplate,
                      plank.matrix.getMaxScaleOnAxis(),
                      posts.ropeAnchors,
                      sag
                  )
                : null;
        this.beams = rig?.beams ?? null;
        this.runs = rig?.runs ?? [];
        if (this.posts) this.sceneObject.add(...this.posts.meshes);
        if (this.beams) this.sceneObject.add(...this.beams.meshes);
        this.sceneObject.add(...this.ropes);
        for (const { hangers } of this.runs)
            for (const hanger of hangers) this.sceneObject.add(hanger);
    }

    update(deltaSeconds: number): void {
        const footholds = this.footholds;
        if (!footholds) return;
        this.locateRider();
        const { isOnDeck, along: riding } = this.deckRider;
        if (!isOnDeck) {
            if (this.front === -Infinity) return;
            this.front += BRIDGE_DEMAND.collapseSpeed * deltaSeconds;
            this.idleSeconds += deltaSeconds;
            if (this.idleSeconds >= GAP_CROSSING.resetSeconds) {
                this.reset();
                return;
            }
        } else {
            if (this.idleSeconds > 0) this.reset();
            this.idleSeconds = 0;
            if (this.front === -Infinity) {
                this.direction = riding > 0 ? -1 : 1;
                this.front = this.direction * riding - this.startLeadFrom(riding);
            } else this.front += BRIDGE_DEMAND.collapseSpeed * deltaSeconds;
        }
        this.elapsedSeconds += deltaSeconds;
        const tellFront = this.front + BRIDGE_DEMAND.tellReachUnits;
        while (this.trembledCount < this.poses.length) {
            const index = this.plankAt(this.trembledCount);
            if (this.direction * this.poses[index].along >= tellFront) break;
            this.trembledCount += 1;
            this.emitPlankCue(footholds, index, "plankTell");
        }
        for (let order = this.firstUnfinished; order < this.trembledCount; order += 1) {
            const index = this.plankAt(order);
            const travel = this.direction * this.poses[index].along;
            const falling = this.fallSeconds[index];
            if (falling < 0) {
                if (travel >= this.front) {
                    this.tremblePlank(
                        footholds,
                        index,
                        (tellFront - travel) / BRIDGE_DEMAND.tellReachUnits
                    );
                    continue;
                }
                footholds.release(index);
                this.emitPlankCue(footholds, index, "plankBreak");
            }
            const seconds = Math.max(falling, 0) + deltaSeconds;
            this.fallSeconds[index] = seconds;
            this.dropPlank(footholds, index, seconds);
            if (seconds >= GAP_CROSSING.fallSeconds) this.firstUnfinished = order + 1;
        }
        footholds.flushMatrices();
        this.dropRuns(deltaSeconds);
    }

    override dispose(): void {
        super.dispose();
        this.posts?.dispose();
        this.beams?.dispose();
        for (const { hangers } of this.runs)
            for (const hanger of hangers) hanger.geometry.dispose();
        for (const rope of this.ropes) rope.geometry.dispose();
        const material = this.ropes[0]?.material;
        if (material) this.context.materialLibrary.release(material);
    }

    private placePosts(
        spawn: IObstacleSpawn,
        template: IModelTemplate,
        scale: number
    ): { pieces: PlacedPieces; ropeAnchors: Vector3[] } {
        const { length, width, baseTurn } = PlacedPieces.measure(template, scale, false);
        const along = this.reach / 2 + length / 2 + metresToUnits(GAP_CROSSING.postInsetMetres);
        const across = this.footWidth / 2 + width / 2;
        const height = template.halfExtents.y * 2 * scale;
        const crossLineYaw = spawn.marker.yaw + QUARTER_TURN;
        const spots = [-1, 1].flatMap((end) =>
            [-1, 1].map((side) => {
                const point = this.pointAt(end * along, side * across);
                let yaw = spawn.marker.yaw + baseTurn;
                if (side > 0) yaw = mirroredYaw(yaw, template.leanAngle, spawn.marker.yaw);
                if (end > 0) yaw = mirroredYaw(yaw, template.leanAngle, crossLineYaw);
                const radius = Math.max(length, width) / 2;
                const lowest = Math.min(
                    ...[
                        [0, 0],
                        [1, 0],
                        [-1, 0],
                        [0, 1],
                        [0, -1],
                    ].map(([alongShare, acrossShare]) =>
                        spawn.groundAt(
                            point.x +
                                radius *
                                    (alongShare * this.frame.alongX +
                                        acrossShare * this.frame.acrossX),
                            point.z +
                                radius *
                                    (alongShare * this.frame.alongZ +
                                        acrossShare * this.frame.acrossZ)
                        )
                    )
                );
                return { point: point.setY(lowest), yaw };
            })
        );
        return {
            pieces: new PlacedPieces(
                spawn.context,
                template,
                scale,
                spots.map(({ point, yaw }) =>
                    PlacedPieces.place(template, scale, point, yaw, 0, point.y + height)
                ),
                "hull"
            ),
            ropeAnchors: spots.map(({ point }) =>
                point.clone().setY(point.y + height * GAP_CROSSING.ropeHeightOfPost)
            ),
        };
    }

    private alongOf(point: Vector3): number {
        return (
            (point.x - this.origin.x) * this.frame.alongX +
            (point.z - this.origin.z) * this.frame.alongZ
        );
    }

    private ropeSagFor(anchors: readonly Vector3[]): number {
        const sides = anchors.length / 2;
        const startAlong = this.alongOf(anchors[0]);
        const spanAlong = this.alongOf(anchors[sides]) - startAlong;
        const deckTop = Math.max(
            this.walkElevationAt(-this.reach / 2),
            this.walkElevationAt(this.reach / 2)
        );
        const roomUnderRope =
            Math.min(...anchors.map(({ y }) => y)) -
            deckTop -
            this.footHeight * GAP_CROSSING.hangerMinOfFootHeight;
        let sag = this.reach * GAP_CROSSING.ropeSagOfSpan;
        for (const [first, last] of this.spans) {
            const share = ((first + last) / 2 - startAlong) / spanAlong;
            sag = Math.min(sag, roomUnderRope / (4 * share * (1 - share)));
        }
        return Math.max(0, sag);
    }

    private hangRopes(anchors: readonly Vector3[], sag: number): RopeMesh[] {
        const material = new MeshStandardMaterial({ color: GAP_CROSSING.ropeColour });
        this.context.materialLibrary.track(material);
        const radius = metresToUnits(GAP_CROSSING.ropeRadiusMetres);
        const sides = anchors.length / 2;
        const ropes: RopeMesh[] = [];
        for (let side = 0; side < sides; side += 1) {
            const start = anchors[side];
            const end = anchors[side + sides];
            const points = Array.from({ length: GAP_CROSSING.ropeSegments + 1 }, (_, index) =>
                CollapsingBridge.ropeAt(start, end, index / GAP_CROSSING.ropeSegments, sag)
            );
            const rope = new Mesh(
                new TubeGeometry(new CatmullRomCurve3(points), GAP_CROSSING.ropeSegments, radius),
                material
            );
            rope.castShadow = true;
            freezeTransform(rope);
            ropes.push(rope);
        }
        return ropes;
    }

    private static ropeAt(start: Vector3, end: Vector3, share: number, sag: number): Vector3 {
        const point = new Vector3().lerpVectors(start, end, share);
        return point.setY(point.y - sag * 4 * share * (1 - share));
    }

    private startLeadFrom(riding: number): number {
        const { collapseSpeed, spareSecondsPerGap, tellReachUnits } = BRIDGE_DEMAND;
        const remaining = this.reach / 2 - this.direction * riding + this.footLength;
        return (
            tellReachUnits +
            this.footLength +
            ((collapseSpeed - PLAYER.sprintSpeed) * remaining) / PLAYER.sprintSpeed +
            PLAYER.sprintSpeed * (this.spans.length - 1) * spareSecondsPerGap
        );
    }

    private rigRuns(
        spawn: IObstacleSpawn,
        template: IModelTemplate,
        scale: number,
        ropeAnchors: readonly Vector3[],
        sag: number
    ): { beams: PlacedPieces; runs: IBridgeRun[] } {
        const { length, width, baseTurn } = PlacedPieces.measure(template, scale, true);
        const longIsX = template.halfExtents.x >= template.halfExtents.z;
        const beamWidth = this.footLength * GAP_CROSSING.beamWidthOfFootLength;
        const overhang = this.footLength * GAP_CROSSING.beamOverhangOfFootLength;
        const acrossOffset = this.footWidth / 2 - beamWidth / 2;
        const radius =
            metresToUnits(GAP_CROSSING.ropeRadiusMetres) * GAP_CROSSING.hangerOfRopeRadius;
        const material = this.ropes[0].material;
        const sides = ropeAnchors.length / 2;
        const placements: IPiecePlacement[] = [];
        const runs = this.spans.map(([first, last]): IBridgeRun => {
            const middle = (first + last) / 2;
            const runLength = last - first + this.footLength + overhang * 2;
            const stretch: Vector3Tuple = longIsX
                ? [runLength / length, 1, beamWidth / width]
                : [beamWidth / width, 1, runLength / length];
            const run: IBridgeRun = { middle, beamIndices: [], hangers: [], fallSeconds: -1 };
            for (let side = 0; side < sides; side += 1) {
                const sign = side * 2 - 1;
                const under = this.pointAt(middle, sign * acrossOffset);
                run.beamIndices.push(placements.length);
                placements.push(
                    PlacedPieces.place(
                        template,
                        scale,
                        under,
                        spawn.marker.yaw + baseTurn,
                        0,
                        under.y - this.footHeight,
                        stretch
                    )
                );
                const start = ropeAnchors[side];
                const end = ropeAnchors[side + sides];
                const startAlong = this.alongOf(start);
                const endAlong = this.alongOf(end);
                for (const hangerAlong of [first - overhang / 2, last + overhang / 2]) {
                    const top = CollapsingBridge.ropeAt(
                        start,
                        end,
                        (hangerAlong - startAlong) / (endAlong - startAlong),
                        sag
                    );
                    const bottom = this.pointAt(hangerAlong, sign * acrossOffset);
                    bottom.y -= this.footHeight;
                    if (top.y - bottom.y < this.footHeight * GAP_CROSSING.hangerMinOfFootHeight)
                        continue;
                    const hanger = new Mesh(
                        new TubeGeometry(new LineCurve3(top, bottom), 1, radius, 5),
                        material
                    );
                    hanger.castShadow = true;
                    freezeTransform(hanger);
                    run.hangers.push(hanger);
                }
            }
            return run;
        });
        return { beams: new PlacedPieces(this.context, template, scale, placements, null), runs };
    }

    private dropRuns(deltaSeconds: number): void {
        const beams = this.beams;
        if (!beams) return;
        for (const run of this.runs) {
            if (run.fallSeconds < 0) {
                if (this.direction * run.middle >= this.front) continue;
                run.fallSeconds = 0;
                for (const hanger of run.hangers) hanger.visible = false;
            }
            if (run.fallSeconds > GAP_CROSSING.fallSeconds) continue;
            run.fallSeconds += deltaSeconds;
            for (const index of run.beamIndices) this.dropPlank(beams, index, run.fallSeconds);
        }
        beams.flushMatrices();
    }

    private locateRider(): void {
        const deckRider = this.deckRider;
        deckRider.isOnDeck = false;
        const riders = this.context.combatRegistry.collectTeammates(
            "player",
            this.origin,
            this.reach,
            this.riders
        );
        for (const rider of riders) {
            const offsetX = rider.position.x - this.origin.x;
            const offsetZ = rider.position.z - this.origin.z;
            const along = offsetX * this.frame.alongX + offsetZ * this.frame.alongZ;
            const across = offsetX * this.frame.acrossX + offsetZ * this.frame.acrossZ;
            if (
                Math.abs(along) <= this.reach / 2 &&
                Math.abs(across) <= this.footWidth / 2 &&
                rider.position.y >= this.walkElevationAt(along) - PLAYER.height
            ) {
                deckRider.isOnDeck = true;
                deckRider.along = along;
                return;
            }
        }
    }

    private dropPlank(footholds: PlacedPieces, index: number, seconds: number): void {
        if (seconds >= GAP_CROSSING.fallSeconds) {
            footholds.hide(index);
            return;
        }
        const placement = footholds.placementOf(index);
        const fallen = (GRAVITY_MAGNITUDE * seconds * seconds) / 2;
        CollapsingBridge.drop.makeTranslation(0, -fallen, 0).multiply(placement.matrix);
        CollapsingBridge.spin.makeRotationX(seconds * GAP_CROSSING.plankSpinRadians);
        footholds.show(index, CollapsingBridge.drop.multiply(CollapsingBridge.spin));
    }

    private reset(): void {
        for (let order = 0; order < this.trembledCount; order += 1) {
            const index = this.plankAt(order);
            this.fallSeconds[index] = -1;
            this.footholds?.restore(index);
        }
        this.footholds?.flushMatrices();
        for (const run of this.runs) {
            run.fallSeconds = -1;
            for (const hanger of run.hangers) hanger.visible = true;
            for (const index of run.beamIndices) this.beams?.restore(index);
        }
        this.beams?.flushMatrices();
        this.front = -Infinity;
        this.idleSeconds = 0;
        this.elapsedSeconds = 0;
        this.firstUnfinished = 0;
        this.trembledCount = 0;
    }

    private plankAt(order: number): number {
        return this.direction > 0 ? order : this.poses.length - 1 - order;
    }

    private tremblePlank(footholds: PlacedPieces, index: number, share: number): void {
        const placement = footholds.placementOf(index);
        CollapsingBridge.spin.makeRotationX(
            GAP_CROSSING.tellTipRadians *
                share *
                Math.sin(this.elapsedSeconds * GAP_CROSSING.tellWobblesPerSecond * FULL_TURN)
        );
        footholds.show(
            index,
            CollapsingBridge.drop.multiplyMatrices(placement.matrix, CollapsingBridge.spin)
        );
    }

    private emitPlankCue(footholds: PlacedPieces, index: number, cue: EffectCueId): void {
        emitEffectCue(
            this.context.events,
            cue,
            this.cuePoint.setFromMatrixPosition(footholds.placementOf(index).matrix)
        );
    }
}

function spreadAlong(
    start: number,
    run: number,
    footLength: number,
    count: number,
    index: number
): number {
    if (count === 1) return start + run / 2;
    return start + footLength / 2 + (index * (run - footLength)) / (count - 1);
}

export const OBSTACLES: Partial<Record<SceneMarkerKind, ObstacleFactory>> = {
    puzzleGate: (spawn) => new PuzzleGate(spawn),
    secretWall: (spawn) => new SecretWall(spawn),
    gorgeLedge: (spawn) => new GorgeLedge(spawn),
    collapsingBridge: (spawn) => new CollapsingBridge(spawn),
};

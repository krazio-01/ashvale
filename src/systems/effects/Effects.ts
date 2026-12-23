import { store } from "@/store/store";
import { worldTierOf } from "@/store/settingsSlice";
import { emitEffectCue } from "@/events/WorldEvents";
import {
    AdditiveBlending,
    BufferAttribute,
    BufferGeometry,
    Color,
    DoubleSide,
    DynamicDrawUsage,
    Group,
    IcosahedronGeometry,
    InstancedBufferAttribute,
    Mesh,
    MeshStandardMaterial,
    NormalBlending,
    PlaneGeometry,
    ShaderMaterial,
    Sprite,
    SpriteMaterial,
    Vector3,
} from "three";
import type { DataTexture, IUniform, Material, Object3D, Vector3Tuple, WebGLRenderer } from "three";
import {
    PARTICLE_SHAPE_TRAITS,
    COMBATANT_CUE_EVENTS,
    CUE_EVENTS,
    DEBRIS_SPEED_BAND,
    EFFECT_CUES,
    EFFECTS,
    GROUND_RING_FIT,
    IMPACT_STRENGTH,
    WORLD_EFFECT_KINDS,
} from "@/constants/effects";
import type { EffectId, EffectIdOfKind, LifeEffectId, PointEffectId } from "@/constants/effects";
import { MaterialLibrary } from "@/world/assets/MaterialLibrary";
import type { GroundSurfaces } from "@/world/terrain/TerrainMaterials";
import type { IStyleUniforms } from "@/world/assets/MaterialLibrary";
import { MAX_SMALL_INDEX_VERTEX_COUNT, STYLE, metresToUnits } from "@/constants/world";
import { ERRORS } from "@/constants/strings";
import {
    hashString,
    FULL_TURN,
    keysOf,
    lerp,
    randomOffset,
    sampleCurve,
    smoothCurveValue,
} from "@/lib/helpers";
import { worldPointOf } from "@/lib/meshes";
import { createShapeTexture, SHAPE_TEXELS } from "@/systems/effects/EffectTextures";
import {
    debrisBurstPatch,
    groundRingFragmentShader,
    groundRingVertexShader,
    particleBurstVertexShader,
    PARTICLE_FRAGMENT_SHADER,
    ribbonTrailFragmentShader,
    RIBBON_TRAIL_VERTEX_SHADER,
} from "@/shaders/visualEffects";
import type { IAttackWarningSource, ICombatEventMap } from "@/events/CombatEvents";
import type {
    AttackWarningDanger,
    HitShape,
    ICapsule,
    ICombatant,
    ImpactTier,
} from "@/types/combat";
import type { IWorldEntity } from "@/types/world";
import type { IEffectAnchor } from "@/types/scenes";
import type {
    CombatantRole,
    EffectSpec,
    IDebrisBurstSpec,
    IEffectMoment,
    IGroundRingSpec,
    IPointLook,
    ICueLayer,
    ISurfaceSample,
    IEffectCue,
    IAttackWarningFlareSpec,
    IEffectTarget,
    IMaterialFlashSpec,
    IParticleBurstSpec,
    ICanopyCrown,
    EffectScales,
    IRibbonTrailSpec,
} from "@/types/effects";
import type { GameEvents } from "@/events/EventEmitter";
import type { GroundSampler } from "@/world/ChapterGeometry";
import { InstancedEffect, Effect, particleDefines } from "@/systems/effects/EffectBase";
import { GrassPress, GrassTrail } from "@/systems/effects/GrassTrail";
import { ContinuousEmitter, CanopyFall, Flock } from "@/systems/effects/LifeEffects";

interface IEffectKinds {
    materialFlash: MaterialFlash;
    particleBurst: ParticleBurst;
    groundRing: GroundRing;
    debrisBurst: DebrisBurst;
    attackWarningFlare: AttackWarningFlares;
    ribbonTrail: RibbonTrail;
    continuous: ContinuousEmitter;
    canopyFall: CanopyFall;
    grassPress: GrassPress;
}

type EffectFor<Id extends EffectId> = IEffectKinds[(typeof EFFECTS)[Id]["kind"]];

interface IFlareSlot {
    sprite: Sprite;
    material: SpriteMaterial;
    source: IAttackWarningSource | null;
    moveId: string;
    shape: HitShape;
    readonly socketShape: Extract<HitShape, { kind: "socket" }>;
    danger: AttackWarningDanger;
    age: number;
}

interface ITrailSample {
    readonly base: Vector3;
    readonly tip: Vector3;
    born: number;
}

interface IAnchorGroup {
    points: Vector3Tuple[];
    seats: (readonly Vector3Tuple[])[];
}

type WorldEffectId = PointEffectId | EffectIdOfKind<"attackWarningFlare">;

interface IMomentEvent {
    point: Vector3;
    direction?: Vector3;
    impact?: ImpactTier;
}

type ICombatantEvent = Partial<Record<CombatantRole, ICombatant>>;

export class MaterialOverride {
    private static readonly swapsByMesh = new WeakMap<Mesh, Material[]>();

    static swapsOf(mesh: Mesh): readonly Material[] | undefined {
        return MaterialOverride.swapsByMesh.get(mesh);
    }

    private readonly meshes: readonly Mesh[];
    private readonly originals: (Material | Material[])[] = [];
    private readonly applied: (Material | Material[])[] = [];

    constructor(meshes: readonly Mesh[]) {
        this.meshes = meshes;
    }

    reserve(material: Material | Material[]): void {
        for (let index = 0; index < this.meshes.length; index += 1) {
            const mesh = this.meshes[index];
            const swap = MaterialOverride.swapFor(material, index);
            const swaps = MaterialOverride.swapsByMesh.get(mesh);
            if (!swaps) MaterialOverride.swapsByMesh.set(mesh, [swap]);
            else if (!swaps.includes(swap)) swaps.push(swap);
        }
    }

    apply(material: Material | Material[]): void {
        if (this.applied.length === 0)
            for (let index = 0; index < this.meshes.length; index += 1)
                this.originals[index] = this.meshes[index].material;
        this.applied.push(material);
        this.setAll(material);
    }

    release(material: Material | Material[]): void {
        const index = this.applied.lastIndexOf(material);
        if (index < 0) return;

        this.applied.splice(index, 1);
        const top = this.applied[this.applied.length - 1];
        if (top) {
            this.setAll(top);
            return;
        }
        for (let meshIndex = 0; meshIndex < this.meshes.length; meshIndex += 1) {
            const original = this.originals[meshIndex];
            if (original) this.meshes[meshIndex].material = original;
        }
    }

    private static swapFor(material: Material | Material[], meshIndex: number): Material {
        return Array.isArray(material) ? material[meshIndex] : material;
    }

    private setAll(material: Material | Material[]): void {
        for (let index = 0; index < this.meshes.length; index += 1)
            this.meshes[index].material = MaterialOverride.swapFor(material, index);
    }
}

abstract class PointEffect<
    EffectMaterial extends Material,
> extends InstancedEffect<EffectMaterial> {
    protected static readonly UNBORN = -1000;

    protected abstract readonly births: InstancedBufferAttribute;

    private readonly written: InstancedBufferAttribute[] = [];
    private readonly colors: readonly Color[];
    private readonly tint = new Color();
    private cursor = 0;
    private lastBirth = -Infinity;
    private writtenEnd = 0;

    constructor(
        material: EffectMaterial,
        shape: BufferGeometry,
        private readonly look: IPointLook
    ) {
        super(material, shape, look.renderOrder);
        this.colors = look.colorCycle.map((hex) => new Color(hex));
        this.sceneObject.visible = false;
    }

    clear(): void {
        super.clear();
        this.sceneObject.visible = false;
        if (this.writtenEnd === 0) return;
        const end = this.writtenEnd * this.births.itemSize;
        this.births.array.fill(PointEffect.UNBORN, 0, end);
        this.births.addUpdateRange(0, end);
        this.births.needsUpdate = true;
        this.writtenEnd = 0;
    }

    abstract play(moment: IEffectMoment): void;

    protected addAttribute(
        name: string,
        values: Float32Array,
        size: number
    ): InstancedBufferAttribute {
        const attribute = new InstancedBufferAttribute(values, size).setUsage(DynamicDrawUsage);
        this.geometry.setAttribute(name, attribute);
        this.written.push(attribute);
        return attribute;
    }

    protected countFor(curve: readonly number[], moment: IEffectMoment): number {
        const base = sampleCurve(curve, moment.strength);
        if (base <= 0) return 0;
        return Math.min(this.look.capacity, Math.max(1, Math.round(base * moment.scale)));
    }

    protected claim(count: number): number {
        const first = this.cursor;
        this.cursor = (this.cursor + count) % this.look.capacity;
        return first;
    }

    protected slotOf(first: number, index: number): number {
        return (first + index) % this.look.capacity;
    }

    protected tintAt(index: number, moment: IEffectMoment): Color {
        const { surfaceTint, surfaceShades, surfacePaleShare = 0 } = this.look;
        const color = this.colors[index % this.colors.length];
        if (surfaceTint && moment.surface)
            return this.tint
                .copy(moment.surface[surfaceTint])
                .lerp(color, surfacePaleShare)
                .multiplyScalar(surfaceShades[index % surfaceShades.length]);
        return this.tint.copy(color);
    }

    protected commit(first: number, count: number, birth: number): void {
        const headCount = Math.min(count, this.look.capacity - first);
        for (const attribute of this.written) {
            attribute.addUpdateRange(first * attribute.itemSize, headCount * attribute.itemSize);
            if (count > headCount)
                attribute.addUpdateRange(0, (count - headCount) * attribute.itemSize);
            attribute.needsUpdate = true;
        }
        this.lastBirth = birth;
        this.writtenEnd = Math.max(this.writtenEnd, first + headCount);
        this.geometry.instanceCount = this.writtenEnd;
        this.sceneObject.visible = true;
    }

    protected retire(now: number): void {
        if (!this.sceneObject.visible) return;
        if (now - this.lastBirth <= this.look.lifetimeSeconds) return;
        this.geometry.instanceCount = 0;
        this.sceneObject.visible = false;
    }
}

abstract class ShaderPointEffect extends PointEffect<ShaderMaterial> {
    protected time = 0;

    update(deltaSeconds: number): void {
        this.time += deltaSeconds;
        this.material.uniforms.time.value = this.time;
        this.retire(this.time);
    }
}

class MaterialFlash extends Effect {
    private readonly copies: Material[];
    private remainingSeconds = 0;
    private isShowing = false;

    constructor(
        private readonly override: MaterialOverride,
        private readonly spec: IMaterialFlashSpec,
        private readonly materialLibrary: MaterialLibrary,
        meshes: readonly Mesh[]
    ) {
        super();
        this.copies = meshes.map((mesh) => materialLibrary.createEmissiveCopy(mesh.material, spec));
        override.reserve(this.copies);
    }

    play(): void {
        this.remainingSeconds = this.spec.seconds;
        if (this.isShowing) return;

        this.override.apply(this.copies);
        this.isShowing = true;
    }

    update(deltaSeconds: number): void {
        if (this.remainingSeconds <= 0) return;

        this.remainingSeconds = Math.max(0, this.remainingSeconds - deltaSeconds);
        if (this.remainingSeconds === 0) this.release();
    }

    clear(): void {
        this.remainingSeconds = 0;
        this.release();
    }

    dispose(): void {
        this.clear();
        for (const copy of this.copies) this.materialLibrary.release(copy);
    }

    private release(): void {
        if (!this.isShowing) return;

        this.override.release(this.copies);
        this.isShowing = false;
    }
}

class ParticleBurst extends ShaderPointEffect {
    protected readonly births: InstancedBufferAttribute;

    private readonly origins: InstancedBufferAttribute;
    private readonly velocities: InstancedBufferAttribute;
    private readonly tints: InstancedBufferAttribute;

    constructor(
        private readonly spec: IParticleBurstSpec,
        styleUniforms: IStyleUniforms
    ) {
        super(
            new ShaderMaterial({
                uniforms: {
                    ...styleUniforms,
                    time: { value: 0 },
                    size: { value: metresToUnits(spec.sizeMetres) },
                    opacity: { value: spec.opacity },
                },
                defines: particleDefines(spec.shape, spec.additive),
                vertexShader: particleBurstVertexShader(spec),
                fragmentShader: PARTICLE_FRAGMENT_SHADER,
                transparent: true,
                depthWrite: false,
                blending: spec.additive ? AdditiveBlending : NormalBlending,
            }),
            new PlaneGeometry(1, 1),
            spec
        );
        const capacity = spec.capacity;
        this.origins = this.addAttribute("origin", new Float32Array(capacity * 3), 3);
        this.velocities = this.addAttribute("velocity", new Float32Array(capacity * 3), 3);
        this.tints = this.addAttribute("tint", new Float32Array(capacity * 3), 3);
        this.births = this.addAttribute(
            "birthSeed",
            new Float32Array(capacity * 2).fill(PointEffect.UNBORN),
            2
        );
    }

    play(moment: IEffectMoment): void {
        const spec = this.spec;
        const count = this.countFor(spec.countCurve, moment);
        if (count === 0) return;
        const speed = metresToUnits(sampleCurve(spec.speedCurveMetres, moment.strength));
        const jitter = metresToUnits(spec.originJitterMetres);
        const spread = speed * spec.spreadFraction;
        const { point, direction } = moment;
        const drift = metresToUnits(spec.momentumMetres ?? 0) * moment.speed;
        const first = this.claim(count);

        for (let index = 0; index < count; index += 1) {
            const slot = this.slotOf(first, index);
            const turn = Math.random() * FULL_TURN;
            const reach = speed - Math.random() * spread;
            const tint = this.tintAt(index, moment);
            this.origins.setXYZ(
                slot,
                point.x + randomOffset(Math.random, jitter),
                point.y,
                point.z + randomOffset(Math.random, jitter)
            );
            this.velocities.setXYZ(
                slot,
                (spec.radial
                    ? Math.cos(turn) * reach
                    : direction.x * speed + randomOffset(Math.random, spread)) +
                    direction.x * drift,
                Math.random() * Math.abs(speed) * spec.liftFraction,
                (spec.radial
                    ? Math.sin(turn) * reach
                    : direction.z * speed + randomOffset(Math.random, spread)) +
                    direction.z * drift
            );
            this.tints.setXYZ(slot, tint.r, tint.g, tint.b);
            this.births.setXY(slot, this.time, Math.random());
        }
        this.commit(first, count, this.time);
    }
}

class GroundRing extends ShaderPointEffect {
    protected readonly births: InstancedBufferAttribute;

    private readonly origins: InstancedBufferAttribute;
    private readonly tints: InstancedBufferAttribute;
    private readonly grounds: InstancedBufferAttribute;

    constructor(
        private readonly spec: IGroundRingSpec,
        styleUniforms: IStyleUniforms
    ) {
        super(
            new ShaderMaterial({
                uniforms: {
                    ...styleUniforms,
                    time: { value: 0 },
                    opacity: { value: spec.opacity },
                },
                defines: spec.additive ? { ADDITIVE: "" } : {},
                vertexShader: groundRingVertexShader(spec),
                fragmentShader: groundRingFragmentShader(spec),
                transparent: true,
                depthWrite: false,
                polygonOffset: true,
                polygonOffsetFactor: -1,
                blending: spec.additive ? AdditiveBlending : NormalBlending,
            }),
            new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
            spec
        );
        const capacity = spec.capacity;
        this.origins = this.addAttribute("origin", new Float32Array(capacity * 3), 3);
        this.tints = this.addAttribute("tint", new Float32Array(capacity * 3), 3);
        this.grounds = this.addAttribute("ground", new Float32Array(capacity * 3), 3);
        this.births = this.addAttribute(
            "ring",
            new Float32Array(capacity * 3).fill(PointEffect.UNBORN),
            3
        );
    }

    play(moment: IEffectMoment): void {
        const first = this.claim(1);
        const tint = this.tintAt(0, moment);
        const radius = metresToUnits(sampleCurve(this.spec.radiusCurveMetres, moment.strength));
        this.origins.setXYZ(first, moment.point.x, moment.point.y, moment.point.z);
        this.tints.setXYZ(first, tint.r, tint.g, tint.b);
        this.births.setXYZ(first, this.time, radius, Math.random());
        if (moment.groundAt && moment.surface?.kind !== "water")
            this.fitGround(first, moment.point, radius, moment.groundAt);
        else this.grounds.setXYZ(first, 0, 0, 0);
        this.commit(first, 1, this.time);
    }

    private fitGround(
        index: number,
        origin: Vector3,
        radius: number,
        groundAt: GroundSampler
    ): void {
        const { radiusShares, samplesPerRadius, maximumRaiseMetres } = GROUND_RING_FIT;
        const { x, z } = origin;
        const centre = groundAt(x, z);
        const slopeX = (groundAt(x + radius, z) - groundAt(x - radius, z)) / (2 * radius);
        const slopeZ = (groundAt(x, z + radius) - groundAt(x, z - radius)) / (2 * radius);
        let raise = 0;
        for (const share of radiusShares) {
            for (let sample = 0; sample < samplesPerRadius; sample += 1) {
                const turn = (sample / samplesPerRadius) * FULL_TURN;
                const offsetX = Math.cos(turn) * radius * share;
                const offsetZ = Math.sin(turn) * radius * share;
                const planeHeight = centre + slopeX * offsetX + slopeZ * offsetZ;
                raise = Math.max(raise, groundAt(x + offsetX, z + offsetZ) - planeHeight);
            }
        }
        const clearance = Math.min(raise, metresToUnits(maximumRaiseMetres));
        this.grounds.setXYZ(index, slopeX, slopeZ, centre + clearance - origin.y);
    }
}

class DebrisBurst extends PointEffect<MeshStandardMaterial> {
    protected readonly births: InstancedBufferAttribute;

    private readonly origins: InstancedBufferAttribute;
    private readonly velocities: InstancedBufferAttribute;
    private readonly tints: InstancedBufferAttribute;
    private readonly clock: IUniform<number>;

    constructor(
        private readonly spec: IDebrisBurstSpec,
        private readonly materialLibrary: MaterialLibrary
    ) {
        super(
            materialLibrary.style(
                new MeshStandardMaterial({
                    vertexColors: true,
                    flatShading: true,
                    roughness: spec.roughness,
                    metalness: STYLE.metalness,
                }),
                "debris-burst",
                { patches: [debrisBurstPatch(spec)] }
            ),
            new IcosahedronGeometry(0.5, 0).scale(1, spec.flattening, 1),
            spec
        );
        const capacity = spec.capacity;
        this.origins = this.addAttribute("debrisOrigin", new Float32Array(capacity * 3), 3);
        this.velocities = this.addAttribute("debrisVelocity", new Float32Array(capacity * 3), 3);
        this.births = this.addAttribute(
            "debrisBirth",
            new Float32Array(capacity * 2).fill(PointEffect.UNBORN),
            2
        );
        this.tints = this.addAttribute("color", new Float32Array(capacity * 3), 3);
        this.clock = materialLibrary.worldEnvironment.uniforms.time;
    }

    play(moment: IEffectMoment): void {
        const spec = this.spec;
        const count = this.countFor(spec.countCurve, moment);
        if (count === 0) return;
        const speed = metresToUnits(sampleCurve(spec.speedCurveMetres, moment.strength));
        const drift = metresToUnits(spec.momentumMetres ?? 0) * moment.speed;
        const now = this.clock.value;
        const first = this.claim(count);
        for (let index = 0; index < count; index += 1) {
            const slot = this.slotOf(first, index);
            const turn = Math.random() * FULL_TURN;
            const reach = speed * lerp(DEBRIS_SPEED_BAND, 1, Math.random());
            const tint = this.tintAt(index, moment);
            this.origins.setXYZ(slot, moment.point.x, moment.point.y, moment.point.z);
            this.velocities.setXYZ(
                slot,
                Math.cos(turn) * reach + moment.direction.x * drift,
                speed * spec.liftFraction * lerp(DEBRIS_SPEED_BAND, 1, Math.random()),
                Math.sin(turn) * reach + moment.direction.z * drift
            );
            this.births.setXY(slot, now, Math.random());
            this.tints.setXYZ(slot, tint.r, tint.g, tint.b);
        }
        this.commit(first, count, now);
    }

    update(): void {
        this.retire(this.clock.value);
    }

    dispose(): void {
        this.sceneObject.removeFromParent();
        this.geometry.dispose();
        this.materialLibrary.release(this.material);
    }
}

class AttackWarningFlares extends Effect {
    readonly sceneObject = new Group();

    private readonly texture: DataTexture;
    private readonly slots: IFlareSlot[] = [];
    private activeCount = 0;
    private readonly colors: Readonly<Record<AttackWarningDanger, Color>>;
    private readonly segment: ICapsule = {
        start: new Vector3(),
        end: new Vector3(),
        radius: 0,
    };

    constructor(private readonly spec: IAttackWarningFlareSpec) {
        super();
        this.texture = createShapeTexture(spec.textureSize, SHAPE_TEXELS.glow);
        this.colors = {
            parryable: new Color(spec.colors.parryable),
            dodgeOnly: new Color(spec.colors.dodgeOnly),
        };
        for (let index = 0; index < spec.poolSize; index += 1) {
            const material = new SpriteMaterial({
                map: this.texture,
                blending: AdditiveBlending,
                depthWrite: false,
                transparent: true,
            });
            const sprite = new Sprite(material);
            sprite.visible = false;
            sprite.renderOrder = spec.renderOrder;
            this.sceneObject.add(sprite);
            this.slots.push({
                sprite,
                material,
                source: null,
                moveId: "",
                shape: { kind: "weapon" },
                socketShape: { kind: "socket", bone: "", radius: 0 },
                danger: "parryable",
                age: 0,
            });
        }
    }

    listen(events: GameEvents): () => void {
        return events.on("attackWarning", (warning) => this.play(warning));
    }

    play(warning: ICombatEventMap["attackWarning"]): void {
        if (warning.combatant.team === this.spec.ignoreTeam) return;

        let chosen = this.slots[0];
        for (const slot of this.slots) {
            if (!slot.source) {
                chosen = slot;
                break;
            }
            if (slot.age > chosen.age) chosen = slot;
        }

        if (!chosen.source) this.activeCount += 1;
        chosen.source = warning.combatant;
        chosen.moveId = warning.moveId;
        if (warning.shape.kind === "socket") {
            chosen.socketShape.bone = warning.shape.bone;
            chosen.socketShape.radius = warning.shape.radius;
            chosen.shape = chosen.socketShape;
        } else chosen.shape = warning.shape;
        chosen.danger = warning.danger;
        chosen.age = 0;
        chosen.material.color.copy(this.colors[warning.danger]);
    }

    update(deltaSeconds: number): void {
        if (this.activeCount === 0) return;
        const seconds = this.spec.seconds;
        for (const slot of this.slots) {
            const source = slot.source;
            if (!source) continue;

            slot.age += deltaSeconds;
            if (
                slot.age >= seconds ||
                source.isDead ||
                source.activeMoveId !== slot.moveId ||
                !source.sampleHitShape(slot.shape, this.segment)
            ) {
                this.release(slot);
                continue;
            }

            slot.sprite.position.copy(this.segment.end);
            slot.sprite.scale.setScalar(
                this.spec.sizes[slot.danger] * Math.sin((Math.PI * slot.age) / seconds)
            );
            slot.sprite.visible = true;
        }
    }

    clear(): void {
        for (const slot of this.slots) if (slot.source) this.release(slot);
    }

    dispose(): void {
        this.sceneObject.removeFromParent();
        for (const slot of this.slots) slot.material.dispose();
        this.texture.dispose();
    }

    private release(slot: IFlareSlot): void {
        this.activeCount -= 1;
        slot.source = null;
        slot.sprite.visible = false;
    }
}

class RibbonTrail extends Effect {
    private static catmullRom(
        out: Vector3,
        p0: Vector3,
        p1: Vector3,
        p2: Vector3,
        p3: Vector3,
        t: number
    ): Vector3 {
        return out.set(
            smoothCurveValue(p0.x, p1.x, p2.x, p3.x, t),
            smoothCurveValue(p0.y, p1.y, p2.y, p3.y, t),
            smoothCurveValue(p0.z, p1.z, p2.z, p3.z, t)
        );
    }

    private static buildIndex(pointCount: number): BufferAttribute {
        const indexCount = (pointCount - 1) * 6;
        const indices =
            pointCount * 2 > MAX_SMALL_INDEX_VERTEX_COUNT
                ? new Uint32Array(indexCount)
                : new Uint16Array(indexCount);
        for (let point = 0; point < pointCount - 1; point += 1) {
            const base = point * 2;
            const offset = point * 6;
            indices[offset] = base;
            indices[offset + 1] = indices[offset + 3] = base + 1;
            indices[offset + 2] = indices[offset + 5] = base + 2;
            indices[offset + 4] = base + 3;
        }
        return new BufferAttribute(indices, 1);
    }

    private static markWritten(attribute: BufferAttribute, count: number): void {
        const pending = attribute.updateRanges[0];
        if (pending) pending.count = Math.max(pending.count, count);
        else attribute.addUpdateRange(0, count);
        attribute.needsUpdate = true;
    }

    readonly sceneObject: Mesh;

    private readonly samples: ITrailSample[] = [];
    private readonly maxPoints: number;
    private readonly positions: Float32Array;
    private readonly ages: Float32Array;
    private readonly pointBirths: Float64Array;
    private addedSamples = 0;
    private cachedSamples = 0;
    private readonly edges: Float32Array;
    private readonly geometry = new BufferGeometry();
    private readonly material: ShaderMaterial;
    private readonly positionAttribute: BufferAttribute;
    private readonly ageAttribute: BufferAttribute;
    private readonly curveBase = new Vector3();
    private readonly curveTip = new Vector3();
    private newestSample = 0;
    private sampleCount = 0;
    private time = 0;
    private intensity = 0;
    private isEmitting = false;

    constructor(
        private readonly spec: IRibbonTrailSpec,
        color: string
    ) {
        super();
        this.maxPoints = (spec.maxSamples - 1) * spec.subdivisions + 1;
        this.positions = new Float32Array(this.maxPoints * 6);
        this.ages = new Float32Array(this.maxPoints * 2);
        this.pointBirths = new Float64Array(this.maxPoints);
        this.edges = new Float32Array(this.maxPoints * 2);
        for (let index = 0; index < spec.maxSamples; index += 1)
            this.samples.push({ base: new Vector3(), tip: new Vector3(), born: 0 });

        this.positionAttribute = new BufferAttribute(this.positions, 3).setUsage(DynamicDrawUsage);
        this.ageAttribute = new BufferAttribute(this.ages, 1).setUsage(DynamicDrawUsage);
        for (let point = 0; point < this.maxPoints; point += 1) this.edges[point * 2 + 1] = 1;
        this.geometry.setAttribute("position", this.positionAttribute);
        this.geometry.setAttribute("age", this.ageAttribute);
        this.geometry.setAttribute("edge", new BufferAttribute(this.edges, 1));

        this.geometry.setIndex(RibbonTrail.buildIndex(this.maxPoints));

        this.material = new ShaderMaterial({
            uniforms: {
                color: { value: new Color(color) },
                intensity: { value: 0 },
                time: { value: 0 },
            },
            vertexShader: RIBBON_TRAIL_VERTEX_SHADER,
            fragmentShader: ribbonTrailFragmentShader(spec),
            transparent: true,
            depthWrite: false,
            blending: AdditiveBlending,
            side: DoubleSide,
        });

        this.sceneObject = new Mesh(this.geometry, this.material);
        this.sceneObject.frustumCulled = false;
        this.sceneObject.visible = false;
        this.sceneObject.renderOrder = spec.renderOrder;
    }

    play(base: Vector3, tip: Vector3): void {
        const maxSamples = this.spec.maxSamples;
        this.newestSample = (this.newestSample + maxSamples - 1) % maxSamples;
        const sample = this.samples[this.newestSample];
        sample.base.lerpVectors(base, tip, this.spec.innerEdgeFraction);
        sample.tip.copy(tip);
        sample.born = this.time;
        this.sampleCount = Math.min(maxSamples, this.sampleCount + 1);
        this.intensity = 1;
        this.isEmitting = true;
        this.addedSamples += 1;
    }

    update(deltaSeconds: number): void {
        const { sampleLifetime } = this.spec;
        this.time += deltaSeconds;
        if (!this.isEmitting)
            this.intensity = Math.max(0, this.intensity - this.spec.releaseFadeRate * deltaSeconds);
        this.isEmitting = false;

        while (this.sampleCount > 0) {
            const oldest = this.sampleAt(this.sampleCount - 1);
            if (this.time - oldest.born <= sampleLifetime) break;
            this.sampleCount -= 1;
        }
        if (this.intensity === 0) this.sampleCount = 0;

        this.sceneObject.visible = this.sampleCount > 1;
        if (!this.sceneObject.visible) {
            this.cachedSamples = 0;
            this.addedSamples = 0;
            return;
        }

        this.material.uniforms.intensity.value = this.intensity;
        this.material.uniforms.time.value = this.time;

        if (this.addedSamples || this.cachedSamples !== this.sampleCount) {
            this.rebuildGeometry();
            this.cachedSamples = this.sampleCount;
            this.addedSamples = 0;
        }
        const points = (this.sampleCount - 1) * this.spec.subdivisions + 1;
        for (let point = 0; point < points; point += 1) {
            const age = Math.min(1, (this.time - this.pointBirths[point]) / sampleLifetime);
            this.ages[point * 2] = age;
            this.ages[point * 2 + 1] = age;
        }
        RibbonTrail.markWritten(this.ageAttribute, points * 2);
    }

    private rebuildGeometry(): void {
        const { subdivisions } = this.spec;
        const last = this.sampleCount - 1;
        const reuseStart = this.addedSamples + 1;
        const reuseEnd = Math.min(last - 1, this.addedSamples + this.cachedSamples - 2);
        if (reuseEnd > reuseStart && this.addedSamples > 0) {
            const destination = reuseStart * subdivisions;
            const end = (reuseEnd - this.addedSamples) * subdivisions;
            this.positions.copyWithin(destination * 6, subdivisions * 6, end * 6);
            this.pointBirths.copyWithin(destination, subdivisions, end);
        }
        for (let segment = 0; segment < last; segment += 1) {
            if (segment === reuseStart && reuseEnd > reuseStart) segment = reuseEnd;
            let point = segment * subdivisions;
            const previous = this.sampleAt(Math.max(segment - 1, 0));
            const from = this.sampleAt(segment);
            const to = this.sampleAt(segment + 1);
            const next = this.sampleAt(Math.min(segment + 2, last));

            const steps = segment === last - 1 ? subdivisions + 1 : subdivisions;
            from.base.toArray(this.positions, point * 6);
            from.tip.toArray(this.positions, point * 6 + 3);
            this.pointBirths[point++] = from.born;
            for (let step = 1; step < steps; step += 1) {
                const blend = step / subdivisions;
                RibbonTrail.catmullRom(
                    this.curveBase,
                    previous.base,
                    from.base,
                    to.base,
                    next.base,
                    blend
                );
                RibbonTrail.catmullRom(
                    this.curveTip,
                    previous.tip,
                    from.tip,
                    to.tip,
                    next.tip,
                    blend
                );
                this.pointBirths[point] = lerp(from.born, to.born, blend);
                this.curveBase.toArray(this.positions, point * 6);
                this.curveTip.toArray(this.positions, point * 6 + 3);
                point += 1;
            }
        }

        const pointCount = last * subdivisions + 1;
        RibbonTrail.markWritten(this.positionAttribute, pointCount * 6);
        this.geometry.setDrawRange(0, last * subdivisions * 6);
    }

    clear(): void {
        this.sampleCount = 0;
        this.cachedSamples = 0;
        this.addedSamples = 0;
        this.intensity = 0;
        this.isEmitting = false;
        this.sceneObject.visible = false;
    }

    dispose(): void {
        this.sceneObject.removeFromParent();
        this.geometry.dispose();
        this.material.dispose();
    }

    private sampleAt(age: number): ITrailSample {
        return this.samples[(this.newestSample + age) % this.spec.maxSamples];
    }
}

export class EffectSet {
    private static createEffect(
        spec: EffectSpec,
        target: IEffectTarget,
        override: MaterialOverride
    ): Effect {
        switch (spec.kind) {
            case "materialFlash":
                return new MaterialFlash(
                    override,
                    spec,
                    target.materialLibrary,
                    target.meshes ?? []
                );
            case "particleBurst":
                return new ParticleBurst(spec, target.materialLibrary.styleUniforms);
            case "groundRing":
                return new GroundRing(spec, target.materialLibrary.styleUniforms);
            case "debrisBurst":
                return new DebrisBurst(spec, target.materialLibrary);
            case "attackWarningFlare":
                return new AttackWarningFlares(spec);
            case "ribbonTrail":
                return new RibbonTrail(spec, target.color ?? "#ffffff");
            case "continuous":
                return PARTICLE_SHAPE_TRAITS[spec.shape].flocks
                    ? new Flock(spec, target.materialLibrary)
                    : new ContinuousEmitter(spec, target.materialLibrary);
            case "canopyFall":
                return new CanopyFall(spec, target.materialLibrary);
            case "grassPress":
                if (!target.grassTrail) throw new Error(ERRORS.effectTargetMissing("grassTrail"));
                return new GrassPress(spec, target.grassTrail);
        }
    }

    private readonly effectsById = new Map<EffectId, Effect>();
    private readonly effects: Effect[] = [];

    constructor(ids: readonly EffectId[], target: IEffectTarget) {
        const override = target.materialOverride ?? new MaterialOverride(target.meshes ?? []);
        for (const id of ids) {
            const effect = EffectSet.createEffect(EFFECTS[id], target, override);
            if (effect.sceneObject) target.sceneRoot?.add(effect.sceneObject);
            this.effectsById.set(id, effect);
            this.effects.push(effect);
        }
    }

    get<Id extends EffectId>(id: Id): EffectFor<Id> {
        return this.effectsById.get(id) as EffectFor<Id>;
    }

    update(deltaSeconds: number): void {
        for (const effect of this.effects) effect.update(deltaSeconds);
    }

    clear(): void {
        for (const effect of this.effects) effect.clear();
    }

    dispose(): void {
        for (const effect of this.effects) effect.dispose();
    }
}

export class WorldEffects implements IWorldEntity {
    private static readonly IDS = keysOf(EFFECTS).filter((id): id is WorldEffectId =>
        WORLD_EFFECT_KINDS.includes(EFFECTS[id].kind)
    );

    readonly sceneObject = new Group();
    readonly grassTrail: GrassTrail;

    private readonly effects: EffectSet;
    private readonly unsubscribers: (() => void)[] = [];
    private surfaces: GroundSurfaces | null = null;
    private readonly feet = new Vector3();
    private readonly surface: ISurfaceSample = {
        kind: "meadow",
        lift: 0,
        ground: new Color(),
        cover: new Color(),
    };
    private readonly moment: IEffectMoment = {
        point: new Vector3(),
        direction: new Vector3(),
        speed: 0,
        strength: 1,
        scale: 1,
        surface: null,
        groundAt: null,
    };

    constructor(events: GameEvents, materialLibrary: MaterialLibrary, renderer: WebGLRenderer) {
        this.grassTrail = new GrassTrail(renderer, materialLibrary.worldEnvironment);
        this.effects = new EffectSet(WorldEffects.IDS, {
            sceneRoot: this.sceneObject,
            materialLibrary,
            grassTrail: this.grassTrail,
        });
        for (const id of WorldEffects.IDS) {
            const unsubscribe = this.effects.get(id).listen?.(events);
            if (unsubscribe) this.unsubscribers.push(unsubscribe);
        }
        for (const name of keysOf(CUE_EVENTS)) {
            const cue = CUE_EVENTS[name];
            this.unsubscribers.push(
                events.on(name, (event: IMomentEvent) =>
                    emitEffectCue(
                        events,
                        cue,
                        event.point,
                        event.impact ? IMPACT_STRENGTH[event.impact] : 1,
                        event.direction ?? null
                    )
                )
            );
        }
        for (const name of keysOf(COMBATANT_CUE_EVENTS)) {
            const { cue, who } = COMBATANT_CUE_EVENTS[name];
            this.unsubscribers.push(
                events.on(name, (event: ICombatantEvent) => {
                    const combatant = event[who];
                    if (!combatant) return;
                    this.feet.set(
                        combatant.position.x,
                        combatant.feetElevation,
                        combatant.position.z
                    );
                    emitEffectCue(events, cue, this.feet, 1, null, 0, combatant.standingHeight);
                })
            );
        }
        this.unsubscribers.push(events.on("effectCue", (cue) => this.play(cue)));
    }

    useSurfaces(surfaces: GroundSurfaces | null): void {
        this.surfaces = surfaces;
    }

    update(deltaSeconds: number): void {
        this.effects.update(deltaSeconds);
        this.grassTrail.update(deltaSeconds);
    }

    clear(): void {
        this.effects.clear();
        this.grassTrail.clear();
    }

    dispose(): void {
        for (const unsubscribe of this.unsubscribers) unsubscribe();
        this.effects.dispose();
        this.grassTrail.dispose();
    }

    private play({ cue, point, direction, speed, bodyHeight, strength }: IEffectCue): void {
        const moment = this.moment;
        moment.point.copy(point);
        moment.direction.copy(direction);
        moment.speed = speed;
        moment.strength = strength;
        moment.scale = worldTierOf(store.getState().settings.values).effectsScale;
        moment.surface = this.surfaces?.sampleAt(point.x, point.z, this.surface) ?? null;
        moment.groundAt = this.surfaces?.elevationAt ?? null;
        if (moment.surface) moment.point.y += moment.surface.lift;
        const groundY = moment.point.y;
        const layers: readonly ICueLayer[] = EFFECT_CUES[cue].layers;
        for (const layer of layers) {
            if (strength < (layer.minimumStrength ?? 0)) continue;
            if (moment.scale < (layer.minimumScale ?? 0)) continue;
            if (layer.surfaces && !(moment.surface && layer.surfaces.includes(moment.surface.kind)))
                continue;
            moment.point.y =
                groundY +
                metresToUnits(layer.heightMetres ?? 0) +
                (layer.heightShare ?? 0) * bodyHeight;
            this.effects.get(layer.effect).play(moment);
        }
    }
}

export class ContinuousEffects implements IWorldEntity {
    readonly sceneObject = new Group();

    private readonly effects: EffectSet;
    private readonly flocks: Flock[] = [];

    constructor(
        materialLibrary: MaterialLibrary,
        center: Vector3Tuple,
        life: readonly LifeEffectId[],
        anchors: readonly IEffectAnchor[],
        crowns: readonly ICanopyCrown[],
        scale: number,
        lifeScale: EffectScales
    ) {
        const groupsById = new Map<LifeEffectId | EffectIdOfKind<"continuous">, IAnchorGroup>(
            life.map((id) => [id, { points: [[0, 0, 0]], seats: [[]] }])
        );
        for (const anchor of anchors) {
            let group = groupsById.get(anchor.effect);
            if (!group) {
                group = { points: [], seats: [] };
                groupsById.set(anchor.effect, group);
            }
            group.points.push(worldPointOf(anchor, center));
            group.seats.push(anchor.seats?.map((seat) => worldPointOf(seat, center)) ?? []);
        }

        const ids = [...groupsById.keys()];
        this.effects = new EffectSet(ids, { sceneRoot: this.sceneObject, materialLibrary });
        for (const [id, { points, seats }] of groupsById) {
            const effect = this.effects.get(id);
            if (effect instanceof Flock) this.flocks.push(effect);
            effect.place?.({
                anchors: points,
                seats,
                crowns,
                scale: scale * (lifeScale[id] ?? 1),
                seed: hashString(id),
            });
        }
    }

    follow(target: Object3D): void {
        for (const flock of this.flocks) flock.watch(target);
    }

    update(deltaSeconds: number): void {
        this.effects.update(deltaSeconds);
    }

    dispose(): void {
        this.effects.dispose();
    }
}

import {
    ShaderMaterial,
    BufferGeometry,
    PlaneGeometry,
    Color,
    Vector3,
    Vector2,
    DoubleSide,
    AdditiveBlending,
    NormalBlending,
    InstancedBufferAttribute,
    BoxGeometry,
    SphereGeometry,
    CylinderGeometry,
    Float32BufferAttribute,
    DynamicDrawUsage,
    MeshStandardMaterial,
} from "three";
import type { IUniform, Vector3Tuple, Object3D } from "three";
import type { IContinuousSpec, ICanopyFallSpec } from "@/types/effects";
import type { MaterialLibrary } from "@/world/assets/MaterialLibrary";
import {
    CONTINUOUS_MAXIMUM_COLORS,
    CONTINUOUS_VERTEX_SHADER,
    PARTICLE_FRAGMENT_SHADER,
    FLOCK_VERTEX_SHADER,
    FLOCK_FRAGMENT_SHADER,
    canopyFallPatch,
} from "@/shaders/visualEffects";
import { metresToUnits, STYLE } from "@/constants/world";
import { createSeededRandom, lerp, smoothstep } from "@/lib/helpers";
import { CONTINUOUS_MOTION, BIRD_MODEL, BIRD_PARTS } from "@/constants/effects";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { createShapeTexture, SHAPE_TEXELS } from "@/systems/effects/EffectTextures";
import { TREE_ORIGIN_ATTRIBUTE } from "@/shaders/materialPatches";
import { InstancedEffect, particleDefines } from "@/systems/effects/EffectBase";
import type { IEffectPlacement } from "@/systems/effects/EffectBase";

interface IEmitterProgram {
    material: ShaderMaterial;
    geometry: BufferGeometry;
}

export class ContinuousEmitter extends InstancedEffect<ShaderMaterial> {
    protected readonly timeUniform: IUniform<number> = this.material.uniforms.time;

    constructor(
        private readonly spec: IContinuousSpec,
        materialLibrary: MaterialLibrary,
        program?: IEmitterProgram
    ) {
        super(
            program?.material ?? ContinuousEmitter.createMaterial(spec, materialLibrary),
            program?.geometry ?? new PlaneGeometry(1, 1),
            spec.renderOrder
        );
    }

    protected static uniformsOf(
        spec: IContinuousSpec,
        { styleUniforms, worldEnvironment }: MaterialLibrary
    ): Record<string, IUniform> {
        const colors = Array.from(
            { length: CONTINUOUS_MAXIMUM_COLORS },
            (_, index) => new Color(spec.colors[index % spec.colors.length])
        );
        return {
            ...styleUniforms,
            windGustTravel: worldEnvironment.uniforms.windGustTravel,
            windDirection: worldEnvironment.uniforms.windDirection,
            time: { value: 0 },
            extent: { value: new Vector3(...spec.extentMetres.map(metresToUnits)) },
            lift: { value: metresToUnits(spec.liftMetres) },
            lifetime: { value: spec.lifetimeSeconds },
            velocity: { value: new Vector3(...spec.velocityMetres.map(metresToUnits)) },
            sway: { value: metresToUnits(spec.swayMetres) },
            sizeRange: { value: new Vector2(...spec.sizeMetres.map(metresToUnits)) },
            growth: { value: spec.growth },
            stretch: { value: spec.stretch },
            flicker: { value: spec.flicker },
            colors: { value: colors },
            colorCount: {
                value: Math.min(spec.colors.length, CONTINUOUS_MAXIMUM_COLORS),
            },
            opacity: { value: spec.opacity },
            ...(spec.groundFadeShare
                ? {
                      groundFade: {
                          value: metresToUnits(spec.sizeMetres[0]) * spec.groundFadeShare,
                      },
                  }
                : {}),
        };
    }

    private static createMaterial(spec: IContinuousSpec, library: MaterialLibrary): ShaderMaterial {
        return new ShaderMaterial({
            uniforms: ContinuousEmitter.uniformsOf(spec, library),
            defines: {
                ...particleDefines(spec.shape, spec.additive),
                ...(spec.anchor === "camera" ? { FOLLOW_CAMERA: "" } : {}),
                ...(spec.gustDriven ? { GUSTS: "" } : {}),
                ...(spec.farPull ? { FAR_PULL: "" } : {}),
                ...(spec.facing === "up" ? { FACES_UP: "" } : {}),
                ...(spec.groundFadeShare ? { GROUND_FADE: "" } : {}),
            },
            vertexShader: CONTINUOUS_VERTEX_SHADER,
            fragmentShader: PARTICLE_FRAGMENT_SHADER,
            transparent: true,
            depthWrite: false,
            side: DoubleSide,
            blending: spec.additive ? AdditiveBlending : NormalBlending,
        });
    }

    place({ anchors, scale, seed }: IEffectPlacement): void {
        const perAnchor = Math.max(1, Math.round(this.spec.countPerAnchor * scale));
        const count = anchors.length * perAnchor;
        const anchorValues = new Float32Array(anchors.length * 3);
        const seedValues = new Float32Array(count * 4);
        const nextRandom = createSeededRandom(seed);

        for (let index = 0; index < anchors.length; index += 1)
            anchorValues.set(anchors[index], index * 3);
        for (let index = 0; index < seedValues.length; index += 1) seedValues[index] = nextRandom();

        this.geometry.setAttribute(
            "anchor",
            new InstancedBufferAttribute(anchorValues, 3, false, perAnchor)
        );
        this.geometry.setAttribute("seed", new InstancedBufferAttribute(seedValues, 4));
        this.geometry.instanceCount = count;
    }

    update(deltaSeconds: number): void {
        this.timeUniform.value += deltaSeconds;
    }
}

export class Flock extends ContinuousEmitter {
    private static readonly STARTLE_REACH_SQUARED =
        metresToUnits(CONTINUOUS_MOTION.flock.startleMetres) ** 2;

    private static readonly LANDING_SECONDS =
        CONTINUOUS_MOTION.flock.landSeconds + CONTINUOUS_MOTION.flock.landSpreadSeconds;

    private static readonly AWAY_SECONDS = CONTINUOUS_MOTION.flock.awaySeconds;

    private roosts: readonly Vector3Tuple[] = [];
    private flight = new InstancedBufferAttribute(new Float32Array(0), 2);
    private watched: Object3D | null = null;

    constructor(spec: IContinuousSpec, materialLibrary: MaterialLibrary) {
        super(spec, materialLibrary, {
            material: Flock.createFlockMaterial(spec, materialLibrary),
            geometry: Flock.createFlockGeometry(),
        });
    }

    private static createFlockMaterial(
        spec: IContinuousSpec,
        library: MaterialLibrary
    ): ShaderMaterial {
        return new ShaderMaterial({
            uniforms: {
                ...ContinuousEmitter.uniformsOf(spec, library),
                beakColor: { value: new Color(BIRD_MODEL.beakColor) },
                legColor: { value: new Color(BIRD_MODEL.legColor) },
            },
            vertexShader: FLOCK_VERTEX_SHADER,
            fragmentShader: FLOCK_FRAGMENT_SHADER,
            transparent: true,
        });
    }

    private static createFlockGeometry(): BufferGeometry {
        const { body, head, beak, tail, legs, wing } = BIRD_MODEL;
        const [bodyY, bodyZ] = body.centre;
        const [headY, headZ] = head.centre;
        const [beakY, beakZ] = beak.centre;
        const [tailY, tailZ] = tail.centre;
        const [shoulderX, shoulderY, shoulderZ] = wing.shoulder;
        const wingLength = wing.halfSpan - shoulderX;
        const wings = [-1, 1].map((side) => {
            const sheet = new PlaneGeometry(wingLength, wing.chords[0], wing.segments, 1).rotateX(
                -Math.PI / 2
            );
            const geometry = mergeGeometries([sheet, sheet.clone().rotateX(Math.PI)]);
            const positions = geometry.getAttribute("position");
            for (let vertex = 0; vertex < positions.count; vertex += 1) {
                const along = positions.getX(vertex) / wingLength + 0.5;
                positions.setXYZ(
                    vertex,
                    side * (shoulderX + along * wingLength),
                    shoulderY,
                    shoulderZ +
                        positions.getZ(vertex) *
                            lerp(1, wing.chords[1] / wing.chords[0], along) *
                            lerp(
                                1,
                                wing.tipTaper.share,
                                smoothstep(wing.tipTaper.from, 1, along) ** 2
                            ) +
                        wing.tipSweep * along
                );
            }
            return { geometry, part: BIRD_PARTS.wing };
        });
        const tailGeometry = new BoxGeometry(tail.widths[1], tail.thickness, tail.length);
        const tailPositions = tailGeometry.getAttribute("position");
        for (let vertex = 0; vertex < tailPositions.count; vertex += 1) {
            const towardBody = tailPositions.getZ(vertex) / tail.length + 0.5;
            tailPositions.setX(
                vertex,
                tailPositions.getX(vertex) * lerp(1, tail.widths[0] / tail.widths[1], towardBody)
            );
        }
        const [radiusX, radiusY, radiusZ] = body.radii;
        const parts = [
            {
                geometry: new SphereGeometry(1, ...body.segments)
                    .scale(radiusX, radiusY, radiusZ)
                    .translate(0, bodyY, bodyZ),
                part: BIRD_PARTS.body,
            },
            {
                geometry: new SphereGeometry(head.radius, ...head.segments).translate(
                    0,
                    headY,
                    headZ
                ),
                part: BIRD_PARTS.head,
            },
            {
                geometry: new CylinderGeometry(0, beak.radius, beak.length, beak.segments, 1)
                    .rotateX(Math.PI / 2)
                    .translate(0, beakY, beakZ),
                part: BIRD_PARTS.beak,
            },
            { geometry: tailGeometry.translate(0, tailY, tailZ), part: BIRD_PARTS.tail },
            ...[-1, 1].map((side) => ({
                geometry: new CylinderGeometry(
                    legs.radius,
                    legs.radius,
                    legs.height,
                    legs.segments
                ).translate(side * legs.offset, legs.height / 2, legs.z),
                part: BIRD_PARTS.leg,
            })),
            ...wings,
        ];
        return mergeGeometries(
            parts.map(({ geometry, part }) => {
                geometry.deleteAttribute("uv");
                geometry.setAttribute(
                    "part",
                    new Float32BufferAttribute(
                        new Float32Array(geometry.getAttribute("position").count).fill(part),
                        1
                    )
                );
                return geometry;
            })
        );
    }

    place(placement: IEffectPlacement): void {
        super.place(placement);
        this.roosts = placement.anchors;
        const birdCount = this.geometry.instanceCount;
        const birdsPerRoost = this.roosts.length ? birdCount / this.roosts.length : 1;
        const perches = new Float32Array(birdCount * 3);
        for (let bird = 0; bird < birdCount; bird += 1) {
            const seats = placement.seats[Math.floor(bird / birdsPerRoost)];
            perches.set(seats[(bird % birdsPerRoost) % seats.length], bird * 3);
        }
        this.geometry.setAttribute("anchor", new InstancedBufferAttribute(perches, 3));
        const flight = new Float32Array(this.roosts.length * 2);
        for (let index = 0; index < flight.length; index += 2) {
            flight[index] = -Flock.LANDING_SECONDS - Flock.AWAY_SECONDS;
            flight[index + 1] = -Flock.LANDING_SECONDS;
        }
        this.flight = new InstancedBufferAttribute(flight, 2, false, birdsPerRoost);
        this.flight.setUsage(DynamicDrawUsage);
        this.geometry.setAttribute("flight", this.flight);
    }

    watch(target: Object3D): void {
        this.watched = target;
    }

    update(deltaSeconds: number): void {
        super.update(deltaSeconds);
        if (!this.watched) return;
        const time = this.timeUniform.value;
        const { position } = this.watched;
        const values = this.flight.array;

        let changed = false;
        for (let roost = 0; roost < this.roosts.length; roost += 1) {
            const roostPoint = this.roosts[roost];
            const near =
                (position.x - roostPoint[0]) ** 2 + (position.z - roostPoint[2]) ** 2 <
                Flock.STARTLE_REACH_SQUARED;
            const first = roost * 2;
            const startledAt = values[first];
            const settledAt = values[first + 1];
            const isAway = startledAt > settledAt;
            const isRested = time - startledAt > Flock.AWAY_SECONDS;
            const isLanding = time - settledAt < Flock.LANDING_SECONDS;
            let slot = -1;
            if (isAway) {
                if (!near && isRested) slot = 1;
            } else if (near && !isLanding) slot = 0;
            if (slot < 0) continue;

            values[first + slot] = time;
            this.flight.addUpdateRange(first + slot, 1);
            changed = true;
        }
        if (changed) this.flight.needsUpdate = true;
    }
}

export class CanopyFall extends InstancedEffect<MeshStandardMaterial> {
    private static readonly LEAF_TEXTURE_SIZE = 64;

    private readonly colors: Color[];

    constructor(
        private readonly spec: ICanopyFallSpec,
        private readonly materialLibrary: MaterialLibrary
    ) {
        super(
            materialLibrary.style(
                new MeshStandardMaterial({
                    map: createShapeTexture(CanopyFall.LEAF_TEXTURE_SIZE, SHAPE_TEXELS.leaf),
                    alphaTest: STYLE.canopy.fallingLeafAlphaTest,
                    side: DoubleSide,
                    vertexColors: true,
                    roughness: STYLE.canopy.fallingLeafRoughness,
                    metalness: STYLE.metalness,
                }),
                "canopy-fall",
                { role: "fallingLeaf", hasTreeOrigin: true, patches: [canopyFallPatch(spec)] }
            ),
            new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
            0
        );
        this.colors = spec.colors.map((hex) => new Color(hex));
        this.sceneObject.receiveShadow = true;
    }

    place({ crowns, scale, seed }: IEffectPlacement): void {
        const count =
            crowns.length === 0 ? 0 : Math.round(crowns.length * this.spec.leavesPerCrown * scale);
        const bases = new Float32Array(count * 3);
        const shapes = new Float32Array(count * 3);
        const seeds = new Float32Array(count * 4);
        const tints = new Float32Array(count * 3);
        const nextRandom = createSeededRandom(seed);

        for (let index = 0; index < count; index += 1) {
            const crown = crowns[Math.floor(nextRandom() * crowns.length)];
            bases.set(crown.base, index * 3);
            const shapeOffset = index * 3;
            shapes[shapeOffset] = crown.bottom;
            shapes[shapeOffset + 1] = crown.top;
            shapes[shapeOffset + 2] = crown.radius;
            for (let channel = 0; channel < 4; channel += 1)
                seeds[index * 4 + channel] = nextRandom();
            this.colors[Math.floor(nextRandom() * this.colors.length)].toArray(tints, index * 3);
        }

        this.geometry.setAttribute(TREE_ORIGIN_ATTRIBUTE, new InstancedBufferAttribute(bases, 3));
        this.geometry.setAttribute("crownShape", new InstancedBufferAttribute(shapes, 3));
        this.geometry.setAttribute("leafSeed", new InstancedBufferAttribute(seeds, 4));
        this.geometry.setAttribute("color", new InstancedBufferAttribute(tints, 3));
        this.geometry.instanceCount = count;
    }

    update(): void {}

    dispose(): void {
        this.sceneObject.removeFromParent();
        this.geometry.dispose();
        this.material.map?.dispose();
        this.materialLibrary.release(this.material);
    }
}

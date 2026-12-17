import type { IGrassTrail, IGrassPressSpec, IEffectMoment } from "@/types/effects";
import { GROUND_COVER } from "@/constants/placement";
import { Vector4, ShaderMaterial, Color, WebGLRenderTarget, Vector2 } from "three";
import type { WebGLRenderer } from "three";
import { metresToUnits } from "@/constants/world";
import type { WorldEnvironment } from "@/world/assets/MaterialLibrary";
import { COVER_BAKE_VERTEX_SHADER, GRASS_TRAIL_UPDATE_FRAGMENT } from "@/shaders/groundCover";
import { compilePass, createPassTarget, renderToTarget } from "@/lib/renderPass";
import { worldTierOf } from "@/store/settingsSlice";
import { store } from "@/store/store";
import { Effect } from "@/systems/effects/EffectBase";

export class GrassTrail implements IGrassTrail {
    private static readonly SLOT_FLOATS = 8;

    private static readonly SOURCE_BLOCK_SHIFT = 5;

    private static readonly SOURCES_PER_BLOCK = 1 << GrassTrail.SOURCE_BLOCK_SHIFT;

    private static readonly USED_OFFSET = GrassTrail.SLOT_FLOATS - 1;

    private static readonly UNSTAMPED = -(2 ** 30);

    droppedStamps = 0;

    unclaimedCharacters = 0;

    private readonly settings = GROUND_COVER.trail;
    private readonly slots: Float32Array;
    private readonly pendingBlocks: Uint8Array;
    private hasPendingStamps = false;
    private readonly freeBlocks: Int32Array;
    private readonly presses: Vector4[];
    private readonly pressMotions: Vector4[];
    private readonly pressTails: Vector4[];
    private readonly tailPositions: Float32Array;
    private readonly tailTicks: Int32Array;
    private readonly material: ShaderMaterial;
    private readonly scratchColor = new Color();
    private readonly neutralColor = new Color();
    private readonly targets: WebGLRenderTarget[] = [];
    private freeCount: number;
    private cueCursor = 0;
    private current = 0;
    private side = 0;
    private focusX = 0;
    private focusZ = 0;
    private hasFocus = false;
    private originX = 0;
    private originZ = 0;
    private tickClock = 0;
    private tickCount = 0;
    private quietTicks = 0;
    private isParked = false;
    private readonly settleTicks: number;
    private readonly span = metresToUnits(this.settings.windowMetres);

    constructor(
        private readonly renderer: WebGLRenderer,
        private readonly environment: WorldEnvironment
    ) {
        const { sourcePool, cueSources, sourcesPerCharacter, maxStamped } = this.settings;
        const slotCount = sourcePool + cueSources;
        this.neutralColor.setRGB(
            this.settings.neutralTexel[0] / 255,
            this.settings.neutralTexel[1] / 255,
            this.settings.neutralTexel[2] / 255
        );
        this.settleTicks =
            Math.ceil(this.settings.ageStepRange / this.settings.ageStepsPerTick) + 1;
        this.slots = new Float32Array(slotCount * GrassTrail.SLOT_FLOATS);
        this.pendingBlocks = new Uint8Array(Math.ceil(slotCount / GrassTrail.SOURCES_PER_BLOCK));
        this.tailPositions = new Float32Array(slotCount * 2);
        this.tailTicks = new Int32Array(slotCount).fill(GrassTrail.UNSTAMPED);
        this.freeCount = Math.floor(sourcePool / sourcesPerCharacter);
        this.freeBlocks = Int32Array.from(
            { length: this.freeCount },
            (_, block) => block * sourcesPerCharacter
        );
        this.presses = Array.from({ length: maxStamped }, () => new Vector4());
        this.pressMotions = Array.from({ length: maxStamped }, () => new Vector4());
        this.pressTails = Array.from({ length: maxStamped }, () => new Vector4());
        this.material = new ShaderMaterial({
            uniforms: {
                previousTrail: { value: null },
                shiftTexels: { value: new Vector2() },
                trailSide: { value: 1 },
                presses: { value: this.presses },
                pressMotions: { value: this.pressMotions },
                pressTails: { value: this.pressTails },
                pressCount: { value: 0 },
            },
            vertexShader: COVER_BAKE_VERTEX_SHADER,
            fragmentShader: GRASS_TRAIL_UPDATE_FRAGMENT,
            depthTest: false,
            depthWrite: false,
        });
    }

    claimSources(): number {
        if (this.freeCount === 0) {
            this.unclaimedCharacters += 1;
            return -1;
        }
        this.freeCount -= 1;
        return this.freeBlocks[this.freeCount];
    }

    releaseSources(first: number): void {
        if (first < 0) return;
        const { sourcesPerCharacter } = this.settings;
        for (let offset = 0; offset < sourcesPerCharacter; offset += 1)
            this.slots[(first + offset) * GrassTrail.SLOT_FLOATS + GrassTrail.USED_OFFSET] = 0;
        this.breakTails(first);
        this.freeBlocks[this.freeCount] = first;
        this.freeCount += 1;
    }

    breakTails(first: number): void {
        if (first < 0) return;
        for (let offset = 0; offset < this.settings.sourcesPerCharacter; offset += 1)
            this.tailTicks[first + offset] = GrassTrail.UNSTAMPED;
    }

    follow(x: number, z: number): void {
        this.focusX = x;
        this.focusZ = z;
        this.hasFocus = true;
    }

    press(
        source: number,
        x: number,
        z: number,
        radius: number,
        strength: number,
        directionX: number,
        directionZ: number,
        radialShare: number
    ): void {
        const base = source * GrassTrail.SLOT_FLOATS;
        const slots = this.slots;
        slots[base] = x;
        slots[base + 1] = z;
        slots[base + 2] = radius;
        slots[base + 3] = strength;
        slots[base + 4] = directionX;
        slots[base + 5] = directionZ;
        slots[base + 6] = radialShare;
        slots[base + GrassTrail.USED_OFFSET] = 1;
        this.hasPendingStamps = true;
        this.pendingBlocks[source >>> GrassTrail.SOURCE_BLOCK_SHIFT] = 1;
    }

    pressCue(
        x: number,
        z: number,
        radius: number,
        strength: number,
        directionX: number,
        directionZ: number,
        radialShare: number
    ): void {
        const { sourcePool, cueSources } = this.settings;
        this.press(
            sourcePool + this.cueCursor,
            x,
            z,
            radius,
            strength,
            directionX,
            directionZ,
            radialShare
        );
        this.cueCursor = (this.cueCursor + 1) % cueSources;
    }

    async warm(): Promise<void> {
        this.ensureTargets();
        await compilePass(this.renderer, this.material, this.targets[0]);
    }

    update(deltaSeconds: number): void {
        if (!this.hasFocus) return;
        const { tickSeconds, maxTicksPerFrame, ageStepsPerTick, ageStepRange } = this.settings;
        this.tickClock = Math.min(this.tickClock + deltaSeconds, tickSeconds * maxTicksPerFrame);
        while (this.tickClock >= tickSeconds) {
            this.tickClock -= tickSeconds;
            this.tick();
        }
        this.environment.uniforms.grassTrailAgeShare.value =
            ((this.tickClock / tickSeconds) * ageStepsPerTick) / ageStepRange;
    }

    clear(): void {
        this.slots.fill(0);
        this.tailTicks.fill(GrassTrail.UNSTAMPED);
        this.pendingBlocks.fill(0);
        this.hasPendingStamps = false;
        this.cueCursor = 0;
        this.clearTargets();
    }

    dispose(): void {
        this.releaseTargets();
        this.material.dispose();
    }

    private clearTargets(): void {
        const { renderer, scratchColor, neutralColor } = this;
        const previousTarget = renderer.getRenderTarget();
        const previousAlpha = renderer.getClearAlpha();
        renderer.getClearColor(scratchColor);
        renderer.setClearColor(neutralColor, this.settings.neutralTexel[3] / 255);
        for (const target of this.targets) {
            renderer.setRenderTarget(target);
            renderer.clear();
        }
        renderer.setClearColor(scratchColor, previousAlpha);
        renderer.setRenderTarget(previousTarget);
    }

    private releaseTargets(): void {
        for (const target of this.targets) target.dispose();
        this.targets.length = 0;
    }

    private ensureTargets(): number {
        const { grassTrailSide: side } = worldTierOf(store.getState().settings.values);
        if (side === this.side) return side;
        this.releaseTargets();
        for (let index = 0; index < 2; index += 1) this.targets.push(createPassTarget(side));
        this.side = side;
        this.clearTargets();
        this.environment.uniforms.grassTrail.value = this.targets[this.current].texture;
        this.originX = Number.NaN;
        return side;
    }

    private collectPresses(nextX: number, nextZ: number, span: number, side: number): number {
        if (!this.hasPendingStamps) return 0;
        this.hasPendingStamps = false;
        const { minRadiusTexels, maxStamped, sourcePool, maxTicksPerFrame } = this.settings;
        const radiusFloor = minRadiusTexels / side;
        const slots = this.slots;
        const pending = this.pendingBlocks;
        const blockSize = GrassTrail.SOURCES_PER_BLOCK;
        const slotCount = slots.length / GrassTrail.SLOT_FLOATS;
        let count = 0;

        for (let pass = 0; pass < 2; pass += 1) {
            const isCharacterPass = pass === 1;
            const firstSlot = isCharacterPass ? 0 : sourcePool;
            const endSlot = isCharacterPass ? sourcePool : slotCount;
            const endBlock = Math.ceil(endSlot / blockSize);
            for (let block = Math.floor(firstSlot / blockSize); block < endBlock; block += 1) {
                if (!pending[block]) continue;
                const first = Math.max(firstSlot, block * blockSize);
                const end = Math.min(endSlot, (block + 1) * blockSize);
                for (let slot = first; slot < end; slot += 1) {
                    const base = slot * GrassTrail.SLOT_FLOATS;
                    if (!slots[base + GrassTrail.USED_OFFSET]) continue;
                    slots[base + GrassTrail.USED_OFFSET] = 0;
                    const x = slots[base];
                    const z = slots[base + 1];
                    const hasTail =
                        isCharacterPass &&
                        this.tickCount - this.tailTicks[slot] <= maxTicksPerFrame;
                    const tailX = hasTail ? this.tailPositions[slot * 2] : x;
                    const tailZ = hasTail ? this.tailPositions[slot * 2 + 1] : z;
                    if (isCharacterPass) {
                        this.tailPositions[slot * 2] = x;
                        this.tailPositions[slot * 2 + 1] = z;
                        this.tailTicks[slot] = this.tickCount;
                    }
                    const radius = Math.max(slots[base + 2] / span, radiusFloor);
                    const u = (x - nextX) / span;
                    const v = (z - nextZ) / span;
                    const tailU = (tailX - nextX) / span;
                    const tailV = (tailZ - nextZ) / span;
                    if (
                        (u < -radius && tailU < -radius) ||
                        (u > 1 + radius && tailU > 1 + radius) ||
                        (v < -radius && tailV < -radius) ||
                        (v > 1 + radius && tailV > 1 + radius)
                    )
                        continue;
                    if (count === maxStamped) {
                        this.droppedStamps += 1;
                        continue;
                    }
                    this.presses[count].set(u, v, radius, slots[base + 3]);
                    this.pressMotions[count].set(
                        slots[base + 4],
                        slots[base + 5],
                        slots[base + 6],
                        0
                    );
                    this.pressTails[count].set(tailU, tailV, 0, 0);
                    count += 1;
                }
            }
        }
        pending.fill(0);
        return count;
    }

    private tick(): void {
        this.tickCount += 1;
        const side = this.ensureTargets();
        const span = this.span;
        const texel = span / side;
        const nextX = Math.round((this.focusX - span / 2) / texel) * texel;
        const nextZ = Math.round((this.focusZ - span / 2) / texel) * texel;
        const isFresh = Number.isNaN(this.originX);
        const uniforms = this.material.uniforms;
        uniforms.shiftTexels.value.set(
            isFresh ? 0 : (nextX - this.originX) / texel,
            isFresh ? 0 : (nextZ - this.originZ) / texel
        );
        const count = this.collectPresses(nextX, nextZ, span, side);
        this.quietTicks = count > 0 ? 0 : this.quietTicks + 1;
        if (this.quietTicks > this.settleTicks) {
            if (this.isParked) return;
            this.isParked = true;
            this.environment.uniforms.grassTrailWindow.value.set(
                this.settings.idleUnits,
                this.settings.idleUnits,
                span
            );
            return;
        }
        this.isParked = false;
        const source = this.targets[this.current];
        const destination = this.targets[1 - this.current];
        uniforms.previousTrail.value = source.texture;
        uniforms.trailSide.value = side;
        uniforms.pressCount.value = count;
        renderToTarget(this.renderer, this.material, destination);
        this.current = 1 - this.current;
        this.originX = nextX;
        this.originZ = nextZ;
        const environmentUniforms = this.environment.uniforms;
        environmentUniforms.grassTrail.value = destination.texture;
        environmentUniforms.grassTrailWindow.value.set(nextX, nextZ, span);
    }
}

export class GrassPress extends Effect {
    private readonly radius: number;

    constructor(
        private readonly spec: IGrassPressSpec,
        private readonly trail: IGrassTrail
    ) {
        super();
        this.radius = metresToUnits(spec.radiusMetres);
    }

    play({ point, direction, strength, speed }: IEffectMoment): void {
        const speedFactor = 1 - this.spec.speedInfluence * (1 - speed);
        this.trail.pressCue(
            point.x,
            point.z,
            this.radius,
            this.spec.strength * strength * speedFactor,
            direction.x,
            direction.z,
            this.spec.radialShare
        );
    }

    update(): void {}

    clear(): void {}

    dispose(): void {}
}

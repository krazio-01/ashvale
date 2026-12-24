import {
    CANOPY_TINT_UNIFORMS,
    FADE_TRANSITION,
    OBJECT_FADE_LOOKS,
    OBJECT_FADE_UNIFORM,
    SHARED_MATERIAL_PATCHES,
    STYLED_BASE,
    STYLED_FOG,
    MATERIAL_FEATURES,
    MATERIAL_ROLE_FEATURES,
    TREE_ORIGIN,
    isCanopy,
    usesTreeOrigin,
} from "@/shaders/materialPatches";
import {
    CANOPY_ROLES,
    CLOSED_HULL_EXTRAS_KEY,
    SHARED_MATERIALS,
    STYLE,
    TERRAIN_DETAIL,
    WIND,
} from "@/constants/world";
import { GROUND_COVER, TRANSITION } from "@/constants/placement";
import { ERRORS } from "@/constants/strings";
import type {
    IEmissiveLift,
    IShaderPatch,
    IUnlitMaterialSpec,
    SharedMaterial,
    MaterialRole,
} from "@/types/world";
import type { ObjectFadeLook } from "@/types/effects";
import type { ISkyGradient, IThemeEnvironment } from "@/types/themes";
import { oklabOf } from "@/lib/color";
import { FULL_TURN, clamp, focalPixelsOf, hashString } from "@/lib/helpers";
import { fillOf, sunDirectionFromSky } from "@/themes/Environment";
import {
    AdditiveBlending,
    Color,
    DataTexture,
    DoubleSide,
    Material,
    MeshBasicMaterial,
    MeshStandardMaterial,
    NormalBlending,
    PerspectiveCamera,
    Texture,
    Vector2,
    Vector3,
    Vector4,
} from "three";
import type { IUniform, Scene } from "three";

const ROLE_FEATURE_PATCHES: Record<string, readonly IShaderPatch[]> = Object.fromEntries(
    Object.entries(MATERIAL_ROLE_FEATURES).map(([role, features]) => [
        role,
        features.map((feature) => MATERIAL_FEATURES[feature]),
    ])
);

const NO_CUSTOM_PATCHES: readonly IShaderPatch[] = [];
const UNLIT_PATCHES: readonly IShaderPatch[] = [STYLED_FOG];

const SHARED_MATERIAL_SET: ReadonlySet<unknown> = new Set(SHARED_MATERIALS);
const EMPTY_PATCH_KEY = hashString("[]");

interface ISkyColorUniforms {
    skyZenithColor: IUniform<Color>;
    skyMiddleColor: IUniform<Color>;
    skyHorizonColor: IUniform<Color>;
}

export interface IStyleUniforms extends ISkyColorUniforms {
    styleStylize: IUniform<number>;
    styleWrap: IUniform<number>;
    styleSunDirection: IUniform<Vector3>;
    styleSunColor: IUniform<Color>;
    styleTranslucency: IUniform<number>;
    styleFogDensity: IUniform<number>;
    styleFogFalloff: IUniform<number>;
    styleFogBase: IUniform<number>;
    styleFogCameraTerm: IUniform<number>;
    styleFogSunColor: IUniform<Color>;
    styleFogSunStrength: IUniform<number>;
    styleRockMoss: IUniform<Vector4>;
    styleRockDust: IUniform<Vector4>;
    styleRockSnow: IUniform<Vector4>;
    styleRockColor: IUniform<Color>;
    styleRockDetail: IUniform<Texture | null>;
    styleRockTone: IUniform<Texture | null>;
    styleRockDetailScale: IUniform<Vector3>;
    styleFocalPixels: IUniform<number>;
    styleGroundField: IUniform<Texture | null>;
    styleGroundFieldFrame: IUniform<Vector4>;
    styleRockFootFade: IUniform<number>;
    styleSkyFill: IUniform<Color>;
}

interface IStyleGround {
    rockColor: string;
    rockDetail: Texture;
    rockTone: Texture;
    rockDetailScale: Vector3;
    field: Texture;
    fieldFrame: Vector4;
    footFade: number;
}

interface IGeometrySurface {
    role: MaterialRole;
    hasUvs: boolean;
    hasVertexColors: boolean;
}

type VariantCopyKind = "plainMesh" | "fade";

interface IObjectFade {
    readonly look: ObjectFadeLook;
    readonly amount: IUniform<number>;
}

interface IStyleOptions {
    role?: MaterialRole;
    sharedMaterial?: SharedMaterial | null;
    hasTreeOrigin?: boolean;
    fade?: boolean;
    objectFade?: IObjectFade;
    patches?: readonly IShaderPatch[];
    uniforms?: Readonly<Record<string, IUniform>>;
}

type CompiledStagePatches = readonly (readonly [chunk: string, include: string, code: string])[];

interface ICompiledShaderPatches {
    readonly vertex: CompiledStagePatches;
    readonly fragment: CompiledStagePatches;
}

export class SkyColors {
    readonly uniforms: ISkyColorUniforms = {
        skyZenithColor: { value: new Color() },
        skyMiddleColor: { value: new Color() },
        skyHorizonColor: { value: new Color() },
    };

    apply(sky: ISkyGradient): void {
        this.uniforms.skyZenithColor.value.set(sky.zenith);
        this.uniforms.skyMiddleColor.value.set(sky.middle);
        this.uniforms.skyHorizonColor.value.set(sky.horizon);
    }
}

export class WorldEnvironment {
    static readonly WIND_DIRECTION = new Vector2(WIND.direction.x, WIND.direction.z);

    private static emptyTrail(): DataTexture {
        const texture = new DataTexture(Uint8Array.from(GROUND_COVER.trail.neutralTexel), 1, 1);
        texture.needsUpdate = true;
        return texture;
    }

    readonly uniforms: {
        time: IUniform<number>;
        windGustTravel: IUniform<number>;
        windFlutterPhase: IUniform<number>;
        windDirection: IUniform<Vector2>;
        grassTrail: IUniform<Texture>;
        grassTrailWindow: IUniform<Vector3>;
        grassTrailAgeShare: IUniform<number>;
        transitionSeconds: IUniform<number>;
    };

    private readonly neutralTrail = WorldEnvironment.emptyTrail();

    constructor() {
        this.uniforms = {
            time: { value: 0 },
            windGustTravel: { value: 0 },
            windFlutterPhase: { value: 0 },
            windDirection: { value: WorldEnvironment.WIND_DIRECTION },
            grassTrail: { value: this.neutralTrail },
            grassTrailWindow: {
                value: new Vector3(GROUND_COVER.trail.idleUnits, GROUND_COVER.trail.idleUnits, 1),
            },
            grassTrailAgeShare: { value: 0 },
            transitionSeconds: { value: TRANSITION.fadeSeconds },
        };
    }

    update(deltaSeconds: number): void {
        const uniforms = this.uniforms;
        uniforms.time.value += deltaSeconds;
        uniforms.windGustTravel.value += deltaSeconds * WIND.gust.speed;
        uniforms.windFlutterPhase.value =
            (uniforms.windFlutterPhase.value + deltaSeconds * WIND.flutterSpeed) % FULL_TURN;
    }

    dispose(): void {
        this.neutralTrail.dispose();
    }
}

export class MaterialLibrary {
    static sharedMaterialOf(source: Material): SharedMaterial | null {
        const tag: unknown = source.userData.sharedMaterial;
        return MaterialLibrary.isSharedMaterial(tag) ? tag : null;
    }

    private static readonly isSharedMaterial = (value: unknown): value is SharedMaterial =>
        SHARED_MATERIAL_SET.has(value);

    private static readonly scratchColor = new Color();
    private static readonly drawingSize = new Vector2();
    private readonly unlitColor = new Color();

    private static setColorAmount(target: Vector4, hex: string, amount: number): void {
        const { r, g, b } = MaterialLibrary.scratchColor.set(hex);
        target.set(r, g, b, amount);
    }

    readonly worldEnvironment = new WorldEnvironment();

    private readonly skyColors = new SkyColors();

    readonly styleUniforms: IStyleUniforms = {
        ...this.skyColors.uniforms,
        styleStylize: { value: STYLE.stylize },
        styleWrap: { value: STYLE.wrap },
        styleSunDirection: { value: new Vector3(0, 1, 0) },
        styleSunColor: { value: new Color() },
        styleTranslucency: { value: STYLE.translucency },
        styleFogDensity: { value: 0 },
        styleFogFalloff: { value: 0 },
        styleFogBase: { value: 0 },
        styleFogCameraTerm: { value: 1 },
        styleFogSunColor: { value: new Color() },
        styleFogSunStrength: { value: 0 },
        styleRockMoss: { value: new Vector4() },
        styleRockDust: { value: new Vector4() },
        styleRockSnow: { value: new Vector4() },
        styleRockColor: { value: new Color() },
        styleRockDetail: { value: null },
        styleRockTone: { value: null },
        styleRockDetailScale: { value: new Vector3() },
        styleFocalPixels: { value: 0 },
        styleGroundField: { value: null },
        styleGroundFieldFrame: { value: new Vector4(0, 0, 1, 1) },
        styleRockFootFade: { value: 0 },
        styleSkyFill: { value: new Color() },
    };

    readonly canopyTintUniforms: Record<string, IUniform<Vector3>> = Object.fromEntries(
        CANOPY_ROLES.map((role) => [CANOPY_TINT_UNIFORMS[role], { value: new Vector3() }])
    );

    private readonly styledMaterials = new Set<Material>();
    private readonly styleArguments = new WeakMap<Material, [string, IStyleOptions]>();
    private readonly variantCopies: Record<VariantCopyKind, Map<Material, Material>> = {
        plainMesh: new Map(),
        fade: new Map(),
    };
    private readonly materialsByKey = new Map<string, MeshStandardMaterial>();
    private readonly unlitMaterialsByKey = new Map<string, MeshBasicMaterial>();
    private readonly stylePatchesByVariant = new Map<string, readonly IShaderPatch[]>();
    private readonly compiledPatchesByKey = new Map<string, ICompiledShaderPatches>();
    private vertexColorMaterial: MeshStandardMaterial | null = null;
    private hasSpecular = true;

    applyEnvironment(environment: IThemeEnvironment, hasSpecular: boolean): void {
        const { atmosphere, sky, lighting, canopyTints, rockSurface } = environment;
        const uniforms = this.styleUniforms;
        uniforms.styleSunDirection.value.copy(sunDirectionFromSky(sky));
        uniforms.styleSunColor.value
            .set(lighting.sunLightColor)
            .multiplyScalar(lighting.sunLightIntensity);
        this.skyColors.apply(sky);
        const fill = fillOf(environment);
        uniforms.styleSkyFill.value.set(fill.skyColor).multiplyScalar(fill.intensity);
        uniforms.styleFogDensity.value = atmosphere.density;
        uniforms.styleFogFalloff.value = Math.max(atmosphere.heightFalloff, STYLE.fogFalloffFloor);
        uniforms.styleFogBase.value = atmosphere.base;
        uniforms.styleFogSunColor.value.set(atmosphere.sunColor);
        uniforms.styleFogSunStrength.value = atmosphere.sunStrength;
        for (const role of CANOPY_ROLES) {
            const { color, strength } = canopyTints[role];
            const [, tintGreenRed, tintBlueYellow] = oklabOf(color);
            this.canopyTintUniforms[CANOPY_TINT_UNIFORMS[role]].value.set(
                tintGreenRed,
                tintBlueYellow,
                strength
            );
        }

        MaterialLibrary.setColorAmount(
            uniforms.styleRockMoss.value,
            rockSurface.mossColor,
            rockSurface.mossAmount
        );
        MaterialLibrary.setColorAmount(
            uniforms.styleRockDust.value,
            rockSurface.dustColor,
            rockSurface.dustAmount
        );
        MaterialLibrary.setColorAmount(
            uniforms.styleRockSnow.value,
            rockSurface.snowColor,
            rockSurface.snowAmount
        );

        if (hasSpecular === this.hasSpecular) return;
        this.hasSpecular = hasSpecular;
        for (const material of this.styledMaterials) this.applySpecular(material);
    }

    followRenderCamera(scene: Scene): () => void {
        const previous = scene.onBeforeRender;
        const beforeRender: Scene["onBeforeRender"] = (...renderArguments) => {
            previous?.apply(scene, renderArguments);
            const [renderer, , camera] = renderArguments;
            const uniforms = this.styleUniforms;
            if (camera instanceof PerspectiveCamera) {
                const pixelHeight =
                    renderer.getRenderTarget()?.height ??
                    renderer.getDrawingBufferSize(MaterialLibrary.drawingSize).y;
                uniforms.styleFocalPixels.value = focalPixelsOf(pixelHeight, camera.fov);
            }
            uniforms.styleFogCameraTerm.value = Math.exp(
                -clamp(
                    (camera.matrixWorld.elements[13] - uniforms.styleFogBase.value) *
                        uniforms.styleFogFalloff.value,
                    -STYLE.fogCameraDip,
                    STYLE.fogRiseLimit
                )
            );
        };
        scene.onBeforeRender = beforeRender;
        return () => {
            if (scene.onBeforeRender === beforeRender) scene.onBeforeRender = previous;
        };
    }

    applyGround(ground: IStyleGround | null): void {
        const uniforms = this.styleUniforms;
        uniforms.styleRockColor.value.set(ground?.rockColor ?? 0);
        uniforms.styleRockDetail.value = ground?.rockDetail ?? null;
        uniforms.styleRockTone.value = ground?.rockTone ?? null;
        if (ground) uniforms.styleRockDetailScale.value.copy(ground.rockDetailScale);
        else uniforms.styleRockDetailScale.value.set(0, 0, 0);
        uniforms.styleGroundField.value = ground?.field ?? null;
        if (ground) uniforms.styleGroundFieldFrame.value.copy(ground.fieldFrame);
        uniforms.styleRockFootFade.value = ground?.footFade ?? 0;
    }

    style<Styled extends Material>(
        material: Styled,
        programKey: string,
        options: IStyleOptions = {}
    ): Styled {
        const {
            role = "plain",
            sharedMaterial = null,
            hasTreeOrigin = false,
            fade = false,
            objectFade,
            patches = NO_CUSTOM_PATCHES,
            uniforms,
        } = options;
        this.styleArguments.set(material, [programKey, options]);
        if (sharedMaterial) material.userData.sharedMaterial = sharedMaterial;
        const readsTreeOrigin = hasTreeOrigin && usesTreeOrigin(role);
        const variantKey = `${role}|${sharedMaterial ?? "plain"}|${readsTreeOrigin}|${fade}|${objectFade?.look ?? "solid"}`;
        const variantPatches = this.patchesForVariant(
            variantKey,
            role,
            sharedMaterial,
            readsTreeOrigin,
            fade,
            objectFade?.look
        );
        const hasCustomPatches = patches.length > 0;
        this.patchOnCompile(
            material,
            hasCustomPatches ? variantPatches.concat(patches) : variantPatches,
            hasCustomPatches ? undefined : variantKey,
            objectFade ? { ...uniforms, [OBJECT_FADE_UNIFORM]: objectFade.amount } : uniforms
        );
        const patchKey = !hasCustomPatches
            ? EMPTY_PATCH_KEY
            : hashString(JSON.stringify(patches.map(({ vertex, fragment }) => [vertex, fragment])));
        const programCacheKey = `style|${programKey}|${variantKey}|${patchKey}`;
        material.customProgramCacheKey = () => programCacheKey;
        this.styledMaterials.add(material);
        this.applySpecular(material);
        return material;
    }

    private patchesForVariant(
        key: string,
        role: MaterialRole,
        sharedMaterial: SharedMaterial | null,
        readsTreeOrigin: boolean,
        fades: boolean,
        fadeLook: ObjectFadeLook | undefined
    ): readonly IShaderPatch[] {
        const cached = this.stylePatchesByVariant.get(key);
        if (cached) return cached;

        const patches = [STYLED_BASE, STYLED_FOG];
        if (readsTreeOrigin) patches.push(TREE_ORIGIN);
        patches.push(...ROLE_FEATURE_PATCHES[role]);
        if (sharedMaterial) patches.push(SHARED_MATERIAL_PATCHES[sharedMaterial]);
        if (fades) patches.push(FADE_TRANSITION);
        if (fadeLook) patches.push(OBJECT_FADE_LOOKS[fadeLook]);
        this.stylePatchesByVariant.set(key, patches);
        return patches;
    }

    private patchOnCompile(
        material: Material,
        patches: readonly IShaderPatch[],
        patchSetKey?: string,
        ownUniforms?: Readonly<Record<string, IUniform>>
    ): void {
        let cachedPatches: ICompiledShaderPatches | undefined;
        material.onBeforeCompile = (shader) => {
            Object.assign(
                shader.uniforms,
                this.styleUniforms,
                this.canopyTintUniforms,
                this.worldEnvironment.uniforms
            );
            for (const patch of patches) Object.assign(shader.uniforms, patch.uniforms);
            if (ownUniforms) Object.assign(shader.uniforms, ownUniforms);
            if (!cachedPatches && patchSetKey)
                cachedPatches = this.compiledPatchesByKey.get(patchSetKey);
            const vertex =
                cachedPatches?.vertex ?? MaterialLibrary.compileStagePatches(patches, "vertex");
            shader.vertexShader = MaterialLibrary.patchStage(shader.vertexShader, vertex);
            const fragment =
                cachedPatches?.fragment ?? MaterialLibrary.compileStagePatches(patches, "fragment");
            shader.fragmentShader = MaterialLibrary.patchStage(shader.fragmentShader, fragment);
            if (!cachedPatches && patchSetKey) {
                cachedPatches = { vertex, fragment };
                this.compiledPatchesByKey.set(patchSetKey, cachedPatches);
            }
        };
    }

    private static compileStagePatches(
        patches: readonly IShaderPatch[],
        stage: "vertex" | "fragment"
    ): CompiledStagePatches {
        const codeByChunk = new Map<string, string>();
        for (const patch of patches) {
            const replacements = patch[stage]?.replace;
            if (!replacements) continue;
            for (const [chunk, code] of Object.entries(replacements)) {
                if (codeByChunk.has(chunk)) throw new Error(ERRORS.shaderHookConflict(chunk));
                codeByChunk.set(chunk, code);
            }
        }
        for (const patch of patches) {
            const additions = patch[stage]?.after;
            if (!additions) continue;
            for (const [chunk, code] of Object.entries(additions))
                codeByChunk.set(
                    chunk,
                    `${codeByChunk.get(chunk) ?? `#include <${chunk}>`}\n${code}`
                );
        }
        const compiled: [string, string, string][] = [];
        for (const [chunk, code] of codeByChunk)
            compiled.push([chunk, `#include <${chunk}>`, code]);
        return compiled;
    }

    private static patchStage(source: string, stagePatches: CompiledStagePatches): string {
        for (const [chunk, include, code] of stagePatches) {
            const start = source.indexOf(include);
            if (start < 0) throw new Error(ERRORS.shaderHookMissing(chunk));
            source = source.slice(0, start) + code + source.slice(start + include.length);
        }
        return source;
    }

    private static readonly copyOptionsByKind = {
        plainMesh: (options: IStyleOptions): IStyleOptions | null =>
            usesTreeOrigin(options.role ?? "plain") ? { ...options, hasTreeOrigin: true } : null,
        fade: (options: IStyleOptions): IStyleOptions | null => ({ ...options, fade: true }),
    } satisfies Record<VariantCopyKind, (options: IStyleOptions) => IStyleOptions | null>;

    private variantCopy(kind: VariantCopyKind, material: Material): Material {
        const copies = this.variantCopies[kind];
        let copy = copies.get(material);
        if (!copy) {
            const styleArguments = this.styleArguments.get(material);
            if (!styleArguments) return material;

            const [programKey, options] = styleArguments;
            const copyOptions = MaterialLibrary.copyOptionsByKind[kind](options);
            if (!copyOptions) return material;

            copy = this.style(material.clone(), programKey, copyOptions);
            copies.set(material, copy);
        }
        return copy;
    }

    private variantCopiesOf(
        kind: VariantCopyKind,
        material: Material | Material[]
    ): Material | Material[] {
        return Array.isArray(material)
            ? material.map((source) => this.variantCopy(kind, source))
            : this.variantCopy(kind, material);
    }

    getPlainMeshCopies(material: Material | Material[]): Material | Material[] {
        return this.variantCopiesOf("plainMesh", material);
    }

    getFadeCopies(material: Material | Material[]): Material | Material[] {
        return this.variantCopiesOf("fade", material);
    }

    createObjectFadeCopy(material: Material | Material[], objectFade: IObjectFade): Material {
        return this.styledCopyOf(material, (options) => ({ ...options, objectFade }));
    }

    createPatchedCopy(
        material: Material | Material[],
        patch: IShaderPatch,
        uniforms: Readonly<Record<string, IUniform>>
    ): Material {
        return this.styledCopyOf(material, (options) => ({
            ...options,
            patches: [...(options.patches ?? NO_CUSTOM_PATCHES), patch],
            uniforms: { ...options.uniforms, ...uniforms },
        }));
    }

    createEmissiveCopy(
        material: Material | Material[],
        { color, intensity }: IEmissiveLift
    ): Material {
        const copy = this.styledCopyOf(material, (options) => options);
        if (!(copy instanceof MeshStandardMaterial))
            throw new Error(ERRORS.materialCopyUnsupported(copy.type));

        copy.emissive.set(color);
        copy.emissiveIntensity = intensity;
        return copy;
    }

    private styledCopyOf(
        material: Material | Material[],
        optionsOf: (options: IStyleOptions) => IStyleOptions
    ): Material {
        if (Array.isArray(material))
            throw new Error(ERRORS.materialCopyUnsupported("material array"));

        const styleArguments = this.styleArguments.get(material);
        if (!styleArguments) throw new Error(ERRORS.materialCopyUnsupported(material.type));

        const [programKey, options] = styleArguments;
        return this.style(material.clone(), programKey, optionsOf(options));
    }

    track(material: Material): void {
        this.styledMaterials.add(material);
        this.applySpecular(material);
    }

    getVertexColorMaterial(): MeshStandardMaterial {
        this.vertexColorMaterial ??= this.style(
            new MeshStandardMaterial({
                vertexColors: true,
                roughness: TERRAIN_DETAIL.surfaceRoughness,
                metalness: STYLE.metalness,
            }),
            "vertex-color"
        );
        return this.vertexColorMaterial;
    }

    getStyledMaterialForSource(
        source: MeshStandardMaterial,
        { role, hasUvs, hasVertexColors }: IGeometrySurface
    ): MeshStandardMaterial {
        const vertexColors = source.vertexColors && hasVertexColors;
        const sharedMaterial = MaterialLibrary.sharedMaterialOf(source);
        const closedHull = source.userData[CLOSED_HULL_EXTRAS_KEY] === true;
        const map = hasUvs ? source.map : null;
        const normalMap = hasUvs ? source.normalMap : null;
        const emissiveMap = hasUvs ? source.emissiveMap : null;
        const isLeafCutout = isCanopy(role) && source.transparent;
        const alphaTest = isLeafCutout ? STYLE.canopy.leafAlphaCutoff : source.alphaTest;
        const transparent = source.transparent && !isLeafCutout;
        const cacheKey = [
            map?.uuid ?? "untextured",
            normalMap?.uuid ?? "unmapped",
            emissiveMap?.uuid ?? "unglowing",
            source.normalScale.x,
            source.normalScale.y,
            source.color.getHexString(),
            source.emissive.getHexString(),
            source.emissiveIntensity,
            source.roughness,
            vertexColors,
            transparent,
            alphaTest,
            source.side,
            closedHull,
            role,
            sharedMaterial,
        ].join("|");
        const cachedMaterial = this.materialsByKey.get(cacheKey);
        if (cachedMaterial) return cachedMaterial;

        const material = this.style(
            new MeshStandardMaterial({
                color: source.color,
                emissive: source.emissive,
                emissiveIntensity: source.emissiveIntensity,
                emissiveMap,
                map,
                normalMap,
                normalScale: source.normalScale.clone(),
                roughness: source.roughness,
                metalness: STYLE.metalness,
                vertexColors,
                transparent,
                alphaTest,
                alphaToCoverage: alphaTest > 0,
                side: source.side,
                shadowSide: closedHull ? DoubleSide : null,
            }),
            "standard",
            { role, sharedMaterial }
        );

        this.materialsByKey.set(cacheKey, material);
        return material;
    }

    getUnlitMaterial({
        color,
        opacity = 1,
        isAdditive = false,
    }: IUnlitMaterialSpec): MeshBasicMaterial {
        const resolvedColor = this.unlitColor.set(color);
        const cacheKey = [resolvedColor.getHexString(), opacity, isAdditive].join("|");
        const cachedMaterial = this.unlitMaterialsByKey.get(cacheKey);
        if (cachedMaterial) return cachedMaterial;

        const isTransparent = isAdditive || opacity < 1;
        const material = new MeshBasicMaterial({
            color: resolvedColor,
            opacity,
            transparent: isTransparent,
            depthWrite: !isTransparent,
            blending: isAdditive ? AdditiveBlending : NormalBlending,
        });
        if (isAdditive) material.defines = { STYLE_ADDITIVE: "" };
        this.patchOnCompile(material, UNLIT_PATCHES, "unlit|fog");
        const programKey = isAdditive ? "unlit|fog|additive" : "unlit|fog";
        material.customProgramCacheKey = () => programKey;

        this.unlitMaterialsByKey.set(cacheKey, material);
        return material;
    }

    private materialOrCopyInUse(material: Material, inUse: ReadonlySet<Material>): boolean {
        if (inUse.has(material)) return true;
        for (const copies of Object.values(this.variantCopies)) {
            const copy = copies.get(material);
            if (copy !== undefined && this.materialOrCopyInUse(copy, inUse)) return true;
        }
        return false;
    }

    disposeUnused(materialsInUse: ReadonlySet<Material>): void {
        for (const [key, material] of this.materialsByKey) {
            if (this.materialOrCopyInUse(material, materialsInUse)) continue;
            this.release(material);
            this.materialsByKey.delete(key);
        }
    }

    release(material: Material): void {
        this.styledMaterials.delete(material);
        material.dispose();

        for (const copies of Object.values(this.variantCopies)) {
            const copy = copies.get(material);
            if (!copy) continue;
            copies.delete(material);
            this.release(copy);
        }
    }

    dispose(): void {
        this.disposeUnused(new Set());
        for (const material of this.unlitMaterialsByKey.values()) material.dispose();
        this.unlitMaterialsByKey.clear();
        if (this.vertexColorMaterial) this.release(this.vertexColorMaterial);
        this.vertexColorMaterial = null;
        for (const copies of Object.values(this.variantCopies)) {
            for (const copy of copies.values()) this.release(copy);
            copies.clear();
        }
        this.stylePatchesByVariant.clear();
        this.compiledPatchesByKey.clear();
        this.worldEnvironment.dispose();
        this.styledMaterials.clear();
    }

    private applySpecular(material: Material): void {
        const defines = (material.defines ??= {});
        const hasDefine = "STYLE_SPECULAR" in defines;
        if (hasDefine === this.hasSpecular) return;
        if (this.hasSpecular) defines.STYLE_SPECULAR = "";
        else delete defines.STYLE_SPECULAR;
        material.needsUpdate = true;
    }
}

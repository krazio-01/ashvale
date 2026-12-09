import {
    CANOPY_TINT_UNIFORMS,
    SHARED_MATERIAL_PATCHES,
    STYLED_BASE,
    STYLED_FOG,
    MATERIAL_FEATURES,
    MATERIAL_ROLE_FEATURES,
    TREE_ORIGIN,
    isCanopy,
    usesTreeOrigin,
} from "@/shaders/materialPatches";
import { CANOPY_ROLES, SHARED_MATERIALS, STYLE, TERRAIN_DETAIL, WIND } from "@/constants/world";
import { GROUND_COVER } from "@/constants/placement";
import { ERRORS } from "@/constants/strings";
import type { IShaderPatch, IUnlitMaterialSpec, SharedMaterial, MaterialRole } from "@/types/world";
import type { ISkyGradient, IThemeEnvironment } from "@/types/themes";
import { oklabOf } from "@/lib/color";
import { FULL_TURN, clamp, hashString } from "@/lib/helpers";
import { fillOf, sunDirectionFromSky } from "@/themes/Environment";
import {
    AdditiveBlending,
    Color,
    DataTexture,
    Material,
    MeshBasicMaterial,
    MeshStandardMaterial,
    MathUtils,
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
    styleRockRepeatPixels: IUniform<number>;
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

interface IStyleOptions {
    role?: MaterialRole;
    sharedMaterial?: SharedMaterial | null;
    hasTreeOrigin?: boolean;
    patches?: readonly IShaderPatch[];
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
    static readonly WIND_DIRECTION = new Vector2(Math.sin(WIND.heading), Math.cos(WIND.heading));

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
        styleRockRepeatPixels: { value: 0 },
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
    private readonly plainMeshCopies = new Map<Material, Material>();
    private readonly tintedCopies = new Map<Material, Material>();
    private readonly materialsByKey = new Map<string, MeshStandardMaterial>();
    private readonly unlitMaterialsByKey = new Map<string, MeshBasicMaterial>();
    private readonly compiledPatchesByKey = new Map<string, ICompiledShaderPatches>();
    private readonly copyCaches = [this.plainMeshCopies, this.tintedCopies];
    private vertexColorMaterial: MeshStandardMaterial | null = null;
    private hasSpecular = true;

    applyEnvironment(environment: IThemeEnvironment, hasSpecular: boolean): void {
        const { atmosphere } = environment;
        const uniforms = this.styleUniforms;
        uniforms.styleSunDirection.value.copy(sunDirectionFromSky(environment.sky));
        uniforms.styleSunColor.value
            .set(environment.lighting.sunLightColor)
            .multiplyScalar(environment.lighting.sunLightIntensity);
        this.skyColors.apply(environment.sky);
        const fill = fillOf(environment);
        uniforms.styleSkyFill.value.set(fill.skyColor).multiplyScalar(fill.intensity);
        uniforms.styleFogDensity.value = atmosphere.density;
        uniforms.styleFogFalloff.value = Math.max(atmosphere.heightFalloff, STYLE.fogFalloffFloor);
        uniforms.styleFogBase.value = atmosphere.base;
        uniforms.styleFogSunColor.value.set(atmosphere.sunColor);
        uniforms.styleFogSunStrength.value = atmosphere.sunStrength;
        for (const role of CANOPY_ROLES) {
            const { color, strength } = environment.canopyTints[role];
            const [, tintGreenRed, tintBlueYellow] = oklabOf(color);
            this.canopyTintUniforms[CANOPY_TINT_UNIFORMS[role]].value.set(
                tintGreenRed,
                tintBlueYellow,
                strength
            );
        }

        const { rockSurface } = environment;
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
            const detailRepeats = uniforms.styleRockDetailScale.value.x;
            if (camera instanceof PerspectiveCamera && detailRepeats > 0) {
                const pixelHeight =
                    renderer.getRenderTarget()?.height ??
                    renderer.getDrawingBufferSize(MaterialLibrary.drawingSize).y;
                uniforms.styleRockRepeatPixels.value =
                    pixelHeight /
                    (2 * Math.tan(MathUtils.degToRad(camera.fov) / 2) * detailRepeats);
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
            patches = [],
        } = options;
        this.styleArguments.set(material, [programKey, options]);
        const readsTreeOrigin = hasTreeOrigin && usesTreeOrigin(role);
        const stylePatches: IShaderPatch[] = [STYLED_BASE, STYLED_FOG];
        if (readsTreeOrigin) stylePatches.push(TREE_ORIGIN);
        stylePatches.push(...ROLE_FEATURE_PATCHES[role]);
        if (sharedMaterial) stylePatches.push(SHARED_MATERIAL_PATCHES[sharedMaterial]);
        stylePatches.push(...patches);
        const variantKey = `${role}|${sharedMaterial ?? "plain"}|${readsTreeOrigin}`;
        const patchSetKey = patches.length === 0 ? variantKey : undefined;
        this.patchOnCompile(material, stylePatches, patchSetKey);
        const patchKey =
            patches.length === 0
                ? EMPTY_PATCH_KEY
                : hashString(
                      JSON.stringify(patches.map(({ vertex, fragment }) => [vertex, fragment]))
                  );
        const programCacheKey = `style|${programKey}|${variantKey}|${patchKey}`;
        material.customProgramCacheKey = () => programCacheKey;
        this.styledMaterials.add(material);
        this.applySpecular(material);
        return material;
    }

    private patchOnCompile(
        material: Material,
        patches: readonly IShaderPatch[],
        patchSetKey?: string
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
        for (const patch of patches)
            for (const [chunk, code] of Object.entries(patch[stage]?.replace ?? {})) {
                if (codeByChunk.has(chunk)) throw new Error(ERRORS.shaderHookConflict(chunk));
                codeByChunk.set(chunk, code);
            }
        for (const patch of patches)
            for (const [chunk, code] of Object.entries(patch[stage]?.after ?? {}))
                codeByChunk.set(
                    chunk,
                    `${codeByChunk.get(chunk) ?? `#include <${chunk}>`}\n${code}`
                );
        return [...codeByChunk].map(([chunk, code]): [string, string, string] => [
            chunk,
            `#include <${chunk}>`,
            code,
        ]);
    }

    private static patchStage(source: string, stagePatches: CompiledStagePatches): string {
        for (const [chunk, include, code] of stagePatches) {
            if (!source.includes(include)) throw new Error(ERRORS.shaderHookMissing(chunk));
            source = source.replace(include, () => code);
        }
        return source;
    }

    private static readonly plainMeshOptions = (options: IStyleOptions): IStyleOptions | null =>
        usesTreeOrigin(options.role ?? "plain") ? { ...options, hasTreeOrigin: true } : null;

    private static readonly tintedOptions = (options: IStyleOptions): IStyleOptions => options;

    private static readonly enableVertexColors = (copy: Material): void => {
        copy.vertexColors = true;
    };

    private styledCopy<Source extends Material>(
        material: Source,
        copies: Map<Material, Material>,
        copyOptionsOf: (options: IStyleOptions) => IStyleOptions | null,
        finishCopy?: (copy: Material) => void
    ): Source {
        let copy = copies.get(material);
        if (!copy) {
            const styleArguments = this.styleArguments.get(material);
            if (!styleArguments) return material;

            const [programKey, options] = styleArguments;
            const copyOptions = copyOptionsOf(options);
            if (!copyOptions) return material;

            copy = this.style(material.clone(), programKey, copyOptions);
            finishCopy?.(copy);
            copies.set(material, copy);
        }
        return copy as Source;
    }

    getPlainMeshCopies(material: Material | Material[]): Material | Material[] {
        return Array.isArray(material)
            ? material.map((source) =>
                  this.styledCopy(source, this.plainMeshCopies, MaterialLibrary.plainMeshOptions)
              )
            : this.styledCopy(material, this.plainMeshCopies, MaterialLibrary.plainMeshOptions);
    }

    getTintedCopy<Source extends Material>(material: Source): Source {
        return this.styledCopy(
            material,
            this.tintedCopies,
            MaterialLibrary.tintedOptions,
            MaterialLibrary.enableVertexColors
        );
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
        const map = hasUvs ? source.map : null;
        const normalMap = hasUvs ? source.normalMap : null;
        const isLeafCutout = isCanopy(role) && source.transparent;
        const alphaTest = isLeafCutout ? STYLE.canopy.leafAlphaCutoff : source.alphaTest;
        const transparent = source.transparent && !isLeafCutout;
        const cacheKey = [
            map?.uuid ?? "untextured",
            normalMap?.uuid ?? "unmapped",
            source.normalScale.x,
            source.normalScale.y,
            source.color.getHexString(),
            source.emissive.getHexString(),
            source.roughness,
            vertexColors,
            transparent,
            alphaTest,
            source.side,
            role,
            sharedMaterial,
        ].join("|");
        const cachedMaterial = this.materialsByKey.get(cacheKey);
        if (cachedMaterial) return cachedMaterial;

        const material = this.style(
            new MeshStandardMaterial({
                color: source.color,
                emissive: source.emissive,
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
        this.patchOnCompile(material, [STYLED_FOG], "unlit|fog");
        const programKey = isAdditive ? "unlit|fog|additive" : "unlit|fog";
        material.customProgramCacheKey = () => programKey;

        this.unlitMaterialsByKey.set(cacheKey, material);
        return material;
    }

    private materialOrCopyInUse(material: Material, inUse: ReadonlySet<Material>): boolean {
        if (inUse.has(material)) return true;
        for (const copies of this.copyCaches) {
            const copy = copies.get(material);
            if (copy && this.materialOrCopyInUse(copy, inUse)) return true;
        }
        return false;
    }

    disposeUnused(materialsInUse: ReadonlySet<Material>): void {
        const texturesInUse = new Set<Texture>();
        const discarded: [string, MeshStandardMaterial][] = [];
        for (const [key, material] of this.materialsByKey) {
            if (this.materialOrCopyInUse(material, materialsInUse)) {
                if (material.map) texturesInUse.add(material.map);
                if (material.normalMap) texturesInUse.add(material.normalMap);
            } else {
                discarded.push([key, material]);
            }
        }
        for (const material of materialsInUse)
            if (material instanceof MeshStandardMaterial || material instanceof MeshBasicMaterial) {
                if (material.map) texturesInUse.add(material.map);
                if (material instanceof MeshStandardMaterial && material.normalMap)
                    texturesInUse.add(material.normalMap);
            }

        const releasedTextures = new Set<Texture>();
        for (const [key, material] of discarded) {
            this.release(material);
            for (const texture of [material.map, material.normalMap]) {
                if (!texture || texturesInUse.has(texture) || releasedTextures.has(texture))
                    continue;
                texture.dispose();
                releasedTextures.add(texture);
            }
            this.materialsByKey.delete(key);
        }
    }

    release(material: Material): void {
        this.styledMaterials.delete(material);
        material.dispose();

        for (const copies of this.copyCaches) {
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
        for (const copies of this.copyCaches) {
            for (const copy of copies.values()) this.release(copy);
            copies.clear();
        }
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

import {
    BackSide,
    DoubleSide,
    FrontSide,
    InstancedMesh,
    Mesh,
    MeshDepthMaterial,
    SkinnedMesh,
    Texture,
    WebGLRenderTarget,
} from "three";
import type { Camera, Material, Object3D, Scene, Side, WebGLProgram, WebGLRenderer } from "three";
import { QUALITY_PRESETS } from "@/constants/ui";
import { WORLD_BUILD } from "@/constants/world";
import { TimeSlice, asArray, isRecord, keysOf, waitMs } from "@/lib/helpers";
import type { IGameSettings } from "@/types/ui";
import { ShadowLight } from "@/world/ShadowLight";
import { MaterialOverride } from "@/systems/effects/Effects";

const ALPHA_TO_COVERAGE_DEPTH_TEST = 0.5;

const SHADOW_SIDE: Record<Side, Side> = {
    [FrontSide]: BackSide,
    [BackSide]: FrontSide,
    [DoubleSide]: DoubleSide,
};

interface IDepthTraits {
    side: Side;
    alphaTest: number;
    map: Texture | null;
    alphaMap: Texture | null;
}

interface IMaterialVariant {
    mesh: Mesh;
    material: Material | Material[];
}

interface IWarmVariants {
    depth: IMaterialVariant[];
    depthMaterials: MeshDepthMaterial[];
    swaps: IMaterialVariant[];
}

export class ShaderWarmer {
    private static retainedDepthMaterials: MeshDepthMaterial[] = [];
    private static supersededDepthMaterials: MeshDepthMaterial[] = [];
    private static runningWarms = 0;

    static shadowVariantsFor(values: IGameSettings): boolean[] {
        const castsShadowStates =
            values.autoQuality && !values.autoQualityMeasured
                ? keysOf(QUALITY_PRESETS).map(
                      (tier) => QUALITY_PRESETS[tier].graphics.shadows !== "off"
                  )
                : [values.shadows !== "off"];
        return [...new Set(castsShadowStates)];
    }

    static async warm(
        renderer: WebGLRenderer,
        root: Object3D,
        camera: Camera,
        scene: Scene,
        signal: AbortSignal,
        shadowVariants: readonly boolean[]
    ): Promise<void> {
        const postProcessingTarget = new WebGLRenderTarget(1, 1);
        try {
            const variants = ShaderWarmer.collectVariants(root);
            if (ShaderWarmer.runningWarms === 0) {
                ShaderWarmer.supersededDepthMaterials = ShaderWarmer.retainedDepthMaterials;
                ShaderWarmer.retainedDepthMaterials = [];
            }
            ShaderWarmer.retainedDepthMaterials.push(...variants.depthMaterials);
            ShaderWarmer.runningWarms += 1;
            try {
                await ShaderWarmer.compileAndLink(
                    renderer,
                    () =>
                        ShaderWarmer.startCompiles(
                            renderer,
                            root,
                            camera,
                            scene,
                            postProcessingTarget,
                            variants,
                            shadowVariants
                        ),
                    signal
                );
            } finally {
                ShaderWarmer.runningWarms -= 1;
                if (ShaderWarmer.runningWarms === 0) {
                    for (const depthMaterial of ShaderWarmer.supersededDepthMaterials)
                        depthMaterial.dispose();
                    ShaderWarmer.supersededDepthMaterials = [];
                }
            }
            const slice = new TimeSlice(WORLD_BUILD.sliceMs);
            for (const texture of texturesUnder(root, renderer)) {
                renderer.initTexture(texture);
                if (slice.isDue) await slice.pause(signal);
            }
        } finally {
            postProcessingTarget.dispose();
        }
    }

    static async warmRenders(
        renderer: WebGLRenderer,
        renderOnce: () => void,
        signal: AbortSignal
    ): Promise<void> {
        await ShaderWarmer.compileAndLink(
            renderer,
            () => {
                const compiling: Promise<unknown>[] = [];
                const draw = renderer.render;
                renderer.render = (scene, camera) => {
                    compiling.push(renderer.compileAsync(scene, camera));
                };
                try {
                    renderOnce();
                } finally {
                    renderer.render = draw;
                }
                return compiling;
            },
            signal
        );
    }

    private static async compileAndLink(
        renderer: WebGLRenderer,
        startCompiles: () => Promise<unknown>[],
        signal: AbortSignal
    ): Promise<void> {
        const existing = new Set(renderer.info.programs);
        const compiling = startCompiles();
        const created = renderer.info.programs?.filter((program) => !existing.has(program)) ?? [];
        await Promise.all(compiling);
        signal.throwIfAborted();
        const slice = new TimeSlice(WORLD_BUILD.sliceMs);
        for (const program of created) {
            while (!ShaderWarmer.isLinked(program)) await waitMs(WORLD_BUILD.sliceMs, signal);
            program.getUniforms();
            if (slice.isDue) await slice.pause(signal);
        }
    }

    private static isLinked(program: WebGLProgram): boolean {
        const isReady: unknown = Reflect.get(program, "isReady");
        return typeof isReady !== "function" || isReady.call(program) === true;
    }

    private static startCompiles(
        renderer: WebGLRenderer,
        root: Object3D,
        camera: Camera,
        scene: Scene,
        target: WebGLRenderTarget,
        { depth, swaps }: IWarmVariants,
        shadowVariants: readonly boolean[]
    ): Promise<unknown>[] {
        const shadowLight = ShadowLight.findIn(scene);
        const castsShadowBefore = shadowLight?.castShadow ?? false;
        const previousTarget = renderer.getRenderTarget();
        const compiling: Promise<unknown>[] = [];
        try {
            renderer.setRenderTarget(target);
            for (const castsShadow of shadowVariants) {
                if (shadowLight) shadowLight.castShadow = castsShadow;
                compiling.push(renderer.compileAsync(root, camera, scene));
                for (const swap of swaps)
                    compiling.push(ShaderWarmer.compileVariant(renderer, swap, camera, scene));
                if (!castsShadow) continue;
                for (const caster of depth)
                    compiling.push(ShaderWarmer.compileVariant(renderer, caster, camera, scene));
            }
        } finally {
            if (shadowLight) shadowLight.castShadow = castsShadowBefore;
            renderer.setRenderTarget(previousTarget);
        }
        return compiling;
    }

    private static compileVariant(
        renderer: WebGLRenderer,
        { mesh, material }: IMaterialVariant,
        camera: Camera,
        scene: Scene
    ): Promise<unknown> {
        const original = mesh.material;
        mesh.material = material;
        try {
            return renderer.compileAsync(mesh, camera, scene);
        } finally {
            mesh.material = original;
        }
    }

    private static collectVariants(root: Object3D): IWarmVariants {
        const depth = new Map<string, IMaterialVariant>();
        const depthMaterials: MeshDepthMaterial[] = [];
        const swaps = new Map<string, IMaterialVariant>();
        root.traverse((object) => {
            if (!(object instanceof Mesh)) return;
            const swapMaterials = MaterialOverride.swapsOf(object) ?? [];
            for (const material of swapMaterials) {
                const key = `${asArray(object.material).map(({ uuid }) => uuid)}|${material.customProgramCacheKey()}|${object.geometry.uuid}|${object.type}`;
                if (!swaps.has(key)) swaps.set(key, { mesh: object, material });
            }
            if (!object.castShadow) return;
            for (const drawn of [object.material, ...swapMaterials]) {
                const traits = asArray(drawn).map(ShaderWarmer.depthTraitsOf);
                const key = ShaderWarmer.depthKeyOf(object, traits);
                if (depth.has(key)) continue;
                const casterMaterials = traits.map((trait) => new MeshDepthMaterial(trait));
                depthMaterials.push(...casterMaterials);
                depth.set(key, {
                    mesh: object,
                    material: Array.isArray(drawn) ? casterMaterials : casterMaterials[0],
                });
            }
        });
        return { depth: [...depth.values()], depthMaterials, swaps: [...swaps.values()] };
    }

    private static depthTraitsOf(material: Material): IDepthTraits {
        return {
            side: material.shadowSide ?? SHADOW_SIDE[material.side],
            alphaTest: material.alphaToCoverage ? ALPHA_TO_COVERAGE_DEPTH_TEST : material.alphaTest,
            map: ShaderWarmer.textureOf(material, "map"),
            alphaMap: ShaderWarmer.textureOf(material, "alphaMap"),
        };
    }

    private static textureOf(material: Material, key: "map" | "alphaMap"): Texture | null {
        const texture: unknown = Reflect.get(material, key);
        return texture instanceof Texture ? texture : null;
    }

    private static depthKeyOf(mesh: Mesh, traits: readonly IDepthTraits[]): string {
        const isInstanced = mesh instanceof InstancedMesh;
        return [
            isInstanced,
            isInstanced && mesh.instanceColor !== null,
            mesh instanceof SkinnedMesh,
            mesh.geometry.attributes.normal !== undefined,
            ...traits.map(
                ({ side, alphaTest, map, alphaMap }) =>
                    `${side}/${alphaTest > 0}/${map?.channel}/${alphaMap?.channel}`
            ),
        ].join("|");
    }
}

function texturesUnder(root: Object3D, renderer: WebGLRenderer): Set<Texture> {
    const materials = new Set<Material>();
    root.traverse((object) => {
        if (!(object instanceof Mesh)) return;
        for (const material of asArray(object.material)) materials.add(material);
    });

    const textures = new Set<Texture>();
    const collect = (candidate: unknown) => {
        if (candidate instanceof Texture && !candidate.isRenderTargetTexture)
            textures.add(candidate);
    };
    for (const material of materials) {
        for (const value of Object.values(material)) collect(value);
        const materialProperties = renderer.properties.get(material);
        const uniforms = isRecord(materialProperties) ? materialProperties.uniforms : null;
        if (!isRecord(uniforms)) continue;
        for (const uniform of Object.values(uniforms))
            if (isRecord(uniform)) collect(uniform.value);
    }
    return textures;
}

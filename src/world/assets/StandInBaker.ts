import {
    Box3,
    BufferGeometry,
    Color,
    Float32BufferAttribute,
    LinearMipmapLinearFilter,
    Mesh,
    MeshStandardMaterial,
    OrthographicCamera,
    SRGBColorSpace,
    Scene,
    Vector3,
    WebGLRenderTarget,
} from "three";
import type { Material, WebGLRenderer } from "three";
import { LOD_DISTANCES, STAND_IN } from "@/constants/placement";
import { LOD_REFERENCE_FOCAL_PIXELS } from "@/constants/ui";
import { STYLE, metresToUnits } from "@/constants/world";
import { FULL_TURN, asArray } from "@/lib/helpers";
import { MATERIAL_FEATURES, MATERIAL_ROLE_FEATURES, isCanopy } from "@/shaders/materialPatches";
import { glslFloat } from "@/shaders/sharedGlsl";
import type {
    CanopyRole,
    IModelPart,
    IModelTemplate,
    IShaderPatch,
    MaterialRole,
} from "@/types/world";
import type { MaterialLibrary } from "@/world/assets/MaterialLibrary";

const BAKED_FEATURES: ReadonlySet<keyof typeof MATERIAL_FEATURES> = new Set([
    "leafGain",
    "barkGain",
    "crownShade",
    "twoSided",
]);

const CARD_ROLES: Record<CanopyRole, MaterialRole> = {
    foliage: "foliageCard",
    evergreen: "evergreenCard",
};

const ALBEDO_OUTPUT: IShaderPatch = {
    fragment: {
        after: { alphatest_fragment: "gl_FragColor = vec4( diffuseColor.rgb, 1.0 );\nreturn;" },
    },
};

const LEAF_NORMAL_OUTPUT = normalOutput(1);

const BARK_NORMAL_OUTPUT = normalOutput(0);

interface IStandIn {
    template: IModelTemplate;
    geometry: BufferGeometry;
    targets: WebGLRenderTarget[];
    materials: Material[];
}

export class StandInBaker {
    private static readonly bounds = new Box3();
    private static readonly center = new Vector3();
    private static readonly size = new Vector3();
    private static readonly previousClear = new Color();
    private static readonly clearColors = [new Color(0, 0, 0), new Color(0.5, 0.5, 1)];
    private static readonly SWITCH_UNITS = metresToUnits(LOD_DISTANCES[LOD_DISTANCES.length - 1]);

    private static tileSide(units: number): number {
        return (
            2 **
            Math.ceil(
                Math.log2(
                    Math.max(1, (units * LOD_REFERENCE_FOCAL_PIXELS) / StandInBaker.SWITCH_UNITS)
                )
            )
        );
    }

    private static bakePatches(role: MaterialRole, output: IShaderPatch): IShaderPatch[] {
        return [
            ...MATERIAL_ROLE_FEATURES[role]
                .filter((feature) => BAKED_FEATURES.has(feature))
                .map((feature) => MATERIAL_FEATURES[feature]),
            output,
        ];
    }

    private static cardGeometry(width: number, height: number): BufferGeometry {
        const { center } = StandInBaker;
        const positions: number[] = [];
        const uvs: number[] = [];
        const centers: number[] = [];
        for (const [across, up] of [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
        ]) {
            positions.push(center.x + (across * width) / 2, center.y + (up * height) / 2, center.z);
            uvs.push((across + 1) / 2 / STAND_IN.views, (up + 1) / 2);
            centers.push(center.x, center.z);
        }
        const geometry = new BufferGeometry();
        geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
        geometry.setAttribute(
            "normal",
            new Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3)
        );
        geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
        geometry.setAttribute(STAND_IN.centerAttribute, new Float32BufferAttribute(centers, 2));
        geometry.setIndex([0, 1, 2, 0, 2, 3]);
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        return geometry;
    }

    private readonly standIns = new Map<IModelTemplate, IStandIn>();

    constructor(
        private readonly renderer: WebGLRenderer,
        private readonly materialLibrary: MaterialLibrary
    ) {}

    standInOf(template: IModelTemplate, unitScale: number): IModelTemplate | null {
        const cached = this.standIns.get(template);
        if (cached) return cached.template;
        const canopyPart = template.parts.find((part): part is IModelPart & { role: CanopyRole } =>
            isCanopy(part.role)
        );
        if (!canopyPart) return null;

        const { bounds, center, size } = StandInBaker;
        bounds.makeEmpty();
        for (const { geometry } of template.parts) {
            if (!geometry.boundingBox) geometry.computeBoundingBox();
            if (geometry.boundingBox) bounds.union(geometry.boundingBox);
        }
        bounds.getCenter(center);
        bounds.getSize(size).multiplyScalar(STAND_IN.boundsMargin);
        const width = Math.hypot(size.x, size.z);
        const height = size.y;
        const maximumTile = this.renderer.capabilities.maxTextureSize / STAND_IN.views;
        const tileWidth = Math.min(StandInBaker.tileSide(width * unitScale), maximumTile);
        const tileHeight = Math.min(StandInBaker.tileSide(height * unitScale), maximumTile);

        const targets = [
            this.bakeAtlas(template, width, height, tileWidth, tileHeight, true),
            this.bakeAtlas(template, width, height, tileWidth, tileHeight, false),
        ];
        const [albedo, normal] = targets.map((target) => target.texture);
        const geometry = StandInBaker.cardGeometry(width, height);
        const barkSource = template.parts.find(({ role }) => !isCanopy(role))?.material;
        const canopyCard: [MaterialRole, Material | Material[]] = [
            CARD_ROLES[canopyPart.role],
            canopyPart.material,
        ];
        const cards: [MaterialRole, Material | Material[]][] = barkSource
            ? [["barkCard", barkSource], canopyCard]
            : [canopyCard];
        const materials = cards.map(([role, source]) => {
            const first = Array.isArray(source) ? source[0] : source;
            const card = new MeshStandardMaterial({
                map: albedo,
                normalMap: normal,
                alphaTest: STYLE.canopy.leafAlphaCutoff,
                alphaToCoverage: true,
                roughness: first instanceof MeshStandardMaterial ? first.roughness : 1,
                metalness: 0,
            });
            return this.materialLibrary.style(card, "standInCard", { role });
        });
        const parts: IModelPart[] = materials.map((material, index) => ({
            geometry,
            material,
            role: cards[index][0],
        }));
        const standIn: IStandIn = {
            template: { ...template, parts },
            geometry,
            targets,
            materials,
        };
        this.standIns.set(template, standIn);
        return standIn.template;
    }

    release(template: IModelTemplate): void {
        const standIn = this.standIns.get(template);
        if (!standIn) return;
        this.standIns.delete(template);
        standIn.geometry.dispose();
        for (const material of standIn.materials) this.materialLibrary.release(material);
        for (const target of standIn.targets) target.dispose();
    }

    dispose(): void {
        for (const template of this.standIns.keys()) this.release(template);
    }

    private bakeAtlas(
        template: IModelTemplate,
        width: number,
        height: number,
        tileWidth: number,
        tileHeight: number,
        isAlbedo: boolean
    ): WebGLRenderTarget {
        const { renderer } = this;
        const { center, previousClear, clearColors } = StandInBaker;
        const scene = new Scene();
        const bakeMaterials: Material[] = [];
        for (const { geometry, material, role } of template.parts) {
            const output = isAlbedo
                ? ALBEDO_OUTPUT
                : isCanopy(role)
                  ? LEAF_NORMAL_OUTPUT
                  : BARK_NORMAL_OUTPUT;
            const patches = StandInBaker.bakePatches(role, output);
            const baked = asArray(material).map((source) => {
                const copy = source.clone();
                copy.alphaToCoverage = false;
                copy.transparent = false;
                if (copy.alphaTest > 0 || source.transparent)
                    copy.alphaTest = STYLE.canopy.leafAlphaCutoff;
                bakeMaterials.push(copy);
                return this.materialLibrary.style(copy, "standInBake", { patches });
            });
            scene.add(new Mesh(geometry, Array.isArray(material) ? baked : baked[0]));
        }

        const depth = width;
        const camera = new OrthographicCamera(
            -width / 2,
            width / 2,
            height / 2,
            -height / 2,
            0,
            depth * 2
        );
        const target = new WebGLRenderTarget(tileWidth * STAND_IN.views, tileHeight, {
            generateMipmaps: true,
            minFilter: LinearMipmapLinearFilter,
        });
        if (isAlbedo) target.texture.colorSpace = SRGBColorSpace;

        const previousTarget = renderer.getRenderTarget();
        const previousAlpha = renderer.getClearAlpha();
        const previousAutoClear = renderer.autoClear;
        renderer.getClearColor(previousClear);
        renderer.autoClear = false;
        renderer.setRenderTarget(target);
        renderer.setClearColor(clearColors[isAlbedo ? 0 : 1], 0);
        renderer.clear(true, true, false);
        target.scissorTest = true;
        try {
            for (let view = 0; view < STAND_IN.views; view += 1) {
                const angle = (view / STAND_IN.views) * FULL_TURN;
                camera.position.set(
                    center.x + Math.sin(angle) * depth,
                    center.y,
                    center.z + Math.cos(angle) * depth
                );
                camera.lookAt(center);
                camera.updateMatrixWorld();
                target.viewport.set(view * tileWidth, 0, tileWidth, tileHeight);
                target.scissor.set(view * tileWidth, 0, tileWidth, tileHeight);
                target.texture.generateMipmaps = view === STAND_IN.views - 1;
                renderer.setRenderTarget(target);
                renderer.render(scene, camera);
            }
        } finally {
            target.scissorTest = false;
            target.viewport.set(0, 0, tileWidth * STAND_IN.views, tileHeight);
            renderer.setRenderTarget(previousTarget);
            renderer.setClearColor(previousClear, previousAlpha);
            renderer.autoClear = previousAutoClear;
            for (const material of bakeMaterials) this.materialLibrary.release(material);
        }
        return target;
    }
}

function normalOutput(leafMask: number): IShaderPatch {
    return {
        fragment: {
            after: {
                normal_fragment_maps: `gl_FragColor = vec4( normal * 0.5 + 0.5, ${glslFloat(leafMask)} );\nreturn;`,
            },
        },
    };
}

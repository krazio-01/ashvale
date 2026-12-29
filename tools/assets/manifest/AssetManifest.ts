import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Vector3, Vector3Tuple, Vector2Tuple, Matrix4Tuple } from "three";
import type { SkeletonName } from "@/constants/characters";
import { PLAYER_ASSETS, SKELETONS } from "@/constants/characters";
import { SCALE, PROP_SCALE } from "@/constants/world";
import type { ThemeId } from "@/themes/Biomes";
import type {
    IKitSocket,
    SharedMaterial,
    IStaticPieceExtras,
    IKitModuleExtras,
} from "@/types/world";
import type { RandomSource } from "@/lib/helpers";
import type { ISkeletonDescriptor } from "@/types/characters";
import type { IClothTuning } from "@/types/physics";
import { CLIP_BAKE_FILES } from "../../clips/combatClipManifest";
import { PIPELINE_CONFIG, sourcePathOf, assertExists } from "../../pipeline";
import { ValidationStage, BlenderStage, SkeletonStage, AssembleGlbStage } from "../AssetBuilds";
import type { ILodRule, IAssetCategoryOptions } from "../AssetCategories";
import type { DeepPartial, IPipelineTuning, ISharedTuning, IKitTuning } from "../PipelineTuning";
import { CHARACTER_TUNING_LAYER, ROLE_TUNING, SHARED_TUNING_LAYER } from "../PipelineTuning";
import {
    CharacterValidator,
    SculptValidator,
    ScanValidator,
    ModelValidator,
} from "../AssetValidation";
import {
    ALL_MESHES,
    CHARACTER_RECIPES,
    SCULPT_RECIPES,
    SCAN_RECIPES,
    WEAPON_RECIPES,
} from "../StaticAssetRecipes";
import { AssetKindDefinition } from "./AssetKindBase";
import { KitKind } from "./KitKind";

const CHARACTER_ROLE_DEFAULTS = {
    player: { triangles: 36_000, textureSize: 2048 },
    enemy: { triangles: 15_000, textureSize: 1024 },
    boss: { triangles: 45_000, textureSize: 2048 },
} satisfies Record<string, ICharacterBudget>;

const CHARACTER_ROLE_LOD = {
    player: undefined,
    enemy: PIPELINE_CONFIG.characterLodRule,
    boss: PIPELINE_CONFIG.characterLodRule,
} satisfies Record<keyof typeof CHARACTER_ROLE_DEFAULTS, ILodRule | undefined>;

const CHARACTER_ROLE_FOLDERS = {
    player: () => "",
    enemy: (name) => `enemies/${name}`,
    boss: (name) => `bosses/${name}`,
} satisfies Record<keyof typeof CHARACTER_ROLE_DEFAULTS, (name: string) => string>;

export type CharacterJoints = Record<string, Vector3Tuple>;

export type CharacterRole = keyof typeof CHARACTER_ROLE_DEFAULTS;

interface IConfirmedJoints {
    sourceSha256: string;
    positions: CharacterJoints;
}

interface ICharacterBudget {
    triangles: number;
    textureSize: number;
}

interface IAlbedoGrade {
    saturationScale: number;
    valueExponent: number;
}

interface IRigidProp {
    segmentedParts: readonly number[];
    name?: string;
    bone?: string;
}

interface IBodyOverride {
    exclude?: true;
    attachBone?: string;
    segmentedParts?: readonly number[];
    clothSeed?: Vector3Tuple;
    columns?: number;
    rows?: number;
    feel?: Partial<IClothTuning>;
}

interface ICharacterReferences {
    riggedModel: string;
    segmentedModel: string;
    jointsFromRiggedModel: readonly string[];
}

export interface ICharacterRecipe {
    name: string;
    role: CharacterRole;
    source: string;
    skeleton: SkeletonName;
    fit: { facingYawDegrees: number; heightMetres: number };
    budget?: Partial<ICharacterBudget>;
    albedoGrade?: IAlbedoGrade;
    glow?: boolean;
    tuning?: DeepPartial<IPipelineTuning>;
    props?: readonly IRigidProp[];
    overrides?: Record<string, IBodyOverride>;
    references: ICharacterReferences;
    joints?: IConfirmedJoints;
}

interface ISourcePatch {
    regionMetres: IBoundsMetres;
    facing: Vector3Tuple;
    offsetMetres: Vector3Tuple;
    thicknessMetres: number;
}

export interface IImportedRecipe {
    name: string;
    source: string;
    objects: readonly string[] | typeof ALL_MESHES;
    facingYawDegrees: number;
    triangles: number;
    textureSize: number;
    tuning?: DeepPartial<ISharedTuning>;
    patches?: readonly ISourcePatch[];
}

export interface IWeaponRecipe extends IImportedRecipe {
    isTopHeavy?: true;
}

export interface ISculptRecipe extends IImportedRecipe {
    themes: readonly ThemeId[];
    heightMetres: number;
    embedOnly: boolean;
    sockets?: readonly IKitSocket[];
}

export interface IScanRecipe extends ISculptRecipe {
    sharedMaterial: SharedMaterial;
}

export interface IResolvedBuildBase<TTuning> {
    name: string;
    triangles: number;
    textureSize: number;
    tuning: TTuning;
    referenceHeightMetres: number;
    heightMetres: number | null;
    extras: Readonly<Partial<IStaticPieceExtras>>;
    bakes: boolean;
    propScale: number;
    themes: readonly ThemeId[];
    lodRule: ILodRule | null;
}

type StaticRecipe = IResolvedBuildBase<ISharedTuning>;

export interface IResolvedImportedRecipe extends StaticRecipe {
    source: string;
    objects: readonly string[] | null;
    facingYawDegrees: number;
    patches: readonly ISourcePatch[];
}

interface IResolvedWeaponRecipe extends IResolvedImportedRecipe {
    kind: "weapon";
    isTopHeavy: boolean;
    heightMetres: null;
}

export interface IResolvedSculptRecipe extends IResolvedImportedRecipe {
    kind: "sculpt";
    heightMetres: number;
    extras: Readonly<IStaticPieceExtras>;
}

export interface IResolvedScanRecipe extends Omit<IResolvedSculptRecipe, "kind"> {
    kind: "scan";
    sharedMaterial: SharedMaterial;
}

export interface IKitNoise {
    amplitudeMetres: number;
    featureMetres: number;
}

interface IKitSag {
    metres: number;
    segments: number;
}

export interface ICutPlan {
    source: string;
    object: number;
    sourceScale?: number;
    sourceTiltDegrees?: number;
    sourceYawDegrees?: number;
    bendDegrees?: number;
    alongMetres?: Vector2Tuple;
    frontMetres?: number;
    depthMetres?: number;
    bottomMetres?: number;
    topMetres?: number;
    leanSide?: number;
    leanBack?: number;
    leanBottom?: number;
    leanTop?: number;
    triangles: number;
}

interface IResolvedCut {
    source: string;
    object: number;
    sourceScale: number;
    sourceTiltDegrees: number;
    sourceYawDegrees: number;
    bendDegrees: number;
    alongMetres: Vector2Tuple | null;
    frontMetres: number | null;
    depthMetres: number | null;
    bottomMetres: number | null;
    topMetres: number | null;
    leanSide: number;
    leanBack: number;
    leanBottom: number;
    leanTop: number;
    triangles: number;
    sizeMetres: Vector3Tuple;
    minimumShellMetres: number;
}

export interface IKitCutChecks {
    reliefMetres?: number;
    flatTop?: boolean;
}

interface IVertexTintBand {
    colour: string;
    depthMetres: number;
    minimumUp: number;
    noiseShare: number;
    patchThreshold: number;
}

interface IVertexTint {
    pieceValue: Vector2Tuple;
    heightValue: Vector2Tuple;
    albedoValue: Vector2Tuple;
    valueNoise: number;
    noiseMetres: number;
    bands: readonly IVertexTintBand[];
}

export interface IKitJitter {
    scale: Vector3Tuple;
    yawDegrees: number;
}

export interface IPathFrame {
    point: Vector3;
    side: Vector3;
    miter: number;
}

export interface IKitFlare {
    liftMetres: number;
    segmentsPerSide: number;
    power: number;
}

export interface IKitCourses {
    spacingMetres: number;
    radiusMetres: number;
    sides: number;
    surface: Vector2Tuple;
}

export type KitRepeat = (
    | { mode: "ring"; count: number; radius: number; axis?: Vector3Tuple }
    | { mode: "line"; count: number; step: Vector3Tuple }
    | { mode: "grid"; count: Vector2Tuple; step: readonly [Vector3Tuple, Vector3Tuple] }
) & { jitter?: IKitJitter };

export type KitShape =
    | { shape: "box"; size: Vector3Tuple; sag?: IKitSag }
    | { shape: "cylinder"; radius: number; height: number; sides: number }
    | { shape: "extrude"; profile: readonly Vector2Tuple[]; depth: number }
    | {
          shape: "lathe";
          profile: readonly Vector2Tuple[];
          sides: number;
          flare?: IKitFlare;
          courses?: IKitCourses;
      }
    | {
          shape: "sweep";
          profile: readonly Vector2Tuple[];
          path: readonly Vector3Tuple[];
          closed?: boolean;
          courses?: IKitCourses;
      }
    | { shape: "card"; size: Vector2Tuple }
    | ({ shape: "cut"; size: Vector3Tuple } & ICutPlan);

export type KitSweep =
    | { sweep: "extrude"; profile: readonly Vector2Tuple[]; depth: number; sag: IKitSag | null }
    | { sweep: "lathe"; profile: readonly Vector2Tuple[]; sides: number; sag: null }
    | { sweep: "loft"; rings: readonly Vector3Tuple[][]; closed: boolean; sag: null }
    | { sweep: "card"; size: Vector2Tuple; sag: null }
    | ({ sweep: "cut"; sag: null } & IResolvedCut);

export type KitPart = KitShape & {
    material: string;
    at: Vector3Tuple;
    rotationDegrees?: Vector3Tuple;
    bevelMetres: number;
    noise?: IKitNoise;
    repeat?: KitRepeat;
    overhead?: boolean;
};

export type ResolvedKitPart = KitSweep & {
    material: string;
    bevelMetres: number;
    noise: IKitNoise | null;
    transforms: readonly Matrix4Tuple[];
};

export interface IKitModule {
    name: string;
    parts: readonly KitPart[];
    extras: IKitModuleExtras;
    weldMetres?: number;
    triangleBudget?: number;
    cutChecks?: IKitCutChecks;
}

export type KitMaterial =
    | {
          kind: "baked";
          texture: string;
          reliefMetres: number;
          tileScale: number;
          macroVariation: number;
          tint?: string;
      }
    | { kind: "cutout"; image: string; alphaCutoff: number }
    | { kind: "tiled"; texture: string; tileScale: number; resolution: number; tint?: string }
    | {
          kind: "relief";
          texture: string;
          reliefMetres: number;
          tileScale: number;
          resolution: number;
          tint: string;
      };

export interface IKitRecipe {
    name: string;
    themes: readonly ThemeId[];
    textureSize: number;
    trianglesPerModule: number;
    sharedMaterial?: SharedMaterial;
    materials: Record<string, KitMaterial>;
    modules: readonly IKitModule[];
    tuning?: DeepPartial<IKitTuning>;
    vertexTint?: IVertexTint;
    lodRule?: ILodRule;
}

export interface IBoundsMetres {
    min: Vector3Tuple;
    max: Vector3Tuple;
}

export type ResolvedKitMaterial =
    | {
          kind: "baked";
          texture: string;
          albedo: string;
          height: string;
          info: string;
          reliefMetres: number;
          tileScale: number;
          macroVariation: number;
          tint: string | null;
      }
    | { kind: "cutout"; image: string; alphaCutoff: number }
    | {
          kind: "tiled";
          texture: string;
          albedo: string;
          normal: string;
          info: string;
          imageStem: string;
          normalStem: string;
          tileScale: number;
          resolution: number;
          tint: string | null;
      }
    | {
          kind: "relief";
          texture: string;
          height: string;
          info: string;
          normalStem: string;
          reliefMetres: number;
          tileScale: number;
          resolution: number;
          tint: string;
      };

interface IResolvedCutChecks {
    reliefMetres: number;
    flatTop: boolean;
    shellMetres: number;
}

export interface IResolvedKitModule {
    name: string;
    noiseSeed: number;
    weldMetres: number | null;
    triangleBudget: number | null;
    cutChecks: IResolvedCutChecks | null;
    parts: readonly ResolvedKitPart[];
    extras: IKitModuleExtras;
    boundsMetres: IBoundsMetres;
    partBoundsMetres: readonly IKitPartBounds[];
    minimumTriangles: number;
}

export interface IKitPartBounds extends IBoundsMetres {
    material: string;
}

export interface IResolvedKitRecipe extends StaticRecipe {
    kind: "kit";
    trianglesPerModule: number;
    heightMetres: number;
    tuning: IKitTuning;
    materials: Record<string, ResolvedKitMaterial>;
    modules: readonly IResolvedKitModule[];
    sharedMaterial: SharedMaterial | null;
    sway: { attribute: string; materials: readonly string[] };
    vertexTint: IVertexTint | null;
}

export interface IResolvedCharacterRecipe extends IResolvedBuildBase<IPipelineTuning> {
    kind: "character";
    role: CharacterRole;
    source: string;
    skeleton: string;
    skeletonDescriptor: ISkeletonDescriptor;
    clipLibraries: readonly string[];
    facingYawDegrees: number;
    heightMetres: number;
    albedoGrade: IAlbedoGrade;
    glow: boolean;
    props: readonly IRigidProp[];
    overrides: Record<string, IBodyOverride>;
    references: ICharacterReferences;
    joints: IConfirmedJoints | null;
}

export type KindCategoryOptions = Omit<IAssetCategoryOptions, "kind">;

export type BuildRecipe =
    | IResolvedCharacterRecipe
    | IResolvedSculptRecipe
    | IResolvedScanRecipe
    | IResolvedWeaponRecipe
    | IResolvedKitRecipe;

export type AssetKind = BuildRecipe["kind"];

export type RecipeOf<TKind extends AssetKind> = Extract<BuildRecipe, { kind: TKind }>;

export interface IHouseStorey {
    heightMetres: number;
    wall: "stone" | "timber" | "plank" | "log" | "wattle" | "lacquer";
    jettyMetres: number;
    windows: readonly [front: number, side: number, back: number];
    door: boolean;
}

export interface IPerchDesign {
    legs: "posts" | "block";
    legMaterial: string;
    floorMaterial: string;
    roofMaterial: string | null;
}

export interface IHouseDesign {
    widthMetres: number;
    depthMetres: number;
    plinthMetres: number;
    storeys: readonly IHouseStorey[];
    roof: {
        form: "gable" | "hip";
        ridge: "across" | "along";
        pitchDegrees: number;
        overhangMetres: number;
        material: "tiles" | "slate" | "thatch" | "shingle" | "turf" | "greyTiles";
    };
    plaster: string;
    shutters: string;
    chimneys: readonly Vector2Tuple[];
    sign: boolean;
    flowerBoxes: boolean;
    roosts?: boolean;
    doorMetres?: Vector2Tuple;
    foundation: "plinth" | "stepped" | "stilts";
    condition: "fresh" | "worn" | "ruined";
}

export interface IWallFace {
    lengthMetres: number;
    centreMetres: number;
    plane: number;
    base: number;
    storey: IHouseStorey;
    windows: number;
    door: boolean;
    design: IHouseDesign;
    courseShift: number;
    isRuined: boolean;
    nextRandom: RandomSource;
}

export interface IHouseRow {
    name: string;
    design: IHouseDesign;
}

class CharacterKind extends AssetKindDefinition<IResolvedCharacterRecipe> {
    private static readonly SNAKE_CASE = /^[a-z][a-z0-9_]*$/;

    private static readonly MINIMUM_LATTICE_SIZE = 2;

    private static readonly SKELETON = {
        ual: {
            file: sourcePathOf(PLAYER_ASSETS.clipLibraries.base),
            clipLibraries: PLAYER_ASSETS.clipLibraryPaths.map(sourcePathOf),
        },
    } satisfies Record<SkeletonName, { file: string; clipLibraries: readonly string[] }>;

    private static readonly NEUTRAL_ALBEDO_GRADE: IAlbedoGrade = {
        saturationScale: 1,
        valueExponent: 1,
    };

    private static readonly ALBEDO_GRADE_RANGE = { minimum: 0.3, maximum: 1.5 };

    readonly kind = "character";
    readonly category = {
        name: "characters",
        budgetMegabytes: 32,
        triangleBudget: Math.max(
            ...Object.values(CHARACTER_ROLE_DEFAULTS).map((budget) => budget.triangles)
        ),
        compressesGeometry: false,
        fileBudgetsMegabytes: { [path.basename(CLIP_BAKE_FILES.output)]: 6 },
        unitScale: SCALE.unitsPerMetre,
        importsStagingFolders: true,
        keptTextureRoles: ["emissive"],
    };
    protected readonly stages = [
        new BlenderStage<IResolvedCharacterRecipe>("prepare"),
        new BlenderStage<IResolvedCharacterRecipe>("unwrap"),
        new BlenderStage<IResolvedCharacterRecipe>("bake"),
        new BlenderStage<IResolvedCharacterRecipe>("thickness"),
        new SkeletonStage(),
        new BlenderStage<IResolvedCharacterRecipe>("joints"),
        new BlenderStage<IResolvedCharacterRecipe>("skinned-closeups"),
        new BlenderStage<IResolvedCharacterRecipe>("masks"),
        new BlenderStage<IResolvedCharacterRecipe>("physics"),
        new BlenderStage<IResolvedCharacterRecipe>("rig"),
        new BlenderStage<IResolvedCharacterRecipe>("bones"),
        new BlenderStage<IResolvedCharacterRecipe>("weights"),
        new BlenderStage<IResolvedCharacterRecipe>("skinned-export"),
        new AssembleGlbStage(),
    ];
    protected readonly validation = new ValidationStage("anim", new CharacterValidator());

    override folderOf(name: string): string {
        const recipe = this.find(name);
        if (!recipe) throw new Error(`${name}: no character recipe, so its role folder is unknown`);
        return CHARACTER_ROLE_FOLDERS[recipe.role](name);
    }

    protected resolveRecipes(): readonly IResolvedCharacterRecipe[] {
        return CHARACTER_RECIPES.map(CharacterKind.resolveCharacter);
    }

    protected checkReady(recipe: IResolvedCharacterRecipe): void {
        assertExists(recipe.source, `${recipe.name}: source model not found: ${recipe.source}`);
        assertExists(recipe.skeleton, `${recipe.name}: skeleton not found: ${recipe.skeleton}`);
        for (const reference of [recipe.references.riggedModel, recipe.references.segmentedModel])
            assertExists(reference, `${recipe.name}: reference model not found: ${reference}`);
        CharacterKind.assertBonesExist(recipe);
        CHARACTER_TUNING_LAYER.assert(recipe.name, recipe.tuning);
        CharacterKind.assertAlbedoGrade(recipe);
        CharacterKind.assertOverrides(recipe);
        CharacterKind.assertJointsMatchSource(recipe);
    }

    private static resolveCharacter(recipe: ICharacterRecipe): IResolvedCharacterRecipe {
        const budget = { ...CHARACTER_ROLE_DEFAULTS[recipe.role], ...recipe.budget };
        return {
            kind: "character",
            ...AssetKindDefinition.resolveBase(
                { name: recipe.name, ...budget },
                {
                    tuning: CHARACTER_TUNING_LAYER.resolve(ROLE_TUNING[recipe.role], recipe.tuning),
                    heightMetres: recipe.fit.heightMetres,
                    bakes: true,
                    propScale: 1,
                    lodRule: CHARACTER_ROLE_LOD[recipe.role],
                }
            ),
            role: recipe.role,
            source: AssetKindDefinition.fromGameAssets(recipe.source),
            skeleton: CharacterKind.SKELETON[recipe.skeleton].file,
            skeletonDescriptor: SKELETONS[recipe.skeleton],
            clipLibraries: CharacterKind.SKELETON[recipe.skeleton].clipLibraries,
            facingYawDegrees: recipe.fit.facingYawDegrees,
            albedoGrade: recipe.albedoGrade ?? CharacterKind.NEUTRAL_ALBEDO_GRADE,
            glow: recipe.glow ?? false,
            props: recipe.props ?? [],
            overrides: recipe.overrides ?? {},
            references: {
                riggedModel: AssetKindDefinition.fromGameAssets(recipe.references.riggedModel),
                segmentedModel: AssetKindDefinition.fromGameAssets(
                    recipe.references.segmentedModel
                ),
                jointsFromRiggedModel: recipe.references.jointsFromRiggedModel,
            },
            joints: recipe.joints ?? null,
        };
    }

    private static assertBonesExist(recipe: IResolvedCharacterRecipe): void {
        const skeleton = recipe.skeletonDescriptor;
        const known = new Set<string>([...skeleton.measuredJoints, ...skeleton.rig.coreBones]);
        known.delete(skeleton.bones.headTop);
        const requireBone = (field: string, bone: string): void => {
            if (!known.has(bone))
                throw new Error(
                    `${recipe.name}: ${field} ${bone} is not a bone of skeleton ${recipe.skeleton}`
                );
        };
        for (const bone of recipe.references.jointsFromRiggedModel)
            requireBone("references.jointsFromRiggedModel", bone);
        for (const prop of recipe.props)
            if (prop.bone) requireBone(`prop ${prop.name ?? prop.segmentedParts} bone`, prop.bone);
        for (const [name, override] of Object.entries(recipe.overrides))
            if (override.attachBone)
                requireBone(`override ${name} attachBone`, override.attachBone);
        if (!recipe.joints) return;
        const confirmed = Object.keys(recipe.joints.positions).sort().join(",");
        if (confirmed !== [...skeleton.measuredJoints].sort().join(","))
            throw new Error(
                `${recipe.name}: confirmed joints ${confirmed} differ from the skeleton's measured joints`
            );
    }

    private static assertAlbedoGrade(recipe: IResolvedCharacterRecipe): void {
        for (const [key, value] of Object.entries(recipe.albedoGrade))
            if (!(
                value >= CharacterKind.ALBEDO_GRADE_RANGE.minimum &&
                value <= CharacterKind.ALBEDO_GRADE_RANGE.maximum
            ))
                throw new Error(
                    `${recipe.name}: albedoGrade.${key} ${value} is outside ${CharacterKind.ALBEDO_GRADE_RANGE.minimum} to ${CharacterKind.ALBEDO_GRADE_RANGE.maximum}`
                );
    }

    private static assertOverrides(recipe: IResolvedCharacterRecipe): void {
        for (const [name, override] of Object.entries(recipe.overrides)) {
            if (!AssetKindDefinition.CAMEL_CASE.test(name) && !CharacterKind.SNAKE_CASE.test(name))
                throw new Error(`${recipe.name}: override name ${name} is not a body name`);
            if (override.segmentedParts?.length && override.clothSeed)
                throw new Error(
                    `${recipe.name}: override ${name} has both segmentedParts and clothSeed`
                );
            if (override.segmentedParts?.length && (override.columns || override.rows))
                throw new Error(
                    `${recipe.name}: override ${name} is a garment; its lattice is sized by physics.nodeSpacing, not columns/rows`
                );
            if (override.clothSeed && !override.clothSeed.every(Number.isFinite))
                throw new Error(`${recipe.name}: override ${name} has a non-finite clothSeed`);
            for (const [field, value] of Object.entries({
                columns: override.columns,
                rows: override.rows,
            }))
                if (
                    value !== undefined &&
                    (!Number.isInteger(value) || value < CharacterKind.MINIMUM_LATTICE_SIZE)
                )
                    throw new Error(
                        `${recipe.name}: override ${name} ${field} must be a whole number of at least ${CharacterKind.MINIMUM_LATTICE_SIZE}`
                    );
        }
        for (const prop of recipe.props)
            if (!prop.segmentedParts.length)
                throw new Error(`${recipe.name}: a prop needs at least one segmented part`);
    }

    private static assertJointsMatchSource(recipe: IResolvedCharacterRecipe): void {
        if (!recipe.joints) return;
        const sourceSha256 = createHash("sha256")
            .update(fs.readFileSync(recipe.source))
            .digest("hex");
        if (sourceSha256 !== recipe.joints.sourceSha256)
            throw new Error(
                `${recipe.name}: the source model changed since its joints were confirmed ` +
                    `(sha256 ${sourceSha256}); remove its joints from tools/assets/StaticAssetRecipes.ts, ` +
                    "rebuild, check them against the character and add them again"
            );
    }
}

abstract class ImportedKind<
    TRecipe extends IResolvedImportedRecipe & BuildRecipe,
> extends AssetKindDefinition<TRecipe> {
    protected checkReady(recipe: TRecipe): void {
        assertExists(recipe.source, `${recipe.name}: source model not found: ${recipe.source}`);
        AssetKindDefinition.assertStaticBudget(recipe, SHARED_TUNING_LAYER);
        if (recipe.heightMetres !== null && !(recipe.heightMetres > 0))
            throw new Error(`${recipe.name}: heightMetres must be above 0`);
        if (recipe.objects?.length === 0)
            throw new Error(
                `${recipe.name}: objects must name at least one mesh or be ${ALL_MESHES}`
            );
        for (const patch of recipe.patches)
            if (
                !patch.regionMetres.min.every(
                    (value, axis) => value < patch.regionMetres.max[axis]
                ) ||
                !(patch.thicknessMetres > 0) ||
                patch.facing.every((component) => component === 0)
            )
                throw new Error(
                    `${recipe.name}: a patch needs a region with min below max, a positive thickness and a facing direction`
                );
    }

    protected static resolveImported<THeight extends number | null>(
        recipe: IImportedRecipe,
        build: { heightMetres: THeight; bakes: boolean; propScale: number }
    ): IResolvedImportedRecipe & { heightMetres: THeight } {
        return {
            ...AssetKindDefinition.resolveBase(recipe, {
                ...build,
                tuning: SHARED_TUNING_LAYER.resolve(recipe.tuning),
            }),
            source: AssetKindDefinition.fromGameAssets(recipe.source),
            objects: recipe.objects === ALL_MESHES ? null : recipe.objects,
            facingYawDegrees: recipe.facingYawDegrees,
            patches: recipe.patches ?? [],
        };
    }
}

class SculptKind extends ImportedKind<IResolvedSculptRecipe> {
    readonly kind = "sculpt";
    readonly category = {
        name: "props",
        budgetMegabytes: 20,
        budgetPerTheme: true,
        unitScale: SCALE.unitsPerMetre,
        lodRule: PIPELINE_CONFIG.lodRule,
    };
    protected readonly stages = [
        new BlenderStage<IResolvedSculptRecipe>("import"),
        new BlenderStage<IResolvedSculptRecipe>("decimate"),
        new BlenderStage<IResolvedSculptRecipe>("unwrap"),
        new BlenderStage<IResolvedSculptRecipe>("bake"),
        new BlenderStage<IResolvedSculptRecipe>("export"),
    ];
    protected readonly validation = new ValidationStage("closeups", new SculptValidator());

    override folderOf(name: string): string {
        return name;
    }

    protected resolveRecipes(): readonly IResolvedSculptRecipe[] {
        return SCULPT_RECIPES.map(SculptKind.resolveSculpt);
    }

    static resolveSculpt(recipe: ISculptRecipe): IResolvedSculptRecipe {
        return {
            kind: "sculpt",
            ...ImportedKind.resolveImported(recipe, {
                heightMetres: recipe.heightMetres,
                bakes: true,
                propScale: PROP_SCALE,
            }),
            extras: { embedOnly: recipe.embedOnly, sockets: recipe.sockets ?? [] },
        };
    }
}

class ScanKind extends ImportedKind<IResolvedScanRecipe> {
    readonly kind = "scan";
    readonly category = {
        name: "nature/boulders",
        budgetMegabytes: 6,
        unitScale: SCALE.unitsPerMetre,
        lodRule: PIPELINE_CONFIG.everyHeightLodRule,
        marksClosedHulls: true,
        cookedOnlyTriangles: { BandWallBroad: 2_394, BandWallLong: 2_382 },
    };
    protected readonly stages = [
        new BlenderStage<IResolvedScanRecipe>("import"),
        new BlenderStage<IResolvedScanRecipe>("decimate"),
        new BlenderStage<IResolvedScanRecipe>("unwrap"),
        new BlenderStage<IResolvedScanRecipe>("bake"),
        new BlenderStage<IResolvedScanRecipe>("shared-material"),
        new BlenderStage<IResolvedScanRecipe>("export"),
    ];
    protected readonly validation = new ValidationStage("closeups", new ScanValidator());

    protected resolveRecipes(): readonly IResolvedScanRecipe[] {
        return SCAN_RECIPES.map(ScanKind.resolveScan);
    }

    private static resolveScan(recipe: IScanRecipe): IResolvedScanRecipe {
        return {
            ...SculptKind.resolveSculpt(recipe),
            kind: "scan",
            sharedMaterial: recipe.sharedMaterial,
        };
    }
}

class WeaponKind extends ImportedKind<IResolvedWeaponRecipe> {
    readonly kind = "weapon";
    readonly category = {
        name: "weapons",
        budgetMegabytes: 6,
        triangleBudget: 15_000,
        keepSourceTextures: true,
    };
    protected readonly stages = [
        new BlenderStage<IResolvedWeaponRecipe>("import"),
        new BlenderStage<IResolvedWeaponRecipe>("align"),
        new BlenderStage<IResolvedWeaponRecipe>("decimate"),
        new BlenderStage<IResolvedWeaponRecipe>("export"),
    ];
    protected readonly validation = new ValidationStage(
        "closeups",
        new ModelValidator<IResolvedWeaponRecipe>()
    );

    override folderOf(name: string): string {
        return name;
    }

    protected resolveRecipes(): readonly IResolvedWeaponRecipe[] {
        return WEAPON_RECIPES.map(WeaponKind.resolveWeapon);
    }

    private static resolveWeapon(recipe: IWeaponRecipe): IResolvedWeaponRecipe {
        return {
            kind: "weapon",
            isTopHeavy: recipe.isTopHeavy === true,
            ...ImportedKind.resolveImported(recipe, {
                heightMetres: null,
                bakes: false,
                propScale: 1,
            }),
        };
    }
}

export const ASSET_KINDS: {
    [TKind in AssetKind]: AssetKindDefinition<RecipeOf<TKind>>;
} = {
    character: new CharacterKind(),
    sculpt: new SculptKind(),
    scan: new ScanKind(),
    weapon: new WeaponKind(),
    kit: new KitKind(),
};

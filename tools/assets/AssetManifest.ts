import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Vector3Tuple, Vector2Tuple, Matrix4Tuple } from "three";
import { Vector3, Box3, Matrix4, Euler, MathUtils } from "three";
import type { SkeletonName } from "@/constants/characters";
import { PLAYER_ASSETS, SKELETONS } from "@/constants/characters";
import { SCALE, PROP_SCALE, STYLE } from "@/constants/world";
import type { ThemeId } from "@/themes/Biomes";
import type {
    IKitSocket,
    SharedMaterial,
    IStaticPieceExtras,
    IKitModuleExtras,
} from "@/types/world";
import type { RandomSource } from "@/lib/helpers";
import { hashString, randomOffset } from "@/lib/helpers";
import type { ISkeletonDescriptor } from "@/types/characters";
import type { IClothTuning } from "@/types/physics";
import { CLIP_BAKE_FILES } from "../clips/combatClipManifest";
import {
    PIPELINE_CONFIG,
    sourcePathOf,
    assertExists,
    fetchTextureSource,
    textureFile,
    textureInfoFile,
} from "../pipeline";
import type { TextureMap } from "../pipeline";
import type { BuildStage } from "./AssetBuilds";
import {
    ValidationStage,
    AssetBuildPipeline,
    BlenderStage,
    SkeletonStage,
    AssembleGlbStage,
} from "./AssetBuilds";
import type { IFarVersion, IAssetCategoryOptions } from "./AssetCategories";
import type {
    DeepPartial,
    IPipelineTuning,
    ISharedTuning,
    IKitTuning,
    TuningLayer,
} from "./PipelineTuning";
import {
    CHARACTER_TUNING_LAYER,
    ROLE_TUNING,
    SHARED_TUNING_LAYER,
    KIT_TUNING_LAYER,
} from "./PipelineTuning";
import {
    CharacterValidator,
    SculptValidator,
    ScanValidator,
    ModelValidator,
    KitValidator,
    extentsOf,
    VALIDATION_LIMITS,
} from "./AssetValidation";
import { ROCK_CUT_KIT } from "./kits/SharedKitParts";
import { WOODLAND_KIT_RECIPES } from "./kits/WoodlandKits";
import { SETTLEMENT_KIT_RECIPES } from "./kits/SettlementKits";
import { RUINS_KIT_RECIPES } from "./kits/RuinsKits";
import { HIGHLANDS_KIT_RECIPES } from "./kits/HighlandsKits";
import {
    ALL_MESHES,
    CHARACTER_RECIPES,
    SCULPT_RECIPES,
    SCAN_RECIPES,
    WEAPON_RECIPES,
} from "./StaticAssetRecipes";
import { seededBy, UP_AXIS } from "./kits/KitPartBuilders";

const CHARACTER_ROLE_DEFAULTS = {
    player: { triangles: 36_000, textureSize: 2048 },
    enemy: { triangles: 15_000, textureSize: 1024 },
    boss: { triangles: 45_000, textureSize: 2048 },
} as const satisfies Record<string, ICharacterBudget>;

const MINIMUM_MITER = 0.2;

const CUT_LEAN = { side: 0.15, back: 0.3, bottom: 0.05, top: 0 };

const COURSE_SINK = 0.35;

const KIT_RECIPES: readonly IKitRecipe[] = [
    ROCK_CUT_KIT,
    ...WOODLAND_KIT_RECIPES,
    ...SETTLEMENT_KIT_RECIPES,
    ...RUINS_KIT_RECIPES,
    ...HIGHLANDS_KIT_RECIPES,
];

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

export interface ISculptRecipe extends IImportedRecipe {
    themes: readonly ThemeId[];
    heightMetres: number;
    embedOnly: boolean;
    sockets?: readonly IKitSocket[];
}

export interface IScanRecipe extends ISculptRecipe {
    sharedMaterial: SharedMaterial;
}

interface IResolvedBuildBase<TTuning> {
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
    farVersion: IFarVersion | null;
}

type IStaticRecipe = IResolvedBuildBase<ISharedTuning>;

export interface IResolvedImportedRecipe extends IStaticRecipe {
    source: string;
    objects: readonly string[] | null;
    facingYawDegrees: number;
    patches: readonly ISourcePatch[];
}

interface IResolvedWeaponRecipe extends IResolvedImportedRecipe {
    kind: "weapon";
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

interface IPathFrame {
    point: Vector3;
    side: Vector3;
    miter: number;
}

interface IKitFlare {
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

type KitRepeat = (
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

type KitSweep =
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

type ResolvedKitPart = KitSweep & {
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
    farVersion?: IFarVersion;
}

export interface IBoundsMetres {
    min: Vector3Tuple;
    max: Vector3Tuple;
}

type ResolvedKitMaterial =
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

interface IResolvedKitModule {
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

export interface IResolvedKitRecipe extends IStaticRecipe {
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
    props: readonly IRigidProp[];
    overrides: Record<string, IBodyOverride>;
    references: ICharacterReferences;
    joints: IConfirmedJoints | null;
}

type KindCategoryOptions = Omit<IAssetCategoryOptions, "kind">;

type BuildRecipe =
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

abstract class AssetKindDefinition<TRecipe extends BuildRecipe> {
    private static readonly PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/;

    protected static readonly CAMEL_CASE = /^[a-z][A-Za-z0-9]*$/;

    protected static readonly fromGameAssets = (file: string): string =>
        path.join(PIPELINE_CONFIG.gameAssetsRoot, file);

    abstract readonly kind: TRecipe["kind"];
    abstract readonly category: KindCategoryOptions;
    protected abstract readonly stages: readonly BuildStage<TRecipe>[];
    protected abstract readonly validation: ValidationStage<TRecipe, unknown>;
    private builtPipeline: AssetBuildPipeline<TRecipe> | null = null;

    get pipeline(): AssetBuildPipeline<TRecipe> {
        this.builtPipeline ??= new AssetBuildPipeline(
            path.join(PIPELINE_CONFIG.builds.workRoot, this.kind),
            this.stages,
            this.validation
        );
        return this.builtPipeline;
    }

    private resolvedRecipes: readonly TRecipe[] | null = null;

    private recipesByName: ReadonlyMap<string, TRecipe> | null = null;

    protected abstract resolveRecipes(): readonly TRecipe[];

    recipes(): readonly TRecipe[] {
        this.resolvedRecipes ??= this.resolveRecipes();
        return this.resolvedRecipes;
    }

    async prepare(_recipe: TRecipe): Promise<void> {}

    find(name: string): TRecipe | undefined {
        if (!this.recipesByName) {
            const byName = new Map<string, TRecipe>();
            for (const recipe of this.recipes()) {
                if (!AssetKindDefinition.PASCAL_CASE.test(recipe.name) || byName.has(recipe.name))
                    throw new Error(
                        `${recipe.name}: recipe names are unique PascalCase, so file names split on "_" find their owner`
                    );
                byName.set(recipe.name, recipe);
            }
            this.recipesByName = byName;
        }
        return this.recipesByName.get(name);
    }

    findOwningFile(fileName: string): TRecipe | undefined {
        const stemEnd = fileName.indexOf("_");
        return stemEnd < 0 ? undefined : this.find(fileName.slice(0, stemEnd));
    }

    moduleNamesOf(_name: string): readonly string[] {
        return [];
    }

    assertReady(recipe: TRecipe): void {
        if (!AssetKindDefinition.PASCAL_CASE.test(recipe.name))
            throw new Error(
                `${this.kind} name ${recipe.name} must be PascalCase letters and digits`
            );
        this.checkReady(recipe);
    }

    protected static assertStaticBudget<TTuning extends ISharedTuning>(
        recipe: IResolvedBuildBase<TTuning>,
        layer: TuningLayer<TTuning>
    ): void {
        layer.assert(recipe.name, recipe.tuning);
        if (!(Number.isInteger(recipe.triangles) && recipe.triangles > 0))
            throw new Error(`${recipe.name}: triangles must be a whole number above 0`);
        if (!(Number.isInteger(Math.log2(recipe.textureSize)) && recipe.textureSize > 0))
            throw new Error(
                `${recipe.name}: textureSize ${recipe.textureSize} must be a power of two`
            );
    }

    protected static resolveBase<TTuning, THeight extends number | null>(
        recipe: {
            name: string;
            triangles: number;
            textureSize: number;
            themes?: readonly ThemeId[];
        },
        build: {
            tuning: TTuning;
            heightMetres: THeight;
            bakes: boolean;
            propScale: number;
            farVersion?: IFarVersion;
        }
    ): IResolvedBuildBase<TTuning> & { heightMetres: THeight } {
        return {
            name: recipe.name,
            triangles: recipe.triangles,
            textureSize: recipe.textureSize,
            tuning: build.tuning,
            referenceHeightMetres: SCALE.humanHeightMetres,
            heightMetres: build.heightMetres,
            extras: {},
            bakes: build.bakes,
            propScale: build.propScale,
            themes: recipe.themes ?? [],
            farVersion: build.farVersion ?? null,
        };
    }

    protected abstract checkReady(recipe: TRecipe): void;
}

class CharacterKind extends AssetKindDefinition<IResolvedCharacterRecipe> {
    private static readonly SNAKE_CASE = /^[a-z][a-z0-9_]*$/;

    private static readonly MINIMUM_LATTICE_SIZE = 2;

    private static readonly SKELETON = {
        ual: {
            file: sourcePathOf(PLAYER_ASSETS.clipLibraries.base),
            clipLibraries: PLAYER_ASSETS.clipLibraryPaths.map(sourcePathOf),
        },
    } as const satisfies Record<SkeletonName, { file: string; clipLibraries: readonly string[] }>;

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
                }
            ),
            role: recipe.role,
            source: AssetKindDefinition.fromGameAssets(recipe.source),
            skeleton: CharacterKind.SKELETON[recipe.skeleton].file,
            skeletonDescriptor: SKELETONS[recipe.skeleton],
            clipLibraries: CharacterKind.SKELETON[recipe.skeleton].clipLibraries,
            facingYawDegrees: recipe.fit.facingYawDegrees,
            albedoGrade: recipe.albedoGrade ?? CharacterKind.NEUTRAL_ALBEDO_GRADE,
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
            for (const [field, value] of [
                ["columns", override.columns],
                ["rows", override.rows],
            ] as const)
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
                    `(sha256 ${sourceSha256}); remove its joints from tools/assets/AssetManifest.ts, ` +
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
                new Vector3(...patch.facing).length() === 0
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
        name: "sculpts",
        budgetMegabytes: 20,
        budgetPerTheme: true,
        unitScale: SCALE.unitsPerMetre,
        farVersion: PIPELINE_CONFIG.farVersion,
    };
    protected readonly stages = [
        new BlenderStage<IResolvedSculptRecipe>("import"),
        new BlenderStage<IResolvedSculptRecipe>("decimate"),
        new BlenderStage<IResolvedSculptRecipe>("unwrap"),
        new BlenderStage<IResolvedSculptRecipe>("bake"),
        new BlenderStage<IResolvedSculptRecipe>("export"),
    ];
    protected readonly validation = new ValidationStage("closeups", new SculptValidator());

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
        name: "scans",
        budgetMegabytes: 6,
        unitScale: SCALE.unitsPerMetre,
        farVersion: { ...PIPELINE_CONFIG.farVersion, errorMetres: 0.08, minimumHeightMetres: 0 },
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

    protected resolveRecipes(): readonly IResolvedWeaponRecipe[] {
        return WEAPON_RECIPES.map(WeaponKind.resolveWeapon);
    }

    private static resolveWeapon(recipe: IImportedRecipe): IResolvedWeaponRecipe {
        return {
            kind: "weapon",
            ...ImportedKind.resolveImported(recipe, {
                heightMetres: null,
                bakes: false,
                propScale: 1,
            }),
        };
    }
}

class KitKind extends AssetKindDefinition<IResolvedKitRecipe> {
    readonly kind = "kit";
    readonly category = {
        name: "kits",
        budgetMegabytes: 14,
        budgetPerTheme: true,
        unitScale: SCALE.unitsPerMetre,
    };
    protected readonly stages = [
        new BlenderStage<IResolvedKitRecipe>("generate"),
        new BlenderStage<IResolvedKitRecipe>("modules"),
        new BlenderStage<IResolvedKitRecipe>("unwrap"),
        new BlenderStage<IResolvedKitRecipe>("bake"),
        new BlenderStage<IResolvedKitRecipe>("module-export"),
    ];
    protected readonly validation = new ValidationStage("module-closeups", new KitValidator());

    protected resolveRecipes(): readonly IResolvedKitRecipe[] {
        return KIT_RECIPES.map(KitKind.resolveKit);
    }

    moduleNamesOf(name: string): readonly string[] {
        return this.find(name)?.modules.map((kitModule) => kitModule.name) ?? [];
    }

    protected checkReady(recipe: IResolvedKitRecipe): void {
        AssetKindDefinition.assertStaticBudget(recipe, KIT_TUNING_LAYER);
        const materialKinds = new Set(Object.values(recipe.materials).map(({ kind }) => kind));
        if (materialKinds.size !== 1)
            throw new Error(
                `${recipe.name}: a kit's materials are all baked, all tiled or all cutout; join mixed pieces as two kits through sockets`
            );
        for (const [slot, material] of Object.entries(recipe.materials)) {
            const files =
                material.kind === "baked"
                    ? [material.albedo, material.height, material.info]
                    : material.kind === "tiled"
                      ? [material.albedo, material.normal, material.info]
                      : material.kind === "relief"
                        ? [material.height, material.info]
                        : [material.image];
            for (const file of files)
                assertExists(file, `${recipe.name}: material ${slot} needs ${file}`);
            if (
                material.kind === "cutout" &&
                !(material.alphaCutoff > 0 && material.alphaCutoff < 1)
            )
                throw new Error(
                    `${recipe.name}: material ${slot} needs an alphaCutoff between 0 and 1`
                );
        }
        if (materialKinds.has("cutout") && Object.keys(recipe.materials).length !== 1)
            throw new Error(`${recipe.name}: a cutout kit has exactly one material`);
        if (recipe.modules.length === 0) throw new Error(`${recipe.name}: a kit needs a module`);
        const names = new Set<string>();
        for (const kitModule of recipe.modules) {
            const label = `${recipe.name}: module ${kitModule.name}`;
            if (!AssetKindDefinition.CAMEL_CASE.test(kitModule.name) || names.has(kitModule.name))
                throw new Error(`${label} needs a unique camelCase name`);
            names.add(kitModule.name);
            if (kitModule.parts.length === 0) throw new Error(`${label} has no parts`);
            for (const part of kitModule.parts) KitKind.assertKitPart(label, part, recipe);
            const budget = kitModule.triangleBudget ?? recipe.trianglesPerModule;
            if (kitModule.minimumTriangles > budget)
                throw new Error(
                    `${label} needs at least ${kitModule.minimumTriangles} triangles, over the per-module budget of ${budget}`
                );
            if (
                kitModule.triangleBudget !== null &&
                kitModule.triangleBudget > recipe.trianglesPerModule
            )
                throw new Error(
                    `${label}: triangleBudget ${kitModule.triangleBudget} is over the kit's trianglesPerModule ${recipe.trianglesPerModule}`
                );
            if (kitModule.weldMetres !== null && !(kitModule.weldMetres > 0))
                throw new Error(`${label}: weldMetres must be above 0`);
            const bounds = new Box3(
                new Vector3(...kitModule.boundsMetres.min),
                new Vector3(...kitModule.boundsMetres.max)
            );
            for (const socket of kitModule.extras.sockets)
                if (!bounds.containsPoint(new Vector3(...socket.at)))
                    throw new Error(`${label}: socket ${socket.name} sits outside its parts`);
        }
    }

    private static assertKitPart(
        label: string,
        part: ResolvedKitPart,
        recipe: IResolvedKitRecipe
    ): void {
        const material = recipe.materials[part.material];
        if (!material) throw new Error(`${label}: material ${part.material} is not declared`);
        if ((part.sweep === "card") !== (material.kind === "cutout"))
            throw new Error(`${label}: cards and only cards use a cutout material`);
        if (part.sweep === "card" && (part.bevelMetres > 0 || part.noise))
            throw new Error(`${label}: a card takes no bevel or noise`);
        if (part.sweep === "card" && !part.size.every((length) => length > 0))
            throw new Error(`${label}: a card needs a positive width and height`);
        if (!(part.bevelMetres >= 0)) throw new Error(`${label}: bevelMetres must be 0 or more`);
        if (part.noise && !(part.noise.amplitudeMetres > 0 && part.noise.featureMetres > 0))
            throw new Error(`${label}: noise needs a positive amplitude and feature size`);
        if (part.transforms.length === 0) throw new Error(`${label}: a part repeats 0 times`);
        if (
            part.sag &&
            !(
                Number.isInteger(part.sag.segments) &&
                part.sag.segments >= 2 &&
                part.sag.metres !== 0
            )
        )
            throw new Error(`${label}: sag needs 2 or more whole segments and a non-zero depth`);
        if (part.sweep === "extrude" && !(part.profile.length >= 3 && part.depth > 0))
            throw new Error(`${label}: an extrude needs 3 profile points and a positive depth`);
        if (
            part.sweep === "loft" &&
            !(
                part.rings.length >= 2 &&
                part.rings.every((ring) => ring.length >= 3 && ring.length === part.rings[0].length)
            )
        )
            throw new Error(`${label}: a sweep needs 2 rings of 3 or more matching points`);
        if (part.sweep === "lathe") {
            if (!(Number.isInteger(part.sides) && part.sides >= 3 && part.profile.length >= 2))
                throw new Error(`${label}: a lathe needs 3 whole sides and 2 profile points`);
            if (
                part.profile.some(([radius]) => radius < 0) ||
                part.profile.some(
                    ([radius], index) =>
                        index > 0 && radius === 0 && part.profile[index - 1][0] === 0
                )
            )
                throw new Error(`${label}: lathe radii must be positive between axis points`);
        }
    }

    override async prepare(recipe: IResolvedKitRecipe): Promise<void> {
        const mapsByTexture = new Map<string, Set<TextureMap>>();
        for (const material of Object.values(recipe.materials)) {
            if (material.kind === "cutout") continue;
            const maps = mapsByTexture.get(material.texture) ?? new Set<TextureMap>();
            if (material.kind === "relief") maps.add("height");
            else maps.add("albedo").add(material.kind === "baked" ? "height" : "normal");
            mapsByTexture.set(material.texture, maps);
        }
        await Promise.all(
            [...mapsByTexture].map(([texture, maps]) => fetchTextureSource(texture, [...maps]))
        );
    }

    private static resolveKit(recipe: IKitRecipe): IResolvedKitRecipe {
        const modules = recipe.modules.map(KitKind.resolveKitModule);
        return {
            kind: "kit",
            ...AssetKindDefinition.resolveBase(
                {
                    ...recipe,
                    triangles: modules.reduce(
                        (sum, kitModule) =>
                            sum + (kitModule.triangleBudget ?? recipe.trianglesPerModule),
                        0
                    ),
                },
                {
                    farVersion: recipe.farVersion,
                    tuning: KIT_TUNING_LAYER.resolve(recipe.tuning),
                    heightMetres: Math.max(
                        ...modules.map((kitModule) => extentsOf(kitModule.boundsMetres)[1])
                    ),
                    bakes: Object.values(recipe.materials).every(
                        (material) => material.kind === "baked"
                    ),
                    propScale: PROP_SCALE,
                }
            ),
            trianglesPerModule: recipe.trianglesPerModule,
            sharedMaterial: recipe.sharedMaterial ?? null,
            vertexTint: recipe.vertexTint ?? null,
            sway: {
                attribute: STYLE.cloth.swayAttribute,
                materials: Object.keys(recipe.materials).filter((slot) =>
                    STYLE.cloth.materialPattern.test(slot)
                ),
            },
            materials: Object.fromEntries(
                Object.entries(recipe.materials).map(
                    ([slot, material]): [string, ResolvedKitMaterial] => [
                        slot,
                        material.kind === "cutout"
                            ? {
                                  ...material,
                                  image: AssetKindDefinition.fromGameAssets(material.image),
                              }
                            : material.kind === "relief"
                              ? {
                                    kind: "relief",
                                    texture: material.texture,
                                    height: textureFile(material.texture, "height"),
                                    info: textureInfoFile(material.texture),
                                    normalStem: `${recipe.name}_${material.texture}`,
                                    reliefMetres: material.reliefMetres,
                                    tileScale: material.tileScale,
                                    resolution: Math.min(material.resolution, recipe.textureSize),
                                    tint: material.tint,
                                }
                              : material.kind === "tiled"
                                ? {
                                      kind: "tiled",
                                      texture: material.texture,
                                      albedo: textureFile(material.texture, "albedo"),
                                      normal: textureFile(material.texture, "normal"),
                                      info: textureInfoFile(material.texture),
                                      imageStem: `${recipe.name}_${slot}`,
                                      normalStem: `${recipe.name}_${material.texture}`,
                                      tileScale: material.tileScale,
                                      resolution: Math.min(material.resolution, recipe.textureSize),
                                      tint: material.tint ?? null,
                                  }
                                : {
                                      kind: "baked",
                                      texture: material.texture,
                                      albedo: textureFile(material.texture, "albedo"),
                                      height: textureFile(material.texture, "height"),
                                      info: textureInfoFile(material.texture),
                                      reliefMetres: material.reliefMetres,
                                      tileScale: material.tileScale,
                                      macroVariation: material.macroVariation,
                                      tint: material.tint ?? null,
                                  },
                    ]
                )
            ),
            modules,
        };
    }

    private static resolveKitModule(kitModule: IKitModule): IResolvedKitModule {
        const nextRandom = seededBy(kitModule.name);
        const parts = kitModule.parts.flatMap((part) => {
            const transforms = KitKind.partTransforms(part, nextRandom);
            return KitKind.sweepsOf(part).map((sweep) => ({ part, sweep, transforms }));
        });
        const corner = new Vector3();
        const partBounds = parts.flatMap(({ part, sweep, transforms }) => {
            const points = KitKind.sweepPoints(sweep);
            return transforms.map((transform) => {
                const box = new Box3();
                for (const point of points)
                    box.expandByPoint(corner.copy(point).applyMatrix4(transform));
                return { material: part.material, overhead: part.overhead === true, box };
            });
        });
        const bounds = new Box3();
        for (const { box } of partBounds) bounds.union(box);
        const origin = new Vector3(
            (bounds.min.x + bounds.max.x) / 2,
            bounds.min.y,
            (bounds.min.z + bounds.max.z) / 2
        );
        const overheadFloors = partBounds.flatMap(({ overhead, box }) =>
            overhead ? [box.min.y - bounds.min.y] : []
        );
        const toOrigin = new Matrix4().makeTranslation(origin.clone().negate());
        const placed = new Matrix4();
        const isCut = parts.some(({ sweep }) => sweep.sweep === "cut");
        return {
            name: kitModule.name,
            noiseSeed: hashString(kitModule.name),
            weldMetres: kitModule.weldMetres ?? null,
            triangleBudget: kitModule.triangleBudget ?? null,
            cutChecks: isCut
                ? {
                      reliefMetres:
                          kitModule.cutChecks?.reliefMetres ?? VALIDATION_LIMITS.cutReliefMetres,
                      flatTop: kitModule.cutChecks?.flatTop ?? false,
                      shellMetres: VALIDATION_LIMITS.cutShellMetres,
                  }
                : null,
            parts: parts.map(({ part, sweep, transforms }) => ({
                ...sweep,
                material: part.material,
                bevelMetres: part.bevelMetres,
                noise: part.noise ?? null,
                transforms: transforms.map((transform) =>
                    placed.multiplyMatrices(toOrigin, transform).toArray()
                ),
            })),
            extras: {
                ...kitModule.extras,
                ...(overheadFloors.length > 0
                    ? {
                          spanLowestShare:
                              Math.min(...overheadFloors) / (bounds.max.y - bounds.min.y),
                      }
                    : {}),
                sockets: kitModule.extras.sockets.map((socket) => ({
                    name: socket.name,
                    at: new Vector3(...socket.at).sub(origin).toArray(),
                })),
            },
            boundsMetres: {
                min: bounds.min.clone().sub(origin).toArray(),
                max: bounds.max.clone().sub(origin).toArray(),
            },
            partBoundsMetres: partBounds.map(({ material, box }) => ({
                material,
                min: box.min.clone().sub(origin).toArray(),
                max: box.max.clone().sub(origin).toArray(),
            })),
            minimumTriangles: parts.reduce(
                (sum, { sweep, transforms }) =>
                    sum + KitKind.sweepTriangles(sweep) * transforms.length,
                0
            ),
        };
    }

    private static sweepsOf(shape: KitShape): KitSweep[] {
        switch (shape.shape) {
            case "box": {
                const [width, height, depth] = shape.size;
                return [
                    {
                        sweep: "extrude",
                        profile: [
                            [-width / 2, 0],
                            [width / 2, 0],
                            [width / 2, height],
                            [-width / 2, height],
                        ],
                        depth,
                        sag: shape.sag ?? null,
                    },
                ];
            }
            case "cylinder":
                return [
                    {
                        sweep: "lathe",
                        profile: [
                            [0, 0],
                            [shape.radius, 0],
                            [shape.radius, shape.height],
                            [0, shape.height],
                        ],
                        sides: shape.sides,
                        sag: null,
                    },
                ];
            case "extrude":
                return [
                    { sweep: "extrude", profile: shape.profile, depth: shape.depth, sag: null },
                ];
            case "lathe":
                if (shape.flare) return KitKind.flaredLathe(shape, shape.flare);
                if (shape.courses) throw new Error("tile courses on a lathe need a flare");
                return [{ sweep: "lathe", profile: shape.profile, sides: shape.sides, sag: null }];
            case "sweep":
                return KitKind.sweptSurface(shape);
            case "card":
                return [{ sweep: "card", size: shape.size, sag: null }];
            case "cut":
                return [KitKind.resolveCut(shape)];
        }
    }

    private static resolveCut(shape: Extract<KitShape, { shape: "cut" }>): KitSweep {
        const { size, ...plan } = shape;
        return {
            sweep: "cut",
            source: AssetKindDefinition.fromGameAssets(plan.source),
            object: plan.object,
            sourceScale: plan.sourceScale ?? 1,
            sourceTiltDegrees: plan.sourceTiltDegrees ?? 0,
            sourceYawDegrees: plan.sourceYawDegrees ?? 0,
            bendDegrees: plan.bendDegrees ?? 0,
            alongMetres: plan.alongMetres ?? null,
            frontMetres: plan.frontMetres ?? null,
            depthMetres: plan.depthMetres ?? null,
            bottomMetres: plan.bottomMetres ?? null,
            topMetres: plan.topMetres ?? null,
            leanSide: plan.leanSide ?? CUT_LEAN.side,
            leanBack: plan.leanBack ?? CUT_LEAN.back,
            leanBottom: plan.leanBottom ?? CUT_LEAN.bottom,
            leanTop: plan.leanTop ?? CUT_LEAN.top,
            triangles: plan.triangles,
            sizeMetres: size,
            minimumShellMetres: VALIDATION_LIMITS.cutShellMetres,
            sag: null,
        };
    }

    private static sweptSurface(shape: Extract<KitShape, { shape: "sweep" }>): KitSweep[] {
        const closed = shape.closed ?? false;
        const frames = KitKind.pathFrames(shape.path, closed);
        const surface: KitSweep = {
            sweep: "loft",
            rings: frames.map((frame) =>
                shape.profile.map(([across, up]) =>
                    frame.point
                        .clone()
                        .addScaledVector(frame.side, across * frame.miter)
                        .add(new Vector3(0, up, 0))
                        .toArray()
                )
            ),
            closed,
            sag: null,
        };
        if (shape.courses && closed)
            throw new Error("tile courses follow an open sweep; a hip roof is a flared lathe");
        return shape.courses
            ? [surface, ...KitKind.tileCourses(shape.profile, shape.courses, frames)]
            : [surface];
    }

    private static pathFrames(path: readonly Vector3Tuple[], closed: boolean): IPathFrame[] {
        if (path.length < 2) throw new Error("a sweep path needs 2 or more points");
        const points = path.map((point) => new Vector3(...point));
        const last = points.length - 1;
        const flat = (from: Vector3, to: Vector3): Vector3 => {
            const direction = to.clone().sub(from).setY(0);
            if (direction.lengthSq() === 0)
                throw new Error("a sweep path needs a horizontal step between points");
            return direction.normalize();
        };
        const sideOf = (direction: Vector3): Vector3 =>
            direction.clone().cross(UP_AXIS).normalize();
        const centre = points
            .reduce((sum, point) => sum.add(point), new Vector3())
            .divideScalar(points.length);
        const frames = points.map((point, index) => {
            const incoming = index > 0 || closed ? flat(points.at(index - 1)!, point) : null;
            const outgoing =
                index < last || closed ? flat(point, points[(index + 1) % points.length]) : null;
            const tangent = (incoming ?? outgoing!)
                .clone()
                .add(outgoing ?? incoming!)
                .normalize();
            const side = sideOf(tangent);
            const miter = 1 / Math.max(side.dot(sideOf(incoming ?? outgoing!)), MINIMUM_MITER);
            return { point, side, miter };
        });
        const outward = frames.reduce(
            (sum, frame) => sum + frame.side.dot(frame.point.clone().sub(centre)),
            0
        );
        if (closed && outward < 0) for (const frame of frames) frame.side.negate();
        return frames;
    }

    private static tileCourses(
        profile: readonly Vector2Tuple[],
        courses: IKitCourses,
        frames: readonly IPathFrame[]
    ): KitSweep[] {
        const surface = KitKind.courseSurface(profile, courses);
        const lengths = frames
            .slice(1)
            .map((frame, index) => frame.point.clone().sub(frames[index].point).setY(0).length());
        const pathLength = lengths.reduce((sum, length) => sum + length, 0);
        const count = Math.floor(pathLength / courses.spacingMetres);
        let segment = 0;
        let walked = 0;
        return Array.from({ length: count }, (_, course) => {
            const along = (course + 0.5) * (pathLength / count);
            while (segment < lengths.length - 1 && walked + lengths[segment] < along)
                walked += lengths[segment++];
            const from = frames[segment];
            const to = frames[segment + 1];
            const point = from.point.clone().lerp(to.point, (along - walked) / lengths[segment]);
            const tangent = to.point.clone().sub(from.point).setY(0).normalize();
            return KitKind.courseTube(
                surface.map(([across, up]) =>
                    point
                        .clone()
                        .addScaledVector(from.side, across)
                        .add(new Vector3(0, up, 0))
                ),
                tangent,
                courses
            );
        });
    }

    private static flaredLathe(
        shape: Extract<KitShape, { shape: "lathe" }>,
        flare: IKitFlare
    ): KitSweep[] {
        const { sides } = shape;
        const outermost = Math.max(...shape.profile.map(([radius]) => radius));
        const corner = (index: number, radius: number): Vector3 => {
            const angle = (2 * Math.PI * index) / sides;
            return new Vector3(radius * Math.cos(angle), 0, radius * Math.sin(angle));
        };
        const edgePoint = (
            edge: number,
            along: number,
            radius: number,
            height: number
        ): Vector3 => {
            const point = corner(edge, radius).lerp(corner(edge + 1, radius), along);
            const fromMiddle = Math.abs(2 * along - 1);
            return point.setY(
                height + flare.liftMetres * ((fromMiddle * radius) / outermost) ** flare.power
            );
        };
        const rings = shape.profile
            .filter(([radius]) => radius > 0)
            .map(([radius, height]) =>
                Array.from({ length: sides * flare.segmentsPerSide }, (_, step) =>
                    edgePoint(
                        Math.floor(step / flare.segmentsPerSide),
                        (step % flare.segmentsPerSide) / flare.segmentsPerSide,
                        radius,
                        height
                    ).toArray()
                )
            );
        const roof: KitSweep = { sweep: "loft", rings, closed: false, sag: null };
        if (!shape.courses) return [roof];
        const { courses } = shape;
        const surface = KitKind.courseSurface(shape.profile, courses);
        const eaveHalf = corner(0, outermost).distanceTo(corner(1, outermost)) / 2;
        const perEdge = Math.floor((2 * eaveHalf) / courses.spacingMetres);
        const courseProfile = surface.map(([radius, height]) => ({
            radius,
            height,
            half: (eaveHalf * radius) / outermost,
        }));
        const tiles: KitSweep[] = [];
        for (let edge = 0; edge < sides; edge++) {
            const tangent = corner(edge + 1, 1)
                .sub(corner(edge, 1))
                .normalize();
            for (let course = 0; course < perEdge; course++) {
                const offset = (course + 0.5) * ((2 * eaveHalf) / perEdge) - eaveHalf;
                const line = courseProfile
                    .filter(({ half }) => Math.abs(offset) <= half)
                    .map(({ radius, height, half }) =>
                        edgePoint(edge, (offset + half) / (2 * half), radius, height)
                    );
                if (line.length >= 2) tiles.push(KitKind.courseTube(line, tangent, courses));
            }
        }
        return [roof, ...tiles];
    }

    private static courseSurface(
        profile: readonly Vector2Tuple[],
        courses: IKitCourses
    ): Vector2Tuple[] {
        const [first, last] = courses.surface;
        const surface = profile.slice(first, last + 1);
        if (!(
            surface.length >= 2 &&
            courses.spacingMetres > 0 &&
            courses.radiusMetres > 0 &&
            courses.sides >= 3
        ))
            throw new Error(
                "courses need 2 surface points, 3 sides and a positive spacing and radius"
            );
        return surface;
    }

    private static courseTube(
        line: readonly Vector3[],
        tangent: Vector3,
        courses: IKitCourses
    ): KitSweep {
        return {
            sweep: "loft",
            rings: line.map((centre, index) => {
                const direction = (line[index + 1] ?? centre)
                    .clone()
                    .sub(line[index - 1] ?? centre)
                    .normalize();
                const lift = direction.clone().cross(tangent).normalize();
                if (lift.y < 0) lift.negate();
                const middle = centre
                    .clone()
                    .addScaledVector(lift, courses.radiusMetres * COURSE_SINK);
                return Array.from({ length: courses.sides }, (_, step) => {
                    const angle = (2 * Math.PI * step) / courses.sides;
                    return middle
                        .clone()
                        .addScaledVector(tangent, courses.radiusMetres * Math.cos(angle))
                        .addScaledVector(lift, courses.radiusMetres * Math.sin(angle))
                        .toArray();
                });
            }),
            closed: false,
            sag: null,
        };
    }

    private static sweepPoints(sweep: KitSweep): Vector3[] {
        if (sweep.sweep === "extrude") {
            const corners = sweep.profile.flatMap(([x, y]) => [
                new Vector3(x, y, sweep.depth / 2),
                new Vector3(x, y, -sweep.depth / 2),
            ]);
            const { sag } = sweep;
            if (!sag) return corners;
            const middleY =
                (Math.min(...sweep.profile.map(([, y]) => y)) +
                    Math.max(...sweep.profile.map(([, y]) => y))) /
                2;
            return [
                ...corners,
                ...sweep.profile.map(([x]) => new Vector3(x + sag.metres, middleY, 0)),
            ];
        }
        if (sweep.sweep === "loft") {
            const points: Vector3[] = [];
            for (const ring of sweep.rings)
                for (const point of ring) points.push(new Vector3(...point));
            return points;
        }
        if (sweep.sweep === "cut") {
            const [width, height, depth] = sweep.sizeMetres;
            return [-1, 1].flatMap((across) =>
                [0, height].flatMap((up) =>
                    [-1, 1].map(
                        (outward) => new Vector3((across * width) / 2, up, (outward * depth) / 2)
                    )
                )
            );
        }
        if (sweep.sweep === "card") {
            const [width, height] = sweep.size;
            return [
                new Vector3(-width / 2, 0, 0),
                new Vector3(width / 2, 0, 0),
                new Vector3(width / 2, height, 0),
                new Vector3(-width / 2, height, 0),
            ];
        }
        const directions = Array.from({ length: sweep.sides }, (_, index) => {
            const angle = (2 * Math.PI * index) / sweep.sides;
            return { cos: Math.cos(angle), sin: Math.sin(angle) };
        });
        const points: Vector3[] = [];
        for (const [radius, y] of sweep.profile)
            for (const { cos, sin } of directions)
                points.push(new Vector3(radius * cos, y, radius * sin));
        return points;
    }

    private static sweepTriangles(sweep: KitSweep): number {
        if (sweep.sweep === "extrude")
            return sweep.sag
                ? 4 * sweep.sag.segments ** 2 + 8 * sweep.sag.segments
                : 4 * sweep.profile.length - 4;
        if (sweep.sweep === "card") return 2;
        if (sweep.sweep === "cut") return sweep.triangles;
        if (sweep.sweep === "loft") {
            const sides = sweep.rings[0].length;
            const spans = sweep.closed ? sweep.rings.length : sweep.rings.length - 1;
            return 2 * spans * sides + (sweep.closed ? 0 : 2 * (sides - 2));
        }
        return sweep.profile
            .slice(1)
            .reduce(
                (sum, [radius], index) =>
                    sum + sweep.sides * (Number(radius > 0) + Number(sweep.profile[index][0] > 0)),
                0
            );
    }

    private static repeatOffset(repeat: KitRepeat): (index: number) => Matrix4 {
        if (repeat.mode === "ring") {
            const spin = new Vector3(...(repeat.axis ?? UP_AXIS.toArray())).normalize();
            const across = new Vector3(1, 0, 0).projectOnPlane(spin);
            const outward = (across.lengthSq() > 0 ? across : new Vector3(0, 0, 1)).normalize();
            const translation = new Matrix4().makeTranslation(
                outward.multiplyScalar(repeat.radius)
            );
            return (index) =>
                new Matrix4()
                    .makeRotationAxis(spin, (2 * Math.PI * index) / repeat.count)
                    .multiply(translation);
        }
        if (repeat.mode === "grid") {
            const across = new Vector3(...repeat.step[0]);
            const along = new Vector3(...repeat.step[1]);
            return (index) =>
                new Matrix4().makeTranslation(
                    across
                        .clone()
                        .multiplyScalar(index % repeat.count[0])
                        .addScaledVector(along, Math.floor(index / repeat.count[0]))
                );
        }
        const step = new Vector3(...repeat.step);
        return (index) => new Matrix4().makeTranslation(step.clone().multiplyScalar(index));
    }

    private static partTransforms(part: KitPart, nextRandom: RandomSource): Matrix4[] {
        const rotation = new Matrix4().makeRotationFromEuler(
            new Euler().setFromVector3(
                new Vector3(...(part.rotationDegrees ?? [0, 0, 0])).multiplyScalar(
                    MathUtils.DEG2RAD
                )
            )
        );
        const translation = new Matrix4().makeTranslation(new Vector3(...part.at));
        const placed = (offset: Matrix4): Matrix4 =>
            translation.clone().multiply(offset).multiply(rotation);
        const { repeat } = part;
        if (!repeat) return [placed(new Matrix4())];
        const counts = repeat.mode === "grid" ? repeat.count : [repeat.count];
        if (!counts.every((count) => Number.isInteger(count) && count >= 1))
            throw new Error(
                `repeat count ${counts.join(" x ")} must be whole numbers of at least 1`
            );
        const { jitter } = repeat;
        if (jitter && !jitter.scale.every((spread) => spread >= 0 && spread < 1))
            throw new Error(
                `jitter scale spreads ${jitter.scale.join(", ")} must be from 0 up to 1`
            );
        const offsetAt = KitKind.repeatOffset(repeat);
        return Array.from(
            { length: counts.reduce((product, count) => product * count, 1) },
            (_, index) => {
                const offset = offsetAt(index);
                if (!jitter) return placed(offset);
                const yaw = randomOffset(nextRandom, jitter.yawDegrees) * MathUtils.DEG2RAD;
                const scale = jitter.scale.map((spread) => 1 + randomOffset(nextRandom, spread));
                return placed(
                    offset
                        .multiply(new Matrix4().makeRotationY(yaw))
                        .multiply(new Matrix4().makeScale(scale[0], scale[1], scale[2]))
                );
            }
        );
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

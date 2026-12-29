import path from "node:path";
import { PIPELINE_CONFIG } from "../../pipeline";
import { ValidationStage, AssetBuildPipeline } from "../AssetBuilds";
import type { BuildStage } from "../AssetBuilds";
import type { ISharedTuning, TuningLayer } from "../PipelineTuning";
import type { ThemeId } from "@/themes/Biomes";
import type { ILodRule } from "../AssetCategories";
import { SCALE } from "@/constants/world";
import type { BuildRecipe, KindCategoryOptions, IResolvedBuildBase } from "./AssetManifest";

export abstract class AssetKindDefinition<TRecipe extends BuildRecipe> {
    private static readonly PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/;

    protected static readonly CAMEL_CASE = /^[a-z][A-Za-z0-9]*$/;

    protected static readonly fromGameAssets = (file: string): string =>
        path.join(PIPELINE_CONFIG.gameAssetsRoot, file);

    abstract readonly kind: TRecipe["kind"];
    abstract readonly category: KindCategoryOptions;
    protected abstract readonly stages: readonly BuildStage<TRecipe>[];
    protected abstract readonly validation: ValidationStage<TRecipe, unknown>;
    protected abstract resolveRecipes(): readonly TRecipe[];
    protected abstract checkReady(recipe: TRecipe): void;

    private builtPipeline: AssetBuildPipeline<TRecipe> | null = null;
    private resolvedRecipes: readonly TRecipe[] | null = null;
    private recipesByName: ReadonlyMap<string, TRecipe> | null = null;

    get pipeline(): AssetBuildPipeline<TRecipe> {
        this.builtPipeline ??= new AssetBuildPipeline(
            path.join(PIPELINE_CONFIG.builds.workRoot, this.kind),
            this.stages,
            this.validation
        );
        return this.builtPipeline;
    }

    recipes(): readonly TRecipe[] {
        this.resolvedRecipes ??= this.resolveRecipes();
        return this.resolvedRecipes;
    }

    folderOf(_name: string): string {
        return "";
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
        if (!Number.isInteger(Math.log2(recipe.textureSize)))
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
            lodRule?: ILodRule;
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
            lodRule: build.lodRule ?? null,
        };
    }
}

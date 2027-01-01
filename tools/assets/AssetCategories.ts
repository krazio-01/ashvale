import fs from "node:fs";
import path from "node:path";
import type { Document, Texture } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { prune } from "@gltf-transform/functions";
import { SCALE } from "@/constants/world";
import { type FileTree, PIPELINE_CONFIG, formatMegabytes, isWithin } from "../pipeline";
import { type ITextureSlot, TEXTURE_SLOTS, createGltfIo } from "./AssetFormats";
import { ASSET_KINDS, type AssetKind } from "./manifest/AssetManifest";

export interface ILodRule {
    minimumHeightMetres: number;
    triangleShares?: readonly number[];
    shadowErrorHeightShare?: number;
}

export interface IAssetCategoryOptions {
    name: string;
    budgetMegabytes: number;
    budgetPerTheme?: boolean;
    triangleBudget?: number;
    lodRule?: ILodRule;
    compressesGeometry?: boolean;
    marksClosedHulls?: boolean;
    fileBudgetsMegabytes?: Readonly<Record<string, number>>;
    cookedOnlyTriangles?: Readonly<Record<string, number>>;
    kind?: AssetKind;
    unitScale?: number;
    keepSourceTextures?: boolean;
    keptTextureRoles?: readonly string[];
    importsStagingFolders?: boolean;
}

export class AssetCategory {
    private static readonly TEXTURE_EXTENSIONS = new Map([
        ["image/png", "png"],
        ["image/jpeg", "jpg"],
    ]);

    readonly name: string;
    readonly budgetMegabytes: number;
    readonly budgetPerTheme: boolean;
    readonly triangleBudget: number | null;
    readonly lodRule: ILodRule | null;
    readonly compressesGeometry: boolean;
    readonly marksClosedHulls: boolean;
    readonly kind: AssetKind | null;
    readonly unitScale: number;
    private readonly fileBudgetsMegabytes: Readonly<Record<string, number>>;
    private readonly cookedOnlyTriangles: ReadonlyMap<string, number>;
    private readonly cookedOnlyFilePattern: RegExp | null;
    private readonly keepSourceTextures: boolean;
    private readonly strippedTextureSlots: readonly ITextureSlot[];
    private readonly importsStagingFolders: boolean;

    constructor(options: IAssetCategoryOptions) {
        this.name = options.name;
        this.budgetMegabytes = options.budgetMegabytes;
        this.budgetPerTheme = options.budgetPerTheme ?? false;
        this.triangleBudget = options.triangleBudget ?? null;
        this.lodRule = options.lodRule ?? null;
        this.compressesGeometry = options.compressesGeometry ?? true;
        this.marksClosedHulls = options.marksClosedHulls ?? false;
        this.fileBudgetsMegabytes = options.fileBudgetsMegabytes ?? {};
        this.cookedOnlyTriangles = new Map(Object.entries(options.cookedOnlyTriangles ?? {}));
        this.cookedOnlyFilePattern =
            this.cookedOnlyTriangles.size > 0
                ? new RegExp(`^(?:${[...this.cookedOnlyTriangles.keys()].join("|")})(?:[._]|$)`)
                : null;
        this.kind = options.kind ?? null;
        this.unitScale = options.unitScale ?? 1;
        this.keepSourceTextures = options.keepSourceTextures ?? false;
        const keptTextureRoles = new Set(options.keptTextureRoles);
        this.strippedTextureSlots = TEXTURE_SLOTS.filter(
            (slot) => !slot.keptOnImport && !keptTextureRoles.has(slot.fileRole)
        );
        this.importsStagingFolders = options.importsStagingFolders ?? false;
    }

    get metresPerUnit(): number {
        return this.unitScale / SCALE.unitsPerMetre;
    }

    get sourceDirectory(): string {
        return path.join(PIPELINE_CONFIG.sourceRoot, this.name);
    }

    get budgetedFiles(): [string, number][] {
        return Object.entries(this.fileBudgetsMegabytes);
    }

    get importUsage(): string | undefined {
        if (!this.kind) return undefined;
        const recipeUsage = `<${this.kind} name from tools/assets/AssetManifest.ts> [--from <stage>] [--until <stage>]`;
        return this.importsStagingFolders
            ? `${recipeUsage} | <staging-directory with one <Name>.glb per creature>`
            : recipeUsage;
    }

    modelFileOf(name: string): string {
        const folder = this.kind ? ASSET_KINDS[this.kind].folderOf(name) : "";
        return path.join(this.name, folder, `${name}.gltf`);
    }

    lodRuleFor(relativePath: string): ILodRule | null {
        return this.recipeOwning(relativePath)?.lodRule ?? this.lodRule;
    }

    budgetForFile(relativePath: string): number | undefined {
        return this.fileBudgetsMegabytes[relativePath];
    }

    ownsCookedOnlyFile(relativePath: string): boolean {
        return this.cookedOnlyFilePattern?.test(path.basename(relativePath)) ?? false;
    }

    triangleBudgetFor(relativePath: string): number {
        const budget =
            this.recipeOwning(relativePath)?.triangles ??
            this.cookedOnlyTriangles.get(AssetCategory.modelNameOf(relativePath)) ??
            this.triangleBudget;
        if (budget === null)
            throw new Error(
                `${relativePath}: no recipe owns it and ${this.name} declares no triangle budget`
            );
        return budget;
    }

    moduleNamesFor(name: string): readonly string[] {
        return this.kind ? ASSET_KINDS[this.kind].moduleNamesOf(name) : [];
    }

    maxTextureSizeFor(relativePath: string): number {
        const owner =
            this.kind && ASSET_KINDS[this.kind].findOwningFile(path.basename(relativePath));
        return owner ? owner.textureSize : PIPELINE_CONFIG.maxTextureSize;
    }

    async importSource(args: readonly string[]): Promise<void> {
        const kind = this.kind;
        if (!kind)
            throw new Error(
                `${this.name} has no importer: drop glTF-ready files into ${this.sourceDirectory}`
            );
        const [target] = args;
        if (
            this.importsStagingFolders &&
            target &&
            !ASSET_KINDS[kind].find(target) &&
            fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()
        )
            return this.importBuiltGlbs(target);
        await this.importRecipe(kind, args);
    }

    private async importBuiltGlbs(stagingDirectory: string): Promise<void> {
        const staging = path.resolve(stagingDirectory);
        const sourceRoot = path.resolve(PIPELINE_CONFIG.sourceRoot);
        if (isWithin(sourceRoot, staging))
            throw new Error(
                `staging directory ${staging} is inside ${sourceRoot}; ` +
                    `importing there would convert the committed ${this.name} files`
            );

        const glbFiles = fs
            .readdirSync(staging)
            .filter((file) => file.endsWith(".glb"))
            .sort();
        if (glbFiles.length === 0) throw new Error(`no .glb files in ${staging}`);

        const modelFolders = new Set<string>();
        const io = await createGltfIo(ALL_EXTENSIONS);
        for (const file of glbFiles) {
            const name = path.basename(file, ".glb");
            const sourceFile = path.join(staging, file);
            const document = await io.read(sourceFile);
            if (!this.keepSourceTextures) this.stripNonColourTextures(document);
            await document.transform(prune());
            this.assignTextureUris(document, name);

            const root = document.getRoot();
            const keptTextures = root.listTextures().map((texture) => texture.getURI());
            const modelFile = path.join(PIPELINE_CONFIG.sourceRoot, this.modelFileOf(name));
            const modelFolder = path.dirname(modelFile);
            fs.mkdirSync(modelFolder, { recursive: true });
            modelFolders.add(modelFolder);
            await io.write(modelFile, document);
            console.log(
                `${name}: ${formatMegabytes(fs.statSync(sourceFile).size)} MB source, ` +
                    `${root.listSkins().length} skin(s), ${keptTextures.length} texture(s) kept -> ` +
                    keptTextures.join(", ")
            );
        }
        for (const folder of modelFolders) this.reportSourceSizes(folder);
    }

    private static modelNameOf(relativePath: string): string {
        return path.parse(path.parse(relativePath).name).name;
    }

    private recipeOwning(relativePath: string) {
        if (!this.kind) return undefined;
        return ASSET_KINDS[this.kind].find(AssetCategory.modelNameOf(relativePath));
    }

    private usageError(): Error {
        return new Error(`usage: npm run import:asset -- ${this.name} ${this.importUsage}`);
    }

    private async importRecipe<TKind extends AssetKind>(
        kind: TKind,
        args: readonly string[]
    ): Promise<void> {
        const [name, ...flags] = args;
        if (!name) throw this.usageError();
        const definition = ASSET_KINDS[kind];
        const recipe = definition.find(name);
        if (!recipe)
            throw new Error(
                `no ${kind} recipe ${name} in tools/assets/AssetManifest.ts ` +
                    `(known: ${definition
                        .recipes()
                        .map((candidate) => candidate.name)
                        .join(", ")})`
            );
        await definition.prepare(recipe);
        definition.assertReady(recipe);
        const pipeline = definition.pipeline;
        const build = pipeline.createBuild(recipe);
        if (await pipeline.run(build, flags)) await this.importBuiltGlbs(build.file("out"));
    }

    private stripNonColourTextures(document: Document): void {
        for (const material of document.getRoot().listMaterials())
            for (const slot of this.strippedTextureSlots) slot.clear(material);
    }

    private assignTextureUris(document: Document, name: string): void {
        const stems = new Set<string>();
        const namedTextures = new Set<Texture>();
        const prefix = `${name}_`;
        for (const material of document.getRoot().listMaterials())
            for (const { fileRole: role, textureOf } of TEXTURE_SLOTS) {
                const texture = textureOf(material);
                if (!texture || namedTextures.has(texture)) continue;
                const ownName = texture.getName();
                const stem = ownName.startsWith(prefix) ? ownName : `${prefix}${role}`;
                if (stems.has(stem))
                    throw new Error(
                        `${name}: more than one ${role} texture, cannot name them by role`
                    );
                const mimeType = texture.getMimeType();
                const extension = AssetCategory.TEXTURE_EXTENSIONS.get(mimeType);
                if (!extension)
                    throw new Error(`${name}: ${role} texture has unsupported type ${mimeType}`);
                texture.setURI(`${stem}.${extension}`);
                stems.add(stem);
                namedTextures.add(texture);
            }
    }

    private reportSourceSizes(folder: string): void {
        console.log(`\nwritten to ${folder}`);
        let total = 0;
        for (const file of fs.readdirSync(folder).sort()) {
            const bytes = fs.statSync(path.join(folder, file)).size;
            total += bytes;
            console.log(`  ${file}: ${formatMegabytes(bytes)} MB`);
        }
        console.log(`  total: ${formatMegabytes(total)} MB`);
    }
}

export const assetCategory = (name: string): AssetCategory => {
    const category = CATEGORIES_BY_NAME.get(name);
    if (!category)
        throw new Error(
            `no asset category "${name}"; register it in tools/assets/AssetCategories.ts ` +
                `(known: ${[...CATEGORIES_BY_NAME.keys()].join(", ")})`
        );
    return category;
};

export const categoryOwning = (relativePath: string): AssetCategory | undefined =>
    ASSET_CATEGORIES.find(({ name }) => relativePath.startsWith(`${name}/`));

export const assetCategoryOf = (relativePath: string): AssetCategory => {
    const category = categoryOwning(relativePath);
    if (!category)
        throw new Error(
            `${relativePath}: no asset category owns this file; move it into a category folder ` +
                `or register its folder in tools/assets/AssetCategories.ts`
        );
    return category;
};

export const bytesByCategory = (tree: FileTree): Map<AssetCategory, number> => {
    const bytes = new Map<AssetCategory, number>();
    for (const file of tree.files) {
        const category = assetCategoryOf(tree.relativePath(file));
        bytes.set(category, (bytes.get(category) ?? 0) + fs.statSync(file).size);
    }
    return bytes;
};

export const isCookedOnlyFile = (relativePath: string): boolean =>
    categoryOwning(relativePath)?.ownsCookedOnlyFile(relativePath) ?? false;

const kindCategory = (kind: AssetKind): AssetCategory =>
    new AssetCategory({ ...ASSET_KINDS[kind].category, kind });

export const ASSET_CATEGORIES: readonly AssetCategory[] = [
    kindCategory("character"),
    kindCategory("weapon"),
    new AssetCategory({
        name: "woodland",
        budgetMegabytes: 10,
        triangleBudget: 11_000,
        lodRule: PIPELINE_CONFIG.everyHeightLodRule,
    }),
    new AssetCategory({
        name: "buildings/village",
        budgetMegabytes: 8,
        triangleBudget: 5_000,
        unitScale: SCALE.unitsPerMetre,
    }),
    new AssetCategory({
        name: "nature/highlands",
        budgetMegabytes: 6,
        triangleBudget: 6_000,
        lodRule: PIPELINE_CONFIG.lodRule,
    }),
    kindCategory("sculpt"),
    kindCategory("scan"),
    kindCategory("kit"),
    new AssetCategory({
        name: "buildings/ruins",
        budgetMegabytes: 4,
        triangleBudget: 5_000,
        unitScale: SCALE.unitsPerMetre,
    }),
];

const CATEGORIES_BY_NAME = new Map(ASSET_CATEGORIES.map((category) => [category.name, category]));

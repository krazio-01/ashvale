import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
    type Accessor,
    type Document,
    FileUtils,
    Format,
    type JSONDocument,
    type Node as GltfNode,
    type NodeIO,
    type Primitive,
    getBounds,
} from "@gltf-transform/core";
import { cloneDocument, compactPrimitive, meshopt, prune, weld } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import { format, resolveConfig } from "prettier";
import {
    FileTree,
    PIPELINE_CONFIG,
    PipelineCommand,
    assertExists,
    copyFileWithFolders,
    describeError,
    execFileAsync,
    fetchTextureSource,
    formatMegabytes,
    MILLIMETRES_PER_METRE,
    isWithin,
    readJsonFile,
    runWithConcurrency,
    textureFile,
    textureInfoFile,
    toMegabytes,
} from "../pipeline";
import { LOD_DISTANCES, MODEL_LEAN } from "@/constants/placement";
import { SPAN_CLEARANCE } from "@/constants/player";
import { LOD_ALLOWED_PIXEL_ERROR, LOD_REFERENCE_FOCAL_PIXELS } from "@/constants/ui";
import {
    GROUND_SURFACE,
    GROUND_SURFACES,
    MODEL_MODULE_SEPARATOR,
    SCALE,
    groundSurfaceFile,
} from "@/constants/world";
import { median, mirroredYaw, radiansToDegrees, shortestAngleBetween } from "@/lib/helpers";
import { LeanAccumulator } from "@/lib/meshes";
import { triangleArea } from "@/lib/lineGeometry";
import type { ISceneRecipe, ISinglePieceSpec, SceneModel } from "@/types/scenes";
import type { IThemeRecipes } from "@/types/themes";
import type { IGroundSurfaceRow } from "@/types/world";
import {
    ASSET_CATEGORIES,
    assetCategory,
    isCookedOnlyFile,
    type AssetCategory,
    type ILodRule,
} from "./AssetCategories";
import { ASSET_KINDS, type AssetKind, type RecipeOf } from "./manifest/AssetManifest";
import {
    Findings,
    VALIDATION_LIMITS,
    boundsDrift,
    checkSize,
    extentsOf,
    scaleBounds,
    scaleExpectedSize,
    type IExpectedSize,
} from "./AssetValidation";
import {
    COOKED_EXTENSIONS,
    GltfDocument,
    ImageFile,
    TextureEncoder,
    TEXTURE_ROLE,
    TextureRoleMap,
    createGltfIo,
    markClosedHulls,
    textureSlotsOf,
} from "./AssetFormats";

const NO_IMAGE = new Uint8Array(0);

let worldPositionBuffer = new Float64Array(0);

const GEOMETRY_SOURCE_FILES = [
    "AssetCommands.ts",
    "AssetValidation.ts",
    "AssetFormats.ts",
    "AssetCategories.ts",
];

const LOD_TAG = ".lod";

const LOD_FILE_PATTERN = new RegExp(`\\${LOD_TAG}(\\d+)\\.gltf$`);

const SHADOW_TAG = ".shadow";

const SHADOW_FILE_PATTERN = new RegExp(`\\${SHADOW_TAG}\\.gltf$`);

const SIMPLIFY_BY_ERROR_ONLY = 0;

export class AssetCooker extends PipelineCommand {
    private static readonly LOD_ERROR_ATTEMPTS = 4;

    private static readonly LOD_SIMPLIFY_FLAGS: ("Permissive" | "ErrorAbsolute")[] = [
        "Permissive",
        "ErrorAbsolute",
    ];

    readonly usage = "";
    readonly summary =
        "Encode textures to KTX2, rewrite glTF and meshopt geometry into public/models";

    async run(): Promise<void> {
        const { sourceRoot, outputRoot } = PIPELINE_CONFIG;
        const source = this.scanSource(sourceRoot, outputRoot);

        const documents = source.withExtensions(".gltf").map((file) => GltfDocument.read(file));
        const roles = TextureRoleMap.collect(documents);
        console.log(`source: ${sourceRoot} -> ${outputRoot}`);
        console.log(`${documents.length} gltf, ${roles.size} referenced textures`);

        TextureEncoder.assertInstalled();
        const cookedOnlyFiles = this.readCookedOnlyFiles(outputRoot);
        fs.rmSync(outputRoot, { recursive: true, force: true });
        fs.mkdirSync(outputRoot, { recursive: true });

        await this.encodeTextures(roles, source);
        this.rewriteDocuments(documents, roles, source);
        this.copyPassthroughFiles(source);
        await this.cookGeometry(FileTree.scan(outputRoot));
        this.writeCookedOnlyFiles(cookedOnlyFiles, outputRoot);
        const output = FileTree.scan(outputRoot);
        await new ModelListWriter().write(output);
        this.report(source, output);
    }

    private readCookedOnlyFiles(outputRoot: string): Map<string, Buffer> {
        const kept = new Map<string, Buffer>();
        if (!fs.existsSync(outputRoot)) return kept;
        const existing = FileTree.scan(outputRoot);
        for (const file of existing.files) {
            const relativePath = existing.relativePath(file);
            if (isCookedOnlyFile(relativePath)) kept.set(relativePath, fs.readFileSync(file));
        }
        return kept;
    }

    private writeCookedOnlyFiles(kept: ReadonlyMap<string, Buffer>, outputRoot: string): void {
        for (const [relativePath, bytes] of kept) {
            const target = path.join(outputRoot, relativePath);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, bytes);
        }
        console.log(`kept ${kept.size} cooked-only files`);
    }

    private scanSource(sourceRoot: string, outputRoot: string): FileTree {
        assertExists(sourceRoot, `source not found: ${sourceRoot}`);

        const sourcePath = path.resolve(sourceRoot);
        const outputPath = path.resolve(outputRoot);
        if (isWithin(outputPath, sourcePath))
            throw new Error(`output would delete the source: ${outputPath} contains ${sourcePath}`);

        const source = FileTree.scan(sourceRoot);
        if (source.files.length === 0) throw new Error(`source is empty: ${sourceRoot}`);
        const strayFile = source.files.find(
            (file) => !source.relativePath(file).includes(path.sep)
        );
        if (strayFile)
            throw new Error(
                `stray file ${strayFile}: sources must sit inside a category folder, delete or move it`
            );
        for (const folder of new Set(source.files.map((file) => source.topFolderOf(file))))
            assetCategory(folder);
        return source;
    }

    private async encodeTextures(roles: TextureRoleMap, source: FileTree): Promise<void> {
        const texturesToEncode = roles.encodable();
        console.log(
            `encoding ${texturesToEncode.length}, stripping ${roles.size - texturesToEncode.length} unusable`
        );

        let encoded = 0;
        const usedKeys = new Set<string>();
        await runWithConcurrency(
            texturesToEncode,
            PIPELINE_CONFIG.textures.concurrency,
            async ([sourceFile, role]) => {
                const outputFile = source
                    .mirrorPath(sourceFile, PIPELINE_CONFIG.outputRoot)
                    .replace(/\.(png|jpe?g)$/i, ".ktx2");
                usedKeys.add(
                    await TextureEncoder.encode(
                        sourceFile,
                        role,
                        outputFile,
                        assetCategory(source.topFolderOf(sourceFile)).maxTextureSizeFor(
                            source.relativePath(sourceFile)
                        )
                    )
                );

                encoded += 1;
                if (encoded % 10 === 0)
                    console.log(`  encoded ${encoded}/${texturesToEncode.length}`);
            }
        );
        TextureEncoder.pruneCache(usedKeys);
    }

    private rewriteDocuments(
        documents: readonly GltfDocument[],
        roles: TextureRoleMap,
        source: FileTree
    ): void {
        for (const document of documents) {
            document.rewriteForKtx2(roles);
            document.markFoliageMaterials(PIPELINE_CONFIG.foliageMaterialPattern);
            document.writeTo(source.mirrorPath(document.filePath, PIPELINE_CONFIG.outputRoot));
        }
        console.log(`rewrote ${documents.length} gltf`);
    }

    private copyPassthroughFiles(source: FileTree): void {
        for (const file of source.withExtensions(".bin", ".glb")) {
            const destinationPath = source.mirrorPath(file, PIPELINE_CONFIG.outputRoot);
            copyFileWithFolders(file, destinationPath);
        }
    }

    private async cookGeometry(output: FileTree): Promise<void> {
        await MeshoptSimplifier.ready;
        const io = await createGltfIo(COOKED_EXTENSIONS, true);
        const compress = meshopt({ encoder: MeshoptEncoder, level: "high" });
        const cacheDirectory = path.join(
            PIPELINE_CONFIG.builds.workRoot,
            PIPELINE_CONFIG.geometry.cacheFolder
        );
        const toolHash = createHash("sha256").update(
            fs.readFileSync(path.resolve(__dirname, "../../package-lock.json"))
        );
        for (const sourceFile of GEOMETRY_SOURCE_FILES)
            toolHash.update(fs.readFileSync(path.join(__dirname, sourceFile)));
        const usedKeys = new Set<string>();
        const lodCounts = new Map<string, number>();
        let reused = 0;
        console.log(
            `lod chain: ${LOD_DISTANCES.map((metres) => `from ${metres} m error ${lodErrorMetres(metres).toFixed(3)} m`).join(", ")}`
        );
        for (const gltfPath of output.withExtensions(".gltf")) {
            const category = assetCategory(output.topFolderOf(gltfPath));
            const { compressesGeometry, marksClosedHulls, metresPerUnit } = category;
            const lodRule = category.lodRuleFor(output.relativePath(gltfPath));
            if (!lodRule && !compressesGeometry) continue;
            const directory = path.dirname(gltfPath);
            const gltfBytes = fs.readFileSync(gltfPath);
            const json: JSONDocument["json"] = JSON.parse(gltfBytes.toString("utf8"));
            const keyHash = toolHash
                .copy()
                .update(gltfBytes)
                .update(
                    JSON.stringify({
                        lodRule,
                        lodChain: PIPELINE_CONFIG.lodChain,
                        lodErrorsMetres: LOD_DISTANCES.map(lodErrorMetres),
                        compressesGeometry,
                        marksClosedHulls,
                        metresPerUnit,
                    })
                );
            for (const { uri } of json.buffers ?? [])
                if (uri)
                    keyHash.update(fs.readFileSync(path.join(directory, decodeURIComponent(uri))));
            const key = keyHash.digest("hex");
            usedKeys.add(key);
            const entry = path.join(cacheDirectory, key);
            if (fs.existsSync(entry)) {
                const entryFiles = fs.readdirSync(entry);
                for (const file of entryFiles)
                    fs.copyFileSync(path.join(entry, file), path.join(directory, file));
                let levels = 0;
                for (const file of entryFiles) if (LOD_FILE_PATTERN.test(file)) levels += 1;
                if (levels > 0)
                    lodCounts.set(category.name, (lodCounts.get(category.name) ?? 0) + levels);
                reused += 1;
                continue;
            }

            const written = new Set<string>();
            const near = await readGeometry(io, gltfPath);
            const { chain: lods, shadow } = !lodRule
                ? { chain: [], shadow: null }
                : lodRule.triangleShares
                  ? await this.skinnedCopiesOf(near, lodRule, gltfPath)
                  : { chain: await this.lodChainOf(near, category, lodRule), shadow: null };
            if (marksClosedHulls) for (const document of [near, ...lods]) markClosedHulls(document);
            for (const [index, lod] of lods.entries()) {
                const lodPath = lodFileOf(gltfPath, index + 1);
                const lodStem = path.basename(lodPath, ".gltf");
                for (const buffer of lod.getRoot().listBuffers()) buffer.setURI(`${lodStem}.bin`);
                if (compressesGeometry) await lod.transform(compress);
                for (const file of await writeGeometry(io, lodPath, lod)) written.add(file);
            }
            if (shadow) {
                const shadowPath = shadowFileOf(gltfPath);
                for (const buffer of shadow.getRoot().listBuffers())
                    buffer.setURI(`${path.basename(shadowPath, ".gltf")}.bin`);
                if (compressesGeometry) await shadow.transform(compress);
                for (const file of await writeGeometry(io, shadowPath, shadow)) written.add(file);
            }
            if (lods.length > 0)
                lodCounts.set(category.name, (lodCounts.get(category.name) ?? 0) + lods.length);
            if (compressesGeometry) {
                await near.transform(compress);
                for (const file of await writeGeometry(io, gltfPath, near)) written.add(file);
            }
            const pending = `${entry}.${process.pid}.pending`;
            fs.mkdirSync(pending, { recursive: true });
            for (const file of written)
                fs.copyFileSync(file, path.join(pending, path.basename(file)));
            fs.renameSync(pending, entry);
        }
        if (fs.existsSync(cacheDirectory))
            for (const name of fs.readdirSync(cacheDirectory))
                if (!usedKeys.has(name))
                    fs.rmSync(path.join(cacheDirectory, name), { recursive: true, force: true });
        for (const [category, count] of lodCounts) console.log(`lod levels: ${category} ${count}`);
        console.log("meshopt complete");
        console.log(`geometry: ${reused} reused from ${cacheDirectory}`);
    }

    private async lodChainOf(
        near: Document,
        category: AssetCategory,
        lodRule: ILodRule
    ): Promise<Document[]> {
        const nearBounds = getBounds(near.getRoot().listScenes()[0]);
        if (extentsOf(nearBounds)[1] * category.metresPerUnit < lodRule.minimumHeightMetres)
            return [];

        const welded = cloneDocument(near);
        await welded.transform(weld());
        const nearAreas = materialAreasOf(welded);
        const keptFloor = 1 - VALIDATION_LIMITS.lodMaterialAreaLoss;
        const { maximumShareOfPreviousLevel } = PIPELINE_CONFIG.lodChain;

        const chain: Document[] = [];
        let previousTriangles = triangleCountOf(welded);
        for (const switchMetres of LOD_DISTANCES) {
            const driftLimit = lodErrorMetres(switchMetres) / category.metresPerUnit;
            const holdsError = (level: Document): boolean => {
                const levelScene = level.getRoot().listScenes()[0];
                if (
                    levelScene === undefined ||
                    boundsDrift(nearBounds, getBounds(levelScene)) > driftLimit
                )
                    return false;
                const levelAreas = materialAreasOf(level);
                for (const [material, nearArea] of nearAreas)
                    if ((levelAreas.get(material) ?? 0) / nearArea < keptFloor) return false;
                return true;
            };

            let errorUnits = driftLimit;
            let level = await this.simplifiedCopy(welded, errorUnits);
            let holds = holdsError(level);
            for (let attempt = 1; attempt < AssetCooker.LOD_ERROR_ATTEMPTS && !holds; attempt++) {
                errorUnits /= 2;
                level = await this.simplifiedCopy(welded, errorUnits);
                holds = holdsError(level);
            }
            const triangles = triangleCountOf(level);
            if (
                !holds ||
                (chain.length > 0 && triangles > previousTriangles * maximumShareOfPreviousLevel)
            )
                break;
            chain.push(level);
            previousTriangles = triangles;
        }
        return chain;
    }

    private async skinnedCopiesOf(
        near: Document,
        lodRule: ILodRule,
        modelPath: string
    ): Promise<{ chain: Document[]; shadow: Document | null }> {
        const welded = cloneDocument(near);
        await welded.transform(weld());
        const nearTriangles = triangleCountOf(welded);
        const nearExtents = extentsOf(getBounds(welded.getRoot().listScenes()[0]));
        const nearHeightUnits = nearExtents[1];
        const diagonalUnits = Math.hypot(...nearExtents);
        const chain: Document[] = [];
        for (const share of lodRule.triangleShares ?? []) {
            const level = await AssetCooker.skinnedCopyOf(
                welded,
                share,
                diagonalUnits,
                nearHeightUnits
            );
            const triangles = triangleCountOf(level);
            if (triangles > nearTriangles * share)
                throw new Error(
                    `${modelPath}: level ${chain.length + 1} has ${triangles} triangles, the rule asks for at most ${Math.floor(nearTriangles * share)}`
                );
            chain.push(level);
        }
        if (!lodRule.shadowErrorHeightShare) return { chain, shadow: null };
        const shadow = await AssetCooker.skinnedCopyOf(
            welded,
            SIMPLIFY_BY_ERROR_ONLY,
            lodRule.shadowErrorHeightShare * nearHeightUnits,
            nearHeightUnits
        );
        const cheapestViewTriangles = triangleCountOf(chain.at(-1) ?? welded);
        const triangles = triangleCountOf(shadow);
        if (triangles >= cheapestViewTriangles) {
            console.log(
                `shadow copy skipped: ${modelPath} keeps ${triangles} triangles at the shadow error, not below its cheapest view copy (${cheapestViewTriangles})`
            );
            return { chain, shadow: null };
        }
        return { chain, shadow };
    }

    private static async skinnedCopyOf(
        welded: Document,
        share: number,
        errorLimitUnits: number,
        nearHeightUnits: number
    ): Promise<Document> {
        const copy = cloneDocument(welded);
        let errorUnits = 0;
        for (const mesh of copy.getRoot().listMeshes())
            for (const primitive of mesh.listPrimitives())
                errorUnits = Math.max(
                    errorUnits,
                    AssetCooker.simplifyToShare(primitive, share, errorLimitUnits)
                );
        await copy.transform(prune());
        for (const texture of copy.getRoot().listTextures()) texture.dispose();
        copy.getRoot()
            .listScenes()[0]
            .setExtras({ lodErrorHeightShare: errorUnits / nearHeightUnits });
        return copy;
    }

    private static simplifyToShare(
        primitive: Primitive,
        share: number,
        errorLimitUnits: number
    ): number {
        const indices = primitive.getIndices()!;
        const indexArray = indices.getArray()!;
        const positions = primitive.getAttribute("POSITION")!;
        const targetIndexCount = Math.floor((indices.getCount() * share) / 3) * 3;
        const sourceIndices =
            indexArray instanceof Uint32Array ? indexArray : Uint32Array.from(indexArray);
        const positionArray = positions.getArray()!;
        const sourcePositions =
            positionArray instanceof Float32Array
                ? positionArray
                : Float32Array.from(positionArray);
        const weights = primitive.getAttribute("WEIGHTS_0");
        let simplified: Uint32Array;
        let errorUnits: number;
        if (weights) {
            const stride = weights.getElementSize();
            const weightValues = new Float32Array(weights.getCount() * stride);
            const element: number[] = new Array(stride).fill(0);
            for (let vertex = 0; vertex < weights.getCount(); vertex++) {
                weights.getElement(vertex, element);
                weightValues.set(element, vertex * stride);
            }
            [simplified, errorUnits] = MeshoptSimplifier.simplifyWithAttributes(
                sourceIndices,
                sourcePositions,
                3,
                weightValues,
                stride,
                new Array(stride).fill(1),
                null,
                targetIndexCount,
                errorLimitUnits,
                AssetCooker.LOD_SIMPLIFY_FLAGS
            );
        } else {
            [simplified, errorUnits] = MeshoptSimplifier.simplify(
                sourceIndices,
                sourcePositions,
                3,
                targetIndexCount,
                errorLimitUnits,
                AssetCooker.LOD_SIMPLIFY_FLAGS
            );
        }
        indices.setArray(Uint32Array.from(simplified));
        compactPrimitive(primitive);
        return errorUnits;
    }

    private async simplifiedCopy(welded: Document, errorUnits: number): Promise<Document> {
        const document = cloneDocument(welded);
        for (const mesh of document.getRoot().listMeshes())
            for (const primitive of mesh.listPrimitives())
                AssetCooker.simplifyToShare(primitive, SIMPLIFY_BY_ERROR_ONLY, errorUnits);
        await document.transform(prune());
        return document;
    }

    private report(source: FileTree, output: FileTree): void {
        const bytesByCategory = output.bytesByTopFolder();

        console.log("");
        for (const [name, bytes] of [...bytesByCategory].sort()) {
            const { budgetMegabytes: budget, budgetPerTheme } = assetCategory(name);
            const over = !budgetPerTheme && toMegabytes(bytes) > budget ? " OVER BUDGET" : "";
            console.log(
                `  ${name}: ${formatMegabytes(bytes)} MB / ${budget} MB${budgetPerTheme ? " per theme" : ""}${over}`
            );
        }

        const cookedTotal = [...bytesByCategory.values()].reduce(
            (total, bytes) => total + bytes,
            0
        );
        console.log(
            `\nsource ${formatMegabytes(source.totalBytes())} MB -> cooked ${formatMegabytes(cookedTotal)} MB`
        );
    }
}

export class ModelListWriter extends PipelineCommand {
    readonly usage = "";
    readonly summary = "Write the typed model list (files and kit modules) from public/models";

    async run(): Promise<void> {
        await this.write(FileTree.scan(PIPELINE_CONFIG.outputRoot));
    }

    async write(output: FileTree): Promise<void> {
        const { outputRoot, modelList } = PIPELINE_CONFIG;
        const files = new Set(output.files);
        const urlOf = (file: string): string =>
            `/${path.relative(path.dirname(outputRoot), file).split(path.sep).join("/")}`;
        const entries = output
            .withExtensions(".gltf")
            .filter((file) => !isDerivedCopy(file))
            .sort()
            .map((file) => {
                const category = assetCategory(output.topFolderOf(file));
                const url = urlOf(file);
                const name = path.basename(file, ".gltf");
                const modules = category.moduleNamesFor(name);
                const moduleList =
                    modules.length > 0
                        ? `, modules: [${modules.map((module) => `"${module}"`).join(", ")}]`
                        : "";
                const lodUrls: string[] = [];
                for (let level = 1; files.has(lodFileOf(file, level)); level++)
                    lodUrls.push(`"${urlOf(lodFileOf(file, level))}"`);
                const lodEntry = lodUrls.length > 0 ? `, lods: [${lodUrls.join(", ")}]` : "";
                const shadowEntry = files.has(shadowFileOf(file))
                    ? `, shadow: "${urlOf(shadowFileOf(file))}"`
                    : "";
                return `"${url}": { category: "${category.name}", name: "${name}", unitScale: ${category.unitScale}${moduleList}${lodEntry}${shadowEntry} },`;
            });
        const text = [
            'import type { IModelEntry } from "@/types/world";',
            "",
            `export const MODELS = {\n${entries.join("\n")}\n} as const satisfies Record<string, IModelEntry>;`,
            "",
            "export type ModelPath = keyof typeof MODELS;",
            "",
            'export type ModelCategory = (typeof MODELS)[keyof typeof MODELS]["category"];',
            "",
            "export type ModelName<TCategory extends ModelCategory> = Extract<",
            "    (typeof MODELS)[keyof typeof MODELS],",
            "    { category: TCategory }",
            '>["name"];',
            "",
            "export type ModelModuleKey = {",
            "    [TPath in keyof typeof MODELS]: (typeof MODELS)[TPath] extends {",
            "        modules: readonly (infer TModule extends string)[];",
            "    }",
            `        ? \`\${TPath}${MODEL_MODULE_SEPARATOR}\${TModule}\``,
            "        : never;",
            "}[keyof typeof MODELS];",
            "",
        ].join("\n");
        const config = await resolveConfig(modelList);
        fs.writeFileSync(modelList, await format(text, { ...config, filepath: modelList }));
        console.log(`model list: ${entries.length} models -> ${modelList}`);
    }
}

export class GroundSurfaceCooker extends PipelineCommand {
    private static readonly SIZE_TOLERANCE_METRES = 0.01;

    private static packArguments(
        albedo: string,
        height: string,
        packed: string,
        contrast = 1,
        tone = 1
    ): string[] {
        const { width, height: rows } = ImageFile.readDimensions(albedo);
        const size = `${width}x${rows}!`;
        return [
            albedo,
            "-colorspace",
            "RGB",
            "(",
            "-clone",
            "0",
            "-scale",
            "1x1!",
            "-scale",
            size,
            ")",
            "(",
            "-clone",
            "0",
            "-evaluate",
            "Multiply",
            "0.5",
            ")",
            "-delete",
            "0",
            "-compose",
            "DivideSrc",
            "-composite",
            ...(contrast === 1 && tone === 1
                ? []
                : ["-function", "Polynomial", `${contrast},${(tone - contrast) / 2}`]),
            "-set",
            "colorspace",
            "RGB",
            "-colorspace",
            "sRGB",
            "(",
            height,
            "-colorspace",
            "gray",
            "-resize",
            size,
            "-alpha",
            "off",
            ")",
            "-compose",
            "CopyOpacity",
            "-composite",
            `PNG32:${packed}`,
        ];
    }

    readonly usage = "";
    readonly summary =
        "Fetch ground surface textures, pack detail relative to their mean plus height, encode to KTX2";

    async run(): Promise<void> {
        TextureEncoder.assertInstalled();
        await runWithConcurrency(
            Object.entries(GROUND_SURFACES),
            PIPELINE_CONFIG.textures.concurrency,
            async ([surfaceId, surface]: [string, IGroundSurfaceRow]) => {
                await fetchTextureSource(surface.source, ["albedo", "height"]);
                const albedo = textureFile(surface.source, "albedo");
                const height = textureFile(surface.source, "height");
                const { dimensions } = readJsonFile<{ dimensions: [number, number] }>(
                    textureInfoFile(surface.source)
                );
                const sourceMetres = dimensions[0] / MILLIMETRES_PER_METRE;
                if (
                    Math.abs(sourceMetres - surface.tileMetres) >
                    GroundSurfaceCooker.SIZE_TOLERANCE_METRES
                )
                    throw new Error(
                        `${surfaceId}: tileMetres ${surface.tileMetres} differs from the source's ${sourceMetres} m`
                    );

                const packed = path.join(
                    PIPELINE_CONFIG.builds.workRoot,
                    "ground",
                    `${surfaceId}.png`
                );
                const packArguments = GroundSurfaceCooker.packArguments(
                    albedo,
                    height,
                    packed,
                    surface.contrast,
                    surface.tone
                );
                const packKey = createHash("sha256")
                    .update(fs.readFileSync(albedo))
                    .update(fs.readFileSync(height))
                    .update(JSON.stringify(packArguments))
                    .digest("hex");
                const keyFile = `${packed}.key`;
                if (
                    !fs.existsSync(packed) ||
                    !fs.existsSync(keyFile) ||
                    fs.readFileSync(keyFile, "utf8") !== packKey
                ) {
                    fs.mkdirSync(path.dirname(packed), { recursive: true });
                    await execFileAsync("convert", packArguments);
                    fs.writeFileSync(keyFile, packKey);
                }
                for (const side of surface.sides) {
                    const output = path.join(
                        "public",
                        GROUND_SURFACE.folder,
                        groundSurfaceFile(surfaceId, side)
                    );
                    await TextureEncoder.encode(packed, TEXTURE_ROLE.base, output, side);
                    console.log(
                        `${surfaceId}: ${surface.source} -> ${output} (${formatMegabytes(fs.statSync(output).size)})`
                    );
                }
            }
        );
    }
}

export class AssetVerifier extends PipelineCommand {
    readonly usage = "";
    readonly summary = "Check cooked output: bindings, budgets, normal encoding, geometry drift";

    private failures = new Findings();

    async run(): Promise<void> {
        const output = FileTree.scan(PIPELINE_CONFIG.outputRoot);
        const io = await createGltfIo(COOKED_EXTENSIONS);
        const cookedDocuments = new Map<string, Promise<Document>>();
        const readCooked = (file: string): Promise<Document> => {
            let document = cookedDocuments.get(file);
            if (!document) {
                document = readGeometry(io, file);
                cookedDocuments.set(file, document);
            }
            return document;
        };

        this.checkTextureBindings(output);
        this.checkCategoryBudgets(output);
        this.checkFileBudgets();
        this.checkNormalMapEncoding(output);
        await this.checkGeometryDrift(output, io, readCooked);
        await this.checkTriangleBudgets(output, readCooked);
        await this.checkLodChains(output, readCooked);
        await this.checkShadowCopies(output, readCooked);
        await this.checkRecipeSizes(readCooked);
        await this.checkSpanClearance(readCooked);
        this.checkTranscoderFiles();

        console.log("");
        if (this.failures.length > 0) {
            console.error(`${this.failures.length} check(s) failed:`);
            for (const failure of this.failures) console.error(`  - ${failure}`);
            throw new Error("asset verification failed");
        }
        console.log("all checks passed");
    }

    private checkTextureBindings(output: FileTree): void {
        const gltfPaths = output.withExtensions(".gltf");
        const ktx2States = new Map<string, "missing" | "corrupt" | "valid">();
        const bindingsByKtx2 = new Map<string, { binding: string; gltfPath: string }>();
        for (const gltfPath of gltfPaths) {
            const { json, directory } = GltfDocument.read(gltfPath);
            const images = json.images ?? [];
            const textures = json.textures ?? [];
            const samplers = json.samplers ?? [];
            const ktx2Paths: (string | undefined)[] = [];

            for (const [textureIndex, texture] of textures.entries()) {
                const source = texture.extensions?.KHR_texture_basisu?.source;
                const image = source === undefined ? undefined : images[source];
                const ktx2Path = image?.uri && path.join(directory, decodeURIComponent(image.uri));
                ktx2Paths[textureIndex] = ktx2Path;

                if (source === undefined)
                    this.failures.push(
                        `${gltfPath}: texture ${textureIndex} has no KHR_texture_basisu source`
                    );
                else if (!image)
                    this.failures.push(
                        `${gltfPath}: texture references missing image index ${source}`
                    );
                else if (!ktx2Path)
                    this.failures.push(`${gltfPath}: image index ${source} has no uri`);
                else {
                    let state = ktx2States.get(ktx2Path);
                    if (state === undefined) {
                        state = !fs.existsSync(ktx2Path)
                            ? "missing"
                            : TextureEncoder.isValidKtx2(ktx2Path)
                              ? "valid"
                              : "corrupt";
                        ktx2States.set(ktx2Path, state);
                    }
                    if (state !== "valid")
                        this.failures.push(
                            `${gltfPath}: ${state} ktx2 ${output.relativePath(ktx2Path)}`
                        );
                }
            }

            for (const material of json.materials ?? []) {
                for (const { reference, role } of textureSlotsOf(material)) {
                    if (!reference || role === TEXTURE_ROLE.strip) continue;
                    if (reference.index < 0 || reference.index >= textures.length) {
                        this.failures.push(
                            `${gltfPath}: material references out-of-range texture index ${reference.index}`
                        );
                        continue;
                    }
                    if (
                        (reference.texCoord ?? 0) > 0 ||
                        reference.extensions?.KHR_texture_transform
                    )
                        this.failures.push(
                            `${gltfPath}: ${role} texture uses texCoord or KHR_texture_transform; three clones it and the clone uploads freed mip data`
                        );
                    const ktx2Path = ktx2Paths[reference.index];
                    if (!ktx2Path) continue;
                    const sampler = samplers[textures[reference.index].sampler ?? -1] ?? {};
                    const binding = `${role} ${JSON.stringify(sampler)}`;
                    const first = bindingsByKtx2.get(ktx2Path);
                    if (!first) bindingsByKtx2.set(ktx2Path, { binding, gltfPath });
                    else if (first.binding !== binding)
                        this.failures.push(
                            `${output.relativePath(ktx2Path)}: bound as ${binding} in ${gltfPath} but as ${first.binding} in ${first.gltfPath}; one image needs one role and one sampler`
                        );
                }
            }
        }
        console.log(`texture bindings: checked ${gltfPaths.length} gltf`);
    }

    private checkCategoryBudgets(output: FileTree): void {
        const bytesByCategory = output.bytesByTopFolder();

        for (const [name, bytes] of [...bytesByCategory].sort()) {
            const category = ASSET_CATEGORIES.find((candidate) => candidate.name === name);
            if (!category) {
                console.log(`  category ${name}: UNREGISTERED`);
                this.failures.push(
                    `category ${name}: cooked folder has no entry in tools/assets/AssetCategories.ts`
                );
                continue;
            }
            if (category.budgetPerTheme) this.checkThemeBudgets(output, category);
            else this.checkBudget(`category ${name}`, toMegabytes(bytes), category.budgetMegabytes);
        }

        for (const category of ASSET_CATEGORIES) {
            if (bytesByCategory.has(category.name)) continue;
            console.log(`  category ${category.name}: MISSING`);
            this.failures.push(`category ${category.name}: missing from cooked output`);
        }
    }

    private checkThemeBudgets(output: FileTree, category: (typeof ASSET_CATEGORIES)[number]): void {
        const kind = category.kind ? ASSET_KINDS[category.kind] : null;
        const bytesByTheme = new Map<string, number>();
        for (const file of output.files) {
            if (output.topFolderOf(file) !== category.name) continue;
            const stem = path.basename(file).split(/[._]/)[0];
            const themes = kind?.find(stem)?.themes ?? [];
            if (themes.length === 0) {
                this.failures.push(
                    `${file}: no recipe names its themes, so no theme budget covers it`
                );
                continue;
            }
            const bytes = fs.statSync(file).size;
            for (const themeId of themes)
                bytesByTheme.set(themeId, (bytesByTheme.get(themeId) ?? 0) + bytes);
        }
        for (const [themeId, bytes] of [...bytesByTheme].sort())
            this.checkBudget(
                `category ${category.name} (${themeId})`,
                toMegabytes(bytes),
                category.budgetMegabytes
            );
    }

    private checkFileBudgets(): void {
        for (const category of ASSET_CATEGORIES)
            for (const [relativePath, budget] of category.budgetedFiles) {
                const cookedFile = path.join(
                    PIPELINE_CONFIG.outputRoot,
                    category.name,
                    relativePath
                );
                if (!fs.existsSync(cookedFile)) {
                    this.failures.push(
                        `file ${cookedFile}: budgeted but missing from cooked output`
                    );
                    continue;
                }
                this.checkBudget(
                    `file ${cookedFile}`,
                    toMegabytes(fs.statSync(cookedFile).size),
                    budget
                );
            }
    }

    private checkBudget(label: string, megabytes: number, budget: number): void {
        const isWithinBudget = megabytes <= budget;
        console.log(
            `  ${label}: ${megabytes.toFixed(1)} / ${budget} MB (${isWithinBudget ? "ok" : "OVER BUDGET"})`
        );
        this.failures.failIf(
            !isWithinBudget,
            `${label}: ${megabytes.toFixed(1)} MB exceeds ${budget} MB budget`
        );
    }

    private checkNormalMapEncoding(output: FileTree): void {
        const normalMaps = output.files.filter((file) => /_normal\.ktx2$/i.test(file));
        for (const file of normalMaps)
            this.failures.failIf(
                !TextureEncoder.isUastcRgb(file),
                `${file}: normal map not UASTC_RGB`
            );
        console.log(`normal map encoding: checked ${normalMaps.length} files`);
    }

    private async checkGeometryDrift(
        output: FileTree,
        io: NodeIO,
        readCooked: (file: string) => Promise<Document>
    ): Promise<void> {
        const { sourceRoot, geometryDriftTolerance } = PIPELINE_CONFIG;
        if (!fs.existsSync(sourceRoot)) {
            console.log("geometry drift: skipped (source root missing)");
            return;
        }

        let compared = 0;
        for (const cookedPath of output.withExtensions(".gltf", ".glb")) {
            const relativePath = output.relativePath(cookedPath);
            const sourcePath = path.join(sourceRoot, relativePath);
            if (!fs.existsSync(sourcePath)) continue;

            try {
                const [sourceDocument, cookedDocument] = await Promise.all([
                    readGeometry(io, sourcePath),
                    readCooked(cookedPath),
                ]);
                const drift = documentDrift(sourceDocument, cookedDocument);
                if (drift === null) continue;
                if (drift > geometryDriftTolerance)
                    this.failures.push(
                        `${relativePath}: bounding box drift ${drift.toFixed(5)} exceeds tolerance`
                    );
                compared += 1;
            } catch (error) {
                this.failures.push(
                    `${relativePath}: failed to parse for drift check (${describeError(error)})`
                );
            }
        }

        if (compared === 0)
            console.log("geometry drift: skipped (no matching source models found)");
        else console.log(`geometry drift: compared ${compared} models`);
    }

    private async checkTriangleBudgets(
        output: FileTree,
        readCooked: (file: string) => Promise<Document>
    ): Promise<void> {
        const largest = new Map<string, { triangles: number; budget: number }>();
        for (const cookedPath of output.withExtensions(".gltf")) {
            if (isDerivedCopy(cookedPath)) continue;
            const label = output.relativePath(cookedPath);
            const category = assetCategory(output.topFolderOf(cookedPath));
            const budget = category.triangleBudgetFor(label);
            const triangles = triangleCountOf(await readCooked(cookedPath));
            if (triangles > (largest.get(category.name)?.triangles ?? -1))
                largest.set(category.name, { triangles, budget });
            this.failures.failIf(
                triangles > budget,
                `${label}: ${triangles} triangles exceed its budget of ${budget}`
            );
        }
        for (const [name, { triangles, budget }] of [...largest].sort())
            console.log(`  triangles ${name}: largest ${triangles} / ${budget}`);
    }

    private async checkLodChains(
        output: FileTree,
        readCooked: (file: string) => Promise<Document>
    ): Promise<void> {
        const files = new Set(output.files);
        const lodPaths = output.files.filter((file) => LOD_FILE_PATTERN.test(file));
        const sharesOfNear = new Map<string, number[]>();
        const keptFloor = 1 - VALIDATION_LIMITS.lodMaterialAreaLoss;
        const { maximumShareOfPreviousLevel } = PIPELINE_CONFIG.lodChain;
        for (const lodPath of lodPaths) {
            const level = Number(LOD_FILE_PATTERN.exec(lodPath)![1]);
            const label = output.relativePath(lodPath);
            const category = assetCategory(output.topFolderOf(lodPath));
            const nearPath = lodPath.replace(LOD_FILE_PATTERN, ".gltf");
            const previousPath = level === 1 ? nearPath : lodFileOf(nearPath, level - 1);
            const lodRule = category.lodRuleFor(output.relativePath(nearPath));
            if (
                level > (lodRule?.triangleShares?.length ?? LOD_DISTANCES.length) ||
                !files.has(previousPath) ||
                !lodRule
            ) {
                this.failures.push(
                    `${label}: level ${level} has no previous level, no switch distance, or ${category.name} declares no LOD chains`
                );
                continue;
            }
            const [near, previous, lod] = await Promise.all([
                readCooked(nearPath),
                readCooked(previousPath),
                readCooked(lodPath),
            ]);
            if (lodRule.triangleShares) {
                this.checkSkinnedLevel(label, near, lod, lodRule.triangleShares[level - 1]);
                continue;
            }
            const driftLimit = lodErrorMetres(LOD_DISTANCES[level - 1]) / category.metresPerUnit;
            const drift = documentDrift(near, lod);
            this.failures.failIf(
                drift === null || drift > driftLimit,
                `${label}: bounds drift ${drift?.toFixed(5)} from the near model exceeds ${driftLimit}`
            );
            const lodAreas = materialAreasOf(lod);
            for (const [material, nearArea] of materialAreasOf(near)) {
                const kept = (lodAreas.get(material) ?? 0) / nearArea;
                this.failures.failIf(
                    kept < keptFloor,
                    `${label}: material ${material} keeps ${(kept * 100).toFixed(1)}% of its area, below ${(keptFloor * 100).toFixed(1)}%`
                );
            }
            const triangles = triangleCountOf(lod);
            const shareLimit = level === 1 ? 1 : maximumShareOfPreviousLevel;
            this.failures.failIf(
                triangles > triangleCountOf(previous) * shareLimit,
                `${label}: ${triangles} triangles exceed ${shareLimit} of the previous level`
            );
            const key = `${category.name} level ${level}`;
            const share = triangles / triangleCountOf(near);
            const shares = sharesOfNear.get(key);
            if (shares) shares.push(share);
            else sharesOfNear.set(key, [share]);
        }
        for (const [key, shares] of [...sharesOfNear].sort())
            console.log(
                `  lod ${key}: ${shares.length} models, share of near min ${Math.min(...shares).toFixed(2)} median ${median(shares).toFixed(2)} max ${Math.max(...shares).toFixed(2)}`
            );
        console.log(`lod chains: checked ${lodPaths.length} levels`);
    }

    private async checkShadowCopies(
        output: FileTree,
        readCooked: (file: string) => Promise<Document>
    ): Promise<void> {
        const shadowPaths = output.files.filter((file) => SHADOW_FILE_PATTERN.test(file));
        for (const shadowPath of shadowPaths) {
            const label = output.relativePath(shadowPath);
            const nearPath = shadowPath.replace(SHADOW_FILE_PATTERN, ".gltf");
            const errorShare = assetCategory(output.topFolderOf(shadowPath)).lodRuleFor(
                output.relativePath(nearPath)
            )?.shadowErrorHeightShare;
            if (!errorShare || !output.files.includes(nearPath)) {
                this.failures.push(
                    `${label}: no near model, or its category declares no shadow copy`
                );
                continue;
            }
            const [near, shadow] = await Promise.all([
                readCooked(nearPath),
                readCooked(shadowPath),
            ]);
            this.checkSkinnedLevel(label, near, shadow, 1, errorShare);
        }
        console.log(`shadow copies: checked ${shadowPaths.length}`);
    }

    private checkSkinnedLevel(
        label: string,
        near: Document,
        lod: Document,
        share: number,
        errorShareLimit = Number.POSITIVE_INFINITY
    ): void {
        const triangles = triangleCountOf(lod);
        this.failures.failIf(
            triangles > triangleCountOf(near) * share,
            `${label}: ${triangles} triangles exceed ${share} of the near model`
        );
        const levelMeshNames = skinnedMeshNamesOf(lod);
        this.failures.failIf(
            triangles === 0 ||
                [...skinnedMeshNamesOf(near)].some((name) => !levelMeshNames.has(name)),
            `${label}: simplified copy lost a skinned mesh of the near model`
        );
        const error = lod.getRoot().listScenes()[0].getExtras().lodErrorHeightShare;
        this.failures.failIf(
            typeof error !== "number" || !(error > 0) || error > errorShareLimit,
            `${label}: scene extras carry no lodErrorHeightShare within ${errorShareLimit}`
        );
        this.failures.failIf(
            skinSignatureOf(near) !== skinSignatureOf(lod),
            `${label}: joints or inverse bind matrices differ from the near model`
        );
    }

    private async checkRecipeSizes(readCooked: (file: string) => Promise<Document>): Promise<void> {
        let checked = 0;
        for (const category of ASSET_CATEGORIES) {
            if (!category.kind) continue;
            const metresPerUnit = category.metresPerUnit;
            for (const recipe of ASSET_KINDS[category.kind].recipes()) {
                const sizes = AssetVerifier.expectedSizes(category.kind, recipe);
                if (sizes.length === 0) continue;
                const cookedPath = path.join(
                    PIPELINE_CONFIG.outputRoot,
                    category.name,
                    `${recipe.name}.gltf`
                );
                if (!fs.existsSync(cookedPath)) {
                    this.failures.push(
                        `${category.name}/${recipe.name}: recipe has no cooked model ${cookedPath}`
                    );
                    continue;
                }
                const root = (await readCooked(cookedPath)).getRoot();
                const nodesByName = new Map<string, GltfNode>();
                for (const node of root.listNodes())
                    if (!nodesByName.has(node.getName())) nodesByName.set(node.getName(), node);
                for (const size of sizes) {
                    const label = [category.name, recipe.name, size.node].filter(Boolean).join("/");
                    const subject =
                        size.node === null ? root.listScenes()[0] : nodesByName.get(size.node);
                    if (!subject) {
                        this.failures.push(`${label}: cooked model has no ${size.node ?? "scene"}`);
                        continue;
                    }
                    checkSize(
                        scaleExpectedSize(size, recipe.propScale),
                        scaleBounds(getBounds(subject), metresPerUnit),
                        `cooked ${label}`,
                        this.failures
                    );
                    checked += 1;
                }
            }
        }
        console.log(`recipe sizes: checked ${checked} models`);
    }

    private async checkSpanClearance(
        readCooked: (file: string) => Promise<Document>
    ): Promise<void> {
        const category = assetCategory(ASSET_KINDS.kit.category.name);
        const requiredMetres = SPAN_CLEARANCE / SCALE.unitsPerMetre;
        const lowestAllowed = requiredMetres - VALIDATION_LIMITS.spanClearanceToleranceMetres;
        let checked = 0;
        for (const recipe of ASSET_KINDS.kit.recipes()) {
            if (!recipe.modules.some(({ extras }) => extras.spanLowestShare !== undefined))
                continue;
            const cookedPath = path.join(
                PIPELINE_CONFIG.outputRoot,
                category.name,
                `${recipe.name}.gltf`
            );
            const nodesByName = fs.existsSync(cookedPath)
                ? new Map(
                      (await readCooked(cookedPath))
                          .getRoot()
                          .listNodes()
                          .map((node): [string, GltfNode] => [node.getName(), node])
                  )
                : null;
            if (!nodesByName)
                this.failures.push(
                    `${category.name}/${recipe.name}: no cooked model ${cookedPath}`
                );
            for (const kitModule of recipe.modules) {
                const share = kitModule.extras.spanLowestShare;
                if (share === undefined) continue;
                const label = `${category.name}/${recipe.name}/${kitModule.name}`;
                const recipeMetres =
                    share * extentsOf(kitModule.boundsMetres)[1] * recipe.propScale;
                console.log(
                    `  ${label}: lowest overhead point ${recipeMetres.toFixed(2)} m, needs ${requiredMetres.toFixed(2)} m`
                );
                this.failures.failIf(
                    recipeMetres < lowestAllowed,
                    `${label}: lowest overhead point is ${recipeMetres.toFixed(2)} m above the lane, a jump reaches ${requiredMetres.toFixed(2)} m`
                );
                checked += 1;
                if (!nodesByName) continue;
                const node = nodesByName.get(kitModule.name);
                const cookedShare = node?.getExtras().spanLowestShare;
                if (!node || typeof cookedShare !== "number") {
                    this.failures.push(
                        `${label}: cooked model has no spanLowestShare, run npm run cook`
                    );
                    continue;
                }
                const cookedMetres =
                    cookedShare *
                    extentsOf(scaleBounds(getBounds(node), category.metresPerUnit))[1];
                this.failures.failIf(
                    cookedMetres < lowestAllowed,
                    `${label}: cooked lowest overhead point is ${cookedMetres.toFixed(2)} m, needs ${requiredMetres.toFixed(2)} m`
                );
            }
        }
        this.failures.failIf(checked === 0, "span clearance: no kit module declares a span");
        console.log(`span clearance: checked ${checked} spans`);
    }

    private static expectedSizes<TKind extends AssetKind>(
        kind: TKind,
        recipe: RecipeOf<TKind>
    ): readonly IExpectedSize[] {
        return ASSET_KINDS[kind].pipeline.validator.expectedSizes(recipe);
    }

    private checkTranscoderFiles(): void {
        const { outputRoot, files } = PIPELINE_CONFIG.transcoder;
        for (const file of files) {
            const transcoderPath = path.join(outputRoot, file);
            if (!fs.existsSync(transcoderPath))
                this.failures.push(`transcoder file missing: ${transcoderPath}`);
        }
        console.log(`transcoder files: checked ${files.length}`);
    }
}

export class SourceImporter extends PipelineCommand {
    readonly usage = "<category> [category arguments]";
    readonly summary = "Convert a raw download into glTF-ready source under assets-src/models";

    async run(args: readonly string[]): Promise<void> {
        const [categoryName, ...categoryArgs] = args;
        if (!categoryName) {
            console.log("importable categories:");
            for (const category of ASSET_CATEGORIES)
                if (category.importUsage) console.log(`  ${category.name} ${category.importUsage}`);
            throw new Error("import needs a category");
        }

        await assetCategory(categoryName).importSource(categoryArgs);
        console.log("\nnext: npm run cook && npm run verify:assets");
    }
}

export class PairChecker extends PipelineCommand {
    private static readonly YAW_TOLERANCE = 1e-6;

    readonly usage = "";
    readonly summary = "Check that every mirrored pair of scene props faces as a mirror image";

    async run(): Promise<void> {
        const { BIOME_THEMES } = await import("@/themes/Biomes");
        const { pieceSingles } = await import("@/world/composition/pieces/ScenePieces");
        const { pieceYaw } = await import("@/world/composition/pieces/ScenePieceKind");
        const io = await createGltfIo(COOKED_EXTENSIONS);
        const leanAngles = new Map<SceneModel, number>();
        const failures = new Findings();
        let pairCount = 0;
        let recipeCount = 0;
        for (const [themeId, theme] of Object.entries(BIOME_THEMES)) {
            for (const recipe of PairChecker.recipesOf(await theme.recipes())) {
                recipeCount += 1;
                const singles = recipe.pieces.flatMap(pieceSingles);
                for (const [left, right] of PairChecker.pairsOf(singles)) {
                    pairCount += 1;
                    let leanAngle = leanAngles.get(left.model);
                    if (leanAngle === undefined) {
                        leanAngle = await PairChecker.leanAngleOf(io, left.model);
                        leanAngles.set(left.model, leanAngle);
                        console.log(
                            `lean ${left.model}: ${radiansToDegrees(leanAngle).toFixed(0)} deg`
                        );
                    }
                    const expected = mirroredYaw(pieceYaw(left, leanAngle), leanAngle, 0);
                    const actual = pieceYaw(right, leanAngle);
                    if (
                        Math.abs(shortestAngleBetween(expected, actual)) <=
                        PairChecker.YAW_TOLERANCE
                    )
                        continue;
                    const failure = `${themeId}/${recipe.id}: ${left.model} at x=${right.at[0].toFixed(2)} z=${right.at[1].toFixed(2)} faces ${radiansToDegrees(actual).toFixed(0)} deg, a mirror image needs ${radiansToDegrees(expected).toFixed(0)} deg`;
                    if (!failures.includes(failure)) failures.push(failure);
                }
            }
        }
        failures.failIf(pairCount === 0, "pair check found no mirrored pair in any recipe");
        console.log(`pairs: checked ${pairCount} pairs in ${recipeCount} recipes`);
        if (failures.length > 0) {
            console.error(`${failures.length} pair(s) not mirrored:`);
            for (const failure of failures) console.error(`  - ${failure}`);
            throw new Error("pair check failed");
        }
        console.log("all pairs mirrored");
    }

    private static recipesOf({ scenes, concepts }: IThemeRecipes): ISceneRecipe[] {
        return [scenes, ...concepts.map((concept) => concept.scenes)].flatMap((slots) =>
            Object.values(slots).flatMap((recipes) =>
                (recipes ?? []).flatMap((recipe) =>
                    recipe.adaptive
                        ? [
                              recipe.adaptive.build(recipe.adaptive.smallest),
                              recipe.adaptive.build(recipe.adaptive.largest),
                          ]
                        : [recipe]
                )
            )
        );
    }

    private static pairsOf(
        singles: readonly ISinglePieceSpec[]
    ): [ISinglePieceSpec, ISinglePieceSpec][] {
        const pairs: [ISinglePieceSpec, ISinglePieceSpec][] = [];
        for (const left of singles) {
            if (!(left.at[0] < 0)) continue;
            const right = singles.find(
                (candidate) =>
                    candidate.model === left.model &&
                    Math.abs(candidate.at[0] + left.at[0]) < PairChecker.YAW_TOLERANCE &&
                    Math.abs(candidate.at[1] - left.at[1]) < PairChecker.YAW_TOLERANCE
            );
            if (right) pairs.push([left, right]);
        }
        return pairs;
    }

    private static async leanAngleOf(io: NodeIO, model: SceneModel): Promise<number> {
        const [modelPath, moduleName] = model.split(MODEL_MODULE_SEPARATOR);
        const root = (
            await readGeometry(io, path.join(path.dirname(PIPELINE_CONFIG.outputRoot), modelPath))
        ).getRoot();
        const nodes =
            moduleName === undefined
                ? root.listNodes()
                : PairChecker.subtreeOf(
                      root.listNodes().find((node) => node.getName() === moduleName)
                  );
        if (nodes.length === 0) throw new Error(`${model}: cooked model has no such module`);
        const lean = new LeanAccumulator();
        for (const node of nodes) {
            const mesh = node.getMesh();
            if (!mesh) continue;
            const matrix = node.getWorldMatrix();
            for (const primitive of mesh.listPrimitives()) {
                const positions = primitive.getAttribute("POSITION");
                if (!positions) continue;
                lean.addTriangles(
                    worldPositionsOf(positions, matrix),
                    primitive.getIndices()?.getArray() ?? null,
                    positions.getCount()
                );
            }
        }
        return lean.angle(MODEL_LEAN.minShare);
    }

    private static subtreeOf(node: GltfNode | undefined): GltfNode[] {
        return node
            ? [node, ...node.listChildren().flatMap((child) => PairChecker.subtreeOf(child))]
            : [];
    }
}

const lodFileOf = (gltfPath: string, level: number): string =>
    gltfPath.replace(/\.gltf$/, `${LOD_TAG}${level}.gltf`);

const shadowFileOf = (gltfPath: string): string =>
    gltfPath.replace(/\.gltf$/, `${SHADOW_TAG}.gltf`);

const isDerivedCopy = (file: string): boolean =>
    LOD_FILE_PATTERN.test(file) || SHADOW_FILE_PATTERN.test(file);

const lodErrorMetres = (switchMetres: number): number =>
    (LOD_ALLOWED_PIXEL_ERROR * switchMetres) / LOD_REFERENCE_FOCAL_PIXELS;

const skinSignatureOf = (document: Document): string =>
    document
        .getRoot()
        .listSkins()
        .map(
            (skin) =>
                `${skin
                    .listJoints()
                    .map((joint) => joint.getName())
                    .join(",")}|${skin.getInverseBindMatrices()?.getArray()?.join(",")}`
        )
        .join(";");

const skinnedMeshNamesOf = (document: Document): Set<string> =>
    new Set(
        document
            .getRoot()
            .listNodes()
            .filter((node) => node.getSkin() && node.getMesh())
            .map((node) => node.getName())
    );

const triangleCountOf = (document: Document): number => {
    let triangles = 0;
    for (const node of document.getRoot().listNodes())
        for (const primitive of node.getMesh()?.listPrimitives() ?? [])
            triangles +=
                (primitive.getIndices() ?? primitive.getAttribute("POSITION")!).getCount() / 3;
    return triangles;
};

const materialAreasOf = (document: Document): Map<string, number> => {
    const areas = new Map<string, number>();
    for (const node of document.getRoot().listNodes()) {
        const mesh = node.getMesh();
        if (!mesh) continue;
        const matrix = node.getWorldMatrix();
        for (const primitive of mesh.listPrimitives()) {
            const positions = primitive.getAttribute("POSITION")!;
            const vertexCount = positions.getCount();
            const world = worldPositionsOf(positions, matrix);
            const indices = primitive.getIndices()?.getArray() ?? null;
            const count = indices ? indices.length : vertexCount;
            const material = primitive.getMaterial()?.getName() ?? "";
            let area = areas.get(material) ?? 0;
            for (let start = 0; start < count; start += 3)
                area += triangleArea(
                    world,
                    (indices ? indices[start] : start) * 3,
                    (indices ? indices[start + 1] : start + 1) * 3,
                    (indices ? indices[start + 2] : start + 2) * 3
                );
            areas.set(material, area);
        }
    }
    return areas;
};

const documentDrift = (first: Document, second: Document): number | null => {
    const firstScene = first.getRoot().listScenes()[0];
    const secondScene = second.getRoot().listScenes()[0];
    if (!firstScene || !secondScene) return null;
    return boundsDrift(getBounds(firstScene), getBounds(secondScene));
};

const readGeometry = async (io: NodeIO, file: string): Promise<Document> => {
    if (file.endsWith(".glb")) return io.read(file);
    const directory = path.dirname(file);
    const json = readJsonFile<JSONDocument["json"]>(file);
    const resources: JSONDocument["resources"] = {};
    for (const { uri } of json.images ?? []) if (uri) resources[uri] = NO_IMAGE;
    for (const { uri } of json.buffers ?? [])
        if (uri) resources[uri] = fs.readFileSync(path.join(directory, decodeURIComponent(uri)));
    return io.readJSON({ json, resources });
};

const worldPositionsOf = (positions: Accessor, matrix: readonly number[]): Float64Array => {
    const vertexCount = positions.getCount();
    if (worldPositionBuffer.length < vertexCount * 3)
        worldPositionBuffer = new Float64Array(vertexCount * 3);
    const [m0, m1, m2, , m4, m5, m6, , m8, m9, m10, , m12, m13, m14] = matrix;
    const packed =
        !positions.getNormalized() && positions.getElementSize() === 3
            ? positions.getArray()
            : null;
    const element = [0, 0, 0];
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
        const offset = vertex * 3;
        if (!packed) positions.getElement(vertex, element);
        const x = packed ? packed[offset] : element[0];
        const y = packed ? packed[offset + 1] : element[1];
        const z = packed ? packed[offset + 2] : element[2];
        worldPositionBuffer[offset] = m0 * x + m4 * y + m8 * z + m12;
        worldPositionBuffer[offset + 1] = m1 * x + m5 * y + m9 * z + m13;
        worldPositionBuffer[offset + 2] = m2 * x + m6 * y + m10 * z + m14;
    }
    return worldPositionBuffer;
};

const writeGeometry = async (io: NodeIO, file: string, document: Document): Promise<string[]> => {
    const { json, resources } = await io.writeJSON(document, {
        format: Format.GLTF,
        basename: FileUtils.basename(file),
    });
    const directory = path.dirname(file);
    fs.writeFileSync(file, JSON.stringify(json, null, 2));
    const written = [file];
    for (const { uri } of json.buffers ?? []) {
        if (!uri) continue;
        const bufferPath = path.join(directory, decodeURIComponent(uri));
        fs.writeFileSync(bufferPath, resources[uri]);
        written.push(bufferPath);
    }
    return written;
};

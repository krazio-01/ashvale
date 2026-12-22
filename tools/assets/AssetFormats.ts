import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
    type Accessor,
    type Document,
    type Material,
    NodeIO,
    Primitive,
    type Texture,
} from "@gltf-transform/core";
import {
    EXTMeshoptCompression,
    KHRMeshQuantization,
    KHRTextureBasisu,
} from "@gltf-transform/extensions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { CLOSED_HULL_EXTRAS_KEY } from "@/constants/world";
import { PIPELINE_CONFIG, execFileAsync, readJsonFile } from "../pipeline";

export const TEXTURE_ROLE = { base: "base", normal: "normal", strip: "strip" } as const;

const HULL_VERTEX_STRIDE = 2 ** 24;

export const COOKED_EXTENSIONS = [KHRTextureBasisu, KHRMeshQuantization, EXTMeshoptCompression];

export const TEXTURE_SLOTS: readonly ITextureSlot[] = [
    {
        owner: "pbrMetallicRoughness",
        key: "baseColorTexture",
        role: TEXTURE_ROLE.base,
        fileRole: "baseColor",
        keptOnImport: true,
        textureOf: (material) => material.getBaseColorTexture(),
        clear: (material) => material.setBaseColorTexture(null),
    },
    {
        key: "normalTexture",
        role: TEXTURE_ROLE.normal,
        fileRole: "normal",
        keptOnImport: true,
        textureOf: (material) => material.getNormalTexture(),
        clear: (material) => material.setNormalTexture(null),
    },
    {
        key: "emissiveTexture",
        role: TEXTURE_ROLE.base,
        fileRole: "emissive",
        keptOnImport: false,
        textureOf: (material) => material.getEmissiveTexture(),
        clear: (material) => material.setEmissiveTexture(null).setEmissiveFactor([0, 0, 0]),
    },
    {
        owner: "pbrMetallicRoughness",
        key: "metallicRoughnessTexture",
        role: TEXTURE_ROLE.strip,
        fileRole: "orm",
        keptOnImport: false,
        textureOf: (material) => material.getMetallicRoughnessTexture(),
        clear: (material) => material.setMetallicRoughnessTexture(null),
    },
    {
        key: "occlusionTexture",
        role: TEXTURE_ROLE.strip,
        fileRole: "occlusion",
        keptOnImport: false,
        textureOf: (material) => material.getOcclusionTexture(),
        clear: (material) => material.setOcclusionTexture(null),
    },
];

type TextureRole = (typeof TEXTURE_ROLE)[keyof typeof TEXTURE_ROLE];

export interface ITextureSlot {
    owner?: "pbrMetallicRoughness";
    key: string;
    role: TextureRole;
    fileRole: string;
    keptOnImport: boolean;
    textureOf: (material: Material) => Texture | null;
    clear: (material: Material) => void;
}

interface ITextureReference {
    index: number;
    texCoord?: number;
    extensions?: { KHR_texture_transform?: unknown };
}

type TextureHolder = Partial<Record<string, ITextureReference>>;

interface IGltfMaterial {
    name?: string;
    extras?: Record<string, unknown>;
    pbrMetallicRoughness?: {
        baseColorTexture?: ITextureReference;
        metallicRoughnessTexture?: ITextureReference;
    };
    normalTexture?: ITextureReference;
    emissiveTexture?: ITextureReference;
    occlusionTexture?: ITextureReference;
}

interface IBasisuTexture {
    sampler?: number;
    extensions: { KHR_texture_basisu: { source: number } };
}

interface IGltfJson {
    images?: { uri?: string }[];
    samplers?: { magFilter?: number; minFilter?: number; wrapS?: number; wrapT?: number }[];
    textures?: {
        source?: number;
        sampler?: number;
        extensions?: { KHR_texture_basisu?: { source?: number } };
    }[];
    materials?: IGltfMaterial[];
    extensionsUsed?: string[];
    extensionsRequired?: string[];
}

interface IImageDimensions {
    width: number;
    height: number;
}

export class TextureRoleMap {
    private static readonly ROLE_PRIORITY: Record<TextureRole, number> = {
        strip: 0,
        normal: 1,
        base: 2,
    };

    private readonly rolesByFile = new Map<string, TextureRole>();

    static collect(documents: readonly GltfDocument[]): TextureRoleMap {
        const roles = new TextureRoleMap();
        for (const document of documents) document.recordTextureRoles(roles);
        return roles;
    }

    get size(): number {
        return this.rolesByFile.size;
    }

    record(file: string | undefined, role: TextureRole): void {
        if (!file) return;
        const existing = this.rolesByFile.get(file);
        if (
            !existing ||
            TextureRoleMap.ROLE_PRIORITY[role] > TextureRoleMap.ROLE_PRIORITY[existing]
        )
            this.rolesByFile.set(file, role);
    }

    roleOf(file: string): TextureRole | undefined {
        return this.rolesByFile.get(file);
    }

    encodable(): [string, TextureRole][] {
        const encodable: [string, TextureRole][] = [];
        for (const [file, role] of this.rolesByFile)
            if (role !== TEXTURE_ROLE.strip) encodable.push([file, role]);
        return encodable;
    }
}

export class GltfDocument {
    private static readonly BASISU_EXTENSION = "KHR_texture_basisu";

    readonly filePath: string;
    readonly json: IGltfJson;

    private constructor(filePath: string, json: IGltfJson) {
        this.filePath = filePath;
        this.json = json;
    }

    static read(filePath: string): GltfDocument {
        return new GltfDocument(filePath, readJsonFile<IGltfJson>(filePath));
    }

    get directory(): string {
        return path.dirname(this.filePath);
    }

    recordTextureRoles(roles: TextureRoleMap): void {
        const images = (this.json.images ?? []).map((image) => this.imagePath(image.uri));
        const imagePathForTexture = (index: number): string | undefined =>
            images[(this.json.textures ?? [])[index]?.source ?? -1];

        for (const material of this.json.materials ?? []) {
            for (const { reference, role } of textureSlotsOf(material))
                if (reference) roles.record(imagePathForTexture(reference.index), role);
        }
    }

    rewriteForKtx2(roles: TextureRoleMap): void {
        this.dropStrippedTextureSlots();
        const imageIndexMap = this.rebuildImages(roles);
        const textureIndexMap = this.rebuildTextures(imageIndexMap);
        this.remapMaterialTextures(textureIndexMap);
        if (imageIndexMap.size > 0) this.declareBasisuExtension();
    }

    markFoliageMaterials(pattern: RegExp): void {
        for (const material of this.json.materials ?? [])
            if (material.name && pattern.test(material.name))
                material.extras = { ...material.extras, foliage: true };
    }

    writeTo(outputPath: string): void {
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, JSON.stringify(this.json));
    }

    private imagePath(uri: string | undefined): string | undefined {
        return uri ? path.join(this.directory, decodeURIComponent(uri)) : undefined;
    }

    private dropStrippedTextureSlots(): void {
        for (const material of this.json.materials ?? [])
            for (const { holder, key, role } of textureSlotsOf(material))
                if (role === TEXTURE_ROLE.strip) delete holder?.[key];
    }

    private rebuildImages(roles: TextureRoleMap): Map<number, number> {
        const newIndexByOldIndex = new Map<number, number>();
        const images: { uri: string; mimeType: string }[] = [];
        for (const [index, image] of (this.json.images ?? []).entries()) {
            if (!image.uri) continue;
            const role = roles.roleOf(this.imagePath(image.uri)!);
            if (role !== TEXTURE_ROLE.base && role !== TEXTURE_ROLE.normal) continue;

            newIndexByOldIndex.set(index, images.length);
            images.push({
                uri: image.uri.replace(/\.(png|jpe?g)$/i, ".ktx2"),
                mimeType: "image/ktx2",
            });
        }
        if (images.length > 0) this.json.images = images;
        else delete this.json.images;
        return newIndexByOldIndex;
    }

    private rebuildTextures(imageIndexMap: Map<number, number>): Map<number, number> {
        const newIndexByOldIndex = new Map<number, number>();
        const textures: IBasisuTexture[] = [];
        for (const [index, texture] of (this.json.textures ?? []).entries()) {
            const source = imageIndexMap.get(texture.source ?? -1);
            if (source === undefined) continue;

            newIndexByOldIndex.set(index, textures.length);
            const basisuTexture: IBasisuTexture = {
                extensions: { KHR_texture_basisu: { source } },
            };
            if (texture.sampler !== undefined) basisuTexture.sampler = texture.sampler;
            textures.push(basisuTexture);
        }
        if (textures.length > 0) this.json.textures = textures;
        else delete this.json.textures;
        return newIndexByOldIndex;
    }

    private remapMaterialTextures(textureIndexMap: Map<number, number>): void {
        for (const material of this.json.materials ?? [])
            for (const { holder, key, role, reference } of textureSlotsOf(material)) {
                if (!holder || !reference || role === TEXTURE_ROLE.strip) continue;
                const index = textureIndexMap.get(reference.index);
                if (index === undefined) delete holder[key];
                else reference.index = index;
            }
    }

    private declareBasisuExtension(): void {
        const declare = (list: string[] | undefined): string[] => [
            ...new Set([...(list ?? []), GltfDocument.BASISU_EXTENSION]),
        ];
        this.json.extensionsUsed = declare(this.json.extensionsUsed);
        this.json.extensionsRequired = declare(this.json.extensionsRequired);
    }
}

export class ImageFile {
    private static readonly IMAGE_HEAD_BYTES = 65536;

    private static readonly PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

    static readHead(file: string, size: number): Buffer {
        const descriptor = fs.openSync(file, "r");
        try {
            const head = Buffer.alloc(size);
            const bytesRead = fs.readSync(descriptor, head, 0, size, 0);
            return head.subarray(0, bytesRead);
        } finally {
            fs.closeSync(descriptor);
        }
    }

    static readDimensions(file: string): IImageDimensions {
        const dimensions =
            ImageFile.scanDimensions(ImageFile.readHead(file, ImageFile.IMAGE_HEAD_BYTES)) ??
            ImageFile.scanDimensions(fs.readFileSync(file));
        if (!dimensions) throw new Error(`could not read image dimensions: ${file}`);
        return dimensions;
    }

    private static scanDimensions(buffer: Buffer): IImageDimensions | undefined {
        try {
            if (buffer.subarray(0, 8).equals(ImageFile.PNG_SIGNATURE))
                return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };

            let offset = 2;
            while (offset < buffer.length) {
                if (buffer[offset] !== 0xff) {
                    offset += 1;
                    continue;
                }

                while (buffer[offset + 1] === 0xff) offset += 1;

                const marker = buffer[offset + 1];
                const isStartOfFrame =
                    marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
                if (isStartOfFrame)
                    return {
                        height: buffer.readUInt16BE(offset + 5),
                        width: buffer.readUInt16BE(offset + 7),
                    };

                offset += 2 + buffer.readUInt16BE(offset + 2);
            }
        } catch {
            return undefined;
        }

        return undefined;
    }
}

export class TextureEncoder {
    private static readonly KTX2_IDENTIFIER = Buffer.from([
        0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    private static readonly BLOCK_SIZE = 4;

    private static readonly NORMAL_ENCODE_ARGS = [
        "--format",
        "R8G8B8A8_UNORM",
        "--assign-tf",
        "linear",
        "--encode",
        "uastc",
        "--uastc-quality",
        "2",
        "--zstd",
        "18",
    ];

    private static readonly BASE_ENCODE_ARGS = [
        "--format",
        "R8G8B8A8_SRGB",
        "--assign-tf",
        "srgb",
        "--encode",
        "basis-lz",
        "--clevel",
        "2",
        "--qlevel",
        "200",
    ];

    private static readonly DFD_OFFSET_FIELD = 48;

    private static readonly DFD_COLOR_MODEL = 12;

    private static readonly DFD_FIRST_CHANNEL_TYPE = 31;

    private static readonly UASTC_COLOR_MODEL = 166;

    private static readonly UASTC_RGB_CHANNEL_IDS: ReadonlySet<number> = new Set([0, 3]);

    private static readonly CHANNEL_ID_MASK = 0x0f;

    static assertInstalled(): void {
        TextureEncoder.encoderVersion();
    }

    static isValidKtx2(file: string): boolean {
        try {
            return ImageFile.readHead(file, TextureEncoder.KTX2_IDENTIFIER.length).equals(
                TextureEncoder.KTX2_IDENTIFIER
            );
        } catch {
            return false;
        }
    }

    static isUastcRgb(file: string): boolean {
        const header = ImageFile.readHead(file, TextureEncoder.DFD_OFFSET_FIELD + 4);
        if (header.length < TextureEncoder.DFD_OFFSET_FIELD + 4) return false;
        const dfdOffset = header.readUInt32LE(TextureEncoder.DFD_OFFSET_FIELD);
        const head = ImageFile.readHead(
            file,
            dfdOffset + TextureEncoder.DFD_FIRST_CHANNEL_TYPE + 1
        );
        return (
            head[dfdOffset + TextureEncoder.DFD_COLOR_MODEL] === TextureEncoder.UASTC_COLOR_MODEL &&
            TextureEncoder.UASTC_RGB_CHANNEL_IDS.has(
                head[dfdOffset + TextureEncoder.DFD_FIRST_CHANNEL_TYPE] &
                    TextureEncoder.CHANNEL_ID_MASK
            )
        );
    }

    private static encoderVersionOutput: string | null = null;

    private static get cacheDirectory(): string {
        return path.join(PIPELINE_CONFIG.builds.workRoot, PIPELINE_CONFIG.textures.cacheFolder);
    }

    private static encoderVersion(): string {
        TextureEncoder.encoderVersionOutput ??= execFileSync("ktx", ["--version"], {
            encoding: "utf8",
        });
        return TextureEncoder.encoderVersionOutput;
    }

    static pruneCache(usedKeys: ReadonlySet<string>): void {
        if (!fs.existsSync(TextureEncoder.cacheDirectory)) return;
        for (const file of fs.readdirSync(TextureEncoder.cacheDirectory))
            if (!usedKeys.has(path.parse(file).name))
                fs.rmSync(path.join(TextureEncoder.cacheDirectory, file), { force: true });
    }

    static async encode(
        sourceFile: string,
        role: TextureRole,
        outputFile: string,
        maxTextureSize: number
    ): Promise<string> {
        fs.mkdirSync(path.dirname(outputFile), { recursive: true });
        const { width, height } = TextureEncoder.fitDimensions(sourceFile, maxTextureSize);
        const args = [
            "create",
            "--generate-mipmap",
            "--width",
            String(width),
            "--height",
            String(height),
            ...(role === TEXTURE_ROLE.normal
                ? TextureEncoder.NORMAL_ENCODE_ARGS
                : TextureEncoder.BASE_ENCODE_ARGS),
        ];

        const key = createHash("sha256")
            .update(fs.readFileSync(sourceFile))
            .update(JSON.stringify(args))
            .update(TextureEncoder.encoderVersion())
            .digest("hex");
        const cachedFile = path.join(TextureEncoder.cacheDirectory, `${key}.ktx2`);
        if (TextureEncoder.isValidKtx2(cachedFile)) {
            fs.copyFileSync(cachedFile, outputFile);
            return key;
        }

        fs.mkdirSync(TextureEncoder.cacheDirectory, { recursive: true });
        const pendingFile = `${cachedFile}.${process.pid}.${path.basename(outputFile)}.pending`;
        await execFileAsync("ktx", [...args, sourceFile, pendingFile]);
        if (!TextureEncoder.isValidKtx2(pendingFile))
            throw new Error(`ktx produced an invalid file: ${outputFile}`);
        fs.renameSync(pendingFile, cachedFile);
        fs.copyFileSync(cachedFile, outputFile);
        return key;
    }

    private static fitDimensions(file: string, maxTextureSize: number): IImageDimensions {
        const { width, height } = ImageFile.readDimensions(file);
        const scale = Math.min(1, maxTextureSize / Math.max(width, height));
        const snapToBlockMultiple = (value: number): number =>
            Math.max(
                TextureEncoder.BLOCK_SIZE,
                Math.floor((value * scale) / TextureEncoder.BLOCK_SIZE) * TextureEncoder.BLOCK_SIZE
            );
        return { width: snapToBlockMultiple(width), height: snapToBlockMultiple(height) };
    }
}

export const createGltfIo = async (
    extensions: Parameters<NodeIO["registerExtensions"]>[0],
    withEncoder = false
): Promise<NodeIO> => {
    await Promise.all([MeshoptDecoder.ready, withEncoder && MeshoptEncoder.ready]);
    return new NodeIO().registerExtensions(extensions).registerDependencies({
        "meshopt.decoder": MeshoptDecoder,
        ...(withEncoder && { "meshopt.encoder": MeshoptEncoder }),
    });
};

export const accessorValues = (accessor: Accessor): number[] => {
    const size = accessor.getElementSize();
    const count = accessor.getCount();
    const values = new Array<number>(count * size);
    const element: number[] = [];
    let offset = 0;
    for (let index = 0; index < count; index += 1) {
        accessor.getElement(index, element);
        for (let component = 0; component < size; component += 1)
            values[offset++] = element[component];
    }
    return values;
};

export const textureSlotsOf = (material: IGltfMaterial) =>
    TEXTURE_SLOTS.map(({ owner, key, role }) => {
        const holder = (owner ? material[owner] : material) as TextureHolder | undefined;
        return { holder, key, role, reference: holder?.[key] };
    });

const isClosedHull = (primitive: Primitive, windingSign: number): boolean => {
    const positions = primitive.getAttribute("POSITION");
    if (!positions || primitive.getMode() !== Primitive.Mode.TRIANGLES) return false;
    const indices = primitive.getIndices();
    const indexCount = indices ? indices.getCount() : positions.getCount();
    const vertexIds = new Map<string, number>();
    const corners: number[][] = [[], [], []];
    const ids = [0, 0, 0];
    const directedEdges = new Map<number, number>();
    let signedVolume = 0;
    for (let first = 0; first < indexCount; first += 3) {
        for (let corner = 0; corner < 3; corner += 1) {
            const vertex = indices ? indices.getScalar(first + corner) : first + corner;
            const position = positions.getElement(vertex, corners[corner]);
            const key = position.join(",");
            let id = vertexIds.get(key);
            if (id === undefined) {
                id = vertexIds.size;
                vertexIds.set(key, id);
            }
            ids[corner] = id;
        }
        if (ids[0] === ids[1] || ids[1] === ids[2] || ids[2] === ids[0]) continue;
        for (let corner = 0; corner < 3; corner += 1) {
            const edge = ids[corner] * HULL_VERTEX_STRIDE + ids[(corner + 1) % 3];
            directedEdges.set(edge, (directedEdges.get(edge) ?? 0) + 1);
        }
        const [a, b, c] = corners;
        signedVolume +=
            a[0] * (b[1] * c[2] - b[2] * c[1]) -
            a[1] * (b[0] * c[2] - b[2] * c[0]) +
            a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    if (signedVolume * windingSign <= 0) return false;
    for (const [edge, count] of directedEdges) {
        const from = Math.floor(edge / HULL_VERTEX_STRIDE);
        const to = edge - from * HULL_VERTEX_STRIDE;
        if (count !== 1 || directedEdges.get(to * HULL_VERTEX_STRIDE + from) !== 1) return false;
    }
    return true;
};

const windingSignOf = (matrix: readonly number[]): number =>
    Math.sign(
        matrix[0] * (matrix[5] * matrix[10] - matrix[6] * matrix[9]) -
            matrix[4] * (matrix[1] * matrix[10] - matrix[2] * matrix[9]) +
            matrix[8] * (matrix[1] * matrix[6] - matrix[2] * matrix[5])
    );

export const markClosedHulls = (document: Document): void => {
    const closedByMaterial = new Map<Material, boolean>();
    for (const node of document.getRoot().listNodes()) {
        const mesh = node.getMesh();
        if (!mesh) continue;
        const windingSign = windingSignOf(node.getWorldMatrix());
        for (const primitive of mesh.listPrimitives()) {
            const material = primitive.getMaterial();
            if (material)
                closedByMaterial.set(
                    material,
                    (closedByMaterial.get(material) ?? true) && isClosedHull(primitive, windingSign)
                );
        }
    }
    for (const [material, closed] of closedByMaterial)
        if (closed)
            material
                .setDoubleSided(false)
                .setExtras({ ...material.getExtras(), [CLOSED_HULL_EXTRAS_KEY]: true });
};

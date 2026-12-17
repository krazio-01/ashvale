import {
    CanvasTexture,
    LinearFilter,
    LinearMipmapLinearFilter,
    MathUtils,
    RepeatWrapping,
} from "three";
import { clamp, createSeededRandom, lerp } from "@/lib/helpers";

const RANDOM_TABLE_SIZE = 256;
const RANDOM_TABLE_MASK = RANDOM_TABLE_SIZE - 1;
const EDGE_NOISE_SPREAD = 0.55;
const EDGE_OCTAVES = 2;
const DEFAULT_GAIN = 0.5;
const MINIMUM_CHANNEL_RANGE = 1e-6;

interface ITileableNoise {
    size: number;
    tileCounts: readonly number[];
    octaves: number;
    gain: number;
    mipmapped: boolean;
}

interface INoiseTable {
    readonly hashes: Uint8Array;
    readonly levels: Float64Array;
}

interface ITextureOctave {
    readonly amplitude: number;
    readonly near: Float64Array;
    readonly far: Float64Array;
    readonly smooth: Float64Array;
    readonly nearHashes: Uint8Array;
    readonly farHashes: Uint8Array;
}

export class FractalNoise {
    private readonly table: INoiseTable;

    constructor(seed: number) {
        this.table = createNoiseTable(seed);
    }

    sample(x: number, z: number, octaves: number, gain = DEFAULT_GAIN): number {
        return this.sumOctaves(x, z, octaves, gain, null);
    }

    sampleSigned(x: number, z: number, octaves: number, gain = DEFAULT_GAIN): number {
        return (this.sample(x, z, octaves, gain) - 0.5) * 2;
    }

    sampleEdge(x: number, z: number, scale: number): number {
        return this.sampleSigned(x * scale, z * scale, EDGE_OCTAVES);
    }

    sampleTileable(
        unitX: number,
        unitZ: number,
        tileCount: number,
        octaves: number,
        gain: number
    ): number {
        return this.sumOctaves(unitX, unitZ, octaves, gain, tileCount);
    }

    private sumOctaves(
        x: number,
        z: number,
        octaves: number,
        gain: number,
        tileCount: number | null
    ): number {
        let amplitude = 1;
        let frequency = 1;
        let total = 0;
        let range = 0;
        for (let octave = 0; octave < octaves; octave += 1) {
            const period = tileCount === null ? RANDOM_TABLE_SIZE : tileCount * frequency;
            const scale = tileCount === null ? frequency : period;
            total += sampleOneOctave(this.table, x * scale, z * scale, period) * amplitude;
            range += amplitude;
            amplitude *= gain;
            frequency *= 2;
        }
        return total / range;
    }
}

function createNoiseTable(seed: number): INoiseTable {
    const nextRandom = createSeededRandom(seed);
    const hashes = new Uint8Array(RANDOM_TABLE_SIZE);
    const levels = new Float64Array(RANDOM_TABLE_SIZE);
    for (let index = 0; index < RANDOM_TABLE_SIZE; index += 1) {
        hashes[index] = Math.floor(nextRandom() * RANDOM_TABLE_SIZE);
        levels[index] = hashes[index] / 255;
    }
    return { hashes, levels };
}

function smoothFraction(fraction: number): number {
    return fraction * fraction * (3 - 2 * fraction);
}

function wrapCell(cell: number, period: number, mask: number): number {
    return (period & mask) === 0 ? cell & mask : MathUtils.euclideanModulo(cell, period);
}

function interpolateNoise(
    { levels }: INoiseTable,
    nearHash: number,
    farHash: number,
    nearZ: number,
    farZ: number,
    smoothX: number,
    smoothZ: number
): number {
    return lerp(
        lerp(
            levels[(nearHash + nearZ) & RANDOM_TABLE_MASK],
            levels[(farHash + nearZ) & RANDOM_TABLE_MASK],
            smoothX
        ),
        lerp(
            levels[(nearHash + farZ) & RANDOM_TABLE_MASK],
            levels[(farHash + farZ) & RANDOM_TABLE_MASK],
            smoothX
        ),
        smoothZ
    );
}

function sampleOneOctave(table: INoiseTable, x: number, z: number, period: number): number {
    const cellX = Math.floor(x);
    const cellZ = Math.floor(z);
    const mask = period - 1;
    const nearX = wrapCell(cellX, period, mask);
    const nearZ = wrapCell(cellZ, period, mask);
    const farX = nearX === mask ? 0 : nearX + 1;
    const farZ = nearZ === mask ? 0 : nearZ + 1;

    return interpolateNoise(
        table,
        table.hashes[nearX & RANDOM_TABLE_MASK],
        table.hashes[farX & RANDOM_TABLE_MASK],
        nearZ,
        farZ,
        smoothFraction(x - cellX),
        smoothFraction(z - cellZ)
    );
}

export function edgeNoiseShare(noise: number): number {
    return 0.5 + 0.5 * clamp(noise / EDGE_NOISE_SPREAD, -1, 1);
}

function prepareTextureOctaves(
    size: number,
    tileCount: number,
    octaves: number,
    gain: number,
    table: INoiseTable
): { layers: ITextureOctave[]; range: number } {
    const layers: ITextureOctave[] = [];
    let amplitude = 1;
    let frequency = 1;
    let range = 0;
    for (let octave = 0; octave < octaves; octave += 1) {
        const period = tileCount * frequency;
        const mask = period - 1;
        const near = new Float64Array(size);
        const far = new Float64Array(size);
        const smooth = new Float64Array(size);
        const nearHashes = new Uint8Array(size);
        const farHashes = new Uint8Array(size);
        for (let index = 0; index < size; index += 1) {
            const position = (index / size) * period;
            const cell = Math.floor(position);
            const nearCell = wrapCell(cell, period, mask);
            const farCell = nearCell === mask ? 0 : nearCell + 1;
            near[index] = nearCell;
            far[index] = farCell;
            smooth[index] = smoothFraction(position - cell);
            nearHashes[index] = table.hashes[nearCell & RANDOM_TABLE_MASK];
            farHashes[index] = table.hashes[farCell & RANDOM_TABLE_MASK];
        }
        layers.push({ amplitude, near, far, smooth, nearHashes, farHashes });
        range += amplitude;
        amplitude *= gain;
        frequency *= 2;
    }
    return { layers, range };
}

function writeNoiseChannel(
    data: Uint8ClampedArray,
    channelIndex: number,
    channel: Float32Array,
    { size, tileCounts, octaves, gain }: ITileableNoise,
    seed: number
): void {
    const table = createNoiseTable(seed);
    const { layers, range } = prepareTextureOctaves(
        size,
        tileCounts[channelIndex],
        octaves,
        gain,
        table
    );
    let smallest = Infinity;
    let largest = -Infinity;
    let texel = 0;
    for (let row = 0; row < size; row += 1) {
        for (let column = 0; column < size; column += 1) {
            let total = 0;
            for (const layer of layers) {
                total +=
                    interpolateNoise(
                        table,
                        layer.nearHashes[column],
                        layer.farHashes[column],
                        layer.near[row],
                        layer.far[row],
                        layer.smooth[column],
                        layer.smooth[row]
                    ) * layer.amplitude;
            }
            const value = total / range;
            channel[texel++] = value;
            if (value < smallest) smallest = value;
            if (value > largest) largest = value;
        }
    }

    const span = largest - smallest;
    const hasRange = span > MINIMUM_CHANNEL_RANGE;
    for (texel = 0; texel < channel.length; texel += 1) {
        const stretched = hasRange ? (channel[texel] - smallest) / span : 0.5;
        data[texel * 4 + channelIndex] = Math.round(255 * clamp(stretched, 0, 1));
    }
}

export function buildTileableNoiseTexture(settings: ITileableNoise, seed: number): CanvasTexture {
    const { size, tileCounts, mipmapped } = settings;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;

    const drawing = canvas.getContext("2d");
    if (!drawing) return new CanvasTexture(canvas);

    const pixels = drawing.createImageData(size, size);
    const channel = new Float32Array(size * size);
    pixels.data.fill(255);

    for (let index = 0; index < tileCounts.length; index += 1)
        writeNoiseChannel(pixels.data, index, channel, settings, seed + index);

    drawing.putImageData(pixels, 0, 0);
    const texture = new CanvasTexture(canvas);
    texture.wrapS = RepeatWrapping;
    texture.wrapT = RepeatWrapping;
    texture.magFilter = LinearFilter;
    texture.minFilter = mipmapped ? LinearMipmapLinearFilter : LinearFilter;
    texture.generateMipmaps = mipmapped;
    return texture;
}

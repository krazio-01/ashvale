import type { CoverCue, CoverAffinity } from "@/types/themes";
import { SURFACE_KIND_NAMES, WATER_CHANNEL, TRAIL } from "@/constants/world";
import { smoothstep, lerp, clamp, grownArray } from "@/lib/helpers";
import {
    HalfFloatType,
    UnsignedByteType,
    DataTexture,
    RGBAFormat,
    LinearFilter,
    ClampToEdgeWrapping,
    DataUtils,
} from "three";
import { FractalNoise } from "@/lib/noise";
import { SCENE_LAYOUT, ROCK_EMBED, SURFACE_FIELD, GROUND_COVER } from "@/constants/placement";
import type { SurfaceKind, IRegionBox } from "@/types/world";
import type { TerrainField } from "@/world/terrain/landMap/TerrainGrid";
import { TerrainAnalysis } from "@/world/terrain/landMap/TerrainAnalysis";

export abstract class TerrainPainting extends TerrainAnalysis {
    private static readonly COVER_CHANNELS: readonly CoverCue[] = ["forest", "clearing", "wetness"];

    private static readonly ROCK_SURFACE = SURFACE_KIND_NAMES.indexOf("rock");

    private static readonly EMBED_READS = {
        indices: new Int32Array(0),
        targets: new Float64Array(0),
        nearest: new Float64Array(0),
        count: 0,
    };

    private static growEmbedReads(): void {
        const reads = TerrainPainting.EMBED_READS;
        const capacity = Math.max(reads.indices.length * 2, 1);
        reads.indices = grownArray(Int32Array, reads.indices, capacity);
        reads.targets = grownArray(Float64Array, reads.targets, capacity);
        reads.nearest = grownArray(Float64Array, reads.nearest, capacity);
    }

    private static growthStopDistanceOf(
        footprintDistance: number,
        waterDepth: number,
        [fadeStart, growthReach]: readonly [number, number]
    ): number {
        const waterlineApproach = smoothstep(-WATER_CHANNEL.shoreGrassBand, 0, waterDepth);

        return Math.max(footprintDistance, lerp(fadeStart, growthReach, waterlineApproach));
    }

    private static createFieldTexture(
        channels: Uint16Array | Uint8Array,
        side: number,
        type: typeof HalfFloatType | typeof UnsignedByteType
    ): DataTexture {
        const texture = new DataTexture(channels, side, side, RGBAFormat, type);

        texture.magFilter = LinearFilter;
        texture.minFilter = LinearFilter;
        texture.wrapS = ClampToEdgeWrapping;
        texture.wrapT = ClampToEdgeWrapping;
        texture.generateMipmaps = false;
        texture.needsUpdate = true;

        return texture;
    }

    private isRefinedCorner(pointIndex: number): boolean {
        const slotOfCell = this.refinementData?.slotOfCell;
        if (!slotOfCell) return false;

        const column = pointIndex % this.pointsPerSide;
        const row = (pointIndex - column) / this.pointsPerSide;
        for (
            let cellRow = Math.max(0, row - 1);
            cellRow <= Math.min(row, this.cellsPerSide - 1);
            cellRow += 1
        )
            for (
                let cellColumn = Math.max(0, column - 1);
                cellColumn <= Math.min(column, this.cellsPerSide - 1);
                cellColumn += 1
            )
                if (slotOfCell[cellRow * this.cellsPerSide + cellColumn] >= 0) return true;

        return false;
    }

    wearGround(localX: number, localZ: number, radius: number, edge: FractalNoise): void {
        const { edgeWavelength, edgeShare } = SCENE_LAYOUT.wear;
        const reach = radius * (1 + edgeShare) + TRAIL.distanceLimit;
        const { trailDistance } = this.fields;
        this.forEachPointIn(
            localX - reach,
            localX + reach,
            localZ - reach,
            localZ + reach,
            (index, pointX, pointZ) => {
                const distance =
                    Math.hypot(pointX - localX, pointZ - localZ) +
                    edge.sampleSigned(pointX / edgeWavelength, pointZ / edgeWavelength, 2) *
                        radius *
                        edgeShare;
                trailDistance[index] = Math.min(
                    trailDistance[index],
                    Math.max(0, distance - radius + TRAIL.halfWidth)
                );
            }
        );
    }

    private fixedPointFlags: Uint8Array | null = null;

    private isFixedPoint(pointIndex: number): boolean {
        if (!this.fixedPointFlags) {
            const { pitDepth } = this.fields;
            this.fixedPointFlags = new Uint8Array(pitDepth.length);
            for (let index = 0; index < pitDepth.length; index += 1)
                if (pitDepth[index] > 0 || this.isRefinedCorner(index))
                    this.fixedPointFlags[index] = 1;
        }

        return this.fixedPointFlags[pointIndex] === 1;
    }

    isFixedGroundNear(localX: number, localZ: number, reach: number): boolean {
        const reachSquared = reach * reach;
        return this.forEachPointIn(
            localX - reach,
            localX + reach,
            localZ - reach,
            localZ + reach,
            (index, pointX, pointZ) =>
                (pointX - localX) ** 2 + (pointZ - localZ) ** 2 <= reachSquared &&
                this.isFixedPoint(index)
        );
    }

    embedRock(undersides: Float32Array, height: number, skirtWidth: number): number | null {
        const { elevation, trailDistance } = this.fields;
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (let offset = 0; offset < undersides.length; offset += 3) {
            minX = Math.min(minX, undersides[offset]);
            maxX = Math.max(maxX, undersides[offset]);
            minZ = Math.min(minZ, undersides[offset + 2]);
            maxZ = Math.max(maxZ, undersides[offset + 2]);
        }

        const reach = skirtWidth + this.undersideCellSize;
        const halfCell = this.cellSize / 2;
        const halfCellSquared = halfCell * halfCell;
        const { skirtSlope } = ROCK_EMBED;
        const reads = TerrainPainting.EMBED_READS;
        reads.count = 0;
        const touchesFixedGround = this.forEachPointIn(
            minX - reach,
            maxX + reach,
            minZ - reach,
            maxZ + reach,
            (index, pointX, pointZ) => {
                let target = -Infinity;
                let nearestSquared = Infinity;
                for (let offset = 0; offset < undersides.length; offset += 3) {
                    const gapX = undersides[offset] - pointX;
                    const gapZ = undersides[offset + 2] - pointZ;
                    const distanceSquared = gapX * gapX + gapZ * gapZ;
                    nearestSquared = Math.min(nearestSquared, distanceSquared);
                    const skirtLoss =
                        distanceSquared > halfCellSquared
                            ? skirtSlope * (Math.sqrt(distanceSquared) - halfCell)
                            : 0;
                    target = Math.max(target, undersides[offset + 1] - skirtLoss);
                }
                const nearest = Math.sqrt(nearestSquared);
                if (nearest > reach) return;
                if (this.isFixedPoint(index)) return true;
                if (reads.count === reads.indices.length) TerrainPainting.growEmbedReads();
                reads.indices[reads.count] = index;
                reads.targets[reads.count] = target;
                reads.nearest[reads.count] = nearest;
                reads.count += 1;
            }
        );

        if (touchesFixedGround) return null;

        let sink = height * ROCK_EMBED.sinkShare;
        let highestRise = 0;
        for (let read = 0; read < reads.count; read += 1) {
            if (reads.nearest[read] > halfCell) continue;
            const index = reads.indices[read];
            if (trailDistance[index] <= TRAIL.halfWidth + skirtWidth) return null;
            const rise = reads.targets[read] - sink + ROCK_EMBED.buryDepth - elevation[index];
            if (this.isWetPoint(index) && rise > ROCK_EMBED.blockedRiseLimit) return null;
            highestRise = Math.max(highestRise, rise);
        }
        sink += Math.max(0, highestRise - height * ROCK_EMBED.maxRiseShare);
        if (sink > height * ROCK_EMBED.maxSinkShare) return null;

        let raisedCount = 0;
        for (let read = 0; read < reads.count; read += 1) {
            const index = reads.indices[read];
            const nearest = reads.nearest[read];
            const top = reads.targets[read] - sink + ROCK_EMBED.buryDepth;
            if (top <= elevation[index] || this.isWetPoint(index)) continue;
            if (nearest > halfCell && trailDistance[index] <= TRAIL.halfWidth) continue;
            elevation[index] = top;
            this.paintPoint(
                index,
                TerrainPainting.ROCK_SURFACE,
                1 - smoothstep(0, ROCK_EMBED.paintWidth, nearest)
            );
            reads.indices[raisedCount] = index;
            raisedCount += 1;
        }
        this.refreshSteepness(reads.indices, raisedCount);
        return sink;
    }

    paintSurface(
        kind: SurfaceKind,
        bounds: IRegionBox,
        distanceOutside: (localX: number, localZ: number) => number
    ): void {
        const reach = SURFACE_FIELD.paintWidth;
        const kindIndex = SURFACE_KIND_NAMES.indexOf(kind);
        this.forEachPointIn(
            bounds.centerX - bounds.halfWidth - reach,
            bounds.centerX + bounds.halfWidth + reach,
            bounds.centerZ - bounds.halfDepth - reach,
            bounds.centerZ + bounds.halfDepth + reach,
            (index, pointX, pointZ) => {
                if (this.fields.trailDistance[index] <= TRAIL.halfWidth) return;
                this.paintPoint(
                    index,
                    kindIndex,
                    1 - smoothstep(0, reach, distanceOutside(pointX, pointZ))
                );
            }
        );
    }

    tilesWhere(field: TerrainField, minimum: number, tileSize: number): IRegionBox[] {
        const values = this.fields[field];
        const tilesPerSide = Math.ceil(this.span / tileSize);
        const marked = new Uint8Array(tilesPerSide * tilesPerSide);
        const side = this.pointsPerSide;
        const columns = new Array<number>(side);
        for (let point = 0; point < side; point += 1) {
            const x = this.originX + point * this.cellSize;
            columns[point] = Math.min(Math.floor((x - this.originX) / tileSize), tilesPerSide - 1);
        }
        for (let row = 0; row < side; row += 1) {
            const z = this.originZ + row * this.cellSize;
            const tileRow = Math.min(Math.floor((z - this.originZ) / tileSize), tilesPerSide - 1);
            const first = row * side;
            const tileStart = tileRow * tilesPerSide;
            for (let column = 0; column < side; column += 1) {
                const index = first + column;
                if (values[index] < minimum || !this.hasGroundAtPoint(index)) continue;
                marked[tileStart + columns[column]] = 1;
            }
        }
        const tiles: IRegionBox[] = [];
        marked.forEach((isMarked, tile) => {
            if (!isMarked) return;
            tiles.push({
                centerX: this.originX + ((tile % tilesPerSide) + 0.5) * tileSize,
                centerZ: this.originZ + (Math.floor(tile / tilesPerSide) + 0.5) * tileSize,
                halfWidth: tileSize / 2,
                halfDepth: tileSize / 2,
            });
        });
        return tiles;
    }

    createShaderTexture(): DataTexture {
        const channels = new Uint16Array(this.fields.elevation.length * 4);

        for (let index = 0; index < this.fields.elevation.length; index += 1) {
            const channelStart = index * 4;

            channels[channelStart] = DataUtils.toHalfFloat(this.fields.elevation[index]);
            channels[channelStart + 1] = DataUtils.toHalfFloat(this.fields.trailDistance[index]);
            channels[channelStart + 2] = DataUtils.toHalfFloat(this.fields.steepness[index]);
            channels[channelStart + 3] = DataUtils.toHalfFloat(
                TerrainPainting.growthStopDistanceOf(
                    this.fields.footprintDistance[index],
                    this.fields.waterDepth[index],
                    this.growthStopBand
                )
            );
        }

        return TerrainPainting.createFieldTexture(channels, this.pointsPerSide, HalfFloatType);
    }

    createCoverTexture(): DataTexture {
        const step = this.cellSize / GROUND_COVER.coverTextureSubdivisions;
        const side = this.cellsPerSide * GROUND_COVER.coverTextureSubdivisions + 1;
        const blocked = this.occupancy.rasterize(
            "groundCover",
            this.originX,
            this.originZ,
            step,
            side
        );
        const channels = new Uint8Array(side * side * 4);
        const { forest, clearing, wetness, surface } = this.fields;

        for (let row = 0; row < side; row += 1) {
            const localZ = this.originZ + row * step;
            for (let column = 0; column < side; column += 1) {
                const index = row * side + column;
                const texel = index * 4;
                const weights = this.computeInterpolationWeights(
                    this.originX + column * step,
                    localZ
                );
                channels[texel] = Math.round(
                    clamp(this.interpolateWithWeights(forest, weights), 0, 1) * 255
                );
                channels[texel + 1] = Math.round(
                    clamp(this.interpolateWithWeights(clearing, weights), 0, 1) * 255
                );
                channels[texel + 2] = Math.round(
                    clamp(this.interpolateWithWeights(wetness, weights), 0, 1) * 255
                );
                channels[texel + 3] = Math.max(
                    blocked[index],
                    Math.round(clamp(this.interpolateWithWeights(surface, weights), 0, 1) * 255)
                );
            }
        }

        return TerrainPainting.createFieldTexture(channels, side, UnsignedByteType);
    }

    affinityAt(affinity: CoverAffinity, localX: number, localZ: number): number {
        const weights = this.computeInterpolationWeights(localX, localZ);
        let density = 1;
        for (const cue of TerrainPainting.COVER_CHANNELS) {
            const band = affinity[cue];
            if (!band) continue;
            const floor = band[2] ?? 0;
            density *=
                floor +
                (1 - floor) *
                    smoothstep(
                        band[0],
                        band[1],
                        this.interpolateWithWeights(this.fields[cue], weights)
                    );
        }
        return density;
    }

    stampLane(
        fromX: number,
        fromZ: number,
        toX: number,
        toZ: number,
        halfWidth: number,
        cells: Uint8Array,
        value: number
    ): void {
        const spanX = toX - fromX;
        const spanZ = toZ - fromZ;
        const length = Math.hypot(spanX, spanZ);
        if (length === 0) return;
        const alongX = spanX / length;
        const alongZ = spanZ / length;
        const reachX = Math.abs(alongZ) * halfWidth;
        const reachZ = Math.abs(alongX) * halfWidth;
        this.forEachPointIn(
            Math.min(fromX, toX) - reachX,
            Math.max(fromX, toX) + reachX,
            Math.min(fromZ, toZ) - reachZ,
            Math.max(fromZ, toZ) + reachZ,
            (index, pointX, pointZ) => {
                const offsetX = pointX - fromX;
                const offsetZ = pointZ - fromZ;
                const along = offsetX * alongX + offsetZ * alongZ;
                const across = offsetZ * alongX - offsetX * alongZ;
                if (along >= 0 && along <= length && Math.abs(across) <= halfWidth)
                    cells[index] = value;
            }
        );
    }
}

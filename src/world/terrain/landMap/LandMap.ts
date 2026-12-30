import { createTerrainSample } from "@/world/terrain/TerrainGeneration";
import type { TerrainHeightField, IPreparedStamp } from "@/world/terrain/TerrainGeneration";
import { distanceOutsideOrientedBox } from "@/lib/groundBoxes";
import { TERRAIN, TERRAIN_DETAIL, metresToUnits } from "@/constants/world";
import { lerp } from "@/lib/helpers";
import type { IRefinement } from "@/world/terrain/landMap/TerrainGrid";
import { TerrainPainting } from "@/world/terrain/landMap/TerrainPainting";

export class LandMap extends TerrainPainting {
    static *build(heightField: TerrainHeightField, outerRadius: number): Generator<void, LandMap> {
        const landMap = new LandMap(heightField, outerRadius);
        yield* landMap.sampleHeightField(heightField);
        landMap.measureCliffGradients();
        yield* landMap.refineAroundStamps(heightField);
        return landMap;
    }

    private static isInStampBand(
        relief: IPreparedStamp,
        margin: number,
        offsetX: number,
        offsetZ: number
    ): boolean {
        const halfWidth = relief.halfWidth + relief.outline.growth;
        const halfDepth = relief.halfDepth + relief.outline.growth;
        const { outerReach } = relief.outline;
        if (
            distanceOutsideOrientedBox(
                offsetX,
                offsetZ,
                relief.cosine,
                relief.sine,
                relief.halfWidth + outerReach + margin,
                relief.halfDepth + outerReach + margin
            ) > 0
        )
            return false;

        return (
            halfWidth <= margin ||
            halfDepth <= margin ||
            distanceOutsideOrientedBox(
                offsetX,
                offsetZ,
                relief.cosine,
                relief.sine,
                halfWidth - margin,
                halfDepth - margin
            ) > 0
        );
    }

    private *sampleHeightField(heightField: TerrainHeightField): Generator<void> {
        const sample = createTerrainSample();
        const slopeReach = TERRAIN.macroSlopeGrainWavelengths / TERRAIN_DETAIL.grainNoiseScale / 2;
        const slopeSpan = 2 * slopeReach;
        const { fields, pointsPerSide, cellSize, originX, originZ } = this;

        for (let row = 0; row < pointsPerSide; row += 1) {
            const localZ = originZ + row * cellSize;
            const rowStart = row * pointsPerSide;

            for (let column = 0; column < pointsPerSide; column += 1) {
                const index = rowStart + column;
                const localX = originX + column * cellSize;
                heightField.sampleInto(localX, localZ, sample);

                fields.elevation[index] = sample.elevation;
                fields.carveStrength[index] = sample.carveStrength;
                fields.trailDistance[index] = sample.trailDistance;
                fields.corridorFlag[index] = sample.isCorridor ? 1 : 0;
                fields.nestingDepth[index] = Math.min(sample.nestingDepth, 255);
                fields.footprintDistance[index] = sample.footprintDistance;
                fields.waterDepth[index] = sample.waterDepth;
                fields.pitDepth[index] = sample.pitDepth;

                const riseAcross =
                    heightField.elevationAt(localX + slopeReach, localZ) -
                    heightField.elevationAt(localX - slopeReach, localZ);
                const riseAlong =
                    heightField.elevationAt(localX, localZ + slopeReach) -
                    heightField.elevationAt(localX, localZ - slopeReach);

                fields.steepness[index] =
                    Math.sqrt(riseAcross * riseAcross + riseAlong * riseAlong) / slopeSpan;
            }

            yield;
        }
    }

    private *refineAroundStamps(heightField: TerrainHeightField): Generator<void> {
        const { cellSize } = this;
        const stamps = heightField.preparedStamps.filter(
            (relief) => relief.faceWidth < cellSize * 2
        );
        const factor = this.refinementFactor(stamps, heightField.edgeOpenings.length > 0);
        if (factor === 1) return;

        const slotOfCell = new Int32Array(this.cellsPerSide * this.cellsPerSide).fill(-1);
        const cells = yield* this.claimRefinedCells(heightField, stamps, slotOfCell);
        if (cells.length > 0)
            this.refinementData = yield* this.sampleRefinedCells(
                heightField,
                factor,
                slotOfCell,
                cells
            );
    }

    private refinementFactor(stamps: readonly IPreparedStamp[], hasOpenings: boolean): number {
        if (stamps.length === 0 && !hasOpenings) return 1;
        const { maximumFactor, faceQuads, cellMetres } = TERRAIN.stampRefinement;
        const tierFactor = Math.min(
            Math.ceil(this.cellSize / metresToUnits(cellMetres[this.lookTier])),
            maximumFactor
        );
        if (hasOpenings) return tierFactor;
        const narrowestFace = Math.min(...stamps.map(({ faceWidth }) => faceWidth));
        return Math.min(Math.ceil((this.cellSize * faceQuads) / narrowestFace), tierFactor);
    }

    private *claimRefinedCells(
        { edgeOpenings }: TerrainHeightField,
        stamps: readonly IPreparedStamp[],
        slotOfCell: Int32Array
    ): Generator<void, number[]> {
        const { cellsPerSide, cellSize, originX, originZ } = this;
        const reach = cellSize * TERRAIN.stampRefinement.marginCells;
        const refinedCells: number[] = [];
        const rejectedCells: number[] = [];
        const noGround = -2;
        const claimCells = (
            centerX: number,
            centerZ: number,
            extentX: number,
            extentZ: number,
            isInBand: (x: number, z: number) => boolean
        ): void => {
            const firstColumn = Math.max(0, Math.floor((centerX - extentX - originX) / cellSize));
            const lastColumn = Math.min(
                cellsPerSide - 1,
                Math.ceil((centerX + extentX - originX) / cellSize)
            );
            const firstRow = Math.max(0, Math.floor((centerZ - extentZ - originZ) / cellSize));
            const lastRow = Math.min(
                cellsPerSide - 1,
                Math.ceil((centerZ + extentZ - originZ) / cellSize)
            );
            for (let row = firstRow; row <= lastRow; row += 1)
                for (let column = firstColumn; column <= lastColumn; column += 1) {
                    const cell = row * cellsPerSide + column;
                    if (slotOfCell[cell] !== -1) continue;
                    const x = originX + (column + 0.5) * cellSize;
                    const z = originZ + (row + 0.5) * cellSize;
                    if (!isInBand(x, z)) continue;
                    const hasGround = this.hasClearGround(row, column);
                    slotOfCell[cell] = hasGround ? refinedCells.length : noGround;
                    (hasGround ? refinedCells : rejectedCells).push(cell);
                }
        };
        for (const relief of stamps) {
            const { centerX, centerZ, extentX, extentZ, faceWidth } = relief;
            const margin = faceWidth + reach;
            claimCells(centerX, centerZ, extentX + margin, extentZ + margin, (x, z) =>
                LandMap.isInStampBand(relief, margin, x - centerX, z - centerZ)
            );
            yield;
        }
        for (const opening of edgeOpenings) {
            const { centerX, centerZ } = opening.frame;
            claimCells(centerX, centerZ, opening.extentX, opening.extentZ, (x, z) =>
                opening.isNearLip(x, z, reach)
            );
            yield;
        }
        for (const cell of rejectedCells) slotOfCell[cell] = -1;
        return refinedCells;
    }

    private hasClearGround(row: number, column: number): boolean {
        const { clearanceCells } = TERRAIN.stampRefinement;
        const { cellsPerSide, pointsPerSide } = this;
        if (
            Math.min(row, column) < clearanceCells ||
            Math.max(row, column) + clearanceCells >= cellsPerSide
        )
            return false;
        const across = clearanceCells * 2 + 2;
        const firstPoint = (row - clearanceCells) * pointsPerSide + column - clearanceCells;
        for (let down = 0; down < across; down += 1)
            for (let along = 0; along < across; along += 1)
                if (!this.hasGroundAtPoint(firstPoint + down * pointsPerSide + along)) return false;
        return true;
    }

    private *sampleRefinedCells(
        heightField: TerrainHeightField,
        factor: number,
        slotOfCell: Int32Array,
        cells: readonly number[]
    ): Generator<void, IRefinement> {
        const { cellsPerSide, pointsPerSide, cellSize, originX, originZ } = this;
        const { elevation, pitDepth } = this.fields;
        const verticesPerSide = factor + 1;
        const verticesPerCell = verticesPerSide * verticesPerSide;
        const quadsPerCell = factor * factor;
        const heights = new Float32Array(cells.length * verticesPerCell);
        const pitDepths = new Float32Array(heights.length);
        const flips = new Uint8Array(cells.length * quadsPerCell);
        const sample = createTerrainSample();
        for (let slot = 0; slot < cells.length; slot += 1) {
            const cell = cells[slot];
            const column = cell % cellsPerSide;
            const row = (cell - column) / cellsPerSide;
            const nearLeft = row * pointsPerSide + column;
            for (let down = 0; down <= factor; down += 1) {
                const downRatio = down / factor;
                const rowStep = Number(down === factor) - Number(down === 0);
                for (let across = 0; across <= factor; across += 1) {
                    const target = slot * verticesPerCell + down * verticesPerSide + across;
                    const acrossRatio = across / factor;
                    const columnStep = Number(across === factor) - Number(across === 0);
                    const isEdge = rowStep !== 0 || columnStep !== 0;
                    const isCorner = rowStep !== 0 && columnStep !== 0;
                    const neighborSlot = isEdge
                        ? slotOfCell[cell + rowStep * cellsPerSide + columnStep]
                        : -1;
                    if (isCorner || (isEdge && neighborSlot < 0)) {
                        const isSideEdge = columnStep !== 0;
                        const start =
                            nearLeft +
                            (columnStep > 0 ? 1 : 0) +
                            (!isSideEdge && rowStep > 0 ? pointsPerSide : 0);
                        const end = start + (isSideEdge ? pointsPerSide : 1);
                        const along = isSideEdge ? downRatio : acrossRatio;
                        heights[target] = lerp(elevation[start], elevation[end], along);
                        pitDepths[target] = lerp(pitDepth[start], pitDepth[end], along);
                        continue;
                    }
                    if (neighborSlot >= 0 && neighborSlot < slot) {
                        const source =
                            neighborSlot * verticesPerCell +
                            (down - rowStep * factor) * verticesPerSide +
                            (across - columnStep * factor);
                        heights[target] = heights[source];
                        pitDepths[target] = pitDepths[source];
                        continue;
                    }
                    heightField.sampleInto(
                        originX + (column + acrossRatio) * cellSize,
                        originZ + (row + downRatio) * cellSize,
                        sample
                    );
                    heights[target] = sample.elevation;
                    pitDepths[target] = sample.pitDepth;
                }
            }
            for (let down = 0; down < factor; down += 1)
                for (let across = 0; across < factor; across += 1) {
                    const nearLeftVertex = slot * verticesPerCell + down * verticesPerSide + across;
                    const farLeftVertex = nearLeftVertex + verticesPerSide;
                    const mainSpread = Math.abs(
                        heights[nearLeftVertex] - heights[farLeftVertex + 1]
                    );
                    const otherSpread = Math.abs(
                        heights[nearLeftVertex + 1] - heights[farLeftVertex]
                    );
                    flips[slot * quadsPerCell + down * factor + across] = Number(
                        mainSpread < otherSpread
                    );
                }
            yield;
        }
        return { factor, slotOfCell, cells: Int32Array.from(cells), heights, pitDepths, flips };
    }
}

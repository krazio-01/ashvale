import { createTerrainSample } from "@/world/terrain/TerrainGeneration";
import type { TerrainHeightField, IPreparedStamp } from "@/world/terrain/TerrainGeneration";
import { distanceOutsideOrientedBox } from "@/lib/groundBoxes";
import { TERRAIN, TERRAIN_DETAIL, metresToUnits } from "@/constants/world";
import { lerp } from "@/lib/helpers";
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
        const { maximumFactor, marginCells, clearanceCells, faceQuads, cellMetres } =
            TERRAIN.stampRefinement;
        const { cellsPerSide, pointsPerSide, cellSize, originX, originZ } = this;
        const drawnFace = cellSize * 2;
        const stamps = heightField.preparedStamps.filter((relief) => relief.faceWidth < drawnFace);
        const { edgeOpenings } = heightField;
        if (stamps.length === 0 && edgeOpenings.length === 0) return;
        const tierFactor = Math.min(
            Math.ceil(cellSize / metresToUnits(cellMetres[heightField.lookTier])),
            maximumFactor
        );
        const narrowestFace = stamps.reduce(
            (narrowest, relief) => Math.min(narrowest, relief.faceWidth),
            Infinity
        );
        const factor =
            edgeOpenings.length > 0
                ? tierFactor
                : Math.min(Math.ceil((cellSize * faceQuads) / narrowestFace), tierFactor);
        if (factor === 1) return;

        const hasClearGround = (row: number, column: number): boolean => {
            if (
                row < clearanceCells ||
                column < clearanceCells ||
                row + clearanceCells >= cellsPerSide ||
                column + clearanceCells >= cellsPerSide
            )
                return false;
            for (
                let pointRow = row - clearanceCells;
                pointRow <= row + clearanceCells + 1;
                pointRow += 1
            )
                for (
                    let pointColumn = column - clearanceCells;
                    pointColumn <= column + clearanceCells + 1;
                    pointColumn += 1
                )
                    if (!this.hasGroundAtPoint(pointRow * pointsPerSide + pointColumn))
                        return false;

            return true;
        };
        const slotOfCell = new Int32Array(cellsPerSide * cellsPerSide).fill(-1);
        const refinedCells: number[] = [];
        const rejectedCells: number[] = [];
        const noGround = -2;
        const claimCells = (
            centerX: number,
            centerZ: number,
            extentX: number,
            extentZ: number,
            margin: number,
            isInBand: (x: number, z: number) => boolean
        ): void => {
            const firstColumn = Math.max(
                0,
                Math.floor((centerX - extentX - margin - originX) / cellSize)
            );
            const lastColumn = Math.min(
                cellsPerSide - 1,
                Math.ceil((centerX + extentX + margin - originX) / cellSize)
            );
            const firstRow = Math.max(
                0,
                Math.floor((centerZ - extentZ - margin - originZ) / cellSize)
            );
            const lastRow = Math.min(
                cellsPerSide - 1,
                Math.ceil((centerZ + extentZ + margin - originZ) / cellSize)
            );
            for (let row = firstRow; row <= lastRow; row += 1)
                for (let column = firstColumn; column <= lastColumn; column += 1) {
                    const cell = row * cellsPerSide + column;
                    if (
                        slotOfCell[cell] !== -1 ||
                        !isInBand(
                            originX + (column + 0.5) * cellSize,
                            originZ + (row + 0.5) * cellSize
                        )
                    )
                        continue;
                    if (!hasClearGround(row, column)) {
                        slotOfCell[cell] = noGround;
                        rejectedCells.push(cell);
                        continue;
                    }
                    slotOfCell[cell] = refinedCells.length;
                    refinedCells.push(cell);
                }
        };
        for (const relief of stamps) {
            const margin = relief.faceWidth + cellSize * marginCells;
            claimCells(
                relief.centerX,
                relief.centerZ,
                relief.extentX,
                relief.extentZ,
                margin,
                (x, z) =>
                    LandMap.isInStampBand(relief, margin, x - relief.centerX, z - relief.centerZ)
            );
            yield;
        }
        for (const opening of edgeOpenings) {
            const outside = cellSize * marginCells;
            claimCells(
                opening.frame.centerX,
                opening.frame.centerZ,
                opening.extentX,
                opening.extentZ,
                0,
                (x, z) => opening.isNearLip(x, z, outside)
            );
            yield;
        }
        if (refinedCells.length === 0) return;
        for (const cell of rejectedCells) slotOfCell[cell] = -1;

        const verticesPerSide = factor + 1;
        const verticesPerCell = verticesPerSide * verticesPerSide;
        const heights = new Float32Array(refinedCells.length * verticesPerCell);
        const pitDepths = new Float32Array(heights.length);
        const quadsPerCell = factor * factor;
        const flips = new Uint8Array(refinedCells.length * quadsPerCell);
        const { elevation, pitDepth } = this.fields;
        const sample = createTerrainSample();
        for (let slot = 0; slot < refinedCells.length; slot += 1) {
            const cell = refinedCells[slot];
            const column = cell % cellsPerSide;
            const row = (cell - column) / cellsPerSide;
            const nearLeft = row * pointsPerSide + column;
            const isLeftOpen = slotOfCell[cell - 1] < 0;
            const isRightOpen = slotOfCell[cell + 1] < 0;
            const isNearOpen = slotOfCell[cell - cellsPerSide] < 0;
            const isFarOpen = slotOfCell[cell + cellsPerSide] < 0;
            for (let down = 0; down <= factor; down += 1)
                for (let across = 0; across <= factor; across += 1) {
                    const target = slot * verticesPerCell + down * verticesPerSide + across;
                    const acrossRatio = across / factor;
                    const downRatio = down / factor;
                    const isOpenEdge =
                        (across === 0 && isLeftOpen) ||
                        (across === factor && isRightOpen) ||
                        (down === 0 && isNearOpen) ||
                        (down === factor && isFarOpen);
                    const isCorner =
                        (across === 0 || across === factor) && (down === 0 || down === factor);
                    if (isCorner || isOpenEdge) {
                        const isSideEdge = across === 0 || across === factor;
                        const start =
                            nearLeft +
                            (across === factor ? 1 : 0) +
                            (!isSideEdge && down === factor ? pointsPerSide : 0);
                        const end = start + (isSideEdge ? pointsPerSide : 1);
                        const along = isSideEdge ? downRatio : acrossRatio;
                        heights[target] = lerp(elevation[start], elevation[end], along);
                        pitDepths[target] = lerp(pitDepth[start], pitDepth[end], along);
                        continue;
                    }
                    const sharedNeighbor =
                        across === 0
                            ? cell - 1
                            : across === factor
                              ? cell + 1
                              : down === 0
                                ? cell - cellsPerSide
                                : down === factor
                                  ? cell + cellsPerSide
                                  : -1;
                    const sharedSlot = sharedNeighbor < 0 ? -1 : slotOfCell[sharedNeighbor];
                    if (sharedSlot >= 0 && sharedSlot < slot) {
                        const source =
                            sharedSlot * verticesPerCell +
                            (sharedNeighbor === cell - cellsPerSide
                                ? factor
                                : sharedNeighbor === cell + cellsPerSide
                                  ? 0
                                  : down) *
                                verticesPerSide +
                            (sharedNeighbor === cell - 1
                                ? factor
                                : sharedNeighbor === cell + 1
                                  ? 0
                                  : across);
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
            for (let down = 0; down < factor; down += 1)
                for (let across = 0; across < factor; across += 1) {
                    const nearLeftVertex = slot * verticesPerCell + down * verticesPerSide + across;
                    const farLeftVertex = nearLeftVertex + verticesPerSide;
                    flips[slot * quadsPerCell + down * factor + across] =
                        Math.abs(heights[nearLeftVertex] - heights[farLeftVertex + 1]) <
                        Math.abs(heights[nearLeftVertex + 1] - heights[farLeftVertex])
                            ? 1
                            : 0;
                }
            yield;
        }
        this.refinementData = {
            factor,
            slotOfCell,
            cells: Int32Array.from(refinedCells),
            heights,
            pitDepths,
            flips,
        };
    }
}

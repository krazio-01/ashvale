import {
    ClampToEdgeWrapping,
    DataTexture,
    DataUtils,
    HalfFloatType,
    LinearFilter,
    RGBAFormat,
    UnsignedByteType,
} from "three";
import {
    SURFACE_KIND_NAMES,
    TERRAIN,
    TERRAIN_DETAIL,
    TRAIL,
    WATER_CHANNEL,
    metresToUnits,
} from "@/constants/world";
import { GROUND_COVER, ROCK_EMBED, SCENE_LAYOUT, SURFACE_FIELD } from "@/constants/placement";
import { ENEMY_PLACEMENT } from "@/constants/enemies";
import { distanceOutsideOrientedBox } from "@/lib/groundBoxes";
import { clamp, grownArray, lerp, smoothstep, yawFromDirection } from "@/lib/helpers";
import { FractalNoise } from "@/lib/noise";
import {
    createTerrainSample,
    type IPit,
    type IPreparedStamp,
    type TerrainHeightField,
} from "@/world/terrain/TerrainGeneration";
import type { IRegionBox, OccupantKind, SurfaceKind } from "@/types/world";
import type { CoverAffinity, CoverCue, IThemeBorder, IThemeZones, ZoneField } from "@/types/themes";
import type { TerrainBorder } from "@/world/terrain/TerrainBorder";
import { Occupancy } from "@/world/terrain/Occupancy";

const EMBED_READS = {
    indices: new Int32Array(0),
    targets: new Float64Array(0),
    nearest: new Float64Array(0),
    count: 0,
};

type TerrainField = keyof ITerrainFields;

export type SmoothTerrainField = {
    [Field in TerrainField]: ITerrainFields[Field] extends Float32Array ? Field : never;
}[TerrainField];

interface ITerrainFields {
    elevation: Float32Array;
    steepness: Float32Array;
    carveStrength: Float32Array;
    trailDistance: Float32Array;
    corridorFlag: Uint8Array;
    nestingDepth: Uint8Array;
    footprintDistance: Float32Array;
    waterDepth: Float32Array;
    pitDepth: Float32Array;
    cliffGradientX: Float32Array;
    cliffGradientZ: Float32Array;
    forest: Float32Array;
    clearing: Float32Array;
    wetness: Float32Array;
    familyBand: Float32Array;
    surface: Float32Array;
    surfaceKind: Uint8Array;
}

interface IInterpolationWeights {
    acrossRatio: number;
    downRatio: number;
    nearLeftIndex: number;
    farLeftIndex: number;
    cellIndex: number;
}

export interface IRefinement {
    readonly factor: number;
    readonly slotOfCell: Int32Array;
    readonly cells: Int32Array;
    readonly heights: Float32Array;
    readonly pitDepths: Float32Array;
    readonly flips: Uint8Array;
}

export interface IWallRunEdge {
    readonly stamp: IPreparedStamp;
    readonly alongMin: number;
    readonly alongMax: number;
    readonly points: readonly number[];
}

export interface IGridSample {
    elevation: number;
    trailDistance: number;
    steepness: number;
    footprintDistance: number;
    waterDepth: number;
}

export class LandMap {
    private static readonly FOREST_NOISE_OCTAVES = 3;

    private static readonly FOREST_NOISE_GAIN = 0.5;

    private static readonly COVER_CHANNELS: readonly CoverCue[] = ["forest", "clearing", "wetness"];

    private static readonly ROCK_SURFACE = SURFACE_KIND_NAMES.indexOf("rock");

    static cellSizeFor(outerRadius: number): number {
        const span = outerRadius * 2;
        return (
            span /
            clamp(
                Math.round(span / TERRAIN.targetCellSize),
                TERRAIN.minimumResolution,
                TERRAIN.maximumResolution
            )
        );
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

    readonly span: number;
    readonly originX: number;
    readonly originZ: number;
    readonly cellSize: number;
    readonly pointsPerSide: number;
    readonly cellsPerSide: number;
    readonly occupancy: Occupancy;
    readonly border: IThemeBorder;
    readonly terrainBorder: TerrainBorder;
    readonly outerReach: number;
    readonly growthStopBand: readonly [number, number];
    readonly pits: readonly IPit[];
    readonly wallRunEdges: readonly IWallRunEdge[];

    private readonly undersideKeyStride: number;
    private readonly firstUndersideColumn: number;
    private readonly firstUndersideRow: number;
    private readonly fields: ITerrainFields;
    private readonly interpolationWeights: IInterpolationWeights = {
        acrossRatio: 0,
        downRatio: 0,
        nearLeftIndex: 0,
        farLeftIndex: 0,
        cellIndex: 0,
    };
    private areCliffGradientsStale = false;
    private refinementData: IRefinement | null = null;
    private fixedPointFlags: Uint8Array | null = null;

    private constructor(heightField: TerrainHeightField, outerRadius: number) {
        this.border = heightField.border;
        this.pits = heightField.pits;
        this.terrainBorder = heightField.terrainBorder;
        this.outerReach = heightField.outerReach;
        this.growthStopBand = [
            heightField.border.flatReach - GROUND_COVER.worldEdgeFadeWidth,
            heightField.border.flatReach,
        ];
        this.occupancy = new Occupancy(outerRadius, TERRAIN.occupancyCellSize);
        this.span = outerRadius * 2;
        this.originX = -outerRadius;
        this.originZ = -outerRadius;
        this.cellSize = LandMap.cellSizeFor(outerRadius);
        const edgeSpacing = this.cellSize / 2;
        this.wallRunEdges = LandMap.traceWallRunEdges(
            heightField.preparedStamps.filter((stamp) => stamp.faceSide !== 0),
            edgeSpacing
        );
        const clearanceStep = Math.max(1, Math.round(TERRAIN.wallRunClearance / edgeSpacing)) * 2;
        for (const { points } of this.wallRunEdges)
            for (let point = 0; point < points.length - 2; point += clearanceStep) {
                const next = Math.min(point + clearanceStep, points.length - 2);
                this.occupancy.reserveLane(
                    "runLane",
                    points[point],
                    points[point + 1],
                    points[next],
                    points[next + 1],
                    TERRAIN.wallRunClearance
                );
            }
        this.cellsPerSide = Math.round(this.span / this.cellSize);
        this.pointsPerSide = this.cellsPerSide + 1;
        const undersideCellsAcross = this.cellsPerSide * ROCK_EMBED.undersideSubdivisions;
        this.undersideKeyStride = undersideCellsAcross * 3 + 1;
        this.firstUndersideColumn =
            Math.floor(this.originX / this.undersideCellSize) - undersideCellsAcross;
        this.firstUndersideRow =
            Math.floor(this.originZ / this.undersideCellSize) - undersideCellsAcross;

        const pointCount = this.pointsPerSide * this.pointsPerSide;
        this.fields = {
            elevation: new Float32Array(pointCount),
            steepness: new Float32Array(pointCount),
            carveStrength: new Float32Array(pointCount),
            trailDistance: new Float32Array(pointCount),
            corridorFlag: new Uint8Array(pointCount),
            nestingDepth: new Uint8Array(pointCount),
            footprintDistance: new Float32Array(pointCount),
            waterDepth: new Float32Array(pointCount),
            pitDepth: new Float32Array(pointCount),
            cliffGradientX: new Float32Array(pointCount),
            cliffGradientZ: new Float32Array(pointCount),
            forest: new Float32Array(pointCount),
            clearing: new Float32Array(pointCount),
            wetness: new Float32Array(pointCount),
            familyBand: new Float32Array(pointCount),
            surface: new Float32Array(pointCount),
            surfaceKind: new Uint8Array(pointCount),
        };
    }

    static *build(heightField: TerrainHeightField, outerRadius: number): Generator<void, LandMap> {
        const landMap = new LandMap(heightField, outerRadius);
        yield* landMap.sampleHeightField(heightField);
        landMap.measureCliffGradients();
        yield* landMap.refineAroundStamps(heightField);
        return landMap;
    }

    private static traceWallRunEdges(
        stamps: readonly IPreparedStamp[],
        spacing: number
    ): IWallRunEdge[] {
        const edges: IWallRunEdge[] = [];
        for (const stamp of stamps) {
            const { outline, centerX, centerZ, cosine, sine, faceSide, faceWidth } = stamp;
            const steps = Math.ceil((stamp.halfDepth + outline.outerReach) / spacing);
            const acrossAt = Array.from({ length: steps * 2 + 1 }, (_, index) =>
                outline.edgeAcrossAt((index - steps) * spacing, faceSide, faceWidth / 2)
            );
            const isLinked = (from: number, to: number): boolean => {
                const fromAcross = acrossAt[from];
                const toAcross = acrossAt[to];
                return (
                    fromAcross !== null &&
                    toAcross !== null &&
                    Math.abs(toAcross - fromAcross) <= spacing * TERRAIN.wallRunEdgeSlope
                );
            };
            if (acrossAt[steps] === null) continue;
            let first = steps;
            let last = steps;
            while (first > 0 && isLinked(first - 1, first)) first -= 1;
            while (last < acrossAt.length - 1 && isLinked(last, last + 1)) last += 1;
            if (first === last) continue;

            const points: number[] = [];
            for (let index = first; index <= last; index += 1) {
                const across = acrossAt[index] ?? 0;
                const along = (index - steps) * spacing;
                points.push(
                    centerX + across * cosine + along * sine,
                    centerZ - across * sine + along * cosine
                );
            }
            edges.push({
                stamp,
                alongMin: (first - steps) * spacing,
                alongMax: (last - steps) * spacing,
                points,
            });
        }
        return edges;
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

    private static triangleHeight(
        nearLeft: number,
        nearRight: number,
        farLeft: number,
        farRight: number,
        acrossRatio: number,
        downRatio: number,
        isFlipped: boolean
    ): number {
        if (isFlipped)
            return acrossRatio <= downRatio
                ? nearLeft + (farLeft - nearLeft) * downRatio + (farRight - farLeft) * acrossRatio
                : nearLeft +
                      (nearRight - nearLeft) * acrossRatio +
                      (farRight - nearRight) * downRatio;

        if (acrossRatio + downRatio <= 1)
            return (
                nearLeft + (nearRight - nearLeft) * acrossRatio + (farLeft - nearLeft) * downRatio
            );

        return (
            farRight +
            (farLeft - farRight) * (1 - acrossRatio) +
            (nearRight - farRight) * (1 - downRatio)
        );
    }

    private *sampleHeightField(heightField: TerrainHeightField): Generator<void> {
        const sample = createTerrainSample();
        const slopeReach = TERRAIN.macroSlopeGrainWavelengths / TERRAIN_DETAIL.grainNoiseScale / 2;

        for (let row = 0; row < this.pointsPerSide; row += 1) {
            const localZ = this.originZ + row * this.cellSize;

            for (let column = 0; column < this.pointsPerSide; column += 1) {
                const index = row * this.pointsPerSide + column;
                const localX = this.originX + column * this.cellSize;
                heightField.sampleInto(localX, localZ, sample);

                this.fields.elevation[index] = sample.elevation;
                this.fields.carveStrength[index] = sample.carveStrength;
                this.fields.trailDistance[index] = sample.trailDistance;
                this.fields.corridorFlag[index] = sample.isCorridor ? 1 : 0;
                this.fields.nestingDepth[index] = Math.min(sample.nestingDepth, 255);
                this.fields.footprintDistance[index] = sample.footprintDistance;
                this.fields.waterDepth[index] = sample.waterDepth;
                this.fields.pitDepth[index] = sample.pitDepth;

                const riseAcross =
                    heightField.elevationAt(localX + slopeReach, localZ) -
                    heightField.elevationAt(localX - slopeReach, localZ);
                const riseAlong =
                    heightField.elevationAt(localX, localZ + slopeReach) -
                    heightField.elevationAt(localX, localZ - slopeReach);

                this.fields.steepness[index] =
                    Math.sqrt(riseAcross * riseAcross + riseAlong * riseAlong) / (2 * slopeReach);
            }

            yield;
        }
    }

    fieldsAt(
        fields: readonly SmoothTerrainField[],
        localX: number,
        localZ: number,
        values: Float32Array
    ): void {
        const weights = this.computeInterpolationWeights(localX, localZ);
        for (let index = 0; index < fields.length; index += 1)
            values[index] = this.interpolateWithWeights(this.fields[fields[index]], weights);
    }

    get refinement(): IRefinement | null {
        return this.refinementData;
    }

    private *refineAroundStamps(heightField: TerrainHeightField): Generator<void> {
        const { maximumFactor, marginCells, clearanceCells, faceQuads, cellMetres } =
            TERRAIN.stampRefinement;
        const drawnFace = this.cellSize * 2;
        const stamps = heightField.preparedStamps.filter((relief) => relief.faceWidth < drawnFace);
        const { edgeOpenings } = heightField;
        if (stamps.length === 0 && edgeOpenings.length === 0) return;
        const tierFactor = Math.min(
            Math.ceil(this.cellSize / metresToUnits(cellMetres[heightField.lookTier])),
            maximumFactor
        );
        const narrowestFace = stamps.reduce(
            (narrowest, relief) => Math.min(narrowest, relief.faceWidth),
            Infinity
        );
        const factor =
            edgeOpenings.length > 0
                ? tierFactor
                : Math.min(Math.ceil((this.cellSize * faceQuads) / narrowestFace), tierFactor);
        if (factor === 1) return;

        const { cellsPerSide, pointsPerSide } = this;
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
                Math.floor((centerX - extentX - margin - this.originX) / this.cellSize)
            );
            const lastColumn = Math.min(
                cellsPerSide - 1,
                Math.ceil((centerX + extentX + margin - this.originX) / this.cellSize)
            );
            const firstRow = Math.max(
                0,
                Math.floor((centerZ - extentZ - margin - this.originZ) / this.cellSize)
            );
            const lastRow = Math.min(
                cellsPerSide - 1,
                Math.ceil((centerZ + extentZ + margin - this.originZ) / this.cellSize)
            );
            for (let row = firstRow; row <= lastRow; row += 1)
                for (let column = firstColumn; column <= lastColumn; column += 1) {
                    const cell = row * cellsPerSide + column;
                    if (
                        slotOfCell[cell] >= 0 ||
                        !isInBand(
                            this.originX + (column + 0.5) * this.cellSize,
                            this.originZ + (row + 0.5) * this.cellSize
                        ) ||
                        !hasClearGround(row, column)
                    )
                        continue;
                    slotOfCell[cell] = refinedCells.length;
                    refinedCells.push(cell);
                }
        };
        for (const relief of stamps) {
            const margin = relief.faceWidth + this.cellSize * marginCells;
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
            const outside = this.cellSize * marginCells;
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
            const nearLeft = row * this.pointsPerSide + column;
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
                            (!isSideEdge && down === factor ? this.pointsPerSide : 0);
                        const end = start + (isSideEdge ? this.pointsPerSide : 1);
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
                        this.originX + (column + acrossRatio) * this.cellSize,
                        this.originZ + (row + downRatio) * this.cellSize,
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
        this.fixedPointFlags = null;
        this.refinementData = {
            factor,
            slotOfCell,
            cells: Int32Array.from(refinedCells),
            heights,
            pitDepths,
            flips,
        };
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

    surfaceElevationAt(localX: number, localZ: number): number {
        return this.sampleTriangleSurface(this.computeInterpolationWeights(localX, localZ));
    }

    hasSightLine(
        fromX: number,
        fromZ: number,
        fromElevation: number,
        toX: number,
        toZ: number,
        toElevation: number,
        solidTops: Float32Array
    ): boolean {
        const slope = (toElevation - fromElevation) / Math.hypot(toX - fromX, toZ - fromZ);
        return !(
            this.steepestRise(fromX, fromZ, fromElevation, toX, toZ, solidTops, slope) > slope
        );
    }

    steepestRise(
        fromX: number,
        fromZ: number,
        fromElevation: number,
        toX: number,
        toZ: number,
        solidTops: Float32Array,
        stopAbove = Infinity
    ): number {
        const spanX = toX - fromX;
        const spanZ = toZ - fromZ;
        const span = Math.hypot(spanX, spanZ);
        const steps = Math.ceil(span / this.cellSize);
        let steepest = -Infinity;
        for (let step = 1; step < steps; step += 1) {
            const along = step / steps;
            const x = fromX + spanX * along;
            const z = fromZ + spanZ * along;
            const point =
                Math.round((z - this.originZ) / this.cellSize) * this.pointsPerSide +
                Math.round((x - this.originX) / this.cellSize);
            const rise =
                (Math.max(this.surfaceElevationAt(x, z), solidTops[point]) - fromElevation) /
                (span * along);
            if (rise <= steepest) continue;
            steepest = rise;
            if (steepest > stopAbove) return steepest;
        }
        return steepest;
    }

    steepnessAt(localX: number, localZ: number): number {
        return this.interpolate(this.fields.steepness, localX, localZ);
    }

    isEnemySpotOpen(localX: number, localZ: number, occupant: OccupantKind = "enemy"): boolean {
        return (
            !(this.steepnessAt(localX, localZ) > ENEMY_PLACEMENT.maximumSteepness) &&
            this.occupancy.isClear(localX, localZ, ENEMY_PLACEMENT.propClearanceRadius, occupant)
        );
    }

    waterDepthAt(localX: number, localZ: number): number {
        return this.interpolate(this.fields.waterDepth, localX, localZ);
    }

    walkableElevations(maximumWadeDepth: number, maximumSlope: number): Float32Array {
        const { elevation, waterDepth, pitDepth, steepness } = this.fields;
        const heights = new Float32Array(elevation.length);
        for (let index = 0; index < heights.length; index += 1)
            heights[index] =
                this.isWalkablePoint(index) &&
                waterDepth[index] <= maximumWadeDepth &&
                pitDepth[index] <= 0 &&
                steepness[index] <= maximumSlope
                    ? elevation[index]
                    : NaN;
        return heights;
    }

    pitDepthAt(localX: number, localZ: number): number {
        return this.interpolate(this.fields.pitDepth, localX, localZ);
    }

    cliffAt(localX: number, localZ: number): number {
        this.refreshCliffGradients();
        const weights = this.computeInterpolationWeights(localX, localZ);
        return Math.hypot(
            this.interpolateWithWeights(this.fields.cliffGradientX, weights),
            this.interpolateWithWeights(this.fields.cliffGradientZ, weights)
        );
    }

    cliffFacingAt(localX: number, localZ: number): number {
        this.refreshCliffGradients();
        const weights = this.computeInterpolationWeights(localX, localZ);
        return yawFromDirection(
            -this.interpolateWithWeights(this.fields.cliffGradientX, weights),
            -this.interpolateWithWeights(this.fields.cliffGradientZ, weights)
        );
    }

    sampleAt(localX: number, localZ: number, sample: IGridSample): IGridSample {
        const weights = this.computeInterpolationWeights(localX, localZ);

        sample.elevation = this.sampleTriangleSurface(weights);
        sample.trailDistance = this.interpolateWithWeights(this.fields.trailDistance, weights);
        sample.steepness = this.interpolateWithWeights(this.fields.steepness, weights);
        sample.footprintDistance = this.interpolateWithWeights(
            this.fields.footprintDistance,
            weights
        );
        sample.waterDepth = this.interpolateWithWeights(this.fields.waterDepth, weights);

        return sample;
    }

    describeZones(zones: IThemeZones, regionFloors: readonly IRegionBox[], seed: number): void {
        const { forest, clearing, wetness, familyBand, elevation, steepness, trailDistance } =
            this.fields;
        const side = this.pointsPerSide;
        const walkable = new Int32Array(elevation.length);
        let walkableCount = 0;
        for (let index = 0; index < elevation.length; index += 1)
            if (this.isWalkablePoint(index)) {
                walkable[walkableCount] = index;
                walkableCount += 1;
            }
        if (walkableCount === 0) return;

        this.measureWaterDistance(wetness);
        let lowest = Infinity;
        let highest = -Infinity;
        for (let slot = 0; slot < walkableCount; slot += 1) {
            lowest = Math.min(lowest, elevation[walkable[slot]]);
            highest = Math.max(highest, elevation[walkable[slot]]);
        }
        for (let index = 0; index < elevation.length; index += 1) {
            wetness[index] = 1 - smoothstep(0, zones.bankReach, wetness[index]);
            familyBand[index] =
                highest > lowest && Number.isFinite(elevation[index])
                    ? clamp((elevation[index] - lowest) / (highest - lowest), 0, 1)
                    : 0;
        }
        const noise = new FractalNoise(seed);
        const forestNoise = new Float32Array(elevation.length);
        for (let slot = 0; slot < walkableCount; slot += 1) {
            const index = walkable[slot];
            forestNoise[index] = noise.sample(
                (this.originX + (index % side) * this.cellSize) / zones.forestWavelength,
                (this.originZ + Math.floor(index / side) * this.cellSize) / zones.forestWavelength,
                LandMap.FOREST_NOISE_OCTAVES,
                LandMap.FOREST_NOISE_GAIN
            );
        }
        const ranked = walkable
            .subarray(0, walkableCount)
            .sort((first, second) => forestNoise[first] - forestNoise[second]);
        const forestStart = 1 - zones.forestShare;
        const [slopeFadeStart, slopeFadeEnd] = zones.slopeForestFade;
        const clearingFade = zones.clearingFadeWidth;
        const clearingBoxes = new Float64Array(regionFloors.length * 4);
        for (let floorIndex = 0; floorIndex < regionFloors.length; floorIndex += 1) {
            const floor = regionFloors[floorIndex];
            const box = floorIndex * 4;
            clearingBoxes[box] = floor.centerX;
            clearingBoxes[box + 1] = floor.centerZ;
            clearingBoxes[box + 2] = floor.halfWidth * zones.clearingRatio;
            clearingBoxes[box + 3] = floor.halfDepth * zones.clearingRatio;
        }

        for (let rank = 0; rank < walkableCount; rank += 1) {
            const index = ranked[rank];
            const localX = this.originX + (index % side) * this.cellSize;
            const localZ = this.originZ + Math.floor(index / side) * this.cellSize;
            let clearingStrength = 0;
            for (let box = 0; box < clearingBoxes.length; box += 4) {
                const outsideX = Math.max(
                    Math.abs(localX - clearingBoxes[box]) - clearingBoxes[box + 2],
                    0
                );
                const outsideZ = Math.max(
                    Math.abs(localZ - clearingBoxes[box + 1]) - clearingBoxes[box + 3],
                    0
                );
                if (outsideX >= clearingFade || outsideZ >= clearingFade) continue;
                clearingStrength = Math.max(
                    clearingStrength,
                    1 - smoothstep(0, clearingFade, Math.hypot(outsideX, outsideZ))
                );
                if (clearingStrength === 1) break;
            }
            const offTrail = smoothstep(
                TRAIL.halfWidth + zones.trailForestGap,
                TRAIL.distanceLimit,
                trailDistance[index]
            );
            const offSlope = 1 - smoothstep(slopeFadeStart, slopeFadeEnd, steepness[index]);
            const rankRatio = rank / walkableCount;

            clearing[index] = clearingStrength;
            forest[index] =
                smoothstep(
                    forestStart - zones.forestSoftness,
                    forestStart + zones.forestSoftness,
                    rankRatio
                ) *
                (1 - clearingStrength) *
                offTrail *
                offSlope;
        }
    }

    zoneAt(field: ZoneField, localX: number, localZ: number): number {
        return this.interpolate(this.fields[field], localX, localZ);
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
                    edge.sampleSigned(pointX / edgeWavelength, pointZ / edgeWavelength, 2, 0.5) *
                        radius *
                        edgeShare;
                trailDistance[index] = Math.min(
                    trailDistance[index],
                    Math.max(0, distance - radius + TRAIL.halfWidth)
                );
            }
        );
    }

    get undersideCellSize(): number {
        return this.cellSize / ROCK_EMBED.undersideSubdivisions;
    }

    undersideCellKey(column: number, row: number): number {
        return (
            (row - this.firstUndersideRow) * this.undersideKeyStride +
            column -
            this.firstUndersideColumn
        );
    }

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
        const reads = EMBED_READS;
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
                if (reads.count === reads.indices.length) growEmbedReads();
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
                LandMap.ROCK_SURFACE,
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
        for (let index = 0; index < values.length; index += 1) {
            if (values[index] < minimum || !this.hasGroundAtPoint(index)) continue;
            const pointX = this.originX + (index % this.pointsPerSide) * this.cellSize;
            const pointZ = this.originZ + Math.floor(index / this.pointsPerSide) * this.cellSize;
            const column = Math.min(
                Math.floor((pointX - this.originX) / tileSize),
                tilesPerSide - 1
            );
            const row = Math.min(Math.floor((pointZ - this.originZ) / tileSize), tilesPerSide - 1);
            marked[row * tilesPerSide + column] = 1;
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

    surfaceKindAtPoint(pointIndex: number): SurfaceKind | null {
        return this.fields.surface[pointIndex] > 0
            ? SURFACE_KIND_NAMES[this.fields.surfaceKind[pointIndex]]
            : null;
    }

    valueAtPoint(field: TerrainField, pointIndex: number): number {
        return this.fields[field][pointIndex];
    }

    hasGroundAtPoint(pointIndex: number): boolean {
        return (
            this.valueAtPoint("footprintDistance", pointIndex) <= this.outerReach &&
            Number.isFinite(this.valueAtPoint("elevation", pointIndex))
        );
    }

    createShaderTexture(): DataTexture {
        const channels = new Uint16Array(this.fields.elevation.length * 4);

        for (let index = 0; index < this.fields.elevation.length; index += 1) {
            const channelStart = index * 4;

            channels[channelStart] = DataUtils.toHalfFloat(this.fields.elevation[index]);
            channels[channelStart + 1] = DataUtils.toHalfFloat(this.fields.trailDistance[index]);
            channels[channelStart + 2] = DataUtils.toHalfFloat(this.fields.steepness[index]);
            channels[channelStart + 3] = DataUtils.toHalfFloat(
                LandMap.growthStopDistanceOf(
                    this.fields.footprintDistance[index],
                    this.fields.waterDepth[index],
                    this.growthStopBand
                )
            );
        }

        return LandMap.createFieldTexture(channels, this.pointsPerSide, HalfFloatType);
    }

    get fieldSpan(): number {
        return (this.pointsPerSide - 1) * this.cellSize;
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

        return LandMap.createFieldTexture(channels, side, UnsignedByteType);
    }

    affinityAt(affinity: CoverAffinity, localX: number, localZ: number): number {
        const weights = this.computeInterpolationWeights(localX, localZ);
        let density = 1;
        for (const cue of LandMap.COVER_CHANNELS) {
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

    forEachPointIn(
        minX: number,
        maxX: number,
        minZ: number,
        maxZ: number,
        visit: (index: number, pointX: number, pointZ: number) => boolean | void
    ): boolean {
        const last = this.pointsPerSide - 1;
        const lastColumn = clamp(Math.ceil((maxX - this.originX) / this.cellSize), 0, last);
        const lastRow = clamp(Math.ceil((maxZ - this.originZ) / this.cellSize), 0, last);
        for (
            let row = clamp(Math.floor((minZ - this.originZ) / this.cellSize), 0, last);
            row <= lastRow;
            row += 1
        )
            for (
                let column = clamp(Math.floor((minX - this.originX) / this.cellSize), 0, last);
                column <= lastColumn;
                column += 1
            )
                if (
                    visit(
                        row * this.pointsPerSide + column,
                        this.originX + column * this.cellSize,
                        this.originZ + row * this.cellSize
                    ) === true
                )
                    return true;
        return false;
    }

    private paintPoint(index: number, kindIndex: number, strength: number): void {
        const { surface, surfaceKind } = this.fields;
        if (strength <= surface[index]) return;
        surface[index] = strength;
        surfaceKind[index] = kindIndex;
    }

    private isWetPoint(index: number): boolean {
        return this.fields.waterDepth[index] > -WATER_CHANNEL.propBankMargin;
    }

    private refreshSteepness(indices: Int32Array, count: number): void {
        const { elevation, steepness } = this.fields;
        const last = this.pointsPerSide - 1;
        for (let read = 0; read < count; read += 1) {
            const index = indices[read];
            const column = index % this.pointsPerSide;
            const row = Math.floor(index / this.pointsPerSide);
            const leftColumn = Math.max(column - 1, 0);
            const rightColumn = Math.min(column + 1, last);
            const belowRow = Math.max(row - 1, 0);
            const aboveRow = Math.min(row + 1, last);
            const rowStart = row * this.pointsPerSide;
            steepness[index] = Math.max(
                steepness[index],
                Math.hypot(
                    (elevation[rowStart + rightColumn] - elevation[rowStart + leftColumn]) /
                        ((rightColumn - leftColumn) * this.cellSize),
                    (elevation[aboveRow * this.pointsPerSide + column] -
                        elevation[belowRow * this.pointsPerSide + column]) /
                        ((aboveRow - belowRow) * this.cellSize)
                )
            );
        }
        this.areCliffGradientsStale = true;
    }

    private refreshCliffGradients(): void {
        if (!this.areCliffGradientsStale) return;
        this.areCliffGradientsStale = false;
        this.measureCliffGradients();
    }

    private isWalkablePoint(index: number): boolean {
        return (
            this.fields.footprintDistance[index] <= this.border.flatReach &&
            Number.isFinite(this.fields.elevation[index])
        );
    }

    private measureWaterDistance(distances: Float32Array): void {
        const { waterDepth } = this.fields;
        const side = this.pointsPerSide;
        const straight = this.cellSize;
        const diagonal = this.cellSize * Math.SQRT2;
        let hasWater = false;
        for (let index = 0; index < distances.length; index += 1) {
            const wet = waterDepth[index] > 0;
            distances[index] = wet ? 0 : Infinity;
            if (wet) hasWater = true;
        }
        if (!hasWater) return;

        const relax = (index: number, neighbour: number, step: number): void => {
            const candidate = distances[neighbour] + step;
            if (candidate < distances[index]) distances[index] = candidate;
        };
        for (let row = 0; row < side; row += 1)
            for (let column = 0; column < side; column += 1) {
                const index = row * side + column;
                if (column > 0) relax(index, index - 1, straight);
                if (row > 0) relax(index, index - side, straight);
                if (row > 0 && column > 0) relax(index, index - side - 1, diagonal);
                if (row > 0 && column < side - 1) relax(index, index - side + 1, diagonal);
            }
        for (let row = side - 1; row >= 0; row -= 1)
            for (let column = side - 1; column >= 0; column -= 1) {
                const index = row * side + column;
                if (column < side - 1) relax(index, index + 1, straight);
                if (row < side - 1) relax(index, index + side, straight);
                if (row < side - 1 && column < side - 1) relax(index, index + side + 1, diagonal);
                if (row < side - 1 && column > 0) relax(index, index + side - 1, diagonal);
            }
    }

    private measureCliffGradients(): void {
        const { elevation, cliffGradientX, cliffGradientZ } = this.fields;
        const last = this.pointsPerSide - 1;

        for (let row = 0; row <= last; row += 1) {
            const below = Math.max(row - 1, 0);
            const above = Math.min(row + 1, last);

            for (let column = 0; column <= last; column += 1) {
                const left = Math.max(column - 1, 0);
                const right = Math.min(column + 1, last);
                const index = row * this.pointsPerSide + column;

                cliffGradientX[index] =
                    (elevation[row * this.pointsPerSide + right] -
                        elevation[row * this.pointsPerSide + left]) /
                    ((right - left) * this.cellSize);
                cliffGradientZ[index] =
                    (elevation[above * this.pointsPerSide + column] -
                        elevation[below * this.pointsPerSide + column]) /
                    ((above - below) * this.cellSize);
            }
        }
    }

    interpolate(values: Float32Array, localX: number, localZ: number): number {
        return this.interpolateWithWeights(
            values,
            this.computeInterpolationWeights(localX, localZ)
        );
    }

    private computeInterpolationWeights(localX: number, localZ: number): IInterpolationWeights {
        const columnPosition = (localX - this.originX) / this.cellSize;
        const rowPosition = (localZ - this.originZ) / this.cellSize;

        const column = this.clampCellIndex(Math.floor(columnPosition));
        const row = this.clampCellIndex(Math.floor(rowPosition));
        const nearLeftIndex = row * this.pointsPerSide + column;
        const weights = this.interpolationWeights;

        weights.acrossRatio = clamp(columnPosition - column, 0, 1);
        weights.downRatio = clamp(rowPosition - row, 0, 1);
        weights.nearLeftIndex = nearLeftIndex;
        weights.farLeftIndex = nearLeftIndex + this.pointsPerSide;
        weights.cellIndex = row * this.cellsPerSide + column;
        return weights;
    }

    private interpolateWithWeights(values: Float32Array, weights: IInterpolationWeights): number {
        const { nearLeftIndex, farLeftIndex, acrossRatio, downRatio } = weights;

        return lerp(
            lerp(values[nearLeftIndex], values[nearLeftIndex + 1], acrossRatio),
            lerp(values[farLeftIndex], values[farLeftIndex + 1], acrossRatio),
            downRatio
        );
    }

    private sampleTriangleSurface(weights: IInterpolationWeights): number {
        const { nearLeftIndex, farLeftIndex, acrossRatio, downRatio, cellIndex } = weights;
        const refinement = this.refinementData;
        const slot = refinement ? refinement.slotOfCell[cellIndex] : -1;
        if (refinement && slot >= 0) {
            const { factor, heights } = refinement;
            const across = Math.min(Math.floor(acrossRatio * factor), factor - 1);
            const down = Math.min(Math.floor(downRatio * factor), factor - 1);
            const verticesPerSide = factor + 1;
            const nearLeft =
                slot * verticesPerSide * verticesPerSide + down * verticesPerSide + across;

            return LandMap.triangleHeight(
                heights[nearLeft],
                heights[nearLeft + 1],
                heights[nearLeft + verticesPerSide],
                heights[nearLeft + verticesPerSide + 1],
                acrossRatio * factor - across,
                downRatio * factor - down,
                refinement.flips[slot * factor * factor + down * factor + across] === 1
            );
        }

        const { elevation } = this.fields;

        return LandMap.triangleHeight(
            elevation[nearLeftIndex],
            elevation[nearLeftIndex + 1],
            elevation[farLeftIndex],
            elevation[farLeftIndex + 1],
            acrossRatio,
            downRatio,
            false
        );
    }

    private clampCellIndex(value: number): number {
        return clamp(value, 0, this.pointsPerSide - 2);
    }
}

export function createGridSample(): IGridSample {
    return {
        elevation: 0,
        trailDistance: TRAIL.distanceLimit,
        steepness: 0,
        footprintDistance: 0,
        waterDepth: WATER_CHANNEL.dryDepth,
    };
}

function growEmbedReads(): void {
    const capacity = Math.max(EMBED_READS.indices.length * 2, 1);
    EMBED_READS.indices = grownArray(Int32Array, EMBED_READS.indices, capacity);
    EMBED_READS.targets = grownArray(Float64Array, EMBED_READS.targets, capacity);
    EMBED_READS.nearest = grownArray(Float64Array, EMBED_READS.nearest, capacity);
}

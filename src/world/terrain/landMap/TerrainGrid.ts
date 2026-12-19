import { clamp, lerp } from "@/lib/helpers";
import { TERRAIN, SURFACE_KIND_NAMES, isWetDepth, TRAIL, WATER_CHANNEL } from "@/constants/world";
import { Occupancy } from "@/world/terrain/Occupancy";
import type { IThemeBorder, ZoneField } from "@/types/themes";
import type { TerrainBorder } from "@/world/terrain/TerrainBorder";
import type { IPit, TerrainHeightField, IPreparedStamp } from "@/world/terrain/TerrainGeneration";
import { GROUND_COVER, ROCK_EMBED } from "@/constants/placement";
import { yawedPointX, yawedPointZ } from "@/lib/groundBoxes";
import type { SurfaceKind } from "@/types/world";

export type TerrainField = keyof ITerrainFields;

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

export abstract class TerrainGrid {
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
    protected readonly fields: ITerrainFields;
    private readonly interpolationWeights: IInterpolationWeights = {
        acrossRatio: 0,
        downRatio: 0,
        nearLeftIndex: 0,
        farLeftIndex: 0,
        cellIndex: 0,
    };
    protected areCliffGradientsStale = false;
    protected refinementData: IRefinement | null = null;
    protected fixedPointFlags: Uint8Array | null = null;

    protected constructor(heightField: TerrainHeightField, outerRadius: number) {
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
        this.cellSize = TerrainGrid.cellSizeFor(outerRadius);
        const edgeSpacing = this.cellSize / 2;
        this.wallRunEdges = TerrainGrid.traceWallRunEdges(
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
                    yawedPointX(centerX, across, along, cosine, sine),
                    yawedPointZ(centerZ, across, along, cosine, sine)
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

    surfaceElevationAt(localX: number, localZ: number): number {
        return this.sampleTriangleSurface(this.computeInterpolationWeights(localX, localZ));
    }

    steepnessAt(localX: number, localZ: number): number {
        return this.interpolate(this.fields.steepness, localX, localZ);
    }

    waterDepthAt(localX: number, localZ: number): number {
        return this.interpolate(this.fields.waterDepth, localX, localZ);
    }

    pitDepthAt(localX: number, localZ: number): number {
        return this.interpolate(this.fields.pitDepth, localX, localZ);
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

    zoneAt(field: ZoneField, localX: number, localZ: number): number {
        return this.interpolate(this.fields[field], localX, localZ);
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

    surfaceKindAtPoint(pointIndex: number): SurfaceKind | null {
        return this.fields.surface[pointIndex] > 0
            ? SURFACE_KIND_NAMES[this.fields.surfaceKind[pointIndex]]
            : null;
    }

    valueAtPoint(field: TerrainField, pointIndex: number): number {
        return this.fields[field][pointIndex];
    }

    hasGroundAtPoint(pointIndex: number): boolean {
        return this.isGroundWithin(pointIndex, this.outerReach);
    }

    get fieldSpan(): number {
        return (this.pointsPerSide - 1) * this.cellSize;
    }

    forEachPointIn(
        minX: number,
        maxX: number,
        minZ: number,
        maxZ: number,
        visit: (index: number, pointX: number, pointZ: number) => boolean | void
    ): boolean {
        const { pointsPerSide, cellSize, originX, originZ } = this;
        const last = pointsPerSide - 1;
        const firstColumn = clamp(Math.floor((minX - originX) / cellSize), 0, last);
        const lastColumn = clamp(Math.ceil((maxX - originX) / cellSize), 0, last);
        const firstRow = clamp(Math.floor((minZ - originZ) / cellSize), 0, last);
        const lastRow = clamp(Math.ceil((maxZ - originZ) / cellSize), 0, last);
        for (let row = firstRow; row <= lastRow; row += 1) {
            const rowStart = row * pointsPerSide;
            const pointZ = originZ + row * cellSize;
            for (let column = firstColumn; column <= lastColumn; column += 1)
                if (visit(rowStart + column, originX + column * cellSize, pointZ) === true)
                    return true;
        }
        return false;
    }

    protected paintPoint(index: number, kindIndex: number, strength: number): void {
        const { surface, surfaceKind } = this.fields;
        if (strength <= surface[index]) return;
        surface[index] = strength;
        surfaceKind[index] = kindIndex;
    }

    protected isWetPoint(index: number): boolean {
        return isWetDepth(this.fields.waterDepth[index]);
    }

    protected isWalkablePoint(index: number): boolean {
        return this.isGroundWithin(index, this.border.flatReach);
    }

    private isGroundWithin(pointIndex: number, reach: number): boolean {
        const { footprintDistance, elevation } = this.fields;
        return footprintDistance[pointIndex] <= reach && Number.isFinite(elevation[pointIndex]);
    }

    interpolate(values: Float32Array, localX: number, localZ: number): number {
        return this.interpolateWithWeights(
            values,
            this.computeInterpolationWeights(localX, localZ)
        );
    }

    protected computeInterpolationWeights(localX: number, localZ: number): IInterpolationWeights {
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

    protected interpolateWithWeights(values: Float32Array, weights: IInterpolationWeights): number {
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

            return TerrainGrid.triangleHeight(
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

        return TerrainGrid.triangleHeight(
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

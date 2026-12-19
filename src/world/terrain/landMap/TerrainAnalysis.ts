import type { OccupantKind, IRegionBox } from "@/types/world";
import { ENEMY_PLACEMENT } from "@/constants/enemies";
import { yawFromDirection, smoothstep, clamp } from "@/lib/helpers";
import type { IThemeZones } from "@/types/themes";
import { FractalNoise } from "@/lib/noise";
import { TRAIL } from "@/constants/world";
import { TerrainGrid } from "@/world/terrain/landMap/TerrainGrid";

export abstract class TerrainAnalysis extends TerrainGrid {
    private static readonly FOREST_NOISE_OCTAVES = 3;

    private static readonly FOREST_NOISE_GAIN = 0.5;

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

    isEnemySpotOpen(localX: number, localZ: number, occupant: OccupantKind = "enemy"): boolean {
        return (
            !(this.steepnessAt(localX, localZ) > ENEMY_PLACEMENT.maximumSteepness) &&
            this.occupancy.isClear(localX, localZ, ENEMY_PLACEMENT.propClearanceRadius, occupant)
        );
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

    describeZones(zones: IThemeZones, regionFloors: readonly IRegionBox[], seed: number): void {
        const { forest, clearing, wetness, familyBand, elevation, steepness, trailDistance } =
            this.fields;
        const side = this.pointsPerSide;
        const walkable = new Int32Array(elevation.length);
        let walkableCount = 0;
        let lowest = Infinity;
        let highest = -Infinity;
        for (let index = 0; index < elevation.length; index += 1) {
            if (!this.isWalkablePoint(index)) continue;
            walkable[walkableCount] = index;
            walkableCount += 1;
            lowest = Math.min(lowest, elevation[index]);
            highest = Math.max(highest, elevation[index]);
        }
        if (walkableCount === 0) return;

        this.measureWaterDistance(wetness);
        const hasRange = highest > lowest;
        const elevationRange = highest - lowest;
        for (let index = 0; index < elevation.length; index += 1) {
            wetness[index] = 1 - smoothstep(0, zones.bankReach, wetness[index]);
            familyBand[index] =
                hasRange && Number.isFinite(elevation[index])
                    ? clamp((elevation[index] - lowest) / elevationRange, 0, 1)
                    : 0;
        }
        const noise = new FractalNoise(seed);
        const forestNoise = new Float32Array(elevation.length);
        for (let slot = 0; slot < walkableCount; slot += 1) {
            const index = walkable[slot];
            forestNoise[index] = noise.sample(
                (this.originX + (index % side) * this.cellSize) / zones.forestWavelength,
                (this.originZ + Math.floor(index / side) * this.cellSize) / zones.forestWavelength,
                TerrainAnalysis.FOREST_NOISE_OCTAVES,
                TerrainAnalysis.FOREST_NOISE_GAIN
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

    protected refreshSteepness(indices: Int32Array, count: number): void {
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

        for (const step of [1, -1]) {
            const start = step === 1 ? 0 : side - 1;
            const end = step === 1 ? side : -1;
            const rowOffset = step * side;
            for (let row = start; row !== end; row += step) {
                for (let column = start; column !== end; column += step) {
                    const index = row * side + column;
                    let best = distances[index];
                    if (best === 0) continue;
                    const hasPreviousColumn = column !== start;
                    if (hasPreviousColumn)
                        best = Math.min(best, distances[index - step] + straight);
                    if (row !== start) {
                        const other = index - rowOffset;
                        best = Math.min(best, distances[other] + straight);
                        if (hasPreviousColumn)
                            best = Math.min(best, distances[other - step] + diagonal);
                        if (column + step !== end)
                            best = Math.min(best, distances[other + step] + diagonal);
                    }
                    distances[index] = best;
                }
            }
        }
    }

    protected measureCliffGradients(): void {
        const { elevation, cliffGradientX, cliffGradientZ } = this.fields;
        const { pointsPerSide, cellSize } = this;
        const last = pointsPerSide - 1;

        for (let row = 0; row <= last; row += 1) {
            const below = Math.max(row - 1, 0);
            const above = Math.min(row + 1, last);
            const rowStart = row * pointsPerSide;
            const belowStart = below * pointsPerSide;
            const aboveStart = above * pointsPerSide;
            const rowSpan = (above - below) * cellSize;

            for (let column = 0; column <= last; column += 1) {
                const left = Math.max(column - 1, 0);
                const right = Math.min(column + 1, last);
                const index = rowStart + column;

                cliffGradientX[index] =
                    (elevation[rowStart + right] - elevation[rowStart + left]) /
                    ((right - left) * cellSize);
                cliffGradientZ[index] =
                    (elevation[aboveStart + column] - elevation[belowStart + column]) / rowSpan;
            }
        }
    }
}

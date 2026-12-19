import { WATER_FRAGMENT_SHADER, WATER_VERTEX_SHADER } from "@/shaders/water";
import {
    BufferAttribute,
    BufferGeometry,
    Color,
    DoubleSide,
    Mesh,
    ShaderMaterial,
    Vector3,
    Vector4,
    type Object3D,
    type Vector3Tuple,
} from "three";
import type { IWorldContext, IWorldEntity, IWaterCourse, IWaterPoint } from "@/types/world";
import type { LandMap } from "@/world/terrain/landMap/LandMap";
import { CellIndex } from "@/lib/spatialGrid";
import { shoreAllowanceAt } from "@/world/water/WaterChannel";
import {
    MAX_SMALL_INDEX_VERTEX_COUNT,
    WATER_CHANNEL,
    WATER_SURFACE,
    WADING_RIPPLES,
} from "@/constants/world";
import { clamp, lerp, smoothstep, horizontalDistance, type IPlanarPoint } from "@/lib/helpers";
import { freezeTransform, gridQuadIndices } from "@/lib/meshes";
import { resampleSmoothPath, pathDirectionAt } from "@/lib/lineGeometry";

const RIBBON_ATTRIBUTES = [
    ["position", 3],
    ["waterDepth", 1],
    ["flowDirection", 2],
    ["streamCoord", 2],
] as const;

type RibbonArrays = Record<(typeof RIBBON_ATTRIBUTES)[number][0], Float32Array>;

interface IWaderTarget {
    target: Object3D;
    feetOffset: number;
}

interface IWaterDrop {
    upper: number;
    lower: number;
}

interface IWaterRow extends IWaterPoint {
    segment: number;
    travelRatio: number;
    cascade: IWaterDrop | null;
    stream: number;
}

interface IWaterRibbon {
    rows: readonly IWaterRow[];
    first: number;
    last: number;
    columnsPerSide: number;
}

class WadingIndex {
    private readonly courseX: Float32Array;
    private readonly courseZ: Float32Array;
    private readonly courseWaterline: Float32Array;
    private readonly courseHalfWidth: Float32Array;
    private readonly courseCells: CellIndex | null;

    constructor(runRows: readonly IWaterPoint[]) {
        const totalSmoothedCount = runRows.length;
        this.courseX = new Float32Array(totalSmoothedCount);
        this.courseZ = new Float32Array(totalSmoothedCount);
        this.courseWaterline = new Float32Array(totalSmoothedCount);
        this.courseHalfWidth = new Float32Array(totalSmoothedCount);

        let pointCursor = 0;
        let widestHalfWidth = 0;
        let smallestX = Infinity;
        let smallestZ = Infinity;
        let largestX = -Infinity;
        let largestZ = -Infinity;

        for (const point of runRows) {
            this.courseX[pointCursor] = point.x;
            this.courseZ[pointCursor] = point.z;
            this.courseWaterline[pointCursor] = point.waterlineElevation;
            this.courseHalfWidth[pointCursor] = point.halfWidth;
            widestHalfWidth = Math.max(widestHalfWidth, this.courseHalfWidth[pointCursor]);
            smallestX = Math.min(smallestX, this.courseX[pointCursor]);
            smallestZ = Math.min(smallestZ, this.courseZ[pointCursor]);
            largestX = Math.max(largestX, this.courseX[pointCursor]);
            largestZ = Math.max(largestZ, this.courseZ[pointCursor]);
            pointCursor += 1;
        }

        if (totalSmoothedCount === 0) {
            this.courseCells = null;
            return;
        }
        const boxReach = widestHalfWidth + WADING_RIPPLES.channelGrace;
        this.courseCells = new CellIndex(
            boxReach,
            { minX: smallestX, minZ: smallestZ, maxX: largestX, maxZ: largestZ },
            totalSmoothedCount,
            (point, box) => {
                box.minX = this.courseX[point] - boxReach;
                box.maxX = this.courseX[point] + boxReach;
                box.minZ = this.courseZ[point] - boxReach;
                box.maxZ = this.courseZ[point] + boxReach;
            }
        );
    }

    immersionOf(localX: number, localZ: number, feetElevation: number): number {
        const cells = this.courseCells;
        if (!cells) return 0;
        const cell = cells.cellAt(localX, localZ);
        if (cell < 0) return 0;

        let nearestDistanceSquared = Infinity;
        let nearestPoint = -1;
        const cellEnd = cells.endOf(cell);

        for (let cursor = cells.startOf(cell); cursor < cellEnd; cursor += 1) {
            const point = cells.itemAt(cursor);
            const offsetX = localX - this.courseX[point];
            const offsetZ = localZ - this.courseZ[point];
            const distanceSquared = offsetX * offsetX + offsetZ * offsetZ;

            if (distanceSquared >= nearestDistanceSquared) continue;

            nearestDistanceSquared = distanceSquared;
            nearestPoint = point;
        }

        if (nearestPoint < 0) return 0;

        const nearestDistance = Math.sqrt(nearestDistanceSquared);
        const halfWidth = this.courseHalfWidth[nearestPoint];
        const withinChannel =
            1 - smoothstep(halfWidth, halfWidth + WADING_RIPPLES.channelGrace, nearestDistance);
        if (withinChannel <= 0) return 0;

        const standingDepth = this.courseWaterline[nearestPoint] - feetElevation;

        return (
            withinChannel *
            smoothstep(WADING_RIPPLES.immersionStart, WADING_RIPPLES.immersionDepth, standingDepth)
        );
    }
}

export class WaterSurface implements IWorldEntity {
    private static readonly scratchDirection: IPlanarPoint = { x: 0, z: 0 };

    private static buildWetIndices(
        firstVertex: number,
        pointCount: number,
        columnCount: number,
        waterDepths: Float32Array
    ): Uint32Array {
        const margin = -WATER_SURFACE.wetQuadMargin;

        return gridQuadIndices(
            pointCount - 1,
            columnCount - 1,
            (row, column) => firstVertex + row * columnCount + column,
            (nearLeft, nearRight, farLeft, farRight) => {
                const nearLeftDepth = waterDepths[nearLeft];
                const nearRightDepth = waterDepths[nearRight];
                const farLeftDepth = waterDepths[farLeft];
                const farRightDepth = waterDepths[farRight];

                if (
                    nearLeftDepth < WATER_SURFACE.bankSkipDepth ||
                    nearRightDepth < WATER_SURFACE.bankSkipDepth ||
                    farLeftDepth < WATER_SURFACE.bankSkipDepth ||
                    farRightDepth < WATER_SURFACE.bankSkipDepth
                )
                    return false;

                return (
                    nearLeftDepth > margin ||
                    nearRightDepth > margin ||
                    farLeftDepth > margin ||
                    farRightDepth > margin
                );
            }
        );
    }

    private static appendCourseRibbons(
        { points, falls }: IWaterCourse,
        landMap: LandMap,
        ribbons: IWaterRibbon[],
        runRows: IWaterRow[]
    ): void {
        const rows = WaterSurface.resampleCoursePoints(points, WATER_SURFACE.splineResampleStep);
        if (rows.length < 2) return;
        const cascadeBySegment = WaterSurface.cascadesOf(points, falls);
        for (const row of rows) {
            const cascade = cascadeBySegment.get(row.segment) ?? null;
            const insideCascade =
                cascade !== null && (row.travelRatio > 0 || cascadeBySegment.has(row.segment - 1));
            if (insideCascade) row.cascade = cascade;
            else runRows.push(row);
        }
        WaterSurface.accumulateStream(rows, landMap);

        let pieceStart = 0;
        for (let index = 1; index < rows.length; index += 1) {
            const enters = rows[index].cascade !== null && rows[index - 1].cascade === null;
            const leaves = rows[index].cascade === null && rows[index - 1].cascade !== null;
            if (!enters && !leaves) continue;
            const pieceEnd = enters ? index - 1 : index;
            if (pieceEnd > pieceStart)
                ribbons.push(WaterSurface.ribbonOf(rows, pieceStart, pieceEnd));
            pieceStart = pieceEnd;
        }
        if (rows.length - 1 > pieceStart)
            ribbons.push(WaterSurface.ribbonOf(rows, pieceStart, rows.length - 1));
    }

    private static cascadesOf(
        points: IWaterCourse["points"],
        falls: readonly number[]
    ): Map<number, IWaterDrop> {
        const cascadeBySegment = new Map<number, IWaterDrop>();
        let chainStart = 0;
        while (chainStart < falls.length) {
            let chainEnd = chainStart;
            while (chainEnd + 1 < falls.length && falls[chainEnd + 1] === falls[chainEnd] + 1)
                chainEnd += 1;
            const cascade = {
                upper: points[falls[chainStart]].waterlineElevation,
                lower: points[falls[chainEnd] + 1].waterlineElevation,
            };
            for (let fall = chainStart; fall <= chainEnd; fall += 1)
                cascadeBySegment.set(falls[fall], cascade);
            chainStart = chainEnd + 1;
        }
        return cascadeBySegment;
    }

    private static accumulateStream(rows: IWaterRow[], landMap: LandMap): void {
        let travelled = 0;
        let previousElevation = rows[0].waterlineElevation;
        rows[0].stream = 0;
        for (let index = 1; index < rows.length; index += 1) {
            const row = rows[index];
            const elevation = row.cascade
                ? drapedElevation(landMap.surfaceElevationAt(row.x, row.z), row.cascade)
                : row.waterlineElevation;
            const run = horizontalDistance(rows[index - 1], row);
            const rise = elevation - previousElevation;
            travelled +=
                row.cascade || rows[index - 1].cascade ? Math.sqrt(run * run + rise * rise) : run;
            row.stream = travelled;
            previousElevation = elevation;
        }
    }

    private static ribbonOf(rows: readonly IWaterRow[], first: number, last: number): IWaterRibbon {
        let widest = 0;
        for (let index = first; index <= last; index += 1)
            widest = Math.max(widest, rows[index].halfWidth);
        const reach = widest + WATER_CHANNEL.shoreReach;
        const columnsPerSide = Math.max(Math.ceil(reach / WATER_SURFACE.lateralStep), 1);
        return { rows, first, last, columnsPerSide };
    }

    private static resampleCoursePoints(
        points: IWaterCourse["points"],
        targetStep: number
    ): IWaterRow[] {
        let segment = -1;
        let segmentStart: IWaterPoint | null = null;
        return resampleSmoothPath(
            points,
            targetStep,
            (x, z, start, end, travelRatio) => {
                if (start !== segmentStart) {
                    segmentStart = start;
                    segment += 1;
                }
                return {
                    x,
                    z,
                    waterlineElevation: lerp(
                        start.waterlineElevation,
                        end.waterlineElevation,
                        travelRatio
                    ),
                    halfWidth: lerp(start.halfWidth, end.halfWidth, travelRatio),
                    bedRatio: lerp(start.bedRatio, end.bedRatio, travelRatio),
                    segment,
                    travelRatio,
                    cascade: null,
                    stream: 0,
                };
            },
            (last) => ({
                ...last,
                segment: points.length - 1,
                travelRatio: 0,
                cascade: null,
                stream: 0,
            })
        );
    }

    private static writeRibbon(
        { rows, first, last, columnsPerSide }: IWaterRibbon,
        landMap: LandMap,
        arrays: RibbonArrays,
        firstVertex: number
    ): Uint32Array {
        const columnCount = columnCountOf(columnsPerSide);
        const {
            position: positions,
            waterDepth: waterDepths,
            flowDirection: flowDirections,
            streamCoord: streamCoords,
        } = arrays;
        for (let index = first; index <= last; index += 1) {
            const row = rows[index];
            const { x: downstreamX, z: downstreamZ } = pathDirectionAt(
                rows,
                index,
                WaterSurface.scratchDirection
            );

            const reach = row.halfWidth + WATER_CHANNEL.shoreReach;
            const rowStart = firstVertex + (index - first) * columnCount;
            const rowInfluence = (WATER_SURFACE.headRows - index) / WATER_SURFACE.headRows;
            const shapesHead = index < WATER_SURFACE.headRows;

            for (let column = 0; column < columnCount; column += 1) {
                const normalizedCross = (column - columnsPerSide) / columnsPerSide;
                const offset = normalizedCross * reach;
                let localX = row.x + downstreamZ * offset;
                let localZ = row.z - downstreamX * offset;

                if (shapesHead) {
                    const headCurvature =
                        (1 - normalizedCross * normalizedCross) *
                        (reach * WATER_SURFACE.headCurvatureShare);
                    localX -= downstreamX * headCurvature * rowInfluence;
                    localZ -= downstreamZ * headCurvature * rowInfluence;
                }

                const vertex = rowStart + column;

                const surfaceElevation = landMap.surfaceElevationAt(localX, localZ);
                positions[vertex * 3] = localX;
                positions[vertex * 3 + 2] = localZ;

                const waterline = row.cascade
                    ? drapedElevation(surfaceElevation, row.cascade)
                    : row.waterlineElevation;
                positions[vertex * 3 + 1] = waterline;
                const dropBelowWater = waterline - surfaceElevation;
                waterDepths[vertex] =
                    dropBelowWater > WATER_CHANNEL.bedDepth + WATER_CHANNEL.cutoffBelowBed ||
                    landMap.pitDepthAt(localX, localZ) > 0
                        ? WATER_SURFACE.outsideDepth
                        : Math.min(
                              dropBelowWater,
                              shoreAllowanceAt(Math.abs(offset), row.halfWidth)
                          );
                flowDirections[vertex * 2] = downstreamX;
                flowDirections[vertex * 2 + 1] = downstreamZ;
                streamCoords[vertex * 2] = normalizedCross;
                streamCoords[vertex * 2 + 1] = row.stream;
            }
        }

        return WaterSurface.buildWetIndices(
            firstVertex,
            last - first + 1,
            columnCount,
            waterDepths
        );
    }

    private static buildGeometry(
        ribbons: readonly IWaterRibbon[],
        landMap: LandMap
    ): BufferGeometry {
        const geometry = new BufferGeometry();
        if (ribbons.length === 0) return geometry;

        const vertexCount = ribbons.reduce((total, ribbon) => total + vertexCountOf(ribbon), 0);
        const arrays: RibbonArrays = {
            position: new Float32Array(vertexCount * 3),
            waterDepth: new Float32Array(vertexCount),
            flowDirection: new Float32Array(vertexCount * 2),
            streamCoord: new Float32Array(vertexCount * 2),
        };
        let firstVertex = 0;
        let indexCount = 0;
        const parts: Uint32Array[] = [];
        for (const ribbon of ribbons) {
            const indices = WaterSurface.writeRibbon(ribbon, landMap, arrays, firstVertex);
            parts.push(indices);
            indexCount += indices.length;
            firstVertex += vertexCountOf(ribbon);
        }

        const usesSmallIndices = vertexCount <= MAX_SMALL_INDEX_VERTEX_COUNT;
        let indices: Uint16Array | Uint32Array = parts[0];
        if (parts.length > 1 || usesSmallIndices) {
            indices = usesSmallIndices ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
            let offset = 0;
            for (const part of parts) {
                indices.set(part, offset);
                offset += part.length;
            }
        }
        for (const [name, itemSize] of RIBBON_ATTRIBUTES)
            geometry.setAttribute(name, new BufferAttribute(arrays[name], itemSize));
        geometry.setIndex(new BufferAttribute(indices, 1));
        geometry.computeBoundingSphere();
        return geometry;
    }

    private static surfaceUniforms(context: IWorldContext) {
        const { environment } = context;
        const { water } = environment;

        return {
            shallowColor: { value: new Color(water.shallowColor) },
            deepColor: { value: new Color(water.deepColor) },

            time: context.worldEnvironment.uniforms.time,
            depthFadeRange: { value: WATER_SURFACE.depthFadeRange },
            depthColorCurve: { value: WATER_SURFACE.depthColorCurve },
            shallowAlpha: { value: WATER_SURFACE.shallowAlpha },
            deepAlpha: { value: WATER_SURFACE.deepAlpha },
            flowSpeed: { value: WATER_SURFACE.flowSpeed },

            rippleWavelengths: { value: new Vector4(...WATER_SURFACE.rippleWavelengths) },
            rippleAmplitudes: { value: new Vector4(...WATER_SURFACE.rippleAmplitudes) },
            rippleDrifts: { value: new Vector4(...WATER_SURFACE.rippleDrifts) },

            reflectivityAtNormal: { value: WATER_SURFACE.reflectivityAtNormal },
            grazingCurve: { value: WATER_SURFACE.grazingCurve },

            shoreFoamStrength: { value: WATER_SURFACE.shoreFoamStrength },

            causticScale: { value: WATER_SURFACE.causticScale },
            causticSpeed: { value: WATER_SURFACE.causticSpeed },
            causticIntensity: { value: WATER_SURFACE.causticIntensity },

            sunSpecularShininess: { value: WATER_SURFACE.sunSpecularShininess },
            sunSpecularIntensity: { value: WATER_SURFACE.sunSpecularIntensity },

            waderPosition: { value: new Vector3() },
            waderStrength: { value: 0 },
            waderMotion: { value: 0 },
            waderRingWavelength: { value: WADING_RIPPLES.ringWavelength },
            waderRingSpeed: { value: WADING_RIPPLES.ringSpeed },
            waderRingFalloff: { value: WADING_RIPPLES.ringFalloff },
            waderRingAmplitude: { value: WADING_RIPPLES.ringAmplitude },
            waderContactFoamStrength: { value: WADING_RIPPLES.contactFoamStrength },
        };
    }

    readonly sceneObject: Mesh;

    private readonly material: ShaderMaterial;
    private readonly centerX: number;
    private readonly centerZ: number;
    private readonly wadingIndex: WadingIndex;
    private readonly uniforms: ReturnType<typeof WaterSurface.surfaceUniforms>;
    private needsImmersionUpdate = true;
    private readonly previousWaderPosition = new Vector3();
    private hasPreviousWaderPosition = false;
    private wader: IWaderTarget | null = null;

    constructor(
        private readonly context: IWorldContext,
        center: Vector3Tuple,
        courses: IWaterCourse[],
        landMap: LandMap
    ) {
        this.centerX = center[0];
        this.centerZ = center[2];

        const ribbons: IWaterRibbon[] = [];
        const runRows: IWaterRow[] = [];
        for (const course of courses)
            WaterSurface.appendCourseRibbons(course, landMap, ribbons, runRows);

        this.wadingIndex = new WadingIndex(runRows);
        const geometry = WaterSurface.buildGeometry(ribbons, landMap);
        this.uniforms = WaterSurface.surfaceUniforms(context);
        this.material = new ShaderMaterial({
            vertexShader: WATER_VERTEX_SHADER,
            fragmentShader: WATER_FRAGMENT_SHADER,
            uniforms: {
                ...context.materialLibrary.styleUniforms,
                ...this.uniforms,
            },
            transparent: true,
            depthWrite: false,
            side: DoubleSide,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
        });

        context.materialLibrary.track(this.material);

        this.sceneObject = new Mesh(geometry, this.material);
        this.sceneObject.position.set(center[0], 0, center[2]);
        this.sceneObject.renderOrder = 1;
        freezeTransform(this.sceneObject);
    }

    follow(target: Object3D, feetOffset: number): void {
        if (this.wader?.target !== target) {
            this.hasPreviousWaderPosition = false;
            this.uniforms.waderMotion.value = 0;
        }
        this.wader = { target, feetOffset };
        this.needsImmersionUpdate = true;
    }

    update(deltaSeconds: number): void {
        const wader = this.wader;
        if (!wader) return;

        const position = wader.target.getWorldPosition(this.uniforms.waderPosition.value);
        const previous = this.previousWaderPosition;
        const moved = !previous.equals(position);
        if (this.needsImmersionUpdate || moved) {
            this.uniforms.waderStrength.value = this.wadingIndex.immersionOf(
                position.x - this.centerX,
                position.z - this.centerZ,
                position.y - wader.feetOffset
            );
            this.needsImmersionUpdate = false;
        }

        const speed =
            moved && this.hasPreviousWaderPosition && deltaSeconds > 0
                ? horizontalDistance(previous, position) / deltaSeconds
                : 0;
        const targetMotion = Math.min(speed / WADING_RIPPLES.fullMotionSpeed, 1);
        this.uniforms.waderMotion.value = lerp(
            this.uniforms.waderMotion.value,
            targetMotion,
            Math.min(1, deltaSeconds * WADING_RIPPLES.motionResponse)
        );
        previous.copy(position);
        this.hasPreviousWaderPosition = true;
    }

    dispose(): void {
        this.sceneObject.geometry.dispose();
        this.context.materialLibrary.release(this.material);
    }
}

const columnCountOf = (columnsPerSide: number): number => columnsPerSide * 2 + 1;

const drapedElevation = (surfaceElevation: number, { upper, lower }: IWaterDrop): number =>
    clamp(surfaceElevation + WATER_CHANNEL.bedDepth, lower, upper);

const vertexCountOf = ({ first, last, columnsPerSide }: IWaterRibbon): number =>
    (last - first + 1) * columnCountOf(columnsPerSide);

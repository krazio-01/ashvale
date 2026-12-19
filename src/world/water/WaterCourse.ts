import type { IFeatureClaim } from "@/types/realm";
import type {
    IPlannedWater,
    IWaterPoint,
    IWaterCourse,
    ISurfaceHeightProbe,
    ILinkPath,
    IRegionFloor,
} from "@/types/world";
import type { WaterCourseName } from "@/types/themes";
import type { Vector2Tuple } from "three";
import { EDGE_LIP_REACH } from "@/constants/realm";
import { SPRING, TERRAIN, WATER_COURSE, WATER_CHANNEL } from "@/constants/world";
import { JUMP_CLIMB } from "@/constants/player";
import {
    boxFrameGap,
    boxFrameOf,
    boxReach,
    isInsideBoxFrame,
    isInsideOrientedBox,
} from "@/lib/groundBoxes";
import { FULL_TURN, lerp, smoothstep, type IPlanarPoint } from "@/lib/helpers";
import {
    resampleSmoothPath,
    pathDirectionAt,
    distanceToSegment,
    accumulatePathLengths,
    closestPointOnSegment,
    nearestPointIndexOf,
} from "@/lib/lineGeometry";
import { FractalNoise } from "@/lib/noise";

interface ICourseEnd {
    rimReach: number;
    taperLength: number;
}

interface ICoursePlotInput {
    regionFloors: IRegionFloor[];
    linkPaths: ILinkPath[];
    ground: ISurfaceHeightProbe;
    seed: number;
    occupiedRegions: Set<number>;
    planned: IPlannedWater;
}

abstract class WaterCourseKind {
    protected static readonly scratchDirection: IPlanarPoint = { x: 0, z: 0 };

    protected static readonly createWaterPoint = (x: number, z: number): IWaterPoint => ({
        x,
        z,
        waterlineElevation: 0,
        halfWidth: WATER_COURSE.halfWidthNarrow,
        bedRatio: 1,
    });

    protected static resampleAlongSpline(anchors: IPlanarPoint[]): IWaterPoint[] {
        return resampleSmoothPath(
            anchors,
            WATER_COURSE.pointSpacing,
            (x, z) => WaterCourseKind.createWaterPoint(x, z),
            (last) => WaterCourseKind.createWaterPoint(last.x, last.z)
        );
    }

    protected static relaxCourse(points: IWaterPoint[]): void {
        if (points.length < 3) return;
        let previousX = points[0].x;
        let previousZ = points[0].z;
        for (let index = 1; index + 1 < points.length; index += 1) {
            const point = points[index];
            const next = points[index + 1];
            const { x, z } = point;
            point.x = Math.fround(
                lerp(x, (previousX + next.x) / 2, WATER_COURSE.smoothingStrength)
            );
            point.z = Math.fround(
                lerp(z, (previousZ + next.z) / 2, WATER_COURSE.smoothingStrength)
            );
            previousX = x;
            previousZ = z;
        }
    }

    protected static shapeCourseWidth(
        points: IWaterPoint[],
        isFordAt: (point: IWaterPoint) => boolean,
        noise: FractalNoise
    ): void {
        const travelledLengths = new Float64Array(points.length);
        accumulatePathLengths(points, travelledLengths);

        for (let index = 0; index < points.length; index += 1) {
            const point = points[index];
            const travelledLength = travelledLengths[index];

            const widthRatio = noise.sample(
                travelledLength / WATER_COURSE.widthWavelength,
                WATER_COURSE.widthNoiseOffset,
                WATER_COURSE.widthNoiseOctaves
            );
            const openWidth = lerp(
                WATER_COURSE.halfWidthNarrow,
                WATER_COURSE.halfWidthWide,
                widthRatio
            );
            const isFord = isFordAt(point);

            point.halfWidth = isFord ? openWidth * WATER_COURSE.crossingHalfWidthRatio : openWidth;
            point.bedRatio = isFord ? WATER_COURSE.crossingDepthRatio : 1;
        }
    }

    protected static readonly crossesCorridor = (
        point: IWaterPoint,
        linkPaths: ILinkPath[]
    ): boolean =>
        linkPaths.some(
            (corridor) =>
                withinCorridorBounds(point.x, point.z, corridor, corridor.halfWidth) &&
                WaterCourseKind.distanceToCorridorCentre(point, corridor) < corridor.halfWidth
        );

    protected static distanceToCorridorCentre(point: IWaterPoint, corridor: ILinkPath): number {
        return distanceToSegment(
            point.x,
            point.z,
            corridor.fromX,
            corridor.fromZ,
            corridor.toX,
            corridor.toZ
        );
    }

    protected static plainEndOf(ground: ISurfaceHeightProbe): ICourseEnd {
        return {
            rimReach: ground.border.flatReach - WATER_COURSE.rimSafetyMargin,
            taperLength: WATER_COURSE.endTaperLength,
        };
    }

    protected static trimToSolidGround(
        points: IWaterPoint[],
        ground: ISurfaceHeightProbe,
        { rimReach }: ICourseEnd = WaterCourseKind.plainEndOf(ground)
    ): IWaterPoint[] {
        let longestStart = 0;
        let longestLength = 0;
        let runStart = 0;

        for (let index = 0; index <= points.length; index += 1) {
            if (
                index < points.length &&
                WaterCourseKind.restsOnSolidGround(points, index, ground, rimReach)
            )
                continue;

            if (index - runStart > longestLength) {
                longestLength = index - runStart;
                longestStart = runStart;
            }

            runStart = index + 1;
        }

        return longestLength === points.length
            ? points
            : points.slice(longestStart, longestStart + longestLength);
    }

    protected static restsOnSolidGround(
        points: IWaterPoint[],
        index: number,
        ground: ISurfaceHeightProbe,
        rimReach: number
    ): boolean {
        const point = points[index];
        if (!point) return false;

        const direction = pathDirectionAt(points, index, WaterCourseKind.scratchDirection);
        const reach = point.halfWidth + WATER_COURSE.shoreProbeMargin;
        const acrossX = direction.z * reach;
        const acrossZ = -direction.x * reach;

        return (
            WaterCourseKind.standsClearOfRim(point.x, point.z, ground, rimReach) &&
            WaterCourseKind.standsClearOfRim(
                point.x + acrossX,
                point.z + acrossZ,
                ground,
                rimReach
            ) &&
            WaterCourseKind.standsClearOfRim(point.x - acrossX, point.z - acrossZ, ground, rimReach)
        );
    }

    protected static readonly standsClearOfRim = (
        x: number,
        z: number,
        ground: ISurfaceHeightProbe,
        rimReach: number
    ): boolean => ground.footprintDistanceAt(x, z) <= rimReach;

    protected static taperCourseEnds(
        points: IWaterPoint[],
        endTaperLength: number = WATER_COURSE.endTaperLength
    ): void {
        const lengthFromStart = new Float32Array(points.length);
        const travelledLength = accumulatePathLengths(points, lengthFromStart);
        const sourceTaperLength = WATER_COURSE.endTaperLength * WATER_COURSE.sourceTaperLengthRatio;

        for (let index = 0; index < points.length; index += 1) {
            const point = points[index];

            const fromStart = lengthFromStart[index];
            const fromEnd = travelledLength - fromStart;

            const sourceWidthRatio = lerp(
                WATER_COURSE.sourceStartWidthRatio,
                1,
                smoothstep(0, sourceTaperLength, fromStart)
            );
            const endTaper = smoothstep(0, endTaperLength, fromEnd);

            point.halfWidth *= sourceWidthRatio * endTaper;
        }
    }

    protected static orientDownhill(
        anchors: IPlanarPoint[],
        ground: ISurfaceHeightProbe
    ): IPlanarPoint[] {
        const elevations = anchors.map(({ x, z }) => ground.elevationAt(x, z));
        let forwardLow = Infinity;
        let reverseLow = Infinity;
        let forwardCut = 0;
        let reverseCut = 0;
        for (let index = 0; index < elevations.length; index += 1) {
            const forward = elevations[index];
            const reverse = elevations[elevations.length - 1 - index];
            forwardLow = Math.min(forwardLow, forward);
            reverseLow = Math.min(reverseLow, reverse);
            forwardCut = forwardCut + forward - forwardLow;
            reverseCut = reverseCut + reverse - reverseLow;
        }
        return forwardCut <= reverseCut ? anchors : anchors.toReversed();
    }

    protected static settleWaterline(points: IWaterPoint[], ground: ISurfaceHeightProbe): void {
        if (points.length === 0) return;
        let current = ground.elevationAt(points[0].x, points[0].z);
        let previous = current;
        let waterline = Infinity;
        for (let index = 0; index < points.length; index += 1) {
            const nextPoint = points[index + 1];
            const next = nextPoint ? ground.elevationAt(nextPoint.x, nextPoint.z) : current;
            const resting = (previous + current + next) / 3 - WATER_COURSE.waterlineDropBelowGround;
            waterline = Math.min(waterline, resting);
            points[index].waterlineElevation = waterline;
            previous = current;
            current = next;
        }
    }

    protected static deepenTo(points: IWaterPoint[], depth: number): void {
        const depthRatio = depth / WATER_CHANNEL.bedDepth;
        for (const point of points) point.bedRatio *= depthRatio;
    }

    protected static finishFlowingCourse(
        points: IWaterPoint[],
        ground: ISurfaceHeightProbe,
        end: ICourseEnd = WaterCourseKind.plainEndOf(ground)
    ): IWaterPoint[][] {
        const solidPoints = WaterCourseKind.trimToSolidGround(points, ground, end);
        if (solidPoints.length < WATER_COURSE.minimumPointCount) return [];
        WaterCourseKind.taperCourseEnds(solidPoints, end.taperLength);
        WaterCourseKind.settleWaterline(solidPoints, ground);
        WaterCourseKind.deepenTo(solidPoints, ground.border.waterDepth);
        return [solidPoints];
    }

    abstract readonly flows: boolean;

    featureIdOf(_planned: IPlannedWater): string | null {
        return null;
    }

    abstract plot(input: ICoursePlotInput): IWaterPoint[][];
}

class RouteRiver extends WaterCourseKind {
    private static meanderCourse(points: IWaterPoint[], noise: FractalNoise, swayShare = 1): void {
        const displacements = new Float32Array(points.length * 2);
        const travelledLengths = new Float64Array(points.length);
        const sways = new Float32Array(points.length);
        accumulatePathLengths(points, travelledLengths);
        const totalLength = travelledLengths[points.length - 1];
        const pinLength = WATER_COURSE.meanderWavelength / 2;
        let peakSway = 0;

        for (let index = 0; index < points.length; index += 1) {
            const travelledLength = travelledLengths[index];
            sways[index] =
                noise.sampleSigned(
                    travelledLength / WATER_COURSE.meanderWavelength,
                    WATER_COURSE.meanderNoiseOffset,
                    WATER_COURSE.meanderNoiseOctaves
                ) *
                smoothstep(0, pinLength, travelledLength) *
                smoothstep(0, pinLength, totalLength - travelledLength);
            peakSway = Math.max(peakSway, Math.abs(sways[index]));
        }

        const gain = peakSway > 0 ? (WATER_COURSE.meanderAmplitude * swayShare) / peakSway : 0;
        for (let index = 0; index < points.length; index += 1) {
            const direction = pathDirectionAt(points, index, WaterCourseKind.scratchDirection);
            const sway = sways[index] * gain;

            displacements[index * 2] = direction.z * sway;
            displacements[index * 2 + 1] = -direction.x * sway;
        }

        for (let index = 0; index < points.length; index += 1) {
            const point = points[index];

            point.x += displacements[index * 2];
            point.z += displacements[index * 2 + 1];
        }
    }

    private static readonly nearestOnBand: Vector2Tuple = [0, 0];

    private static plannedPlot(
        { regionFloors, ground, seed, occupiedRegions }: ICoursePlotInput,
        { band, fords, exitOutward }: IPlannedWater
    ): IWaterPoint[][] {
        if (band.length === 0) return [];
        const fordFrames = fords.map((claim) => boxFrameOf(claim, claim.yaw));
        const isFordAt = ({ x, z }: IWaterPoint): boolean =>
            fordFrames.some((frame) => isInsideBoxFrame(x, z, frame));
        const noise = new FractalNoise(seed);
        const end = exitOutward ? RouteRiver.exitEndOf(ground) : WaterCourseKind.plainEndOf(ground);
        const anchors = RouteRiver.exitAnchorsOf(bandAnchorsOf(band), exitOutward, end.rimReach);
        const straight = WaterCourseKind.resampleAlongSpline(anchors);
        const shapedBySway = new Map<number, IWaterPoint[]>();
        const shapedWith = (swayShare: number): IWaterPoint[] => {
            const cached = shapedBySway.get(swayShare);
            if (cached) return cached;
            const points = straight.map((point) => ({ ...point }));
            RouteRiver.meanderCourse(points, noise, swayShare);
            WaterCourseKind.shapeCourseWidth(points, isFordAt, noise);
            RouteRiver.keepInsideBand(points, anchors, band[0].halfDepth);
            shapedBySway.set(swayShare, points);
            return points;
        };
        const solidRunWith = (swayShare: number): number =>
            WaterCourseKind.trimToSolidGround(shapedWith(swayShare), ground, end).length;
        const straightRun = solidRunWith(0);
        let swayShare = 1;
        if (solidRunWith(1) < straightRun) {
            let fits = 0;
            let misses = 1;
            for (let step = 0; step < WATER_COURSE.meanderFitSteps; step += 1) {
                const middle = (fits + misses) / 2;
                if (solidRunWith(middle) >= straightRun) fits = middle;
                else misses = middle;
            }
            swayShare = fits;
        }
        const courses = WaterCourseKind.finishFlowingCourse(shapedWith(swayShare), ground, end);
        if (courses.length === 0) return courses;
        const bandFrames = band.map((claim) => boxFrameOf(claim, claim.yaw));
        regionFloors.forEach((floor, index) => {
            const floorFrame = boxFrameOf(floor, 0);
            if (bandFrames.some((frame) => boxFrameGap(frame, floorFrame) <= 0))
                occupiedRegions.add(index);
        });
        return courses;
    }

    private static exitEndOf(ground: ISurfaceHeightProbe): ICourseEnd {
        const beyondLip = TERRAIN.edgeStripFade + ground.openingFaceRun;
        const plain = WaterCourseKind.plainEndOf(ground);
        return {
            rimReach: Math.max(plain.rimReach, EDGE_LIP_REACH + beyondLip),
            taperLength: Math.min(plain.taperLength, beyondLip),
        };
    }

    private static exitAnchorsOf(
        anchors: IPlanarPoint[],
        exitOutward: readonly [number, number] | null,
        exitReach: number
    ): IPlanarPoint[] {
        if (!exitOutward) return anchors;
        const [outwardX, outwardZ] = exitOutward;
        const first = anchors[0];
        const last = anchors[anchors.length - 1];
        if ((first.x - last.x) * outwardX + (first.z - last.z) * outwardZ > 0) anchors.reverse();
        const end = anchors[anchors.length - 1];
        anchors.push({ x: end.x + outwardX * exitReach, z: end.z + outwardZ * exitReach });
        return anchors;
    }

    private static keepInsideBand(
        points: IWaterPoint[],
        anchors: readonly IPlanarPoint[],
        bandHalfWidth: number
    ): void {
        const deepest = bandHalfWidth - WATER_COURSE.halfWidthNarrow;
        const nearest = RouteRiver.nearestOnBand;
        for (const point of points) {
            let nearestX = point.x;
            let nearestZ = point.z;
            let nearestGapSquared = Infinity;
            for (let index = 1; index < anchors.length; index += 1) {
                const from = anchors[index - 1];
                const to = anchors[index];
                closestPointOnSegment(point.x, point.z, from.x, from.z, to.x, to.z, nearest);
                const gapX = point.x - nearest[0];
                const gapZ = point.z - nearest[1];
                const gapSquared = gapX * gapX + gapZ * gapZ;
                if (gapSquared >= nearestGapSquared) continue;
                nearestGapSquared = gapSquared;
                nearestX = nearest[0];
                nearestZ = nearest[1];
            }
            let distance = Math.hypot(point.x - nearestX, point.z - nearestZ);
            if (distance > deepest) {
                const pull = deepest / distance;
                point.x = nearestX + (point.x - nearestX) * pull;
                point.z = nearestZ + (point.z - nearestZ) * pull;
                distance = deepest;
            }
            point.halfWidth = Math.min(point.halfWidth, bandHalfWidth - distance);
        }
    }

    readonly flows = true;

    override featureIdOf(planned: IPlannedWater): string | null {
        return planned.riverId;
    }

    plot(input: ICoursePlotInput): IWaterPoint[][] {
        return RouteRiver.plannedPlot(input, input.planned);
    }
}

class BorderRiver extends WaterCourseKind {
    private static sideAngleOf(regionFloors: IRegionFloor[]): number {
        const bossFloor = regionFloors.find((floor) => floor.isBossRegion);
        return bossFloor ? Math.atan2(-bossFloor.centerZ, -bossFloor.centerX) : 0;
    }

    private static traceContour(
        regionFloors: IRegionFloor[],
        ground: ISurfaceHeightProbe,
        sideAngle: number
    ): IPlanarPoint[] {
        const reach = ground.border.riverReach;
        let outerRadius = 0;
        for (const floor of regionFloors)
            outerRadius = Math.max(
                outerRadius,
                Math.hypot(floor.centerX, floor.centerZ) +
                    boxReach(floor.halfWidth, floor.halfDepth)
            );
        outerRadius += reach + WATER_COURSE.contourStep;

        const arc = WATER_COURSE.borderArc;
        const stepCount = Math.ceil((outerRadius * arc) / WATER_COURSE.pointSpacing);
        const anchors: IPlanarPoint[] = [];

        for (let step = 0; step <= stepCount; step += 1) {
            const angle = sideAngle - arc / 2 + (arc * step) / stepCount;
            const directionX = Math.cos(angle);
            const directionZ = Math.sin(angle);

            for (let radius = outerRadius; radius > 0; radius -= WATER_COURSE.contourStep) {
                const x = directionX * radius;
                const z = directionZ * radius;
                if (ground.footprintDistanceAt(x, z) > reach) continue;

                anchors.push({ x, z });
                break;
            }
        }

        return anchors;
    }

    private static fallSourceAbove(
        anchor: IPlanarPoint,
        ground: ISurfaceHeightProbe
    ): IPlanarPoint | null {
        const { border } = ground;
        const anchorDistance = Math.hypot(anchor.x, anchor.z);
        if (anchorDistance === 0) return null;

        const directionX = anchor.x / anchorDistance;
        const directionZ = anchor.z / anchorDistance;
        const sourceReach = border.flatReach + ground.profileWidth * WATER_COURSE.fallSourceRatio;
        const climbLimit = ground.profileWidth + ground.crestWidth;

        for (let distance = 0; distance <= climbLimit; distance += WATER_COURSE.contourStep) {
            const x = anchor.x + directionX * distance;
            const z = anchor.z + directionZ * distance;
            if (ground.footprintDistanceAt(x, z) >= sourceReach) return { x, z };
        }

        return null;
    }

    readonly flows = true;

    plot({ regionFloors, linkPaths, ground, seed }: ICoursePlotInput): IWaterPoint[][] {
        const anchors = WaterCourseKind.orientDownhill(
            BorderRiver.traceContour(regionFloors, ground, BorderRiver.sideAngleOf(regionFloors)),
            ground
        );
        if (anchors.length < 2) return [];

        const source = BorderRiver.fallSourceAbove(anchors[0], ground);
        const points = WaterCourseKind.resampleAlongSpline(source ? [source, ...anchors] : anchors);
        if (points.length < WATER_COURSE.minimumPointCount) return [];

        WaterCourseKind.relaxCourse(points);
        WaterCourseKind.shapeCourseWidth(
            points,
            (point) => WaterCourseKind.crossesCorridor(point, linkPaths),
            new FractalNoise(seed + WATER_COURSE.borderSeedOffset)
        );
        WaterCourseKind.taperCourseEnds(points);
        WaterCourseKind.settleWaterline(points, ground);
        WaterCourseKind.deepenTo(points, ground.border.waterDepth);

        return [points];
    }
}

class Spring extends WaterCourseKind {
    private static generate(
        region: IRegionFloor,
        localSeed: number,
        ground: ISurfaceHeightProbe
    ): IWaterPoint[] | null {
        const noise = new FractalNoise(localSeed);
        const angleNoise = noise.sample(
            region.centerX * SPRING.angleNoiseScale,
            region.centerZ * SPRING.angleNoiseScale,
            1
        );
        const angle = angleNoise * FULL_TURN;
        const offsetDistance =
            Math.min(region.halfWidth, region.halfDepth) * SPRING.centreOffsetRatio;

        const cx = region.centerX + Math.cos(angle) * offsetDistance;
        const cz = region.centerZ + Math.sin(angle) * offsetDistance;

        const radius =
            SPRING.radiusBase +
            noise.sample(cx * SPRING.shapeNoiseScale, cz * SPRING.shapeNoiseScale, 1) *
                SPRING.radiusRange;
        const dirAngle =
            noise.sample(cz * SPRING.shapeNoiseScale, cx * SPRING.shapeNoiseScale, 1) * FULL_TURN;
        const dx = Math.cos(dirAngle);
        const dz = Math.sin(dirAngle);

        const restingElevation = ground.elevationAt(cx, cz) - SPRING.restingDrop;

        const points: IWaterPoint[] = SPRING.anchorReaches.map((reach, index) => ({
            x: cx + dx * (radius * reach),
            z: cz + dz * (radius * reach),
            waterlineElevation: restingElevation,
            halfWidth:
                SPRING.halfWidthRatios[index] > 0
                    ? radius * SPRING.halfWidthRatios[index]
                    : SPRING.rimHalfWidth,
            bedRatio: SPRING.bedRatios[index],
        }));

        const solidPoints = WaterCourseKind.trimToSolidGround(points, ground);
        return solidPoints.length < SPRING.minimumPointCount ? null : solidPoints;
    }

    readonly flows = false;

    plot({ regionFloors, ground, seed, occupiedRegions }: ICoursePlotInput): IWaterPoint[][] {
        const eligibleRegions: number[] = [];
        for (let index = 0; index < regionFloors.length; index += 1) {
            const floor = regionFloors[index];
            if (
                !occupiedRegions.has(index) &&
                floor.halfWidth >= SPRING.minimumRegionHalfSpan &&
                floor.halfDepth >= SPRING.minimumRegionHalfSpan
            )
                eligibleRegions.push(index);
        }

        const courses: IWaterPoint[][] = [];
        for (
            let springIndex = 0;
            springIndex < SPRING.maximumCount && eligibleRegions.length > 0;
            springIndex += 1
        ) {
            const pickSeed = seed + SPRING.seedOffset + springIndex * SPRING.seedStride;
            const listIndex = (Math.abs(pickSeed) + springIndex) % eligibleRegions.length;
            const points = Spring.generate(
                regionFloors[eligibleRegions[listIndex]],
                pickSeed,
                ground
            );
            if (points) courses.push(points);

            eligibleRegions.splice(listIndex, 1);
        }

        return courses;
    }
}

export function plotWaterCourses(
    regionFloors: IRegionFloor[],
    linkPaths: ILinkPath[],
    ground: ISurfaceHeightProbe,
    seed: number,
    planned: IPlannedWater
): IWaterCourse[] {
    if (regionFloors.length === 0) return [];

    const input: ICoursePlotInput = {
        regionFloors,
        linkPaths,
        ground,
        seed,
        occupiedRegions: new Set(planned.dryRegions),
        planned,
    };

    const courses: IWaterCourse[] = [];
    for (const name of ground.border.waterCourses) {
        const kind = WATER_COURSE_KINDS[name];
        const featureId = kind.featureIdOf(planned);
        for (const points of kind.plot(input)) {
            const falls: number[] = [];
            for (let index = 0; index + 1 < points.length; index += 1)
                if (
                    points[index].waterlineElevation - points[index + 1].waterlineElevation >
                    JUMP_CLIMB.stepRise
                )
                    falls.push(index);
            courses.push({
                points,
                flows: kind.flows,
                falls,
                featureId,
                fords: kind.flows ? fordIndicesOf(points, featureId !== null, input) : [],
            });
        }
    }
    return courses;
}

function fordIndicesOf(
    points: readonly IWaterPoint[],
    isRiver: boolean,
    { planned }: ICoursePlotInput
): number[] {
    const indices: number[] = [];
    if (!isRiver) return indices;
    for (const claim of planned.fords) {
        const index = nearestPointIndexOf(points, claim.centerX, claim.centerZ);
        const { x, z } = points[index];
        if (isInsideOrientedBox(x, z, claim, claim.yaw)) indices.push(index);
    }
    return indices;
}

function withinCorridorBounds(x: number, z: number, link: ILinkPath, reach: number): boolean {
    const pad = reach;
    return (
        x >= Math.min(link.fromX, link.toX) - pad &&
        x <= Math.max(link.fromX, link.toX) + pad &&
        z >= Math.min(link.fromZ, link.toZ) - pad &&
        z <= Math.max(link.fromZ, link.toZ) + pad
    );
}

function bandAnchorsOf(band: readonly IFeatureClaim[]): IPlanarPoint[] {
    const endOf = (
        { centerX, centerZ, halfWidth, halfDepth, yaw }: IFeatureClaim,
        sign: number
    ): IPlanarPoint => {
        const reach = sign * (halfWidth - halfDepth);
        return { x: centerX + Math.cos(yaw) * reach, z: centerZ - Math.sin(yaw) * reach };
    };
    return [endOf(band[0], -1), ...band.map((claim) => endOf(claim, 1))];
}

export function isCliffCorridor(corridor: {
    readonly fromElevation: number;
    readonly toElevation: number;
}): boolean {
    return !(Math.abs(corridor.toElevation - corridor.fromElevation) <= JUMP_CLIMB.stepRise);
}

const WATER_COURSE_KINDS: Record<WaterCourseName, WaterCourseKind> = {
    routeRiver: new RouteRiver(),
    borderRiver: new BorderRiver(),
    spring: new Spring(),
};

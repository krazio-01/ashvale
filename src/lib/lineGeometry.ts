import type { Vector2Tuple } from "three";
import { clamp, smoothCurveValue, horizontalDistance, type IPlanarPoint } from "@/lib/helpers";

export interface ISegmentFrame {
    alongX: number;
    alongZ: number;
    acrossX: number;
    acrossZ: number;
    length: number;
}

export function triangleArea(
    positions: ArrayLike<number>,
    first: number,
    second: number,
    third: number
): number {
    const edgeX = positions[second] - positions[first];
    const edgeY = positions[second + 1] - positions[first + 1];
    const edgeZ = positions[second + 2] - positions[first + 2];
    const otherX = positions[third] - positions[first];
    const otherY = positions[third + 1] - positions[first + 1];
    const otherZ = positions[third + 2] - positions[first + 2];
    const crossX = edgeY * otherZ - edgeZ * otherY;
    const crossY = edgeZ * otherX - edgeX * otherZ;
    const crossZ = edgeX * otherY - edgeY * otherX;
    return Math.sqrt(crossX * crossX + crossY * crossY + crossZ * crossZ) * 0.5;
}

export function segmentProjectionRatio(
    pointX: number,
    pointZ: number,
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number
): number {
    return projectionRatio(pointX - fromX, pointZ - fromZ, toX - fromX, toZ - fromZ);
}

function projectionRatio(offsetX: number, offsetZ: number, spanX: number, spanZ: number): number {
    const lengthSquared = spanX * spanX + spanZ * spanZ;
    return lengthSquared > 0 ? clamp((offsetX * spanX + offsetZ * spanZ) / lengthSquared, 0, 1) : 0;
}

export function closestPointOnSegment(
    pointX: number,
    pointZ: number,
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    target: Vector2Tuple
): Vector2Tuple {
    const spanX = toX - fromX;
    const spanZ = toZ - fromZ;
    const along = projectionRatio(pointX - fromX, pointZ - fromZ, spanX, spanZ);
    target[0] = fromX + along * spanX;
    target[1] = fromZ + along * spanZ;
    return target;
}

function distanceToSegmentSquared(
    pointX: number,
    pointZ: number,
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number
): number {
    const spanX = toX - fromX;
    const spanZ = toZ - fromZ;
    const along = projectionRatio(pointX - fromX, pointZ - fromZ, spanX, spanZ);
    const gapX = pointX - (fromX + along * spanX);
    const gapZ = pointZ - (fromZ + along * spanZ);

    return gapX * gapX + gapZ * gapZ;
}

export function isNearSegment(
    pointX: number,
    pointZ: number,
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    reach: number
): boolean {
    if (
        pointX < Math.min(fromX, toX) - reach ||
        pointX > Math.max(fromX, toX) + reach ||
        pointZ < Math.min(fromZ, toZ) - reach ||
        pointZ > Math.max(fromZ, toZ) + reach
    )
        return false;
    return distanceToSegmentSquared(pointX, pointZ, fromX, fromZ, toX, toZ) < reach * reach;
}

export function distanceToPolylineSquared(
    pointX: number,
    pointZ: number,
    points: readonly Vector2Tuple[]
): number {
    if (points.length < 2) return Infinity;
    let nearest = Infinity;
    let [fromX, fromZ] = points[0];
    for (let index = 1; index < points.length; index += 1) {
        const [toX, toZ] = points[index];
        nearest = Math.min(
            nearest,
            distanceToSegmentSquared(pointX, pointZ, fromX, fromZ, toX, toZ)
        );
        if (nearest === 0) return 0;
        fromX = toX;
        fromZ = toZ;
    }
    return nearest;
}

export function distanceToSegment(
    pointX: number,
    pointZ: number,
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number
): number {
    return Math.sqrt(distanceToSegmentSquared(pointX, pointZ, fromX, fromZ, toX, toZ));
}

export function resampleSmoothPath<Point extends IPlanarPoint, Output>(
    points: readonly Point[],
    pointSpacing: number,
    createPoint: (x: number, z: number, start: Point, end: Point, travelRatio: number) => Output,
    copyLastPoint: (last: Point) => Output
): Output[] {
    const resampled: Output[] = [];

    for (let index = 0; index < points.length - 1; index += 1) {
        const start = points[index];
        const end = points[index + 1];
        const before = points[index - 1] ?? start;
        const after = points[index + 2] ?? end;
        const steps = Math.max(Math.ceil(horizontalDistance(start, end) / pointSpacing), 1);

        for (let step = 0; step < steps; step += 1) {
            const travelRatio = step / steps;
            resampled.push(
                createPoint(
                    smoothCurveValue(before.x, start.x, end.x, after.x, travelRatio),
                    smoothCurveValue(before.z, start.z, end.z, after.z, travelRatio),
                    start,
                    end,
                    travelRatio
                )
            );
        }
    }

    const last = points[points.length - 1];
    if (last) resampled.push(copyLastPoint(last));
    return resampled;
}

export function accumulatePathLengths(
    points: readonly IPlanarPoint[],
    out: Float32Array | Float64Array
): number {
    let travelled = 0;
    if (points.length > 0) out[0] = 0;

    for (let index = 1; index < points.length; index += 1) {
        const point = points[index];
        const previous = points[index - 1];
        travelled += horizontalDistance(previous, point);
        out[index] = travelled;
    }

    return travelled;
}

export function pathDirectionAt(
    points: readonly IPlanarPoint[],
    index: number,
    out: IPlanarPoint
): IPlanarPoint {
    const point = points[index];
    const previous = points[index - 1] ?? point;
    const next = points[index + 1] ?? point;
    const spanX = next.x - previous.x;
    const spanZ = next.z - previous.z;
    const length = Math.hypot(spanX, spanZ) || 1;
    out.x = spanX / length;
    out.z = spanZ / length;
    return out;
}

export function segmentFrame(
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number
): ISegmentFrame {
    const spanX = toX - fromX;
    const spanZ = toZ - fromZ;
    const length = Math.hypot(spanX, spanZ);
    const divisor = length || 1;
    const alongX = spanX / divisor;
    const alongZ = spanZ / divisor;
    return { alongX, alongZ, acrossX: -alongZ, acrossZ: alongX, length };
}

export function nearestPointIndexOf(points: readonly IPlanarPoint[], x: number, z: number): number {
    let nearestIndex = -1;
    let nearestDistance = Infinity;
    for (let index = 0; index < points.length; index += 1) {
        const point = points[index];
        const gapX = point.x - x;
        const gapZ = point.z - z;
        const distance = gapX * gapX + gapZ * gapZ;
        if (distance >= nearestDistance) continue;
        if (distance === 0) return index;
        nearestIndex = index;
        nearestDistance = distance;
    }
    return nearestIndex;
}

export function segmentCrossingShare(
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    otherFromX: number,
    otherFromZ: number,
    otherToX: number,
    otherToZ: number
): number | null {
    const spanX = toX - fromX;
    const spanZ = toZ - fromZ;
    const otherX = otherToX - otherFromX;
    const otherZ = otherToZ - otherFromZ;
    const denominator = spanX * otherZ - spanZ * otherX;
    if (denominator === 0) return null;
    const gapX = otherFromX - fromX;
    const gapZ = otherFromZ - fromZ;
    const share = (gapX * otherZ - gapZ * otherX) / denominator;
    if (!(share >= 0 && share <= 1)) return null;
    const otherShare = (gapX * spanZ - gapZ * spanX) / denominator;
    return otherShare >= 0 && otherShare <= 1 ? share : null;
}

export function yawFrame(yaw: number): ISegmentFrame {
    return segmentFrame(0, 0, Math.sin(yaw), Math.cos(yaw));
}

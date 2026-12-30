import type { Vector2Tuple } from "three";
import type {
    IRegionBox,
    IEdgeLane,
    IEdgeStrip,
    IOrientedBox,
    IBoxFrame,
    ICutOutlineSpec,
    StampRole,
} from "@/types/world";
import { metresToUnits, STAMP_STYLE } from "@/constants/world";
import { smoothstep } from "@/lib/helpers";
import { edgeNoiseShare, type FractalNoise } from "@/lib/noise";

export const BOX_CORNERS: readonly Vector2Tuple[] = [
    [-1, -1],
    [-1, 1],
    [1, -1],
    [1, 1],
];

export const AXIS_DIRECTIONS: readonly [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
];

const EDGE_SEARCH_STEPS = 14;

export class CutOutline {
    readonly growth: number;
    private readonly centerX: number;
    private readonly centerZ: number;
    private readonly reach: IBoxFrame;
    private readonly cosine: number;
    private readonly sine: number;
    private readonly halfWidth: number;
    private readonly halfDepth: number;
    private readonly cornerRadius: number;
    private readonly bulge: number;
    readonly outerReach: number;
    private readonly outerGrowth: number;
    private readonly outerNoiseScale: number;
    private readonly faceSide: number;
    private readonly laneEdge: number;
    private readonly laneBlend: number;

    constructor(
        spec: ICutOutlineSpec,
        private readonly noise: FractalNoise,
        readonly noiseScale: number
    ) {
        this.growth = spec.growth;
        this.centerX = spec.centerX;
        this.centerZ = spec.centerZ;
        this.cosine = spec.cosine;
        this.sine = spec.sine;
        this.halfWidth = spec.halfWidth;
        this.halfDepth = spec.halfDepth;
        this.cornerRadius = spec.cornerRadius;
        this.bulge = roundedBoxBulge(spec.cornerRadius);
        this.outerReach = cutOuterReach(spec.growth, spec.outerGrowth, spec.cornerRadius);
        this.outerGrowth = spec.outerGrowth;
        this.outerNoiseScale = spec.outerNoiseScale;
        this.faceSide = spec.faceSide;
        this.laneEdge = spec.laneEdge;
        this.laneBlend = spec.laneBlend;
        this.reach = {
            centerX: spec.centerX,
            centerZ: spec.centerZ,
            halfWidth: spec.halfWidth + this.outerReach,
            halfDepth: spec.halfDepth + this.outerReach,
            cosine: spec.cosine,
            sine: spec.sine,
        };
    }

    noiseAt(x: number, z: number): number {
        return this.noise.sampleEdge(x, z, this.noiseScale);
    }

    reachesBox(box: IBoxFrame, spacing: number): boolean {
        if (boxFrameGap(box, this.reach) > 0) return false;
        const acrossSteps = Math.max(1, Math.ceil((box.halfWidth * 2) / spacing));
        const alongSteps = Math.max(1, Math.ceil((box.halfDepth * 2) / spacing));
        for (let acrossStep = 0; acrossStep <= acrossSteps; acrossStep += 1) {
            const across = box.halfWidth * ((acrossStep / acrossSteps) * 2 - 1);
            const rowX = box.centerX + across * box.cosine;
            const rowZ = box.centerZ - across * box.sine;
            for (let alongStep = 0; alongStep <= alongSteps; alongStep += 1) {
                const along = box.halfDepth * ((alongStep / alongSteps) * 2 - 1);
                const x = rowX + along * box.sine;
                const z = rowZ + along * box.cosine;
                if (this.distanceAt(x, z) < 0) return true;
            }
        }
        return false;
    }

    distanceAt(x: number, z: number): number {
        const noise = this.growth === 0 ? 0 : this.noiseAt(x, z);
        return this.signedDistanceAt(x - this.centerX, z - this.centerZ, noise);
    }

    edgeAcrossAt(along: number, side: number, inset: number): number | null {
        const travel = this.edgeAlongRay(
            this.centerX + along * this.sine,
            this.centerZ + along * this.cosine,
            side * this.cosine,
            -side * this.sine,
            0,
            this.halfWidth + this.outerReach + inset,
            inset
        );
        return travel === null ? null : travel * side;
    }

    edgeAlongRay(
        fromX: number,
        fromZ: number,
        directionX: number,
        directionZ: number,
        insideTravel: number,
        outsideTravel: number,
        inset: number
    ): number | null {
        const gapAt = (travel: number): number =>
            this.distanceAt(fromX + directionX * travel, fromZ + directionZ * travel) - inset;
        let inside = insideTravel;
        let outside = outsideTravel;
        if (gapAt(inside) >= 0 || gapAt(outside) <= 0) return null;

        for (let step = 0; step < EDGE_SEARCH_STEPS; step += 1) {
            const middle = (inside + outside) / 2;
            if (gapAt(middle) < 0) inside = middle;
            else outside = middle;
        }
        return (inside + outside) / 2;
    }

    signedDistanceAt(offsetX: number, offsetZ: number, noise: number): number {
        const across = offsetX * this.cosine - offsetZ * this.sine;
        const along = offsetX * this.sine + offsetZ * this.cosine;
        const growth =
            this.growth === 0
                ? 0
                : this.growth *
                  edgeNoiseShare(noise) *
                  smoothstep(this.laneEdge, this.laneEdge + this.laneBlend, Math.abs(across));
        let outerGrowth = 0;
        if (this.outerGrowth !== 0) {
            const outerShare =
                this.faceSide === 0 ? 1 : smoothstep(0, this.halfWidth, -this.faceSide * across);
            if (outerShare > 0)
                outerGrowth =
                    this.outerGrowth *
                    outerShare *
                    edgeNoiseShare(
                        this.noise.sampleEdge(
                            this.centerX + offsetX,
                            this.centerZ + offsetZ,
                            this.outerNoiseScale
                        )
                    );
        }
        const margin = growth + outerGrowth + this.bulge;
        return signedDistanceToRoundedBox(
            across,
            along,
            this.halfWidth + margin,
            this.halfDepth + margin,
            this.cornerRadius
        );
    }
}

export function edgeStripOf(
    box: IRegionBox,
    [outwardX, outwardZ]: readonly [number, number],
    lipReach: number,
    widthShare: number,
    isGuarded: boolean,
    lane: IEdgeLane | null
): IEdgeStrip {
    const spreadX = Math.abs(outwardX);
    const spreadZ = Math.abs(outwardZ);
    const reach = spreadX * box.halfWidth + spreadZ * box.halfDepth + lipReach;
    const lateral = lane?.lateral ?? 0;
    return {
        lipX: box.centerX + outwardX * reach - outwardZ * lateral,
        lipZ: box.centerZ + outwardZ * reach + outwardX * lateral,
        outwardX,
        outwardZ,
        halfWidth:
            lane?.halfWidth ?? (spreadZ * box.halfWidth + spreadX * box.halfDepth) * widthShare,
        isGuarded,
    };
}

export function boxFromCentreAndSize(centre: Vector2Tuple, size: Vector2Tuple): IRegionBox {
    return {
        centerX: centre[0],
        centerZ: centre[1],
        halfWidth: size[0] / 2,
        halfDepth: size[1] / 2,
    };
}

export function boxReach(halfWidth: number, halfDepth: number): number {
    if (halfWidth === 0) return Math.abs(halfDepth);
    if (halfDepth === 0) return Math.abs(halfWidth);
    return Math.hypot(halfWidth, halfDepth);
}

export function boxEdgeTravel(
    [width, depth]: Vector2Tuple,
    directionX: number,
    directionZ: number
): number {
    return Math.min(width / 2 / Math.abs(directionX), depth / 2 / Math.abs(directionZ));
}

export function yawedPointX(
    originX: number,
    offsetX: number,
    offsetZ: number,
    cosine: number,
    sine: number
): number {
    return originX + offsetX * cosine + offsetZ * sine;
}

export function yawedPointZ(
    originZ: number,
    offsetX: number,
    offsetZ: number,
    cosine: number,
    sine: number
): number {
    return originZ - offsetX * sine + offsetZ * cosine;
}

export function boxCorners(
    { centerX, centerZ, halfWidth, halfDepth }: IRegionBox,
    yaw: number
): Vector2Tuple[] {
    const cosine = Math.cos(yaw);
    const sine = Math.sin(yaw);
    return BOX_CORNERS.map(([sideX, sideZ]): Vector2Tuple => {
        const offsetX = sideX * halfWidth;
        const offsetZ = sideZ * halfDepth;
        return [
            yawedPointX(centerX, offsetX, offsetZ, cosine, sine),
            yawedPointZ(centerZ, offsetX, offsetZ, cosine, sine),
        ];
    });
}

export function orientedBoundsOf(boxes: readonly IOrientedBox[], yaw: number): IOrientedBox {
    if (boxes.length === 0)
        return { box: { centerX: 0, centerZ: 0, halfWidth: 0, halfDepth: 0 }, yaw };

    const cosine = Math.cos(yaw);
    const sine = Math.sin(yaw);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (const { box, yaw: boxYaw } of boxes) {
        const centerX = box.centerX * cosine - box.centerZ * sine;
        const centerZ = box.centerX * sine + box.centerZ * cosine;
        const relativeYaw = boxYaw - yaw;
        const across = Math.abs(Math.cos(relativeYaw));
        const along = Math.abs(Math.sin(relativeYaw));
        const reachX = box.halfWidth * across + box.halfDepth * along;
        const reachZ = box.halfWidth * along + box.halfDepth * across;
        minX = Math.min(minX, centerX - reachX);
        maxX = Math.max(maxX, centerX + reachX);
        minZ = Math.min(minZ, centerZ - reachZ);
        maxZ = Math.max(maxZ, centerZ + reachZ);
    }

    const centerX = (minX + maxX) / 2;
    const centerZ = (minZ + maxZ) / 2;
    return {
        box: {
            centerX: centerX * cosine + centerZ * sine,
            centerZ: -centerX * sine + centerZ * cosine,
            halfWidth: (maxX - minX) / 2,
            halfDepth: (maxZ - minZ) / 2,
        },
        yaw,
    };
}

export function boxYawAlong(directionX: number, directionZ: number): number {
    return -Math.atan2(directionZ, directionX);
}

export function boxFrameOf(box: IRegionBox, yaw: number): IBoxFrame {
    return { ...box, cosine: Math.cos(yaw), sine: Math.sin(yaw) };
}

export function boxFrameGap(first: IBoxFrame, second: IBoxFrame): number {
    const dx = second.centerX - first.centerX;
    const dz = second.centerZ - first.centerZ;
    if (
        axisSeparation(first, second, dx, dz, first.cosine, -first.sine) <= 0 &&
        axisSeparation(first, second, dx, dz, first.sine, first.cosine) <= 0 &&
        axisSeparation(first, second, dx, dz, second.cosine, -second.sine) <= 0 &&
        axisSeparation(first, second, dx, dz, second.sine, second.cosine) <= 0
    )
        return 0;
    return Math.min(nearestCornerGap(first, second), nearestCornerGap(second, first));
}

export function boundsOfBand(points: readonly Vector2Tuple[], pad: number): IRegionBox {
    if (!points.length) return { centerX: 0, centerZ: 0, halfWidth: 0, halfDepth: 0 };
    let minX = Infinity,
        maxX = -Infinity,
        minZ = Infinity,
        maxZ = -Infinity;
    for (const [x, z] of points) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
    }
    return {
        centerX: (minX + maxX) / 2,
        centerZ: (minZ + maxZ) / 2,
        halfWidth: (maxX - minX) / 2 + pad,
        halfDepth: (maxZ - minZ) / 2 + pad,
    };
}

function projectedReach(box: IBoxFrame, axisX: number, axisZ: number): number {
    return (
        box.halfWidth * Math.abs(axisX * box.cosine - axisZ * box.sine) +
        box.halfDepth * Math.abs(axisX * box.sine + axisZ * box.cosine)
    );
}

function axisSeparation(
    first: IBoxFrame,
    second: IBoxFrame,
    dx: number,
    dz: number,
    axisX: number,
    axisZ: number
): number {
    return (
        Math.abs(dx * axisX + dz * axisZ) -
        projectedReach(first, axisX, axisZ) -
        projectedReach(second, axisX, axisZ)
    );
}

function nearestCornerGap(from: IBoxFrame, to: IBoxFrame): number {
    let nearest = Infinity;
    for (let corner = 0; corner < BOX_CORNERS.length; corner += 1) {
        const offsetX = BOX_CORNERS[corner][0] * from.halfWidth;
        const offsetZ = BOX_CORNERS[corner][1] * from.halfDepth;
        nearest = Math.min(
            nearest,
            distanceOutsideOrientedBox(
                yawedPointX(from.centerX, offsetX, offsetZ, from.cosine, from.sine) - to.centerX,
                yawedPointZ(from.centerZ, offsetX, offsetZ, from.cosine, from.sine) - to.centerZ,
                to.cosine,
                to.sine,
                to.halfWidth,
                to.halfDepth
            )
        );
    }
    return nearest;
}

export function boxExtents(
    halfWidth: number,
    halfDepth: number,
    cosine: number,
    sine: number
): Vector2Tuple {
    const across = Math.abs(cosine);
    const along = Math.abs(sine);
    return [halfWidth * across + halfDepth * along, halfWidth * along + halfDepth * across];
}

export function distanceOutsideBox(
    x: number,
    z: number,
    centerX: number,
    centerZ: number,
    halfWidth: number,
    halfDepth: number
): number {
    return roundedOutsideDistance(
        Math.abs(x - centerX) - halfWidth,
        Math.abs(z - centerZ) - halfDepth
    );
}

export function distanceOutsideOrientedBox(
    gapX: number,
    gapZ: number,
    cosine: number,
    sine: number,
    halfWidth: number,
    halfDepth: number
): number {
    return distanceOutsideBox(
        gapX * cosine - gapZ * sine,
        gapX * sine + gapZ * cosine,
        0,
        0,
        halfWidth,
        halfDepth
    );
}

export function roundedBoxBulge(radius: number): number {
    return radius * (1 - Math.SQRT1_2);
}

function cutOuterReach(growth: number, outerGrowth: number, cornerRadius: number): number {
    return Math.max(growth, 0) + outerGrowth + roundedBoxBulge(cornerRadius);
}

export function distanceOutsideBoxFrame(x: number, z: number, frame: IBoxFrame): number {
    return distanceOutsideOrientedBox(
        x - frame.centerX,
        z - frame.centerZ,
        frame.cosine,
        frame.sine,
        frame.halfWidth,
        frame.halfDepth
    );
}

export function isInsideBoxFrame(x: number, z: number, frame: IBoxFrame): boolean {
    return containsPoint(x, z, frame, frame.cosine, frame.sine);
}

export function isInsideOrientedBox(x: number, z: number, box: IRegionBox, yaw: number): boolean {
    return containsPoint(x, z, box, Math.cos(yaw), Math.sin(yaw));
}

function containsPoint(
    x: number,
    z: number,
    { centerX, centerZ, halfWidth, halfDepth }: IRegionBox,
    cosine: number,
    sine: number
): boolean {
    const dx = x - centerX;
    const dz = z - centerZ;
    return (
        Math.abs(dx * cosine - dz * sine) <= halfWidth &&
        Math.abs(dx * sine + dz * cosine) <= halfDepth
    );
}

export function cutShapeOf(
    role: StampRole,
    halfWidth: number,
    halfDepth: number
): {
    growth: number;
    outerGrowth: number;
    outerNoiseScale: number;
    cornerRadius: number;
    bulge: number;
    outerReach: number;
} {
    const style = STAMP_STYLE[role];
    const growth = metresToUnits(style.growthMetres);
    const outerGrowth = style.outerGrowthShare * halfWidth;
    const cornerRadius = Math.min(metresToUnits(style.cornerMetres), halfWidth, halfDepth);
    return {
        growth,
        outerGrowth,
        outerNoiseScale:
            style.outerWavelengthShare > 0 ? 1 / (style.outerWavelengthShare * halfDepth) : 0,
        cornerRadius,
        bulge: roundedBoxBulge(cornerRadius),
        outerReach: cutOuterReach(growth, outerGrowth, cornerRadius),
    };
}

function roundedOutsideDistance(acrossGap: number, alongGap: number): number {
    const across = Math.max(acrossGap, 0);
    const along = Math.max(alongGap, 0);
    if (across === 0) return along;
    if (along === 0) return across;
    return Math.hypot(across, along);
}

function signedDistanceToRoundedBox(
    across: number,
    along: number,
    halfWidth: number,
    halfDepth: number,
    radius: number
): number {
    const acrossGap = Math.abs(across) - (halfWidth - radius);
    const alongGap = Math.abs(along) - (halfDepth - radius);
    return (
        roundedOutsideDistance(acrossGap, alongGap) +
        Math.min(Math.max(acrossGap, alongGap), 0) -
        radius
    );
}

export function segmentInsideBoxRange(
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    box: IRegionBox
): [number, number] | null {
    let enter = 0;
    let exit = 1;
    const spanX = toX - fromX;
    if (spanX === 0) {
        if (Math.abs(fromX - box.centerX) > box.halfWidth) return null;
    } else {
        const first = (box.centerX - box.halfWidth - fromX) / spanX;
        const second = (box.centerX + box.halfWidth - fromX) / spanX;
        enter = Math.max(enter, Math.min(first, second));
        exit = Math.min(exit, Math.max(first, second));
        if (enter >= exit) return null;
    }

    const spanZ = toZ - fromZ;
    if (spanZ === 0) {
        if (Math.abs(fromZ - box.centerZ) > box.halfDepth) return null;
    } else {
        const first = (box.centerZ - box.halfDepth - fromZ) / spanZ;
        const second = (box.centerZ + box.halfDepth - fromZ) / spanZ;
        enter = Math.max(enter, Math.min(first, second));
        exit = Math.min(exit, Math.max(first, second));
    }
    return enter < exit ? [enter, exit] : null;
}

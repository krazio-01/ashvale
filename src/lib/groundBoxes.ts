import type { Vector2Tuple } from "three";
import type {
    IRegionBox,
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
        this.outerReach = cutOuterReach(spec.growth, spec.cornerRadius);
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
            for (let alongStep = 0; alongStep <= alongSteps; alongStep += 1) {
                const along = box.halfDepth * ((alongStep / alongSteps) * 2 - 1);
                const x = box.centerX + across * box.cosine + along * box.sine;
                const z = box.centerZ - across * box.sine + along * box.cosine;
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
        const margin = growth + this.bulge;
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
    isGuarded: boolean
): IEdgeStrip {
    const spreadX = Math.abs(outwardX);
    const spreadZ = Math.abs(outwardZ);
    const reach = spreadX * box.halfWidth + spreadZ * box.halfDepth + lipReach;
    return {
        lipX: box.centerX + outwardX * reach,
        lipZ: box.centerZ + outwardZ * reach,
        outwardX,
        outwardZ,
        halfWidth: (spreadZ * box.halfWidth + spreadX * box.halfDepth) * widthShare,
        isGuarded,
    };
}

export function stripAlongAt(strip: IEdgeStrip, x: number, z: number): number {
    return (x - strip.lipX) * strip.outwardX + (z - strip.lipZ) * strip.outwardZ;
}

export function stripAcrossAt(strip: IEdgeStrip, x: number, z: number): number {
    return Math.abs((z - strip.lipZ) * strip.outwardX - (x - strip.lipX) * strip.outwardZ);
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
    return Math.hypot(halfWidth, halfDepth);
}

export function boxEdgeTravel(
    [width, depth]: Vector2Tuple,
    directionX: number,
    directionZ: number
): number {
    return Math.min(width / 2 / Math.abs(directionX), depth / 2 / Math.abs(directionZ));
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
            centerX + offsetX * cosine + offsetZ * sine,
            centerZ - offsetX * sine + offsetZ * cosine,
        ];
    });
}

export function orientedBoundsOf(boxes: readonly IOrientedBox[], yaw: number): IOrientedBox {
    const cosine = Math.cos(yaw);
    const sine = Math.sin(yaw);
    let minRotatedX = Infinity,
        maxRotatedX = -Infinity,
        minRotatedZ = Infinity,
        maxRotatedZ = -Infinity;
    for (const { box, yaw: boxYaw } of boxes)
        for (const [x, z] of boxCorners(box, boxYaw)) {
            const rotatedX = x * cosine - z * sine,
                rotatedZ = x * sine + z * cosine;
            minRotatedX = Math.min(minRotatedX, rotatedX);
            maxRotatedX = Math.max(maxRotatedX, rotatedX);
            minRotatedZ = Math.min(minRotatedZ, rotatedZ);
            maxRotatedZ = Math.max(maxRotatedZ, rotatedZ);
        }
    const centreRotatedX = (minRotatedX + maxRotatedX) / 2;
    const centreRotatedZ = (minRotatedZ + maxRotatedZ) / 2;
    return {
        box: {
            centerX: centreRotatedX * cosine + centreRotatedZ * sine,
            centerZ: -centreRotatedX * sine + centreRotatedZ * cosine,
            halfWidth: (maxRotatedX - minRotatedX) / 2,
            halfDepth: (maxRotatedZ - minRotatedZ) / 2,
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
    const separation = Math.max(
        axisSeparation(first, second, first.cosine, -first.sine),
        axisSeparation(first, second, first.sine, first.cosine),
        axisSeparation(first, second, second.cosine, -second.sine),
        axisSeparation(first, second, second.sine, second.cosine)
    );
    if (separation <= 0) return 0;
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

function axisSeparation(first: IBoxFrame, second: IBoxFrame, axisX: number, axisZ: number): number {
    return (
        Math.abs(
            (second.centerX - first.centerX) * axisX + (second.centerZ - first.centerZ) * axisZ
        ) -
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
                from.centerX + offsetX * from.cosine + offsetZ * from.sine - to.centerX,
                from.centerZ - offsetX * from.sine + offsetZ * from.cosine - to.centerZ,
                to.cosine,
                to.sine,
                to.halfWidth,
                to.halfDepth
            )
        );
    }
    return nearest;
}

export function scaledBox(box: IRegionBox, ratio: number): IRegionBox {
    return {
        centerX: box.centerX,
        centerZ: box.centerZ,
        halfWidth: box.halfWidth * ratio,
        halfDepth: box.halfDepth * ratio,
    };
}

export function distanceOutsideBox(
    x: number,
    z: number,
    centerX: number,
    centerZ: number,
    halfWidth: number,
    halfDepth: number
): number {
    const outsideX = Math.max(Math.abs(x - centerX) - halfWidth, 0);
    const outsideZ = Math.max(Math.abs(z - centerZ) - halfDepth, 0);

    return Math.hypot(outsideX, outsideZ);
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

function cutOuterReach(growth: number, cornerRadius: number): number {
    return Math.max(growth, 0) + roundedBoxBulge(cornerRadius);
}

export function isInsideOrientedBox(x: number, z: number, box: IRegionBox, yaw: number): boolean {
    return (
        distanceOutsideOrientedBox(
            x - box.centerX,
            z - box.centerZ,
            Math.cos(yaw),
            Math.sin(yaw),
            box.halfWidth,
            box.halfDepth
        ) <= 0
    );
}

export function cutShapeOf(
    role: StampRole,
    halfWidth: number,
    halfDepth: number
): { growth: number; cornerRadius: number; bulge: number; outerReach: number } {
    const style = STAMP_STYLE[role];
    const growth = metresToUnits(style.growthMetres);
    const cornerRadius = Math.min(metresToUnits(style.cornerMetres), halfWidth, halfDepth);
    return {
        growth,
        cornerRadius,
        bulge: roundedBoxBulge(cornerRadius),
        outerReach: cutOuterReach(growth, cornerRadius),
    };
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
        Math.hypot(Math.max(acrossGap, 0), Math.max(alongGap, 0)) +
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
    const axes: [number, number, number, number][] = [
        [fromX, toX - fromX, box.centerX, box.halfWidth],
        [fromZ, toZ - fromZ, box.centerZ, box.halfDepth],
    ];
    for (const [start, span, centre, half] of axes) {
        if (span === 0) {
            if (Math.abs(start - centre) > half) return null;
            continue;
        }
        const first = (centre - half - start) / span;
        const second = (centre + half - start) / span;
        enter = Math.max(enter, Math.min(first, second));
        exit = Math.min(exit, Math.max(first, second));
    }
    return enter < exit ? [enter, exit] : null;
}

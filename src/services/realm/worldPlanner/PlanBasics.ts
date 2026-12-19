import { boxFrameGap, boxEdgeTravel, boxFromCentreAndSize, boxYawAlong } from "@/lib/groundBoxes";
import { FEATURE_CONTRACTS, hillHalfReachOf, RIVER_BAND_HALF_WIDTH } from "@/constants/realm";
import type { IChapterRegion } from "@/types/realm";
import type { IRegionBox } from "@/types/world";
import { segmentFrame, segmentCrossingShare } from "@/lib/lineGeometry";
import { lerp } from "@/lib/helpers";
import type {
    IClaimEntry,
    ILinkPlan,
    ILaneGeometry,
    BandClaim,
    IRoomPlan,
} from "@/services/realm/worldPlanner/WorldPlanner";

export class ClaimSpace {
    readonly entries: IClaimEntry[] = [];
    readonly drops: IClaimEntry[] = [];

    add(entry: IClaimEntry): number {
        this.entries.push(entry);
        return this.entries.length - 1;
    }

    isClear(candidate: IClaimEntry, skip = -1): boolean {
        for (let index = 0; index < this.entries.length; index += 1)
            if (index !== skip && ClaimSpace.blocks(candidate, this.entries[index])) return false;
        for (const drop of this.drops) if (ClaimSpace.blocks(candidate, drop)) return false;
        return true;
    }

    private static blocks(candidate: IClaimEntry, other: IClaimEntry): boolean {
        if (sharesEnd(candidate, other)) return false;
        const clearance = Math.min(candidate.clearance, other.clearance);
        const gapX = candidate.frame.centerX - other.frame.centerX;
        const gapZ = candidate.frame.centerZ - other.frame.centerZ;
        const distanceSquared = gapX * gapX + gapZ * gapZ;
        const combinedReach = candidate.reach + other.reach;
        const reach = combinedReach + clearance;
        if (distanceSquared >= reach * reach) return false;

        const required = isLinkedRoomPair(candidate, other) ? 0 : clearance;
        if (required === 0 && distanceSquared >= combinedReach * combinedReach) return false;
        const gap = boxFrameGap(candidate.frame, other.frame);
        return gap <= 0 || gap < required;
    }
}

export function roomFloorOf({ mapPosition, floorSize }: IChapterRegion): IRegionBox {
    return boxFromCentreAndSize(mapPosition, floorSize);
}

export function laneHalfWidthOf(link: ILinkPlan): number {
    const traversal = link.kind === null ? null : FEATURE_CONTRACTS[link.kind].traversal;
    return Math.max(
        link.link.laneWidth / 2,
        traversal?.laneHalfWidth ?? 0,
        link.hill ? hillHalfReachOf(link.hill) : 0
    );
}

function edgePointOf(
    region: IChapterRegion,
    directionX: number,
    directionZ: number
): [number, number] {
    const travel = boxEdgeTravel(region.floorSize, directionX, directionZ);
    return [
        region.mapPosition[0] + directionX * travel,
        region.mapPosition[1] + directionZ * travel,
    ];
}

export function laneGeometryOf({ from, to }: ILinkPlan): ILaneGeometry {
    const [fromX, fromZ] = from.region.mapPosition;
    const [toX, toZ] = to.region.mapPosition;
    const { alongX: directionX, alongZ: directionZ } = segmentFrame(fromX, fromZ, toX, toZ);
    const fromPoint = edgePointOf(from.region, directionX, directionZ);
    const toPoint = edgePointOf(to.region, -directionX, -directionZ);
    return {
        fromPoint,
        toPoint,
        directionX,
        directionZ,
        length: Math.hypot(toPoint[0] - fromPoint[0], toPoint[1] - fromPoint[1]),
    };
}

export function stepOf({ from, to }: ILinkPlan): number {
    return to.region.level - from.region.level;
}

export function bandClaimOf(
    [fromX, fromZ]: [number, number],
    [toX, toZ]: [number, number]
): BandClaim {
    const { alongX, alongZ, length } = segmentFrame(fromX, fromZ, toX, toZ);
    return {
        shape: "band",
        yaw: boxYawAlong(alongX, alongZ),
        use: "water",
        centerX: (fromX + toX) / 2,
        centerZ: (fromZ + toZ) / 2,
        halfWidth: length / 2 + RIVER_BAND_HALF_WIDTH,
        halfDepth: RIVER_BAND_HALF_WIDTH,
    };
}

export function fordClaimOf(
    link: ILinkPlan,
    anchors: readonly [number, number][]
): BandClaim | null {
    const { fromPoint, toPoint, directionX, directionZ } = laneGeometryOf(link);
    let ford: BandClaim | null = null;
    for (let index = 1; index < anchors.length; index += 1) {
        const [fromX, fromZ] = anchors[index - 1];
        const [toX, toZ] = anchors[index];
        const share = segmentCrossingShare(
            fromX,
            fromZ,
            toX,
            toZ,
            fromPoint[0],
            fromPoint[1],
            toPoint[0],
            toPoint[1]
        );
        if (share === null) continue;
        const { alongX, alongZ } = segmentFrame(fromX, fromZ, toX, toZ);
        const across = Math.abs(alongX * directionZ - alongZ * directionX);
        if (ford !== null || across < Math.abs(alongX * directionX + alongZ * directionZ))
            return null;
        ford = {
            shape: "box",
            yaw: boxYawAlong(directionX, directionZ),
            use: "water",
            centerX: lerp(fromX, toX, share),
            centerZ: lerp(fromZ, toZ, share),
            halfWidth: RIVER_BAND_HALF_WIDTH / across,
            halfDepth: laneHalfWidthOf(link),
        };
    }
    return ford;
}

export function roomSizeOrder(first: IRoomPlan, second: IRoomPlan): number {
    return (
        Math.max(...second.region.floorSize) - Math.max(...first.region.floorSize) ||
        first.seed - second.seed
    );
}

export function canOpenEdge({ kind, outward }: IRoomPlan): boolean {
    return outward === null && FEATURE_CONTRACTS[kind].placement.edge !== "never";
}

export function sharesEnd(first: IClaimEntry, second: IClaimEntry): boolean {
    if (!first.isLane && !second.isLane) return false;
    return (
        first.first === second.first ||
        first.first === second.second ||
        first.second === second.first ||
        first.second === second.second
    );
}

export function isLinkedRoomPair(first: IClaimEntry, second: IClaimEntry): boolean {
    return (
        !first.isLane &&
        !second.isLane &&
        (first.linked.includes(second.first) || second.linked.includes(first.first))
    );
}

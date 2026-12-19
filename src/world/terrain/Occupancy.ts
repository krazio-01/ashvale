import { ERRORS } from "@/constants/strings";
import { OCCUPANCY_BLOCKERS } from "@/constants/world";
import { boxFrameGap, boxFrameOf, boxReach, distanceOutsideOrientedBox } from "@/lib/groundBoxes";
import { clamp, grownArray } from "@/lib/helpers";
import { UniformGrid } from "@/lib/spatialGrid";
import type { ICellBox } from "@/lib/spatialGrid";
import type { IBoxFrame, IRegionBox, OccupancyKind, OccupantKind } from "@/types/world";
import type { Vector2Tuple } from "three";

export class Occupancy {
    private static readonly EMPTY_CELL = -1;
    private static readonly ORIGIN_BOX: IRegionBox = {
        centerX: 0,
        centerZ: 0,
        halfWidth: 0,
        halfDepth: 0,
    };
    private static readonly INITIAL_CAPACITY = 512;

    private static readonly KIND_BITS: Record<OccupancyKind, number> = {
        solidFootprint: 1,
        keepOut: 2,
        enemyFree: 4,
        solidFree: 8,
        runLane: 16,
        water: 32,
    };

    private static outwardOffset(index: number, step: number): number {
        return ((index & 1) === 1 ? 1 : -1) * Math.ceil(index / 2) * step;
    }

    private static readonly BLOCKING_MASKS = new Map<OccupantKind, number>();

    private static blockingMaskOf(occupant: OccupantKind): number {
        let mask = Occupancy.BLOCKING_MASKS.get(occupant);
        if (mask === undefined) {
            mask = OCCUPANCY_BLOCKERS[occupant].reduce(
                (combined, kind) => combined | Occupancy.KIND_BITS[kind],
                0
            );
            Occupancy.BLOCKING_MASKS.set(occupant, mask);
        }
        return mask;
    }

    private readonly grid: UniformGrid;
    private readonly cellHead: Int32Array;
    private readonly cellKindMask: Uint8Array;
    private readonly queryBox: ICellBox = { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };

    private itemCenterX = new Float32Array(Occupancy.INITIAL_CAPACITY);
    private itemCenterZ = new Float32Array(Occupancy.INITIAL_CAPACITY);
    private itemHalfWidth = new Float32Array(Occupancy.INITIAL_CAPACITY);
    private itemHalfDepth = new Float32Array(Occupancy.INITIAL_CAPACITY);
    private itemYawCosine = new Float32Array(Occupancy.INITIAL_CAPACITY);
    private itemYawSine = new Float32Array(Occupancy.INITIAL_CAPACITY);
    private itemRadius = new Float32Array(Occupancy.INITIAL_CAPACITY);
    private itemReach = new Float64Array(Occupancy.INITIAL_CAPACITY);
    private itemKindBit = new Int32Array(Occupancy.INITIAL_CAPACITY);
    private itemVisitedInQuery = new Int32Array(Occupancy.INITIAL_CAPACITY);
    private itemCount = 0;

    private linkItem = new Int32Array(Occupancy.INITIAL_CAPACITY);
    private linkNextInCell = new Int32Array(Occupancy.INITIAL_CAPACITY);
    private linkCount = 0;

    private queryStamp = 0;
    private pendingLinkItem = Occupancy.EMPTY_CELL;
    private readonly query: {
        centerX: number;
        centerZ: number;
        radius: number;
        blockingMask: number;
        box: IBoxFrame | null;
    } = { centerX: 0, centerZ: 0, radius: 0, blockingMask: 0, box: null };
    private readonly boxQueryFrame = boxFrameOf(Occupancy.ORIGIN_BOX, 0);
    private readonly itemFrame = boxFrameOf(Occupancy.ORIGIN_BOX, 0);

    private readonly linkPendingItemToCell = (cell: number): void => {
        this.linkIntoCell(this.pendingLinkItem, cell);
    };

    private readonly cellBlocksQuery = (cell: number): boolean => {
        const query = this.query;
        if ((this.cellKindMask[cell] & query.blockingMask) === 0) return false;
        const firstLink = this.cellHead[cell];
        const centerX = query.centerX;
        const centerZ = query.centerZ;
        const radius = query.radius;
        const blockingMask = query.blockingMask;
        const itemCenterX = this.itemCenterX;
        const itemCenterZ = this.itemCenterZ;
        const itemReach = this.itemReach;
        const itemRadius = this.itemRadius;
        const itemKindBit = this.itemKindBit;
        const linkItem = this.linkItem;
        const linkNextInCell = this.linkNextInCell;
        const queryFrame = query.box;
        const visited = this.itemVisitedInQuery;
        const stamp = this.queryStamp;

        for (let link = firstLink; link !== Occupancy.EMPTY_CELL;) {
            const item = linkItem[link];
            link = linkNextInCell[link];

            if (visited[item] === stamp) continue;
            visited[item] = stamp;
            if ((itemKindBit[item] & blockingMask) === 0) continue;

            const dx = centerX - itemCenterX[item];
            const dz = centerZ - itemCenterZ[item];
            const combinedReach = radius + itemReach[item];

            if (dx * dx + dz * dz >= combinedReach * combinedReach) continue;

            if (queryFrame === null) {
                if (this.distanceOutsideItem(item, dx, dz) < radius + itemRadius[item]) return true;
            } else if (this.boxTouchesItem(queryFrame, item)) return true;
        }

        return false;
    };

    constructor(halfSpan: number, cellSize: number) {
        this.grid = new UniformGrid(
            { minX: -halfSpan, minZ: -halfSpan, maxX: halfSpan, maxZ: halfSpan },
            cellSize
        );
        this.cellHead = new Int32Array(this.grid.cellCount).fill(Occupancy.EMPTY_CELL);
        this.cellKindMask = new Uint8Array(this.grid.cellCount);
    }

    reserve(kind: OccupancyKind, centerX: number, centerZ: number, radius: number): void {
        this.reserveItem(kind, centerX, centerZ, 0, 0, 1, 0, radius);
    }

    reserveBox(kind: OccupancyKind, box: IRegionBox, yaw: number, radius = 0): void {
        this.reserveItem(
            kind,
            box.centerX,
            box.centerZ,
            box.halfWidth,
            box.halfDepth,
            Math.cos(yaw),
            Math.sin(yaw),
            radius
        );
    }

    reserveLane(
        kind: OccupancyKind,
        fromX: number,
        fromZ: number,
        toX: number,
        toZ: number,
        radius: number
    ): void {
        if (!(radius > 0)) throw new RangeError(ERRORS.reserveLaneRadius);

        const spanX = toX - fromX;
        const spanZ = toZ - fromZ;
        const spanLength = Math.hypot(spanX, spanZ);
        if (spanLength === 0) {
            this.reserve(kind, fromX, fromZ, radius);
            return;
        }
        const discCount = Math.ceil(spanLength / radius);
        for (let step = 0; step <= discCount; step += 1) {
            const alongRatio = step / discCount;
            this.reserve(kind, fromX + spanX * alongRatio, fromZ + spanZ * alongRatio, radius);
        }
    }

    findClearCircle(
        { centerX, centerZ, halfWidth, halfDepth }: IRegionBox,
        yaw: number,
        radius: number,
        step: number,
        occupant: OccupantKind
    ): Vector2Tuple | null {
        const spanAcross = halfWidth - radius;
        const spanAlong = halfDepth - radius;
        if (spanAcross < 0 || spanAlong < 0) return null;
        const cosine = Math.cos(yaw);
        const sine = Math.sin(yaw);
        const stepsAcross = Math.ceil(spanAcross / step);
        const stepsAlong = Math.ceil(spanAlong / step);
        const spacingAcross = stepsAcross > 0 ? spanAcross / stepsAcross : 0;
        const spacingAlong = stepsAlong > 0 ? spanAlong / stepsAlong : 0;
        for (let acrossIndex = 0; acrossIndex <= 2 * stepsAcross; acrossIndex += 1) {
            const across = Occupancy.outwardOffset(acrossIndex, spacingAcross);
            const rowX = centerX + across * cosine;
            const rowZ = centerZ - across * sine;
            for (let alongIndex = 0; alongIndex <= 2 * stepsAlong; alongIndex += 1) {
                const along = Occupancy.outwardOffset(alongIndex, spacingAlong);
                const x = rowX + along * sine;
                const z = rowZ + along * cosine;
                if (this.isClear(x, z, radius, occupant)) return [x, z];
            }
        }
        return null;
    }

    isClear(centerX: number, centerZ: number, radius: number, occupant: OccupantKind): boolean {
        const query = this.query;
        query.centerX = centerX;
        query.centerZ = centerZ;
        query.radius = radius;
        query.blockingMask = Occupancy.blockingMaskOf(occupant);
        query.box = null;

        if (query.blockingMask === 0 || this.itemCount === 0) return true;

        this.advanceQueryStamp();

        return !this.grid.someCell(this.reachBox(centerX, centerZ, radius), this.cellBlocksQuery);
    }

    private advanceQueryStamp(): void {
        if (this.queryStamp === 0x7fffffff) {
            this.itemVisitedInQuery.fill(0, 0, this.itemCount);
            this.queryStamp = 1;
        } else {
            this.queryStamp += 1;
        }
    }

    private boxTouchesItem(box: IBoxFrame, item: number): boolean {
        const frame = this.itemFrame;
        frame.centerX = this.itemCenterX[item];
        frame.centerZ = this.itemCenterZ[item];
        frame.halfWidth = this.itemHalfWidth[item];
        frame.halfDepth = this.itemHalfDepth[item];
        frame.cosine = this.itemYawCosine[item];
        frame.sine = this.itemYawSine[item];
        const gap = boxFrameGap(box, frame);
        return gap <= 0 || gap < this.itemRadius[item];
    }

    isBoxClear(box: IRegionBox, yaw: number, occupant: OccupantKind): boolean {
        const blockingMask = Occupancy.blockingMaskOf(occupant);
        if (blockingMask === 0 || this.itemCount === 0) return true;

        const query = this.query;
        query.centerX = box.centerX;
        query.centerZ = box.centerZ;
        query.radius = boxReach(box.halfWidth, box.halfDepth);
        query.blockingMask = blockingMask;
        const frame = this.boxQueryFrame;
        frame.centerX = box.centerX;
        frame.centerZ = box.centerZ;
        frame.halfWidth = box.halfWidth;
        frame.halfDepth = box.halfDepth;
        frame.cosine = Math.cos(yaw);
        frame.sine = Math.sin(yaw);
        query.box = frame;

        this.advanceQueryStamp();

        return !this.grid.someCell(
            this.reachBox(box.centerX, box.centerZ, query.radius),
            this.cellBlocksQuery
        );
    }

    rasterize(
        occupant: OccupantKind,
        originX: number,
        originZ: number,
        step: number,
        pointsPerSide: number
    ): Uint8Array {
        const blockingMask = Occupancy.blockingMaskOf(occupant);
        const coverage = new Uint8Array(pointsPerSide * pointsPerSide);
        if (blockingMask === 0 || pointsPerSide === 0 || this.itemCount === 0) return coverage;

        const columns = new Float64Array(pointsPerSide);
        for (let column = 0; column < pointsPerSide; column += 1)
            columns[column] = originX + column * step;
        const lastPoint = pointsPerSide - 1;
        const itemCount = this.itemCount;
        const itemKindBit = this.itemKindBit;
        const itemCenterX = this.itemCenterX;
        const itemCenterZ = this.itemCenterZ;
        const itemYawCosine = this.itemYawCosine;
        const itemYawSine = this.itemYawSine;
        const itemHalfWidth = this.itemHalfWidth;
        const itemHalfDepth = this.itemHalfDepth;
        const itemRadius = this.itemRadius;

        for (let item = 0; item < itemCount; item += 1) {
            if ((itemKindBit[item] & blockingMask) === 0) continue;

            const centerX = itemCenterX[item];
            const centerZ = itemCenterZ[item];
            const cosine = itemYawCosine[item];
            const sine = itemYawSine[item];
            const halfWidth = itemHalfWidth[item];
            const halfDepth = itemHalfDepth[item];
            const radius = itemRadius[item];
            const zeroCoverageReach = radius + step;
            let reachX = zeroCoverageReach;
            let reachZ = zeroCoverageReach;
            if (halfWidth !== 0 || halfDepth !== 0) {
                const cosineSize = Math.abs(cosine);
                const sineSize = Math.abs(sine);
                const inverseLengthSquared = 1 / (cosineSize * cosineSize + sineSize * sineSize);
                const margin = zeroCoverageReach * Math.sqrt(inverseLengthSquared);
                const cap = boxReach(halfWidth, halfDepth) + zeroCoverageReach;
                reachX = Math.min(
                    cap,
                    (halfWidth * cosineSize + halfDepth * sineSize) * inverseLengthSquared + margin
                );
                reachZ = Math.min(
                    cap,
                    (halfWidth * sineSize + halfDepth * cosineSize) * inverseLengthSquared + margin
                );
            }
            const rawFirstColumn = Math.floor((centerX - reachX - originX) / step);
            const rawLastColumn = Math.ceil((centerX + reachX - originX) / step);
            const rawFirstRow = Math.floor((centerZ - reachZ - originZ) / step);
            const rawLastRow = Math.ceil((centerZ + reachZ - originZ) / step);

            if (
                rawLastColumn < 0 ||
                rawFirstColumn > lastPoint ||
                rawLastRow < 0 ||
                rawFirstRow > lastPoint
            )
                continue;

            const firstColumn = clamp(rawFirstColumn, 0, lastPoint);
            const lastColumn = clamp(rawLastColumn, 0, lastPoint);
            const firstRow = clamp(rawFirstRow, 0, lastPoint);
            const lastRow = clamp(rawLastRow, 0, lastPoint);

            for (let row = firstRow; row <= lastRow; row += 1) {
                const gapZ = originZ + row * step - centerZ;
                const rowStart = row * pointsPerSide;

                for (let column = firstColumn; column <= lastColumn; column += 1) {
                    const index = rowStart + column;
                    if (coverage[index] === 255) continue;

                    const outside = distanceOutsideOrientedBox(
                        columns[column] - centerX,
                        gapZ,
                        cosine,
                        sine,
                        halfWidth,
                        halfDepth
                    );
                    const value = Math.round(clamp((radius - outside) / step + 0.5, 0, 1) * 255);
                    if (value > coverage[index]) coverage[index] = value;
                }
            }
        }

        return coverage;
    }

    private reserveItem(
        kind: OccupancyKind,
        centerX: number,
        centerZ: number,
        halfWidth: number,
        halfDepth: number,
        cosine: number,
        sine: number,
        radius: number
    ): void {
        const item = this.itemCount;
        this.growItemsIfFull();

        this.itemCenterX[item] = centerX;
        this.itemCenterZ[item] = centerZ;
        this.itemHalfWidth[item] = halfWidth;
        this.itemHalfDepth[item] = halfDepth;
        this.itemYawCosine[item] = cosine;
        this.itemYawSine[item] = sine;
        this.itemRadius[item] = radius;

        const inputReach = boxReach(halfWidth, halfDepth) + radius;
        const storedReach =
            boxReach(this.itemHalfWidth[item], this.itemHalfDepth[item]) + this.itemRadius[item];
        const reach = Math.max(inputReach, storedReach);
        this.itemReach[item] = reach;
        this.itemKindBit[item] = Occupancy.KIND_BITS[kind];
        this.itemCount = item + 1;

        this.pendingLinkItem = item;
        this.grid.someCell(this.reachBox(centerX, centerZ, reach), this.linkPendingItemToCell);
    }

    private distanceOutsideItem(item: number, gapX: number, gapZ: number): number {
        return distanceOutsideOrientedBox(
            gapX,
            gapZ,
            this.itemYawCosine[item],
            this.itemYawSine[item],
            this.itemHalfWidth[item],
            this.itemHalfDepth[item]
        );
    }

    private reachBox(centerX: number, centerZ: number, reach: number): ICellBox {
        const box = this.queryBox;
        box.minX = centerX - reach;
        box.minZ = centerZ - reach;
        box.maxX = centerX + reach;
        box.maxZ = centerZ + reach;
        return box;
    }

    private linkIntoCell(item: number, cell: number): void {
        const link = this.linkCount;
        this.growLinksIfFull();

        this.linkItem[link] = item;
        this.linkNextInCell[link] = this.cellHead[cell];
        this.cellHead[cell] = link;
        this.cellKindMask[cell] |= this.itemKindBit[item];
        this.linkCount = link + 1;
    }

    private growItemsIfFull(): void {
        if (this.itemCount < this.itemCenterX.length) return;

        const capacity = this.itemCenterX.length * 2;
        this.itemCenterX = grownArray(Float32Array, this.itemCenterX, capacity);
        this.itemCenterZ = grownArray(Float32Array, this.itemCenterZ, capacity);
        this.itemHalfWidth = grownArray(Float32Array, this.itemHalfWidth, capacity);
        this.itemHalfDepth = grownArray(Float32Array, this.itemHalfDepth, capacity);
        this.itemYawCosine = grownArray(Float32Array, this.itemYawCosine, capacity);
        this.itemYawSine = grownArray(Float32Array, this.itemYawSine, capacity);
        this.itemRadius = grownArray(Float32Array, this.itemRadius, capacity);
        this.itemReach = grownArray(Float64Array, this.itemReach, capacity);
        this.itemKindBit = grownArray(Int32Array, this.itemKindBit, capacity);
        this.itemVisitedInQuery = grownArray(Int32Array, this.itemVisitedInQuery, capacity);
    }

    private growLinksIfFull(): void {
        if (this.linkCount < this.linkItem.length) return;

        const capacity = this.linkItem.length * 2;
        this.linkItem = grownArray(Int32Array, this.linkItem, capacity);
        this.linkNextInCell = grownArray(Int32Array, this.linkNextInCell, capacity);
    }
}

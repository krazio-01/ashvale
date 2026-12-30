import type { IVector3 } from "@/types/physics";
import {
    BufferAttribute,
    Color,
    CompressedTexture,
    Group,
    Vector3,
    type Vector3Tuple,
    type Matrix4,
    type Object3D,
    type Box3,
    type BufferGeometry,
} from "three";
import type { IModelPart, IModelTemplate, ILocalPoint } from "@/types/world";
import { triangleArea } from "@/lib/lineGeometry";
import { QUARTER_TURN } from "@/lib/helpers";

export const COLOR_SIZE = 3;

export const MATRIX_SIZE = 16;

const MAX_SMALL_INDEX_VERTEX_COUNT = 65535;

const BLADE_AXES: readonly Axis[] = ["x", "y", "z"];

const UNDERSIDE_VERTICES = { values: new Float64Array(0) };

const MODEL_POSITIONS = new WeakMap<BufferGeometry, Float64Array>();

const UNDERSIDE: IUnderside = {
    heights: new Float64Array(0),
    firstColumn: 0,
    firstRow: 0,
    columns: 0,
    rows: 0,
    lowest: Infinity,
    highest: -Infinity,
    isBlocked: false,
};

const UNDERSIDE_FLOAT_SLACK = 8 * Number.EPSILON;

const TRIANGLE_ORDERS = new WeakMap<BufferGeometry, ITriangleOrder>();

interface IUnderside {
    heights: Float64Array;
    firstColumn: number;
    firstRow: number;
    columns: number;
    rows: number;
    lowest: number;
    highest: number;
    isBlocked: boolean;
}

interface IVertexRing {
    points: readonly IVector3[];
    color?: Color;
}

export type Axis = "x" | "y" | "z";

export interface IBladeAxes {
    size: Vector3;
    lengthAxis: Axis;
    widthAxis: Axis;
    thicknessAxis: Axis;
    tipDirectionSign: 1 | -1;
}

interface ITriangleOrder {
    order: Uint32Array;
    coversVertices: boolean;
}

export class LeanAccumulator {
    private weightedX = 0;
    private weightedZ = 0;
    private area = 0;
    private minX = Infinity;
    private maxX = -Infinity;
    private minZ = Infinity;
    private maxZ = -Infinity;

    addTriangles(
        positions: ArrayLike<number>,
        indices: ArrayLike<number> | null,
        vertexCount: number
    ): void {
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            const x = positions[vertex * 3];
            const z = positions[vertex * 3 + 2];
            if (x < this.minX) this.minX = x;
            if (x > this.maxX) this.maxX = x;
            if (z < this.minZ) this.minZ = z;
            if (z > this.maxZ) this.maxZ = z;
        }
        const cornerCount = indices ? indices.length : vertexCount;
        for (let corner = 0; corner + 2 < cornerCount; corner += 3) {
            const first = (indices ? indices[corner] : corner) * 3;
            const second = (indices ? indices[corner + 1] : corner + 1) * 3;
            const third = (indices ? indices[corner + 2] : corner + 2) * 3;
            const weight = triangleArea(positions, first, second, third);
            this.area += weight;
            this.weightedX +=
                (weight * (positions[first] + positions[second] + positions[third])) / 3;
            this.weightedZ +=
                (weight * (positions[first + 2] + positions[second + 2] + positions[third + 2])) /
                3;
        }
    }

    angle(minShare: number): number {
        if (!(this.area > 0)) return 0;
        const halfX = (this.maxX - this.minX) / 2;
        const halfZ = (this.maxZ - this.minZ) / 2;
        const shareX =
            halfX > 0 ? (this.weightedX / this.area - (this.minX + this.maxX) / 2) / halfX : 0;
        const shareZ =
            halfZ > 0 ? (this.weightedZ / this.area - (this.minZ + this.maxZ) / 2) / halfZ : 0;
        if (Math.max(Math.abs(shareX), Math.abs(shareZ)) < minShare) return 0;
        if (Math.abs(shareX) > Math.abs(shareZ)) return Math.sign(shareX) * QUARTER_TURN;
        return shareZ < 0 ? Math.PI : 0;
    }
}

export class HideableGroup extends Group {
    override updateMatrixWorld(force?: boolean): void {
        if (this.visible) super.updateMatrixWorld(force);
    }
}

export function templateTriangleCount({ parts }: IModelTemplate): number {
    let triangles = 0;
    for (const { geometry } of parts) triangles += triangleCountOf(geometry);
    return triangles;
}

export function triangleCountOf({ index, attributes }: BufferGeometry): number {
    return (index ? index.count : attributes.position.count) / 3;
}

export function vec3(x: number, y: number, z: number): Vector3Tuple {
    return [x, y, z];
}

export function writeModelPositions(
    geometry: BufferGeometry,
    target: Float32Array | Float64Array,
    vertexOffset = 0
): void {
    const packed = packedPositionsOf(geometry);
    if (packed) {
        target.set(packed, vertexOffset * 3);
        return;
    }
    const positions = geometry.getAttribute("position");
    for (let vertex = 0; vertex < positions.count; vertex += 1) {
        const write = (vertexOffset + vertex) * 3;
        target[write] = positions.getX(vertex);
        target[write + 1] = positions.getY(vertex);
        target[write + 2] = positions.getZ(vertex);
    }
}

function packedPositionsOf(geometry: BufferGeometry): Float32Array | null {
    const positions = geometry.getAttribute("position");
    return positions instanceof BufferAttribute &&
        !positions.normalized &&
        positions.itemSize === 3 &&
        positions.array instanceof Float32Array
        ? positions.array
        : null;
}

function modelPositionsOf(geometry: BufferGeometry): Float32Array | Float64Array {
    const known = packedPositionsOf(geometry) ?? MODEL_POSITIONS.get(geometry);
    if (known) return known;
    const values = new Float64Array(geometry.getAttribute("position").count * 3);
    writeModelPositions(geometry, values);
    MODEL_POSITIONS.set(geometry, values);
    return values;
}

function triangleOrderOf(geometry: BufferGeometry): ITriangleOrder {
    const cached = TRIANGLE_ORDERS.get(geometry);
    if (cached) return cached;
    const positions = geometry.getAttribute("position");
    const indices = geometry.getIndex()?.array ?? null;
    const triangleCount = triangleCountOf(geometry);
    const referenced = indices ? new Uint8Array(positions.count) : null;
    const lowest = new Float64Array(triangleCount);
    const order = new Uint32Array(triangleCount);
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
        const corner = triangle * 3;
        const first = indices ? indices[corner] : corner;
        const second = indices ? indices[corner + 1] : corner + 1;
        const third = indices ? indices[corner + 2] : corner + 2;
        if (referenced) referenced[first] = referenced[second] = referenced[third] = 1;
        lowest[triangle] = Math.min(
            positions.getY(first),
            positions.getY(second),
            positions.getY(third)
        );
        order[triangle] = triangle;
    }
    order.sort((first, second) => lowest[first] - lowest[second]);
    const coversVertices = referenced
        ? !referenced.includes(0)
        : triangleCount * 3 === positions.count;
    const entry = { order, coversVertices };
    TRIANGLE_ORDERS.set(geometry, entry);
    return entry;
}

function ceilingOf(heights: Float64Array, count: number): number {
    let ceiling = -Infinity;
    for (let cell = 0; cell < count; cell += 1) ceiling = Math.max(ceiling, heights[cell]);
    return ceiling;
}

function emptyUnderside(isBlocked: boolean): Readonly<IUnderside> {
    UNDERSIDE.columns = 0;
    UNDERSIDE.rows = 0;
    UNDERSIDE.lowest = Infinity;
    UNDERSIDE.highest = -Infinity;
    UNDERSIDE.isBlocked = isBlocked;
    return UNDERSIDE;
}

export function measureUnderside(
    parts: readonly IModelPart[],
    transform: Matrix4,
    cellSize: number,
    isBlockedCell?: (centreX: number, centreZ: number) => boolean
): Readonly<IUnderside> {
    const matrix = transform.elements;
    const affine = matrix[3] === 0 && matrix[7] === 0 && matrix[11] === 0 && matrix[15] === 1;
    const keepsHeightOrder = affine && matrix[1] === 0 && matrix[9] === 0 && matrix[5] > 0;

    let vertexTotal = 0;
    let isOrdered = keepsHeightOrder;
    for (const { geometry } of parts) {
        vertexTotal += geometry.getAttribute("position").count;
        if (isOrdered && !triangleOrderOf(geometry).coversVertices) isOrdered = false;
    }
    if (UNDERSIDE_VERTICES.values.length < vertexTotal * 3)
        UNDERSIDE_VERTICES.values = new Float64Array(vertexTotal * 3);
    const vertices = UNDERSIDE_VERTICES.values;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let vertexLowest = Infinity;
    let vertexHighest = -Infinity;
    let write = 0;
    let previousColumn = NaN;
    let previousRow = NaN;
    for (const { geometry } of parts) {
        const source = modelPositionsOf(geometry);
        for (let offset = 0; offset < source.length; offset += 3) {
            const x = source[offset];
            const y = source[offset + 1];
            const z = source[offset + 2];
            const perspectiveScale = affine
                ? 1
                : 1 / (matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15]);
            const worldX =
                (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) * perspectiveScale;
            const worldY =
                (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) * perspectiveScale;
            const worldZ =
                (matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14]) * perspectiveScale;
            vertices[write] = worldX;
            vertices[write + 1] = worldY;
            vertices[write + 2] = worldZ;
            write += 3;
            if (worldX < minX) minX = worldX;
            if (worldX > maxX) maxX = worldX;
            if (worldZ < minZ) minZ = worldZ;
            if (worldZ > maxZ) maxZ = worldZ;
            if (worldY < vertexLowest) vertexLowest = worldY;
            if (worldY > vertexHighest) vertexHighest = worldY;
            if (isBlockedCell) {
                const column = Math.floor(worldX / cellSize);
                const row = Math.floor(worldZ / cellSize);
                if (column === previousColumn && row === previousRow) continue;
                previousColumn = column;
                previousRow = row;
                if (isBlockedCell((column + 0.5) * cellSize, (row + 0.5) * cellSize))
                    return emptyUnderside(true);
            }
        }
    }
    if (minX > maxX) return emptyUnderside(false);

    const firstColumn = Math.floor(minX / cellSize);
    const firstRow = Math.floor(minZ / cellSize);
    const columns = Math.floor(maxX / cellSize) - firstColumn + 1;
    const rows = Math.floor(maxZ / cellSize) - firstRow + 1;
    const cellCount = columns * rows;
    if (UNDERSIDE.heights.length < cellCount) UNDERSIDE.heights = new Float64Array(cellCount);
    const heights = UNDERSIDE.heights;
    heights.fill(Infinity, 0, cellCount);

    const floorSlack =
        UNDERSIDE_FLOAT_SLACK * Math.max(Math.abs(vertexLowest), Math.abs(vertexHighest));
    let lowest = Infinity;
    let highest = -Infinity;
    let ceiling = Infinity;
    if (isOrdered) {
        for (let offset = 0; offset < write; offset += 3) {
            const cell = cellOf(
                vertices[offset],
                vertices[offset + 2],
                cellSize,
                firstColumn,
                firstRow,
                columns
            );
            heights[cell] = Math.min(heights[cell], vertices[offset + 1]);
        }
        lowest = vertexLowest;
        highest = vertexHighest;
        ceiling = ceilingOf(heights, cellCount);
    }
    let base = 0;
    for (const { geometry } of parts) {
        const positionCount = geometry.getAttribute("position").count;
        const indices = geometry.getIndex()?.array ?? null;
        const triangleCount = triangleCountOf(geometry);
        const order = isOrdered ? triangleOrderOf(geometry).order : null;
        for (let rank = 0; rank < triangleCount; rank += 1) {
            const corner = (order ? order[rank] : rank) * 3;
            const first = (base + (indices ? indices[corner] : corner)) * 3;
            const second = (base + (indices ? indices[corner + 1] : corner + 1)) * 3;
            const third = (base + (indices ? indices[corner + 2] : corner + 2)) * 3;
            const firstX = vertices[first];
            const firstY = vertices[first + 1];
            const firstZ = vertices[first + 2];
            const secondX = vertices[second];
            const secondY = vertices[second + 1];
            const secondZ = vertices[second + 2];
            const thirdX = vertices[third];
            const thirdY = vertices[third + 1];
            const thirdZ = vertices[third + 2];

            const triangleLowest = Math.min(firstY, secondY, thirdY);
            const floorY = triangleLowest - floorSlack;
            if (isOrdered) {
                if (floorY > ceiling) break;
            } else {
                lowest = Math.min(lowest, triangleLowest);
                highest = Math.max(highest, firstY, secondY, thirdY);
                const firstCell = cellOf(firstX, firstZ, cellSize, firstColumn, firstRow, columns);
                heights[firstCell] = Math.min(heights[firstCell], firstY);
                const secondCell = cellOf(
                    secondX,
                    secondZ,
                    cellSize,
                    firstColumn,
                    firstRow,
                    columns
                );
                heights[secondCell] = Math.min(heights[secondCell], secondY);
                const thirdCell = cellOf(thirdX, thirdZ, cellSize, firstColumn, firstRow, columns);
                heights[thirdCell] = Math.min(heights[thirdCell], thirdY);
            }

            const secondEdgeX = secondX - firstX;
            const secondEdgeZ = secondZ - firstZ;
            const thirdEdgeX = thirdX - firstX;
            const thirdEdgeZ = thirdZ - firstZ;
            const area = secondEdgeX * thirdEdgeZ - thirdEdgeX * secondEdgeZ;
            if (Math.abs(area) < Number.EPSILON) continue;
            const startColumn = Math.floor(Math.min(firstX, secondX, thirdX) / cellSize);
            const lastColumn = Math.floor(Math.max(firstX, secondX, thirdX) / cellSize);
            const lastRow = Math.floor(Math.max(firstZ, secondZ, thirdZ) / cellSize);
            for (
                let row = Math.floor(Math.min(firstZ, secondZ, thirdZ) / cellSize);
                row <= lastRow;
                row += 1
            ) {
                const offsetZ = (row + 0.5) * cellSize - firstZ;
                const rowStart = (row - firstRow) * columns - firstColumn;
                const secondOffset = thirdEdgeX * offsetZ;
                const thirdOffset = secondEdgeX * offsetZ;
                for (let column = startColumn; column <= lastColumn; column += 1) {
                    const cell = rowStart + column;
                    if (heights[cell] < floorY) continue;
                    const offsetX = (column + 0.5) * cellSize - firstX;
                    const secondWeight = (offsetX * thirdEdgeZ - secondOffset) / area;
                    const thirdWeight = (thirdOffset - offsetX * secondEdgeZ) / area;
                    const firstWeight = 1 - secondWeight - thirdWeight;
                    if (firstWeight < 0 || secondWeight < 0 || thirdWeight < 0) continue;
                    const height =
                        firstY * firstWeight + secondY * secondWeight + thirdY * thirdWeight;
                    if (height < heights[cell]) {
                        heights[cell] = height;
                    }
                }
            }
        }
        base += positionCount;
    }

    UNDERSIDE.firstColumn = firstColumn;
    UNDERSIDE.firstRow = firstRow;
    UNDERSIDE.columns = columns;
    UNDERSIDE.rows = rows;
    UNDERSIDE.lowest = lowest;
    UNDERSIDE.highest = highest;
    UNDERSIDE.isBlocked = false;
    return UNDERSIDE;
}

export function createIndexArray(
    vertexCount: number,
    indexCount: number
): Uint16Array | Uint32Array {
    return vertexCount <= MAX_SMALL_INDEX_VERTEX_COUNT
        ? new Uint16Array(indexCount)
        : new Uint32Array(indexCount);
}

export function gridQuadIndices(
    rows: number,
    columns: number,
    vertexAt: (row: number, column: number) => number,
    keepQuad: (nearLeft: number, nearRight: number, farLeft: number, farRight: number) => boolean,
    isFlipped?: (row: number, column: number) => boolean
): Uint32Array {
    const indices = new Uint32Array(rows * columns * 6);
    let cursor = 0;

    for (let row = 0; row < rows; row += 1) {
        let nearLeft = vertexAt(row, 0);
        let farLeft = vertexAt(row + 1, 0);
        for (let column = 0; column < columns; column += 1) {
            const nearRight = vertexAt(row, column + 1);
            const farRight = vertexAt(row + 1, column + 1);
            if (keepQuad(nearLeft, nearRight, farLeft, farRight)) {
                indices[cursor] = nearLeft;
                indices[cursor + 1] = farLeft;
                indices[cursor + 5] = farRight;
                if (isFlipped?.(row, column)) {
                    indices[cursor + 2] = farRight;
                    indices[cursor + 3] = nearRight;
                    indices[cursor + 4] = nearLeft;
                } else {
                    indices[cursor + 2] = nearRight;
                    indices[cursor + 3] = nearRight;
                    indices[cursor + 4] = farLeft;
                }
                cursor += 6;
            }
            nearLeft = nearRight;
            farLeft = farRight;
        }
    }

    return cursor === indices.length ? indices : indices.slice(0, cursor);
}

export function stitchRings(
    rings: readonly IVertexRing[],
    positions: number[],
    colors: number[]
): void {
    const pushCorner = (ring: IVertexRing, segment: number): void => {
        const point = ring.points[segment % ring.points.length];
        positions.push(point.x, point.y, point.z);
        if (ring.color) colors.push(ring.color.r, ring.color.g, ring.color.b);
    };

    for (let ringIndex = 0; ringIndex < rings.length - 1; ringIndex += 1) {
        const upper = rings[ringIndex];
        const lower = rings[ringIndex + 1];
        for (let segment = 0; segment < upper.points.length; segment += 1) {
            pushCorner(upper, segment);
            pushCorner(lower, segment + 1);
            pushCorner(lower, segment);
            pushCorner(upper, segment);
            pushCorner(upper, segment + 1);
            pushCorner(lower, segment + 1);
        }
    }
}

export function freezeTransform(object: Object3D): void {
    object.matrixAutoUpdate = false;
    object.updateMatrix();
    object.updateMatrixWorld(true);
    object.matrixWorldAutoUpdate = false;
}

export function releaseCpuCopyOnUpload(target: BufferGeometry | CompressedTexture): void {
    if (target instanceof CompressedTexture) {
        target.onUpdate = () => {
            for (const mipmap of target.mipmaps) mipmap.data = mipmap.data.slice(0, 0);
        };
        return;
    }
    const index = target.getIndex();
    const attributes = index
        ? [index, ...Object.values(target.attributes)]
        : Object.values(target.attributes);
    for (const attribute of attributes) {
        if (attribute instanceof BufferAttribute)
            attribute.onUpload(() => {
                attribute.array = attribute.array.slice(0, 0);
            });
    }
}

export function worldPointOf(
    { localX, elevation, localZ }: ILocalPoint,
    center: Vector3Tuple
): Vector3Tuple {
    return [center[0] + localX, elevation, center[2] + localZ];
}

export function axisVector(axis: Axis, sign: number, out: Vector3): Vector3 {
    out.set(0, 0, 0);
    out[axis] = sign;
    return out;
}

export function measureBladeAxes(bounds: Box3): IBladeAxes {
    const size = bounds.getSize(new Vector3());
    const [lengthAxis, widthAxis, thicknessAxis] = [...BLADE_AXES].sort(
        (first, second) => size[second] - size[first]
    );
    const tipAtMaximum = Math.abs(bounds.max[lengthAxis]) >= Math.abs(bounds.min[lengthAxis]);
    return {
        size,
        lengthAxis,
        widthAxis,
        thicknessAxis,
        tipDirectionSign: tipAtMaximum ? 1 : -1,
    };
}

function cellOf(
    x: number,
    z: number,
    cellSize: number,
    firstColumn: number,
    firstRow: number,
    columns: number
): number {
    return (Math.floor(z / cellSize) - firstRow) * columns + Math.floor(x / cellSize) - firstColumn;
}

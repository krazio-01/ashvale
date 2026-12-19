import { Matrix4, Quaternion, Vector3 } from "three";
import type { Vector2Tuple, Vector3Tuple } from "three";
import type {
    IBoxFrame,
    ILocalPoint,
    IModelTemplate,
    FieldFooting,
    IPlacedPiece,
    IRegionBox,
    ISolidSize,
    PropColliderShape,
    PropLayer,
    SurfaceKind,
} from "@/types/world";
import type {
    IFootprint,
    IFrontMarkers,
    IEffectAnchor,
    ISceneMarker,
    ISceneSite,
    ISinglePieceSpec,
    IStretchFit,
    SceneModel,
    ScenePieceSpec,
    SceneMarkerKind,
} from "@/types/scenes";
import { PropLayer as Layer } from "@/types/world";
import type { StaticCollider } from "@/types/physics";
import type { IGridSample } from "@/world/terrain/landMap/TerrainGrid";
import type { LandMap } from "@/world/terrain/landMap/LandMap";
import type { FractalNoise } from "@/lib/noise";
import { deriveColliderShape, templateShapeCollider } from "@/systems/physics/RapierWorld";
import {
    BLOCKER_BAND,
    LIP_ROCK,
    ROCK_EMBED,
    SCENE_LAYOUT,
    SURFACE_FIELD,
    SURFACE_KINDS,
} from "@/constants/placement";
import {
    PLAYER,
    PLAYER_MOTOR_TUNING,
    SPAN_CLEARANCE,
    SPAN_CLEARANCE_SLACK,
} from "@/constants/player";
import { PROP_SCALE, TRAIL, isWetDepth, metresToUnits } from "@/constants/world";
import { PERCHED_EFFECTS, SOCKET_EFFECTS } from "@/constants/effects";
import { perchPointsOf, perchSeatsOf } from "@/world/assets/ModelPreparation";
import { ENEMY_PLACEMENT } from "@/constants/enemies";
import { boundsOfBand, BOX_CORNERS, yawedPointX, yawedPointZ } from "@/lib/groundBoxes";
import {
    drain,
    FULL_TURN,
    lerp,
    mirroredYaw,
    pickRandomOrNull,
    pickRandomSubset,
    QUARTER_TURN,
    valueInRange,
} from "@/lib/helpers";
import { measureUnderside } from "@/lib/meshes";
import { distanceToPolylineSquared } from "@/lib/lineGeometry";

export interface ISceneTemplate {
    template: IModelTemplate;
    unitScale: number;
}

export type SceneTemplateSource = (model: SceneModel) => ISceneTemplate | null;

export interface ISceneMesh {
    model: SceneModel;
    matrix: Matrix4;
    layer: PropLayer;
    tint: Vector3Tuple | null;
}

interface IDressingRock {
    mesh: ISceneMesh;
    collider: StaticCollider;
}

interface ICrestSeat {
    mesh: ISceneMesh;
    collider: StaticCollider;
    footing: Vector2Tuple;
    halfAlong: number;
    halfDepth: number;
    yaw: number;
    crest: number;
}

export interface ISceneOutput {
    meshes: ISceneMesh[];
    placedPieces: IPlacedPiece[];
    detachedMeshes: ISceneMesh[];
    colliders: StaticCollider[];
    dressingRocks: IDressingRock[];
    crestRocks: ICrestSeat[];
    markers: ISceneMarker[];
    effectAnchors: IEffectAnchor[];
}

export interface IPieceFrame {
    sceneIndex: number;
    originX: number;
    originZ: number;
    yaw: number;
    yawCosine: number;
    yawSine: number;
    site: ISceneSite;
    landMap: LandMap;
    templates: SceneTemplateSource;
    nextRandom: () => number;
    edgeNoise: FractalNoise;
    clearsWalkways: boolean;
    out: ISceneOutput;
}

export type IFieldFrame = Pick<
    IPieceFrame,
    "landMap" | "templates" | "nextRandom" | "edgeNoise" | "out"
>;

interface IRockSeat {
    position: Vector3Tuple;
    cells: Int32Array;
}

interface IFieldTargets {
    slots: number[];
    slotByKey: Map<number, number>;
    places: Float64Array;
    deepest: number;
}

export interface IFieldFill {
    surface: SurfaceKind;
    models: readonly SceneModel[];
    footing: FieldFooting;
}

interface IFieldOutline {
    bounds: IRegionBox;
    edgeWidth: number;
    distanceOutside: (localX: number, localZ: number) => number;
}

export abstract class ScenePieceKind<TSpec extends ScenePieceSpec> {
    protected static readonly rotation = new Quaternion();

    protected static readonly upAxis = new Vector3(0, 1, 0);

    private static readonly fieldSample: IGridSample = {
        elevation: 0,
        trailDistance: 0,
        steepness: 0,
        footprintDistance: 0,
        waterDepth: 0,
    };

    private static groundPattern: {
        samples: number;
        rings: number;
        directions: readonly number[];
    } | null = null;

    private static readonly rockTransform = new Matrix4();

    private static readonly scratchPosition = new Vector3();

    private static readonly scratchScale = new Vector3();

    private static readonly footprint: IBoxFrame = {
        centerX: 0,
        centerZ: 0,
        halfWidth: 0,
        halfDepth: 0,
        cosine: 1,
        sine: 0,
    };

    protected static readonly noCells = new Int32Array(0);

    protected static readonly noSize: Readonly<ISolidSize> = {
        reach: 0,
        baseReach: 0,
        halfWidth: 0,
        halfDepth: 0,
    };

    protected static readonly noSingles: readonly ISinglePieceSpec[] = [];

    protected static readonly noSpots: readonly Vector2Tuple[] = [];

    protected static emitMarker(
        frame: IPieceFrame,
        kind: SceneMarkerKind,
        [localX, localZ]: Vector2Tuple,
        elevation: number,
        yaw: number
    ): void {
        frame.out.markers.push({
            kind,
            slot: frame.site.slot,
            sceneIndex: frame.sceneIndex,
            regionId: frame.site.regionId,
            localX,
            localZ,
            elevation,
            yaw,
        });
    }

    protected static toLocal(frame: IPieceFrame, [x, z]: Vector2Tuple): Vector2Tuple {
        return [
            frame.originX + x * frame.yawCosine + z * frame.yawSine,
            frame.originZ - x * frame.yawSine + z * frame.yawCosine,
        ];
    }

    protected static groundRangeUnder(
        landMap: LandMap,
        [centreX, centreZ]: Vector2Tuple,
        halfAcross: number,
        halfAlong: number,
        yaw: number
    ): { lowest: number; highest: number } {
        const cosYaw = Math.cos(yaw);
        const sinYaw = Math.sin(yaw);
        const centre = landMap.surfaceElevationAt(centreX, centreZ);
        let lowest = centre;
        let highest = centre;
        for (const [acrossSide, alongSide] of BOX_CORNERS) {
            const across = acrossSide * halfAcross,
                along = alongSide * halfAlong;
            const elevation = landMap.surfaceElevationAt(
                yawedPointX(centreX, across, along, cosYaw, sinYaw),
                yawedPointZ(centreZ, across, along, cosYaw, sinYaw)
            );
            lowest = Math.min(lowest, elevation);
            highest = Math.max(highest, elevation);
        }
        return { lowest, highest };
    }

    protected static clearsJump(
        { template, unitScale }: ISceneTemplate,
        landMap: LandMap,
        [x, originY, z]: Vector3Tuple,
        yaw: number,
        scale: number
    ): boolean {
        const share =
            template.extras !== null && "spanLowestShare" in template.extras
                ? template.extras.spanLowestShare
                : undefined;
        if (share === undefined) return true;
        const toUnits = unitScale * scale;
        const cosYaw = Math.cos(yaw);
        const sinYaw = Math.sin(yaw);
        const { centerOffset, halfExtents } = template;
        const { highest } = ScenePieceKind.groundRangeUnder(
            landMap,
            [
                x + (centerOffset.x * cosYaw + centerOffset.z * sinYaw) * toUnits,
                z + (centerOffset.z * cosYaw - centerOffset.x * sinYaw) * toUnits,
            ],
            halfExtents.x * toUnits,
            halfExtents.z * toUnits,
            yaw
        );
        const lowestOverhead =
            originY + (centerOffset.y - halfExtents.y + share * template.height) * toUnits;
        return lowestOverhead - highest >= SPAN_CLEARANCE - SPAN_CLEARANCE_SLACK;
    }

    protected static widestHalfSpan(
        { template, unitScale }: ISceneTemplate,
        scale: number
    ): number {
        return Math.max(template.halfExtents.x, template.halfExtents.z) * unitScale * scale;
    }

    protected static horizontalReach(
        { template, unitScale }: ISceneTemplate,
        scale: number
    ): number {
        return Math.hypot(template.halfExtents.x, template.halfExtents.z) * unitScale * scale;
    }

    protected static emitModel(
        frame: IPieceFrame,
        model: SceneModel,
        position: Vector3Tuple,
        yaw: number,
        scale: Vector3Tuple,
        layer: PropLayer,
        collides: boolean,
        colliderShape: PropColliderShape | null = null,
        isUnseated = false
    ): void {
        if (layer === Layer.Rock && !collides) {
            const source = frame.templates(model);
            collides =
                !!source &&
                source.template.height * source.unitScale * scale[1] >
                    PLAYER_MOTOR_TUNING.autostepMaxHeight;
        }
        if (layer === Layer.Rock && isUnseated) {
            ScenePieceKind.emitLipRock(frame, model, position, yaw, scale, collides);
            return;
        }
        const seat =
            layer === Layer.Rock
                ? ScenePieceKind.seatRock(frame, model, position, yaw, scale, ROCK_EMBED.skirtWidth)
                : null;
        if (layer === Layer.Rock && !seat) return;
        const seated = seat ? seat.position : position;
        if (!ScenePieceKind.emitMesh(frame, model, seated, yaw, scale, layer)) return;
        if (seat) ScenePieceKind.surroundWithField(frame, model, seat, scale[0]);
        if (collides)
            ScenePieceKind.emitCollider(frame, model, seated, yaw, scale, colliderShape, null);
    }

    private static emitLipRock(
        frame: IPieceFrame,
        model: SceneModel,
        [x, , z]: Vector3Tuple,
        yaw: number,
        scale: Vector3Tuple,
        collides: boolean
    ): void {
        const source = frame.templates(model);
        if (!source) return;
        const { landMap } = frame;
        const supported = ScenePieceKind.slideOntoLand(frame, source, [x, z], yaw, scale);
        if (!supported) return;
        const { seat, tilt } = supported;
        const height = source.template.height * source.unitScale * scale[1];
        const baseElevation = ScenePieceKind.lipBaseElevation(landMap, seat[0], seat[1], height);
        const position: Vector3Tuple = [
            seat[0],
            ScenePieceKind.groundedHeight(source, baseElevation, scale[1]),
            seat[1],
        ];
        ScenePieceKind.emitDressingRock(frame, () => {
            ScenePieceKind.emitMesh(frame, model, position, yaw, scale, Layer.Rock, null, tilt);
            if (collides)
                ScenePieceKind.emitCollider(
                    frame,
                    model,
                    position,
                    yaw,
                    scale,
                    "hull",
                    false,
                    tilt
                );
        });
    }

    protected static emitDressingRock(frame: IPieceFrame, emit: () => void): void {
        const { meshes, colliders, dressingRocks } = frame.out;
        const colliderCount = colliders.length;
        emit();
        if (colliders.length > colliderCount)
            dressingRocks.push({
                mesh: meshes[meshes.length - 1],
                collider: colliders[colliders.length - 1],
            });
    }

    private static slopeNormalAt(landMap: LandMap, x: number, z: number, probe: number): Vector3 {
        return ScenePieceKind.scratchPosition
            .set(
                landMap.surfaceElevationAt(x - probe, z) - landMap.surfaceElevationAt(x + probe, z),
                2 * probe,
                landMap.surfaceElevationAt(x, z - probe) - landMap.surfaceElevationAt(x, z + probe)
            )
            .normalize();
    }

    private static lipBaseElevation(
        landMap: LandMap,
        x: number,
        z: number,
        height: number
    ): number {
        return landMap.surfaceElevationAt(x, z) - height * LIP_ROCK.sinkShare;
    }

    private static lipTiltAt(
        landMap: LandMap,
        x: number,
        z: number,
        probe: number,
        tilt: Quaternion
    ): Quaternion {
        const normal = ScenePieceKind.slopeNormalAt(landMap, x, z, probe);
        const tiltAngle = Math.min(Math.acos(Math.min(1, normal.y)), LIP_ROCK.maxTilt);
        return tilt.setFromUnitVectors(
            ScenePieceKind.upAxis,
            normal
                .set(normal.x, 0, normal.z)
                .normalize()
                .multiplyScalar(Math.sin(tiltAngle))
                .setY(Math.cos(tiltAngle))
        );
    }

    private static slideOntoLand(
        frame: IPieceFrame,
        source: ISceneTemplate,
        [x, z]: Vector2Tuple,
        yaw: number,
        scale: Vector3Tuple
    ): { seat: Vector2Tuple; tilt: Quaternion } | null {
        const { landMap } = frame;
        const cellSize = landMap.undersideCellSize;
        const reach = source.template.baseRadius * source.unitScale * scale[0];
        const probe = reach * LIP_ROCK.slopeProbeShare;
        const downhill = ScenePieceKind.slopeNormalAt(landMap, x, z, probe);
        const slope = Math.hypot(downhill.x, downhill.z);
        const lastStep = slope > 0 ? Math.ceil(reach / cellSize) : 0;
        const stepX = slope > 0 ? (-downhill.x / slope) * cellSize : 0;
        const stepZ = slope > 0 ? (-downhill.z / slope) * cellSize : 0;
        const tilt = new Quaternion();
        for (let step = 0; step <= lastStep; step += 1) {
            const candidateX = x + stepX * step;
            const candidateZ = z + stepZ * step;
            ScenePieceKind.lipTiltAt(landMap, candidateX, candidateZ, probe, tilt);
            if (
                ScenePieceKind.hangShareAt(
                    frame,
                    source,
                    candidateX,
                    candidateZ,
                    yaw,
                    scale,
                    tilt
                ) <= LIP_ROCK.maxHangShare
            )
                return { seat: [candidateX, candidateZ], tilt };
        }
        return null;
    }

    private static hangShareAt(
        frame: IPieceFrame,
        source: ISceneTemplate,
        x: number,
        z: number,
        yaw: number,
        scale: Vector3Tuple,
        tilt: Quaternion
    ): number {
        const { landMap } = frame;
        const { template, unitScale } = source;
        const baseElevation = ScenePieceKind.lipBaseElevation(
            landMap,
            x,
            z,
            template.height * unitScale * scale[1]
        );
        const transform = ScenePieceKind.rockTransform.compose(
            ScenePieceKind.scratchPosition.set(
                x,
                ScenePieceKind.groundedHeight(source, baseElevation, scale[1]),
                z
            ),
            ScenePieceKind.rotation.setFromAxisAngle(ScenePieceKind.upAxis, yaw).premultiply(tilt),
            ScenePieceKind.scratchScale.fromArray(scale).multiplyScalar(unitScale)
        );
        const cellSize = landMap.undersideCellSize;
        const { heights, firstColumn, firstRow, columns, rows } = measureUnderside(
            template.parts,
            transform,
            cellSize
        );
        let covered = 0;
        let hanging = 0;
        for (let row = 0; row < rows; row += 1) {
            const rowStart = row * columns;
            const z = (firstRow + row + 0.5) * cellSize;
            for (let column = 0; column < columns; column += 1) {
                const height = heights[rowStart + column];
                if (height === Infinity) continue;
                covered += 1;
                const ground = landMap.surfaceElevationAt(
                    (firstColumn + column + 0.5) * cellSize,
                    z
                );
                if (height - ground > LIP_ROCK.hangHeight) hanging += 1;
            }
        }
        return covered > 0 ? hanging / covered : 0;
    }

    private static surroundWithField(
        frame: IPieceFrame,
        model: SceneModel,
        seat: IRockSeat,
        scale: number
    ): void {
        const source = frame.templates(model);
        if (!source) return;
        const { models, footings } = SURFACE_KINDS.rock;
        const [x, , z] = seat.position;
        const coreRadius = source.template.baseRadius * source.unitScale * scale;
        ScenePieceKind.fillField(
            frame,
            {
                surface: "rock",
                models: models.some((kindModel) => kindModel === model) ? models : [model],
                footing:
                    coreRadius * 2 > metresToUnits(footings.walkable.acrossMetres[1])
                        ? "barrier"
                        : "walkable",
            },
            ScenePieceKind.blobOutline([x, z], coreRadius * SURFACE_FIELD.coreSpread),
            seat.cells
        );
    }

    protected static seatRock(
        frame: IFieldFrame,
        model: SceneModel,
        position: Vector3Tuple,
        yaw: number,
        scale: Vector3Tuple,
        skirtWidth: number
    ): IRockSeat | null {
        const source = frame.templates(model);
        if (!source) return { position, cells: ScenePieceKind.noCells };
        const transform = ScenePieceKind.rockTransform.compose(
            ScenePieceKind.scratchPosition.set(...position),
            ScenePieceKind.rotation.setFromAxisAngle(ScenePieceKind.upAxis, yaw),
            ScenePieceKind.scratchScale.fromArray(scale).multiplyScalar(source.unitScale)
        );
        const { landMap } = frame;
        const cellSize = landMap.undersideCellSize;
        const reach = skirtWidth + cellSize;
        const underside = measureUnderside(
            source.template.parts,
            transform,
            cellSize,
            (centreX, centreZ) => landMap.isFixedGroundNear(centreX, centreZ, reach)
        );
        if (underside.isBlocked) return null;
        const { heights, firstColumn, firstRow, columns, rows, lowest, highest } = underside;
        const gridSize = columns * rows;
        let cellCount = 0;
        for (let cell = 0; cell < gridSize; cell += 1)
            if (heights[cell] !== Infinity) cellCount += 1;
        const undersides = new Float32Array(cellCount * 3);
        const cells = new Int32Array(cellCount);
        let written = 0;
        for (let row = 0; row < rows; row += 1)
            for (let column = 0; column < columns; column += 1) {
                const height = heights[row * columns + column];
                if (height === Infinity) continue;
                const cellColumn = column + firstColumn;
                const cellRow = row + firstRow;
                undersides[written * 3] = (cellColumn + 0.5) * cellSize;
                undersides[written * 3 + 1] = height;
                undersides[written * 3 + 2] = (cellRow + 0.5) * cellSize;
                cells[written] = landMap.undersideCellKey(cellColumn, cellRow);
                written += 1;
            }
        const sink = landMap.embedRock(undersides, highest - lowest, skirtWidth);
        return sink === null
            ? null
            : { position: [position[0], position[1] - sink, position[2]], cells };
    }

    protected static fillField(
        frame: IFieldFrame,
        fill: IFieldFill,
        outline: IFieldOutline,
        alreadyCovered: Int32Array
    ): void {
        drain(ScenePieceKind.fillFieldSteps(frame, fill, outline, alreadyCovered));
    }

    protected static *fillFieldSteps(
        frame: IFieldFrame,
        fill: IFieldFill,
        { bounds, edgeWidth, distanceOutside }: IFieldOutline,
        alreadyCovered: Int32Array
    ): Generator<void> {
        const outline: IFieldOutline = {
            bounds,
            edgeWidth,
            distanceOutside: (x, z) =>
                distanceOutside(x, z) + ScenePieceKind.fieldEdgeAt(frame, x, z, edgeWidth),
        };
        frame.landMap.paintSurface(fill.surface, outline.bounds, outline.distanceOutside);
        const { slots, slotByKey, places, deepest } = ScenePieceKind.fieldTargets(
            frame.landMap,
            outline
        );
        const covered = new Uint8Array(slots.length);
        let coveredCount = ScenePieceKind.markCovered(alreadyCovered, slotByKey, covered);
        const goal = slots.length * SURFACE_KINDS[fill.surface].coverage;
        for (const slot of pickRandomSubset(slots, slots.length, frame.nextRandom)) {
            if (coveredCount >= goal) return;
            if (covered[slot] !== 0) continue;
            const seat = ScenePieceKind.placeFieldRock(
                frame,
                fill,
                places[slot * 3],
                places[slot * 3 + 1],
                deepest > 0 ? places[slot * 3 + 2] / deepest : 0
            );
            if (seat) coveredCount += ScenePieceKind.markCovered(seat.cells, slotByKey, covered);
            yield;
        }
    }

    private static markCovered(
        cells: Int32Array,
        slotByKey: ReadonlyMap<number, number>,
        covered: Uint8Array
    ): number {
        let added = 0;
        for (let index = 0; index < cells.length; index += 1) {
            const slot = slotByKey.get(cells[index]);
            if (slot === undefined || covered[slot] !== 0) continue;
            covered[slot] = 1;
            added += 1;
        }
        return added;
    }

    private static trailReachOf(landMap: LandMap): number {
        return TRAIL.halfWidth + SURFACE_FIELD.trailClearance + landMap.cellSize;
    }

    protected static blobOutline([centreX, centreZ]: Vector2Tuple, radius: number): IFieldOutline {
        const reach = radius * (1 + SURFACE_FIELD.edgeShare);
        return {
            bounds: { centerX: centreX, centerZ: centreZ, halfWidth: reach, halfDepth: reach },
            edgeWidth: radius,
            distanceOutside: (x, z) => Math.hypot(x - centreX, z - centreZ) - radius,
        };
    }

    protected static bandOutline(
        points: readonly Vector2Tuple[],
        halfWidth: number
    ): IFieldOutline {
        return {
            bounds: boundsOfBand(points, halfWidth * (1 + SURFACE_FIELD.edgeShare)),
            edgeWidth: halfWidth,
            distanceOutside: (x, z) =>
                Math.sqrt(distanceToPolylineSquared(x, z, points)) - halfWidth,
        };
    }

    private static fieldEdgeAt(frame: IFieldFrame, x: number, z: number, width: number): number {
        const { edgeWavelength, edgeShare } = SURFACE_FIELD;
        return (
            frame.edgeNoise.sampleSigned(x / edgeWavelength, z / edgeWavelength, 2) *
            width *
            edgeShare
        );
    }

    private static fieldTargets(
        landMap: LandMap,
        { bounds, distanceOutside }: IFieldOutline
    ): IFieldTargets {
        const cellSize = landMap.undersideCellSize;
        const sample = ScenePieceKind.fieldSample;
        const firstColumn = Math.floor((bounds.centerX - bounds.halfWidth) / cellSize);
        const lastColumn = Math.floor((bounds.centerX + bounds.halfWidth) / cellSize);
        const firstRow = Math.floor((bounds.centerZ - bounds.halfDepth) / cellSize);
        const lastRow = Math.floor((bounds.centerZ + bounds.halfDepth) / cellSize);
        const targets: IFieldTargets = {
            slots: [],
            slotByKey: new Map(),
            places: new Float64Array(
                Math.max(0, lastColumn - firstColumn + 1) * Math.max(0, lastRow - firstRow + 1) * 3
            ),
            deepest: 0,
        };
        const trailReach = ScenePieceKind.trailReachOf(landMap);
        for (let row = firstRow; row <= lastRow; row += 1) {
            const z = (row + 0.5) * cellSize;
            for (let column = firstColumn; column <= lastColumn; column += 1) {
                const x = (column + 0.5) * cellSize;
                const outside = distanceOutside(x, z);
                if (outside > 0) continue;
                landMap.sampleAt(x, z, sample);
                if (sample.trailDistance <= trailReach) continue;
                if (isWetDepth(sample.waterDepth)) continue;
                if (sample.footprintDistance > landMap.outerReach) continue;
                const slot = targets.slots.length;
                targets.slots.push(slot);
                targets.slotByKey.set(landMap.undersideCellKey(column, row), slot);
                targets.places[slot * 3] = x;
                targets.places[slot * 3 + 1] = z;
                targets.places[slot * 3 + 2] = -outside;
                targets.deepest = Math.max(targets.deepest, -outside);
            }
        }
        return targets;
    }

    private static placeFieldRock(
        frame: IFieldFrame,
        { surface, models, footing }: IFieldFill,
        x: number,
        z: number,
        depthShare: number
    ): IRockSeat | null {
        const rule = SURFACE_KINDS[surface];
        const footingRule = rule.footings[footing];
        const model = pickRandomOrNull(models, frame.nextRandom);
        const source = model ? frame.templates(model) : null;
        if (!model || !source) return null;
        const { template, unitScale } = source;
        const across =
            metresToUnits(valueInRange(footingRule.acrossMetres, frame.nextRandom())) *
            lerp(rule.edgeSizeShare, 1, depthShare);
        const acrossScale = across / (2 * template.baseRadius * unitScale);
        const yaw = frame.nextRandom() * FULL_TURN;
        if (!frame.landMap.occupancy.isClear(x, z, across / 2, "fieldRock")) return null;
        const { trailDistance } = frame.landMap.sampleAt(x, z, ScenePieceKind.fieldSample);
        const roomToTrail = trailDistance - ScenePieceKind.trailReachOf(frame.landMap);
        let scale = Math.min(
            acrossScale,
            roomToTrail / (template.baseRadius * unitScale),
            footingRule.heightLimit === null
                ? Infinity
                : footingRule.heightLimit /
                      (template.height * unitScale * (1 - ROCK_EMBED.sinkShare))
        );
        let seat: IRockSeat | null = null;
        for (let attempt = 0; !seat && attempt <= SURFACE_FIELD.refusedRetries; attempt += 1) {
            if (attempt > 0) scale *= SURFACE_FIELD.refusedShrink;
            const fullScale: Vector3Tuple = [scale, scale, scale];
            const ground = ScenePieceKind.baseGround(frame.landMap, source, x, z, scale);
            seat = ScenePieceKind.seatRock(
                frame,
                model,
                [x, ScenePieceKind.groundedHeight(source, ground, scale), z],
                yaw,
                fullScale,
                SURFACE_FIELD.skirtWidth
            );
        }
        if (!seat) return null;
        const [seatX, seatY, seatZ] = seat.position;
        const footprintRadius = template.baseRadius * unitScale * scale;
        frame.landMap.occupancy.reserve("solidFootprint", seatX, seatZ, footprintRadius);
        frame.out.placedPieces.push({
            modelPath: model,
            transform: [seatX, seatY, seatZ, yaw, scale * unitScale],
            footprintRadius,
            trailDistance,
            collider: "always",
        });
        return seat;
    }

    protected static emitMesh(
        frame: IFieldFrame,
        model: SceneModel,
        position: Vector3Tuple,
        yaw: number,
        scale: Vector3Tuple,
        layer: PropLayer,
        tint: Vector3Tuple | null = null,
        tilt: Quaternion | null = null
    ): boolean {
        const source = frame.templates(model);
        if (!source) return false;

        const fullScale = ScenePieceKind.unitScaled(scale, source.unitScale);
        if (
            layer !== Layer.Rock &&
            layer !== Layer.Structure &&
            ScenePieceKind.reachesPit(frame.landMap, source.template, position, yaw, fullScale)
        )
            return false;
        const rotation = ScenePieceKind.rotation.setFromAxisAngle(ScenePieceKind.upAxis, yaw);
        if (tilt) rotation.premultiply(tilt);
        const matrix = new Matrix4().compose(
            ScenePieceKind.scratchPosition.fromArray(position),
            rotation,
            ScenePieceKind.scratchScale.fromArray(fullScale)
        );
        frame.out.meshes.push({ model, matrix, layer, tint });
        ScenePieceKind.emitSocketEffects(
            frame,
            source.template,
            position,
            rotation,
            fullScale,
            matrix
        );
        return true;
    }

    private static reachesPit(
        landMap: LandMap,
        template: IModelTemplate,
        [x, , z]: Vector3Tuple,
        yaw: number,
        [scaleX, , scaleZ]: Vector3Tuple
    ): boolean {
        if (landMap.pits.length === 0) return false;
        const footprint = ScenePieceKind.footprint;
        const cosine = Math.cos(yaw);
        const sine = Math.sin(yaw);
        const offsetX = template.centerOffset.x * scaleX;
        const offsetZ = template.centerOffset.z * scaleZ;
        footprint.centerX = yawedPointX(x, offsetX, offsetZ, cosine, sine);
        footprint.centerZ = yawedPointZ(z, offsetX, offsetZ, cosine, sine);
        footprint.halfWidth = template.halfExtents.x * scaleX;
        footprint.halfDepth = template.halfExtents.z * scaleZ;
        footprint.cosine = cosine;
        footprint.sine = sine;
        for (const pit of landMap.pits)
            if (pit.outline.reachesBox(footprint, BLOCKER_BAND.pitSampleSpacing)) return true;
        return false;
    }

    protected static emitCollider(
        frame: IFieldFrame,
        model: SceneModel,
        position: Vector3Tuple,
        yaw: number,
        scale: Vector3Tuple,
        colliderShape: PropColliderShape | null,
        wallRunnable: boolean | null,
        tilt: Quaternion | null = null
    ): void {
        const source = frame.templates(model);
        if (!source) return;

        const fullScale = ScenePieceKind.unitScaled(scale, source.unitScale);
        const collider = templateShapeCollider(
            colliderShape ?? deriveColliderShape(source.template, fullScale),
            source.template,
            position,
            yaw,
            fullScale,
            wallRunnable ?? isWallRunnable(source.template),
            tilt
        );
        if (collider) frame.out.colliders.push(collider);
    }

    protected static unitScaled(scale: Vector3Tuple, unitScale: number): Vector3Tuple {
        return [scale[0] * unitScale, scale[1] * unitScale, scale[2] * unitScale];
    }

    private static emitSocketEffects(
        frame: IFieldFrame,
        template: IModelTemplate,
        position: Vector3Tuple,
        rotation: Quaternion,
        fullScale: Vector3Tuple,
        matrix: Matrix4
    ): void {
        const { extras } = template;
        if (!extras || !("sockets" in extras)) return;
        for (const socket of extras.sockets) {
            const effects = SOCKET_EFFECTS[socket.name];
            if (!effects?.length) continue;
            const point = ScenePieceKind.socketPoint(socket.at, position, rotation, fullScale);
            for (const effect of effects) {
                if (!PERCHED_EFFECTS.includes(effect)) {
                    frame.out.effectAnchors.push({
                        effect,
                        localX: point.x,
                        elevation: point.y,
                        localZ: point.z,
                    });
                    continue;
                }
                const seats = perchPointsOf(perchSeatsOf(template), matrix, socket.at);
                if (seats.length > 0) frame.out.effectAnchors.push({ ...seats[0], effect, seats });
            }
        }
    }

    protected static socketPoint(
        at: Vector3Tuple,
        position: Vector3Tuple,
        rotation: Quaternion,
        fullScale: Vector3Tuple
    ): Vector3 {
        const point = ScenePieceKind.scratchPosition
            .set(at[0] * fullScale[0], at[1] * fullScale[1], at[2] * fullScale[2])
            .applyQuaternion(rotation);
        point.x += position[0];
        point.y += position[1];
        point.z += position[2];
        return point;
    }

    protected static boxSize(
        { at: [atX, atZ], yaw, halfX, halfZ }: IFootprint,
        reach: number,
        baseReach = reach
    ): ISolidSize {
        const cosYaw = Math.abs(Math.cos(yaw));
        const sinYaw = Math.abs(Math.sin(yaw));
        return {
            reach,
            baseReach,
            halfWidth: Math.abs(atX) + cosYaw * halfX + sinYaw * halfZ,
            halfDepth: Math.abs(atZ) + sinYaw * halfX + cosYaw * halfZ,
        };
    }

    private static groundDirections(samples: number, rings: number): readonly number[] {
        const cached = ScenePieceKind.groundPattern;
        if (cached && cached.samples === samples && cached.rings === rings)
            return cached.directions;

        const directions: number[] = [];
        for (let ring = 1; ring <= rings; ring += 1)
            for (let sample = 0; sample < samples; sample += 1) {
                const angle = ((sample + ring / 2) / samples) * FULL_TURN;
                directions.push(Math.sin(angle), Math.cos(angle));
            }
        ScenePieceKind.groundPattern = { samples, rings, directions };
        return directions;
    }

    protected static baseGround(
        landMap: LandMap,
        source: ISceneTemplate | null,
        x: number,
        z: number,
        scale: number
    ): number {
        const reach = source ? source.template.baseRadius * source.unitScale * scale : 0;
        const { baseGroundSamples, baseGroundRings } = SCENE_LAYOUT;
        let lowest = landMap.surfaceElevationAt(x, z);
        if (!(reach > 0)) return lowest;
        const directions = ScenePieceKind.groundDirections(baseGroundSamples, baseGroundRings);
        let offset = 0;
        for (let ring = 1; ring <= baseGroundRings; ring += 1) {
            const distance = (reach * ring) / baseGroundRings;
            for (let sample = 0; sample < baseGroundSamples; sample += 1) {
                const sine = directions[offset++];
                const cosine = directions[offset++];
                lowest = Math.min(
                    lowest,
                    landMap.surfaceElevationAt(x + sine * distance, z + cosine * distance)
                );
            }
        }
        return lowest;
    }

    protected static groundedHeight(
        source: ISceneTemplate | null,
        ground: number,
        scaleY: number
    ): number {
        if (!source) return ground;
        const { centerOffset, halfExtents } = source.template;
        return ground - (centerOffset.y - halfExtents.y) * source.unitScale * scaleY;
    }

    abstract solidSize(spec: TSpec, templates: SceneTemplateSource): Readonly<ISolidSize>;

    abstract footprint(spec: TSpec, templates: SceneTemplateSource): IFootprint | null;

    abstract place(spec: TSpec, frame: IPieceFrame): void;

    abstract models(spec: TSpec): readonly SceneModel[];

    singles(_spec: TSpec): readonly ISinglePieceSpec[] {
        return ScenePieceKind.noSingles;
    }

    guardSpots(_spec: TSpec, _templates: SceneTemplateSource): readonly Vector2Tuple[] {
        return ScenePieceKind.noSpots;
    }
}

export class SinglePiece extends ScenePieceKind<ISinglePieceSpec> {
    footprint(spec: ISinglePieceSpec, templates: SceneTemplateSource): IFootprint | null {
        return spec.collides ? this.box(spec, templates(spec.model)) : null;
    }

    private box(spec: ISinglePieceSpec, source: ISceneTemplate | null): IFootprint {
        const toUnits = source ? source.unitScale * spec.scale : 0;
        return {
            at: spec.at,
            yaw: pieceYaw(spec, source?.template.leanAngle ?? 0),
            halfX: (source?.template.halfExtents.x ?? 0) * toUnits,
            halfZ: (source?.template.halfExtents.z ?? 0) * toUnits,
        };
    }

    solidSize(spec: ISinglePieceSpec, templates: SceneTemplateSource): Readonly<ISolidSize> {
        const source = templates(spec.model);
        const toUnits = source ? source.unitScale * spec.scale : 0;
        const distance = Math.hypot(...spec.at);
        return ScenePieceKind.boxSize(
            this.box(spec, source),
            distance + (source ? ScenePieceKind.horizontalReach(source, spec.scale) : 0),
            distance + (source?.template.baseRadius ?? 0) * toUnits
        );
    }

    place(spec: ISinglePieceSpec, frame: IPieceFrame): void {
        if (spec.detached)
            frame = { ...frame, out: { ...frame.out, meshes: frame.out.detachedMeshes } };
        this.emitFrontMarkers(spec, frame);
        const source = frame.templates(spec.model);
        const yaw = frame.yaw + pieceYaw(spec, source?.template.leanAngle ?? 0);
        const { site } = frame;

        const fit = spec.stretchToSite;
        if (fit && source && site.baseElevation !== null && site.topElevation !== null) {
            const { topElevation } = site;
            const { halfExtents } = source.template;
            if (
                !(source.unitScale > 0 && halfExtents.x > 0 && halfExtents.y > 0) ||
                (fit.fillsDepth && !(halfExtents.z > 0))
            )
                return;
            const plannedScale = SinglePiece.siteScale(
                source,
                site,
                topElevation - site.baseElevation + spec.sink,
                fit,
                spec.scale
            );
            const baseElevation =
                Math.min(
                    site.baseElevation,
                    ScenePieceKind.groundRangeUnder(
                        frame.landMap,
                        [site.centerX, site.centerZ],
                        source.template.halfExtents.x * source.unitScale * plannedScale[0],
                        source.template.halfExtents.z * source.unitScale * plannedScale[2],
                        yaw
                    ).lowest
                ) - spec.sink;
            const fullScale = SinglePiece.siteScale(
                source,
                site,
                topElevation - baseElevation,
                fit,
                spec.scale
            );
            const tileCount = fit.tiled ? Math.max(1, Math.round(fullScale[0] / fullScale[1])) : 1;
            const tileScale: Vector3Tuple = [fullScale[0] / tileCount, fullScale[1], fullScale[2]];
            const [centreX, centreY, centreZ] = SinglePiece.sitePosition(
                source,
                site,
                baseElevation,
                tileScale,
                yaw
            );
            for (let tile = 0; tile < tileCount; tile += 1) {
                const shift = ((tile + 0.5) / tileCount - 0.5) * 2 * site.halfWidth;
                const position: Vector3Tuple = [
                    centreX + shift * Math.cos(yaw),
                    centreY,
                    centreZ - shift * Math.sin(yaw),
                ];
                if (
                    ScenePieceKind.emitMesh(
                        frame,
                        spec.model,
                        position,
                        yaw,
                        tileScale,
                        spec.layer
                    ) &&
                    spec.collides
                )
                    ScenePieceKind.emitCollider(
                        frame,
                        spec.model,
                        position,
                        yaw,
                        tileScale,
                        spec.colliderShape,
                        null
                    );
            }
            return;
        }

        const [x, z] = ScenePieceKind.toLocal(frame, spec.at);
        const hostMatrix = spec.perch
            ? SinglePiece.nearestMatrix(frame, spec.perch.on, x, z)
            : null;
        if (spec.perch && !hostMatrix) return;
        const perchSource = spec.perch ? frame.templates(spec.perch.on) : null;
        const lift =
            spec.perch && perchSource
                ? perchSource.unitScale *
                  spec.perch.scale *
                  ("heightMetres" in spec.perch
                      ? spec.perch.heightMetres * PROP_SCALE
                      : perchSource.template.height * spec.perch.heightRatio)
                : 0;
        const position: Vector3Tuple = [
            x,
            ScenePieceKind.groundedHeight(
                source,
                (spec.perch && perchSource && hostMatrix
                    ? ScenePieceKind.baseGround(
                          frame.landMap,
                          perchSource,
                          hostMatrix.elements[12],
                          hostMatrix.elements[14],
                          spec.perch.scale
                      )
                    : ScenePieceKind.baseGround(frame.landMap, source, x, z, spec.scale)) -
                    spec.sink +
                    lift,
                spec.scale
            ),
            z,
        ];
        if (source && !ScenePieceKind.clearsJump(source, frame.landMap, position, yaw, spec.scale))
            return;
        if (
            frame.clearsWalkways &&
            spec.collides &&
            source &&
            !frame.landMap.occupancy.isBoxClear(
                {
                    centerX: x,
                    centerZ: z,
                    halfWidth: source.template.halfExtents.x * source.unitScale * spec.scale,
                    halfDepth: source.template.halfExtents.z * source.unitScale * spec.scale,
                },
                yaw,
                "prop"
            )
        )
            return;
        const firstAnchor = frame.out.effectAnchors.length;
        ScenePieceKind.emitModel(
            frame,
            spec.model,
            position,
            yaw,
            [spec.scale, spec.scale, spec.scale],
            spec.layer,
            spec.collides,
            spec.colliderShape,
            spec.isUnseated
        );
        if (spec.socketMarker) SinglePiece.markSockets(frame, spec.socketMarker, firstAnchor, yaw);
        if (source) SinglePiece.emitDress(frame, spec, source, position, yaw);
    }

    private static nearestMatrix(
        frame: IPieceFrame,
        model: SceneModel,
        x: number,
        z: number
    ): Matrix4 | null {
        let nearest: Matrix4 | null = null;
        let nearestSquared = Infinity;
        for (const mesh of frame.out.meshes) {
            if (mesh.model !== model) continue;
            const gapX = mesh.matrix.elements[12] - x;
            const gapZ = mesh.matrix.elements[14] - z;
            const gapSquared = gapX * gapX + gapZ * gapZ;
            if (gapSquared < nearestSquared) {
                if (gapSquared === 0) return mesh.matrix;
                nearest = mesh.matrix;
                nearestSquared = gapSquared;
            }
        }
        return nearest;
    }

    private static markSockets(
        frame: IPieceFrame,
        kind: SceneMarkerKind,
        firstAnchor: number,
        yaw: number
    ): void {
        const anchors = frame.out.effectAnchors;
        if (firstAnchor === anchors.length) return;
        const points = new Map<string, ILocalPoint>();
        for (let index = firstAnchor; index < anchors.length; index++) {
            const anchor = anchors[index];
            points.set(`${anchor.localX},${anchor.elevation},${anchor.localZ}`, anchor);
        }
        anchors.length = firstAnchor;
        for (const { localX, elevation, localZ } of points.values())
            ScenePieceKind.emitMarker(frame, kind, [localX, localZ], elevation, yaw);
    }

    private frontDepthOf(spec: ISinglePieceSpec, templates: SceneTemplateSource): number {
        return this.solidSize(spec, templates).halfDepth - Math.abs(spec.at[1]);
    }

    private static apronHalfWidthOf({ laneHalfWidth }: IFrontMarkers): number {
        return laneHalfWidth + PLAYER.radius;
    }

    override guardSpots(
        spec: ISinglePieceSpec,
        templates: SceneTemplateSource
    ): readonly Vector2Tuple[] {
        const { frontMarkers } = spec;
        if (!frontMarkers) return ScenePieceKind.noSpots;
        const source = templates(spec.model);
        const unitsPerMetre = source ? source.unitScale * spec.scale : 0;
        const spread =
            SinglePiece.apronHalfWidthOf(frontMarkers) +
            ENEMY_PLACEMENT.propClearanceRadius +
            PLAYER.radius;
        const along =
            spec.at[1] +
            this.frontDepthOf(spec, templates) -
            (frontMarkers.runMetres * unitsPerMetre) / 2;
        return [-1, 1].map((side): Vector2Tuple => [spec.at[0] + side * spread, along]);
    }

    private emitFrontMarkers(spec: ISinglePieceSpec, frame: IPieceFrame): void {
        const { frontMarkers } = spec;
        if (!frontMarkers) return;
        for (const spot of this.guardSpots(spec, frame.templates)) {
            const [x, z] = ScenePieceKind.toLocal(frame, spot);
            ScenePieceKind.emitMarker(
                frame,
                frontMarkers.kind,
                [x, z],
                frame.landMap.surfaceElevationAt(x, z),
                frame.yaw
            );
        }
        const apronDepth = ENEMY_PLACEMENT.stairApronDepth;
        const [apronX, apronZ] = ScenePieceKind.toLocal(frame, [
            spec.at[0],
            spec.at[1] + this.frontDepthOf(spec, frame.templates) + apronDepth / 2,
        ]);
        frame.landMap.occupancy.reserveBox(
            "enemyFree",
            {
                centerX: apronX,
                centerZ: apronZ,
                halfWidth: SinglePiece.apronHalfWidthOf(frontMarkers),
                halfDepth: apronDepth / 2,
            },
            frame.yaw
        );
    }

    private static emitDress(
        frame: IPieceFrame,
        spec: ISinglePieceSpec,
        host: ISceneTemplate,
        position: Vector3Tuple,
        yaw: number
    ): void {
        const { extras } = host.template;
        if (spec.dress.length === 0 || !extras) return;
        const hostFullScale = ScenePieceKind.unitScaled(
            [spec.scale, spec.scale, spec.scale],
            host.unitScale
        );
        for (const socket of extras.sockets) {
            if (socket.name !== SCENE_LAYOUT.dressSocket) continue;
            const model = pickRandomOrNull(spec.dress, frame.nextRandom);
            if (!model) continue;
            const point = ScenePieceKind.socketPoint(
                socket.at,
                position,
                ScenePieceKind.rotation.setFromAxisAngle(ScenePieceKind.upAxis, yaw),
                hostFullScale
            );
            ScenePieceKind.emitModel(
                frame,
                model,
                [
                    point.x,
                    ScenePieceKind.groundedHeight(frame.templates(model), point.y, 1),
                    point.z,
                ],
                yaw + (frame.nextRandom() - 0.5) * QUARTER_TURN,
                [1, 1, 1],
                spec.layer,
                false
            );
        }
    }

    override singles(spec: ISinglePieceSpec): readonly ISinglePieceSpec[] {
        return [spec];
    }

    models(spec: ISinglePieceSpec): readonly SceneModel[] {
        return [spec.model, ...(spec.perch ? [spec.perch.on] : []), ...spec.dress];
    }

    private static siteScale(
        source: ISceneTemplate,
        site: ISceneSite,
        height: number,
        { uniform, fillsDepth }: IStretchFit,
        nativeScale: number
    ): Vector3Tuple {
        const { halfExtents } = source.template;
        const widthScale = site.halfWidth / (halfExtents.x * source.unitScale);
        const heightScale = height / (halfExtents.y * 2 * source.unitScale);
        if (uniform) {
            const scale = (uniform === "height" ? heightScale : widthScale) * nativeScale;
            return [scale, scale, scale];
        }
        return [
            widthScale,
            heightScale,
            fillsDepth ? site.halfDepth / (halfExtents.z * source.unitScale) : nativeScale,
        ];
    }

    private static sitePosition(
        source: ISceneTemplate,
        site: ISceneSite,
        baseElevation: number,
        scale: Vector3Tuple,
        yaw: number
    ): Vector3Tuple {
        const { centerOffset } = source.template;
        const offsetX = centerOffset.x * source.unitScale * scale[0];
        const offsetZ = centerOffset.z * source.unitScale * scale[2];
        const cosYaw = Math.cos(yaw);
        const sinYaw = Math.sin(yaw);
        return [
            site.centerX - offsetX * cosYaw - offsetZ * sinYaw,
            ScenePieceKind.groundedHeight(source, baseElevation, scale[1]),
            site.centerZ + offsetX * sinYaw - offsetZ * cosYaw,
        ];
    }
}

function isWallRunnable(template: IModelTemplate): boolean {
    return template.extras !== null && "wallRunnable" in template.extras
        ? template.extras.wallRunnable
        : false;
}

export function pieceYaw(spec: ISinglePieceSpec, leanAngle: number): number {
    return spec.mirrored ? mirroredYaw(spec.yaw, leanAngle, 0) : spec.yaw;
}

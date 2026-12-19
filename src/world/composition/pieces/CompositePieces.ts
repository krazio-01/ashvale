import { Vector3 } from "three";
import type { Vector2Tuple, Vector3Tuple } from "three";
import type { IModelTemplate, ISolidSize, IStairsProfile, PropColliderShape } from "@/types/world";
import type {
    IBoulderFacePieceSpec,
    IFlightPieceSpec,
    IFootprint,
    ISinglePieceSpec,
    IStructurePieceSpec,
    IStructureRecipe,
    SceneModel,
    StructureCellKind,
} from "@/types/scenes";
import { PropLayer as Layer } from "@/types/world";
import type { LandMap } from "@/world/terrain/landMap/LandMap";
import { walkRiseLimit } from "@/world/terrain/ReachabilityChecker";
import { templateBoxCollider } from "@/systems/physics/RapierWorld";
import {
    FLIGHT_LAYOUT,
    layerCollides,
    BLOCKER_BAND,
    BOULDER_FACE,
    ROCK_EMBED,
    SCENE_LAYOUT,
    singleSpec,
} from "@/constants/placement";
import { PLAYER, PLAYER_MOTOR_TUNING, UNCLIMBABLE_RISE, PLAYER_REACH } from "@/constants/player";
import { isWetDepth } from "@/constants/world";
import {
    stairsHalfReachOf,
    stairsHalfWidthAt,
    stairsProfileOf,
    stairsRiseShareAt,
    stairsSwayAt,
} from "@/constants/realm";
import { boxFrameOf, yawedPointX, yawedPointZ } from "@/lib/groundBoxes";
import {
    clamp,
    FULL_TURN,
    lerp,
    pickRandom,
    pickRandomOrNull,
    QUARTER_TURN,
    randomOffset,
    valueInRange,
} from "@/lib/helpers";
import { segmentFrame } from "@/lib/lineGeometry";
import { ScenePieceKind, SinglePiece } from "@/world/composition/pieces/ScenePieceKind";
import type {
    ISceneOutput,
    ISceneTemplate,
    SceneTemplateSource,
    IPieceFrame,
} from "@/world/composition/pieces/ScenePieceKind";

interface IFlightPath {
    profile: IStairsProfile;
    slopeAt: (along: number) => number;
    centreAt: (along: number) => number;
    halfWidthAt: (along: number) => number;
}

interface IFlightSlab {
    across: number;
    along: number;
    halfAcross: number;
    halfAlong: number;
}

interface IFlightCrack {
    from: number;
    to: number;
    along: number;
    depth: number;
}

interface ICrestRock {
    spot: Vector2Tuple;
    halfAlong: number;
    halfDepth: number;
    standing: number;
    top: number;
    drop: number;
    model: SceneModel;
    source: NonNullable<ReturnType<SceneTemplateSource>>;
    footing: Vector2Tuple;
    yaw: number;
    scale: Vector3Tuple;
    crest: number;
    heightShare: number;
    topShare: number;
}

interface IStructureMetrics {
    cellSize: number;
    courseHeight: number;
    widthCells: number;
    depthCells: number;
}

export class FlightPiece extends ScenePieceKind<IFlightPieceSpec> {
    private static readonly single = new SinglePiece();

    solidSize(): Readonly<ISolidSize> {
        return ScenePieceKind.noSize;
    }

    footprint(): null {
        return null;
    }

    place(spec: IFlightPieceSpec, frame: IPieceFrame): void {
        const { baseElevation, topElevation, halfDepth, halfWidth } = frame.site;
        if (
            baseElevation === null ||
            topElevation === null ||
            !(halfDepth > 0 && spec.treadDepth > 0)
        )
            return;
        const profile = stairsProfileOf(topElevation - baseElevation, halfDepth * 2);
        const travelledAt = (along: number) => halfDepth - along;
        const path: IFlightPath = {
            profile,
            slopeAt: (along) =>
                lerp(baseElevation, topElevation, stairsRiseShareAt(profile, travelledAt(along))),
            centreAt: (along) => stairsSwayAt(profile, travelledAt(along)),
            halfWidthAt: (along) => stairsHalfWidthAt(profile, travelledAt(along), spec.pathWidth),
        };
        FlightPiece.placeTreads(spec, frame, path, topElevation - baseElevation);
        const halfPath = spec.pathWidth / 2;
        const top = topElevation + spec.sideLip;
        const frontStart = halfPath + (spec.guards ? FLIGHT_LAYOUT.guardGap * 2 : 0);
        const rowAcross = stairsHalfReachOf(spec.pathWidth);
        for (const side of [-1, 1]) {
            FlightPiece.placeRow(spec, frame, {
                from: [side * rowAcross, halfDepth],
                to: [side * rowAcross, -halfDepth - spec.sideReach],
                outward: [side, 0],
                groundAt: path.slopeAt,
                top,
            });
            if (halfWidth > frontStart)
                FlightPiece.placeRow(spec, frame, {
                    from: [side * frontStart, halfDepth],
                    to: [side * halfWidth, halfDepth],
                    outward: [0, 1],
                    groundAt: () => baseElevation,
                    top,
                });
        }
        if (spec.guards)
            for (const guard of FlightPiece.guardSpecs(spec.guards, halfPath, halfDepth))
                FlightPiece.single.place(guard, frame);
        if (spec.crown)
            FlightPiece.single.place(
                FlightPiece.standing(
                    spec.crown,
                    [0, -halfDepth - FLIGHT_LAYOUT.crownSetback],
                    false,
                    false
                ),
                frame
            );
    }

    override singles(spec: IFlightPieceSpec): readonly ISinglePieceSpec[] {
        return spec.guards ? FlightPiece.guardSpecs(spec.guards, spec.pathWidth / 2, 0) : [];
    }

    private static guardSpecs(
        model: SceneModel,
        halfPath: number,
        halfDepth: number
    ): ISinglePieceSpec[] {
        return [-1, 1].map((side) =>
            FlightPiece.standing(
                model,
                [
                    side * (halfPath + FLIGHT_LAYOUT.guardGap),
                    halfDepth + FLIGHT_LAYOUT.guardSetback,
                ],
                true,
                side > 0
            )
        );
    }

    models(spec: IFlightPieceSpec): readonly SceneModel[] {
        return [
            ...spec.treads,
            ...spec.sides,
            ...spec.edging,
            ...(spec.guards ? [spec.guards] : []),
            ...(spec.crown ? [spec.crown] : []),
        ];
    }

    private static standing(
        model: SceneModel,
        at: Vector2Tuple,
        collides: boolean,
        mirrored: boolean
    ): ISinglePieceSpec {
        return singleSpec(model, at, { mirrored, collides, layer: Layer.Structure });
    }

    private static placeTreads(
        spec: IFlightPieceSpec,
        frame: IPieceFrame,
        path: IFlightPath,
        totalRise: number
    ): void {
        const { halfDepth } = frame.site;
        const { profile, slopeAt, centreAt, halfWidthAt } = path;
        const count = Math.max(1, Math.round(profile.run / spec.treadDepth));
        const { nextRandom } = frame;
        const depthShares: number[] = [];
        const isSimilarDepth = (first: number, second: number) =>
            Math.abs(first - second) < second * FLIGHT_LAYOUT.similarDepthShare;
        for (let tread = 0; tread < count; tread += 1) {
            const share = valueInRange(FLIGHT_LAYOUT.treadDepthShare, nextRandom());
            const previous = depthShares[tread - 1];
            const isRun =
                tread > 1 &&
                isSimilarDepth(share, previous) &&
                isSimilarDepth(previous, depthShares[tread - 2]);
            const apart = previous * (1 + FLIGHT_LAYOUT.similarDepthShare * 2);
            depthShares.push(
                isRun
                    ? apart <= FLIGHT_LAYOUT.treadDepthShare[1]
                        ? apart
                        : previous * (1 - FLIGHT_LAYOUT.similarDepthShare * 2)
                    : share
            );
        }
        const depthShareTotal = depthShares.reduce((sum, share) => sum + share, 0);
        const rise = totalRise / count;
        const widths: number[] = [];
        const slabs: IFlightSlab[] = [];
        const cracks: IFlightCrack[] = [];
        let travelled = 0;
        for (let tread = 0; tread < count; tread += 1) {
            const depth = (profile.run * depthShares[tread]) / depthShareTotal;
            const along = halfDepth - travelled - depth / 2;
            travelled += depth;
            const model = pickRandomOrNull(spec.treads, nextRandom);
            const source = model ? frame.templates(model) : null;
            if (!model || !source) return;
            const { halfExtents } = source.template;
            const naturalWidth = halfExtents.x * 2 * source.unitScale;
            const naturalHeight = source.template.height * source.unitScale;
            if (!(naturalWidth > 0 && naturalHeight > 0 && halfExtents.z > 0)) return;
            const depthScale = depth / (halfExtents.z * 2 * source.unitScale);
            const narrowest = naturalWidth * FLIGHT_LAYOUT.slabWidthShare[0];
            const treadWidth =
                halfWidthAt(along) * 2 * valueInRange(FLIGHT_LAYOUT.treadWidthShare, nextRandom());
            widths.length = 0;
            for (let filled = 0; filled < treadWidth;) {
                const width = Math.min(
                    naturalWidth * valueInRange(FLIGHT_LAYOUT.slabWidthShare, nextRandom()),
                    treadWidth - filled
                );
                if (width < narrowest && widths.length > 0) widths[widths.length - 1] += width;
                else widths.push(width);
                filled += width;
            }
            let left = centreAt(along) - treadWidth / 2;
            for (const [slabIndex, fullWidth] of widths.entries()) {
                const isFirst = slabIndex === 0;
                const isEnd = isFirst || slabIndex === widths.length - 1;
                if (!isEnd && nextRandom() < FLIGHT_LAYOUT.crackChance) {
                    cracks.push({ from: left, to: left + fullWidth, along, depth });
                    left += fullWidth;
                    continue;
                }
                const lost =
                    isEnd && nextRandom() < FLIGHT_LAYOUT.brokenEndChance
                        ? fullWidth * valueInRange(FLIGHT_LAYOUT.brokenEndShare, nextRandom())
                        : 0;
                const slabWidth = fullWidth - lost;
                const slabLeft = left + (isFirst ? lost : 0);
                if (lost > 0)
                    cracks.push(
                        isFirst
                            ? { from: left, to: left + lost, along, depth }
                            : { from: left + slabWidth, to: left + fullWidth, along, depth }
                    );
                left += fullWidth;
                const widthScale = slabWidth / naturalWidth;
                const top =
                    slopeAt(along) + (nextRandom() - 0.5) * rise * FLIGHT_LAYOUT.treadRiseJitter;
                const centreAcross = slabLeft + slabWidth / 2;
                const centreAlong =
                    along + (nextRandom() - 0.5) * depth * FLIGHT_LAYOUT.treadShiftShare;
                slabs.push({
                    across: centreAcross,
                    along: centreAlong,
                    halfAcross: slabWidth / 2,
                    halfAlong: depth / 2,
                });
                const footprintCentre = ScenePieceKind.toLocal(frame, [centreAcross, centreAlong]);
                const footprintGround = ScenePieceKind.groundRangeUnder(
                    frame.landMap,
                    footprintCentre,
                    slabWidth / 2,
                    depth / 2,
                    frame.yaw
                ).lowest;
                const plannedHeight = clamp(
                    rise * (1 + FLIGHT_LAYOUT.treadBuryShare),
                    (naturalHeight * Math.max(widthScale, depthScale)) /
                        SCENE_LAYOUT.maxStretchRatio,
                    naturalHeight * Math.min(widthScale, depthScale) * SCENE_LAYOUT.maxStretchRatio
                );
                const totalHeight = top - Math.min(top - plannedHeight, footprintGround);
                if (!(plannedHeight > 0)) continue;
                const stack = Math.ceil(totalHeight / plannedHeight);
                const slabHeight = totalHeight / stack;
                const scale: Vector3Tuple = [widthScale, slabHeight / naturalHeight, depthScale];
                const [x, z] = footprintCentre;
                const yaw = frame.yaw + (nextRandom() - 0.5) * FLIGHT_LAYOUT.treadYawJitter;
                for (let layer = 1; layer <= stack; layer += 1)
                    ScenePieceKind.emitModel(
                        frame,
                        model,
                        [
                            x,
                            ScenePieceKind.groundedHeight(
                                source,
                                top - slabHeight * layer,
                                scale[1]
                            ),
                            z,
                        ],
                        yaw,
                        scale,
                        Layer.Structure,
                        false
                    );
            }
        }
        for (const crack of cracks) {
            if (!(nextRandom() < FLIGHT_LAYOUT.plantChance)) continue;
            const across = lerp(crack.from, crack.to, nextRandom());
            const along = crack.along + (nextRandom() - 0.5) * crack.depth;
            const clearance = FLIGHT_LAYOUT.plantClearance;
            const isOnTread = slabs.some(
                (slab) =>
                    Math.abs(across - slab.across) < slab.halfAcross + clearance &&
                    Math.abs(along - slab.along) < slab.halfAlong + clearance
            );
            if (!isOnTread) FlightPiece.placeEdging(spec, frame, slopeAt(along), [across, along]);
        }
    }

    private static placeEdging(
        spec: IFlightPieceSpec,
        frame: IPieceFrame,
        ground: number,
        at: Vector2Tuple
    ): void {
        const model = pickRandomOrNull(spec.edging, frame.nextRandom);
        const source = model ? frame.templates(model) : null;
        if (!model || !source) return;
        const scale = valueInRange(FLIGHT_LAYOUT.edgingScale, frame.nextRandom());
        const [x, z] = ScenePieceKind.toLocal(frame, at);
        ScenePieceKind.emitMesh(
            frame,
            model,
            [x, ScenePieceKind.groundedHeight(source, ground, scale), z],
            frame.nextRandom() * FULL_TURN,
            [scale, scale, scale],
            Layer.Groundcover
        );
    }

    private static placeRow(
        spec: IFlightPieceSpec,
        frame: IPieceFrame,
        row: {
            from: Vector2Tuple;
            to: Vector2Tuple;
            outward: Vector2Tuple;
            groundAt: (along: number) => number;
            top: number;
        }
    ): void {
        const [fromX, fromZ] = row.from;
        const {
            alongX: directionX,
            alongZ: directionZ,
            length: span,
        } = segmentFrame(fromX, fromZ, row.to[0], row.to[1]);
        if (span <= 0) return;
        const lineYaw = Math.abs(directionZ) > Math.abs(directionX) ? QUARTER_TURN : 0;
        let travelled = 0;
        while (travelled < span) {
            const model = pickRandomOrNull(spec.sides, frame.nextRandom);
            const source = model ? frame.templates(model) : null;
            if (!model || !source) return;
            const { halfExtents, height } = source.template;
            const naturalHeight = height * source.unitScale;
            const plannedGround =
                row.groundAt(fromZ + directionZ * travelled) - FLIGHT_LAYOUT.sideSink;
            const plannedScale = (row.top - plannedGround) / naturalHeight;
            if (!(plannedScale > 0 && Number.isFinite(plannedScale))) return;
            const plannedUnits = source.unitScale * plannedScale;
            const isLongAlongX = halfExtents.x >= halfExtents.z;
            const length = (isLongAlongX ? halfExtents.x : halfExtents.z) * plannedUnits;
            const across =
                (isLongAlongX ? halfExtents.z : halfExtents.x) * plannedUnits +
                length * Math.sin(FLIGHT_LAYOUT.sideYawJitter / 2);
            const yaw =
                frame.yaw +
                lineYaw +
                (isLongAlongX ? 0 : QUARTER_TURN) +
                (frame.nextRandom() < 0.5 ? Math.PI : 0) +
                (frame.nextRandom() - 0.5) * FLIGHT_LAYOUT.sideYawJitter;
            const at = ScenePieceKind.toLocal(frame, [
                fromX + directionX * (travelled + length) + row.outward[0] * across,
                fromZ + directionZ * (travelled + length) + row.outward[1] * across,
            ]);
            const next = travelled + length * 2 * FLIGHT_LAYOUT.sideSpacingShare;
            if (!(next > travelled)) return;
            travelled = next;
            const [x, z] = at;
            const ground = Math.min(
                plannedGround,
                frame.landMap.surfaceElevationAt(x, z) - FLIGHT_LAYOUT.sideSink
            );
            const reach = source.template.baseRadius * plannedUnits;
            let isWet = false;
            for (let sample = 0; !isWet && sample <= SCENE_LAYOUT.baseGroundSamples; sample += 1) {
                const angle = (sample / SCENE_LAYOUT.baseGroundSamples) * FULL_TURN;
                const distance = sample === SCENE_LAYOUT.baseGroundSamples ? 0 : reach;
                isWet = isWetDepth(
                    frame.landMap.waterDepthAt(
                        x + Math.sin(angle) * distance,
                        z + Math.cos(angle) * distance
                    )
                );
            }
            if (isWet || plannedGround - ground > (naturalHeight * plannedScale) / 2) continue;
            ScenePieceKind.emitModel(
                frame,
                model,
                [x, ScenePieceKind.groundedHeight(source, ground, plannedScale), z],
                yaw,
                [plannedScale, plannedScale, plannedScale],
                spec.sideLayer,
                true
            );
        }
    }
}

export class BoulderFacePiece extends ScenePieceKind<IBoulderFacePieceSpec> {
    private static readonly passage = PLAYER.radius * 2;

    footprint(): IFootprint {
        return {
            at: [0, 0],
            yaw: 0,
            halfX: BOULDER_FACE.segmentHalfLength,
            halfZ: BOULDER_FACE.bulge,
        };
    }

    solidSize(): Readonly<ISolidSize> {
        const { segmentHalfLength, bulge } = BOULDER_FACE;
        return ScenePieceKind.boxSize(this.footprint(), segmentHalfLength + bulge);
    }

    place(spec: IBoulderFacePieceSpec, frame: IPieceFrame): void {
        BoulderFacePiece.placeCrest(spec, frame);
    }

    models({ models, footModels = [] }: IBoulderFacePieceSpec): readonly SceneModel[] {
        return [...models, ...footModels];
    }

    private static placeCrest(spec: IBoulderFacePieceSpec, frame: IPieceFrame): void {
        const { crestShare } = spec;
        const { site, nextRandom, landMap } = frame;
        const { sink, heightFit, widthShare, depthShare, spacingShare } = BOULDER_FACE;
        const { crestSkew, crestStagger, crestYawJitter, alongPerDepth, groundFits } = BLOCKER_BAND;
        const collides = layerCollides(Layer.Rock, null);
        const deepestHalf = site.halfDepth * BLOCKER_BAND.depthPerThickness;
        const ring = PLAYER_REACH.leapReach;
        const crestRocks: ICrestRock[] = [];
        let staggerSide = nextRandom() < 0.5 ? 1 : -1;
        let travelled = -site.halfWidth;
        let startShift = 0;
        let endsAtPit = false;
        while (travelled < site.halfWidth) {
            const model = pickRandomOrNull(spec.models, nextRandom);
            const source = model ? frame.templates(model) : null;
            if (!model || !source) return;
            const { unitScale } = source;
            const { halfExtents, centerOffset } = source.template;
            const crest = UNCLIMBABLE_RISE * valueInRange(crestShare, nextRandom() ** crestSkew);
            const heightShare = valueInRange(heightFit, nextRandom());
            const topShare = (1 + sink) * heightShare - sink;
            const widthStretch = valueInRange(widthShare, nextRandom());
            const depthStretch = valueInRange(depthShare, nextRandom());
            let turn = randomOffset(nextRandom, crestYawJitter);
            const baseYaw = frame.yaw + (nextRandom() < 0.5 ? Math.PI : 0);
            let turnCosine = Math.abs(Math.cos(turn));
            let turnSine = Math.abs(Math.sin(turn));
            let yaw = baseYaw + turn;
            const [highX, highZ] = ScenePieceKind.toLocal(frame, [travelled, site.halfDepth]);
            const [lowX, lowZ] = ScenePieceKind.toLocal(frame, [travelled, -site.halfDepth]);
            const terraceRise =
                landMap.surfaceElevationAt(highX, highZ) - landMap.surfaceElevationAt(lowX, lowZ);
            const stagger =
                Math.abs(terraceRise) > walkRiseLimit(site.halfDepth * 2)
                    ? Math.sign(terraceRise) * crestStagger
                    : staggerSide * crestStagger * nextRandom();
            staggerSide = -staggerSide;
            const deepest = deepestHalf / (halfExtents.z * unitScale * depthStretch);
            let rise = crest / topShare;
            let lowest = 0;
            let highest = 0;
            let scale: Vector3Tuple = [0, 0, 0];
            let spot: Vector2Tuple = [0, 0];
            let halfAlong = 0;
            let halfDepth = 0;
            let pitShift = 0;
            for (let fit = 0; fit <= groundFits; fit += 1) {
                const fitted = (rise * (1 + sink) * heightShare) / (halfExtents.y * 2 * unitScale);
                const spread = Math.min(fitted, deepest);
                const depthScale = spread * depthStretch;
                halfDepth = halfExtents.z * unitScale * depthScale;
                const offsetZ = centerOffset.z * unitScale * depthScale;
                const widest =
                    Math.max(0, site.halfWidth - (halfDepth + Math.abs(offsetZ)) * turnSine) /
                    (turnCosine * (halfExtents.x + Math.abs(centerOffset.x)) * unitScale);
                scale = [
                    Math.min(Math.min(fitted, spread * alongPerDepth) * widthStretch, widest),
                    fitted,
                    depthScale,
                ];
                halfAlong = halfExtents.x * unitScale * scale[0];
                const offsetX = centerOffset.x * unitScale * scale[0];
                const reachAlong =
                    (halfAlong + Math.abs(offsetX)) * turnCosine +
                    (halfDepth + Math.abs(offsetZ)) * turnSine;
                const room = Math.max(0, site.halfWidth - reachAlong);
                spot = [clamp(travelled + halfAlong, -room, room), stagger * halfDepth];
                const footing = BoulderFacePiece.footingOf(frame, source, scale, yaw, spot);
                pitShift = BoulderFacePiece.pitShift(frame, footing, halfAlong, halfDepth, yaw);
                if (pitShift !== 0 && turn !== 0) {
                    turn = 0;
                    turnCosine = 1;
                    turnSine = 0;
                    yaw = baseYaw;
                    fit = -1;
                    continue;
                }
                spot[0] += pitShift;
                footing[0] += frame.yawCosine * pitShift;
                footing[1] -= frame.yawSine * pitShift;
                if (fit === groundFits) break;
                highest = BoulderFacePiece.highestGroundAround(
                    landMap,
                    footing,
                    halfAlong + ring,
                    halfDepth + ring,
                    yaw
                );
                lowest = ScenePieceKind.groundRangeUnder(
                    landMap,
                    footing,
                    halfAlong,
                    halfDepth,
                    yaw
                ).lowest;
                rise = (highest - lowest + crest) / topShare;
            }
            if (crestRocks.length === 0) startShift = pitShift;
            const start = pitShift > 0 ? spot[0] - halfAlong : travelled;
            const next = start + halfAlong * 2 * spacingShare;
            if (!(next > travelled && Number.isFinite(next))) break;
            const crestTop =
                ScenePieceKind.groundedHeight(source, lowest - rise * sink, scale[1]) +
                (centerOffset.y + halfExtents.y) * unitScale * scale[1];
            crestRocks.push({
                spot,
                halfAlong,
                halfDepth,
                standing: crestTop - highest,
                top: crestTop,
                drop: highest - lowest,
                model,
                source,
                footing: BoulderFacePiece.footingOf(frame, source, scale, yaw, spot),
                yaw,
                scale,
                crest,
                heightShare,
                topShare,
            });
            if (pitShift < 0) {
                endsAtPit = true;
                break;
            }
            travelled = next;
        }
        if (crestRocks.length === 0) return;
        const footModels = spec.footModels ?? spec.models;
        for (const crestRock of crestRocks)
            BoulderFacePiece.placeFootRocks(frame, footModels, crestRock, crestRocks);
        BoulderFacePiece.foldEnd(frame, footModels, crestRocks[crestRocks.length - 1], crestRocks);
        const wedgeRocks = [
            ...(startShift > 0 ? BoulderFacePiece.fillPitWedge(frame, crestRocks[0], -1) : []),
            ...(endsAtPit
                ? BoulderFacePiece.fillPitWedge(frame, crestRocks[crestRocks.length - 1], 1)
                : []),
        ];
        for (const crestRock of [...crestRocks, ...wedgeRocks])
            BoulderFacePiece.seatCrest(frame, crestRock, collides);
    }

    private static footingOf(
        frame: IPieceFrame,
        { template, unitScale }: ICrestRock["source"],
        scale: Vector3Tuple,
        yaw: number,
        spot: Vector2Tuple
    ): Vector2Tuple {
        const [x, z] = ScenePieceKind.toLocal(frame, spot);
        const offsetX = template.centerOffset.x * unitScale * scale[0];
        const offsetZ = template.centerOffset.z * unitScale * scale[2];
        const cosYaw = Math.cos(yaw);
        const sinYaw = Math.sin(yaw);
        return [
            yawedPointX(x, offsetX, offsetZ, cosYaw, sinYaw),
            yawedPointZ(z, offsetX, offsetZ, cosYaw, sinYaw),
        ];
    }

    private static fillPitWedge(
        frame: IPieceFrame,
        rock: Readonly<ICrestRock>,
        side: number
    ): ICrestRock[] {
        const { landMap } = frame;
        const raggedness = landMap.pits.reduce(
            (widest, pit) => Math.max(widest, pit.outline.growth),
            0
        );
        if (raggedness <= BoulderFacePiece.passage) return [];

        const slices = Math.ceil((rock.halfDepth * 2) / raggedness);
        const sliceHalf = rock.halfDepth / slices;
        const wedgeRocks: ICrestRock[] = [];
        for (let slice = 0; slice < slices; slice += 1) {
            const across = rock.spot[1] + (slice * 2 + 1 - slices) * sliceHalf;
            const thin = BoulderFacePiece.wedgeAt(frame, rock, side, across, sliceHalf);
            if (thin)
                wedgeRocks.push(BoulderFacePiece.thickenWedge(frame, rock, side, across, thin));
        }
        return wedgeRocks;
    }

    private static thickenWedge(
        frame: IPieceFrame,
        rock: Readonly<ICrestRock>,
        side: number,
        across: number,
        thin: ICrestRock
    ): ICrestRock {
        let widest = Math.min(
            BoulderFacePiece.heightOf(thin) / BOULDER_FACE.maximumAspect / 2,
            rock.halfDepth
        );
        let narrowest = thin.halfDepth;
        let half = widest;
        let wedge = thin;
        for (let refine = 0; refine <= BLOCKER_BAND.pitFlushRefinements; refine += 1) {
            if (half <= narrowest) break;
            const room = rock.halfDepth - half;
            const candidate = BoulderFacePiece.wedgeAt(
                frame,
                rock,
                side,
                clamp(across, rock.spot[1] - room, rock.spot[1] + room),
                half
            );
            if (candidate) {
                wedge = candidate;
                if (half === widest) break;
                narrowest = half;
            } else widest = half;
            half = (narrowest + widest) / 2;
        }
        return wedge;
    }

    private static wedgeAt(
        frame: IPieceFrame,
        rock: Readonly<ICrestRock>,
        side: number,
        across: number,
        thickHalf: number
    ): ICrestRock | null {
        const { site } = frame;
        const { pitSampleSpacing } = BLOCKER_BAND;
        const probe = ScenePieceKind.toLocal(frame, [
            side * (site.halfWidth - pitSampleSpacing),
            across,
        ]);
        const flushEdge =
            side * site.halfWidth +
            BoulderFacePiece.pitShift(frame, probe, pitSampleSpacing, thickHalf, rock.yaw);
        const gap = side * (flushEdge - (rock.spot[0] + side * rock.halfAlong));
        if (gap <= BoulderFacePiece.passage) return null;

        let halfAlong = gap / BOULDER_FACE.spacingShare / 2;
        let wedge = BoulderFacePiece.wedgeSlice(
            frame,
            rock,
            flushEdge,
            side,
            across,
            halfAlong,
            thickHalf
        );
        const tallHalfAlong = BoulderFacePiece.heightOf(wedge) / BOULDER_FACE.maximumAspect / 2;
        if (tallHalfAlong > halfAlong) {
            halfAlong = tallHalfAlong;
            wedge = BoulderFacePiece.wedgeSlice(
                frame,
                rock,
                flushEdge,
                side,
                across,
                halfAlong,
                thickHalf
            );
        }
        return BoulderFacePiece.pitShift(frame, wedge.footing, halfAlong, thickHalf, rock.yaw) === 0
            ? wedge
            : null;
    }

    private static heightOf({ scale, source }: Readonly<ICrestRock>): number {
        return scale[1] * source.template.halfExtents.y * 2 * source.unitScale;
    }

    private static wedgeSlice(
        frame: IPieceFrame,
        rock: Readonly<ICrestRock>,
        flushEdge: number,
        side: number,
        across: number,
        halfAlong: number,
        sliceHalf: number
    ): ICrestRock {
        const { halfExtents } = rock.source.template;
        const { unitScale } = rock.source;
        const spot: Vector2Tuple = [flushEdge - side * halfAlong, across];
        const scale: Vector3Tuple = [
            halfAlong / (halfExtents.x * unitScale),
            rock.scale[1],
            sliceHalf / (halfExtents.z * unitScale),
        ];
        const wedge = {
            ...rock,
            spot,
            halfAlong,
            halfDepth: sliceHalf,
            scale,
            footing: BoulderFacePiece.footingOf(frame, rock.source, scale, rock.yaw, spot),
        };
        scale[1] = BoulderFacePiece.crestFitOf(frame, wedge).heightScale;
        return wedge;
    }

    private static crestFitOf(
        frame: IPieceFrame,
        crestRock: ICrestRock
    ): { rise: number; lowest: number; heightScale: number } {
        const { landMap } = frame;
        const { source, footing, yaw, halfAlong, halfDepth } = crestRock;
        const highest = BoulderFacePiece.highestGroundAround(
            landMap,
            footing,
            halfAlong + PLAYER_REACH.leapReach,
            halfDepth + PLAYER_REACH.leapReach,
            yaw
        );
        const { lowest } = ScenePieceKind.groundRangeUnder(
            landMap,
            footing,
            halfAlong,
            halfDepth,
            yaw
        );
        const rise = (highest - lowest + crestRock.crest) / crestRock.topShare;
        const heightScale =
            (rise * (1 + BOULDER_FACE.sink) * crestRock.heightShare) /
            (source.template.halfExtents.y * 2 * source.unitScale);
        return { rise, lowest, heightScale };
    }

    private static seatCrest(frame: IPieceFrame, crestRock: ICrestRock, collides: boolean): void {
        const { sink } = BOULDER_FACE;
        const { model, source, footing, yaw, scale, halfAlong, halfDepth } = crestRock;
        const { rise, lowest, heightScale } = BoulderFacePiece.crestFitOf(frame, crestRock);
        scale[1] = heightScale;
        const [x, z] = ScenePieceKind.toLocal(frame, crestRock.spot);
        const { meshes, colliders, crestRocks } = frame.out;
        const colliderCount = colliders.length;
        BoulderFacePiece.emitBoulder(
            frame,
            model,
            [x, ScenePieceKind.groundedHeight(source, lowest - rise * sink, scale[1]), z],
            yaw,
            scale,
            0.5,
            collides,
            "cuboid"
        );
        if (colliders.length > colliderCount)
            crestRocks.push({
                mesh: meshes[meshes.length - 1],
                collider: colliders[colliders.length - 1],
                footing,
                halfAlong,
                halfDepth,
                yaw,
                crest: crestRock.crest,
            });
    }

    static settleCrests(landMap: LandMap, crestRocks: ISceneOutput["crestRocks"]): void {
        const ring = PLAYER_REACH.leapReach;
        for (const { mesh, collider, footing, halfAlong, halfDepth, yaw, crest } of crestRocks) {
            if (collider.kind !== "cuboid") continue;
            const highest = BoulderFacePiece.highestGroundAround(
                landMap,
                footing,
                halfAlong + ring,
                halfDepth + ring,
                yaw
            );
            const halfHeight = collider.halfExtents[1];
            const bottom = collider.at[1] - halfHeight;
            const shortfall = highest + crest - (bottom + halfHeight * 2);
            if (shortfall <= 0) continue;
            const ratio = 1 + shortfall / (halfHeight * 2);
            const { elements } = mesh.matrix;
            elements[5] *= ratio;
            elements[13] = bottom - (bottom - elements[13]) * ratio;
            collider.halfExtents[1] = halfHeight * ratio;
            collider.at[1] = bottom + halfHeight * ratio;
        }
    }

    private static pitShift(
        { landMap, yawCosine, yawSine }: IPieceFrame,
        [footingX, footingZ]: Vector2Tuple,
        halfAlong: number,
        halfDepth: number,
        yaw: number
    ): number {
        if (landMap.pits.length === 0) return 0;
        const rock = boxFrameOf(
            { centerX: footingX, centerZ: footingZ, halfWidth: halfAlong, halfDepth },
            yaw
        );
        let shift = 0;
        let originX = footingX;
        let originZ = footingZ;
        const isOverlapping = (pit: LandMap["pits"][number], offset: number): boolean => {
            rock.centerX = originX + yawCosine * offset;
            rock.centerZ = originZ - yawSine * offset;
            return pit.outline.reachesBox(rock, BLOCKER_BAND.pitSampleSpacing);
        };
        for (const pit of landMap.pits) {
            if (!pit.outline.reachesBox(rock, BLOCKER_BAND.pitSampleSpacing)) continue;
            const ahead =
                (pit.centerX - rock.centerX) * yawCosine - (pit.centerZ - rock.centerZ) * yawSine;
            const step = ahead > 0 ? -pit.lookBand.outward : pit.lookBand.outward;
            originX = rock.centerX;
            originZ = rock.centerZ;
            let clear = step;
            while (isOverlapping(pit, clear)) clear += step;
            let overlapping = clear - step;
            for (let refine = 0; refine < BLOCKER_BAND.pitFlushRefinements; refine += 1) {
                const middle = (overlapping + clear) / 2;
                if (isOverlapping(pit, middle)) overlapping = middle;
                else clear = middle;
            }
            rock.centerX = originX + yawCosine * clear;
            rock.centerZ = originZ - yawSine * clear;
            shift += clear;
        }
        return shift;
    }

    private static highestGroundAround(
        landMap: LandMap,
        [centreX, centreZ]: Vector2Tuple,
        halfAcross: number,
        halfAlong: number,
        yaw: number
    ): number {
        const cosYaw = Math.cos(yaw);
        const sinYaw = Math.sin(yaw);
        const reachX = Math.abs(cosYaw) * halfAcross + Math.abs(sinYaw) * halfAlong;
        const reachZ = Math.abs(sinYaw) * halfAcross + Math.abs(cosYaw) * halfAlong;
        let highest = landMap.surfaceElevationAt(centreX, centreZ);
        landMap.forEachPointIn(
            centreX - reachX,
            centreX + reachX,
            centreZ - reachZ,
            centreZ + reachZ,
            (_index, pointX, pointZ) => {
                const offsetX = pointX - centreX;
                const offsetZ = pointZ - centreZ;
                if (
                    Math.abs(offsetX * cosYaw - offsetZ * sinYaw) <= halfAcross &&
                    Math.abs(offsetX * sinYaw + offsetZ * cosYaw) <= halfAlong
                )
                    highest = Math.max(highest, landMap.surfaceElevationAt(pointX, pointZ));
            }
        );
        return highest;
    }

    private static placeFootRocks(
        frame: IPieceFrame,
        models: readonly SceneModel[],
        crestRock: Readonly<ICrestRock>,
        crestRocks: readonly ICrestRock[]
    ): void {
        const { landMap, nextRandom } = frame;
        const { perCrest, downhillShare, heightShare, dropShare, tuck, reach, farShrink } =
            BLOCKER_BAND.foot;
        const {
            spot: [along, across],
            halfAlong,
            halfDepth,
            standing,
            top,
        } = crestRock;
        const sideReach = halfDepth + landMap.cellSize;
        const [backX, backZ] = ScenePieceKind.toLocal(frame, [along, across - sideReach]);
        const [frontX, frontZ] = ScenePieceKind.toLocal(frame, [along, across + sideReach]);
        const backGround = landMap.surfaceElevationAt(backX, backZ);
        const frontGround = landMap.surfaceElevationAt(frontX, frontZ);
        const downhill = backGround < frontGround ? -1 : 1;
        const shoulder = top - standing;
        const count = Math.round(valueInRange(perCrest, nextRandom()));
        const spread = halfAlong * BLOCKER_BAND.foot.alongSpread;
        for (let index = 0; index < count; index += 1) {
            const side = nextRandom() < downhillShare ? downhill : -downhill;
            const sideDrop = Math.max(0, shoulder - (side < 0 ? backGround : frontGround));
            const outward = nextRandom();
            const footHeight =
                (standing * valueInRange(heightShare, nextRandom()) +
                    sideDrop * valueInRange(dropShare, nextRandom())) *
                lerp(1, farShrink, outward);
            const footAlong = along + (nextRandom() * 2 - 1) * spread;
            BoulderFacePiece.emitFootRock(
                frame,
                models,
                [footAlong, across + side * halfDepth * (tuck + valueInRange(reach, outward))],
                footHeight,
                BoulderFacePiece.footCeiling(crestRocks, footAlong)
            );
        }
    }

    private static footCeiling(crestRocks: readonly ICrestRock[], along: number): number {
        let lowestTop = Infinity;
        for (const { spot, halfAlong, top } of crestRocks)
            if (Math.abs(along - spot[0]) <= halfAlong + PLAYER_REACH.leapReach && top < lowestTop)
                lowestTop = top;
        return lowestTop - UNCLIMBABLE_RISE;
    }

    private static foldEnd(
        frame: IPieceFrame,
        models: readonly SceneModel[],
        crestRock: Readonly<ICrestRock>,
        crestRocks: readonly ICrestRock[]
    ): void {
        const { nextRandom } = frame;
        const { foldSteps, foldShrink, foldStride, dropShare } = BLOCKER_BAND.foot;
        const {
            spot: [along, across],
            halfAlong,
            halfDepth,
            standing,
            drop,
        } = crestRock;
        let stepHeight = standing + drop * valueInRange(dropShare, nextRandom());
        let reached = halfAlong * foldStride;
        for (let step = 0; step < foldSteps; step += 1) {
            stepHeight *= valueInRange(foldShrink, nextRandom());
            BoulderFacePiece.emitFootRock(
                frame,
                models,
                [along + reached, across + randomOffset(nextRandom, halfDepth)],
                stepHeight,
                BoulderFacePiece.footCeiling(crestRocks, along + reached)
            );
            reached += stepHeight * foldStride;
        }
    }

    private static emitFootRock(
        frame: IPieceFrame,
        models: readonly SceneModel[],
        spot: Vector2Tuple,
        height: number,
        ceiling: number
    ): void {
        const { landMap, nextRandom } = frame;
        const model = pickRandomOrNull(models, nextRandom);
        const source = model ? frame.templates(model) : null;
        if (!model || !source) return;
        const [x, z] = ScenePieceKind.toLocal(frame, spot);
        if (isWetDepth(landMap.waterDepthAt(x, z)) || landMap.pitDepthAt(x, z) > 0) return;
        const { template, unitScale } = source;
        const { sinkShare } = BLOCKER_BAND.foot;
        const unitHeight = template.height * unitScale;
        const ground = ScenePieceKind.baseGround(landMap, source, x, z, height / unitHeight);
        const seatedHeight = Math.min(height, (ceiling - ground) / (1 - sinkShare));
        const size = seatedHeight / unitHeight;
        if (!(size > 0)) return;
        const reach = template.baseRadius * unitScale * size + ROCK_EMBED.skirtWidth;
        if (spot[0] - reach < -frame.site.halfWidth) return;
        const scale: Vector3Tuple = [size, size, size];
        const yaw = nextRandom() * FULL_TURN;
        const seat = ScenePieceKind.seatRock(
            frame,
            model,
            [x, ScenePieceKind.groundedHeight(source, ground - seatedHeight * sinkShare, size), z],
            yaw,
            scale,
            ROCK_EMBED.skirtWidth
        );
        if (!seat) return;
        ScenePieceKind.emitDressingRock(frame, () =>
            BoulderFacePiece.emitBoulder(
                frame,
                model,
                seat.position,
                yaw,
                scale,
                nextRandom(),
                seatedHeight * (1 - sinkShare) > PLAYER_MOTOR_TUNING.autostepMaxHeight,
                "hull"
            )
        );
    }

    private static emitBoulder(
        frame: IPieceFrame,
        model: SceneModel,
        position: Vector3Tuple,
        yaw: number,
        scale: Vector3Tuple,
        heightShare: number,
        collides: boolean,
        colliderShape: PropColliderShape
    ): void {
        ScenePieceKind.emitMesh(
            frame,
            model,
            position,
            yaw,
            scale,
            Layer.Rock,
            BoulderFacePiece.tintAt(heightShare, frame.nextRandom)
        );
        if (collides)
            ScenePieceKind.emitCollider(frame, model, position, yaw, scale, colliderShape, false);
    }

    private static tintAt(heightShare: number, nextRandom: () => number): Vector3Tuple {
        const shade =
            valueInRange(BOULDER_FACE.heightShade, heightShare) *
            (1 + randomOffset(nextRandom, BOULDER_FACE.shadeJitter));
        const [red, green, blue] = pickRandom(BOULDER_FACE.tones, nextRandom);
        return [red * shade, green * shade, blue * shade];
    }
}

export class StructurePiece extends ScenePieceKind<IStructurePieceSpec> {
    private static readonly WALL_KINDS: readonly StructureCellKind[] = ["wall", "door", "window"];

    private static readonly EDGES: readonly {
        yaw: number;
        outwardX: number;
        outwardZ: number;
    }[] = [
        { yaw: 0, outwardX: 0, outwardZ: -1 },
        { yaw: Math.PI, outwardX: 0, outwardZ: 1 },
        { yaw: QUARTER_TURN, outwardX: -1, outwardZ: 0 },
        { yaw: QUARTER_TURN * 3, outwardX: 1, outwardZ: 0 },
    ];

    private static readonly CORNER_YAWS: Readonly<
        Record<"northWest" | "northEast" | "southWest" | "southEast", number>
    > = {
        northWest: 0,
        northEast: QUARTER_TURN * 3,
        southWest: QUARTER_TURN,
        southEast: Math.PI,
    };

    private static cornerYaw(
        north: boolean,
        south: boolean,
        west: boolean,
        east: boolean
    ): number | null {
        const angles = StructurePiece.CORNER_YAWS;
        if (north && west) return angles.northWest;
        if (north && east) return angles.northEast;
        if (south && west) return angles.southWest;
        if (south && east) return angles.southEast;
        return null;
    }

    private static measure(
        structure: IStructureRecipe,
        templates: SceneTemplateSource
    ): IStructureMetrics | null {
        const wallModel = structure.courses[0]?.wall?.[0];
        const wall = wallModel ? templates(wallModel) : null;
        if (!wall) return null;

        return {
            cellSize: wall.template.halfExtents.x * 2 * wall.unitScale,
            courseHeight: wall.template.height * wall.unitScale,
            widthCells: structure.cells.reduce((width, row) => Math.max(width, row.length), 0),
            depthCells: structure.cells.length,
        };
    }

    private static roofOf(
        structure: IStructureRecipe,
        templates: SceneTemplateSource
    ): ISceneTemplate | null {
        return structure.roof ? templates(structure.roof) : null;
    }

    private static doorJambs(
        source: ISceneTemplate,
        doorOpening: number
    ): Pick<IModelTemplate, "halfExtents" | "centerOffset">[] {
        const { halfExtents, centerOffset } = source.template;
        const halfOpening = doorOpening / 2 / source.unitScale;
        const jambHalfWidth = (halfExtents.x - halfOpening) / 2;
        if (jambHalfWidth <= 0) return [];

        return [-1, 1].map((side) => ({
            halfExtents: new Vector3(jambHalfWidth, halfExtents.y, halfExtents.z),
            centerOffset: new Vector3(
                centerOffset.x + side * (halfOpening + jambHalfWidth),
                centerOffset.y,
                centerOffset.z
            ),
        }));
    }

    footprint(spec: IStructurePieceSpec, templates: SceneTemplateSource): IFootprint | null {
        const metrics = StructurePiece.measure(spec.structure, templates);
        if (!metrics) return null;
        const roof = StructurePiece.roofOf(spec.structure, templates);
        return this.box(spec, metrics, roof);
    }

    private box(
        spec: IStructurePieceSpec,
        { cellSize, widthCells, depthCells }: IStructureMetrics,
        roof: ISceneTemplate | null
    ): IFootprint {
        return {
            at: spec.at,
            yaw: spec.yaw,
            halfX: Math.max(
                widthCells * cellSize * 0.5,
                (roof?.template.halfExtents.x ?? 0) * (roof?.unitScale ?? 0)
            ),
            halfZ: Math.max(
                depthCells * cellSize * 0.5,
                (roof?.template.halfExtents.z ?? 0) * (roof?.unitScale ?? 0)
            ),
        };
    }

    solidSize(spec: IStructurePieceSpec, templates: SceneTemplateSource): Readonly<ISolidSize> {
        const metrics = StructurePiece.measure(spec.structure, templates);
        if (!metrics) return ScenePieceKind.noSize;

        const { cellSize, widthCells, depthCells } = metrics;
        const halfDiagonal = Math.hypot(widthCells, depthCells) * cellSize * 0.5;
        const roof = StructurePiece.roofOf(spec.structure, templates);
        return ScenePieceKind.boxSize(
            this.box(spec, metrics, roof),
            Math.hypot(...spec.at) +
                Math.max(halfDiagonal, roof ? ScenePieceKind.horizontalReach(roof, 1) : 0)
        );
    }

    place(spec: IStructurePieceSpec, frame: IPieceFrame): void {
        const { structure } = spec;
        const metrics = StructurePiece.measure(structure, frame.templates);
        if (!metrics) return;

        const { cellSize, courseHeight, widthCells, depthCells } = metrics;
        const width = widthCells * cellSize;
        const depth = depthCells * cellSize;
        const [originX, originZ] = ScenePieceKind.toLocal(frame, spec.at);
        const structureYaw = frame.yaw + spec.yaw;
        const structureFrame: IPieceFrame = {
            ...frame,
            originX,
            originZ,
            yaw: structureYaw,
            yawCosine: Math.cos(structureYaw),
            yawSine: Math.sin(structureYaw),
        };
        const cellPoint = (cellX: number, cellZ: number): Vector2Tuple =>
            ScenePieceKind.toLocal(structureFrame, [cellX - width / 2, cellZ - depth / 2]);
        const baseElevation =
            Math.min(
                ...[
                    [0, 0],
                    [width, 0],
                    [0, depth],
                    [width, depth],
                    [width / 2, depth / 2],
                ].map(([cellX, cellZ]) =>
                    frame.landMap.surfaceElevationAt(...cellPoint(cellX, cellZ))
                )
            ) - SCENE_LAYOUT.structureBaseSink;
        const wallHeight = structure.courses.length * courseHeight;
        const emitAt = (
            model: SceneModel | null,
            cellX: number,
            cellZ: number,
            localYaw: number,
            height: number,
            collides: boolean,
            scale = 1
        ): void => {
            if (!model) return;
            const [x, z] = cellPoint(cellX, cellZ);
            ScenePieceKind.emitModel(
                structureFrame,
                model,
                [
                    x,
                    ScenePieceKind.groundedHeight(
                        frame.templates(model),
                        baseElevation + height,
                        scale
                    ),
                    z,
                ],
                structureFrame.yaw + localYaw,
                [scale, scale, scale],
                Layer.Structure,
                collides
            );
        };

        const corner = structure.corner ? frame.templates(structure.corner) : null;
        const cornerScale = corner ? courseHeight / (corner.template.height * corner.unitScale) : 0;
        structure.cells.forEach((row, rowIndex) =>
            row.forEach((kind, columnIndex) => {
                if (kind === "empty") return;
                const centreX = (columnIndex + 0.5) * cellSize;
                const centreZ = (rowIndex + 0.5) * cellSize;
                emitAt(structure.floor, centreX, centreZ, 0, 0, false);
                if (!StructurePiece.WALL_KINDS.includes(kind)) return;

                const isNorth = rowIndex === 0;
                const isSouth = rowIndex === depthCells - 1;
                const isWest = columnIndex === 0;
                const isEast = columnIndex === widthCells - 1;
                [isNorth, isSouth, isWest, isEast].forEach((onEdge, edgeIndex) => {
                    const edge = StructurePiece.EDGES[edgeIndex];
                    if (!onEdge) return;
                    const edgeX = edge.outwardX === 0 ? centreX : edge.outwardX < 0 ? 0 : width;
                    const edgeZ = edge.outwardZ === 0 ? centreZ : edge.outwardZ < 0 ? 0 : depth;
                    structure.courses.forEach((course, courseIndex) => {
                        const model = pickRandomOrNull(course[kind] ?? [], frame.nextRandom);
                        const isDoorway = kind === "door" && courseIndex === 0;
                        emitAt(
                            model,
                            edgeX,
                            edgeZ,
                            edge.yaw,
                            courseIndex * courseHeight,
                            !isDoorway
                        );
                        const source = model && isDoorway ? frame.templates(model) : null;
                        if (!source) return;
                        const [x, z] = cellPoint(edgeX, edgeZ);
                        const yaw = structureFrame.yaw + edge.yaw;
                        for (const jamb of StructurePiece.doorJambs(
                            source,
                            structure.doorOpening
                        )) {
                            const collider = templateBoxCollider(
                                jamb,
                                [x, ScenePieceKind.groundedHeight(source, baseElevation, 1), z],
                                yaw,
                                [source.unitScale, source.unitScale, source.unitScale],
                                false
                            );
                            if (collider) frame.out.colliders.push(collider);
                        }
                    });
                });

                const cornerYaw = StructurePiece.cornerYaw(isNorth, isSouth, isWest, isEast);
                if (cornerYaw === null || !corner) return;
                structure.courses.forEach((_, courseIndex) =>
                    emitAt(
                        structure.corner,
                        isWest ? 0 : width,
                        isNorth ? 0 : depth,
                        cornerYaw,
                        courseIndex * courseHeight,
                        true,
                        cornerScale
                    )
                );
            })
        );

        const roof = StructurePiece.roofOf(structure, frame.templates);
        emitAt(structure.roof, width / 2, depth / 2, structure.roofYaw, wallHeight, false);
        const topper = structure.topper ? frame.templates(structure.topper) : null;
        if (topper) {
            const roofHeight = roof ? roof.template.height * roof.unitScale : 0;
            emitAt(
                structure.topper,
                width / 2,
                depth / 2,
                0,
                wallHeight +
                    roofHeight +
                    structure.topperRise -
                    topper.template.height * topper.unitScale,
                false
            );
        }

        for (const anchor of structure.anchors) {
            const model = pickRandomOrNull(anchor.models, frame.nextRandom);
            if (!model) continue;
            const [x, z] = cellPoint(anchor.cell[0] * cellSize, anchor.cell[1] * cellSize);
            const source = frame.templates(model);
            ScenePieceKind.emitModel(
                structureFrame,
                model,
                [
                    x,
                    ScenePieceKind.groundedHeight(
                        source,
                        ScenePieceKind.baseGround(frame.landMap, source, x, z, 1),
                        1
                    ),
                    z,
                ],
                structureFrame.yaw + anchor.yaw,
                [1, 1, 1],
                Layer.Debris,
                true
            );
        }
    }

    models(spec: IStructurePieceSpec): readonly SceneModel[] {
        const { structure } = spec;
        return [
            ...structure.courses.flatMap((course) => Object.values(course).flat()),
            ...[structure.corner, structure.floor, structure.roof, structure.topper].flatMap(
                (model) => model ?? []
            ),
            ...structure.anchors.flatMap((anchor) => anchor.models),
        ];
    }
}

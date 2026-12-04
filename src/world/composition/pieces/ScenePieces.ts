import type { Vector2Tuple } from "three";
import type { IClaimStamp, ISolidSize } from "@/types/world";
import type {
    IClutterPieceSpec,
    IFieldPieceSpec,
    IFootprint,
    IMarkerPieceSpec,
    IRowPieceSpec,
    IScenePieceSpecs,
    ISinglePieceSpec,
    SceneModel,
    ScenePieceSpec,
} from "@/types/scenes";
import { singleSpec, SURFACE_FIELD, SURFACE_KINDS } from "@/constants/placement";
import { STAMP_STYLE, WATER_CHANNEL } from "@/constants/world";
import { boundsOfBand, boxReach, boxYawAlong } from "@/lib/groundBoxes";
import {
    createSeededRandom,
    derivedSeed,
    FULL_TURN,
    lerp,
    pickRandomOrNull,
    valueInRange,
} from "@/lib/helpers";
import { segmentFrame, yawFrame } from "@/lib/lineGeometry";
import { ScenePieceKind, SinglePiece } from "@/world/composition/pieces/ScenePieceKind";
import type {
    ISceneTemplate,
    SceneTemplateSource,
    IPieceFrame,
    IFieldFrame,
    IFieldFill,
} from "@/world/composition/pieces/ScenePieceKind";
import {
    FlightPiece,
    BoulderFacePiece,
    StructurePiece,
} from "@/world/composition/pieces/CompositePieces";

type IBarrierFrame = Omit<IFieldFrame, "nextRandom">;

class ClutterPiece extends ScenePieceKind<IClutterPieceSpec> {
    solidSize(): Readonly<ISolidSize> {
        return ScenePieceKind.noSize;
    }

    footprint(): null {
        return null;
    }

    place(spec: IClutterPieceSpec, frame: IPieceFrame): void {
        const { nextRandom } = frame;
        for (let item = 0; item < spec.count; item += 1) {
            const model = pickRandomOrNull(spec.models, nextRandom);
            if (!model) return;

            const angle = nextRandom() * FULL_TURN;
            const distance =
                lerp(spec.reach[0], spec.reach[1], nextRandom()) +
                (spec.outsideSite ? frame.site.halfWidth : 0);
            const scale = valueInRange(spec.scaleRange, nextRandom());
            const [x, z] = ScenePieceKind.toLocal(frame, [
                spec.around[0] + Math.sin(angle) * distance,
                spec.around[1] + Math.cos(angle) * distance,
            ]);
            if (frame.landMap.waterDepthAt(x, z) > -WATER_CHANNEL.propBankMargin) continue;
            const source = frame.templates(model);
            if (
                spec.collides &&
                source &&
                !frame.landMap.occupancy.isClear(
                    x,
                    z,
                    ScenePieceKind.horizontalReach(source, scale),
                    "prop"
                )
            )
                continue;
            ScenePieceKind.emitModel(
                frame,
                model,
                [
                    x,
                    ScenePieceKind.groundedHeight(
                        source,
                        ScenePieceKind.baseGround(frame.landMap, source, x, z, scale) - spec.sink,
                        scale
                    ),
                    z,
                ],
                nextRandom() * FULL_TURN,
                [scale, scale, scale],
                spec.layer,
                spec.collides,
                null,
                spec.isUnseated
            );
        }
    }

    models(spec: IClutterPieceSpec): readonly SceneModel[] {
        return spec.models;
    }
}

class RowPiece extends ScenePieceKind<IRowPieceSpec> {
    private static readonly single = new SinglePiece();

    private static depthOf(
        spec: IRowPieceSpec,
        templates: SceneTemplateSource,
        spanOf: (source: ISceneTemplate, scale: number) => number
    ): number {
        let depth = 0;
        for (const model of spec.models) {
            const source = templates(model);
            if (source) depth = Math.max(depth, spanOf(source, spec.scale));
        }
        return depth;
    }

    private static box(spec: IRowPieceSpec, depth: number): IFootprint {
        const [fromX, fromZ] = spec.from;
        const [toX, toZ] = spec.to;
        return {
            at: [(fromX + toX) / 2, (fromZ + toZ) / 2],
            yaw: boxYawAlong(toX - fromX, toZ - fromZ),
            halfX: Math.hypot(toX - fromX, toZ - fromZ) / 2,
            halfZ: depth,
        };
    }

    footprint(spec: IRowPieceSpec, templates: SceneTemplateSource): IFootprint | null {
        return spec.collides
            ? RowPiece.box(spec, RowPiece.depthOf(spec, templates, ScenePieceKind.widestHalfSpan))
            : null;
    }

    solidSize(spec: IRowPieceSpec, templates: SceneTemplateSource): Readonly<ISolidSize> {
        const box = RowPiece.box(
            spec,
            RowPiece.depthOf(spec, templates, ScenePieceKind.horizontalReach) *
                (spec.alignsFront ? 2 : 1)
        );
        return ScenePieceKind.boxSize(box, Math.hypot(...box.at) + boxReach(box.halfX, box.halfZ));
    }

    place(spec: IRowPieceSpec, frame: IPieceFrame): void {
        const [fromX, fromZ] = spec.from;
        const { alongX, alongZ, length } = segmentFrame(fromX, fromZ, spec.to[0], spec.to[1]);
        if (length === 0) return;
        const along: Vector2Tuple = [alongX, alongZ];

        const slots: {
            model: SceneModel;
            source: ISceneTemplate;
            centre: number;
            yaw: number;
            scale: number;
        }[] = [];
        const candidates = spec.models.flatMap((model) => {
            const source = frame.templates(model);
            if (!source) return [];
            const scale = RowPiece.scaleOf(spec, source);
            const width = RowPiece.halfAlong(source, scale, spec.yaw, along) * 2;
            return [{ model, source, scale, width }];
        });
        const fitting: typeof candidates = [];
        let cursor = 0;
        for (;;) {
            fitting.length = 0;
            for (const candidate of candidates)
                if (cursor + candidate.width <= length) fitting.push(candidate);
            const picked = pickRandomOrNull(fitting, frame.nextRandom);
            if (!picked) break;
            const { model, source, scale } = picked;
            const yaw = spec.yaw + (frame.nextRandom() - 0.5) * spec.yawJitter;
            const half = RowPiece.halfAlong(source, scale, yaw, along);
            const next = cursor + (half * 2 + valueInRange(spec.gap, frame.nextRandom()));
            if (!(next > cursor)) break;
            slots.push({ model, source, centre: cursor + half, yaw, scale });
            cursor = next;
        }
        const last = slots.at(-1);
        if (!last) return;
        const shift =
            (length - last.centre - RowPiece.halfAlong(last.source, last.scale, last.yaw, along)) /
            2;

        for (const { model, source, centre, yaw, scale } of slots) {
            const cosYaw = Math.cos(yaw);
            const sinYaw = Math.sin(yaw);
            const depth = spec.alignsFront
                ? RowPiece.halfAlong(source, scale, yaw, [sinYaw, cosYaw])
                : 0;
            const toUnits = source.unitScale * scale;
            const { x: offsetX, z: offsetZ } = source.template.centerOffset;
            RowPiece.single.place(
                singleSpec(
                    model,
                    [
                        fromX +
                            along[0] * (shift + centre) -
                            sinYaw * depth -
                            (offsetX * cosYaw + offsetZ * sinYaw) * toUnits,
                        fromZ +
                            along[1] * (shift + centre) -
                            cosYaw * depth -
                            (offsetZ * cosYaw - offsetX * sinYaw) * toUnits,
                    ],
                    {
                        yaw,
                        scale,
                        sink: spec.sink,
                        collides: spec.collides,
                        dress: spec.dress,
                        layer: spec.layer,
                    }
                ),
                frame
            );
        }
    }

    models(spec: IRowPieceSpec): readonly SceneModel[] {
        return [...spec.models, ...spec.dress];
    }

    private static scaleOf(spec: IRowPieceSpec, { template, unitScale }: ISceneTemplate): number {
        return spec.fitsWidth === null
            ? spec.scale
            : spec.fitsWidth / (template.halfExtents.x * 2 * unitScale);
    }

    private static halfAlong(
        { template, unitScale }: ISceneTemplate,
        scale: number,
        yaw: number,
        [alongX, alongZ]: Vector2Tuple
    ): number {
        const cosYaw = Math.cos(yaw);
        const sinYaw = Math.sin(yaw);
        return (
            (Math.abs(alongX * cosYaw - alongZ * sinYaw) * template.halfExtents.x +
                Math.abs(alongX * sinYaw + alongZ * cosYaw) * template.halfExtents.z) *
            unitScale *
            scale
        );
    }
}

class MarkerPiece extends ScenePieceKind<IMarkerPieceSpec> {
    solidSize(): Readonly<ISolidSize> {
        return ScenePieceKind.noSize;
    }

    footprint(): null {
        return null;
    }

    place(spec: IMarkerPieceSpec, frame: IPieceFrame): void {
        const [x, z] = ScenePieceKind.toLocal(frame, spec.at);
        ScenePieceKind.emitMarker(
            frame,
            spec.marker,
            [x, z],
            frame.landMap.surfaceElevationAt(x, z),
            frame.yaw + spec.yaw
        );
    }

    models(): readonly SceneModel[] {
        return [];
    }
}

class FieldPiece extends ScenePieceKind<IFieldPieceSpec> {
    footprint({ shape }: IFieldPieceSpec): IFootprint {
        if (shape.form === "blob")
            return { at: shape.at, yaw: 0, halfX: shape.radius, halfZ: shape.radius };
        const bounds = boundsOfBand(shape.points, shape.halfWidth);
        return {
            at: [bounds.centerX, bounds.centerZ],
            yaw: 0,
            halfX: bounds.halfWidth,
            halfZ: bounds.halfDepth,
        };
    }

    solidSize(spec: IFieldPieceSpec): Readonly<ISolidSize> {
        const { shape } = spec;
        return ScenePieceKind.boxSize(
            this.footprint(spec),
            shape.form === "blob"
                ? Math.hypot(...shape.at) + shape.radius
                : shape.points.length
                  ? shape.points.reduce(
                        (reach, point) => Math.max(reach, Math.hypot(...point)),
                        0
                    ) + shape.halfWidth
                  : 0
        );
    }

    place(spec: IFieldPieceSpec, frame: IPieceFrame): void {
        const { shape } = spec;
        if (shape.form !== "blob" && !shape.points.length) return;
        ScenePieceKind.fillField(
            frame,
            spec,
            shape.form === "blob"
                ? ScenePieceKind.blobOutline(ScenePieceKind.toLocal(frame, shape.at), shape.radius)
                : ScenePieceKind.bandOutline(
                      shape.points.map((point) => ScenePieceKind.toLocal(frame, point)),
                      shape.halfWidth
                  ),
            ScenePieceKind.noCells
        );
    }

    models(spec: IFieldPieceSpec): readonly SceneModel[] {
        return spec.models;
    }

    private static readonly barrierRock: IFieldFill = {
        surface: "rock",
        models: SURFACE_KINDS.rock.models,
        footing: "barrier",
    };

    private static readonly crestRock: IFieldFill = { ...FieldPiece.barrierRock, footing: "crest" };

    static *fillCrests(
        barrierFrame: IBarrierFrame,
        stamps: readonly IClaimStamp[],
        seed: number
    ): Generator<void> {
        const { crestHalfWidth } = SURFACE_FIELD;
        for (const relief of stamps) {
            if (!STAMP_STYLE[relief.role].isMassif) continue;
            const frame = {
                ...barrierFrame,
                nextRandom: createSeededRandom(
                    derivedSeed(
                        seed,
                        "crest",
                        `${relief.centerX.toFixed(1)}:${relief.centerZ.toFixed(1)}`
                    )
                ),
            };
            const { alongX, alongZ, acrossX, acrossZ } = yawFrame(relief.yaw);
            const across = Math.max(0, relief.halfWidth - crestHalfWidth);
            const along = Math.max(0, relief.halfDepth - crestHalfWidth);
            const corner = (sideAcross: number, sideAlong: number): Vector2Tuple => [
                relief.centerX + acrossX * across * sideAcross + alongX * along * sideAlong,
                relief.centerZ + acrossZ * across * sideAcross + alongZ * along * sideAlong,
            ];
            yield* ScenePieceKind.fillFieldSteps(
                frame,
                FieldPiece.crestRock,
                ScenePieceKind.bandOutline(
                    [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1), corner(-1, -1)],
                    crestHalfWidth
                ),
                ScenePieceKind.noCells
            );
        }
    }

    static *fillSteepGround(frame: IFieldFrame): Generator<void> {
        const { landMap } = frame;
        const { bankSteepness, bankDepthPerSteepness, bankTileSize } = SURFACE_FIELD;
        for (const bounds of landMap.tilesWhere("steepness", bankSteepness, bankTileSize))
            yield* ScenePieceKind.fillFieldSteps(
                frame,
                FieldPiece.barrierRock,
                {
                    bounds,
                    edgeWidth: bankDepthPerSteepness,
                    distanceOutside: (x, z) =>
                        landMap.occupancy.isClear(x, z, 0, "groundCover")
                            ? (bankSteepness - landMap.steepnessAt(x, z)) * bankDepthPerSteepness
                            : Infinity,
                },
                ScenePieceKind.noCells
            );
    }
}

function pieceKindOf<Kind extends keyof IScenePieceSpecs>(
    kind: Kind
): ScenePieceKind<IScenePieceSpecs[Kind]> {
    return SCENE_PIECES[kind];
}

export function pieceSolidSize(
    spec: ScenePieceSpec,
    templates: SceneTemplateSource
): Readonly<ISolidSize> {
    return pieceKindOf(spec.piece).solidSize(spec, templates);
}

export function pieceFootprint(
    spec: ScenePieceSpec,
    templates: SceneTemplateSource
): IFootprint | null {
    return pieceKindOf(spec.piece).footprint(spec, templates);
}

export function pieceGuardSpots(
    spec: ScenePieceSpec,
    templates: SceneTemplateSource
): readonly Vector2Tuple[] {
    return pieceKindOf(spec.piece).guardSpots(spec, templates);
}

export function* placeBarrierFields(
    frame: IBarrierFrame,
    stamps: readonly IClaimStamp[],
    seed: number
): Generator<void> {
    yield* FieldPiece.fillSteepGround({
        ...frame,
        nextRandom: createSeededRandom(derivedSeed(seed, "steepGround")),
    });
    yield* FieldPiece.fillCrests(frame, stamps, seed);
}

export function placePiece(spec: ScenePieceSpec, frame: IPieceFrame): void {
    pieceKindOf(spec.piece).place(spec, frame);
}

export function pieceModels(spec: ScenePieceSpec): readonly SceneModel[] {
    return pieceKindOf(spec.piece).models(spec);
}

export function pieceSingles(spec: ScenePieceSpec): readonly ISinglePieceSpec[] {
    return pieceKindOf(spec.piece).singles(spec);
}

const SCENE_PIECES: {
    readonly [Kind in keyof IScenePieceSpecs]: ScenePieceKind<IScenePieceSpecs[Kind]>;
} = {
    single: new SinglePiece(),
    clutter: new ClutterPiece(),
    row: new RowPiece(),
    flight: new FlightPiece(),
    structure: new StructurePiece(),
    marker: new MarkerPiece(),
    field: new FieldPiece(),
    boulderFace: new BoulderFacePiece(),
};

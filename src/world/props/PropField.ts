import type { Vector3Tuple } from "three";
import {
    PropLayer,
    type IModelTemplate,
    type IPropFieldInput,
    type IPropGroup,
} from "@/types/world";
import type { IThemeConfig } from "@/types/themes";
import type { ICanopyCrown } from "@/types/effects";
import type { ISceneMesh } from "@/world/composition/pieces/ScenePieceKind";
import { createGridSample } from "@/world/terrain/landMap/TerrainGrid";
import { PropCollector } from "@/world/props/PropPlacement";
import {
    GroveFamilyChooser,
    plantGrove,
    reseedScatter,
    scatterDebris,
    scatterDistantTreeline,
    scatterRockClusters,
    seedGroves,
} from "@/world/props/PropScatter";
import type { IPropScatterContext } from "@/world/props/PropPlacement";
import { AssetLibrary } from "@/world/assets/AssetLibrary";
import { perchSeatsOf } from "@/world/assets/ModelPreparation";
import { PROP_SCATTER, PROP_TRANSFORM_STRIDE } from "@/constants/placement";
import { createSeededRandom, derivedSeed } from "@/lib/helpers";

const GROVE_FAMILY_SEED_OFFSET = 59;

interface ICrownShape {
    trunkHeight: number;
    height: number;
    reach: number;
    seats: Float32Array;
}

export function* scatterProps(input: IPropFieldInput): Generator<void, IPropScatterContext> {
    const scatter = createScatterContext(input);
    reserveGameplayZones(scatter, input);
    addPlacedPieces(scatter, input);

    const chooser = new GroveFamilyChooser(input, input.seed + GROVE_FAMILY_SEED_OFFSET);
    const groves = yield* seedGroves(input, scatter.nextRandom, chooser);
    for (let index = 0; index < groves.length; index += 1) {
        reseedScatter(scatter, input.seed, "grove", index);
        plantGrove(groves[index], input, scatter);
        yield;
    }

    reseedScatter(scatter, input.seed, "rocks");
    yield* scatterRockClusters(input, scatter);
    reseedScatter(scatter, input.seed, "debris");
    scatterDebris(input, scatter);
    reseedScatter(scatter, input.seed, "treeline");
    yield* scatterDistantTreeline(input, scatter, chooser);

    return scatter;
}

export function scatterModelsOf({ trees, rocks, groundCover }: IThemeConfig): string[] {
    const modelPaths = new Set<string>();
    const append = (props: readonly { modelPath: string }[]) => {
        for (const prop of props) modelPaths.add(prop.modelPath);
    };
    for (const family of trees.families) append(family.species);
    append(trees.understory);
    append(rocks.boulders);
    append(rocks.debris);
    for (const row of groundCover.species) append(row.props);
    append(groundCover.hostClutter);
    return AssetLibrary.withChainFiles([...modelPaths]);
}

export function canopyCrownsOf(
    groups: Iterable<IPropGroup>,
    sceneMeshes: Iterable<ISceneMesh>,
    center: Vector3Tuple,
    assetLibrary: AssetLibrary
): ICanopyCrown[] {
    const crowns: ICanopyCrown[] = [];
    const shapes = new Map<string, ICrownShape | null>();
    const shapeFor = (modelPath: string): ICrownShape | null => {
        const cached = shapes.get(modelPath);
        if (cached !== undefined) return cached;
        const shape = crownShapeOf(assetLibrary.getTemplate(modelPath));
        shapes.set(modelPath, shape);
        return shape;
    };

    for (const group of groups) {
        if (group.isTreeline || group.instanceCount === 0) continue;
        const shape = shapeFor(group.modelPath);
        if (!shape) continue;
        const { transforms } = group;
        const end = group.instanceCount * PROP_TRANSFORM_STRIDE;
        for (let offset = 0; offset < end; offset += PROP_TRANSFORM_STRIDE)
            crowns.push(
                crownAt(
                    shape,
                    [transforms[offset], transforms[offset + 1], transforms[offset + 2]],
                    transforms[offset + 3],
                    transforms[offset + 4]
                )
            );
    }

    let previousModel: string | undefined;
    let sceneShape: ICrownShape | null = null;
    for (const { model, matrix } of sceneMeshes) {
        if (model !== previousModel) {
            previousModel = model;
            sceneShape = shapeFor(model);
        }
        const shape = sceneShape;
        if (!shape) continue;
        const { elements } = matrix;
        crowns.push(
            crownAt(
                shape,
                [elements[12] + center[0], elements[13], elements[14] + center[2]],
                Math.atan2(elements[8], elements[0]),
                matrix.getMaxScaleOnAxis()
            )
        );
    }
    return crowns;
}

function createScatterContext(input: IPropFieldInput): IPropScatterContext {
    return {
        landMap: input.landMap,
        center: input.center,
        collector: new PropCollector(),
        scratchSample: createGridSample(),
        nextRandom: createSeededRandom(derivedSeed(input.seed, "groves")),
        clutterSpecies: input.manifest.groundCover.hostClutter,
        templateOf: input.templateOf,
    };
}

function addPlacedPieces(scatter: IPropScatterContext, input: IPropFieldInput): void {
    const [centerX, , centerZ] = input.center;
    for (const {
        modelPath,
        transform,
        footprintRadius,
        trailDistance,
        collider,
    } of input.placedPieces) {
        const [x, y, z, yaw, scale] = transform;
        scatter.collector.add(
            {
                modelPath,
                layer: PropLayer.Rock,
                footprintRadius: footprintRadius / scale,
                scaleRange: [scale, scale],
            },
            [x + centerX, y, z + centerZ, yaw, scale],
            { collider, isTreeline: false, trailDistance }
        );
    }
}

function reserveGameplayZones(scatter: IPropScatterContext, input: IPropFieldInput): void {
    const { combatArenaRatio, laneClearanceRatio } = PROP_SCATTER.keepOut;

    for (const site of input.sites)
        scatter.landMap.occupancy.reserve(
            "keepOut",
            site.centerX,
            site.centerZ,
            Math.min(site.halfWidth, site.halfDepth) * 2 * combatArenaRatio
        );

    for (const lane of input.lanes)
        scatter.landMap.occupancy.reserveLane(
            "keepOut",
            lane.fromX,
            lane.fromZ,
            lane.toX,
            lane.toZ,
            lane.halfWidth * laneClearanceRatio
        );
}

function crownShapeOf(template: IModelTemplate | null): ICrownShape | null {
    if (!template?.trunk || !template.parts.some((part) => part.role === "foliage")) return null;
    const { halfExtents } = template;
    return {
        trunkHeight: template.trunk.height,
        height: template.height,
        reach: Math.max(halfExtents.x, halfExtents.z) * PROP_SCATTER.crownSpawnShare,
        seats: perchSeatsOf(template),
    };
}

function crownAt(shape: ICrownShape, base: Vector3Tuple, yaw: number, scale: number): ICanopyCrown {
    return {
        base,
        bottom: shape.trunkHeight * scale,
        top: shape.height * scale,
        radius: shape.reach * scale,
        seats: shape.seats,
        yaw,
        scale,
    };
}

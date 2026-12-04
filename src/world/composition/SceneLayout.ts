import { TREE_ORIGIN_ATTRIBUTE, usesTreeOrigin } from "@/shaders/materialPatches";
import { BufferAttribute, Group, Mesh, Vector3 } from "three";
import type { BufferGeometry, Material, Vector2Tuple } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { RigidBody } from "@dimforge/rapier3d-compat";
import {
    PropLayer,
    type ILinkPath,
    type ILookCost,
    type IPlacedPiece,
    type IModelPart,
    type IOpening,
    type IOrientedBox,
    type IRegionBox,
    type ISolidSize,
    type IWorldContext,
    type IWorldEntity,
    type OccupantKind,
} from "@/types/world";
import { FractalNoise } from "@/lib/noise";
import type {
    IConcept,
    IFootprint,
    ISceneMarker,
    ISceneRecipe,
    ISceneSite,
    IThemeScenes,
    SceneModel,
    SceneSlotKind,
} from "@/types/scenes";
import type { IThemeConfig } from "@/types/themes";
import type { LandMap } from "@/world/terrain/LandMap";
import { AssetLibrary } from "@/world/assets/AssetLibrary";
import { campRegionsOf } from "@/world/ChapterGeometry";
import {
    footprintsNearWater,
    nearWater,
    recipeFitsRoom,
    SCENE_SLOTS,
    SceneSlot,
    type ISlotInput,
} from "@/world/composition/SceneSlots";
import {
    pieceModels,
    pieceFootprint,
    pieceGuardSpots,
    pieceSolidSize,
    placePiece,
    placeBarrierFields,
} from "@/world/composition/pieces/ScenePieces";
import type {
    ISceneMesh,
    ISceneOutput,
    SceneTemplateSource,
} from "@/world/composition/pieces/ScenePieceKind";
import { addStaticColliderSteps, createStaticBody } from "@/systems/physics/RapierWorld";
import {
    ENEMY_MARKERS,
    PROP_LAYER_RULES,
    PROP_SCATTER,
    FIGHT_CORE_RADIUS,
    SCENE_LAYOUT,
    SURFACE_KINDS,
} from "@/constants/placement";
import { ENCOUNTERS, ENEMY_PLACEMENT } from "@/constants/enemies";
import { EDGE_RULES } from "@/constants/realm";
import { metresToUnits } from "@/constants/world";
import {
    distanceOutsideOrientedBox,
    segmentInsideBoxRange,
    boxCorners,
    orientedBoundsOf,
} from "@/lib/groundBoxes";
import {
    clamp,
    createSeededRandom,
    derivedSeed,
    FULL_TURN,
    groupByKey,
    lerp,
    QUARTER_TURN,
    pickRandomSubset,
    valueInRange,
    yawFromDirection,
    ringCandidates,
} from "@/lib/helpers";
import { freezeTransform, templateTriangleCount } from "@/lib/meshes";
import { closestPointOnSegment, isNearSegment } from "@/lib/lineGeometry";

const REPEATED_TRIPLE_SEED_VALUES = 192;

const PLANE_AXES: readonly (0 | 1)[] = [0, 1];

const WEAR_SCALE = new Vector3();

const WEAR_CENTRE = new Vector3();

const LANE_POINT: Vector2Tuple = [0, 0];

const OPEN_CIRCLE_GUARD =
    Math.max(...SCENE_SLOTS.map(({ sceneGap }) => sceneGap)) + SCENE_LAYOUT.siteMargin;

interface IModelCost {
    nearTriangles: number;
    farTriangles: number;
}

type SceneModelCosts = (model: SceneModel) => IModelCost;

interface ISceneLayoutInput extends Omit<ISlotInput, "pieceSize"> {
    scenes: IThemeScenes;
    regionConcepts: ReadonlyMap<string, IConcept>;
    spawnPoints: readonly [number, number][];
    templates: SceneTemplateSource;
    modelCosts: SceneModelCosts;
    seed: number;
    openings: readonly IOpening[];
    sizeOf: RecipeSizeOf;
}

interface IPlacedScene {
    sceneId: string;
    slot: SceneSlotKind;
    regionId: string | null;
    isAnchored: boolean;
    x: number;
    z: number;
    reach: number;
}

export interface ISceneLayout {
    meshesBySite: ISceneMesh[][];
    placedPieces: IPlacedPiece[];
    lookCosts: ILookCost[];
    detachedMeshes: Map<number, ISceneMesh[]>;
    colliders: ISceneOutput["colliders"];
    dressingRocks: ISceneOutput["dressingRocks"];
    markers: ISceneMarker[];
    effectAnchors: ISceneOutput["effectAnchors"];
    scenes: IPlacedScene[];
    openCircles: Map<string, IOpenArea>;
}

interface IRecipeShape {
    size: ISolidSize;
    footprints: readonly IFootprint[];
    guardSpots: readonly Vector2Tuple[];
    occupant: OccupantKind;
}

interface ILayoutPass {
    input: ISceneLayoutInput;
    layout: ISceneLayout;
    nextRandom: () => number;
    wearEdge: FractalNoise;
    mergeBuckets: Map<string, ISceneMesh[]>;
    blockingSegments: WeakMap<ISceneSite, readonly IBlockingSegment[]>;
    shapes: Map<ISceneRecipe, IRecipeShape>;
}

interface IBlockingSegment {
    fromX: number;
    fromZ: number;
    toX: number;
    toZ: number;
}

interface ISiteFit {
    x: number;
    z: number;
    yaw: number;
}

interface IScoredSiteFit extends ISiteFit {
    backdropScore: number;
}

export interface IOpenArea {
    x: number;
    z: number;
    radius: number;
}

interface IWallFit {
    recipe: ISceneRecipe;
    site: ISceneSite;
    openArea: IOpenArea | null;
    boxes: IOrientedBox[];
    lostShare: number;
}

interface IAdaptedScene {
    recipe: ISceneRecipe;
    site: ISceneSite;
    openArea: IOpenArea | null;
    hull: IOrientedBox | null;
    lostShare: number;
}

type RecipeSizeOf = (recipe: ISceneRecipe) => ISolidSize;

export class ComposedScenes implements IWorldEntity {
    private static layoutKeyOf(geometry: BufferGeometry): string {
        const attributes = Object.keys(geometry.attributes)
            .sort()
            .map((name) => {
                const attribute = geometry.getAttribute(name);
                const gpuType = "gpuType" in attribute ? attribute.gpuType : "";
                return `${name}:${attribute.array.constructor.name}:${attribute.itemSize}:${attribute.normalized}:${gpuType}`;
            });
        return `${geometry.index ? 1 : 0}|${attributes.join(",")}`;
    }

    readonly sceneObject = new Group();

    private readonly geometries: BufferGeometry[] = [];
    private rigidBody: RigidBody | null = null;
    private readonly plainLayoutKeys = new WeakMap<IModelPart, string>();
    private readonly tintedLayoutKeys = new WeakMap<IModelPart, string>();

    constructor(
        private readonly context: IWorldContext,
        center: readonly [number, number, number]
    ) {
        this.sceneObject.position.set(center[0], 0, center[2]);
        this.rigidBody = createStaticBody(context.physicsWorld, [center[0], 0, center[2]]);
    }

    *assemble(layout: ISceneLayout): Generator<void> {
        for (const meshes of layout.meshesBySite) {
            this.mergeSite(meshes);
            yield;
        }
        freezeTransform(this.sceneObject);
        for (const mesh of this.sceneObject.children) mesh.matrixWorldAutoUpdate = false;
        if (this.rigidBody)
            yield* addStaticColliderSteps(
                this.context.physicsWorld,
                this.rigidBody,
                layout.colliders
            );
    }

    dispose(): void {
        if (this.rigidBody) this.context.physicsWorld.removeRigidBody(this.rigidBody);
        this.rigidBody = null;
        for (const geometry of this.geometries) geometry.dispose();
        this.geometries.length = 0;
        this.sceneObject.clear();
    }

    private mergeSite(meshes: readonly ISceneMesh[]): void {
        const groups = new Map<
            string,
            {
                material: Material;
                castsShadow: boolean;
                parts: BufferGeometry[];
            }
        >();

        for (const { model, matrix, layer, tint } of meshes) {
            const template = this.context.assetLibrary.getTemplate(model);
            if (!template) continue;
            const castsShadow = PROP_LAYER_RULES[layer].castsShadow;
            const layoutKeys = tint ? this.tintedLayoutKeys : this.plainLayoutKeys;

            for (const part of template.parts) {
                const sources = part.material;
                const first = Array.isArray(sources) ? sources[0] : sources;
                if (!first) continue;
                const geometry = part.geometry.clone().applyMatrix4(matrix);
                const vertexCount = geometry.getAttribute("position").count;
                if (tint)
                    geometry.setAttribute(
                        "color",
                        repeatedTriple(vertexCount, tint[0], tint[1], tint[2])
                    );
                if (usesTreeOrigin(part.role)) {
                    const { elements } = matrix;
                    geometry.setAttribute(
                        TREE_ORIGIN_ATTRIBUTE,
                        repeatedTriple(vertexCount, elements[12], elements[13], elements[14])
                    );
                }
                const styled = (source: Material) =>
                    tint ? this.context.materialLibrary.getTintedCopy(source) : source;
                if (
                    (Array.isArray(sources) && geometry.groups.length > 0) ||
                    geometry.drawRange.start !== 0 ||
                    geometry.drawRange.count !== Infinity ||
                    Object.keys(geometry.morphAttributes).length > 0
                ) {
                    const materials =
                        Array.isArray(sources) && geometry.groups.length > 0
                            ? sources.map(styled)
                            : styled(first);
                    this.addGeometry(geometry, materials, castsShadow);
                    continue;
                }
                const material = styled(first);
                let layoutKey = layoutKeys.get(part);
                if (layoutKey === undefined) {
                    layoutKey = ComposedScenes.layoutKeyOf(geometry);
                    layoutKeys.set(part, layoutKey);
                }
                const key = `${material.uuid}|${castsShadow}|${layoutKey}`;
                let group = groups.get(key);
                if (!group) {
                    group = { material, castsShadow, parts: [] };
                    groups.set(key, group);
                }
                group.parts.push(geometry);
            }
        }

        for (const { material, castsShadow, parts } of groups.values()) {
            const merged = parts.length === 1 ? parts[0] : mergeGeometries(parts);
            if (merged) {
                if (parts.length > 1) for (const part of parts) part.dispose();
                this.addGeometry(merged, material, castsShadow);
            } else {
                for (const part of parts) this.addGeometry(part, material, castsShadow);
            }
        }
    }

    private addGeometry(
        geometry: BufferGeometry,
        material: Material | Material[],
        castsShadow: boolean
    ): void {
        geometry.computeBoundingSphere();
        this.geometries.push(geometry);
        const mesh = new Mesh(geometry, this.context.materialLibrary.getPlainMeshCopies(material));
        mesh.castShadow = castsShadow;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        this.sceneObject.add(mesh);
    }
}

export function sceneTemplateSource(assetLibrary: AssetLibrary): SceneTemplateSource {
    const sources = new Map<SceneModel, ReturnType<SceneTemplateSource>>();
    return (model) => {
        const cached = sources.get(model);
        if (cached !== undefined) return cached;
        const template = assetLibrary.getTemplate(model);
        const unitScale = AssetLibrary.entryOf(model)?.unitScale;
        const source = template && unitScale !== undefined ? { template, unitScale } : null;
        sources.set(model, source);
        return source;
    };
}

export function sceneModelCosts(assetLibrary: AssetLibrary): SceneModelCosts {
    const costs = new Map<SceneModel, IModelCost>();
    return (model) => {
        const cached = costs.get(model);
        if (cached !== undefined) return cached;
        const template = assetLibrary.getTemplate(model);
        const nearTriangles = template ? templateTriangleCount(template) : 0;
        const farKey = AssetLibrary.farKeyOf(model);
        const farTemplate = farKey ? assetLibrary.getTemplate(farKey) : null;
        const cost = {
            nearTriangles,
            farTriangles: farTemplate ? templateTriangleCount(farTemplate) : nearTriangles,
        };
        costs.set(model, cost);
        return cost;
    };
}

export function sceneModelsOf({
    scenes,
    concepts,
}: Pick<IThemeConfig, "scenes" | "concepts">): string[] {
    const models = new Set<SceneModel>();
    const collect = (catalogue: Partial<IThemeScenes>) => {
        for (const recipes of Object.values(catalogue))
            for (const recipe of recipes)
                for (const piece of recipe.pieces)
                    for (const model of pieceModels(piece)) models.add(model);
    };
    collect(scenes);
    for (const concept of concepts) collect(concept.scenes);
    for (const kind of Object.values(SURFACE_KINDS))
        for (const model of kind.models) models.add(model);
    return AssetLibrary.withFarVersions([...models]);
}

export function* layOutScenes(input: ISceneLayoutInput): Generator<void, ISceneLayout> {
    const { scenes, templates, regionConcepts } = input;
    const concepts = [...new Set(regionConcepts.values())];
    const layout: ISceneLayout = {
        meshesBySite: [],
        placedPieces: [],
        lookCosts: input.rules.flatMap(({ look }, featureIndex) =>
            look ? [{ featureIndex, look, nearTriangles: 0, farTriangles: 0, instances: 0 }] : []
        ),
        detachedMeshes: new Map(),
        colliders: [],
        dressingRocks: [],
        markers: [],
        effectAnchors: [],
        scenes: [],
        openCircles: new Map(),
    };
    const pass: ILayoutPass = {
        input,
        layout,
        nextRandom: createSeededRandom(derivedSeed(input.seed, "layout")),
        wearEdge: new FractalNoise(input.seed),
        mergeBuckets: new Map(),
        shapes: new Map(),
        blockingSegments: new WeakMap(),
    };

    for (const { frame, yaw } of input.edgeOpenings)
        input.landMap.occupancy.reserveBox("runLane", frame, yaw);

    const slotSites = SCENE_SLOTS.flatMap((slot) => {
        const recipes = scenes[slot.kind];
        const everyRecipe = [
            ...recipes,
            ...concepts.flatMap((concept) => concept.scenes[slot.kind] ?? []),
        ];
        if (everyRecipe.length === 0 && slot.safeZoneAt !== "site") return [];
        const pieceSize = largestSolidSize(everyRecipe.map((recipe) => shapeOf(recipe, pass).size));
        const slotInput = { ...input, pieceSize };
        return [
            {
                slot,
                recipes,
                sites: slot.findSites(slotInput),
                keepClear: slot.keepClear(slotInput),
            },
        ];
    });

    reserveWater(input);
    reserveSpawnPoints(input);
    reserveEntries(input);
    for (const { claim, radius, keepsCore } of input.openRoomByRegionId.values())
        if (keepsCore)
            input.landMap.occupancy.reserve("keepOut", claim.centerX, claim.centerZ, radius);

    for (const { slot, recipes: themeRecipes, sites, keepClear } of slotSites) {
        for (const { fromX, fromZ, toX, toZ, radius } of keepClear)
            input.landMap.occupancy.reserveLane("keepOut", fromX, fromZ, toX, toZ, radius);
        if (slot.prefersLargest) {
            layOutLargestFirst(sites, themeRecipes, pass, slot);
            continue;
        }
        let previousRecipe: ISceneRecipe | null = null;
        for (const site of sites) {
            yield;
            reseedForSite(pass, slot, site);
            const recipes = recipesThatFit(
                recipesForSite(site, slot, themeRecipes, regionConcepts),
                site,
                pass
            );
            if (slot.arrangesRing) {
                layOutRing(site, recipes, pass, slot);
                continue;
            }
            let placed: ISiteFit | null = null;
            const order = pickRandomSubset(recipes, recipes.length, pass.nextRandom);
            if (slot.avoidsRepeats && order.length > 1 && order[0] === previousRecipe)
                order.push(order.shift() ?? order[0]);
            for (const recipe of order) {
                const adapted = fitAdaptive(recipe, site, pass, slot);
                placed = fitScene(
                    adapted.site,
                    adapted.recipe,
                    shapeOf(adapted.recipe, pass).size.reach,
                    pass,
                    slot
                );
                if (!placed) continue;
                composeScene(adapted.site, adapted.recipe, placed, pass, slot);
                if (adapted.hull)
                    input.landMap.occupancy.reserveBox(
                        "keepOut",
                        adapted.hull.box,
                        adapted.hull.yaw
                    );
                if (adapted.openArea) {
                    const openRoom = input.openRoomByRegionId.get(adapted.site.regionId ?? "");
                    input.landMap.occupancy.reserve(
                        "runLane",
                        adapted.openArea.x,
                        adapted.openArea.z,
                        openRoom ? openRoom.radius : adapted.openArea.radius
                    );
                    input.landMap.occupancy.reserve(
                        "keepOut",
                        adapted.openArea.x,
                        adapted.openArea.z,
                        openRoom ? openRoom.radius + OPEN_CIRCLE_GUARD : adapted.openArea.radius
                    );
                    if (adapted.site.regionId !== null)
                        layout.openCircles.set(adapted.site.regionId, adapted.openArea);
                }
                previousRecipe = recipe;
                break;
            }
            const safePoint =
                slot.safeZoneAt === "site" ? { x: site.centerX, z: site.centerZ } : placed;
            if (slot.safeZoneAt && safePoint)
                input.landMap.occupancy.reserve(
                    "enemyFree",
                    safePoint.x,
                    safePoint.z,
                    ENCOUNTERS.safeRadius
                );
        }
    }

    const laneHalfLength = metresToUnits(EDGE_RULES.viewLaneMetres) / 2;
    for (const { strip } of input.edgeOpenings)
        input.landMap.occupancy.reserveBox(
            "keepOut",
            {
                centerX: strip.lipX - strip.outwardX * laneHalfLength,
                centerZ: strip.lipZ - strip.outwardZ * laneHalfLength,
                halfWidth: strip.halfWidth,
                halfDepth: laneHalfLength,
            },
            yawFromDirection(strip.outwardX, strip.outwardZ)
        );

    for (const pit of input.landMap.pits)
        input.landMap.occupancy.reserveBox("solidFootprint", pit, pit.yaw, pit.lookBand.outward);

    yield* placeBarrierFields(
        {
            landMap: input.landMap,
            templates,
            edgeNoise: pass.wearEdge,
            out: {
                meshes: [],
                placedPieces: layout.placedPieces,
                detachedMeshes: [],
                colliders: layout.colliders,
                dressingRocks: layout.dressingRocks,
                markers: layout.markers,
                effectAnchors: layout.effectAnchors,
            },
        },
        input.stamps,
        input.seed
    );

    for (const { regionId, claim, radius, keepsCore } of input.openRoomByRegionId.values()) {
        if (keepsCore || layout.openCircles.has(regionId)) continue;
        const clear = input.landMap.occupancy.findClearCircle(
            claim,
            claim.yaw,
            radius,
            SCENE_LAYOUT.openAreaStep,
            "openGround"
        );
        if (!clear) continue;
        input.landMap.occupancy.reserve("keepOut", clear[0], clear[1], radius);
        layout.openCircles.set(regionId, { x: clear[0], z: clear[1], radius });
    }

    return layout;
}

function reserveWater({ landMap, waterCourses }: ISceneLayoutInput): void {
    for (const { points } of waterCourses)
        for (let index = 1; index < points.length; index += 1) {
            const from = points[index - 1];
            const to = points[index];
            const radius = Math.max(from.halfWidth, to.halfWidth);
            if (radius > 0)
                landMap.occupancy.reserveLane("water", from.x, from.z, to.x, to.z, radius);
        }
}

function layOutLargestFirst(
    sites: readonly ISceneSite[],
    themeRecipes: readonly ISceneRecipe[],
    pass: ILayoutPass,
    slot: SceneSlot
): void {
    const { regionConcepts } = pass.input;
    const sitesByRecipes = groupByKey(sites, (site) =>
        recipesForSite(site, slot, themeRecipes, regionConcepts)
    );
    const reachOf = (recipe: ISceneRecipe): number => shapeOf(recipe, pass).size.reach;
    for (const [recipes, group] of sitesByRecipes) {
        const open = new Set(group);
        const byReach = [...recipes].sort((first, second) => reachOf(second) - reachOf(first));
        for (const [recipeIndex, recipe] of byReach.entries())
            for (const site of open) {
                reseedForSite(pass, slot, site, recipeIndex);
                const placed = fitScene(site, recipe, reachOf(recipe), pass, slot);
                if (!placed) continue;
                composeScene(site, recipe, placed, pass, slot);
                open.delete(site);
            }
    }
}

function reseedForSite(pass: ILayoutPass, slot: SceneSlot, site: ISceneSite, attempt = 0): void {
    pass.nextRandom = createSeededRandom(
        derivedSeed(
            pass.input.seed,
            `${slot.kind}:${site.centerX.toFixed(2)}:${site.centerZ.toFixed(2)}`,
            attempt
        )
    );
}

function recipesThatFit(
    recipes: readonly ISceneRecipe[],
    site: ISceneSite,
    pass: ILayoutPass
): readonly ISceneRecipe[] {
    if (!pass.input.chapter.plan || site.isAnchored || site.regionId === null) return recipes;
    const roomHalf = Math.min(site.halfWidth, site.halfDepth);
    const cameraRoom = pass.input.openRoomByRegionId.get(site.regionId)?.cameraRoom ?? 0;
    return recipes.filter((recipe) =>
        recipeFitsRoom(recipe, shapeOf(recipe, pass).size.reach, roomHalf, cameraRoom)
    );
}

function recipesForSite(
    site: ISceneSite,
    slot: SceneSlot,
    themeRecipes: readonly ISceneRecipe[],
    regionConcepts: ReadonlyMap<string, IConcept>
): readonly ISceneRecipe[] {
    return (
        (site.regionId === null
            ? undefined
            : regionConcepts.get(site.regionId)?.scenes[slot.kind]) ?? themeRecipes
    );
}

function repeatedTriple(
    count: number,
    first: number,
    second: number,
    third: number
): BufferAttribute {
    const values = new Float32Array(count * 3);
    const seedLength = Math.min(values.length, REPEATED_TRIPLE_SEED_VALUES);
    for (let offset = 0; offset < seedLength; offset += 3) {
        values[offset] = first;
        values[offset + 1] = second;
        values[offset + 2] = third;
    }
    for (let filled = seedLength; filled < values.length; filled *= 2)
        values.copyWithin(filled, 0, Math.min(filled, values.length - filled));
    return new BufferAttribute(values, 3);
}

function occupantOf(recipe: ISceneRecipe): OccupantKind {
    return recipe.pieces.some(
        (piece) =>
            (piece.piece === "marker" && ENEMY_MARKERS.includes(piece.marker)) ||
            (piece.piece === "single" &&
                piece.frontMarkers !== null &&
                ENEMY_MARKERS.includes(piece.frontMarkers.kind))
    )
        ? "camp"
        : "scene";
}

export function recipeSizeCache(templates: SceneTemplateSource): RecipeSizeOf {
    const sizes = new Map<ISceneRecipe, ISolidSize>();
    return (recipe) => {
        let size = sizes.get(recipe);
        if (!size) {
            size = largestSolidSize(recipe.pieces.map((piece) => pieceSolidSize(piece, templates)));
            sizes.set(recipe, size);
        }
        return size;
    };
}

function shapeOf(
    recipe: ISceneRecipe,
    { shapes, input: { templates, sizeOf } }: ILayoutPass
): IRecipeShape {
    const cached = shapes.get(recipe);
    if (cached) return cached;

    const shape: IRecipeShape = {
        size: sizeOf(recipe),
        footprints: footprintsOf(recipe, templates),
        guardSpots: recipe.pieces.flatMap((piece) => pieceGuardSpots(piece, templates)),
        occupant: occupantOf(recipe),
    };
    shapes.set(recipe, shape);
    return shape;
}

function footprintsOf(recipe: ISceneRecipe, templates: SceneTemplateSource): IFootprint[] {
    const footprints: IFootprint[] = [];
    for (const piece of recipe.pieces) {
        const footprint = pieceFootprint(piece, templates);
        if (footprint) footprints.push(footprint);
    }
    return footprints;
}

function largestSolidSize(sizes: readonly Readonly<ISolidSize>[]): ISolidSize {
    const largest = { reach: 0, baseReach: 0, halfWidth: 0, halfDepth: 0 };
    for (const size of sizes) {
        largest.reach = Math.max(largest.reach, size.reach);
        largest.baseReach = Math.max(largest.baseReach, size.baseReach);
        largest.halfWidth = Math.max(largest.halfWidth, size.halfWidth);
        largest.halfDepth = Math.max(largest.halfDepth, size.halfDepth);
    }
    return largest;
}

function reserveSpawnPoints({ landMap, spawnPoints }: ISceneLayoutInput): void {
    for (const [x, z] of spawnPoints)
        landMap.occupancy.reserve("keepOut", x, z, PROP_SCATTER.keepOut.chapterSpawnClearance);
}

function reserveEntries({ chapter, openings, floorByRegionId, landMap }: ISceneLayoutInput): void {
    const floorReserve = ENEMY_PLACEMENT.campRadius + ENEMY_PLACEMENT.propClearanceRadius;
    for (const region of campRegionsOf(chapter)) {
        const floor = floorByRegionId.get(region.regionId);
        if (!floor) continue;
        const regionOpenings = openings.filter((opening) => opening.regionId === region.regionId);
        if (regionOpenings.length === 0) continue;
        const reaches = regionOpenings.map(
            ({ x, z }) => Math.hypot(x - floor.centerX, z - floor.centerZ) - floorReserve
        );
        const campsNeeded = Math.ceil(region.enemyCount / ENEMY_PLACEMENT.largestCamp);
        const roomy = entryRadiusOf(floor, regionOpenings, reaches, campsNeeded, floorReserve);
        for (const [index, { x, z, laneHalfWidth }] of regionOpenings.entries()) {
            const radius = Math.min(Math.max(laneHalfWidth, roomy), reaches[index]);
            if (radius > 0) landMap.occupancy.reserve("enemyFree", x, z, radius);
        }
    }
}

function entryRadiusOf(
    floor: IRegionBox,
    openings: readonly IOpening[],
    reaches: readonly number[],
    campsNeeded: number,
    floorReserve: number
): number {
    const { minimumCampSpacing, regionEdgeMargin } = ENEMY_PLACEMENT;
    const width = Math.max(floor.halfWidth - regionEdgeMargin, 0) * 2;
    const depth = Math.max(floor.halfDepth - regionEdgeMargin, 0) * 2;
    const columns = Math.max(1, Math.floor(width / minimumCampSpacing));
    const rows = Math.max(1, Math.floor(depth / minimumCampSpacing));
    const radiusHeld: number[] = [];
    for (let row = 0; row < rows; row += 1) {
        const z = floor.centerZ - depth / 2 + ((row + 0.5) * depth) / rows;
        for (let column = 0; column < columns; column += 1) {
            const x = floor.centerX - width / 2 + ((column + 0.5) * width) / columns;
            let held = Infinity;
            for (const [index, opening] of openings.entries()) {
                const room =
                    Math.hypot(x - opening.x, z - opening.z) -
                    floorReserve -
                    minimumCampSpacing / 2;
                if (room >= reaches[index]) continue;
                held = room < opening.laneHalfWidth ? -Infinity : Math.min(held, room);
            }
            if (held > -Infinity) radiusHeld.push(held);
        }
    }
    if (radiusHeld.length < campsNeeded) return 0;
    radiusHeld.sort((first, second) => second - first);
    return Math.min(ENCOUNTERS.safeRadius, radiusHeld[campsNeeded - 1]);
}

function fitScene(
    site: ISceneSite,
    recipe: ISceneRecipe,
    reach: number,
    pass: ILayoutPass,
    slot: SceneSlot,
    ringRadius = Math.max(0, Math.min(site.halfWidth, site.halfDepth) - reach),
    baseAngle = pass.nextRandom() * FULL_TURN
): ISiteFit | null {
    const { input } = pass;
    if (site.isAnchored) {
        const anchored = { x: site.centerX, z: site.centerZ, yaw: site.yaw };
        if (!slot.yieldsToOccupancy) return anchored;

        const { occupancy } = input.landMap;
        const { occupant, footprints } = shapeOf(recipe, pass);
        const boxes = slot.reservesFootprint ? footprintBoxesOf(footprints, anchored) : [];
        const isClear =
            boxes.length === 0
                ? occupancy.isClear(anchored.x, anchored.z, reach, occupant)
                : boxes.every(({ box, yaw }) => occupancy.isBoxClear(box, yaw, occupant));
        return isClear ? anchored : null;
    }

    if (recipe.straddlesTrail) return trailFit(site, recipe, reach, pass);

    const { radiusAttempts, angleAttempts } = SCENE_LAYOUT;
    let best: IScoredSiteFit | null = null;
    for (const [x, z, radius] of ringCandidates(
        site.centerX,
        site.centerZ,
        ringRadius,
        radiusAttempts,
        angleAttempts,
        baseAngle
    )) {
        const yaw = recipe.seeksBackdrop
            ? trailFacingYaw(x, z, site, input.linkPaths)
            : radius > 0 && !recipe.facesApproach
              ? yawFromDirection(site.centerX - x, site.centerZ - z)
              : site.yaw;
        if (!sceneFitsAt(x, z, yaw, site, recipe, reach, pass)) continue;
        if (!guardSpotsOpen(recipe, { x, z, yaw }, pass)) continue;
        if (!recipe.seeksBackdrop) return { x, z, yaw };
        const backdropScore = backdropScoreAt(x, z, yaw, reach, input.landMap);
        if (!best || backdropScore > best.backdropScore) best = { x, z, yaw, backdropScore };
    }

    return best;
}

function slideToWall(
    corners: readonly Vector2Tuple[],
    back: Vector2Tuple,
    limits: IRegionBox
): Vector2Tuple | null {
    let farthest = Infinity,
        nearest = -Infinity;
    for (const axis of PLANE_AXES) {
        const centre = axis === 0 ? limits.centerX : limits.centerZ;
        const half = axis === 0 ? limits.halfWidth : limits.halfDepth;
        const direction = back[axis];
        for (const corner of corners) {
            const point = corner[axis];
            if (Math.abs(direction) < SCENE_LAYOUT.directionTolerance) {
                if (Math.abs(point - centre) > half) return null;
                continue;
            }
            const first = (centre - half - point) / direction;
            const second = (centre + half - point) / direction;
            nearest = Math.max(nearest, Math.min(first, second));
            farthest = Math.min(farthest, Math.max(first, second));
            if (nearest > farthest) return null;
        }
    }
    return Number.isFinite(farthest) ? [Math.max(nearest, 0), farthest] : null;
}

function largestOpenCircle(boxes: readonly IOrientedBox[], limits: IRegionBox): IOpenArea {
    const step = SCENE_LAYOUT.openAreaStep;
    const oriented = boxes.map(({ box, yaw }) => ({
        box,
        cosine: Math.cos(yaw),
        sine: Math.sin(yaw),
    }));
    let bestX = limits.centerX;
    let bestZ = limits.centerZ;
    let bestRadius = 0;
    const maxX = limits.centerX + limits.halfWidth;
    const minZ = limits.centerZ - limits.halfDepth;
    const maxZ = limits.centerZ + limits.halfDepth;
    for (let x = limits.centerX - limits.halfWidth; x <= maxX; x += step) {
        const xRadius = limits.halfWidth - Math.abs(x - limits.centerX);
        if (xRadius <= bestRadius) continue;
        for (let z = minZ; z <= maxZ; z += step) {
            let radius = Math.min(xRadius, limits.halfDepth - Math.abs(z - limits.centerZ));
            for (const { box, cosine, sine } of oriented) {
                if (radius <= bestRadius) break;
                radius = Math.min(
                    radius,
                    distanceOutsideOrientedBox(
                        x - box.centerX,
                        z - box.centerZ,
                        cosine,
                        sine,
                        box.halfWidth,
                        box.halfDepth
                    )
                );
            }
            if (radius > bestRadius) {
                bestX = x;
                bestZ = z;
                bestRadius = radius;
            }
        }
    }
    return { x: bestX, z: bestZ, radius: bestRadius };
}

function fitAdaptive(
    recipe: ISceneRecipe,
    site: ISceneSite,
    pass: ILayoutPass,
    slot: SceneSlot
): IAdaptedScene {
    const { adaptive } = recipe;
    const floor =
        adaptive && site.isAnchored && site.regionId !== null
            ? SceneSlot.floorOf(pass.input, site.regionId)
            : null;
    if (!adaptive || !floor) return { recipe, site, openArea: null, hull: null, lostShare: 0 };

    const { occupancy } = pass.input.landMap;
    const limits = SceneSlot.insetFloorBox(floor);
    const openRoom = pass.input.openRoomByRegionId.get(site.regionId ?? "");
    const openRadius = openRoom ? openRoom.radius + slot.sceneGap : FIGHT_CORE_RADIUS;
    const planOf = (candidate: ISceneRecipe) => ({
        candidate,
        footprints: footprintsOf(candidate, pass.input.templates),
        occupant: occupantOf(candidate),
    });
    const placeAgainstWall = (
        { candidate, footprints, occupant }: ReturnType<typeof planOf>,
        yaw: number
    ): IWallFit | null => {
        const back: Vector2Tuple = [-Math.sin(yaw), -Math.cos(yaw)];
        const boxesAt = (slide: number) =>
            footprintBoxesOf(footprints, {
                x: site.centerX + back[0] * slide,
                z: site.centerZ + back[1] * slide,
                yaw,
            });
        const corners = boxesAt(0).flatMap(({ box, yaw: boxYaw }) => boxCorners(box, boxYaw));
        const slideRange: Vector2Tuple | null =
            footprints.length === 0 ? [0, 0] : slideToWall(corners, back, limits);
        if (!slideRange) return null;
        const [nearestSlide, farthestSlide] = slideRange;
        const clearBoxesAt = (slide: number) => {
            const boxes = boxesAt(slide);
            return boxes.every(({ box, yaw: boxYaw }) =>
                occupancy.isBoxClear(box, boxYaw, "groundCover")
            )
                ? boxes
                : null;
        };
        const slideStep = SCENE_LAYOUT.openAreaStep;
        let fewest: { slide: number; lostShare: number; boxes: IOrientedBox[] } | null = null;
        for (let slide = farthestSlide; slide >= nearestSlide; slide -= slideStep) {
            const boxes = clearBoxesAt(slide);
            if (!boxes) continue;
            let totalArea = 0;
            let lostArea = 0;
            for (const { box, yaw } of boxes) {
                const area = box.halfWidth * box.halfDepth;
                totalArea += area;
                if (!occupancy.isBoxClear(box, yaw, occupant)) lostArea += area;
            }
            const lostShare = totalArea > 0 ? lostArea / totalArea : 0;
            if (!fewest || lostShare < fewest.lostShare) fewest = { slide, lostShare, boxes };
            if (lostShare === 0) break;
        }
        if (!fewest) return null;
        return {
            recipe: candidate,
            site: {
                ...site,
                yaw,
                centerX: site.centerX + back[0] * fewest.slide,
                centerZ: site.centerZ + back[1] * fewest.slide,
            },
            openArea: largestOpenCircle(fewest.boxes, limits),
            boxes: fewest.boxes,
            lostShare: fewest.lostShare,
        };
    };
    const adapted = (fit: IWallFit): IAdaptedScene => ({
        recipe: fit.recipe,
        site: fit.site,
        openArea: fit.openArea,
        hull: fit.boxes.length ? orientedBoundsOf(fit.boxes, fit.site.yaw) : null,
        lostShare: fit.lostShare,
    });

    const lostCost =
        Math.abs(adaptive.largest - adaptive.smallest) + 2 * SCENE_LAYOUT.adaptPreference;
    const stepFactors = Float64Array.from({ length: SCENE_LAYOUT.adaptSteps }, (_, step) =>
        lerp(adaptive.largest, adaptive.smallest, step / (SCENE_LAYOUT.adaptSteps - 1))
    );
    const stepPlans = Array.from(stepFactors, (factor) =>
        planOf(adaptive.buildForFit?.(factor) ?? adaptive.build(factor))
    );

    let best: { fit: IWallFit; factor: number } | null = null;
    let bestScore = -Infinity;
    const snappedYaw = Math.round(site.yaw / QUARTER_TURN) * QUARTER_TURN;
    for (let turn = 0; turn < 4; turn += 1) {
        const yaw = snappedYaw + turn * QUARTER_TURN;
        const preference = Math.cos(yaw - site.yaw);
        for (let step = 0; step < SCENE_LAYOUT.adaptSteps; step += 1) {
            const factor = stepFactors[step];
            const fitted = placeAgainstWall(stepPlans[step], yaw);
            if (!fitted?.openArea) continue;
            const { radius } = fitted.openArea;
            const lost = fitted.lostShare * lostCost;
            const score =
                (radius >= openRadius
                    ? SCENE_LAYOUT.adaptMeetsMinimum +
                      factor +
                      preference * SCENE_LAYOUT.adaptPreference
                    : radius + preference * SCENE_LAYOUT.openAreaStep) - lost;
            if (!best || score > bestScore) {
                best = { fit: fitted, factor };
                bestScore = score;
            }
        }
    }
    if (best) {
        const result = adapted(best.fit);
        return adaptive.buildForFit ? { ...result, recipe: adaptive.build(best.factor) } : result;
    }

    const smallest = adaptive.build(adaptive.smallest);
    const fallback = placeAgainstWall(planOf(smallest), snappedYaw);
    return fallback
        ? adapted(fallback)
        : {
              recipe: smallest,
              site: { ...site, yaw: snappedYaw },
              openArea: null,
              hull: null,
              lostShare: 0,
          };
}

function trailFit(
    site: ISceneSite,
    recipe: ISceneRecipe,
    reach: number,
    pass: ILayoutPass
): ISiteFit | null {
    for (const lane of pass.input.linkPaths) {
        const inside = segmentInsideBoxRange(lane.fromX, lane.fromZ, lane.toX, lane.toZ, site);
        if (!inside) continue;
        const [enter, exit] = inside;
        for (const share of SCENE_LAYOUT.trailFitShares) {
            const along = lerp(enter, exit, share);
            const x = lerp(lane.fromX, lane.toX, along);
            const z = lerp(lane.fromZ, lane.toZ, along);
            const yaw = yawFromDirection(lane.toX - lane.fromX, lane.toZ - lane.fromZ);
            if (sceneFitsAt(x, z, yaw, site, recipe, reach, pass)) return { x, z, yaw };
        }
    }
    return null;
}

function trailFacingYaw(
    x: number,
    z: number,
    site: ISceneSite,
    linkPaths: readonly ILinkPath[]
): number {
    let nearestX = site.centerX;
    let nearestZ = site.centerZ;
    let nearestDistanceSquared = Infinity;
    for (const lane of linkPaths) {
        const [laneX, laneZ] = closestPointOnSegment(
            x,
            z,
            lane.fromX,
            lane.fromZ,
            lane.toX,
            lane.toZ,
            LANE_POINT
        );
        const distanceSquared = (laneX - x) ** 2 + (laneZ - z) ** 2;
        if (distanceSquared >= nearestDistanceSquared) continue;
        nearestDistanceSquared = distanceSquared;
        nearestX = laneX;
        nearestZ = laneZ;
    }
    return nearestX === x && nearestZ === z
        ? site.yaw
        : yawFromDirection(nearestX - x, nearestZ - z);
}

function backdropScoreAt(
    x: number,
    z: number,
    yaw: number,
    reach: number,
    landMap: LandMap
): number {
    const { backdropDepth, backdropSpread } = SCENE_LAYOUT;
    const distance = reach + backdropDepth;
    const ground = landMap.surfaceElevationAt(x, z);
    const offsets = [-backdropSpread, 0, backdropSpread];
    const meanRiseToward = (facing: number): number =>
        offsets.reduce((total, offset) => {
            const angle = facing + offset;
            const elevation = landMap.surfaceElevationAt(
                x + Math.sin(angle) * distance,
                z + Math.cos(angle) * distance
            );
            return total + (elevation - ground) / offsets.length;
        }, 0);
    return meanRiseToward(yaw + Math.PI) - Math.abs(meanRiseToward(yaw));
}

function sceneFitsAt(
    x: number,
    z: number,
    yaw: number,
    site: ISceneSite,
    recipe: ISceneRecipe,
    reach: number,
    pass: ILayoutPass
): boolean {
    const {
        input: { landMap, waterCourses },
        layout,
    } = pass;
    const withinSite =
        recipe.straddlesTrail ||
        (Math.abs(x - site.centerX) + reach <= site.halfWidth &&
            Math.abs(z - site.centerZ) + reach <= site.halfDepth);
    if (!withinSite || !landMap.occupancy.isClear(x, z, reach, shapeOf(recipe, pass).occupant))
        return false;
    for (const other of layout.scenes) {
        if (other.isAnchored || other.slot === site.slot) continue;
        if (Math.hypot(other.x - x, other.z - z) < other.reach + reach + SCENE_LAYOUT.sceneSpacing)
            return false;
    }
    if (!recipe.straddlesTrail) {
        const trailReach = reach + SCENE_LAYOUT.trailClearance;
        for (const { fromX, fromZ, toX, toZ } of blockingSegmentsOf(site, pass))
            if (isNearSegment(x, z, fromX, fromZ, toX, toZ, trailReach)) return false;
    }
    if (landMap.steepnessAt(x, z) > recipe.maxSteepness) return false;
    if (nearWater(x, z, reach, waterCourses)) {
        const { footprints } = shapeOf(recipe, pass);
        if (
            footprints.length === 0 ||
            footprintsNearWater(footprintBoxesOf(footprints, { x, z, yaw }), waterCourses)
        )
            return false;
    }

    const centre = landMap.surfaceElevationAt(x, z);
    const east = landMap.surfaceElevationAt(x + reach, z);
    const west = landMap.surfaceElevationAt(x - reach, z);
    const north = landMap.surfaceElevationAt(x, z + reach);
    const south = landMap.surfaceElevationAt(x, z - reach);
    return (
        Math.max(centre, east, west, north, south) - Math.min(centre, east, west, north, south) <=
        recipe.maxElevationSpread
    );
}

function blockingSegmentsOf(site: ISceneSite, pass: ILayoutPass): readonly IBlockingSegment[] {
    const cached = pass.blockingSegments.get(site);
    if (cached) return cached;

    const segments: IBlockingSegment[] = [];
    for (const lane of pass.input.linkPaths) {
        const inside =
            site.regionId === null
                ? null
                : segmentInsideBoxRange(lane.fromX, lane.fromZ, lane.toX, lane.toZ, site);
        if (!inside) {
            segments.push({
                fromX: lane.fromX,
                fromZ: lane.fromZ,
                toX: lane.toX,
                toZ: lane.toZ,
            });
            continue;
        }
        const [enter, exit] = inside;
        if (enter > 0)
            segments.push({
                fromX: lane.fromX,
                fromZ: lane.fromZ,
                toX: lerp(lane.fromX, lane.toX, enter),
                toZ: lerp(lane.fromZ, lane.toZ, enter),
            });
        if (exit < 1)
            segments.push({
                fromX: lerp(lane.fromX, lane.toX, exit),
                fromZ: lerp(lane.fromZ, lane.toZ, exit),
                toX: lane.toX,
                toZ: lane.toZ,
            });
    }
    pass.blockingSegments.set(site, segments);
    return segments;
}

function addLookCost(
    lookCosts: readonly ILookCost[],
    { featureIndex }: ISceneSite,
    { meshes, detachedMeshes }: ISceneOutput,
    modelCosts: SceneModelCosts
): void {
    const cost = lookCosts.find((row) => row.featureIndex === featureIndex);
    if (!cost) return;
    for (const group of [meshes, detachedMeshes])
        for (const { model } of group) {
            const { nearTriangles, farTriangles } = modelCosts(model);
            cost.nearTriangles += nearTriangles;
            cost.farTriangles += farTriangles;
            cost.instances += 1;
        }
}

function composeScene(
    site: ISceneSite,
    recipe: ISceneRecipe,
    fit: ISiteFit,
    pass: ILayoutPass,
    slot: SceneSlot
): void {
    const { input, layout, nextRandom, wearEdge, mergeBuckets } = pass;
    const out: ISceneOutput = {
        meshes: [],
        placedPieces: layout.placedPieces,
        detachedMeshes: [],
        colliders: layout.colliders,
        dressingRocks: layout.dressingRocks,
        markers: layout.markers,
        effectAnchors: layout.effectAnchors,
    };
    const yawCosine = Math.cos(fit.yaw);
    const yawSine = Math.sin(fit.yaw);
    const frame = {
        sceneIndex: layout.scenes.length,
        originX: fit.x,
        originZ: fit.z,
        yaw: fit.yaw,
        yawCosine,
        yawSine,
        site,
        landMap: input.landMap,
        templates: input.templates,
        nextRandom,
        edgeNoise: wearEdge,
        clearsWalkways: slot.clearsWalkways,
        out,
    };
    for (const piece of recipe.pieces) placePiece(piece, frame);
    addLookCost(layout.lookCosts, site, out, input.modelCosts);
    const sector =
        slot.mergeSectors > 0
            ? Math.floor(((Math.atan2(fit.z, fit.x) + Math.PI) / FULL_TURN) * slot.mergeSectors) %
              slot.mergeSectors
            : null;
    const bucketKey = sector === null ? null : `${slot.kind}#${sector}`;
    const bucket = bucketKey === null ? undefined : mergeBuckets.get(bucketKey);
    if (bucket) {
        for (const mesh of out.meshes) bucket.push(mesh);
    } else if (out.meshes.length > 0) {
        layout.meshesBySite.push(out.meshes);
        if (bucketKey !== null) mergeBuckets.set(bucketKey, out.meshes);
    }

    if (out.detachedMeshes.length > 0)
        layout.detachedMeshes.set(layout.scenes.length, out.detachedMeshes);

    const { reach } = shapeOf(recipe, pass).size;
    layout.scenes.push({
        sceneId: recipe.id,
        slot: site.slot,
        regionId: site.regionId,
        isAnchored: site.isAnchored,
        x: fit.x,
        z: fit.z,
        reach,
    });
    reserveScene(slot, site, recipe, fit, reach, pass);
    const { wornGroundMargin } = recipe;
    if (wornGroundMargin === null) return;
    for (const { model, matrix, layer } of out.meshes) {
        const source = layer === PropLayer.Structure ? input.templates(model) : null;
        if (!source) continue;
        const { halfExtents } = source.template;
        const scale = WEAR_SCALE.setFromMatrixScale(matrix);
        const centre = WEAR_CENTRE.setFromMatrixPosition(matrix);
        input.landMap.wearGround(
            centre.x,
            centre.z,
            (Math.max(halfExtents.x * scale.x, halfExtents.z * scale.z) + wornGroundMargin) *
                valueInRange(SCENE_LAYOUT.wear.sizeJitter, nextRandom()),
            wearEdge
        );
    }
}

function pointAtFit(fit: ISiteFit, [atX, atZ]: Vector2Tuple): Vector2Tuple {
    const cosYaw = Math.cos(fit.yaw);
    const sinYaw = Math.sin(fit.yaw);
    return [fit.x + atX * cosYaw + atZ * sinYaw, fit.z - atX * sinYaw + atZ * cosYaw];
}

function footprintBoxesOf(footprints: readonly IFootprint[], fit: ISiteFit): IOrientedBox[] {
    return footprints.map(({ at, yaw, halfX, halfZ }) => {
        const [centerX, centerZ] = pointAtFit(fit, at);
        return {
            box: { centerX, centerZ, halfWidth: halfX, halfDepth: halfZ },
            yaw: fit.yaw + yaw,
        };
    });
}

function guardSpotsOpen(recipe: ISceneRecipe, fit: ISiteFit, pass: ILayoutPass): boolean {
    const { guardSpots } = shapeOf(recipe, pass);
    return guardSpots.every((spot) => {
        const [x, z] = pointAtFit(fit, spot);
        return pass.input.landMap.isEnemySpotOpen(x, z, "campSpot");
    });
}

function reserveScene(
    slot: SceneSlot,
    site: ISceneSite,
    recipe: ISceneRecipe,
    fit: ISiteFit,
    reach: number,
    pass: ILayoutPass
): void {
    const { occupancy } = pass.input.landMap;
    if (slot.reservesFootprint && site.isAnchored && site.halfWidth > 0) {
        const siteBox = {
            centerX: fit.x,
            centerZ: fit.z,
            halfWidth: site.halfWidth,
            halfDepth: site.halfDepth,
        };
        occupancy.reserveBox(recipe.zone, siteBox, fit.yaw, slot.sceneGap);
        const solidFreeReach = slot.solidFreeReach(site);
        if (solidFreeReach > 0) occupancy.reserveBox("solidFree", siteBox, fit.yaw, solidFreeReach);
        return;
    }

    const boxes = slot.reservesFootprint
        ? footprintBoxesOf(shapeOf(recipe, pass).footprints, fit)
        : [];
    if (boxes.length === 0) {
        occupancy.reserve(recipe.zone, fit.x, fit.z, reach + slot.sceneGap);
        return;
    }
    for (const { box, yaw } of boxes) occupancy.reserveBox(recipe.zone, box, yaw, slot.sceneGap);
}

function layOutRing(
    site: ISceneSite,
    recipes: readonly ISceneRecipe[],
    pass: ILayoutPass,
    slot: SceneSlot
): void {
    const { input, nextRandom } = pass;
    const count = clamp(
        Math.floor((site.halfWidth * 2 * site.halfDepth * 2) / SCENE_LAYOUT.ringAreaPerItem),
        1,
        SCENE_LAYOUT.ringMaximumItems
    );
    const roomHalf = Math.min(site.halfWidth, site.halfDepth);
    const roomRadius = roomHalf * SCENE_LAYOUT.ringRadiusRatio;
    const openRoom = input.openRoomByRegionId.get(site.regionId ?? "");
    const coreRadius = openRoom?.keepsCore ? openRoom.radius : 0;
    const order = pickRandomSubset(recipes, recipes.length, nextRandom);

    for (let index = 0; index < count; index += 1) {
        const recipe = order[index % order.length];
        if (!recipe) continue;
        const { reach } = shapeOf(recipe, pass).size;
        const fit = fitScene(
            site,
            recipe,
            reach,
            pass,
            slot,
            coreRadius > 0
                ? Math.max(roomRadius, coreRadius + reach + SCENE_LAYOUT.siteMargin)
                : roomRadius,
            (index / count) * FULL_TURN + nextRandom() * SCENE_LAYOUT.angleJitter
        );
        if (!fit) continue;

        composeScene(site, recipe, fit, pass, slot);
        input.landMap.occupancy.reserveLane(
            "keepOut",
            site.centerX,
            site.centerZ,
            fit.x + Math.sin(fit.yaw) * reach,
            fit.z + Math.cos(fit.yaw) * reach,
            SCENE_LAYOUT.approachHalfWidth
        );
    }
}

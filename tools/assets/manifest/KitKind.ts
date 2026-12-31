import { ROCK_CUT_KIT } from "../kits/SharedKitParts";
import { WOODLAND_KIT_RECIPES } from "../kits/WoodlandKits";
import { SETTLEMENT_KIT_RECIPES } from "../kits/SettlementKits";
import { RUINS_KIT_RECIPES } from "../kits/RuinsKits";
import { HIGHLANDS_KIT_RECIPES } from "../kits/HighlandsKits";
import { SCALE, PROP_SCALE, STYLE } from "@/constants/world";
import { BlenderStage, ValidationStage } from "../AssetBuilds";
import { KitValidator, VALIDATION_LIMITS } from "../AssetValidation";
import { KIT_TUNING_LAYER } from "../PipelineTuning";
import { assertExists, fetchTextureSource, textureFile, textureInfoFile } from "../../pipeline";
import type { TextureMap } from "../../pipeline";
import { Box3, Vector3, Matrix4, Euler, MathUtils } from "three";
import type { Vector3Tuple, Vector2Tuple } from "three";
import { roundProfile, seededBy, UP_AXIS } from "../kits/KitPartBuilders";
import { hashString, randomOffset } from "@/lib/helpers";
import type { RandomSource } from "@/lib/helpers";
import type {
    IKitRecipe,
    IResolvedKitRecipe,
    ResolvedKitPart,
    KitMaterial,
    ResolvedKitMaterial,
    IKitModule,
    IResolvedKitModule,
    KitPart,
    KitSweep,
    KitShape,
    IPathFrame,
    IKitCourses,
    IKitFlare,
    KitRepeat,
} from "./AssetManifest";
import { AssetKindDefinition } from "./AssetKindBase";

const MINIMUM_MITER = 0.2;

const MINIMUM_LINE_POINTS = 2;

const MINIMUM_POLYGON_CORNERS = 3;

const CUT_LEAN = { side: 0.15, back: 0.3, bottom: 0.05, top: 0 };

const COURSE_SINK = 0.35;

const KIT_RECIPES: readonly IKitRecipe[] = [
    ROCK_CUT_KIT,
    ...WOODLAND_KIT_RECIPES,
    ...SETTLEMENT_KIT_RECIPES,
    ...RUINS_KIT_RECIPES,
    ...HIGHLANDS_KIT_RECIPES,
];

export class KitKind extends AssetKindDefinition<IResolvedKitRecipe> {
    readonly kind = "kit";
    readonly category = {
        name: "buildings/kits",
        budgetMegabytes: 14,
        budgetPerTheme: true,
        unitScale: SCALE.unitsPerMetre,
    };
    protected readonly stages = [
        new BlenderStage<IResolvedKitRecipe>("generate"),
        new BlenderStage<IResolvedKitRecipe>("modules"),
        new BlenderStage<IResolvedKitRecipe>("unwrap"),
        new BlenderStage<IResolvedKitRecipe>("bake"),
        new BlenderStage<IResolvedKitRecipe>("module-export"),
    ];
    protected readonly validation = new ValidationStage("module-closeups", new KitValidator());

    protected resolveRecipes(): readonly IResolvedKitRecipe[] {
        return KIT_RECIPES.map(KitKind.resolveKit);
    }

    moduleNamesOf(name: string): readonly string[] {
        return this.find(name)?.modules.map((kitModule) => kitModule.name) ?? [];
    }

    protected checkReady(recipe: IResolvedKitRecipe): void {
        AssetKindDefinition.assertStaticBudget(recipe, KIT_TUNING_LAYER);
        const materialKinds = new Set(Object.values(recipe.materials).map(({ kind }) => kind));
        if (materialKinds.size !== 1)
            throw new Error(
                `${recipe.name}: a kit's materials are all baked, all tiled or all cutout; join mixed pieces as two kits through sockets`
            );
        for (const [slot, material] of Object.entries(recipe.materials)) {
            for (const file of KitKind.materialFilesOf(material))
                assertExists(file, `${recipe.name}: material ${slot} needs ${file}`);
            if (
                material.kind === "cutout" &&
                !(material.alphaCutoff > 0 && material.alphaCutoff < 1)
            )
                throw new Error(
                    `${recipe.name}: material ${slot} needs an alphaCutoff between 0 and 1`
                );
        }
        if (materialKinds.has("cutout") && Object.keys(recipe.materials).length !== 1)
            throw new Error(`${recipe.name}: a cutout kit has exactly one material`);
        if (recipe.modules.length === 0) throw new Error(`${recipe.name}: a kit needs a module`);
        const names = new Set<string>();
        for (const kitModule of recipe.modules) {
            const label = `${recipe.name}: module ${kitModule.name}`;
            if (!AssetKindDefinition.CAMEL_CASE.test(kitModule.name) || names.has(kitModule.name))
                throw new Error(`${label} needs a unique camelCase name`);
            names.add(kitModule.name);
            if (kitModule.parts.length === 0) throw new Error(`${label} has no parts`);
            for (const part of kitModule.parts) KitKind.assertKitPart(label, part, recipe);
            const budget = kitModule.triangleBudget ?? recipe.trianglesPerModule;
            if (kitModule.minimumTriangles > budget)
                throw new Error(
                    `${label} needs at least ${kitModule.minimumTriangles} triangles, over the per-module budget of ${budget}`
                );
            if (
                kitModule.triangleBudget !== null &&
                kitModule.triangleBudget > recipe.trianglesPerModule
            )
                throw new Error(
                    `${label}: triangleBudget ${kitModule.triangleBudget} is over the kit's trianglesPerModule ${recipe.trianglesPerModule}`
                );
            if (kitModule.weldMetres !== null && !(kitModule.weldMetres > 0))
                throw new Error(`${label}: weldMetres must be above 0`);
            const bounds = new Box3(
                new Vector3(...kitModule.boundsMetres.min),
                new Vector3(...kitModule.boundsMetres.max)
            );
            const socketPoint = new Vector3();
            for (const socket of kitModule.extras.sockets)
                if (!bounds.containsPoint(socketPoint.fromArray(socket.at)))
                    throw new Error(`${label}: socket ${socket.name} sits outside its parts`);
        }
    }

    private static assertKitPart(
        label: string,
        part: ResolvedKitPart,
        recipe: IResolvedKitRecipe
    ): void {
        const material = recipe.materials[part.material];
        if (!material) throw new Error(`${label}: material ${part.material} is not declared`);
        if ((part.sweep === "card") !== (material.kind === "cutout"))
            throw new Error(`${label}: cards and only cards use a cutout material`);
        if (part.sweep === "card" && (part.bevelMetres > 0 || part.noise))
            throw new Error(`${label}: a card takes no bevel or noise`);
        if (part.sweep === "card" && !part.size.every((length) => length > 0))
            throw new Error(`${label}: a card needs a positive width and height`);
        if (!(part.bevelMetres >= 0)) throw new Error(`${label}: bevelMetres must be 0 or more`);
        if (part.noise && !(part.noise.amplitudeMetres > 0 && part.noise.featureMetres > 0))
            throw new Error(`${label}: noise needs a positive amplitude and feature size`);
        if (part.transforms.length === 0) throw new Error(`${label}: a part repeats 0 times`);
        if (
            part.sag &&
            !(
                Number.isInteger(part.sag.segments) &&
                part.sag.segments >= MINIMUM_LINE_POINTS &&
                part.sag.metres !== 0
            )
        )
            throw new Error(
                `${label}: sag needs ${MINIMUM_LINE_POINTS} or more whole segments and a non-zero depth`
            );
        if (
            part.sweep === "extrude" &&
            !(part.profile.length >= MINIMUM_POLYGON_CORNERS && part.depth > 0)
        )
            throw new Error(
                `${label}: an extrude needs ${MINIMUM_POLYGON_CORNERS} profile points and a positive depth`
            );
        if (
            part.sweep === "loft" &&
            !(
                part.rings.length >= MINIMUM_LINE_POINTS &&
                part.rings.every(
                    (ring) =>
                        ring.length >= MINIMUM_POLYGON_CORNERS &&
                        ring.length === part.rings[0].length
                )
            )
        )
            throw new Error(
                `${label}: a sweep needs ${MINIMUM_LINE_POINTS} rings of ${MINIMUM_POLYGON_CORNERS} or more matching points`
            );
        if (part.sweep === "lathe") {
            if (!(
                Number.isInteger(part.sides) &&
                part.sides >= MINIMUM_POLYGON_CORNERS &&
                part.profile.length >= MINIMUM_LINE_POINTS
            ))
                throw new Error(
                    `${label}: a lathe needs ${MINIMUM_POLYGON_CORNERS} whole sides and ${MINIMUM_LINE_POINTS} profile points`
                );
            if (
                part.profile.some(([radius]) => radius < 0) ||
                part.profile.some(
                    ([radius], index) =>
                        index > 0 && radius === 0 && part.profile[index - 1][0] === 0
                )
            )
                throw new Error(`${label}: lathe radii must be positive between axis points`);
        }
    }

    private static materialFilesOf(material: ResolvedKitMaterial): string[] {
        switch (material.kind) {
            case "baked":
                return [material.albedo, material.height, material.info];
            case "tiled":
                return [material.albedo, material.normal, material.info];
            case "relief":
                return [material.height, material.info];
            default:
                return [material.image];
        }
    }

    override async prepare(recipe: IResolvedKitRecipe): Promise<void> {
        const mapsByTexture = new Map<string, Set<TextureMap>>();
        for (const material of Object.values(recipe.materials)) {
            if (material.kind === "cutout") continue;
            const maps = mapsByTexture.get(material.texture) ?? new Set<TextureMap>();
            if (material.kind === "relief") maps.add("height");
            else maps.add("albedo").add(material.kind === "baked" ? "height" : "normal");
            mapsByTexture.set(material.texture, maps);
        }
        await Promise.all(
            [...mapsByTexture].map(([texture, maps]) => fetchTextureSource(texture, [...maps]))
        );
    }

    private static resolveKit(recipe: IKitRecipe): IResolvedKitRecipe {
        const modules = recipe.modules.map(KitKind.resolveKitModule);
        let triangles = 0;
        let heightMetres = -Infinity;
        for (const kitModule of modules) {
            triangles += kitModule.triangleBudget ?? recipe.trianglesPerModule;
            const { min, max } = kitModule.boundsMetres;
            heightMetres = Math.max(heightMetres, max[1] - min[1]);
        }
        return {
            kind: "kit",
            ...AssetKindDefinition.resolveBase(
                {
                    name: recipe.name,
                    textureSize: recipe.textureSize,
                    themes: recipe.themes,
                    triangles,
                },
                {
                    lodRule: recipe.lodRule,
                    tuning: KIT_TUNING_LAYER.resolve(recipe.tuning),
                    heightMetres,
                    bakes: Object.values(recipe.materials).every(
                        (material) => material.kind === "baked"
                    ),
                    propScale: PROP_SCALE,
                }
            ),
            trianglesPerModule: recipe.trianglesPerModule,
            sharedMaterial: recipe.sharedMaterial ?? null,
            vertexTint: recipe.vertexTint ?? null,
            sway: {
                attribute: STYLE.cloth.swayAttribute,
                materials: Object.keys(recipe.materials).filter((slot) =>
                    STYLE.cloth.materialPattern.test(slot)
                ),
            },
            materials: Object.fromEntries(
                Object.entries(recipe.materials).map(([slot, material]) => [
                    slot,
                    KitKind.resolveMaterial(recipe, slot, material),
                ])
            ),
            modules,
        };
    }

    private static resolveMaterial(
        recipe: IKitRecipe,
        slot: string,
        material: KitMaterial
    ): ResolvedKitMaterial {
        switch (material.kind) {
            case "cutout":
                return { ...material, image: AssetKindDefinition.fromGameAssets(material.image) };
            case "relief":
                return {
                    kind: "relief",
                    texture: material.texture,
                    height: textureFile(material.texture, "height"),
                    info: textureInfoFile(material.texture),
                    normalStem: `${recipe.name}_${material.texture}`,
                    reliefMetres: material.reliefMetres,
                    tileScale: material.tileScale,
                    resolution: Math.min(material.resolution, recipe.textureSize),
                    tint: material.tint,
                };
            case "tiled":
                return {
                    kind: "tiled",
                    texture: material.texture,
                    albedo: textureFile(material.texture, "albedo"),
                    normal: textureFile(material.texture, "normal"),
                    info: textureInfoFile(material.texture),
                    imageStem: `${recipe.name}_${slot}`,
                    normalStem: `${recipe.name}_${material.texture}`,
                    tileScale: material.tileScale,
                    resolution: Math.min(material.resolution, recipe.textureSize),
                    tint: material.tint ?? null,
                };
            case "baked":
                return {
                    kind: "baked",
                    texture: material.texture,
                    albedo: textureFile(material.texture, "albedo"),
                    height: textureFile(material.texture, "height"),
                    info: textureInfoFile(material.texture),
                    reliefMetres: material.reliefMetres,
                    tileScale: material.tileScale,
                    macroVariation: material.macroVariation,
                    tint: material.tint ?? null,
                };
        }
    }

    private static resolveKitModule(kitModule: IKitModule): IResolvedKitModule {
        const nextRandom = seededBy(kitModule.name);
        const parts: { part: KitPart; sweep: KitSweep; transforms: Matrix4[] }[] = [];
        const partBounds: { material: string; box: Box3 }[] = [];
        const bounds = new Box3();
        const corner = new Vector3();
        let lowestOverhead = Infinity;
        let hasOverhead = false;
        let isCut = false;
        let minimumTriangles = 0;

        for (const part of kitModule.parts) {
            const transforms = KitKind.partTransforms(part, nextRandom);
            for (const sweep of KitKind.sweepsOf(part)) {
                parts.push({ part, sweep, transforms });
                isCut ||= sweep.sweep === "cut";
                minimumTriangles += KitKind.sweepTriangles(sweep) * transforms.length;
                const points = KitKind.sweepPoints(sweep);
                for (const transform of transforms) {
                    const box = new Box3();
                    for (const point of points)
                        box.expandByPoint(corner.copy(point).applyMatrix4(transform));
                    bounds.union(box);
                    partBounds.push({ material: part.material, box });
                    if (part.overhead === true) {
                        hasOverhead = true;
                        lowestOverhead = Math.min(lowestOverhead, box.min.y);
                    }
                }
            }
        }
        const origin = new Vector3(
            (bounds.min.x + bounds.max.x) / 2,
            bounds.min.y,
            (bounds.min.z + bounds.max.z) / 2
        );
        const toOrigin = new Matrix4().makeTranslation(origin.clone().negate());
        const placed = new Matrix4();
        return {
            name: kitModule.name,
            noiseSeed: hashString(kitModule.name),
            weldMetres: kitModule.weldMetres ?? null,
            triangleBudget: kitModule.triangleBudget ?? null,
            cutChecks: isCut
                ? {
                      reliefMetres:
                          kitModule.cutChecks?.reliefMetres ?? VALIDATION_LIMITS.cutReliefMetres,
                      flatTop: kitModule.cutChecks?.flatTop ?? false,
                      shellMetres: VALIDATION_LIMITS.cutShellMetres,
                  }
                : null,
            parts: parts.map(({ part, sweep, transforms }) => ({
                ...sweep,
                material: part.material,
                bevelMetres: part.bevelMetres,
                noise: part.noise ?? null,
                transforms: transforms.map((transform) =>
                    placed.multiplyMatrices(toOrigin, transform).toArray()
                ),
            })),
            extras: {
                ...kitModule.extras,
                ...(hasOverhead
                    ? {
                          spanLowestShare:
                              (lowestOverhead - bounds.min.y) / (bounds.max.y - bounds.min.y),
                      }
                    : {}),
                sockets: kitModule.extras.sockets.map((socket) => ({
                    name: socket.name,
                    at: new Vector3(...socket.at).sub(origin).toArray(),
                })),
            },
            boundsMetres: {
                min: bounds.min.clone().sub(origin).toArray(),
                max: bounds.max.clone().sub(origin).toArray(),
            },
            partBoundsMetres: partBounds.map(({ material, box }) => ({
                material,
                min: box.min.clone().sub(origin).toArray(),
                max: box.max.clone().sub(origin).toArray(),
            })),
            minimumTriangles,
        };
    }

    private static sweepsOf(shape: KitShape): KitSweep[] {
        switch (shape.shape) {
            case "box": {
                const [width, height, depth] = shape.size;
                return [
                    {
                        sweep: "extrude",
                        profile: [
                            [-width / 2, 0],
                            [width / 2, 0],
                            [width / 2, height],
                            [-width / 2, height],
                        ],
                        depth,
                        sag: shape.sag ?? null,
                    },
                ];
            }
            case "cylinder":
                return [
                    {
                        sweep: "lathe",
                        profile: [
                            [0, 0],
                            [shape.radius, 0],
                            [shape.radius, shape.height],
                            [0, shape.height],
                        ],
                        sides: shape.sides,
                        sag: null,
                    },
                ];
            case "extrude":
                return [
                    { sweep: "extrude", profile: shape.profile, depth: shape.depth, sag: null },
                ];
            case "lathe":
                if (shape.flare) return KitKind.flaredLathe(shape, shape.flare);
                if (shape.courses) throw new Error("tile courses on a lathe need a flare");
                return [{ sweep: "lathe", profile: shape.profile, sides: shape.sides, sag: null }];
            case "sweep":
                return KitKind.sweptSurface(shape);
            case "card":
                return [{ sweep: "card", size: shape.size, sag: null }];
            case "cut":
                return [KitKind.resolveCut(shape)];
        }
    }

    private static resolveCut(shape: Extract<KitShape, { shape: "cut" }>): KitSweep {
        const { size, ...plan } = shape;
        return {
            sweep: "cut",
            source: AssetKindDefinition.fromGameAssets(plan.source),
            object: plan.object,
            sourceScale: plan.sourceScale ?? 1,
            sourceTiltDegrees: plan.sourceTiltDegrees ?? 0,
            sourceYawDegrees: plan.sourceYawDegrees ?? 0,
            bendDegrees: plan.bendDegrees ?? 0,
            alongMetres: plan.alongMetres ?? null,
            frontMetres: plan.frontMetres ?? null,
            depthMetres: plan.depthMetres ?? null,
            bottomMetres: plan.bottomMetres ?? null,
            topMetres: plan.topMetres ?? null,
            leanSide: plan.leanSide ?? CUT_LEAN.side,
            leanBack: plan.leanBack ?? CUT_LEAN.back,
            leanBottom: plan.leanBottom ?? CUT_LEAN.bottom,
            leanTop: plan.leanTop ?? CUT_LEAN.top,
            triangles: plan.triangles,
            sizeMetres: size,
            minimumShellMetres: VALIDATION_LIMITS.cutShellMetres,
            sag: null,
        };
    }

    private static sweptSurface(shape: Extract<KitShape, { shape: "sweep" }>): KitSweep[] {
        const closed = shape.closed ?? false;
        if (shape.courses && closed)
            throw new Error("tile courses follow an open sweep; a hip roof is a flared lathe");
        const frames = KitKind.pathFrames(shape.path, closed);
        const point = new Vector3();
        const vertical = new Vector3();
        const surface: KitSweep = {
            sweep: "loft",
            rings: frames.map((frame) =>
                shape.profile.map(([across, up]) =>
                    point
                        .copy(frame.point)
                        .addScaledVector(frame.side, across * frame.miter)
                        .add(vertical.set(0, up, 0))
                        .toArray()
                )
            ),
            closed,
            sag: null,
        };
        return shape.courses
            ? [surface, ...KitKind.tileCourses(shape.profile, shape.courses, frames)]
            : [surface];
    }

    private static pathFrames(path: readonly Vector3Tuple[], closed: boolean): IPathFrame[] {
        if (path.length < 2) throw new Error("a sweep path needs 2 or more points");
        const points = path.map((point) => new Vector3(...point));
        const last = points.length - 1;
        const flat = (from: Vector3, to: Vector3): Vector3 => {
            const direction = to.clone().sub(from).setY(0);
            if (direction.lengthSq() === 0)
                throw new Error("a sweep path needs a horizontal step between points");
            return direction.normalize();
        };
        const sideOf = (direction: Vector3): Vector3 =>
            direction.clone().cross(UP_AXIS).normalize();
        const segments: Vector3[] = [];
        for (let index = 0; index < last; index += 1)
            segments.push(flat(points[index], points[index + 1]));
        if (closed) segments.push(flat(points[last], points[0]));

        const frames = points.map((point, index) => {
            const incoming =
                index > 0 ? segments[index - 1] : closed ? segments[last] : segments[0];
            const outgoing = segments[index] ?? incoming;
            const tangent = incoming.clone().add(outgoing).normalize();
            const side = sideOf(tangent);
            const miter = 1 / Math.max(side.dot(sideOf(incoming)), MINIMUM_MITER);
            return { point, side, miter };
        });
        if (!closed) return frames;
        const centre = points
            .reduce((sum, point) => sum.add(point), new Vector3())
            .divideScalar(points.length);
        const outward = frames.reduce(
            (sum, frame) => sum + frame.side.dot(frame.point.clone().sub(centre)),
            0
        );
        if (outward < 0) for (const frame of frames) frame.side.negate();
        return frames;
    }

    private static tileCourses(
        profile: readonly Vector2Tuple[],
        courses: IKitCourses,
        frames: readonly IPathFrame[]
    ): KitSweep[] {
        const surface = KitKind.courseSurface(profile, courses);
        const offsets = roundProfile(courses.radiusMetres, courses.sides);
        const lengths = new Float64Array(frames.length - 1);
        let pathLength = 0;
        for (let index = 0; index < lengths.length; index += 1) {
            const from = frames[index].point;
            const to = frames[index + 1].point;
            const dx = to.x - from.x;
            const dz = to.z - from.z;
            const length = Math.sqrt(dx * dx + dz * dz);
            lengths[index] = length;
            pathLength += length;
        }
        const count = Math.floor(pathLength / courses.spacingMetres);
        let segment = 0;
        let walked = 0;
        return Array.from({ length: count }, (_, course) => {
            const along = (course + 0.5) * (pathLength / count);
            while (segment < lengths.length - 1 && walked + lengths[segment] < along)
                walked += lengths[segment++];
            const from = frames[segment];
            const to = frames[segment + 1];
            const point = from.point.clone().lerp(to.point, (along - walked) / lengths[segment]);
            const tangent = to.point.clone().sub(from.point).setY(0).normalize();
            return KitKind.courseTube(
                surface.map(([across, up]) =>
                    point
                        .clone()
                        .addScaledVector(from.side, across)
                        .add(new Vector3(0, up, 0))
                ),
                tangent,
                courses,
                offsets
            );
        });
    }

    private static flaredLathe(
        shape: Extract<KitShape, { shape: "lathe" }>,
        flare: IKitFlare
    ): KitSweep[] {
        const { sides } = shape;
        const outermost = Math.max(...shape.profile.map(([radius]) => radius));
        const directions = Array.from({ length: sides + 1 }, (_, index): Vector2Tuple => {
            const angle = (2 * Math.PI * index) / sides;
            return [Math.cos(angle), Math.sin(angle)];
        });
        const corner = (index: number, radius: number): Vector3 => {
            const [cosine, sine] = directions[index];
            return new Vector3(radius * cosine, 0, radius * sine);
        };
        const edgePoint = (
            edge: number,
            along: number,
            radius: number,
            height: number
        ): Vector3 => {
            const point = corner(edge, radius).lerp(corner(edge + 1, radius), along);
            const fromMiddle = Math.abs(2 * along - 1);
            return point.setY(
                height + flare.liftMetres * ((fromMiddle * radius) / outermost) ** flare.power
            );
        };
        const rings = shape.profile
            .filter(([radius]) => radius > 0)
            .map(([radius, height]) =>
                Array.from({ length: sides * flare.segmentsPerSide }, (_, step) =>
                    edgePoint(
                        Math.floor(step / flare.segmentsPerSide),
                        (step % flare.segmentsPerSide) / flare.segmentsPerSide,
                        radius,
                        height
                    ).toArray()
                )
            );
        const roof: KitSweep = { sweep: "loft", rings, closed: false, sag: null };
        if (!shape.courses) return [roof];
        const { courses } = shape;
        const surface = KitKind.courseSurface(shape.profile, courses);
        const offsets = roundProfile(courses.radiusMetres, courses.sides);
        const eaveHalf = corner(0, outermost).distanceTo(corner(1, outermost)) / 2;
        const perEdge = Math.floor((2 * eaveHalf) / courses.spacingMetres);
        const courseProfile = surface.map(([radius, height]) => ({
            radius,
            height,
            half: (eaveHalf * radius) / outermost,
        }));
        const tiles: KitSweep[] = [];
        for (let edge = 0; edge < sides; edge++) {
            const tangent = corner(edge + 1, 1)
                .sub(corner(edge, 1))
                .normalize();
            for (let course = 0; course < perEdge; course++) {
                const offset = (course + 0.5) * ((2 * eaveHalf) / perEdge) - eaveHalf;
                const line = courseProfile
                    .filter(({ half }) => Math.abs(offset) <= half)
                    .map(({ radius, height, half }) =>
                        edgePoint(edge, (offset + half) / (2 * half), radius, height)
                    );
                if (line.length >= 2)
                    tiles.push(KitKind.courseTube(line, tangent, courses, offsets));
            }
        }
        return [roof, ...tiles];
    }

    private static courseSurface(
        profile: readonly Vector2Tuple[],
        courses: IKitCourses
    ): Vector2Tuple[] {
        const [first, last] = courses.surface;
        const surface = profile.slice(first, last + 1);
        if (!(
            surface.length >= MINIMUM_LINE_POINTS &&
            courses.spacingMetres > 0 &&
            courses.radiusMetres > 0 &&
            courses.sides >= MINIMUM_POLYGON_CORNERS
        ))
            throw new Error(
                `courses need ${MINIMUM_LINE_POINTS} surface points, ${MINIMUM_POLYGON_CORNERS} sides and a positive spacing and radius`
            );
        return surface;
    }

    private static courseTube(
        line: readonly Vector3[],
        tangent: Vector3,
        courses: IKitCourses,
        offsets: readonly Vector2Tuple[]
    ): KitSweep {
        const point = new Vector3();
        return {
            sweep: "loft",
            rings: line.map((centre, index) => {
                const direction = (line[index + 1] ?? centre)
                    .clone()
                    .sub(line[index - 1] ?? centre)
                    .normalize();
                const lift = direction.clone().cross(tangent).normalize();
                if (lift.y < 0) lift.negate();
                const middle = centre
                    .clone()
                    .addScaledVector(lift, courses.radiusMetres * COURSE_SINK);
                return offsets.map(([across, up]) =>
                    point
                        .copy(middle)
                        .addScaledVector(tangent, across)
                        .addScaledVector(lift, up)
                        .toArray()
                );
            }),
            closed: false,
            sag: null,
        };
    }

    private static sweepPoints(sweep: KitSweep): Vector3[] {
        if (sweep.sweep === "extrude") {
            const corners = sweep.profile.flatMap(([x, y]) => [
                new Vector3(x, y, sweep.depth / 2),
                new Vector3(x, y, -sweep.depth / 2),
            ]);
            const { sag } = sweep;
            if (!sag) return corners;
            let minY = Infinity;
            let maxY = -Infinity;
            for (const [, y] of sweep.profile) {
                minY = Math.min(minY, y);
                maxY = Math.max(maxY, y);
            }
            const middleY = (minY + maxY) / 2;
            return [
                ...corners,
                ...sweep.profile.map(([x]) => new Vector3(x + sag.metres, middleY, 0)),
            ];
        }
        if (sweep.sweep === "loft") {
            const points: Vector3[] = [];
            for (const ring of sweep.rings)
                for (const point of ring) points.push(new Vector3(...point));
            return points;
        }
        if (sweep.sweep === "cut") {
            const [width, height, depth] = sweep.sizeMetres;
            return [-1, 1].flatMap((across) =>
                [0, height].flatMap((up) =>
                    [-1, 1].map(
                        (outward) => new Vector3((across * width) / 2, up, (outward * depth) / 2)
                    )
                )
            );
        }
        if (sweep.sweep === "card") {
            const [width, height] = sweep.size;
            return [
                new Vector3(-width / 2, 0, 0),
                new Vector3(width / 2, 0, 0),
                new Vector3(width / 2, height, 0),
                new Vector3(-width / 2, height, 0),
            ];
        }
        const directions = roundProfile(1, sweep.sides);
        const points: Vector3[] = [];
        for (const [radius, y] of sweep.profile)
            for (const [cos, sin] of directions)
                points.push(new Vector3(radius * cos, y, radius * sin));
        return points;
    }

    private static sweepTriangles(sweep: KitSweep): number {
        if (sweep.sweep === "extrude")
            return sweep.sag
                ? 4 * sweep.sag.segments ** 2 + 8 * sweep.sag.segments
                : 4 * sweep.profile.length - 4;
        if (sweep.sweep === "card") return 2;
        if (sweep.sweep === "cut") return sweep.triangles;
        if (sweep.sweep === "loft") {
            const sides = sweep.rings[0].length;
            const spans = sweep.closed ? sweep.rings.length : sweep.rings.length - 1;
            return 2 * spans * sides + (sweep.closed ? 0 : 2 * (sides - 2));
        }
        let triangles = 0;
        for (let index = 1; index < sweep.profile.length; index += 1) {
            triangles +=
                sweep.sides *
                (Number(sweep.profile[index][0] > 0) + Number(sweep.profile[index - 1][0] > 0));
        }
        return triangles;
    }

    private static repeatOffset(repeat: KitRepeat): (index: number) => Matrix4 {
        const offset = new Matrix4();
        if (repeat.mode === "ring") {
            const spin = new Vector3(...(repeat.axis ?? UP_AXIS.toArray())).normalize();
            const across = new Vector3(1, 0, 0).projectOnPlane(spin);
            const outward = (across.lengthSq() > 0 ? across : new Vector3(0, 0, 1)).normalize();
            const translation = new Matrix4().makeTranslation(
                outward.multiplyScalar(repeat.radius)
            );
            return (index) =>
                offset
                    .makeRotationAxis(spin, (2 * Math.PI * index) / repeat.count)
                    .multiply(translation);
        }
        if (repeat.mode === "grid") {
            const across = new Vector3(...repeat.step[0]);
            const along = new Vector3(...repeat.step[1]);
            const shift = new Vector3();
            const columns = repeat.count[0];
            return (index) =>
                offset.makeTranslation(
                    shift
                        .copy(across)
                        .multiplyScalar(index % columns)
                        .addScaledVector(along, Math.floor(index / columns))
                );
        }
        const step = new Vector3(...repeat.step);
        const shift = new Vector3();
        return (index) => offset.makeTranslation(shift.copy(step).multiplyScalar(index));
    }

    private static partTransforms(part: KitPart, nextRandom: RandomSource): Matrix4[] {
        const rotation = new Matrix4().makeRotationFromEuler(
            new Euler().setFromVector3(
                new Vector3(...(part.rotationDegrees ?? [0, 0, 0])).multiplyScalar(
                    MathUtils.DEG2RAD
                )
            )
        );
        const translation = new Matrix4().makeTranslation(new Vector3(...part.at));
        const placed = (offset: Matrix4): Matrix4 =>
            translation.clone().multiply(offset).multiply(rotation);
        const { repeat } = part;
        if (!repeat) return [placed(new Matrix4())];
        const counts = repeat.mode === "grid" ? repeat.count : [repeat.count];
        if (!counts.every((count) => Number.isInteger(count) && count >= 1))
            throw new Error(
                `repeat count ${counts.join(" x ")} must be whole numbers of at least 1`
            );
        const { jitter } = repeat;
        if (jitter && !jitter.scale.every((spread) => spread >= 0 && spread < 1))
            throw new Error(
                `jitter scale spreads ${jitter.scale.join(", ")} must be from 0 up to 1`
            );
        const offsetAt = KitKind.repeatOffset(repeat);
        const jitterTransform = new Matrix4();
        return Array.from(
            { length: counts.reduce((product, count) => product * count, 1) },
            (_, index) => {
                const offset = offsetAt(index);
                if (!jitter) return placed(offset);
                const yaw = randomOffset(nextRandom, jitter.yawDegrees) * MathUtils.DEG2RAD;
                const [spreadX, spreadY, spreadZ] = jitter.scale;
                const scaleX = 1 + randomOffset(nextRandom, spreadX);
                const scaleY = 1 + randomOffset(nextRandom, spreadY);
                const scaleZ = 1 + randomOffset(nextRandom, spreadZ);
                offset.multiply(jitterTransform.makeRotationY(yaw));
                offset.multiply(jitterTransform.makeScale(scaleX, scaleY, scaleZ));
                return placed(offset);
            }
        );
    }
}

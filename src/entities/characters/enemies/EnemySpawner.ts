import { Group, Vector3 } from "three";
import type { Vector3Tuple } from "three";
import {
    ARCHETYPES,
    LOOK_AROUND,
    ENCOUNTERS,
    ENEMY_PLACEMENT,
    SPAWNING,
    ENEMY_ARCHETYPES,
} from "@/constants/enemies";
import { ENEMY_NAMES, LORE_TEXT } from "@/constants/strings";
import { Enemy } from "@/entities/characters/enemies/Enemy";
import type { CombatCharacter } from "@/entities/characters/combatCharacter/CombatCharacter";
import type { ChapterResponse } from "@/responses/realm/RealmResponse";
import type { World as PhysicsWorld } from "@dimforge/rapier3d-compat";
import { isStandable, nearestStandable } from "@/systems/physics/RapierWorld";
import type { World } from "@/world/World";
import { campRegionsOf } from "@/world/ChapterGeometry";
import type { EnemyArchetype } from "@/types/combat";
import type { IChapterRegion, RegionCue } from "@/types/realm";
import { regionCuesOf } from "@/constants/realm";
import type { ILoreEntry } from "@/types/store";
import type { IWorldEntity, OccupantKind } from "@/types/world";
import {
    FULL_TURN,
    createSeededRandom,
    hashString,
    yawFromDirection,
    pointAtAngle,
    preferenceScore,
    randomOffset,
    firstFit,
    pickRandom,
    groupByKey,
    type RandomSource,
} from "@/lib/helpers";

type GroundPoint = readonly [x: number, z: number];

export interface ICampSite {
    regionId: string;
    centre: GroundPoint;
    spots: GroundPoint[];
    holdsPost: boolean;
}

interface IEnemyPlacementContext {
    groundHeightAt: (worldX: number, worldZ: number) => number;
    isEnemySpotOpen: (worldX: number, worldZ: number, occupant?: OccupantKind) => boolean;
}

export interface ISettleTarget {
    character: CombatCharacter;
    moved?: (center: Vector3Tuple) => void;
}

interface ICampRosterHooks {
    spawned(enemy: Enemy, lore: ILoreEntry): void;
    removed(enemy: Enemy): void;
}

interface IEnemyPlacement {
    id: string;
    archetype: EnemyArchetype;
    position: Vector3Tuple;
    facingYaw: number;
    holdsPost: boolean;
}

interface IRegionPlacementState {
    region: IChapterRegion;
    context: IEnemyPlacementContext;
    firstPlacement: number;
    dominant: EnemyArchetype;
    otherArchetypes: readonly EnemyArchetype[];
    nextRandom: RandomSource;
}

interface ICampMember {
    placement: IEnemyPlacement;
    enemy: Enemy;
}

export class CampRoster implements IWorldEntity {
    readonly sceneObject = new Group();

    private readonly members: ICampMember[];
    private readonly unsubscribe: () => void;

    constructor(
        private readonly world: World,
        placements: readonly IEnemyPlacement[],
        private readonly chapterIndex: number,
        private readonly player: CombatCharacter | null,
        private readonly hooks: ICampRosterHooks
    ) {
        this.members = placements.map((placement) => ({ placement, enemy: this.spawn(placement) }));
        this.unsubscribe = world.context.events.on("shrineRested", () => this.reviveFallen());
    }

    dispose(): void {
        this.unsubscribe();
    }

    targets(): ISettleTarget[] {
        return this.members.map((member) => ({
            character: member.enemy,
            moved: (center) => {
                member.placement.position = center;
            },
        }));
    }

    private reviveFallen(): void {
        for (const member of this.members) {
            if (!member.enemy.isDead) continue;

            this.hooks.removed(member.enemy);
            this.world.removeEntity(member.enemy);
            member.enemy = this.spawn(member.placement);
        }
    }

    private spawn(placement: IEnemyPlacement): Enemy {
        const baseArchetype = ARCHETYPES[placement.archetype];
        const archetype = placement.holdsPost
            ? { ...baseArchetype, wanderRadius: 0, look: LOOK_AROUND.holding }
            : baseArchetype;

        const enemy = new Enemy({
            id: placement.id,
            archetype,
            context: this.world.context,
            spawnPosition: placement.position,
            spawnYaw: placement.facingYaw,
            player: this.player,
            wakeZone: null,
        });

        this.world.addEntity(enemy);
        this.hooks.spawned(enemy, this.loreFor(placement.archetype));
        return enemy;
    }

    private loreFor(archetype: EnemyArchetype): ILoreEntry {
        return {
            id: `enemy:${archetype}`,
            kind: "enemy",
            chapterIndex: this.chapterIndex,
            title: ENEMY_NAMES[archetype],
            lines: LORE_TEXT.enemies[archetype],
        };
    }
}

export class SpawnSettler implements IWorldEntity {
    readonly sceneObject = new Group();
    private isPending = true;

    constructor(
        private readonly physicsWorld: PhysicsWorld,
        private readonly targets: () => readonly ISettleTarget[]
    ) {}

    afterPhysicsStep(): void {
        if (!this.isPending) return;
        this.isPending = false;
        for (const { character, moved } of this.targets()) {
            const body = { radius: character.bodyRadius, height: character.standingHeight };
            const feet = {
                x: character.position.x,
                y: character.feetElevation,
                z: character.position.z,
            };
            if (isStandable(this.physicsWorld, feet, body)) continue;

            const spot = nearestStandable(this.physicsWorld, feet, body);
            if (!spot) continue;

            const center: Vector3Tuple = [
                spot[0],
                standingSpawnHeight(spot[1], body.height),
                spot[2],
            ];
            character.placeAt(new Vector3(...center), character.yaw);
            moved?.(center);
        }
    }

    dispose(): void {}
}

export function standingSpawnHeight(groundHeight: number, bodyHeight: number): number {
    return groundHeight + bodyHeight / 2 + SPAWNING.spawnClearanceBuffer;
}

export function placeCamps(
    chapter: ChapterResponse,
    camps: readonly ICampSite[],
    context: IEnemyPlacementContext
): IEnemyPlacement[] {
    let deepestRoute = 0;
    for (const region of chapter.regions) deepestRoute = Math.max(deepestRoute, region.routeIndex);
    const campsByRegion = groupByKey(camps, (camp) => camp.regionId);
    const placements: IEnemyPlacement[] = [];

    for (const region of campRegionsOf(chapter)) {
        placeRegionCamps(
            placements,
            region,
            campsByRegion.get(region.regionId) ?? [],
            context,
            deepestRoute
        );
    }

    return placements;
}

function placeRegionCamps(
    placements: IEnemyPlacement[],
    region: IChapterRegion,
    camps: readonly ICampSite[],
    context: IEnemyPlacementContext,
    deepestRoute: number
): void {
    const cues = regionCuesOf(region, deepestRoute);
    const dominant = dominantArchetypeFor(cues);
    const state: IRegionPlacementState = {
        region,
        context,
        firstPlacement: placements.length,
        dominant,
        otherArchetypes: ENEMY_ARCHETYPES.filter((archetype) => archetype !== dominant),
        nextRandom: createSeededRandom(hashString(region.regionId)),
    };

    const campCentres: GroundPoint[] = [];
    const postsFirst = prioritizePosts(camps);
    const campSizes = allocateCampSizes(postsFirst, region.enemyCount);
    let remaining = region.enemyCount;

    for (let index = 0; index < postsFirst.length; index += 1) {
        const size = campSizes[index];
        if (size === 0) continue;

        const camp = postsFirst[index];
        campCentres.push(camp.centre);
        remaining -= appendCamp(placements, state, camp.centre, size, camp.spots, camp.holdsPost);
    }

    while (remaining > 0) {
        const centre = findCampCentre(state, campCentres);
        if (!centre) break;

        campCentres.push(centre);
        const size = nextCampSize(state.nextRandom, remaining);
        remaining -= appendCamp(placements, state, centre, size, [centre], false);
    }
}

function prioritizePosts(camps: readonly ICampSite[]): ICampSite[] {
    const ordered: ICampSite[] = [];
    for (const camp of camps) {
        if (camp.holdsPost) ordered.push(camp);
    }
    for (const camp of camps) {
        if (!camp.holdsPost) ordered.push(camp);
    }
    return ordered;
}

function allocateCampSizes(camps: readonly ICampSite[], enemyCount: number): number[] {
    const sizes = new Array<number>(camps.length).fill(0);
    let unassigned = enemyCount;

    for (let index = 0; index < camps.length && unassigned !== 0; index += 1) {
        const size = Math.min(unassigned, camps[index].spots.length);
        sizes[index] = size;
        unassigned -= size;
    }

    for (let index = 0; index < sizes.length && unassigned > 0; index += 1) {
        const available = Math.max(0, ENEMY_PLACEMENT.largestCamp - sizes[index]);
        const extra = Math.min(unassigned, available);
        sizes[index] += extra;
        unassigned -= extra;
    }

    return sizes;
}

function dominantArchetypeFor(cues: Record<RegionCue, number>): EnemyArchetype {
    let best: EnemyArchetype = ENEMY_ARCHETYPES[0];
    let bestScore = Number.NEGATIVE_INFINITY;

    for (const archetype of ENEMY_ARCHETYPES) {
        const score = preferenceScore(ENCOUNTERS.campPreferences[archetype], (cue) => cues[cue]);
        if (score <= bestScore) continue;

        best = archetype;
        bestScore = score;
    }

    return best;
}

function nextCampSize(nextRandom: RandomSource, remaining: number): number {
    if (remaining < ENEMY_PLACEMENT.smallestCamp) return remaining;
    if (nextRandom() >= ENEMY_PLACEMENT.campProbability) return 1;

    const largest = Math.min(ENEMY_PLACEMENT.largestCamp, remaining);
    const span = largest - ENEMY_PLACEMENT.smallestCamp + 1;
    return ENEMY_PLACEMENT.smallestCamp + Math.floor(nextRandom() * span);
}

function findCampCentre(
    state: IRegionPlacementState,
    takenCentres: readonly GroundPoint[]
): GroundPoint | null {
    const { region, nextRandom } = state;
    const [centreX, centreZ] = region.mapPosition;
    const [width, depth] = region.floorSize;
    const { regionEdgeMargin, minimumCampSpacing } = ENEMY_PLACEMENT;
    const halfWidth = Math.max(width / 2 - regionEdgeMargin, 0);
    const halfDepth = Math.max(depth / 2 - regionEdgeMargin, 0);
    const minimumCampSpacingSquared = minimumCampSpacing * minimumCampSpacing;

    return firstFit(ENEMY_PLACEMENT.samplingAttempts, (): GroundPoint | null => {
        const x = centreX + randomOffset(nextRandom, halfWidth);
        const z = centreZ + randomOffset(nextRandom, halfDepth);

        if (isCrowded(takenCentres, x, z, minimumCampSpacingSquared)) return null;
        if (!state.context.isEnemySpotOpen(x, z)) return null;
        return [x, z];
    });
}

function isCrowded(
    points: readonly GroundPoint[],
    x: number,
    z: number,
    minimumSpacingSquared: number
): boolean {
    for (const [pointX, pointZ] of points) {
        const dx = x - pointX;
        const dz = z - pointZ;
        if (dx * dx + dz * dz < minimumSpacingSquared) return true;
    }

    return false;
}

function appendCamp(
    placements: IEnemyPlacement[],
    state: IRegionPlacementState,
    centre: GroundPoint,
    size: number,
    spots: readonly GroundPoint[],
    holdsPost: boolean
): number {
    const { context, dominant, otherArchetypes, nextRandom } = state;
    const members = holdsPost ? spots : spreadCampMembers(state, centre, size, spots);
    const memberCount = holdsPost ? Math.min(size, spots.length) : members.length;
    const commonFacingTarget = holdsPost ? centre : campFacingTarget(state.region, members);
    const regionId = state.region.regionId;

    for (let index = 0; index < memberCount; index += 1) {
        const [x, z] = members[index];
        const archetype = pickArchetype(dominant, otherArchetypes, nextRandom);
        const spawnY = standingSpawnHeight(
            context.groundHeightAt(x, z),
            ARCHETYPES[archetype].height
        );

        const targetX = holdsPost ? 2 * x - centre[0] : commonFacingTarget[0];
        const targetZ = holdsPost ? 2 * z - centre[1] : commonFacingTarget[1];

        placements.push({
            id: `${regionId}-enemy-${placements.length - state.firstPlacement + 1}`,
            archetype,
            position: [x, spawnY, z],
            facingYaw: facingYawTowards(targetX - x, targetZ - z, nextRandom),
            holdsPost,
        });
    }

    return memberCount;
}

function spreadCampMembers(
    state: IRegionPlacementState,
    centre: GroundPoint,
    size: number,
    spots: readonly GroundPoint[]
): GroundPoint[] {
    const { nextRandom } = state;
    const members: GroundPoint[] = [];
    const { minimumMemberSpacing, campRadius, samplingAttempts } = ENEMY_PLACEMENT;
    const minimumMemberSpacingSquared = minimumMemberSpacing * minimumMemberSpacing;
    const radiusSpan = campRadius - minimumMemberSpacing;

    for (const spot of spots) {
        if (members.length >= size) break;
        const [x, z] = spot;
        if (
            !isCrowded(members, x, z, minimumMemberSpacingSquared) &&
            state.context.isEnemySpotOpen(x, z, "campSpot")
        ) {
            members.push(spot);
        }
    }

    for (let member = members.length; member < size; member += 1) {
        const spot = firstFit(samplingAttempts, () => {
            const angle = nextRandom() * FULL_TURN;
            const radius = minimumMemberSpacing + nextRandom() * radiusSpan;
            const point = pointAtAngle(centre[0], centre[1], angle, radius);

            if (isCrowded(members, point[0], point[1], minimumMemberSpacingSquared)) return null;
            if (!state.context.isEnemySpotOpen(point[0], point[1])) return null;
            return point;
        });
        if (spot) members.push(spot);
    }

    return members;
}

function campFacingTarget(region: IChapterRegion, members: readonly GroundPoint[]): GroundPoint {
    if (members.length <= 1) return [region.mapPosition[0], region.mapPosition[1]];

    let sumX = 0;
    let sumZ = 0;
    for (const [x, z] of members) {
        sumX += x;
        sumZ += z;
    }

    return [sumX / members.length, sumZ / members.length];
}

function facingYawTowards(dx: number, dz: number, nextRandom: RandomSource): number {
    const jitter = randomOffset(nextRandom, ENEMY_PLACEMENT.facingJitter);

    if (dx === 0 && dz === 0) return nextRandom() * FULL_TURN;
    return yawFromDirection(dx, dz) + jitter;
}

function pickArchetype(
    dominant: EnemyArchetype,
    otherArchetypes: readonly EnemyArchetype[],
    nextRandom: RandomSource
): EnemyArchetype {
    if (nextRandom() < ENEMY_PLACEMENT.dominantArchetypeShare) return dominant;
    return pickRandom(otherArchetypes, nextRandom);
}

import { Vector3, type Vector2Tuple, type Vector3Tuple } from "three";
import { ARCHETYPES } from "@/constants/enemies";
import { LORE_TEXT } from "@/constants/strings";
import type { CombatCharacter } from "@/entities/characters/combatCharacter/CombatCharacter";
import { Enemy } from "@/entities/characters/enemies/Enemy";
import { standingSpawnHeight } from "@/entities/characters/enemies/EnemySpawner";
import { yawFromDirection } from "@/lib/helpers";
import type { IBoss } from "@/types/combat";
import type { IChapterBoss } from "@/types/realm";
import type { IArena } from "@/types/scenes";
import type { ILoreEntry } from "@/types/store";
import type { World } from "@/world/World";

const bossArchetype = ARCHETYPES.boss;

const BASE_BOSS_HEALTH = 150;
const HEALTH_PER_APPEARANCE = 40;
const FRENZY_COMMIT_GAP_VARIATION_THRESHOLD = 0.5;
const FRENZY_BELOW_HEALTH = 0.5;
const FRENZY_COOLDOWN_SCALE = 0.5;

export interface IBossArena {
    bossPosition: Vector3;
    bossYaw: number;
    wakeRadius: number;
    gatePosition: Vector3Tuple;
}

function buildBossFromChapter(
    { contributorLogin, chapterAppearanceCount, commitGapVariation }: IChapterBoss,
    chapterIndex: number
): IBoss {
    const unlocksFrenzy = commitGapVariation > FRENZY_COMMIT_GAP_VARIATION_THRESHOLD;
    const maxHealth = BASE_BOSS_HEALTH + chapterAppearanceCount * HEALTH_PER_APPEARANCE;

    return {
        id: `${contributorLogin}-chapter-${chapterIndex}`,
        archetype: {
            ...bossArchetype,
            label: contributorLogin,
            vitals: {
                ...bossArchetype.vitals,
                maxHealth,
            },
            tactics: unlocksFrenzy
                ? {
                      ...bossArchetype.tactics,
                      frenzyBelowHealth: FRENZY_BELOW_HEALTH,
                      frenzyCooldownScale: FRENZY_COOLDOWN_SCALE,
                  }
                : bossArchetype.tactics,
        },
    };
}

export function layOutBossArena(
    { centerX, centerZ, radius, towardEntrance, gateX, gateZ }: IArena,
    [bossX, bossZ]: Vector2Tuple,
    [offsetX, , offsetZ]: Vector3Tuple,
    groundHeightAt: (worldX: number, worldZ: number) => number
): IBossArena {
    const worldGateX = gateX + offsetX;
    const worldGateZ = gateZ + offsetZ;
    const distanceFromCenter = Math.hypot(bossX - centerX, bossZ - centerZ);

    return {
        bossPosition: new Vector3(bossX + offsetX, 0, bossZ + offsetZ),
        bossYaw: yawFromDirection(...towardEntrance),
        wakeRadius: radius - distanceFromCenter,
        gatePosition: [worldGateX, groundHeightAt(worldGateX, worldGateZ), worldGateZ],
    };
}

export function spawnBoss(
    world: World,
    bossData: IChapterBoss,
    chapterIndex: number,
    { bossPosition: { x, z }, bossYaw, wakeRadius }: IBossArena,
    groundHeightAt: (worldX: number, worldZ: number) => number,
    player: CombatCharacter | null
): Enemy {
    const { id, archetype } = buildBossFromChapter(bossData, chapterIndex);
    const spawnPosition: Vector3Tuple = [
        x,
        standingSpawnHeight(groundHeightAt(x, z), archetype.height),
        z,
    ];

    const enemy = new Enemy({
        id,
        archetype,
        context: world.context,
        spawnPosition,
        spawnYaw: bossYaw,
        player,
        wakeZone: { center: spawnPosition, radius: wakeRadius },
    });

    world.addEntity(enemy);
    return enemy;
}

export function bossLoreOf(
    { contributorLogin, commitShare, chapterAppearanceCount }: IChapterBoss,
    chapterIndex: number
): ILoreEntry {
    return {
        id: `boss:${chapterIndex}:${contributorLogin}`,
        kind: "boss",
        chapterIndex,
        title: LORE_TEXT.bossTitle(contributorLogin),
        lines: LORE_TEXT.bossLines(Math.round(commitShare * 100), chapterAppearanceCount),
    };
}

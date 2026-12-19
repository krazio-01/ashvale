import { WEAPONS } from "@/constants/combat";
import { CHAPTER_DESIGN } from "@/constants/realm";
import type { IEraSignals } from "@/types/realm";
import type { ChapterResponse } from "@/responses/realm/RealmResponse";
import type {
    IEraFit,
    ISeasonProfile,
    SeasonId,
    IThemeGroundCover,
    IThemeConfig,
} from "@/types/themes";
import { BIOME_THEMES, type ThemeId } from "@/themes/Biomes";
import { SEASON_ORDER } from "@/themes/Seasons";
import { keysOf, shareOfIndex } from "@/lib/helpers";
import { shiftColorPerceptual } from "@/lib/color";
import { seasonFor, seasonalEnvironment } from "@/themes/Environment";

const WEAPON_MODEL_PATHS = Object.values(WEAPONS).map((weapon) => weapon.modelPath);

export interface IChapterLook {
    themeId: ThemeId;
    seasonId: SeasonId;
}

export function pickChapterLooks(chapters: readonly ChapterResponse[]): IChapterLook[] {
    const themeIds = keysOf(BIOME_THEMES);
    const seasonOffset = chapters[0]?.seed ?? 0;
    const firstPinnedTheme = themeIds.find((id) => BIOME_THEMES[id].eraFit.pin === "first") ?? null;
    const lastPinnedTheme = themeIds.find((id) => BIOME_THEMES[id].eraFit.pin === "last") ?? null;
    const pinnedTheme = (index: number) =>
        index === 0 ? firstPinnedTheme : index === chapters.length - 1 ? lastPinnedTheme : null;
    const maxUses = Math.ceil(chapters.length / themeIds.length);
    const uses = new Map<ThemeId, number>();
    const countUse = (id: ThemeId) => uses.set(id, (uses.get(id) ?? 0) + 1);
    if (chapters.length > 0)
        for (const index of new Set([0, chapters.length - 1])) {
            const pinned = pinnedTheme(index);
            if (pinned !== null) countUse(pinned);
        }
    let previousThemeId: ThemeId | null = null;

    return chapters.map((chapter, index) => {
        const pinned = pinnedTheme(index);
        let themeId = pinned;
        if (themeId === null) {
            const nextPin = pinnedTheme(index + 1);
            const neighbours = themeIds.filter((id) => id !== previousThemeId && id !== nextPin);
            const unspent = neighbours.filter((id) => (uses.get(id) ?? 0) < maxUses);
            themeId = pickBestFitTheme(
                unspent.length ? unspent : neighbours,
                chapter.eraSignals,
                uses
            );
        }
        if (pinned === null) countUse(themeId);
        previousThemeId = themeId;

        const progress = shareOfIndex(index, chapters.length);
        const seasonStep = Math.min(
            Math.floor(progress * SEASON_ORDER.length),
            SEASON_ORDER.length - 1
        );

        return {
            themeId,
            seasonId: SEASON_ORDER[(seasonStep + seasonOffset) % SEASON_ORDER.length],
        };
    });
}

export function resolveTheme({ themeId, seasonId }: IChapterLook): IThemeConfig {
    const biomeTheme = BIOME_THEMES[themeId];
    const season = seasonFor(biomeTheme.environment, seasonId);
    return {
        ...biomeTheme,
        environment: seasonalEnvironment(biomeTheme.environment, season),
        groundCover: biomeTheme.environment.seasonTargets.includes("ground")
            ? seasonalGroundCover(biomeTheme.groundCover, season)
            : biomeTheme.groundCover,
        extraPreloadModelPaths: WEAPON_MODEL_PATHS,
    };
}

function pickBestFitTheme(
    candidates: ThemeId[],
    eraSignals: IEraSignals,
    uses: ReadonlyMap<ThemeId, number>
): ThemeId {
    let best = candidates[0];
    let bestScore = scoreEraFit(BIOME_THEMES[best].eraFit, eraSignals);
    for (let index = 1; index < candidates.length; index++) {
        const candidate = candidates[index];
        const score = scoreEraFit(BIOME_THEMES[candidate].eraFit, eraSignals);
        if (
            score > bestScore ||
            (score === bestScore && (uses.get(candidate) ?? 0) < (uses.get(best) ?? 0))
        ) {
            best = candidate;
            bestScore = score;
        }
    }
    return best;
}

function scoreEraFit({ weights }: IEraFit, eraSignals: IEraSignals): number {
    let score = 0;
    let weightTotal = 0;

    for (const signal of keysOf(weights)) {
        const weight = weights[signal] ?? 0;
        score += weight * (eraSignals[signal] - CHAPTER_DESIGN.eraSignalNeutral);
        weightTotal += Math.abs(weight);
    }

    return weightTotal === 0 ? 0 : score / weightTotal;
}

function seasonalGroundCover(
    groundCover: IThemeGroundCover,
    { bloom }: ISeasonProfile
): IThemeGroundCover {
    const { flowers } = groundCover;

    return {
        ...groundCover,
        flowers: {
            ...flowers,
            palette: [
                shiftColorPerceptual(flowers.palette[0], bloom.colorShift),
                shiftColorPerceptual(flowers.palette[1], bloom.colorShift),
                shiftColorPerceptual(flowers.palette[2], bloom.colorShift),
            ],
            coverage: flowers.coverage * bloom.coverageScale,
        },
    };
}

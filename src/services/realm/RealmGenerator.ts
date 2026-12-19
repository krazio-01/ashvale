import "server-only";
import {
    CHAPTER_DESIGN,
    CHAPTER_TIERS_BY_COMMIT_COUNT,
    CHAPTER_TIERS_BY_DIRECTORY_COUNT,
    LORE_DESIGN,
    NEWEST_COMMIT_POSITION,
    ROOT_REGION,
    SMALL_REPOSITORY_FILE_LIMIT,
} from "@/constants/realm";
import type {
    IChapterTier,
    IChapterBoss,
    IChapterRegion,
    IEraCommitSample,
    IEraSignals,
    IGithubCommit,
    IGithubContributor,
    IGithubTree,
    IRealmChapter,
    IRepoReference,
    IResolvedRealm,
} from "@/types/realm";
import { CHAPTER_TEXT, ERRORS, HttpStatus, LOG_MESSAGES } from "@/constants/strings";
import { HttpError } from "@/lib/ResponseWrapper";
import { clamp, hashString, shareOfIndex } from "@/lib/helpers";
import {
    fetchCommitAtPosition,
    fetchCommitSampleBetweenDates,
    fetchRepository,
    fetchTotalCommitCount,
    fetchTreeAtCommit,
    isCommitDescendedFrom,
} from "@/services/github/GithubService";
import { planChapterWorld } from "@/services/realm/worldPlanner/WorldPlanner";

const MILLISECONDS_PER_DAY = 86_400_000;

type ChapterPosition = "founding" | "middle" | "present";

interface IRepositoryTarget extends IRepoReference {
    ref: string;
}

interface IRealmContext {
    target: IRepositoryTarget;
    repositoryFullName: string;
    chapterCount: number;
    totalCommitCount: number;
    repositoryDays: number;
    headCommitTree: IGithubTree;
    generationSeed: number;
}

interface IChapterBoundary {
    commit: IGithubCommit;
    position: number;
}

interface IChapterSpan {
    startCommit: IGithubCommit;
    endCommit: IGithubCommit;
    commitCount: number;
}

interface IChapterEra {
    chapterIndex: number;
    chapterPosition: ChapterPosition;
    span: IChapterSpan;
    tree: IGithubTree;
    sample: IEraCommitSample;
}

interface IChapterHistory {
    chapterSpans: IChapterSpan[];
    totalCommitCount: number;
    headCommitTree: IGithubTree;
    repositoryDays: number;
}

interface IHistoryEndpoints {
    totalCommitCount: number;
    foundingCommit: IGithubCommit;
}

interface IInterludeFacts {
    repositoryFullName: string;
    chapterPosition: ChapterPosition;
    span: IChapterSpan;
    repositoryFileCount: number;
    bossRegionId: string;
    boss: IChapterBoss | null;
}

export async function generateRealm(
    repositoryOwner: string,
    repositoryName: string,
    headCommit: IGithubCommit
): Promise<IResolvedRealm> {
    const target: IRepositoryTarget = {
        owner: repositoryOwner,
        name: repositoryName,
        ref: headCommit.sha,
    };
    const [repository, history] = await Promise.all([
        fetchRepository(repositoryOwner, repositoryName),
        resolveChapterHistory(target, headCommit),
    ]);
    const { chapterSpans, totalCommitCount, headCommitTree, repositoryDays } = history;
    const context: IRealmContext = {
        target,
        repositoryFullName: repository.fullName,
        chapterCount: chapterSpans.length,
        totalCommitCount,
        repositoryDays,
        headCommitTree,
        generationSeed: hashString(`${repositoryOwner}/${repositoryName}`),
    };

    const chapters = await buildChapters(context, chapterSpans);

    return {
        repositoryFullName: repository.fullName,
        starCount: repository.starCount,
        primaryLanguage: repository.primaryLanguage,
        totalCommitCount,
        generationSeed: context.generationSeed,
        headCommitSha: headCommit.sha,
        chapters: assignBossAppearanceCounts(chapters),
    };
}

async function resolveChapterHistory(
    target: IRepositoryTarget,
    headCommit: IGithubCommit
): Promise<IChapterHistory> {
    const [{ totalCommitCount, foundingCommit }, headCommitTree] = await Promise.all([
        fetchHistoryEndpoints(target, headCommit),
        fetchTreeAtCommit(target.owner, target.name, target.ref),
    ]);
    const chapterCount = resolveChapterCount(
        totalCommitCount,
        headCommitTree.directoryPaths.length
    );
    const boundaries = await resolveChapterBoundaries(
        target,
        foundingCommit,
        headCommit,
        totalCommitCount,
        chapterCount
    );

    return {
        chapterSpans: buildChapterSpans(boundaries),
        totalCommitCount,
        headCommitTree,
        repositoryDays: daysBetween(foundingCommit.committedAt, headCommit.committedAt),
    };
}

async function fetchHistoryEndpoints(
    target: IRepositoryTarget,
    headCommit: IGithubCommit
): Promise<IHistoryEndpoints> {
    const { owner, name, ref } = target;
    const totalCommitCount = await fetchTotalCommitCount(owner, name, ref);
    const foundingCommit =
        totalCommitCount === 1
            ? headCommit
            : await fetchCommitAtPosition(owner, name, totalCommitCount - 1, ref);

    return { totalCommitCount, foundingCommit };
}

async function resolveChapterBoundaries(
    target: IRepositoryTarget,
    foundingCommit: IGithubCommit,
    headCommit: IGithubCommit,
    totalCommitCount: number,
    chapterCount: number
): Promise<IChapterBoundary[]> {
    const commitsPerChapter = Math.floor(totalCommitCount / chapterCount);
    const foundingPosition = totalCommitCount - 1;

    const plannedPositions = [
        ...Array.from({ length: chapterCount }, (_, boundaryIndex) =>
            Math.max(NEWEST_COMMIT_POSITION, foundingPosition - boundaryIndex * commitsPerChapter)
        ),
        NEWEST_COMMIT_POSITION,
    ];

    return Promise.all(
        plannedPositions.map((plannedPosition, boundaryIndex) => {
            if (boundaryIndex === 0) return { commit: foundingCommit, position: plannedPosition };
            if (boundaryIndex === plannedPositions.length - 1)
                return { commit: headCommit, position: NEWEST_COMMIT_POSITION };
            return resolveBoundaryOnFoundingHistory(
                target,
                plannedPosition,
                foundingCommit.sha,
                plannedPositions[boundaryIndex + 1] + 1
            );
        })
    );
}

async function resolveBoundaryOnFoundingHistory(
    target: IRepositoryTarget,
    plannedPosition: number,
    foundingCommitSha: string,
    newestAllowedPosition: number
): Promise<IChapterBoundary> {
    for (let position = plannedPosition; position >= newestAllowedPosition; position--) {
        const commit = await fetchCommitAtPosition(target.owner, target.name, position, target.ref);

        const isOnFoundingHistory = await isCommitDescendedFrom(
            target.owner,
            target.name,
            foundingCommitSha,
            commit.sha
        );

        if (isOnFoundingHistory) return { commit, position };
    }

    throw new HttpError(
        ERRORS.foundingHistoryCommitMissing(plannedPosition, newestAllowedPosition),
        HttpStatus.BAD_GATEWAY
    );
}

function buildChapterSpans(boundaries: IChapterBoundary[]): IChapterSpan[] {
    const spans: IChapterSpan[] = [];
    for (let index = 1; index < boundaries.length; index += 1) {
        const start = boundaries[index - 1];
        const end = boundaries[index];
        spans.push({
            startCommit: start.commit,
            endCommit: end.commit,
            commitCount: start.position - end.position + (index === 1 ? 1 : 0),
        });
    }
    return spans;
}

async function buildChapters(
    context: IRealmContext,
    spans: IChapterSpan[]
): Promise<IRealmChapter[]> {
    const chapters: IRealmChapter[] = [];
    const readyEras: (IChapterEra | undefined)[] = new Array(spans.length);
    let previousEra: IChapterEra | undefined;

    await Promise.all(
        spans.map(async (span, chapterIndex) => {
            readyEras[chapterIndex] = await fetchChapterEra(context, chapterIndex, span);

            let era = readyEras[chapters.length];

            while (era) {
                readyEras[chapters.length] = undefined;
                chapters.push(buildChapter(context, era, previousEra, chapters.at(-1)));
                previousEra = era;
                era = readyEras[chapters.length];
            }
        })
    );

    return chapters;
}

async function fetchChapterEra(
    context: IRealmContext,
    chapterIndex: number,
    span: IChapterSpan
): Promise<IChapterEra> {
    const [tree, sample] = await Promise.all([
        resolveChapterTree(context, span),
        resolveChapterSample(context, span),
    ]);

    return {
        chapterIndex,
        chapterPosition: resolveChapterPosition(chapterIndex, context.chapterCount),
        span,
        tree,
        sample,
    };
}

function buildChapter(
    context: IRealmContext,
    era: IChapterEra,
    previousEra: IChapterEra | undefined,
    previousChapter: IRealmChapter | undefined
): IRealmChapter {
    const { chapterIndex, chapterPosition, span, tree, sample } = era;
    const seed = context.generationSeed + chapterIndex * CHAPTER_DESIGN.seedOffsetPerChapter;
    const eraSignals = deriveEraSignals(context, era, previousEra, previousChapter);
    const contributors = sample.contributors;
    const previousFiles = previousEra?.tree.files ?? [];
    const hasHiddenBoss = contributors[CHAPTER_DESIGN.hiddenBossContributorRank] !== undefined;
    const geometry = planChapterWorld(
        tree,
        previousFiles,
        seed,
        eraSignals.intensity,
        hasHiddenBoss,
        shareOfIndex(chapterIndex, context.chapterCount)
    );

    const sampledCommitTotal = contributors.reduce(
        (sum, contributor) => sum + contributor.sampledCommitCount,
        0
    );
    const boss = resolveChapterBoss(
        contributors[CHAPTER_DESIGN.bossContributorRank],
        sampledCommitTotal
    );
    const hiddenBoss =
        geometry.secretArenaRegionId === null
            ? null
            : resolveChapterBoss(
                  contributors[CHAPTER_DESIGN.hiddenBossContributorRank],
                  sampledCommitTotal
              );

    const chapter: IRealmChapter = {
        chapterIndex,
        seed,
        title: resolveChapterTitle(chapterIndex, context.chapterCount),
        interludeParagraphs: composeInterludeParagraphs({
            repositoryFullName: context.repositoryFullName,
            chapterPosition,
            span,
            repositoryFileCount: resolveRepositoryFileCount(geometry.regions),
            bossRegionId: geometry.bossRegionId,
            boss,
        }),
        eraSignals,
        loreLines: composeLoreLines(era),
        spawnRegionId: geometry.spawnRegionId,
        bossRegionId: geometry.bossRegionId,
        regions: geometry.regions,
        links: geometry.links,
        plan: geometry.plan,
        boss,
        hiddenBoss,
        hiddenBossRegionId: hiddenBoss === null ? null : geometry.secretArenaRegionId,
    };
    return chapter;
}

function deriveEraSignals(
    context: IRealmContext,
    era: IChapterEra,
    previousEra: IChapterEra | undefined,
    previousChapter: IRealmChapter | undefined
): IEraSignals {
    const fileCount = era.tree.files.length;
    const previousFileCount = previousEra?.tree.files.length;
    const eraCommitRate =
        era.span.commitCount /
        daysBetween(era.span.startCommit.committedAt, era.span.endCommit.committedAt);
    const intensityRatio = eraCommitRate / (context.totalCommitCount / context.repositoryDays);

    return {
        vanishedShare: measureVanishedShare(era.tree, previousChapter),
        growth:
            previousFileCount === undefined
                ? CHAPTER_DESIGN.eraSignalNeutral
                : (1 +
                      clamp(
                          (fileCount - previousFileCount) / Math.max(previousFileCount, 1),
                          -1,
                          1
                      )) /
                  2,
        intensity: intensityRatio / (1 + intensityRatio),
    };
}

function measureVanishedShare(
    tree: IGithubTree,
    previousChapter: IRealmChapter | undefined
): number {
    if (!previousChapter) return CHAPTER_DESIGN.eraSignalNeutral;
    const unavailable = new Set(tree.unavailablePaths);
    const missing = new Set<string>();
    for (const { directoryPath } of previousChapter.regions) {
        if (directoryPath === ROOT_REGION.id || isUnavailable(directoryPath, unavailable)) continue;
        missing.add(directoryPath);
    }
    const total = missing.size;
    if (total === 0) return CHAPTER_DESIGN.eraSignalNeutral;
    for (const path of tree.directoryPaths) {
        missing.delete(path);
        if (missing.size === 0) return 0;
    }
    return missing.size / total;
}

function isUnavailable(path: string, roots: ReadonlySet<string>): boolean {
    if (roots.size === 0) return false;
    if (roots.has(path)) return true;
    for (let slash = path.lastIndexOf("/"); slash >= 0; slash = path.lastIndexOf("/", slash - 1)) {
        if (roots.has(path.slice(0, slash))) return true;
        if (slash === 0) break;
    }
    return false;
}

function daysBetween(from: Date, to: Date): number {
    return Math.max(1, (to.getTime() - from.getTime()) / MILLISECONDS_PER_DAY);
}

function composeLoreLines(era: IChapterEra): string[] {
    const { messages } = era.sample;
    const opener =
        era.chapterIndex === 0 ? era.span.startCommit.message : messages[messages.length - 1];
    const releases: string[] = [];
    const merges: string[] = [];
    let longestRemaining: string | undefined;
    for (const message of messages) {
        if (LORE_DESIGN.releasePattern.test(message)) releases.push(message);
        else if (LORE_DESIGN.mergePattern.test(message)) merges.push(message);
        else if (
            message !== opener &&
            (longestRemaining === undefined || message.length > longestRemaining.length)
        )
            longestRemaining = message;
    }

    const loreLines = new Set<string>();
    const addCandidate = (candidate: string | undefined): void => {
        if (candidate === undefined || loreLines.size === LORE_DESIGN.linesPerEra) return;
        const line = cleanLoreLine(candidate);
        if (hasMinimumWords(line, LORE_DESIGN.minimumWords)) loreLines.add(line);
    };

    addCandidate(opener);
    for (const group of [releases, merges]) {
        for (const candidate of group) {
            if (loreLines.size === LORE_DESIGN.linesPerEra) break;
            addCandidate(candidate);
        }
    }
    addCandidate(longestRemaining);
    return [...loreLines];
}

function hasMinimumWords(line: string, minimum: number): boolean {
    let words = 1;
    for (
        let space = line.indexOf(" ");
        words < minimum && space >= 0;
        space = line.indexOf(" ", space + 1)
    )
        words += 1;
    return words >= minimum;
}

function cleanLoreLine(message: string): string {
    const line = message
        .replace(LORE_DESIGN.emailPattern, "")
        .replace(LORE_DESIGN.linkPattern, "")
        .replace(LORE_DESIGN.whitespacePattern, " ")
        .trim();
    if (line.length <= LORE_DESIGN.maxLength) return line;

    const cut = line.slice(0, LORE_DESIGN.maxLength);
    const lastSpaceIndex = cut.lastIndexOf(" ");

    return lastSpaceIndex > 0 ? cut.slice(0, lastSpaceIndex) : cut;
}

async function resolveChapterTree(
    context: IRealmContext,
    span: IChapterSpan
): Promise<IGithubTree> {
    if (span.endCommit.sha === context.target.ref) return context.headCommitTree;

    return fetchTreeAtCommit(context.target.owner, context.target.name, span.endCommit.sha);
}

async function resolveChapterSample(
    context: IRealmContext,
    span: IChapterSpan
): Promise<IEraCommitSample> {
    try {
        const sample = await fetchCommitSampleBetweenDates(
            context.target.owner,
            context.target.name,
            span.startCommit.committedAt,
            span.endCommit.committedAt,
            context.target.ref
        );

        const humans = sample.contributors.filter((contributor) => !contributor.isBotAccount);

        return { ...sample, contributors: humans.length > 0 ? humans : sample.contributors };
    } catch (error) {
        if (isRateLimitError(error)) throw error;

        console.warn(LOG_MESSAGES.contributorsUnavailable(span.endCommit.sha), error);

        return { contributors: [], messages: [] };
    }
}

function isRateLimitError(error: unknown): boolean {
    return (
        error instanceof HttpError &&
        (error.statusCode === HttpStatus.FORBIDDEN ||
            error.statusCode === HttpStatus.TOO_MANY_REQUESTS)
    );
}

function assignBossAppearanceCounts(chapters: IRealmChapter[]): IRealmChapter[] {
    const appearanceCountByLogin = new Map<string, number>();

    for (const chapter of chapters) {
        if (!chapter.boss) continue;

        const count = (appearanceCountByLogin.get(chapter.boss.contributorLogin) ?? 0) + 1;
        appearanceCountByLogin.set(chapter.boss.contributorLogin, count);
    }

    const withAppearanceCount = (boss: IChapterBoss | null): IChapterBoss | null =>
        boss === null
            ? null
            : {
                  ...boss,
                  chapterAppearanceCount: appearanceCountByLogin.get(boss.contributorLogin) ?? 1,
              };

    return chapters.map((chapter) => ({
        ...chapter,
        boss: withAppearanceCount(chapter.boss),
        hiddenBoss: withAppearanceCount(chapter.hiddenBoss),
    }));
}

function resolveChapterBoss(
    contributor: IGithubContributor | undefined,
    sampledCommitTotal: number
): IChapterBoss | null {
    if (!contributor) return null;

    return {
        contributorLogin: contributor.login,
        avatarUrl: contributor.avatarUrl,
        commitShare: contributor.sampledCommitCount / sampledCommitTotal,
        commitGapVariation: contributor.commitGapVariation,
        chapterAppearanceCount: 1,
    };
}

function composeInterludeParagraphs(interlude: IInterludeFacts): string[] {
    const paragraphs = [
        describeChapterOpening(interlude),
        CHAPTER_TEXT.story.commits(interlude.span.commitCount),
    ];

    if (interlude.boss) {
        paragraphs.push(
            CHAPTER_TEXT.story.bossWill(interlude.boss.contributorLogin, interlude.bossRegionId)
        );
    }

    return paragraphs;
}

function describeChapterOpening(interlude: IInterludeFacts): string {
    const timespan = describeTimespan(interlude.span);

    switch (interlude.chapterPosition) {
        case "founding":
            return interlude.repositoryFileCount < SMALL_REPOSITORY_FILE_LIMIT
                ? CHAPTER_TEXT.story.foundingSmall(interlude.repositoryFullName, timespan)
                : CHAPTER_TEXT.story.foundingVast(interlude.repositoryFullName, timespan);

        case "middle":
            return CHAPTER_TEXT.story.middle(timespan);

        case "present":
            return CHAPTER_TEXT.story.present(timespan);
    }
}

function describeTimespan(span: IChapterSpan): string {
    const startYear = span.startCommit.committedAt.getUTCFullYear();
    const endYear = span.endCommit.committedAt.getUTCFullYear();

    return startYear === endYear
        ? CHAPTER_TEXT.story.lasted(startYear)
        : CHAPTER_TEXT.story.stretched(startYear, endYear);
}

function resolveRepositoryFileCount(regions: IChapterRegion[]): number {
    return regions.find((region) => region.regionId === ROOT_REGION.id)?.fileCount ?? 0;
}

function resolveChapterPosition(chapterIndex: number, chapterCount: number): ChapterPosition {
    if (chapterIndex === 0) return "founding";
    if (chapterIndex === chapterCount - 1) return "present";

    return "middle";
}

function resolveChapterTitle(chapterIndex: number, chapterCount: number): string {
    const arcIndex = Math.round(
        shareOfIndex(chapterIndex, chapterCount) * (CHAPTER_TEXT.arc.length - 1)
    );

    return CHAPTER_TEXT.arc[arcIndex];
}

function resolveChapterCount(totalCommitCount: number, directoryCount: number): number {
    return clamp(
        Math.min(
            resolveTieredChapterCount(CHAPTER_TIERS_BY_COMMIT_COUNT, totalCommitCount),
            resolveTieredChapterCount(CHAPTER_TIERS_BY_DIRECTORY_COUNT, directoryCount)
        ),
        CHAPTER_DESIGN.minChapters,
        Math.max(CHAPTER_DESIGN.minChapters, totalCommitCount - 1)
    );
}

function resolveTieredChapterCount(tiers: IChapterTier[], count: number): number {
    for (const tier of tiers) if (count < tier.upperBound) return tier.chapterCount;

    return CHAPTER_DESIGN.maxChapters;
}

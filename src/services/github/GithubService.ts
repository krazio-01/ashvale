import "server-only";
import { env } from "@/config/env";
import { GITHUB_API } from "@/constants/realm";
import { ERRORS, HttpStatus, LOG_MESSAGES } from "@/constants/strings";
import { HttpError } from "@/lib/ResponseWrapper";
import { httpGet } from "@/services/HttpService";
import type {
    IEraCommitSample,
    IGithubCommit,
    IGithubContributor,
    IGithubTree,
} from "@/types/realm";

const LAST_PAGE_PATTERN = /[?&]page=(\d+)>;\s*rel="last"/;
const NEXT_PAGE_PATTERN = /[?&]page=(\d+)>;\s*rel="next"/;

const BOT_LOGIN_SUFFIX_PATTERN = /(\[bot\]|[-_]bot)$/i;
const BOT_ACCOUNT_TYPE = "Bot";

const DIRECTORY_ENTRY_TYPE = "tree";
const FILE_ENTRY_TYPE = "blob";

const CONTRIBUTOR_SAMPLE_SIZE = 100;
const MINIMUM_COMMIT_GAP_COUNT = 2;

const GITHUB_HEADERS = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${env.githubToken}`,
    "user-agent": "ashvale",
};

type ResponseHeaders = Record<string, string | undefined>;

interface IGithubRepository {
    fullName: string;
    starCount: number;
    primaryLanguage: string | null;
}

interface ITrackedContributor extends IGithubContributor {
    lastCommitAt: number;
    gapCount: number;
    gapSum: number;
    gapSumOfSquares: number;
}

interface IGithubResponse<T> {
    data: T;
    headers: ResponseHeaders;
}

interface IRepositoryPayload {
    full_name: string;
    stargazers_count: number;
    language: string | null;
}

interface ICommitPayload {
    sha: string;
    commit: { committer: { date: string }; message: string };
    author: ICommitAuthorPayload | null;
}

interface ICommitAuthorPayload {
    login: string;
    avatar_url: string;
    type: string;
}

interface ITreePayload {
    tree: ITreeEntryPayload[];
    truncated: boolean;
}

interface ITreeEntryPayload {
    path: string;
    type: string;
    sha: string;
}

export async function fetchRepository(owner: string, name: string): Promise<IGithubRepository> {
    const { data } = await requestGithub<IRepositoryPayload>(owner, name);

    return {
        fullName: data.full_name,
        starCount: data.stargazers_count,
        primaryLanguage: data.language,
    };
}

export async function fetchTotalCommitCount(
    owner: string,
    name: string,
    ref: string
): Promise<number> {
    const { data, headers } = await requestGithub<unknown[]>(
        owner,
        name,
        commitListPath({ per_page: "1" }, ref)
    );
    const linkHeader = headers["link"] ?? "";

    const lastPageMatch = linkHeader.match(LAST_PAGE_PATTERN);
    if (lastPageMatch) return Number(lastPageMatch[1]);

    if (NEXT_PAGE_PATTERN.test(linkHeader))
        throw new HttpError(ERRORS.githubCommitTotalMissing, HttpStatus.BAD_GATEWAY);

    return data.length;
}

export async function fetchCommitAtPosition(
    owner: string,
    name: string,
    positionFromNewest: number,
    ref: string | null
): Promise<IGithubCommit> {
    const { data } = await requestGithub<ICommitPayload[]>(
        owner,
        name,
        commitListPath({ per_page: "1", page: String(positionFromNewest + 1) }, ref)
    );

    const commit = data[0];
    if (!commit)
        throw new HttpError(ERRORS.commitPositionMissing(positionFromNewest), HttpStatus.NOT_FOUND);

    return {
        sha: commit.sha,
        committedAt: new Date(commit.commit.committer.date),
        message: firstLine(commit.commit.message),
    };
}

export async function fetchTreeAtCommit(
    owner: string,
    name: string,
    commitSha: string
): Promise<IGithubTree> {
    const payload = await fetchRecursivePayload(owner, name, commitSha);

    return payload.truncated
        ? fetchTreeThroughSubtrees(owner, name, commitSha)
        : buildTreeFromPayload(payload);
}

export async function fetchCommitSampleBetweenDates(
    owner: string,
    name: string,
    since: Date,
    until: Date,
    ref: string
): Promise<IEraCommitSample> {
    const { data } = await requestGithub<ICommitPayload[]>(
        owner,
        name,
        commitListPath(
            {
                since: since.toISOString(),
                until: until.toISOString(),
                per_page: String(CONTRIBUTOR_SAMPLE_SIZE),
            },
            ref
        )
    );
    const trackedByLogin = new Map<string, ITrackedContributor>();
    const messages: string[] = [];

    for (const { author, commit } of data) {
        const bot = author !== null && isBotAccount(author);
        if (!bot) messages.push(firstLine(commit.message));
        if (!author) continue;

        const committedAt = Date.parse(commit.committer.date);
        const tracked = trackedByLogin.get(author.login);

        if (!tracked) {
            trackedByLogin.set(author.login, {
                login: author.login,
                avatarUrl: author.avatar_url ?? "",
                sampledCommitCount: 1,
                commitGapVariation: 0,
                isBotAccount: bot,
                lastCommitAt: committedAt,
                gapCount: 0,
                gapSum: 0,
                gapSumOfSquares: 0,
            });
            continue;
        }

        const gap = tracked.lastCommitAt - committedAt;

        tracked.sampledCommitCount++;
        tracked.gapCount++;
        tracked.gapSum += gap;
        tracked.gapSumOfSquares += gap * gap;
        tracked.lastCommitAt = committedAt;
    }

    const contributors = Array.from(trackedByLogin.values(), toContributor).sort(
        (first, second) => second.sampledCommitCount - first.sampledCommitCount
    );

    return { contributors, messages };
}

function toContributor(tracked: ITrackedContributor): IGithubContributor {
    return {
        login: tracked.login,
        avatarUrl: tracked.avatarUrl,
        sampledCommitCount: tracked.sampledCommitCount,
        commitGapVariation: resolveGapVariation(tracked),
        isBotAccount: tracked.isBotAccount,
    };
}

function resolveGapVariation(tracked: ITrackedContributor): number {
    if (tracked.gapCount < MINIMUM_COMMIT_GAP_COUNT) return 0;

    const meanGap = tracked.gapSum / tracked.gapCount;
    if (meanGap === 0) return 0;

    const variance = tracked.gapSumOfSquares / tracked.gapCount - meanGap * meanGap;

    return Math.sqrt(Math.max(0, variance)) / meanGap;
}

export async function isCommitDescendedFrom(
    owner: string,
    name: string,
    ancestorSha: string,
    descendantSha: string
): Promise<boolean> {
    if (ancestorSha === descendantSha) return true;

    try {
        const { data } = await requestGithub<{
            status: "ahead" | "behind" | "identical" | "diverged";
        }>(owner, name, `/compare/${ancestorSha}...${descendantSha}?per_page=1`);

        switch (data.status) {
            case "ahead":
            case "identical":
                return true;
            case "behind":
            case "diverged":
                return false;
            default:
                throw new HttpError(ERRORS.githubUnknownComparison, HttpStatus.BAD_GATEWAY);
        }
    } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        if (error.statusCode === HttpStatus.NOT_FOUND) return false;
        if (error.statusCode === HttpStatus.UNPROCESSABLE_ENTITY) return true;

        throw error;
    }
}

async function fetchRecursivePayload(
    owner: string,
    name: string,
    treeSha: string
): Promise<ITreePayload> {
    const { data } = await requestGithub<ITreePayload>(
        owner,
        name,
        `/git/trees/${treeSha}?recursive=1`
    );

    return data;
}

async function fetchTreeThroughSubtrees(
    owner: string,
    name: string,
    commitSha: string
): Promise<IGithubTree> {
    const { data } = await requestGithub<ITreePayload>(owner, name, `/git/trees/${commitSha}`);

    const payloadBySha = new Map<string, Promise<ITreePayload>>();
    const loadPayload = (sha: string): Promise<ITreePayload> => {
        const pending = payloadBySha.get(sha);
        if (pending) return pending;
        const payload = fetchRecursivePayload(owner, name, sha);
        payloadBySha.set(sha, payload);
        return payload;
    };

    const subtrees = await Promise.all(
        data.tree
            .filter((entry) => entry.type === DIRECTORY_ENTRY_TYPE)
            .map((root) => fetchSubtreeOrEmpty(root, loadPayload))
    );
    return mergeTrees([buildTreeFromPayload(data), ...subtrees]);
}

async function fetchSubtreeOrEmpty(
    root: ITreeEntryPayload,
    loadPayload: (sha: string) => Promise<ITreePayload>
): Promise<IGithubTree> {
    try {
        const payload = await loadPayload(root.sha);

        return buildTreeFromPayload(payload, `${root.path}/`);
    } catch (error) {
        if (isRateLimitError(error)) throw error;

        console.warn(LOG_MESSAGES.subtreeUnavailable(root.path), error);

        return { directoryPaths: [], files: [], unavailablePaths: [root.path] };
    }
}

function buildTreeFromPayload(payload: ITreePayload, pathPrefix = ""): IGithubTree {
    const directoryPaths: string[] = [];
    const files: IGithubTree["files"] = [];

    for (const entry of payload.tree) {
        const path = `${pathPrefix}${entry.path}`;

        if (entry.type === DIRECTORY_ENTRY_TYPE) directoryPaths.push(path);
        else if (entry.type === FILE_ENTRY_TYPE) files.push({ path, sha: entry.sha });
    }

    return { directoryPaths, files, unavailablePaths: [] };
}

function mergeTrees(trees: IGithubTree[]): IGithubTree {
    return {
        directoryPaths: trees.flatMap((tree) => tree.directoryPaths),
        files: trees.flatMap((tree) => tree.files),
        unavailablePaths: trees.flatMap((tree) => tree.unavailablePaths),
    };
}

function commitListPath(query: Record<string, string>, ref: string | null): string {
    const search = new URLSearchParams(query);
    if (ref !== null) search.set("sha", ref);

    return `/commits?${search}`;
}

function firstLine(message: string): string {
    const lineEnd = message.indexOf("\n");

    return (lineEnd < 0 ? message : message.slice(0, lineEnd)).trim();
}

function isBotAccount(author: ICommitAuthorPayload): boolean {
    return author.type === BOT_ACCOUNT_TYPE || BOT_LOGIN_SUFFIX_PATTERN.test(author.login);
}

async function requestGithub<T>(
    owner: string,
    name: string,
    resourcePath = ""
): Promise<IGithubResponse<T>> {
    const path = `/repos/${owner}/${name}${resourcePath}`;

    const response = await httpGet<T>(
        `${GITHUB_API.baseUrl}${path}`,
        GITHUB_HEADERS,
        GITHUB_API.requestTimeoutMs
    );

    if (!response.isSuccess) throw buildGithubError(response.status, response.headers, path);

    return { data: response.data, headers: response.headers };
}

function buildGithubError(status: number, headers: ResponseHeaders, path: string): HttpError {
    switch (status) {
        case HttpStatus.NOT_FOUND:
            return new HttpError(ERRORS.githubNotFound(path), HttpStatus.NOT_FOUND);
        case HttpStatus.CONFLICT:
            return new HttpError(ERRORS.repositoryEmpty, HttpStatus.CONFLICT);
        case HttpStatus.UNPROCESSABLE_ENTITY:
            return new HttpError(ERRORS.githubUnprocessable(path), HttpStatus.UNPROCESSABLE_ENTITY);
        case HttpStatus.FORBIDDEN:
        case HttpStatus.TOO_MANY_REQUESTS: {
            if (status === HttpStatus.FORBIDDEN && headers["x-ratelimit-remaining"] !== "0")
                return new HttpError(ERRORS.githubDenied(path), HttpStatus.FORBIDDEN);

            const resetsAt = new Date(Number(headers["x-ratelimit-reset"]) * 1000);

            if (!Number.isFinite(resetsAt.getTime()))
                return new HttpError(ERRORS.githubRateLimited, HttpStatus.TOO_MANY_REQUESTS);

            return new HttpError(
                ERRORS.githubRateLimitedUntil(resetsAt.toISOString()),
                HttpStatus.TOO_MANY_REQUESTS
            );
        }
        default:
            return new HttpError(ERRORS.githubResponded(status, path), HttpStatus.BAD_GATEWAY);
    }
}

export function isRateLimitError(error: unknown): boolean {
    return (
        error instanceof HttpError &&
        (error.statusCode === HttpStatus.FORBIDDEN ||
            error.statusCode === HttpStatus.TOO_MANY_REQUESTS)
    );
}

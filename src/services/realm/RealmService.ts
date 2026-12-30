import "server-only";
import { connectToDatabase } from "@/config/mongo";
import Realm, { CACHE_BUST_COUNTER } from "@/models/Realm";
import { fetchCommitAtPosition } from "@/services/github/GithubService";
import { generateRealm } from "@/services/realm/RealmGenerator";
import type { IFeaturedRealm, IGithubCommit, IResolvedRealm } from "@/types/realm";
import {
    FEATURED_REALM_LIMIT,
    GITHUB_API,
    HEAD_CHECK_TTL_MS,
    NEWEST_COMMIT_POSITION,
} from "@/constants/realm";
import { ERRORS, HttpStatus } from "@/constants/strings";
import { HttpError } from "@/lib/ResponseWrapper";

const pendingResolutions = new Map<string, Promise<IResolvedRealm>>();

export async function resolveRealm(
    requestedOwner: string,
    requestedName: string
): Promise<IResolvedRealm> {
    for (const part of [requestedOwner, requestedName])
        if (!GITHUB_API.repositoryPartPattern.test(part))
            throw new HttpError(ERRORS.repositoryNameInvalid, HttpStatus.NOT_FOUND);

    const repositoryOwner = requestedOwner.toLowerCase();
    const repositoryName = requestedName.toLowerCase();

    const key = JSON.stringify([repositoryOwner, repositoryName]);
    const pending = pendingResolutions.get(key);
    if (pending) return pending;

    const resolution = resolveRepository(repositoryOwner, repositoryName);
    pendingResolutions.set(key, resolution);
    try {
        return await resolution;
    } finally {
        pendingResolutions.delete(key);
    }
}

async function resolveRepository(
    repositoryOwner: string,
    repositoryName: string
): Promise<IResolvedRealm> {
    const storedRealm = await readStoredRealm(repositoryOwner, repositoryName);
    const isStoredRealmCurrent =
        storedRealm !== null && storedRealm.cacheBustCounter === CACHE_BUST_COUNTER;

    if (isStoredRealmCurrent && isHeadCheckFresh(storedRealm)) return storedRealm;

    const headCommit = await fetchCommitAtPosition(
        repositoryOwner,
        repositoryName,
        NEWEST_COMMIT_POSITION,
        null
    );

    if (isStoredRealmCurrent && storedRealm.headCommitSha === headCommit.sha) {
        await markHeadChecked(repositoryOwner, repositoryName);
        return storedRealm;
    }

    return generateAndStore(repositoryOwner, repositoryName, headCommit);
}

export async function listFeaturedRealms(): Promise<IFeaturedRealm[]> {
    await connectToDatabase();

    return Realm.find({ isFeatured: true })
        .sort({ starCount: -1, _id: 1 })
        .select("repositoryOwner repositoryName repositoryFullName")
        .limit(FEATURED_REALM_LIMIT)
        .lean();
}

async function readStoredRealm(repositoryOwner: string, repositoryName: string) {
    await connectToDatabase();

    return Realm.findOne({ repositoryOwner, repositoryName }).lean();
}

async function generateAndStore(
    repositoryOwner: string,
    repositoryName: string,
    headCommit: IGithubCommit
): Promise<IResolvedRealm> {
    const realm = await generateRealm(repositoryOwner, repositoryName, headCommit);

    await Realm.updateOne(
        { repositoryOwner, repositoryName },
        {
            $set: {
                ...realm,
                repositoryOwner,
                repositoryName,
                cacheBustCounter: CACHE_BUST_COUNTER,
                headCheckedAt: new Date(),
            },
        },
        { upsert: true, runValidators: true }
    );

    return realm;
}

function isHeadCheckFresh({ headCheckedAt }: { headCheckedAt?: Date }): boolean {
    return headCheckedAt !== undefined && Date.now() - headCheckedAt.getTime() < HEAD_CHECK_TTL_MS;
}

async function markHeadChecked(repositoryOwner: string, repositoryName: string): Promise<void> {
    await Realm.updateOne(
        { repositoryOwner, repositoryName },
        { $set: { headCheckedAt: new Date() } },
        { timestamps: false }
    );
}

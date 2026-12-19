import type {
    GetState,
    ILoreEntry,
    IProgressionSlice,
    IRealmProgress,
    IRestingShrine,
    IStoreState,
    LoreKind,
    SetState,
} from "@/types/store";
import { isRecord } from "@/lib/helpers";

const VERSION_SEPARATOR = "@";

const LORE_KINDS: Record<LoreKind, true> = { stone: true, enemy: true, boss: true };

const EMPTY_PROGRESS: IRealmProgress = { chapterReached: 0, restingShrine: null, lore: [] };

export function createProgressionSlice(
    set: SetState<IStoreState>,
    get: GetState<IStoreState>
): IProgressionSlice {
    const update = (
        realmKey: string,
        change: (record: IRealmProgress) => Partial<IRealmProgress>
    ): void => {
        set((state) => {
            const repository = repositoryOf(realmKey);
            const records: Record<string, IRealmProgress> = {};

            for (const [key, record] of Object.entries(state.progression.records))
                if (repositoryOf(key) !== repository) records[key] = record;

            const record = state.progression.records[realmKey] ?? EMPTY_PROGRESS;
            records[realmKey] = { ...record, ...change(record) };

            return { progression: { ...state.progression, records } };
        });
    };

    return {
        records: {},

        reachChapter(realmKey, chapterIndex) {
            update(realmKey, (record) => ({
                chapterReached: Math.max(chapterIndex, record.chapterReached),
            }));
        },

        restAt(realmKey, restingShrine) {
            update(realmKey, () => ({ restingShrine }));
        },

        addLore(realmKey, entry) {
            if (get().progression.records[realmKey]?.lore.some(({ id }) => id === entry.id)) return;
            update(realmKey, (record) => ({ lore: [...record.lore, entry] }));
        },
    };
}

export function realmKeyFor(owner: string, name: string, version: string): string {
    return `${owner}/${name}${VERSION_SEPARATOR}${version}`.toLowerCase();
}

export function restoreProgressRecords(saved: unknown): Record<string, IRealmProgress> {
    const records: Record<string, IRealmProgress> = {};
    if (!isRecord(saved)) return records;

    for (const [realmKey, record] of Object.entries(saved)) {
        if (!isRecord(record)) continue;
        const chapterReached = record.chapterReached;
        if (!isIndex(chapterReached)) continue;

        records[realmKey] = {
            chapterReached,
            restingShrine: restoreRestingShrine(record.restingShrine),
            lore: Array.isArray(record.lore) ? record.lore.flatMap(restoreLoreEntry) : [],
        };
    }

    return records;
}

function restoreRestingShrine(saved: unknown): IRestingShrine | null {
    if (!isRecord(saved)) return null;
    const { chapterIndex, shrineId } = saved;
    return isIndex(chapterIndex) && typeof shrineId === "string"
        ? { chapterIndex, shrineId }
        : null;
}

function restoreLoreEntry(saved: unknown): ILoreEntry[] {
    if (!isRecord(saved)) return [];
    const { id, kind, chapterIndex, title, lines } = saved;

    if (
        typeof id !== "string" ||
        !isLoreKind(kind) ||
        !isIndex(chapterIndex) ||
        typeof title !== "string" ||
        !Array.isArray(lines)
    )
        return [];

    return [
        {
            id,
            kind,
            chapterIndex,
            title,
            lines: lines.filter((line): line is string => typeof line === "string"),
        },
    ];
}

function isIndex(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isLoreKind(value: unknown): value is LoreKind {
    return typeof value === "string" && Object.hasOwn(LORE_KINDS, value);
}

function repositoryOf(realmKey: string): string {
    return realmKey.slice(0, realmKey.lastIndexOf(VERSION_SEPARATOR));
}

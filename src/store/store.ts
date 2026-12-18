import { createStore } from "zustand/vanilla";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";
import { createHudSlice } from "@/store/hudSlice";
import { createSettingsSlice, restoreSavedSettings } from "@/store/settingsSlice";
import { createSessionSlice } from "@/store/sessionSlice";
import { createProgressionSlice, restoreProgressRecords } from "@/store/progressionSlice";
import { STORAGE_KEYS } from "@/constants/strings";
import { isRecord, keysOf } from "@/lib/helpers";
import type { IPersistedSlice, IPersistedState, IStoreState } from "@/types/store";

const PERSISTED_SLICES: { [Key in keyof IPersistedState]: IPersistedSlice<IPersistedState[Key]> } =
    {
        settings: {
            save: (state) => state.settings.restorePoint ?? state.settings.values,
            restore: (saved, current) => ({
                settings: { ...current.settings, values: restoreSavedSettings(saved) },
            }),
        },
        progression: {
            save: (state) => state.progression.records,
            restore: (saved, current) => ({
                progression: { ...current.progression, records: restoreProgressRecords(saved) },
            }),
        },
    };

const PERSISTED_KEYS = keysOf(PERSISTED_SLICES);

let lastSavedSlices: SavedSlices = {};

type SavedSlices = Partial<Record<keyof IPersistedState, unknown>>;

class BrowserStorage implements PersistStorage<SavedSlices> {
    private last: { json: string | null; state: SavedSlices | null } = {
        json: null,
        state: null,
    };

    getItem(name: string): StorageValue<SavedSlices> | null {
        if (typeof window === "undefined") return null;
        try {
            const json = window.localStorage.getItem(name);
            if (json === null) return null;
            const parsed: StorageValue<SavedSlices> | null = JSON.parse(json);
            if (parsed === null || typeof parsed !== "object" || !("state" in parsed)) return null;
            this.last = { json, state: null };
            return parsed;
        } catch {
            return null;
        }
    }

    setItem(name: string, value: StorageValue<SavedSlices>): void {
        if (typeof window === "undefined" || value.state === this.last.state) return;
        this.last.state = value.state;

        try {
            const json = JSON.stringify(value);
            if (json === this.last.json) return;
            window.localStorage.setItem(name, json);
            this.last.json = json;
        } catch {}
    }

    removeItem(name: string): void {
        try {
            window.localStorage.removeItem(name);
        } catch {}
    }
}

function savePersistedSlices(state: IStoreState): SavedSlices {
    let isSame = true;
    for (const key of PERSISTED_KEYS)
        if (PERSISTED_SLICES[key].save(state) !== lastSavedSlices[key]) isSame = false;
    if (isSame) return lastSavedSlices;
    const saved: SavedSlices = {};
    for (const key of PERSISTED_KEYS) saved[key] = PERSISTED_SLICES[key].save(state);
    lastSavedSlices = saved;
    return saved;
}

function restorePersistedSlices(persisted: unknown, current: IStoreState): IStoreState {
    let restored = current;
    for (const key of PERSISTED_KEYS) {
        const saved = isRecord(persisted) ? persisted[key] : undefined;
        restored = { ...restored, ...PERSISTED_SLICES[key].restore(saved, restored) };
    }
    return restored;
}

export const store = createStore<IStoreState>()(
    persist(
        (set, get) => ({
            hud: createHudSlice(set, get),
            settings: createSettingsSlice(set),
            session: createSessionSlice(set, get),
            progression: createProgressionSlice(set, get),
        }),
        {
            name: STORAGE_KEYS.game,
            storage: new BrowserStorage(),
            partialize: savePersistedSlices,
            merge: restorePersistedSlices,
        }
    )
);

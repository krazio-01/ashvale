import { Group, Vector3 } from "three";
import { store } from "@/store/store";
import type { GameEvents } from "@/events/EventEmitter";
import type { EffectCueId } from "@/constants/effects";
import type { IEffectCue } from "@/types/effects";
import type { ICombatant, ImpactTier } from "@/types/combat";
import type { ILoreEntry } from "@/types/store";
import type { IWorldEntity } from "@/types/world";

const SHARED_CUE: IEffectCue = {
    cue: "hit",
    point: new Vector3(),
    direction: new Vector3(),
    speed: 0,
    bodyHeight: 0,
    strength: 1,
};

export interface IWorldEventMap {
    shrineRested: { shrineId: string; restPoint: Vector3; restYaw: number; point: Vector3 };
    loreRead: { entry: ILoreEntry; point: Vector3 };
    interactRequested: { actor: ICombatant };
    propStruck: { point: Vector3; direction: Vector3; impact: ImpactTier };
    gateOpened: { point: Vector3 };
    effectCue: IEffectCue;
}

export class ProgressionRecorder implements IWorldEntity {
    readonly sceneObject = new Group();
    private readonly loreByCombatant = new Map<ICombatant, ILoreEntry>();
    private readonly unsubscribers: (() => void)[];

    constructor(events: GameEvents, realmKey: string, chapterIndex: number) {
        this.unsubscribers = [
            events.on("shrineRested", ({ shrineId }) =>
                store.getState().progression.restAt(realmKey, { chapterIndex, shrineId })
            ),
            events.on("loreRead", ({ entry }) =>
                store.getState().progression.addLore(realmKey, entry)
            ),
            events.on("killed", ({ combatant }) => {
                const entry = this.loreByCombatant.get(combatant);
                if (entry) store.getState().progression.addLore(realmKey, entry);
            }),
        ];
    }

    track(combatant: ICombatant, entry: ILoreEntry): void {
        this.loreByCombatant.set(combatant, entry);
    }

    untrack(combatant: ICombatant): void {
        this.loreByCombatant.delete(combatant);
    }

    dispose(): void {
        for (const unsubscribe of this.unsubscribers) unsubscribe();
        this.loreByCombatant.clear();
    }
}

export function emitEffectCue(
    events: GameEvents,
    cue: EffectCueId,
    point: Vector3,
    strength = 1,
    direction: Vector3 | null = null,
    speed = 0,
    bodyHeight = 0
): void {
    SHARED_CUE.cue = cue;
    SHARED_CUE.point.copy(point);
    if (direction) SHARED_CUE.direction.copy(direction);
    else SHARED_CUE.direction.set(0, 0, 0);
    SHARED_CUE.strength = strength;
    SHARED_CUE.speed = speed;
    SHARED_CUE.bodyHeight = bodyHeight;
    events.emit("effectCue", SHARED_CUE);
}

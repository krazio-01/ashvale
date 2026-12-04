import { CylinderGeometry, Group, Mesh, Vector3 } from "three";
import type { Vector3Tuple } from "three";
import { store } from "@/store/store";
import { freezeTransform, worldPointOf } from "@/lib/meshes";
import { emitEffectCue } from "@/events/WorldEvents";
import { CHAPTER_FLOW, GATE_RULES } from "@/constants/world";
import { SOCKET_EFFECTS } from "@/constants/effects";
import { ContinuousEffects } from "@/systems/effects/Effects";
import { worldTierOf } from "@/store/settingsSlice";
import { SPAWNING } from "@/constants/enemies";
import { HUD_TEXT, LORE_TEXT } from "@/constants/strings";
import type { ChapterResponse } from "@/responses/realm/RealmResponse";
import type { ICombatant } from "@/types/combat";
import type { IChapterProgress, ILoreEntry } from "@/types/store";
import type { IWorldContext, IWorldEntity } from "@/types/world";
import type { ISceneMarker, SceneMarkerKind } from "@/types/scenes";

export const INTERACTABLE_MARKERS: Partial<Record<SceneMarkerKind, InteractableFactory>> = {
    shrine: (spawn) => new Shrine(spawn, shrineIdOf(spawn.marker)),
    loreStone: (spawn) => {
        const entry = LoreStone.entryFor(spawn);
        return entry ? new LoreStone(spawn, entry) : null;
    },
};

interface IInteractableSpawn {
    context: IWorldContext;
    chapter: ChapterResponse;
    marker: ISceneMarker;
    center: Vector3Tuple;
    index: number;
    count: number;
}

type InteractableFactory = (spawn: IInteractableSpawn) => Interactable | null;

export abstract class Interactable implements IWorldEntity {
    readonly sceneObject = new Group();
    readonly position: Vector3;
    readonly reach: number = CHAPTER_FLOW.interactionReach;

    constructor(
        protected readonly context: IWorldContext,
        position: Vector3Tuple
    ) {
        this.position = new Vector3().fromArray(position);
        freezeTransform(this.sceneObject);
    }

    abstract get promptLabel(): string | null;

    abstract interact(actor: ICombatant): void;

    dispose(): void {}
}

class Shrine extends Interactable {
    private readonly restPoint: Vector3;
    private readonly restYaw: number;

    constructor(
        spawn: IInteractableSpawn,
        private readonly shrineId: string
    ) {
        super(spawn.context, worldPointOf(spawn.marker, spawn.center));
        this.restPoint = this.position.clone().setY(this.position.y + SPAWNING.playerSpawnHeight);
        this.restYaw = spawn.marker.yaw;
    }

    get promptLabel(): string {
        return HUD_TEXT.interactPrompts.shrine;
    }

    interact(): void {
        this.context.events.emit("shrineRested", {
            shrineId: this.shrineId,
            restPoint: this.restPoint,
            restYaw: this.restYaw,
            point: this.position,
        });
    }
}

class LoreStone extends Interactable {
    static entryFor({ chapter, index, count }: IInteractableSpawn): ILoreEntry | null {
        const lines: string[] = [];
        for (let lineIndex = index; lineIndex < chapter.loreLines.length; lineIndex += count)
            lines.push(chapter.loreLines[lineIndex]);
        return lines.length === 0
            ? null
            : {
                  id: `stone:${chapter.chapterIndex}:${index}`,
                  kind: "stone",
                  chapterIndex: chapter.chapterIndex,
                  title: LORE_TEXT.stoneTitle(chapter.title, index),
                  lines,
              };
    }

    constructor(
        spawn: IInteractableSpawn,
        private readonly entry: ILoreEntry
    ) {
        super(spawn.context, worldPointOf(spawn.marker, spawn.center));
    }

    get promptLabel(): string {
        return HUD_TEXT.interactPrompts.loreStone;
    }

    interact(): void {
        store.getState().hud.setHudValue("reading", this.entry);
        this.context.events.emit("loreRead", { entry: this.entry, point: this.position });
    }
}

export class ChapterGate extends Interactable {
    private readonly geometry = new CylinderGeometry(
        CHAPTER_FLOW.gateRadius,
        CHAPTER_FLOW.gateRadius,
        CHAPTER_FLOW.gateHeight,
        CHAPTER_FLOW.gateSegments,
        1,
        true
    );
    private readonly remainingGuardians: Set<ICombatant>;
    private unsubscribeKilled?: () => void;
    private state: "locked" | "open" | "cleared" | "disposed" = "locked";

    constructor(
        context: IWorldContext,
        position: Vector3Tuple,
        guardians: readonly ICombatant[],
        private readonly progress: IChapterProgress
    ) {
        super(context, position);
        this.sceneObject.visible = false;

        const beam = new Mesh(
            this.geometry,
            context.materialLibrary.getUnlitMaterial({
                color: context.environment.sky.glow,
                opacity: CHAPTER_FLOW.gateOpacity,
                isAdditive: true,
            })
        );
        beam.position.set(
            this.position.x,
            this.position.y + CHAPTER_FLOW.gateHeight / 2,
            this.position.z
        );
        this.sceneObject.add(beam);
        freezeTransform(beam);

        this.remainingGuardians = new Set();
        for (const guardian of guardians) {
            if (!guardian.isDead) this.remainingGuardians.add(guardian);
        }
        if (this.remainingGuardians.size === 0) {
            this.open();
        } else {
            this.unsubscribeKilled = context.events.on("killed", ({ combatant }) => {
                if (this.remainingGuardians.delete(combatant) && this.remainingGuardians.size === 0)
                    this.open();
            });
        }
    }

    get promptLabel(): string | null {
        return this.state === "open" ? HUD_TEXT.interactPrompts.gate : null;
    }

    interact(): void {
        if (this.state !== "open") return;
        this.state = "cleared";
        store.getState().session.clearChapter(this.progress.realmKey, this.progress.chapterCount);
    }

    dispose(): void {
        if (this.state === "disposed") return;
        this.state = "disposed";
        this.unsubscribeKilled?.();
        this.unsubscribeKilled = undefined;
        this.remainingGuardians.clear();
        this.geometry.dispose();
    }

    private open(): void {
        this.state = "open";
        this.unsubscribeKilled?.();
        this.unsubscribeKilled = undefined;
        this.sceneObject.visible = true;
        emitEffectCue(this.context.events, "chapterGateOpen", this.position);
    }
}

export class PuzzleSwitch extends Interactable {
    private flame: ContinuousEffects | null = null;
    private isDisposed = false;

    constructor(
        context: IWorldContext,
        private readonly marker: ISceneMarker,
        private readonly center: Vector3Tuple,
        private readonly onLit: () => void
    ) {
        super(context, worldPointOf(marker, center));
    }

    get promptLabel(): string | null {
        return this.isDisposed || this.flame ? null : HUD_TEXT.interactPrompts.lantern;
    }

    interact(): void {
        if (this.isDisposed || this.flame) return;
        const { localX, elevation, localZ } = this.marker;
        this.flame = new ContinuousEffects(
            this.context.materialLibrary,
            this.center,
            [],
            (SOCKET_EFFECTS[GATE_RULES.switchSocket] ?? []).map((effect) => ({
                effect,
                localX,
                elevation,
                localZ,
            })),
            [],
            worldTierOf(store.getState().settings.values).effectsScale,
            {}
        );
        this.sceneObject.add(this.flame.sceneObject);
        this.onLit();
        emitEffectCue(this.context.events, "lanternLit", this.position);
    }

    update(deltaSeconds: number): void {
        this.flame?.update(deltaSeconds);
    }

    dispose(): void {
        this.isDisposed = true;
        if (!this.flame) return;
        this.sceneObject.remove(this.flame.sceneObject);
        this.flame.dispose();
        this.flame = null;
    }
}

export function shrineIdOf(marker: ISceneMarker): string {
    return `shrine:${marker.sceneIndex}`;
}

import { metresToUnits } from "@/constants/world";
import { Group, Vector3 } from "three";
import type { Camera, Object3D } from "three";
import type { AwarenessMeter } from "@/systems/enemyBehaviour/perception/AwarenessMeter";
import { store } from "@/store/store";
import { HUD } from "@/constants/ui";
import type { AlertMarkerKind } from "@/types/ui";
import type { IWorldEntity } from "@/types/world";
import type { GameEvents } from "@/events/EventEmitter";
import type { Interactable } from "@/world/Interactables";
import type { ICombatant } from "@/types/combat";
import { horizontalDistanceSquared } from "@/lib/helpers";
import { FINISHER_RULES } from "@/constants/combat";
import { PLAYER_MOVEMENT } from "@/constants/player";

const DAMAGE_NUMBER_SPAWN_HEIGHT = metresToUnits(0.4);
const DAMAGE_NUMBER_RISE_PER_SECOND = metresToUnits(HUD.damageNumberRise * 10);

export interface IAlertMarkerSource {
    readonly sceneObject: Object3D;
    readonly feetElevation: number;
    readonly isDead: boolean;
    readonly alertMarkerHeight: number;
    readonly alertMarkerKind: AlertMarkerKind | null;
    readonly alertMarkerFill: number;
}

abstract class HudTracker implements IWorldEntity {
    private static readonly scratchProjection = new Vector3();

    readonly sceneObject = new Group();
    protected screenX = 0;
    protected screenY = 0;

    constructor(protected readonly camera: Camera) {}

    abstract update(deltaSeconds: number): void;
    abstract dispose(): void;

    protected projectToScreen(x: number, y: number, z: number, margin: number): boolean {
        const point = HudTracker.scratchProjection.set(x, y, z).project(this.camera);
        this.screenX = (point.x + 1) / 2;
        this.screenY = (1 - point.y) / 2;

        return point.z < 1 && Math.abs(point.x) <= margin && Math.abs(point.y) <= margin;
    }
}

export class AlertMarkerTracker extends HudTracker {
    private static readonly MARK_REACH_SQUARED = (FINISHER_RULES.airTakedownReach * 2) ** 2;

    private static readonly MARKER_RANGE_SQUARED = HUD.alertMarkerRange * HUD.alertMarkerRange;

    private static readonly scratchCameraPosition = new Vector3();

    private readonly sources = new Set<IAlertMarkerSource>();

    constructor(
        camera: Camera,
        private readonly observer: Pick<
            IAlertMarkerSource,
            "sceneObject" | "feetElevation" | "isDead"
        > | null
    ) {
        super(camera);
    }

    track(source: IAlertMarkerSource): void {
        this.sources.add(source);
    }

    untrack(source: IAlertMarkerSource): void {
        this.sources.delete(source);
    }

    update(): void {
        const hud = store.getState().hud;
        if (this.sources.size === 0) {
            hud.hideAlertMarkersFrom(0);
            return;
        }
        AlertMarkerTracker.scratchCameraPosition.setFromMatrixPosition(this.camera.matrixWorld);

        let slot = 0;
        for (const source of this.sources) {
            const position = source.sceneObject.position;
            if (
                position.distanceToSquared(AlertMarkerTracker.scratchCameraPosition) >
                AlertMarkerTracker.MARKER_RANGE_SQUARED
            )
                continue;

            const kind =
                source.alertMarkerKind ??
                (this.isBelowObserver(source, position) ? "marked" : null);
            if (!kind) continue;

            const isOnScreen = this.projectToScreen(
                position.x,
                position.y + source.alertMarkerHeight,
                position.z,
                HUD.alertMarkerScreenMargin
            );
            if (!isOnScreen) continue;

            hud.showAlertMarker(slot, kind, source.alertMarkerFill, this.screenX, this.screenY);
            slot += 1;
            if (slot === HUD.alertMarkerPool) break;
        }

        hud.hideAlertMarkersFrom(slot);
    }

    dispose(): void {
        this.sources.clear();
        store.getState().hud.hideAlertMarkersFrom(0);
    }

    private isBelowObserver(source: IAlertMarkerSource, position: Vector3): boolean {
        const observer = this.observer;
        return (
            observer !== null &&
            !source.isDead &&
            !observer.isDead &&
            observer.feetElevation - source.feetElevation >= PLAYER_MOVEMENT.landing.plungeFrom &&
            horizontalDistanceSquared(observer.sceneObject.position, position) <=
                AlertMarkerTracker.MARK_REACH_SQUARED
        );
    }
}

export class DamageNumberTracker extends HudTracker {
    private readonly unsubscribe: () => void;

    constructor(events: GameEvents, camera: Camera) {
        super(camera);
        this.unsubscribe = events.on(
            "hitLanded",
            ({ attacker, defender, point, outcome, impact }) => {
                if (attacker.team !== "player" && defender.team !== "player") return;
                store
                    .getState()
                    .hud.spawnDamageNumber(
                        point.x,
                        point.y + DAMAGE_NUMBER_SPAWN_HEIGHT,
                        point.z,
                        Math.round(outcome.damageDealt),
                        impact !== "light" || outcome.kind !== "damaged"
                    );
            }
        );
    }

    update(deltaSeconds: number): void {
        const hud = store.getState().hud;
        const frame = hud.frame;
        if (frame.activeDamageNumbers === 0) return;
        hud.ageDamageNumbers(deltaSeconds);

        const numbers = frame.damageNumbers;
        let remaining = frame.activeDamageNumbers;
        for (let index = 0; index < numbers.length && remaining > 0; index += 1) {
            const number = numbers[index];
            if (!number?.active) continue;

            number.onScreen = this.projectToScreen(
                number.worldX,
                number.worldY + number.age * DAMAGE_NUMBER_RISE_PER_SECOND,
                number.worldZ,
                HUD.damageNumberScreenMargin
            );
            number.screenX = this.screenX;
            number.screenY = this.screenY;
            remaining -= 1;
        }
    }

    dispose(): void {
        this.unsubscribe();
        store.getState().hud.ageDamageNumbers(Number.POSITIVE_INFINITY);
    }
}

export class InteractionPromptTracker implements IWorldEntity {
    readonly sceneObject = new Group();
    private readonly interactables = new Set<Interactable>();
    private readonly unsubscribe: () => void;
    private focused: Interactable | null = null;

    constructor(
        private readonly player: ICombatant,
        events: GameEvents
    ) {
        this.unsubscribe = events.on("interactRequested", ({ actor }) => {
            if (store.getState().hud.prompt?.action === "interact") this.focused?.interact(actor);
        });
    }

    track(interactable: Interactable): void {
        this.interactables.add(interactable);
    }

    update(): void {
        let nearest: Interactable | null = null;
        let nearestDistanceSquared = Number.POSITIVE_INFINITY;

        let label: string | null = null;
        const playerPosition = this.player.sceneObject.position;
        if (!this.player.isDead) {
            for (const interactable of this.interactables) {
                const distanceSquared = horizontalDistanceSquared(
                    playerPosition,
                    interactable.position
                );
                if (
                    distanceSquared > interactable.reach * interactable.reach ||
                    distanceSquared >= nearestDistanceSquared
                )
                    continue;
                const candidateLabel = interactable.promptLabel;
                if (candidateLabel === null) continue;
                nearest = interactable;
                nearestDistanceSquared = distanceSquared;
                label = candidateLabel;
                if (distanceSquared === 0) break;
            }
        }

        const hud = store.getState().hud;
        if (nearest !== this.focused) hud.setHudValue("reading", null);
        this.focused = nearest;
        hud.offerPrompt("interact", label);
    }

    dispose(): void {
        this.unsubscribe();
        this.interactables.clear();
        this.focused = null;
        const hud = store.getState().hud;
        hud.offerPrompt("interact", null);
        hud.setHudValue("reading", null);
    }
}

export function alertMarkerKindFor(meter: AwarenessMeter, isDead: boolean): AlertMarkerKind | null {
    if (isDead) return null;
    if (meter.phase === "alert")
        return meter.secondsInPhase < HUD.alertFlashSeconds ? "alert" : null;
    return meter.state === "suspicious" ? "suspicious" : null;
}

export function alertMarkerFillFor(meter: AwarenessMeter): number {
    return meter.phase === "searching" ? 1 : meter.awarenessLevel;
}

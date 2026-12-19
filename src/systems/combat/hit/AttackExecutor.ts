import { Vector3 } from "three";
import type { IMoveStateOutput } from "@/systems/combat/actions/MoveStateMachine";
import { createHitEvent, createHitPayload, emitHitLanded } from "@/events/CombatEvents";
import type { ICombatEventMap } from "@/events/CombatEvents";
import { isConnected } from "@/systems/combat/hit/HitResolver";
import { SweptHitDetector } from "@/systems/combat/hit/SweptHitDetector";
import { overlapsInterval } from "@/systems/combat/actions/MoveTimeline";
import { COMBAT_TIMING, FOCUS, HITSTOP } from "@/constants/combat";
import type {
    HitShape,
    ICombatant,
    IHitOutcome,
    IHitPayload,
    IHitWindow,
    IMoveDefinition,
    IParryResult,
    ICapsule,
    SwingDirection,
} from "@/types/combat";
import type { IWorldContext } from "@/types/world";

type CombatServices = Pick<IWorldContext, "combatRegistry" | "events" | "timeDilation">;

export interface IAttackOwner extends ICombatant {
    readonly attackPower: number;
    sampleHitShape(shape: HitShape, segment: ICapsule): boolean;
    onHitConfirmed(defender: ICombatant, outcome: IHitOutcome, move: IMoveDefinition): void;
    onAttackParried(defender: ICombatant, parry: IParryResult, swing: SwingDirection): void;
}

export class AttackExecutor {
    private readonly scratchSegment: ICapsule = {
        start: new Vector3(),
        end: new Vector3(),
        radius: 0,
    };

    private readonly scratchHitPoint = new Vector3();

    isWeaponStriking = false;

    private readonly owner: IAttackOwner;
    private readonly context: CombatServices;
    private readonly sweeps: SweptHitDetector[] = [];
    private usedSweepCount = 0;
    private readonly hitDefenders: ICombatant[] = [];
    private readonly payload: IHitPayload;
    private readonly hitEvent: ICombatEventMap["hitLanded"];
    private readonly sweptEvent: ICombatEventMap["weaponSwept"];
    private focusDamageScale = 1;
    private focusPoiseScale = 1;

    constructor(owner: IAttackOwner, context: CombatServices) {
        this.owner = owner;
        this.context = context;
        this.payload = createHitPayload(owner, false);
        this.hitEvent = createHitEvent(owner);
        this.sweptEvent = { attacker: owner, segment: this.scratchSegment, swingId: 0 };
    }

    begin(move: IMoveDefinition, focusPips: number): void {
        while (this.sweeps.length < move.hits.length) this.sweeps.push(new SweptHitDetector());
        for (let index = 0; index < this.usedSweepCount; index += 1) this.sweeps[index].begin();
        this.usedSweepCount = 0;
        this.sweptEvent.swingId += 1;

        this.focusDamageScale = 1 + focusPips * FOCUS.damagePerFocusPoint;
        this.focusPoiseScale = 1 + focusPips * FOCUS.poisePerFocusPoint;
        this.isWeaponStriking = false;
    }

    checkHitWindows(move: IMoveDefinition, output: IMoveStateOutput): void {
        this.isWeaponStriking = false;

        const windows = move.hits;
        const windowCount = Math.min(windows.length, this.sweeps.length);
        for (let index = 0; index < windowCount; index += 1) {
            const window = windows[index];
            if (!overlapsInterval(window, output.previousProgress, output.progress)) continue;

            if (window.shape.kind === "weapon") this.isWeaponStriking = true;
            if (!this.owner.sampleHitShape(window.shape, this.scratchSegment)) continue;
            this.context.events.emit("weaponSwept", this.sweptEvent);

            this.usedSweepCount = Math.max(this.usedSweepCount, index + 1);
            const count = this.sweeps[index].sweep(
                this.scratchSegment.start,
                this.scratchSegment.end,
                this.scratchSegment.radius,
                this.owner.team,
                this.context.combatRegistry,
                this.hitDefenders
            );

            for (let hit = 0; hit < count; hit += 1) {
                const defender = this.hitDefenders[hit];
                if (this.applyHitTo(defender, window, move, output.chargeLevel)) {
                    this.isWeaponStriking = false;
                    return;
                }
            }
        }
    }

    private applyHitTo(
        defender: ICombatant,
        window: IHitWindow,
        move: IMoveDefinition,
        chargeLevel: number
    ): boolean {
        const chargeMultiplier = 1 + chargeLevel * COMBAT_TIMING.chargeDamageBonus;
        const payload = this.payload;

        payload.moveId = move.id;
        payload.damage =
            this.owner.attackPower * window.damageScale * chargeMultiplier * this.focusDamageScale;
        payload.poiseDamage = window.poiseDamage * chargeMultiplier * this.focusPoiseScale;
        payload.impact = window.impact;
        payload.knockback = window.knockback;
        payload.parryable = window.parryable;
        payload.dodgeOnly = window.dodgeOnly;
        payload.swing = window.swing;
        payload.forcesStagger = window.forcesStagger;
        payload.nonLethalTo = window.nonLethalTo;
        payload.origin.copy(this.owner.position);

        const outcome = defender.receiveHit(payload);

        if (outcome.kind === "parried") {
            this.owner.onAttackParried(defender, outcome.parry, payload.swing);
            return true;
        }

        if (!isConnected(outcome)) return false;

        const hitstopFrames = HITSTOP.frames[window.impact];
        this.context.timeDilation.hitstop(this.owner, hitstopFrames.attacker);
        this.context.timeDilation.hitstop(defender, hitstopFrames.defender);

        this.scratchHitPoint
            .copy(this.scratchSegment.end)
            .lerp(defender.sceneObject.position, 0.35);
        emitHitLanded(
            this.context.events,
            this.hitEvent,
            defender,
            outcome,
            window.impact,
            this.scratchHitPoint
        );

        this.owner.onHitConfirmed(defender, outcome, move);
        return false;
    }
}

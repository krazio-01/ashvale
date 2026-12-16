import { Vector3 } from "three";
import { EnemyBehaviour } from "@/systems/enemyBehaviour/behaviours/EnemyBehaviour";
import type { IEnemyCombatBody } from "@/systems/enemyBehaviour/behaviours/EnemyBehaviour";
import type { AwarenessMeter } from "@/systems/enemyBehaviour/perception/AwarenessMeter";
import type {
    IEnemyAttack,
    IAttackThreat,
    IAttackThreatSource,
    ICombatant,
    IDefenseTactics,
} from "@/types/combat";
import type { AttackCoordinator } from "@/systems/combat/AttackCoordinator";
import { ENEMY_DEFENSE_MOVE_IDS } from "@/systems/combat/moveSets/enemyMoveBuilders";
import { ENGAGE_TACTICS, SPAM_TRACKER } from "@/constants/enemies";
import {
    countDownTimers,
    shortestAngleBetween,
    clamp,
    emptyArray,
    horizontalDistance,
    horizontalDistanceSquared,
    yawTowards,
    pointAtYaw,
} from "@/lib/helpers";

const RING_DEAD_ZONE_SQUARED = ENGAGE_TACTICS.ringDeadZone ** 2;
const RING_SETTLE_DISTANCE_SQUARED = ENGAGE_TACTICS.ringSettleDistance ** 2;

type Tactic = "close" | "circle" | "attack" | "retreat";

type EngageTarget = ICombatant & IAttackThreatSource;

type DefenseMove = "parry" | "evade";

type DefenseDecision = DefenseMove | "take";

class AttackPlanner {
    private static readonly REPEAT_WEIGHT_SCALE = 0.5;

    private readonly attacks: readonly IEnemyAttack[];
    private readonly random: () => number;
    private readonly cooldowns = new Map<string, number>();
    private readonly eligibleAttacks: IEnemyAttack[] = [];
    private readonly eligibleWeights: number[] = [];
    private lastAttackId: string | null = null;

    constructor(attacks: readonly IEnemyAttack[], random: () => number) {
        this.attacks = attacks;
        this.random = random;
    }

    tick(deltaSeconds: number, cooldownRate: number): void {
        countDownTimers(this.cooldowns, deltaSeconds * cooldownRate);
    }

    pick(gap: number): IEnemyAttack | null {
        let totalWeight = 0;
        const candidates = this.eligibleAttacks;
        const weights = this.eligibleWeights;
        let count = 0;
        for (const attack of this.attacks) {
            if (!this.isAvailable(attack, gap)) continue;
            const weight = this.weightOf(attack);
            candidates[count] = attack;
            weights[count] = weight;
            totalWeight += weight;
            count += 1;
        }
        if (totalWeight === 0) return null;

        let roll = this.random() * totalWeight;
        for (let index = 0; index < count; index += 1) {
            roll -= weights[index];
            if (roll < 0) return candidates[index];
        }
        return candidates[count - 1] ?? null;
    }

    commit(attack: IEnemyAttack): void {
        if (attack.cooldownSeconds > 0) this.cooldowns.set(attack.id, attack.cooldownSeconds);
        this.lastAttackId = attack.id;
    }

    private isAvailable(attack: IEnemyAttack, gap: number): boolean {
        return gap >= attack.range[0] && gap <= attack.range[1] && !this.cooldowns.has(attack.id);
    }

    private weightOf(attack: IEnemyAttack): number {
        return attack.id === this.lastAttackId
            ? attack.weight * AttackPlanner.REPEAT_WEIGHT_SCALE
            : attack.weight;
    }
}

class DefenseDecider {
    private static readonly REACT_BEFORE_HIT_SECONDS: Record<DefenseMove, number> = {
        parry: 0.15,
        evade: 0.2,
    };

    private static readonly HIT_HISTORY_CAPACITY = Math.ceil(
        SPAM_TRACKER.maxBonus / SPAM_TRACKER.bonusPerHit
    );

    private readonly tactics: IDefenseTactics;
    private readonly random: () => number;
    private readonly hitTimes = new Float64Array(DefenseDecider.HIT_HISTORY_CAPACITY);
    private firstRecentHit = 0;
    private recentHitCount = 0;
    private elapsed = 0;
    private trackedSerial = -1;
    private decision: DefenseDecision | null = null;
    private reactionDelayRemaining = 0;
    private hasReacted = false;

    constructor(tactics: IDefenseTactics, random: () => number) {
        this.tactics = tactics;
        this.random = random;
    }

    notifyLightHitLanded(): void {
        const capacity = this.hitTimes.length;
        const end = this.firstRecentHit + this.recentHitCount;
        this.hitTimes[end < capacity ? end : end - capacity] = this.elapsed;
        if (this.recentHitCount < capacity) this.recentHitCount += 1;
        else this.firstRecentHit = this.nextHitIndex(this.firstRecentHit);
    }

    tick(deltaSeconds: number, threat: IAttackThreat | null): DefenseMove | null {
        this.elapsed += deltaSeconds;
        this.expireOldHits();

        if (!threat) {
            this.trackedSerial = -1;
            this.decision = null;
            return null;
        }

        if (threat.moveSerial !== this.trackedSerial) {
            this.trackedSerial = threat.moveSerial;
            this.hasReacted = false;
            this.reactionDelayRemaining = this.tactics.reactionSeconds;
            this.decision = threat.secondsUntilHit < this.tactics.reactionSeconds ? "take" : null;
        }

        if (this.decision === null) {
            this.reactionDelayRemaining -= deltaSeconds;
            if (this.reactionDelayRemaining <= 0) this.decision = this.roll(threat);
        }

        const decision = this.decision;
        if (this.hasReacted || decision === null || decision === "take") return null;
        if (threat.secondsUntilHit > DefenseDecider.REACT_BEFORE_HIT_SECONDS[decision]) return null;

        this.hasReacted = true;
        return decision;
    }

    private expireOldHits(): void {
        const cutoff = this.elapsed - SPAM_TRACKER.windowSeconds;
        while (this.recentHitCount > 0 && this.hitTimes[this.firstRecentHit] < cutoff) {
            this.firstRecentHit = this.nextHitIndex(this.firstRecentHit);
            this.recentHitCount -= 1;
        }
    }

    private nextHitIndex(index: number): number {
        return index + 1 === this.hitTimes.length ? 0 : index + 1;
    }

    private roll(threat: IAttackThreat): DefenseDecision {
        const roll = this.random();
        if (!threat.parryable || threat.dodgeOnly)
            return roll < this.tactics.evadeChance ? "evade" : "take";

        const parryBonus = Math.min(
            SPAM_TRACKER.maxBonus,
            this.recentHitCount * SPAM_TRACKER.bonusPerHit
        );
        const parryChance = Math.min(1, this.tactics.parryChance + parryBonus);
        if (roll < parryChance) return "parry";
        return roll < parryChance + this.tactics.evadeChance ? "evade" : "take";
    }
}

export class EngageBehaviour extends EnemyBehaviour<IEnemyCombatBody> {
    private static readonly scratchRingPoint = new Vector3();

    private readonly target: EngageTarget;
    private readonly coordinator: AttackCoordinator;
    private readonly enemyId: string;
    private readonly planner: AttackPlanner;
    private readonly defense: DefenseDecider;
    private readonly cheapestTokenCost: number;
    private currentTactic: Tactic = "close";
    private plannedAttack: IEnemyAttack | null = null;
    private readonly comboSteps: string[] = [];
    private comboIndex = 0;
    private tacticChoiceRemaining = 0;
    private isRepositioning = true;

    constructor(
        body: IEnemyCombatBody,
        awareness: AwarenessMeter,
        target: EngageTarget,
        random: () => number,
        coordinator: AttackCoordinator,
        enemyId: string
    ) {
        super(body, awareness, random);
        this.target = target;
        this.coordinator = coordinator;
        this.enemyId = enemyId;
        const attacks = body.archetype.attacks;
        this.planner = new AttackPlanner(attacks, random);
        let cheapest = Number.POSITIVE_INFINITY;
        for (const attack of attacks) cheapest = Math.min(cheapest, attack.tokenCost);
        this.cheapestTokenCost = cheapest;
        this.defense = new DefenseDecider(body.archetype.tactics, random);
    }

    enter(): void {
        this.body.startFacingTarget();
        this.tacticChoiceRemaining = 0;
    }

    exit(): void {
        this.body.stopFacingTarget();
        this.coordinator.releaseRingSlot(this.enemyId);
        this.abandonCombo();
    }

    notifyLightHitLanded(): void {
        this.defense.notifyLightHitLanded();
    }

    tick(deltaSeconds: number): void {
        const body = this.body;
        const target = this.target;
        const tactics = body.archetype.tactics;
        const isFrenzied = body.healthFraction < tactics.frenzyBelowHealth;
        const isPunishWindow = target.isReeling;
        this.planner.tick(
            deltaSeconds,
            (isFrenzied ? 1 / tactics.frenzyCooldownScale : 1) *
                (isPunishWindow ? ENGAGE_TACTICS.punishCooldownRate : 1)
        );

        const threat = target.currentTarget?.id === this.enemyId ? target.attackThreat : null;
        const defenseMove = this.defense.tick(deltaSeconds, threat);
        if (defenseMove) {
            body.performMove(
                defenseMove === "parry"
                    ? ENEMY_DEFENSE_MOVE_IDS.parry
                    : ENEMY_DEFENSE_MOVE_IDS.dodge
            );
            return;
        }

        if (this.continueCombo()) return;

        const targetPosition = target.sceneObject.position;
        const targetRadius = target.bodyRadius;
        const gap =
            horizontalDistance(body.position, targetPosition) - body.bodyRadius - targetRadius;

        this.tacticChoiceRemaining -= deltaSeconds;
        if (
            this.tacticChoiceRemaining <= 0 ||
            (isPunishWindow && this.currentTactic !== "attack")
        ) {
            this.currentTactic = this.chooseTactic(gap);
            this.tacticChoiceRemaining = ENGAGE_TACTICS.tacticChoiceSeconds;
        }

        if (this.currentTactic !== "circle") this.coordinator.releaseRingSlot(this.enemyId);
        this.performTactic(this.currentTactic, gap, targetPosition, targetRadius);
    }

    private chooseTactic(gap: number): Tactic {
        const isTargetInFinisher = this.target.isInFinisher;
        const attack = this.planner.pick(gap);
        if (
            attack !== null &&
            this.coordinator.canTakeAttackToken(attack.tokenCost, isTargetInFinisher)
        ) {
            this.plannedAttack = attack;
            return "attack";
        }
        const retreatRange = this.body.archetype.tactics.retreatRange;
        if (retreatRange > 0 && gap < retreatRange) return "retreat";
        if (!this.coordinator.canTakeAttackToken(this.cheapestTokenCost, isTargetInFinisher))
            return "circle";
        return "close";
    }

    private performTactic(
        tactic: Tactic,
        gap: number,
        targetPosition: Vector3,
        targetRadius: number
    ): void {
        while (tactic === "attack") {
            if (this.tryStartPlannedAttack(gap)) return;
            tactic = this.chooseTactic(gap);
            this.currentTactic = tactic;
        }

        const body = this.body;
        const combatSpeed = body.archetype.combatSpeed;
        switch (tactic) {
            case "retreat":
                body.moveAwayFrom(targetPosition, combatSpeed);
                return;
            case "close": {
                const strikingDistance =
                    body.bodyRadius +
                    targetRadius +
                    body.archetype.tactics.preferredRange * ENGAGE_TACTICS.closeStopFraction;
                body.moveTowards(targetPosition, combatSpeed, strikingDistance, targetRadius);
                return;
            }
            case "circle":
                this.circleTarget(gap, targetPosition, targetRadius);
                return;
        }
    }

    private circleTarget(gap: number, targetPosition: Vector3, targetRadius: number): void {
        const body = this.body;
        const bearing = yawTowards(targetPosition, body.position);
        const slotAngle = this.coordinator.claimRingAngle(this.enemyId, bearing);
        const heldGap = clamp(gap, ENGAGE_TACTICS.waitingMinGap, ENGAGE_TACTICS.waitingGap);
        const ringRadius = heldGap + body.bodyRadius + targetRadius;
        const orbitSpeed = body.archetype.combatSpeed * ENGAGE_TACTICS.circleSpeedFraction;
        const slotPoint = pointAtYaw(
            targetPosition,
            slotAngle,
            ringRadius,
            EngageBehaviour.scratchRingPoint
        );
        const slotErrorSquared = horizontalDistanceSquared(body.position, slotPoint);
        if (slotErrorSquared > RING_DEAD_ZONE_SQUARED) this.isRepositioning = true;
        else if (slotErrorSquared <= RING_SETTLE_DISTANCE_SQUARED) this.isRepositioning = false;
        if (!this.isRepositioning) {
            body.holdStill();
            return;
        }

        const maxAngleStep = (orbitSpeed * ENGAGE_TACTICS.orbitLookaheadSeconds) / ringRadius;
        const angle =
            bearing + clamp(shortestAngleBetween(bearing, slotAngle), -maxAngleStep, maxAngleStep);
        pointAtYaw(targetPosition, angle, ringRadius, EngageBehaviour.scratchRingPoint);
        body.moveTowards(EngageBehaviour.scratchRingPoint, orbitSpeed, 0);
    }

    private tryStartPlannedAttack(gap: number): boolean {
        const body = this.body;
        const attack = this.plannedAttack;
        const isTargetInFinisher = this.target.isInFinisher;
        if (
            !attack ||
            gap < attack.range[0] ||
            gap > attack.range[1] ||
            !this.coordinator.canTakeAttackToken(attack.tokenCost, isTargetInFinisher)
        )
            return false;

        body.holdStill();
        if (!body.performMove(attack.openingMove)) return true;

        this.rollCombo(attack);
        this.coordinator.tryTakeAttackToken(
            this.enemyId,
            attack.tokenCost,
            this.comboSteps.length - 1,
            isTargetInFinisher
        );
        this.planner.commit(attack);
        this.plannedAttack = null;
        this.currentTactic = "close";
        this.tacticChoiceRemaining = ENGAGE_TACTICS.tacticChoiceSeconds;
        return true;
    }

    private rollCombo(attack: IEnemyAttack): void {
        const steps = this.comboSteps;
        emptyArray(steps);
        steps.push(attack.openingMove);
        for (const next of attack.chain) {
            if (this.random() >= attack.continueChance) break;
            steps.push(next);
        }
        this.comboIndex = 0;
    }

    private continueCombo(): boolean {
        const steps = this.comboSteps;
        if (steps.length === 0) return false;

        if (this.body.activeMoveId !== steps[this.comboIndex]) {
            this.abandonCombo();
            return false;
        }

        const next = steps[this.comboIndex + 1];
        if (next !== undefined && this.body.performMove(next)) this.comboIndex += 1;
        return true;
    }

    private abandonCombo(): void {
        if (this.comboIndex < this.comboSteps.length - 1)
            this.coordinator.dropComboExtension(this.enemyId);
        emptyArray(this.comboSteps);
    }
}

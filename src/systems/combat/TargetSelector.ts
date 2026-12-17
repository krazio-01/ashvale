import type { Vector3 } from "three";
import { COMBAT_MOVEMENT, PLANAR_REJECT_MARGIN, TARGETING } from "@/constants/combat";
import { horizontalDistanceSquared } from "@/lib/helpers";
import type { ICombatant } from "@/types/combat";

function signedAngleTo(origin: Vector3, facing: Vector3, point: Vector3): number {
    const dx = point.x - origin.x;
    const dz = point.z - origin.z;
    return Math.atan2(facing.x * dz - facing.z * dx, facing.x * dx + facing.z * dz);
}

function scoreCandidate(
    origin: Vector3,
    facing: Vector3,
    candidate: ICombatant,
    maxRange: number,
    rejectDistanceSquared: number,
    minDot: number
): number {
    const point = candidate.sceneObject.position;
    const dx = point.x - origin.x;
    const dz = point.z - origin.z;
    const distanceSquared = dx * dx + dz * dz;
    if (distanceSquared > rejectDistanceSquared) return Number.NEGATIVE_INFINITY;

    const distance = Math.sqrt(distanceSquared);
    if (distance > maxRange) return Number.NEGATIVE_INFINITY;
    if (distance < COMBAT_MOVEMENT.minimumPlanarLength)
        return TARGETING.angleWeight + TARGETING.distanceWeight;

    const dot = (dx * facing.x + dz * facing.z) / distance;
    if (dot < minDot) return Number.NEGATIVE_INFINITY;

    return (
        TARGETING.angleWeight * dot +
        TARGETING.distanceWeight * (1 - distance / maxRange) +
        (candidate.isAttacking ? TARGETING.threatBonus : 0)
    );
}

export function selectTarget(
    origin: Vector3,
    facing: Vector3,
    candidates: readonly ICombatant[],
    maxRange: number,
    minDot: number
): ICombatant | null {
    const rejectDistanceSquared = maxRange * maxRange * PLANAR_REJECT_MARGIN;
    let best: ICombatant | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (const candidate of candidates) {
        if (candidate.isDead) continue;

        const score = scoreCandidate(
            origin,
            facing,
            candidate,
            maxRange,
            rejectDistanceSquared,
            minDot
        );

        if (score > bestScore) {
            best = candidate;
            bestScore = score;
        }
    }

    return best;
}

export function cycleTarget(
    origin: Vector3,
    facing: Vector3,
    current: ICombatant | null,
    candidates: readonly ICombatant[],
    step: 1 | -1,
    maxRange: number
): ICombatant | null {
    const currentAngle = current ? signedAngleTo(origin, facing, current.sceneObject.position) : 0;
    let chosen: ICombatant | null = null;
    let chosenGap = Number.POSITIVE_INFINITY;
    const maxRangeSquared = maxRange * maxRange;

    for (const candidate of candidates) {
        if (candidate.isDead || candidate === current) continue;

        const position = candidate.sceneObject.position;
        if (horizontalDistanceSquared(origin, position) > maxRangeSquared) continue;

        const gap = (signedAngleTo(origin, facing, position) - currentAngle) * step;
        if (gap > 0 && gap < chosenGap) {
            chosen = candidate;
            chosenGap = gap;
        }
    }

    if (chosen) return chosen;
    return current && !current.isDead ? current : null;
}

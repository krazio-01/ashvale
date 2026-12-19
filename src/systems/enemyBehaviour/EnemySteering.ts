import type { Vector3 } from "three";
import type { CombatRegistry } from "@/systems/combat/CombatRegistry";
import { ENEMY_STEERING, OBSTACLE_PROBE } from "@/constants/enemies";
import { COMBAT_MOVEMENT, PLANAR_REJECT_MARGIN } from "@/constants/combat";
import {
    shortestAngleBetween,
    yawFromDirection,
    forwardFromYaw,
    horizontalLength,
} from "@/lib/helpers";
import type { ICombatant } from "@/types/combat";

const OBSTACLE_TURNS = Array.from({ length: ENEMY_STEERING.avoidanceAttempts }, (_, index) => {
    const angle = (index + 1) * ENEMY_STEERING.avoidanceTurnStep;
    return { angle, cosine: Math.cos(angle), sine: Math.sin(angle) };
});

interface ISteeringBody extends ICombatant {
    readonly bodyRadius: number;
    readonly position: Vector3;
    isObstacleAhead(directionX: number, directionZ: number, distance: number): boolean;
}

export class EnemySteering {
    private static readonly scratchTeammates: ICombatant[] = [];

    private readonly body: ISteeringBody;
    private readonly registry: CombatRegistry;
    private avoidanceSide = 0;
    private probeAgeSeconds = Number.POSITIVE_INFINITY;
    private probedHeading = 0;
    private probedLookahead = 0;
    private avoidanceTurn: number | null = 0;

    constructor(body: ISteeringBody, registry: CombatRegistry) {
        this.body = body;
        this.registry = registry;
    }

    tick(deltaSeconds: number): void {
        this.probeAgeSeconds += deltaSeconds;
    }

    steer(direction: Vector3, speed: number, clearDistance: number): void {
        this.addTeammateSeparation(direction);
        const length = horizontalLength(direction);
        if (length < COMBAT_MOVEMENT.minimumPlanarLength) {
            direction.set(0, 0, 0);
            return;
        }

        if (!(length <= 1)) direction.divideScalar(length);
        this.steerAroundObstacles(direction, speed, clearDistance);
        direction.multiplyScalar(speed);
    }

    private addTeammateSeparation(direction: Vector3): void {
        let separationX = 0;
        let separationZ = 0;
        const body = this.body;
        const position = body.position;
        const ownRadius = body.bodyRadius;
        const { separationMargin, maximumSeparationPush, separationStrength } = ENEMY_STEERING;
        const minimumLength = COMBAT_MOVEMENT.minimumPlanarLength;
        const teammates = this.registry.collectTeammates(
            body.team,
            position,
            ownRadius * 2 + separationMargin,
            EnemySteering.scratchTeammates
        );

        for (const teammate of teammates) {
            if (teammate === body) continue;

            const teammatePosition = teammate.sceneObject.position;
            const offsetX = position.x - teammatePosition.x;
            const offsetZ = position.z - teammatePosition.z;
            const comfortable = ownRadius + teammate.bodyRadius + separationMargin;
            const offsetSquared = offsetX * offsetX + offsetZ * offsetZ;
            if (offsetSquared > comfortable * comfortable * PLANAR_REJECT_MARGIN) continue;

            const distance = Math.sqrt(offsetSquared);
            if (distance >= comfortable || distance < minimumLength) continue;

            const intrusion = Math.min(
                maximumSeparationPush,
                (comfortable - distance) / separationMargin
            );
            const push = intrusion * separationStrength;
            separationX += (offsetX / distance) * push;
            separationZ += (offsetZ / distance) * push;
        }

        direction.x += separationX;
        direction.z += separationZ;
    }

    private steerAroundObstacles(direction: Vector3, speed: number, clearDistance: number): void {
        const lookahead = Math.min(
            speed * ENEMY_STEERING.obstacleLookaheadSeconds,
            Math.max(0, clearDistance - ENEMY_STEERING.separationMargin)
        );
        if (lookahead <= 0) {
            this.avoidanceSide = 0;
            this.probeAgeSeconds = Number.POSITIVE_INFINITY;
            return;
        }

        const heading = yawFromDirection(direction.x, direction.z);
        const isProbeStale =
            this.probeAgeSeconds >= OBSTACLE_PROBE.cacheSeconds ||
            lookahead > this.probedLookahead * OBSTACLE_PROBE.reprobeLookaheadGrowth ||
            Math.abs(shortestAngleBetween(this.probedHeading, heading)) >
                OBSTACLE_PROBE.reprobeHeadingChange;
        if (isProbeStale) {
            const length = horizontalLength(direction);
            this.avoidanceTurn = this.probeAvoidanceTurn(
                direction.x / length,
                direction.z / length,
                lookahead
            );
            this.probeAgeSeconds = 0;
            this.probedHeading = heading;
            this.probedLookahead = lookahead;
            if (this.avoidanceTurn) forwardFromYaw(heading + this.avoidanceTurn, direction, length);
            return;
        }

        const turn = this.avoidanceTurn;
        if (turn) forwardFromYaw(heading + turn, direction, horizontalLength(direction));
    }

    private probeAvoidanceTurn(
        forwardX: number,
        forwardZ: number,
        lookahead: number
    ): number | null {
        if (!this.body.isObstacleAhead(forwardX, forwardZ, lookahead)) {
            this.avoidanceSide = 0;
            return 0;
        }

        const firstSide = this.avoidanceSide === 0 ? 1 : this.avoidanceSide;

        for (const { angle, cosine, sine } of OBSTACLE_TURNS) {
            for (let sideIndex = 0; sideIndex < 2; sideIndex += 1) {
                const side = sideIndex === 0 ? firstSide : -firstSide;
                const signedSine = sine * side;
                const steeredX = forwardX * cosine + forwardZ * signedSine;
                const steeredZ = -forwardX * signedSine + forwardZ * cosine;
                if (this.body.isObstacleAhead(steeredX, steeredZ, lookahead)) continue;

                this.avoidanceSide = side;
                return angle * side;
            }
        }
        return null;
    }
}

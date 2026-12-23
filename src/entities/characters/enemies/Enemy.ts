import { Mesh, Vector3 } from "three";
import type { IUniform, Material, Vector3Tuple } from "three";
import { CombatCharacter } from "@/entities/characters/combatCharacter/CombatCharacter";
import { enemyCombatLocomotion, enemyRelaxedLocomotion } from "@/entities/characters/locomotion";
import { BehaviourSelector } from "@/systems/enemyBehaviour/behaviours/EnemyBehaviour";
import type { IEnemyCombatBody } from "@/systems/enemyBehaviour/behaviours/EnemyBehaviour";
import { EngageBehaviour } from "@/systems/enemyBehaviour/behaviours/CombatBehaviours";
import {
    InvestigateBehaviour,
    SearchBehaviour,
    ReturnHomeBehaviour,
    PatrolBehaviour,
} from "@/systems/enemyBehaviour/behaviours/AmbientBehaviours";
import { EnemySteering } from "@/systems/enemyBehaviour/EnemySteering";
import { EnemyPerception } from "@/systems/enemyBehaviour/perception/EnemyPerception";
import { MaterialOverride } from "@/systems/effects/Effects";
import type { IEnemyArchetype, AwarenessState, ICombatant, IHitPayload } from "@/types/combat";
import { IDLE_VARIATION } from "@/constants/characters";
import { ENEMY_MOVEMENT, SIGHT } from "@/constants/enemies";
import { COMBAT_MOVEMENT } from "@/constants/combat";
import { HUD } from "@/constants/ui";
import { alertMarkerFillFor, alertMarkerKindFor } from "@/world/HudTrackers";
import type { IAlertMarkerSource } from "@/world/HudTrackers";
import {
    horizontalDirection,
    horizontalDistanceSquared,
    moveTowards,
    randomOffset,
} from "@/lib/helpers";
import type { AlertMarkerKind } from "@/types/ui";
import type { IWorldContext } from "@/types/world";
import type { MaterialLibrary } from "@/world/assets/MaterialLibrary";
import type { IMotorSpec } from "@/types/physics";
import { TRANSITION } from "@/constants/placement";
import { ERRORS } from "@/constants/strings";
import { store } from "@/store/store";
import { worldTierOf } from "@/store/settingsSlice";

interface IEnemyOptions {
    id: string;
    archetype: IEnemyArchetype;
    context: IWorldContext;
    spawnPosition: Vector3Tuple;
    spawnYaw: number;
    player: CombatCharacter | null;
    wakeZone: { center: Vector3Tuple; radius: number } | null;
}

interface IEnemyBrain {
    readonly perception: EnemyPerception;
    readonly engageBehaviour: EngageBehaviour;
    readonly behaviourSelector: BehaviourSelector;
}

interface IEnemyWakeZone {
    readonly x: number;
    readonly z: number;
    readonly radiusSquared: number;
}

interface IFadePart {
    readonly materialOverride: MaterialOverride;
    readonly meshes: readonly Mesh[];
}

class DrawFade {
    private readonly fade: IUniform<number> = { value: 0 };
    private readonly layers: { materialOverride: MaterialOverride; copies: Material[] }[];
    private isShowing = false;

    constructor(
        private readonly materialLibrary: MaterialLibrary,
        parts: readonly IFadePart[]
    ) {
        this.layers = parts.map(({ materialOverride, meshes }) => {
            const copies = meshes.map((mesh) =>
                materialLibrary.createObjectFadeCopy(mesh.material, {
                    look: "dither",
                    amount: this.fade,
                })
            );
            materialOverride.reserve(copies);
            return { materialOverride, copies };
        });
    }

    step(deltaSeconds: number, isInRange: boolean): boolean {
        const target = isInRange ? 1 : 0;
        const current = this.fade.value;
        if (current === target) return current > 0;

        const alpha = moveTowards(current, target, deltaSeconds / TRANSITION.fadeSeconds);
        this.fade.value = alpha;
        const isFading = alpha > 0 && alpha < 1;
        if (isFading !== this.isShowing) {
            for (const { materialOverride, copies } of this.layers) {
                if (isFading) materialOverride.apply(copies);
                else materialOverride.release(copies);
            }
            this.isShowing = isFading;
        }
        return alpha > 0;
    }

    dispose(): void {
        for (const { materialOverride, copies } of this.layers) {
            if (this.isShowing) materialOverride.release(copies);
            for (const copy of copies) this.materialLibrary.release(copy);
        }
        this.isShowing = false;
    }
}

export class Enemy extends CombatCharacter implements IEnemyCombatBody, IAlertMarkerSource {
    readonly archetype: IEnemyArchetype;

    readonly home: Vector3;
    private readonly player: CombatCharacter | null;
    private readonly steering: EnemySteering;
    private wakeZone: IEnemyWakeZone | null;
    private readonly brain: IEnemyBrain | null;
    private hasStoppedDeciding = false;
    private readonly drawDistanceSquared =
        worldTierOf(store.getState().settings.values).enemyDrawDistance ** 2;
    private readonly drawFade: DrawFade;

    constructor(options: IEnemyOptions) {
        const { id, archetype, context, spawnPosition, spawnYaw, player, wakeZone } = options;
        const model = context.assetLibrary.getSkinnedModel(archetype.modelPath);
        if (!model) throw new Error(ERRORS.assetNotLoaded("enemy model", archetype.modelPath));

        super({
            id,
            team: "enemy",
            rank: archetype.rank,
            context,
            model,
            motor: Enemy.createMotor(archetype),
            vitals: archetype.vitals,
            moveSet: archetype.moveSet,
            freeLocomotion: enemyRelaxedLocomotion(
                archetype.height,
                IDLE_VARIATION.relaxedDelaySeconds *
                    (1 + randomOffset(Math.random, IDLE_VARIATION.delayJitter))
            ),
            strafeLocomotion: enemyCombatLocomotion(archetype.height),
            victimRig: archetype.victimRig,
            turnSmoothing: ENEMY_MOVEMENT.turnSmoothing,
            modelYawOffset: 0,
            spawnPosition,
            spawnYaw,
            hitEffect: "hitFlash",
        });

        this.archetype = archetype;
        if (archetype.weapon) this.equipWeapon(archetype.weapon);
        const weaponMeshes: Mesh[] = [];
        this.weapon?.model.traverse((object) => {
            if (object instanceof Mesh) weaponMeshes.push(object);
        });
        this.drawFade = new DrawFade(context.materialLibrary, [
            { materialOverride: this.materialOverride, meshes: this.renderMeshes },
            { materialOverride: new MaterialOverride(weaponMeshes), meshes: weaponMeshes },
        ]);
        this.home = new Vector3().fromArray(spawnPosition);
        this.player = player;
        this.steering = new EnemySteering(this, context.combatRegistry);
        this.wakeZone = wakeZone && {
            x: wakeZone.center[0],
            z: wakeZone.center[2],
            radiusSquared: wakeZone.radius ** 2,
        };
        this.brain = player ? this.createBrain(player, context, id) : null;
    }

    get attackPower(): number {
        return this.archetype.attackPower;
    }

    get awareness(): AwarenessState {
        if (this.archetype.alwaysAware) return "alert";
        return this.brain?.perception.awareness.state ?? "unaware";
    }

    get displayName(): string {
        return this.archetype.label;
    }

    get canBeCounterKilled(): boolean {
        return this.archetype.counterKillable;
    }

    get eyeHeight(): number {
        return this.archetype.height * SIGHT.eyeHeightFraction;
    }

    get alertMarkerHeight(): number {
        return this.archetype.height * HUD.alertMarkerLift;
    }

    get alertMarkerKind(): AlertMarkerKind | null {
        return this.brain ? alertMarkerKindFor(this.brain.perception.awareness, this.isDead) : null;
    }

    get alertMarkerFill(): number {
        return this.brain ? alertMarkerFillFor(this.brain.perception.awareness) : 0;
    }

    moveTowards(point: Vector3, speed: number, stopDistance: number, pointRadius = 0): number {
        const distance = horizontalDirection(this.position, point, this.desiredVelocity);
        if (distance <= stopDistance || distance < COMBAT_MOVEMENT.minimumPlanarLength) {
            this.holdStill();
            return distance;
        }

        this.steer(speed, distance - this.bodyRadius - pointRadius);
        return distance;
    }

    moveAwayFrom(point: Vector3, speed: number): void {
        const distance = horizontalDirection(point, this.position, this.desiredVelocity);
        if (distance < COMBAT_MOVEMENT.minimumPlanarLength) {
            this.holdStill();
            return;
        }

        this.steer(speed, Number.POSITIVE_INFINITY);
    }

    holdStill(): void {
        this.desiredVelocity.set(0, 0, 0);
        this.steer(this.archetype.patrolSpeed, 0);
    }

    setFacingYaw(yaw: number): void {
        this.facingYaw = yaw;
    }

    startFacingTarget(): void {
        this.facesTarget = true;
        this.target = this.player;
    }

    stopFacingTarget(): void {
        this.facesTarget = false;
    }

    performMove(moveId: string): boolean {
        this.target = this.player;
        return this.moveStateMachine.startMove(moveId);
    }

    protected override updateDrawFade(deltaSeconds: number): boolean {
        const player = this.player;
        const isInRange =
            !player ||
            horizontalDistanceSquared(player.sceneObject.position, this.sceneObject.position) <=
                this.drawDistanceSquared;
        return this.drawFade.step(deltaSeconds, isInRange);
    }

    protected decideActions(deltaSeconds: number): void {
        this.steering.tick(deltaSeconds);
        const brain = this.brain;
        if (!brain || this.isDormant()) return;

        brain.perception.tick(deltaSeconds);
        brain.behaviourSelector.tick(brain.perception.awareness.phase, deltaSeconds);
    }

    protected onDamaged(payload: IHitPayload): void {
        this.wakeZone = null;
        const brain = this.brain;
        if (!brain) return;

        brain.perception.notifyDamaged(payload.origin);
        if (payload.impact === "light") brain.engageBehaviour.notifyLightHitLanded();
    }

    protected onParrySucceeded(attacker: ICombatant): void {
        this.target = attacker;
        this.moveStateMachine.startMove(this.archetype.counterAttackMove, true);
    }

    protected onKilled(): void {
        this.stopDeciding();
    }

    override dispose(): void {
        this.stopDeciding();
        this.drawFade.dispose();
        super.dispose();
    }

    private static createMotor(archetype: IEnemyArchetype): IMotorSpec {
        return {
            height: archetype.height,
            radius: archetype.radius,
            ...ENEMY_MOVEMENT.motor,
            pushesDynamicBodies: false,
        };
    }

    private createBrain(
        player: CombatCharacter,
        context: IWorldContext,
        enemyId: string
    ): IEnemyBrain {
        const random = Math.random;
        const perception = new EnemyPerception(
            this,
            player,
            context.physicsWorld,
            this.motor.collider,
            context.events
        );
        const awareness = perception.awareness;
        const engageBehaviour = new EngageBehaviour(
            this,
            awareness,
            player,
            random,
            context.attackCoordinator,
            enemyId
        );

        return {
            perception,
            engageBehaviour,
            behaviourSelector: new BehaviourSelector({
                unaware: new PatrolBehaviour(this, awareness, random),
                suspicious: new InvestigateBehaviour(this, awareness, random),
                alert: engageBehaviour,
                searching: new SearchBehaviour(this, awareness, random),
                returning: new ReturnHomeBehaviour(this, awareness, random),
            }),
        };
    }

    private steer(speed: number, clearance: number): void {
        this.steering.steer(this.desiredVelocity, speed, clearance);
    }

    private isDormant(): boolean {
        const wakeZone = this.wakeZone;
        if (!wakeZone) return false;

        const player = this.player;
        if (
            !player ||
            horizontalDistanceSquared(player.sceneObject.position, wakeZone) >
                wakeZone.radiusSquared
        )
            return true;

        this.wakeZone = null;
        return false;
    }

    private stopDeciding(): void {
        if (this.hasStoppedDeciding) return;
        this.hasStoppedDeciding = true;
        const brain = this.brain;
        if (!brain) return;

        brain.behaviourSelector.stop();
        brain.perception.dispose();
    }
}

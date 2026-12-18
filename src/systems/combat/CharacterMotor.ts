import RAPIER from "@dimforge/rapier3d-compat";
import type {
    Capsule,
    Collider,
    KinematicCharacterController,
    RigidBody,
    World as PhysicsWorld,
} from "@dimforge/rapier3d-compat";
import { Vector3 } from "three";
import type { Vector3Tuple } from "three";
import { BODY_CONTACT, KNOCKBACK_DECAY } from "@/constants/combat";
import { COLLISION_GROUPS, COLLISION_LAYERS, WORLD } from "@/constants/world";
import { AXIS_DIRECTIONS } from "@/lib/groundBoxes";
import { smoothingFactor, horizontalLength, clamp } from "@/lib/helpers";
import { castSurfaceRay, isInLayer } from "@/systems/physics/RapierWorld";
import type {
    ContactKind,
    ILedgeProbe,
    ILedgeReach,
    IMotorLaunch,
    IMotorSpec,
    IMotorStepRequest,
    IRunnableWallProbe,
    ISurfaceHit,
    IVector3,
} from "@/types/physics";

const FOOTPRINT_OFFSETS: readonly [number, number][] = [[0, 0], ...AXIS_DIRECTIONS];

const WALL_CONTACTS: ReadonlySet<ContactKind> = new Set(["wall", "runnableWall"]);

const WALL_GRACE_CONTACTS: ReadonlySet<ContactKind> = new Set(["wall", "runnableWall", "ledge"]);

interface IMotorContact {
    movedFraction: number;
    isHeadOn: boolean;
    touchesGround: boolean;
    readonly resolvedVelocity: Vector3;
    kind: ContactKind;
    readonly normal: Vector3;
    drop: number;
    ledge: Readonly<ILedgeReach> | null;
    runnableWall: Readonly<Vector3> | null;
}

export class CharacterMotor {
    private static readonly REST_EPSILON = 1e-4;

    private static readonly UPRIGHT = { x: 0, y: 0, z: 0, w: 1 };

    private static readonly DOWN = { x: 0, y: -1, z: 0 };

    readonly collider: Collider;
    readonly velocity = new Vector3();
    readonly renderPosition = new Vector3();
    private readonly touchedGroundNormal = new Vector3(0, 1, 0);
    private readonly walkableContactY: number;
    private readonly slopeReach: number;
    private readonly halfHeight: number;

    private readonly physicsWorld: PhysicsWorld;
    private readonly rigidBody: RigidBody;
    private readonly controller: KinematicCharacterController;
    private readonly spec: IMotorSpec;
    private readonly knockback = new Vector3();
    private readonly previousPosition = new Vector3();
    private readonly simulatedPosition = new Vector3();
    private readonly movementRequest = { x: 0, y: 0, z: 0 };
    private readonly nextTranslation = { x: 0, y: 0, z: 0 };
    private readonly resolvedMovement = { x: 0, y: 0, z: 0 };
    private readonly physicsTranslation = { x: 0, y: 0, z: 0 };
    private readonly probeRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    private readonly probeOrigin: IVector3 = { x: 0, y: 0, z: 0 };
    private readonly probeDirection: IVector3 = { x: 0, y: 0, z: 0 };
    private readonly probeHit: ISurfaceHit = {
        distance: 0,
        point: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 0 },
        groups: 0,
    };
    private readonly standShape: Capsule;
    private readonly standPoint: IVector3 = { x: 0, y: 0, z: 0 };
    private ledgeProbe: Readonly<ILedgeProbe> | null = null;
    private readonly ledgeReach: ILedgeReach = {
        stand: new Vector3(),
        normal: new Vector3(),
        height: 0,
    };
    private readonly runnableWallNormal = new Vector3();
    private readonly collisionScratch = new RAPIER.CharacterCollision();
    private readonly contactState: IMotorContact = {
        movedFraction: 1,
        isHeadOn: false,
        touchesGround: false,
        resolvedVelocity: new Vector3(),
        kind: "none",
        normal: new Vector3(0, 1, 0),
        drop: 0,
        ledge: null,
        runnableWall: null,
    };
    private autostepEnabled = true;
    private collisionEnabled = true;
    private verticalVelocity = 0;
    private grounded = false;
    private secondsSinceWall = Number.POSITIVE_INFINITY;
    private secondsAirborne = 0;

    private hasLaunchedSinceGround = false;
    private kindBeforeLedge: ContactKind = "none";
    private takeoffY: number;
    private pendingLandingDrop = -1;

    constructor(physicsWorld: PhysicsWorld, spec: IMotorSpec, spawn: Vector3Tuple) {
        this.physicsWorld = physicsWorld;
        this.spec = spec;
        this.halfHeight = spec.height / 2;

        const [x, y, z] = spawn;
        this.previousPosition.set(x, y, z);
        this.simulatedPosition.set(x, y, z);
        this.renderPosition.set(x, y, z);
        this.takeoffY = y;
        this.walkableContactY = Math.cos(spec.maxSlopeClimbAngle);
        this.slopeReach =
            spec.snapToGroundDistance +
            spec.radius * (1 / this.walkableContactY - 1) +
            spec.colliderOffset;

        this.rigidBody = physicsWorld.createRigidBody(
            RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(x, y, z)
        );

        const cylinderHalf = Math.max(spec.height - spec.radius * 2, 0) / 2;
        this.standShape = new RAPIER.Capsule(cylinderHalf, spec.radius);
        this.collider = physicsWorld.createCollider(
            RAPIER.ColliderDesc.capsule(cylinderHalf, spec.radius).setCollisionGroups(
                COLLISION_GROUPS.character
            ),
            this.rigidBody
        );

        this.controller = physicsWorld.createCharacterController(spec.colliderOffset);
        this.controller.setUp({ x: 0, y: 1, z: 0 });
        this.controller.setMaxSlopeClimbAngle(spec.maxSlopeClimbAngle);
        this.controller.setMinSlopeSlideAngle(spec.minSlopeSlideAngle);
        this.controller.enableAutostep(spec.autostepMaxHeight, spec.autostepMinWidth, true);
        this.controller.enableSnapToGround(spec.snapToGroundDistance);
        this.controller.setApplyImpulsesToDynamicBodies(spec.pushesDynamicBodies);
    }

    get contact(): Readonly<IMotorContact> {
        return this.contactState;
    }

    get isGrounded(): boolean {
        return this.grounded;
    }

    get secondsSinceWalkingOff(): number {
        return this.hasLaunchedSinceGround ? Number.POSITIVE_INFINITY : this.secondsAirborne;
    }

    get position(): Vector3 {
        return this.simulatedPosition;
    }

    get feetElevation(): number {
        return this.simulatedPosition.y - this.halfHeight;
    }

    get isCollidable(): boolean {
        return this.collisionEnabled;
    }

    disableCollision(): void {
        this.collisionEnabled = false;
        this.collider.setEnabled(false);
        this.knockback.set(0, 0, 0);
        this.contactState.kind = "none";
        this.contactState.ledge = null;
    }

    enableCollision(): void {
        this.collisionEnabled = true;
        this.collider.setEnabled(true);
        this.restartVertical();
    }

    step(deltaSeconds: number, request: Readonly<IMotorStepRequest>): void {
        this.previousPosition.copy(this.simulatedPosition);
        this.contactState.movedFraction = 1;
        this.contactState.isHeadOn = false;
        this.contactState.resolvedVelocity.set(0, 0, 0);
        if (deltaSeconds <= 0 || !this.isCollidable) return;

        this.secondsAirborne = this.grounded ? 0 : this.secondsAirborne + deltaSeconds;
        if (this.grounded) this.hasLaunchedSinceGround = false;

        const isSettled = this.grounded && this.verticalVelocity <= 0;
        if (isSettled) this.verticalVelocity = 0;

        this.verticalVelocity = Math.max(
            this.verticalVelocity + WORLD.gravity * request.gravityScale * deltaSeconds,
            this.spec.terminalVelocity
        );

        const { desiredVelocity, displacement } = request;
        const changeX = desiredVelocity.x - this.velocity.x;
        const changeZ = desiredVelocity.z - this.velocity.z;
        if (changeX !== 0 || changeZ !== 0) {
            const approach = this.grounded
                ? smoothingFactor(this.spec.groundResponse, deltaSeconds)
                : Math.min(
                      1,
                      (this.spec.airAccelerationPerHeight * this.spec.height * deltaSeconds) /
                          Math.max(
                              Math.sqrt(changeX * changeX + changeZ * changeZ),
                              CharacterMotor.REST_EPSILON
                          )
                  );
            this.velocity.x += changeX * approach;
            this.velocity.z += changeZ * approach;
        }
        if (
            Math.abs(this.velocity.x) < CharacterMotor.REST_EPSILON &&
            Math.abs(this.velocity.z) < CharacterMotor.REST_EPSILON
        )
            this.velocity.set(0, 0, 0);

        if (this.knockback.x !== 0 || this.knockback.z !== 0) {
            this.knockback.multiplyScalar(Math.exp(-KNOCKBACK_DECAY * deltaSeconds));
            if (
                this.knockback.lengthSq() <
                CharacterMotor.REST_EPSILON * CharacterMotor.REST_EPSILON
            )
                this.knockback.set(0, 0, 0);
        }

        const moveX = (this.velocity.x + this.knockback.x) * deltaSeconds + (displacement?.x ?? 0);
        const moveZ = (this.velocity.z + this.knockback.z) * deltaSeconds + (displacement?.z ?? 0);
        if (isSettled && moveX === 0 && moveZ === 0) {
            this.settleContact(deltaSeconds, false, false);
            return;
        }

        const isPressedToGround = this.grounded && this.verticalVelocity <= 0;
        const moveY = isPressedToGround
            ? this.slopeRise(moveX, moveZ, request.followGround) - this.spec.colliderOffset
            : this.verticalVelocity * deltaSeconds;
        const movement = this.movementRequest;
        movement.x = moveX;
        movement.y = moveY;
        movement.z = moveZ;
        this.controller.computeColliderMovement(this.collider, movement);
        const wasGrounded = this.grounded;
        const resolved = this.controller.computedMovement(this.resolvedMovement);
        this.recordContact(moveX, moveZ, resolved, deltaSeconds);
        const current = this.simulatedPosition;
        const nextY = current.y + resolved.y;
        this.trackHeight(wasGrounded, current.y, nextY);
        this.commitTranslation(current.x + resolved.x, nextY, current.z + resolved.z);
    }

    wallAhead(
        directionX: number,
        directionZ: number,
        distance: number,
        heightFraction: number,
        groups: number
    ): Readonly<ISurfaceHit> | null {
        const origin = this.probeOrigin;
        origin.x = this.simulatedPosition.x;
        origin.y = this.simulatedPosition.y - this.spec.height * heightFraction;
        origin.z = this.simulatedPosition.z;
        const hit = this.castProbe(
            origin,
            directionX,
            0,
            directionZ,
            distance + this.spec.radius,
            groups,
            true
        );
        return hit !== null && hit.normal.y < this.walkableContactY ? hit : null;
    }

    probeLedge(
        directionX: number,
        directionZ: number,
        probe: Readonly<ILedgeProbe>
    ): Readonly<ILedgeReach> | null {
        const { reach, minimum: minimumHeight, maximum: maximumHeight } = probe;
        const contact = this.contactState;
        contact.ledge = null;
        if (contact.kind === "ledge") contact.kind = this.kindBeforeLedge;
        const feetY = this.feetElevation;
        const face = this.wallAhead(
            directionX,
            directionZ,
            reach,
            0.5 - minimumHeight / this.spec.height,
            COLLISION_GROUPS.character
        );
        if (!face || face.normal.y > probe.steepFaceNormalY) return null;

        const ledge = this.ledgeReach;
        ledge.normal.set(face.normal.x, face.normal.y, face.normal.z);
        const normalLength = horizontalLength(ledge.normal);
        const inset = (this.spec.radius + this.spec.colliderOffset) / normalLength;
        const stand = this.standPoint;
        stand.x = face.point.x - face.normal.x * inset;
        stand.z = face.point.z - face.normal.z * inset;
        stand.y = feetY + maximumHeight + this.spec.colliderOffset;

        const top = this.castProbe(
            stand,
            0,
            -1,
            0,
            maximumHeight - minimumHeight + this.spec.colliderOffset,
            COLLISION_GROUPS.character,
            true
        );
        if (!top || top.distance <= 0 || top.normal.y < probe.flatTopNormalY) return null;

        const height = top.point.y - feetY;
        if (height < minimumHeight || height > maximumHeight) return null;

        const intoX = -ledge.normal.x / normalLength;
        const intoZ = -ledge.normal.z / normalLength;
        const spread = this.spec.radius * probe.levelSpread;
        const topY = top.point.y;
        if (
            !this.isLevelAt(stand.x + intoX * spread, stand.z + intoZ * spread, topY, probe) ||
            !this.isLevelAt(stand.x - intoZ * spread, stand.z + intoX * spread, topY, probe) ||
            !this.isLevelAt(stand.x + intoZ * spread, stand.z - intoX * spread, topY, probe)
        )
            return null;

        stand.y = topY + this.halfHeight + this.spec.colliderOffset;
        if (this.isStandBlocked(stand)) return null;

        ledge.stand.set(stand.x, stand.y, stand.z);
        ledge.height = height;
        contact.ledge = ledge;
        this.ledgeProbe = probe;
        if (probe.requiresWallTouch && !WALL_CONTACTS.has(contact.kind)) return ledge;
        this.kindBeforeLedge = contact.kind;
        contact.kind = "ledge";
        return ledge;
    }

    ledgeRunOn(maximumDistance: number): number {
        const ledge = this.contactState.ledge;
        const probe = this.ledgeProbe;
        if (!ledge || !probe || maximumDistance <= 0) return 0;

        const normalLength = horizontalLength(ledge.normal);
        const intoX = -ledge.normal.x / normalLength;
        const intoZ = -ledge.normal.z / normalLength;
        const radius = this.spec.radius;
        const topY = ledge.stand.y - this.halfHeight - this.spec.colliderOffset;
        const step = radius / 2;
        const point = this.standPoint;
        let reached = 0;
        for (let distance = step; distance <= maximumDistance; distance += step) {
            point.x = ledge.stand.x + intoX * distance;
            point.y = ledge.stand.y;
            point.z = ledge.stand.z + intoZ * distance;
            if (!this.isLevelAt(point.x + intoX * radius, point.z + intoZ * radius, topY, probe))
                break;
            if (this.isStandBlocked(point)) break;
            reached = distance;
        }
        return reached;
    }

    private isStandBlocked(point: IVector3): boolean {
        return (
            this.physicsWorld.intersectionWithShape(
                point,
                CharacterMotor.UPRIGHT,
                this.standShape,
                undefined,
                COLLISION_GROUPS.obstacleProbe,
                this.collider
            ) !== null
        );
    }

    private isLevelAt(x: number, z: number, topY: number, probe: Readonly<ILedgeProbe>): boolean {
        const origin = this.probeOrigin;
        origin.x = x;
        origin.y = topY + this.spec.radius;
        origin.z = z;
        const hit = this.castProbe(
            origin,
            0,
            -1,
            0,
            this.spec.radius + probe.levelTolerance,
            COLLISION_GROUPS.character,
            true
        );
        return (
            hit !== null &&
            hit.distance > 0 &&
            Math.abs(hit.point.y - topY) <= probe.levelTolerance &&
            hit.normal.y >= probe.flatTopNormalY
        );
    }

    probeRunnableWall(probe: Readonly<IRunnableWallProbe>): boolean {
        const contact = this.contactState;
        contact.runnableWall = null;
        if (this.secondsAirborne > probe.entryGraceSeconds) return false;
        const { x: velocityX, z: velocityZ } = this.velocity;
        const speed = horizontalLength(this.velocity);
        if (speed < probe.minimumAlongSpeed) return false;

        if (contact.kind === "runnableWall")
            return this.keepRunnableWall(contact.normal, speed, probe.minimumAlongSpeed);

        for (let turn = 0; turn < probe.turnCosines.length; turn += 1) {
            const cosine = probe.turnCosines[turn];
            const sine = probe.turnSines[turn];
            const hit = this.wallAhead(
                (velocityX * cosine + velocityZ * sine) / speed,
                (velocityZ * cosine - velocityX * sine) / speed,
                Math.max(speed * probe.reachSeconds * cosine, probe.seekReach),
                0,
                COLLISION_GROUPS.character
            );
            if (
                hit &&
                isInLayer(hit.groups, COLLISION_LAYERS.wallRun) &&
                this.keepRunnableWall(hit.normal, speed, probe.minimumAlongSpeed)
            )
                return true;
        }
        return false;
    }

    keepWallContact(reach: number): void {
        const contact = this.contactState;
        if (this.grounded || this.secondsSinceWall === 0) return;
        if (!WALL_CONTACTS.has(contact.kind)) return;

        const hit = this.wallAhead(
            -contact.normal.x,
            -contact.normal.z,
            reach,
            0,
            COLLISION_GROUPS.character
        );
        if (!hit) return;

        this.secondsSinceWall = 0;
        contact.normal.set(hit.normal.x, hit.normal.y, hit.normal.z);
        contact.kind = isInLayer(hit.groups, COLLISION_LAYERS.wallRun) ? "runnableWall" : "wall";
    }

    private keepRunnableWall(
        normal: Readonly<IVector3>,
        speed: number,
        minimumAlong: number
    ): boolean {
        const into =
            (this.velocity.x * normal.x + this.velocity.z * normal.z) / horizontalLength(normal);
        if (speed * speed - into * into < minimumAlong * minimumAlong) return false;

        this.contactState.runnableWall = this.runnableWallNormal.set(normal.x, normal.y, normal.z);
        return true;
    }

    private castProbe(
        origin: IVector3,
        directionX: number,
        directionY: number,
        directionZ: number,
        maxDistance: number,
        groups: number,
        needsNormal: boolean
    ): ISurfaceHit | null {
        const direction = this.probeDirection;
        direction.x = directionX;
        direction.y = directionY;
        direction.z = directionZ;
        return castSurfaceRay(
            this.physicsWorld,
            this.probeRay,
            origin,
            direction,
            maxDistance,
            groups,
            this.probeHit,
            this.collider,
            needsNormal
        );
    }

    private recordContact(
        requestX: number,
        requestZ: number,
        resolved: IVector3,
        deltaSeconds: number
    ): void {
        const contact = this.contactState;
        contact.resolvedVelocity.set(resolved.x / deltaSeconds, 0, resolved.z / deltaSeconds);

        const requested = Math.sqrt(requestX * requestX + requestZ * requestZ);
        const isMoving = requested >= CharacterMotor.REST_EPSILON;
        const directionX = isMoving ? requestX / requested : 0;
        const directionZ = isMoving ? requestZ / requested : 0;
        if (isMoving)
            contact.movedFraction = clamp(
                (resolved.x * directionX + resolved.z * directionZ) / requested,
                0,
                1
            );
        const isBlocked = isMoving && contact.movedFraction <= 1 - CharacterMotor.REST_EPSILON;

        let supported = this.grounded;
        let hasGround = false;
        let hasWall = false;
        let isRunnable = false;
        const collisions = this.controller.numComputedCollisions();
        for (let index = 0; index < collisions; index += 1) {
            if (hasGround && isRunnable && (!isBlocked || contact.isHeadOn)) break;
            const collision = this.controller.computedCollision(index, this.collisionScratch);
            if (!collision) continue;
            const normal = collision.normal1;
            if (normal.y >= this.walkableContactY) {
                supported = true;
                if (hasGround) continue;
                const groups = collision.collider?.collisionGroups() ?? 0;
                if (isInLayer(groups, COLLISION_LAYERS.world)) {
                    this.touchedGroundNormal.set(normal.x, normal.y, normal.z);
                    hasGround = true;
                }
                continue;
            }
            const needsHeadOn = isBlocked && !contact.isHeadOn;
            const canBeWall = !isRunnable && Math.abs(normal.y) < this.walkableContactY;
            if (!needsHeadOn && !canBeWall) continue;
            const groups = canBeWall ? (collision.collider?.collisionGroups() ?? 0) : 0;
            const isWall = isInLayer(groups, COLLISION_LAYERS.world);
            if (!needsHeadOn && !isWall) continue;
            const horizontal = horizontalLength(normal);
            if (horizontal < CharacterMotor.REST_EPSILON) continue;

            if (
                needsHeadOn &&
                (normal.x * directionX + normal.z * directionZ) / horizontal <
                    BODY_CONTACT.headOnDot
            )
                contact.isHeadOn = true;
            if (!isWall) continue;

            const runnable = isInLayer(groups, COLLISION_LAYERS.wallRun);
            if (!hasWall || (runnable && !isRunnable)) {
                contact.normal.set(normal.x, normal.y, normal.z);
                isRunnable = runnable;
            }
            hasWall = true;
        }
        this.grounded =
            this.controller.computedGrounded() &&
            (supported || (collisions === 0 && this.hasSupportBelow(resolved)));
        if (hasWall) contact.kind = isRunnable ? "runnableWall" : "wall";
        contact.touchesGround = hasGround;
        this.settleContact(deltaSeconds, hasWall, hasGround);
    }

    private settleContact(deltaSeconds: number, hasWall: boolean, hasGround: boolean): void {
        const contact = this.contactState;
        if (hasWall) {
            this.secondsSinceWall = 0;
            return;
        }
        this.secondsSinceWall += deltaSeconds;
        if (
            WALL_GRACE_CONTACTS.has(contact.kind) &&
            this.secondsSinceWall <= BODY_CONTACT.wallGraceSeconds
        )
            return;

        if (hasGround || this.grounded) {
            contact.kind = "ground";
            if (hasGround) contact.normal.copy(this.touchedGroundNormal);
            else contact.normal.set(0, 1, 0);
        } else contact.kind = "none";
    }

    private hasSupportBelow(resolved: IVector3): boolean {
        const origin = this.probeOrigin;
        const current = this.simulatedPosition;
        origin.x = current.x + resolved.x;
        origin.y = current.y + resolved.y;
        origin.z = current.z + resolved.z;
        const hit = this.physicsWorld.castShape(
            origin,
            CharacterMotor.UPRIGHT,
            CharacterMotor.DOWN,
            this.collider.shape,
            0,
            this.spec.snapToGroundDistance,
            true,
            undefined,
            COLLISION_GROUPS.character,
            this.collider
        );
        return hit !== null && hit.normal1.y >= this.walkableContactY;
    }

    takeLanding(): number {
        const drop = this.pendingLandingDrop;
        this.pendingLandingDrop = -1;
        return drop;
    }

    private trackHeight(wasGrounded: boolean, fromY: number, toY: number): void {
        if (wasGrounded && !this.grounded) this.takeoffY = fromY;
        if (!this.grounded || wasGrounded) return;
        this.contactState.drop = this.takeoffY - toY;
        this.pendingLandingDrop = Math.max(0, this.contactState.drop);
    }

    private resetContact(): void {
        const contact = this.contactState;
        contact.movedFraction = 1;
        contact.isHeadOn = false;
        contact.touchesGround = false;
        contact.resolvedVelocity.set(0, 0, 0);
        contact.kind = "none";
        contact.normal.set(0, 1, 0);
        contact.drop = 0;
        contact.ledge = null;
        contact.runnableWall = null;
        this.ledgeProbe = null;
        this.kindBeforeLedge = "none";
        this.secondsSinceWall = Number.POSITIVE_INFINITY;
        this.secondsAirborne = 0;
        this.pendingLandingDrop = -1;
    }

    private restartVertical(): void {
        this.verticalVelocity = 0;
        this.grounded = Number.isFinite(this.distanceToGround(this.spec.snapToGroundDistance));
        this.hasLaunchedSinceGround = !this.grounded;
        this.takeoffY = this.simulatedPosition.y;
    }

    surfaceAlong(
        origin: IVector3,
        direction: IVector3,
        maxDistance = this.spec.height * 2
    ): Readonly<ISurfaceHit> | null {
        const hit = this.castProbe(
            origin,
            direction.x,
            direction.y,
            direction.z,
            maxDistance,
            COLLISION_GROUPS.character,
            false
        );
        return hit && hit.distance > 0 ? hit : null;
    }

    bodyTravelAlong(origin: IVector3, direction: IVector3, maxDistance: number): number | null {
        const hit = this.physicsWorld.castShape(
            origin,
            CharacterMotor.UPRIGHT,
            direction,
            this.collider.shape,
            0,
            maxDistance,
            false,
            undefined,
            COLLISION_GROUPS.character,
            this.collider
        );
        return hit ? hit.time_of_impact : null;
    }

    distanceToGround(maxGap: number): number {
        const { x, y, z } = this.simulatedPosition;
        const halfHeight = this.halfHeight;
        return this.verticalHitDistance(x, y, z, -1, halfHeight + maxGap) - halfHeight;
    }

    verticalClearance(maxGap: number, direction: number): number {
        const { x, y, z } = this.simulatedPosition;
        const { radius } = this.spec;
        const halfHeight = this.halfHeight;
        const reach = halfHeight + maxGap;
        let closest = Number.POSITIVE_INFINITY;
        for (const [offsetX, offsetZ] of FOOTPRINT_OFFSETS) {
            const distance = this.verticalHitDistance(
                x + offsetX * radius,
                y,
                z + offsetZ * radius,
                direction,
                Math.min(reach, closest)
            );
            closest = Math.min(closest, distance);
            if (closest === 0) break;
        }
        return closest - halfHeight;
    }

    private verticalHitDistance(
        x: number,
        y: number,
        z: number,
        unitY: number,
        reach: number
    ): number {
        const ray = this.probeRay;
        ray.origin.x = x;
        ray.origin.y = y;
        ray.origin.z = z;
        ray.dir.x = 0;
        ray.dir.y = unitY;
        ray.dir.z = 0;
        return (
            this.physicsWorld.castRay(
                ray,
                reach,
                true,
                undefined,
                COLLISION_GROUPS.character,
                this.collider
            )?.timeOfImpact ?? Number.POSITIVE_INFINITY
        );
    }

    setAutostep(enabled: boolean): void {
        if (enabled === this.autostepEnabled) return;

        this.autostepEnabled = enabled;
        if (enabled)
            this.controller.enableAutostep(
                this.spec.autostepMaxHeight,
                this.spec.autostepMinWidth,
                true
            );
        else this.controller.disableAutostep();
    }

    private slopeRise(moveX: number, moveZ: number, followGround: boolean): number {
        if (!followGround) return 0;
        const hit = this.castProbe(
            this.simulatedPosition,
            0,
            -1,
            0,
            this.halfHeight + this.slopeReach,
            COLLISION_GROUPS.character,
            true
        );
        if (!hit) return 0;
        const normal = hit.normal;
        if (normal.y < this.walkableContactY) return 0;
        return -(normal.x * moveX + normal.z * moveZ) / normal.y;
    }

    holdPosition(): void {
        this.previousPosition.copy(this.simulatedPosition);
    }

    translate(delta: Vector3): void {
        const current = this.simulatedPosition;
        this.previousPosition.copy(current);
        this.commitTranslation(current.x + delta.x, current.y + delta.y, current.z + delta.z);
    }

    translateOnGround(delta: Vector3): void {
        const current = this.simulatedPosition;
        this.previousPosition.copy(current);
        const nextX = current.x + delta.x;
        const nextZ = current.z + delta.z;
        const height = this.spec.height;
        const originY = current.y + height;
        const distance = this.verticalHitDistance(nextX, originY, nextZ, -1, height * 3);
        const nextY = Number.isFinite(distance) ? originY - distance + height / 2 : current.y;
        this.commitTranslation(nextX, nextY, nextZ);
    }

    launch({ up, maxUp = Number.POSITIVE_INFINITY, away = 0, along = 1 }: IMotorLaunch): void {
        const runnableWall = this.contactState.runnableWall;
        this.contactState.runnableWall = null;
        this.takeoffY = this.simulatedPosition.y;
        this.grounded = false;
        this.hasLaunchedSinceGround = true;
        if (up !== undefined)
            this.verticalVelocity = Math.min(
                maxUp,
                up >= 0 ? Math.max(this.verticalVelocity, up) : Math.min(this.verticalVelocity, up)
            );
        if (away === 0 && along === 1) return;

        const normal = runnableWall ?? this.contactState.normal;
        const horizontal = horizontalLength(normal);
        if (horizontal < CharacterMotor.REST_EPSILON) return;
        const normalX = normal.x / horizontal;
        const normalZ = normal.z / horizontal;
        const into = this.velocity.x * normalX + this.velocity.z * normalZ;
        this.velocity.x = (this.velocity.x - into * normalX) * along + normalX * away;
        this.velocity.z = (this.velocity.z - into * normalZ) * along + normalZ * away;
    }

    addKnockback(directionX: number, directionZ: number, impulse: number): void {
        if (!this.collisionEnabled) return;
        this.knockback.set(directionX * impulse, 0, directionZ * impulse);
    }

    stop(): void {
        this.velocity.set(0, 0, 0);
        this.knockback.set(0, 0, 0);
    }

    teleport(position: Vector3): void {
        this.rigidBody.setTranslation(position, true);
        this.physicsWorld.propagateModifiedBodyPositionsToColliders();
        this.commitTranslation(position.x, position.y, position.z);
        this.previousPosition.copy(position);
        this.simulatedPosition.copy(position);
        this.renderPosition.copy(position);
        this.resetContact();
        this.restartVertical();
        this.stop();
    }

    syncPositionFromPhysics(): void {
        const translation = this.rigidBody.translation(this.physicsTranslation);
        this.simulatedPosition.set(translation.x, translation.y, translation.z);
    }

    interpolate(alpha: number): Vector3 {
        return this.renderPosition.lerpVectors(
            this.previousPosition,
            this.simulatedPosition,
            alpha
        );
    }

    private commitTranslation(x: number, y: number, z: number): void {
        const next = this.nextTranslation;
        next.x = x;
        next.y = y;
        next.z = z;
        this.rigidBody.setNextKinematicTranslation(next);
    }

    dispose(): void {
        this.physicsWorld.removeCharacterController(this.controller);
        this.physicsWorld.removeCollider(this.collider, false);
        this.physicsWorld.removeRigidBody(this.rigidBody);
    }
}

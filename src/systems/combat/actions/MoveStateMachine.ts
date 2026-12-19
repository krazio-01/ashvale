import {
    allowsCancel,
    firstStrikeAt,
    hasCrossed,
    isWithin,
    secondsSinceStart,
} from "@/systems/combat/actions/MoveTimeline";
import { COMBAT_TIMING, MOVE_CONTEXTS } from "@/constants/combat";
import type {
    DodgeSide,
    IAttackThreat,
    IHitWindow,
    IMoveDefinition,
    IMoveSet,
    IntentKind,
    MoveContext,
    MoveTag,
    ReactionTier,
    Stance,
    WeaponMount,
} from "@/types/combat";
import type { ContactKind } from "@/types/physics";
import { ERRORS } from "@/constants/strings";

const TAG_FOR_INTENT: Record<IntentKind, MoveTag> = {
    light: "light",
    heavy: "heavy",
    dodge: "dodge",
    parry: "parry",
    shoot: "shoot",
    slide: "dodge",
    jump: "jump",
    draw: "stance",
};

const validatedMoveSets = new WeakSet<IMoveSet>();

type MachineState = "locomotion" | "move" | "reaction" | "staggered" | "finisher" | "dead";

export interface IMoveStateInput {
    deltaSeconds: number;
    realDeltaSeconds: number;
    heavyHeld: boolean;
    contexts: Record<MoveContext, boolean>;
    hasDirectionalInput: boolean;
    dodgeSide: DodgeSide | null;
    isGrounded: boolean;
    isRecentlyGrounded: boolean;
    contact: ContactKind;
    touchesGround: boolean;
    isBlockedAhead: boolean;
    drop: number;
    stance: Stance;
    spendStamina: (cost: number) => boolean;
}

export interface IMoveStateOutput {
    move: IMoveDefinition | null;
    moveStarted: boolean;
    reactionStarted: ReactionTier | null;
    staggerStarted: boolean;
    returnedToLocomotion: boolean;
    previousProgress: number;
    progress: number;
    moveSerial: number;
    moveSeconds: number;
    elapsedSeconds: number;
    moveSecondsDuringWindup: number;
    allowsLocomotion: boolean;
    isInvulnerable: boolean;
    invulnerableSeconds: number;
    isParrying: boolean;
    isArmored: boolean;
    chargeLevel: number;
    mountTarget: WeaponMount | null;
    strikeAt: number | null;
    isJumping: boolean;
}

class IntentQueue {
    private readonly intents: IntentKind[] = [];
    private readonly ages: number[] = [];

    size = 0;

    intentAt(index: number): IntentKind {
        return this.intents[index];
    }

    push(intent: IntentKind): void {
        if (intent === "draw") {
            for (let index = 0; index < this.size; index += 1) {
                if (this.intents[index] === intent) return;
            }
        }
        if (this.size >= COMBAT_TIMING.inputQueueCapacity) this.removeBefore(1);
        this.intents[this.size] = intent;
        this.ages[this.size] = 0;
        this.size += 1;
    }

    removeAt(index: number): void {
        if (index >= this.size) return;
        this.removeRange(index, 1);
    }

    removeBefore(count: number): void {
        if (count === 0) return;
        this.removeRange(0, Math.min(count, this.size));
    }

    private removeRange(start: number, count: number): void {
        const remaining = this.size - count;
        for (let i = start; i < remaining; i += 1) {
            this.intents[i] = this.intents[i + count];
            this.ages[i] = this.ages[i + count];
        }
        this.size = remaining;
    }

    clear(): void {
        this.size = 0;
    }

    tick(realDeltaSeconds: number, freezeWeaponIntents: boolean): void {
        const { intents, ages, size } = this;
        const maxAge = COMBAT_TIMING.inputBufferSeconds;
        let kept = 0;
        for (let index = 0; index < size; index += 1) {
            const intent = intents[index];
            let age = ages[index];
            if (!freezeWeaponIntents || !isWeaponIntent(intent)) {
                age += realDeltaSeconds;
                if (age > maxAge) continue;
            }
            if (kept !== index) intents[kept] = intent;
            ages[kept++] = age;
        }
        this.size = kept;
    }
}

export class MoveStateMachine {
    readonly output: IMoveStateOutput = {
        move: null,
        moveStarted: false,
        reactionStarted: null,
        staggerStarted: false,
        returnedToLocomotion: false,
        previousProgress: 0,
        progress: 0,
        moveSerial: 0,
        moveSeconds: 0,
        elapsedSeconds: 0,
        moveSecondsDuringWindup: 0,
        allowsLocomotion: true,
        isInvulnerable: false,
        invulnerableSeconds: 0,
        isParrying: false,
        isArmored: false,
        chargeLevel: 0,
        mountTarget: null,
        strikeAt: null,
        isJumping: false,
    };

    private readonly intents = new IntentQueue();
    private readonly moveSet: IMoveSet;
    private readonly clipSeconds: (clip: string) => number;

    private moveDurationSeconds = 0;
    private windupDurationSeconds = 0;
    private currentState: MachineState = "locomotion";
    private currentMove: IMoveDefinition | null = null;
    private currentStrikeAt: number | null = null;
    private isStanceMove = false;
    private isJumpMove = false;
    private progress = 0;
    private previousProgress = 0;
    private chargeLevel = 0;
    private moveSerial = 0;

    private stateSecondsRemaining = 0;
    private cancelsForcedOpen = false;
    private isParkedOnGround = false;
    private reactionDodgeThresholdSeconds = Number.NEGATIVE_INFINITY;

    private hasPendingArrival: boolean;
    private pendingMoveStarted = false;
    private pendingReaction: ReactionTier | null = null;
    private pendingStagger = false;
    private pendingLocomotion = false;
    private pendingMount: WeaponMount | null = null;
    private lastInput: IMoveStateInput | null = null;

    constructor(moveSet: IMoveSet, clipSeconds: (clip: string) => number) {
        this.moveSet = moveSet;
        this.clipSeconds = clipSeconds;
        this.hasPendingArrival = moveSet.arrival !== undefined;
        validateMoveSet(moveSet);
    }

    get state(): MachineState {
        return this.currentState;
    }

    get activeMove(): IMoveDefinition | null {
        return this.currentState === "move" ? this.currentMove : null;
    }

    get activeStrikeAt(): number | null {
        return this.currentState === "move" ? this.currentStrikeAt : null;
    }

    get currentMoveSerial(): number {
        return this.moveSerial;
    }

    attackThreat(out: IAttackThreat): IAttackThreat | null {
        const move = this.activeMove;
        if (!move) return null;

        const output = this.output;

        let window: IHitWindow | undefined;
        const hits = move.hits;
        for (let index = 0; index < hits.length; index += 1) {
            const hit = hits[index];
            if (hit.from > output.progress) {
                window = hit;
                break;
            }
        }
        if (!window) return null;

        out.moveSerial = output.moveSerial;
        const windupEnd = Math.min(window.from, this.activeStrikeAt ?? window.from);
        const windupLeft = Math.max(0, windupEnd - output.progress);
        out.secondsUntilHit =
            windupLeft * output.moveSecondsDuringWindup +
            (window.from - output.progress - windupLeft) * output.moveSeconds;
        out.parryable = window.parryable;
        out.dodgeOnly = window.dodgeOnly;
        out.impact = window.impact;
        return out;
    }

    preview(intent: IntentKind): IMoveDefinition | null {
        const input = this.lastInput;
        if (!input || this.isLocked) return null;
        return this.resolveIntent(intent, input);
    }

    queue(intent: IntentKind): void {
        if (this.isLocked) return;
        this.intents.push(intent);
    }

    startMove(moveId: string, ignoreCancelWindows = false): boolean {
        if (this.isLocked) return false;
        const move = this.moveById(moveId);
        if (!move || (!ignoreCancelWindows && !this.canStartMove(move))) return false;

        this.beginMove(move);
        return true;
    }

    forceCancelsOpen(): void {
        if (this.currentState === "move") this.cancelsForcedOpen = true;
    }

    react(tier: ReactionTier, seconds: number, reactionDodgeCancelSeconds: number): void {
        if (tier === "none" || this.isLocked) return;

        this.enterTimedState("reaction", seconds);
        this.reactionDodgeThresholdSeconds = seconds - reactionDodgeCancelSeconds;
        this.pendingReaction = tier;
    }

    stagger(seconds: number): void {
        if (this.isLocked || this.isClimbingLedge) return;

        this.enterTimedState("staggered", seconds);
        this.pendingStagger = true;
    }

    enterFinisher(): void {
        if (this.currentState !== "dead") this.enterLockedState("finisher");
    }

    exitFinisher(): void {
        if (this.currentState === "finisher") this.enterLocomotion();
    }

    die(): void {
        this.enterLockedState("dead");
    }

    revive(): void {
        this.chargeLevel = 0;
        this.enterLocomotion();
    }

    fall(): boolean {
        const airborne = this.moveById(this.moveSet.air?.airborne);
        if (!airborne) return false;
        if (this.currentState !== "locomotion" && this.currentState !== "move") return false;

        const current = this.currentMove;
        if (current?.motion === "physics" || this.isClimbingLedge) return false;

        this.beginMove(airborne);
        return true;
    }

    tick(input: IMoveStateInput): IMoveStateOutput {
        this.lastInput = input;
        if (this.hasPendingArrival) {
            this.hasPendingArrival = false;
            if (this.currentState === "locomotion")
                this.beginMoveOrLocomotion(this.moveById(this.moveSet.arrival));
        }
        if (this.intents.size > 0) this.intents.tick(input.realDeltaSeconds, this.isStanceMove);

        if (this.currentState === "reaction" || this.currentState === "staggered")
            this.tickTimedState(input.deltaSeconds);
        if (this.currentState === "move") this.tickMove(input);

        if (
            this.intents.size > 0 &&
            (this.currentState === "locomotion" ||
                this.currentState === "move" ||
                this.currentState === "reaction")
        )
            this.tryStartQueued(input);

        return this.writeOutput();
    }

    private tickMove(input: IMoveStateInput): void {
        this.handleContact(input);
        if (this.currentState !== "move") return;

        if (!this.sustainsSurface(input)) this.finishMove();
        if (this.currentState !== "move") return;

        if (this.progress >= 1) this.finishMove();
        if (this.currentState !== "move") return;

        if (this.yieldsToMovement(input)) {
            this.enterLocomotion();
            return;
        }
        this.advanceMove(input);
    }

    private tickTimedState(deltaSeconds: number): void {
        this.stateSecondsRemaining -= deltaSeconds;
        if (this.stateSecondsRemaining <= 0) this.enterLocomotion();
    }

    private advanceMove(input: IMoveStateInput): void {
        const move = this.currentMove;
        if (!move) return;

        this.previousProgress = this.progress;
        const next = this.applyHold(move, input, this.progressAfter(input.deltaSeconds));
        this.progress =
            move.loop && move.durationSeconds === undefined ? next % 1 : Math.min(1, next);
        const mount = move.mountAt;
        if (mount && hasCrossed(mount.fraction, this.previousProgress, this.progress)) {
            this.pendingMount = mount.target ?? null;
        }
    }

    private progressAfter(deltaSeconds: number): number {
        const playbackSeconds = this.moveDurationSeconds;
        const moveSecondsDuringWindup = this.windupDurationSeconds;
        const strikeAt = this.currentStrikeAt;

        if (
            strikeAt === null ||
            moveSecondsDuringWindup === playbackSeconds ||
            this.progress >= strikeAt
        )
            return this.progress + deltaSeconds / playbackSeconds;

        const windupSecondsLeft = (strikeAt - this.progress) * moveSecondsDuringWindup;
        if (deltaSeconds <= windupSecondsLeft)
            return this.progress + deltaSeconds / moveSecondsDuringWindup;
        return strikeAt + (deltaSeconds - windupSecondsLeft) / playbackSeconds;
    }

    private applyHold(move: IMoveDefinition, input: IMoveStateInput, nextProgress: number): number {
        const hold = move.hold;
        if (!hold) return nextProgress;

        const isCharging = hold.while === "heavyHeld";
        const isHeld = isCharging ? input.heavyHeld && this.chargeLevel < 1 : !input.isGrounded;
        const reachesHoldPoint = this.progress <= hold.at && nextProgress >= hold.at;
        if (!isHeld || !reachesHoldPoint) return nextProgress;

        if (isCharging && this.progress >= hold.at)
            this.chargeLevel = Math.min(
                1,
                this.chargeLevel + input.deltaSeconds / COMBAT_TIMING.maxChargeSeconds
            );
        return hold.at;
    }

    private handleContact(input: IMoveStateInput): void {
        const move = this.currentMove;
        if (!move) return;

        const isOnGround = move.alongSurface ? input.touchesGround : input.isGrounded;
        if (this.handleSurfaceParking(move, input, isOnGround)) return;

        const kind: ContactKind = isOnGround ? "ground" : input.contact;
        const contactMove = this.moveById(move.onContact?.[kind]);
        if (contactMove && (!contactMove.alongSurface || holdsSurface(input))) {
            this.beginMove(contactMove);
            return;
        }
        if (kind !== "ground" || move.requires !== "airborne") return;

        const landings = this.moveSet.air?.landings;
        if (landings) {
            for (const landing of landings) {
                if (!(input.drop <= landing.maxDrop)) continue;
                const id = input.hasDirectionalInput ? landing.movingMove : landing.move;
                this.beginMoveOrLocomotion(this.moveById(id ?? undefined));
                return;
            }
        }
        this.enterLocomotion();
    }

    private handleSurfaceParking(
        move: IMoveDefinition,
        input: IMoveStateInput,
        isOnGround: boolean
    ): boolean {
        if (!move.alongSurface?.parksOnGround) return false;
        if (isOnGround && isSurfaceContact(input.contact)) {
            this.progress = 0;
            this.isParkedOnGround = true;
            return true;
        }
        if (this.isParkedOnGround && !isOnGround) {
            this.beginMove(move);
            return true;
        }
        return false;
    }

    private sustainsSurface(input: IMoveStateInput): boolean {
        return !this.currentMove?.alongSurface || holdsSurface(input);
    }

    private yieldsToMovement(input: IMoveStateInput): boolean {
        const move = this.currentMove;
        return (
            move?.yieldsToMovement === true &&
            input.hasDirectionalInput &&
            allowsCancel(move, this.progress, "movement", this.cancelsForcedOpen)
        );
    }

    private tryStartQueued(input: IMoveStateInput): void {
        const intents = this.intents;
        let index = 0;
        while (index < intents.size) {
            const intent = intents.intentAt(index);
            const target = this.resolveIntent(intent, input);
            if (!target) {
                intents.removeAt(index);
                continue;
            }

            const isStanceMove = target.tags.includes("stance");
            const tag = isStanceMove ? "stance" : TAG_FOR_INTENT[intent];
            if (!this.allowsMoveTag(tag) || !meetsGroundRequirement(target, input)) {
                index += 1;
                continue;
            }
            if (!input.spendStamina(target.staminaCost)) {
                intents.removeAt(index);
                continue;
            }

            if (isStanceMove && intent !== "draw") intents.removeBefore(index);
            else intents.removeBefore(index + 1);
            this.beginMove(target);
            return;
        }
    }

    private resolveIntent(intent: IntentKind, input: IMoveStateInput): IMoveDefinition | null {
        const stanceEntry = this.moveSet.stanceEntry;
        if (stanceEntry) {
            const stance = this.stanceAfterCurrentMove(input.stance);
            if (intent === "draw") return this.moveById(stanceEntry[stance]) ?? null;
            if (isWeaponIntent(intent) && stance === "sheathed" && stanceEntry.sheathed)
                return this.moveById(stanceEntry.sheathed) ?? null;
        }

        const nextId = this.currentState === "move" ? this.currentMove?.next?.[intent] : undefined;
        const nextMove = this.moveById(nextId);
        if (nextMove && meetsGroundRequirement(nextMove, input)) return nextMove;

        const entryId =
            this.contextEntryId(intent, input) ??
            (intent === "dodge" && input.dodgeSide
                ? this.moveSet.sideDodgeEntry?.[input.dodgeSide]
                : undefined) ??
            this.moveSet.entry[intent];
        return this.moveById(entryId) ?? null;
    }

    private stanceAfterCurrentMove(stance: Stance): Stance {
        const mountTarget =
            this.currentState === "move" ? this.currentMove?.mountAt?.target : undefined;
        if (!mountTarget) return stance;
        return mountTarget === "hand" ? "drawn" : "sheathed";
    }

    private contextEntryId(intent: IntentKind, input: IMoveStateInput): string | undefined {
        const entries = this.moveSet.contextEntry;
        if (!entries) return undefined;

        for (const context of MOVE_CONTEXTS) {
            if (!input.contexts[context]) continue;
            const moveId = entries[context]?.[intent];
            if (moveId) return moveId;
        }
        return undefined;
    }

    private canStartMove(move: IMoveDefinition): boolean {
        if (this.currentState === "locomotion") return true;
        const current = this.currentMove;
        if (this.currentState !== "move" || !current) return false;
        if (this.progress >= 1) return true;

        for (const tag of move.tags) {
            if (allowsCancel(current, this.progress, tag, this.cancelsForcedOpen)) return true;
        }
        return false;
    }

    private allowsMoveTag(tag: MoveTag): boolean {
        if (this.currentState === "locomotion") return true;
        if (this.currentState === "reaction")
            return (
                tag === "dodge" && this.stateSecondsRemaining <= this.reactionDodgeThresholdSeconds
            );

        const move = this.currentMove;
        return (
            move !== null &&
            (this.progress >= 1 || allowsCancel(move, this.progress, tag, this.cancelsForcedOpen))
        );
    }

    private get isLocked(): boolean {
        return this.currentState === "dead" || this.currentState === "finisher";
    }

    private get isClimbingLedge(): boolean {
        return this.currentState === "move" && this.currentMove?.warp?.target === "ledge";
    }

    private finishMove(): void {
        this.beginMoveOrLocomotion(this.moveById(this.currentMove?.followedBy));
    }

    private beginMoveOrLocomotion(move: IMoveDefinition | undefined): void {
        if (move) this.beginMove(move);
        else this.enterLocomotion();
    }

    private beginMove(move: IMoveDefinition): void {
        this.moveSerial += 1;
        this.setMoveDefinition(move);
        this.currentState = "move";
        this.progress = 0;
        this.previousProgress = 0;
        this.chargeLevel = 0;
        this.cancelsForcedOpen = false;
        this.isParkedOnGround = false;
        this.pendingMoveStarted = true;
    }

    private enterTimedState(state: "reaction" | "staggered", seconds: number): void {
        this.currentState = state;
        this.setMoveDefinition(null);
        this.stateSecondsRemaining = seconds;
        this.chargeLevel = 0;
    }

    private enterLocomotion(): void {
        this.currentState = "locomotion";
        this.setMoveDefinition(null);
        this.progress = 0;
        this.previousProgress = 0;
        this.pendingLocomotion = true;
    }

    private enterLockedState(state: "finisher" | "dead"): void {
        this.currentState = state;
        this.setMoveDefinition(null);
        this.intents.clear();
    }

    private moveById(moveId: string | undefined): IMoveDefinition | undefined {
        return moveId ? this.moveSet.moves[moveId] : undefined;
    }

    private setMoveDefinition(move: IMoveDefinition | null): void {
        this.currentMove = move;
        this.currentStrikeAt = move ? firstStrikeAt(move) : null;
        this.isStanceMove = move?.tags.includes("stance") ?? false;
        this.isJumpMove = move?.tags.includes("jump") ?? false;
        if (!move) return;

        const strikeAt = this.currentStrikeAt;
        this.moveDurationSeconds =
            move.durationSeconds ??
            (Math.max(this.clipSeconds(move.clip), 1e-3) *
                (move.clipWindow ? move.clipWindow.to - move.clipWindow.from : 1)) /
                move.playbackRate;
        this.windupDurationSeconds =
            move.minimumWindupSeconds !== undefined && strikeAt !== null && strikeAt > 0
                ? Math.max(this.moveDurationSeconds, move.minimumWindupSeconds / strikeAt)
                : this.moveDurationSeconds;
    }

    private writeOutput(): IMoveStateOutput {
        const output = this.output;
        const move = this.activeMove;

        output.move = move;
        output.strikeAt = move ? this.currentStrikeAt : null;
        output.isJumping = move !== null && this.isJumpMove;
        output.moveStarted = this.pendingMoveStarted;
        output.reactionStarted = this.pendingReaction;
        output.staggerStarted = this.pendingStagger;
        output.returnedToLocomotion = this.pendingLocomotion && this.currentState === "locomotion";
        this.pendingMoveStarted = false;
        this.pendingReaction = null;
        this.pendingStagger = false;
        this.pendingLocomotion = false;

        output.previousProgress = move ? this.previousProgress : 0;
        output.progress = move ? this.progress : 0;
        output.moveSerial = this.moveSerial;
        output.moveSeconds = move ? this.moveDurationSeconds : 0;
        output.elapsedSeconds = output.progress * output.moveSeconds;
        output.moveSecondsDuringWindup = move ? this.windupDurationSeconds : 0;
        output.allowsLocomotion =
            this.currentState === "locomotion" ||
            (move !== null &&
                allowsCancel(move, this.progress, "movement", this.cancelsForcedOpen));

        const invulnerable = move?.invulnerable;
        output.isInvulnerable = isWithin(invulnerable, output.progress);
        output.invulnerableSeconds =
            invulnerable && output.isInvulnerable
                ? secondsSinceStart(invulnerable, output.progress, output.moveSeconds)
                : 0;
        output.isParrying =
            move?.parrySeconds !== undefined && output.elapsedSeconds <= move.parrySeconds;
        output.isArmored = isWithin(move?.armor, output.progress);
        output.chargeLevel = this.chargeLevel;
        output.mountTarget = this.pendingMount;
        this.pendingMount = null;

        return output;
    }
}

function isWeaponIntent(intent: IntentKind): boolean {
    return intent === "light" || intent === "heavy" || intent === "parry";
}

function isSurfaceContact(contact: ContactKind): boolean {
    return contact === "runnableWall" || contact === "ledge";
}

function holdsSurface(input: Readonly<IMoveStateInput>): boolean {
    return (
        input.hasDirectionalInput &&
        input.contexts.sprint &&
        !input.isBlockedAhead &&
        isSurfaceContact(input.contact)
    );
}

function meetsGroundRequirement(move: IMoveDefinition, input: Readonly<IMoveStateInput>): boolean {
    const requirement = move.requires ?? "grounded";
    if (requirement === "any") return true;
    if (requirement === "recentlyGrounded") return input.isGrounded || input.isRecentlyGrounded;
    if (requirement === "grounded") return input.isGrounded;
    return !input.isGrounded;
}

function validateMoveSet(moveSet: IMoveSet): void {
    if (validatedMoveSets.has(moveSet)) return;

    const check = (id: string | undefined): void => {
        if (id !== undefined && !moveSet.moves[id]) throw new Error(ERRORS.unknownMove(id));
    };
    const checkEntries = (entries: object | undefined): void => {
        if (!entries) return;
        for (const id of Object.values(entries)) check(id);
    };

    checkEntries(moveSet.entry);
    if (moveSet.contextEntry) {
        for (const entries of Object.values(moveSet.contextEntry)) checkEntries(entries);
    }
    checkEntries(moveSet.sideDodgeEntry);
    check(moveSet.air?.airborne);
    check(moveSet.arrival);
    for (const band of moveSet.air?.landings ?? []) {
        check(band.move);
        check(band.movingMove ?? undefined);
    }
    checkEntries(moveSet.stanceEntry);

    for (const move of Object.values(moveSet.moves)) {
        check(move.followedBy);
        check(move.blockedInto);
        checkEntries(move.onContact);
        checkEntries(move.next);
    }
    validatedMoveSets.add(moveSet);
}

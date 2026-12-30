import type { IPreference } from "@/types/themes";
import { Vector3 } from "three";
import type { ILeapLaunch } from "@/types/combat";
import type { RootState } from "@react-three/fiber";
import { ERRORS } from "@/constants/strings";
import type { ISessionSlice } from "@/types/store";

export const FULL_TURN = Math.PI * 2;

export const GOLDEN_ANGLE = FULL_TURN * 0.618034;

export const QUARTER_TURN = Math.PI / 2;

export const TEXT_ORDER = new Intl.Collator("en-US");

const COUNTDOWN = { elapsedSeconds: 0 };

export type RandomSource = () => number;

export interface IPlanarPoint {
    x: number;
    z: number;
}

type GrowableArray =
    Float32Array<ArrayBuffer> | Float64Array<ArrayBuffer> | Int32Array<ArrayBuffer>;

class EventLoopYield {
    private static channel: MessageChannel | null = null;
    private static readonly waiting: (() => void)[] = [];

    static next(): Promise<void> {
        return new Promise<void>((resolve) => {
            EventLoopYield.waiting.push(resolve);
            (EventLoopYield.channel ??= EventLoopYield.open()).port2.postMessage(null);
        });
    }

    private static open(): MessageChannel {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => EventLoopYield.waiting.shift()?.();
        return channel;
    }
}

export class TimeSlice {
    private startedAt = performance.now();

    constructor(private readonly sliceMs: number) {}

    get isDue(): boolean {
        return performance.now() - this.startedAt >= this.sliceMs;
    }

    async pause(signal: AbortSignal): Promise<void> {
        await yieldToEventLoop(signal);
        this.startedAt = performance.now();
    }
}

export function grownArray<Values extends GrowableArray>(
    ArrayType: new (length: number) => Values,
    values: Values,
    capacity: number
): Values {
    const grown = new ArrayType(capacity);
    grown.set(values);
    return grown;
}

export function clamp(value: number, minimum: number, maximum: number): number {
    return Math.min(maximum, Math.max(minimum, value));
}

export function emptyArray(values: unknown[]): void {
    while (values.length > 0) values.pop();
}

export function median(values: readonly number[]): number {
    return values.slice().sort(ascending)[Math.floor(values.length / 2)];
}

export function drain<Result>(steps: Generator<unknown, Result>): Result {
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
}

export function yieldToEventLoop(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    return EventLoopYield.next().then(() => signal.throwIfAborted());
}

export function waitMs(milliseconds: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    return new Promise<void>((resolve) => setTimeout(resolve, milliseconds)).then(() =>
        signal.throwIfAborted()
    );
}

export async function runSliced<Result>(
    steps: Generator<void, Result>,
    sliceMs: number,
    signal: AbortSignal
): Promise<Result> {
    const slice = new TimeSlice(sliceMs);
    let step = steps.next();
    while (!step.done) {
        if (slice.isDue) await slice.pause(signal);
        step = steps.next();
    }
    return step.value;
}

export function lerp(from: number, to: number, ratio: number): number {
    return from + (to - from) * ratio;
}

export function shareOfIndex(index: number, count: number): number {
    return count > 1 ? index / (count - 1) : 0;
}

export function sampleCurve(points: ArrayLike<number>, ratio: number): number {
    const last = points.length - 1;
    if (last <= 0) return points[0] ?? 0;
    const position = clamp(ratio, 0, 1) * last;
    const index = Math.min(Math.floor(position), last - 1);
    return lerp(points[index], points[index + 1], position - index);
}

export function roundTo(value: number, steps: number): number {
    return Math.round(value * steps) / steps;
}

export function range(minimum: number, maximum: number): [number, number] {
    return [minimum, maximum];
}

export function valueInRange([minimum, maximum]: readonly [number, number], ratio: number): number {
    return minimum + ratio * (maximum - minimum);
}

export function focalPixelsOf(pixelHeight: number, fovDegrees: number): number {
    return pixelHeight / (2 * Math.tan(degreesToRadians(fovDegrees) / 2));
}

export function degreesToRadians(value: number): number {
    return (value * Math.PI) / 180;
}

export function radiansToDegrees(value: number): number {
    return (value * 180) / Math.PI;
}

export function smoothstep(edgeStart: number, edgeEnd: number, value: number): number {
    if (edgeEnd === edgeStart) return value < edgeStart ? 0 : 1;

    const ratio = clamp((value - edgeStart) / (edgeEnd - edgeStart), 0, 1);

    return ratio * ratio * (3 - 2 * ratio);
}

export function easedRamp(ratio: number, easeShare: number): number {
    const ease = Math.min(easeShare, 0.5);
    const edge = ratio < 0.5 ? ratio : 1 - ratio;
    const slope = 1 / (1 - ease);
    const eased = edge < ease ? (slope * edge * edge) / (2 * ease) : slope * (edge - ease / 2);

    return ratio < 0.5 ? eased : 1 - eased;
}

export function preferenceScore<Cue extends string>(
    preferences: readonly IPreference<Cue>[],
    valueOf: (cue: Cue) => number
): number {
    let total = 0;
    for (let index = 0; index < preferences.length; index += 1) {
        const { cue, target, weight } = preferences[index];
        total += weight * (1 - Math.abs(valueOf(cue) - target));
    }
    return total;
}

export function smoothingFactor(rate: number, deltaSeconds = 1): number {
    return 1 - Math.exp(-rate * deltaSeconds);
}

export function outwardOffset(index: number, step: number): number {
    return ((index & 1) === 1 ? 1 : -1) * Math.ceil(index / 2) * step;
}

export function hangingArc(share: number): number {
    return 4 * share * (1 - share);
}

export function moveTowards(value: number, target: number, maxStep: number): number {
    return target > value ? Math.min(target, value + maxStep) : Math.max(target, value - maxStep);
}

export function wrapTurn(angle: number): number {
    return ((angle % FULL_TURN) + FULL_TURN) % FULL_TURN;
}

export function shortestAngleBetween(from: number, to: number): number {
    const difference = (to - from) % FULL_TURN;
    return ((difference + Math.PI * 3) % FULL_TURN) - Math.PI;
}

export function lerpAngle(from: number, to: number, ratio: number): number {
    return from + shortestAngleBetween(from, to) * ratio;
}

export function yawFromDirection(x: number, z: number): number {
    return Math.atan2(x, z);
}

export function yawTowards(from: Vector3, to: Vector3): number {
    return yawFromDirection(to.x - from.x, to.z - from.z);
}

export function isFacing(from: Vector3, yaw: number, to: Vector3, halfArc: number): boolean {
    return Math.abs(shortestAngleBetween(yaw, yawTowards(from, to))) <= halfArc;
}

export function mirroredYaw(yaw: number, leanAngle: number, lineYaw: number): number {
    return 2 * lineYaw - yaw - 2 * leanAngle;
}

export function horizontalLength(vector: IPlanarPoint): number {
    return Math.sqrt(vector.x * vector.x + vector.z * vector.z);
}

export function horizontalDistance(from: IPlanarPoint, to: IPlanarPoint): number {
    return Math.hypot(to.x - from.x, to.z - from.z);
}

export function horizontalDistanceSquared(from: IPlanarPoint, to: IPlanarPoint): number {
    const offsetX = to.x - from.x;
    const offsetZ = to.z - from.z;
    return offsetX * offsetX + offsetZ * offsetZ;
}

export function leapTravel(distance: number, leaperRadius: number, targetRadius: number): number {
    return Math.max(distance - leaperRadius - targetRadius, 0);
}

export function riseSpeed(height: number, gravity: number): number {
    return Math.sqrt(2 * gravity * height);
}

export function secondsToFall(drop: number, upSpeed: number, gravity: number): number {
    return (upSpeed + Math.sqrt(upSpeed ** 2 + 2 * gravity * Math.max(drop, 0))) / gravity;
}

export function leapLaunch(
    apexRise: number,
    headroom: number,
    drop: number,
    travel: number,
    gravity: number,
    out: ILeapLaunch
): ILeapLaunch {
    out.riseSpeed = riseSpeed(clamp(headroom, 0, apexRise), gravity);
    out.airSeconds = secondsToFall(drop, out.riseSpeed, gravity);
    out.groundSpeed = out.airSeconds > 0 ? travel / out.airSeconds : 0;
    return out;
}

export function horizontalDirection(from: Vector3, to: Vector3, out: Vector3): number {
    const offsetX = to.x - from.x;
    const offsetZ = to.z - from.z;
    const distance = Math.sqrt(offsetX * offsetX + offsetZ * offsetZ);

    if (distance > 1e-6) out.set(offsetX / distance, 0, offsetZ / distance);
    else out.set(0, 0, 0);

    return distance;
}

export function forwardFromYaw(yaw: number, out: Vector3, length = 1): Vector3 {
    return out.set(Math.sin(yaw) * length, 0, Math.cos(yaw) * length);
}

export function pointAtYaw(
    centre: Vector3,
    yaw: number,
    distance: number,
    out: Vector3,
    y = centre.y
): Vector3 {
    return out.set(centre.x + Math.sin(yaw) * distance, y, centre.z + Math.cos(yaw) * distance);
}

export function pointAtAngle(
    centreX: number,
    centreZ: number,
    angle: number,
    distance: number
): [number, number] {
    return [centreX + Math.cos(angle) * distance, centreZ + Math.sin(angle) * distance];
}

export function* ringCandidates(
    centreX: number,
    centreZ: number,
    ringRadius: number,
    radiusAttempts: number,
    angleAttempts: number,
    baseAngle: number
): Generator<[number, number, number]> {
    for (let radiusStep = 0; radiusStep < radiusAttempts; radiusStep += 1) {
        const radius = ringRadius * (1 - radiusStep / (radiusAttempts - 1));
        for (let angleStep = 0; angleStep < angleAttempts; angleStep += 1) {
            const angle = baseAngle + angleStep * GOLDEN_ANGLE;
            yield [centreX + Math.sin(angle) * radius, centreZ + Math.cos(angle) * radius, radius];
        }
    }
}

export function randomPointInDisc(nextRandom: RandomSource, radius: number): [number, number] {
    return pointAtAngle(0, 0, nextRandom() * FULL_TURN, Math.sqrt(nextRandom()) * radius);
}

export function rankShares<Item>(
    items: readonly Item[],
    valueOf: (item: Item) => number,
    idOf: (item: Item) => string
): number[] {
    const order = items
        .map((_, index) => index)
        .sort(
            (first, second) =>
                valueOf(items[first]) - valueOf(items[second]) ||
                TEXT_ORDER.compare(idOf(items[first]), idOf(items[second]))
        );
    const shares = new Array<number>(items.length).fill(0);
    const lastRank = Math.max(1, items.length - 1);
    for (let rank = 0; rank < order.length; rank += 1) shares[order[rank]] = rank / lastRank;
    return shares;
}

export function groupByKey<Item, Key>(
    items: readonly Item[],
    keyOf: (item: Item) => Key
): Map<Key, Item[]> {
    const groups = new Map<Key, Item[]>();
    for (const item of items) {
        const key = keyOf(item);
        const group = groups.get(key);
        if (group) group.push(item);
        else groups.set(key, [item]);
    }
    return groups;
}

export function smoothCurveValue(
    before: number,
    start: number,
    end: number,
    after: number,
    travelRatio: number
): number {
    const squared = travelRatio * travelRatio;
    const cubed = squared * travelRatio;

    return (
        0.5 *
        (2 * start +
            (end - before) * travelRatio +
            (2 * before - 5 * start + 4 * end - after) * squared +
            (-before + 3 * start - 3 * end + after) * cubed)
    );
}

export function firstFit<Result>(attempts: number, tryOnce: () => Result | null): Result | null {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        const result = tryOnce();
        if (result !== null) return result;
    }
    return null;
}

export function advanceBy(state: RootState, deltaSeconds: number): void {
    state.advance(state.clock.elapsedTime + deltaSeconds);
}

export function countDownTimers<Key>(timers: Map<Key, number>, elapsedSeconds: number): void {
    if (timers.size === 0) return;
    COUNTDOWN.elapsedSeconds = elapsedSeconds;
    timers.forEach(countDownTimer);
}

function countDownTimer<Key>(remaining: number, key: Key, timers: Map<Key, number>): void {
    const left = remaining - COUNTDOWN.elapsedSeconds;
    if (left <= 0) timers.delete(key);
    else timers.set(key, left);
}

export function hashString(value: string): number {
    let hash = 0;

    for (let index = 0; index < value.length; index += 1)
        hash = (hash * 31 + value.charCodeAt(index)) >>> 0;

    return hash;
}

export function derivedSeed(parent: number, stage: string, item: string | number = 0): number {
    return hashString(`${parent}:${stage}:${item}`);
}

export function createSeededRandom(seed: number): RandomSource {
    let state = seed >>> 0;

    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let value = Math.imul(state ^ (state >>> 15), 1 | state);
        value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;

        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

export function randomOffset(nextRandom: RandomSource, maximumOffset: number): number {
    return (nextRandom() * 2 - 1) * maximumOffset;
}

export function requireAbove(name: string, value: number, floor: number): number {
    if (!(value > floor)) throw new Error(ERRORS.valueBelowFloor(name, value, floor));

    return value;
}

export function pickRandom<T>(items: readonly T[], nextRandom: RandomSource = Math.random): T {
    const picked = items[Math.floor(nextRandom() * items.length)];

    if (picked === undefined) throw new Error(ERRORS.pickFromEmptyList);

    return picked;
}

export function pickRandomOrNull<T>(items: readonly T[], nextRandom: RandomSource): T | null {
    if (items.length === 0) return null;
    if (items.length === 1) return items[0];

    return items[Math.floor(nextRandom() * items.length)];
}

export function pickRandomSubset<T>(
    items: readonly T[],
    count: number,
    nextRandom: RandomSource
): T[] {
    const shuffled = [...items];

    for (let index = shuffled.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(nextRandom() * (index + 1));
        const swapped = shuffled[index];
        shuffled[index] = shuffled[swapIndex];
        shuffled[swapIndex] = swapped;
    }

    return count >= shuffled.length ? shuffled : shuffled.slice(0, count);
}

export function asArray<T>(value: T | T[]): T[] {
    return Array.isArray(value) ? value : [value];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

export function keysOf<Source extends object>(source: Source): Extract<keyof Source, string>[];
export function keysOf(source: object): string[] {
    return Object.keys(source);
}

export function recordOf<Key extends string, Value>(
    keys: readonly Key[],
    valueFor: (key: Key) => Value
): Record<Key, Value>;
export function recordOf(
    keys: readonly string[],
    valueFor: (key: string) => unknown
): Record<string, unknown> {
    return Object.fromEntries(keys.map((key) => [key, valueFor(key)]));
}

export function mapFields<Source extends object, Key extends keyof Source>(
    source: Source,
    keys: readonly Key[],
    transform: (value: Source[Key]) => Source[Key]
): Source {
    const mapped = { ...source };
    for (const key of keys) mapped[key] = transform(source[key]);
    return mapped;
}

export function isFrameHeld(session: ISessionSlice, rendersOnlyWhilePlaying: boolean): boolean {
    return rendersOnlyWhilePlaying && (session.phase !== "playing" || session.isPaused);
}

export function ascending(first: number, second: number): number {
    return first - second;
}

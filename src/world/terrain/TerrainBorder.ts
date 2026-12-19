import { closedRidgeLimit, PLAYER_MOTOR_TUNING, STEEPEST_WALKABLE_ANGLE } from "@/constants/player";
import { edgeClaimOf, EDGE_LIP_REACH, RING_RULES } from "@/constants/realm";
import { TERRAIN } from "@/constants/world";
import { CutOutline, distanceOutsideBoxFrame, roundedBoxBulge } from "@/lib/groundBoxes";
import {
    clamp,
    FULL_TURN,
    lerp,
    requireAbove,
    smoothstep,
    wrapTurn,
    yawFromDirection,
} from "@/lib/helpers";
import { FractalNoise } from "@/lib/noise";
import type { IPlanBoundary, IRingStretch, RingKind } from "@/types/realm";
import type { IBorderProfile, IThemeBorder } from "@/types/themes";
import type { IBoxFrame, IEdgeStrip } from "@/types/world";
import type { GroundSampler } from "@/world/ChapterGeometry";

const RING_KINDS: readonly RingKind[] = ["vista", "bank", "wall"];

const MIXED_KINDS = -1;

const HEADING_STEPS = 2048;

const HEADING_STEP = FULL_TURN / HEADING_STEPS;

const RIDGE_NOISE_OCTAVES = 3;

const RIDGE_NOISE_GAIN = 0.5;

const RIDGE_NOISE_SEED_OFFSET = 23;

const SEAM_CHECK_STEPS = 16;

const CLIMBABLE_RISE = Math.tan(PLAYER_MOTOR_TUNING.maxSlopeClimbAngle);

const FALLBACK_STRETCHES: readonly IRingStretch[] = [{ heading: 0, kind: "bank" }];

interface IStretchShape {
    profile: IBorderProfile;
    riseRun: number;
    crestEnd: number;
    walkHeights: Float64Array;
}

interface IOpeningFace {
    dropHeight: number;
    faceRun: number;
    solidReach: number;
}

export class TerrainBorder {
    readonly profileWidth: number;
    readonly crestWidth: number;
    readonly outerReach: number;
    readonly openingFaceRun: number;
    readonly openings: readonly EdgeOpening[];
    private readonly stretches: readonly IStretchShape[];
    private readonly fenceReaches: Float64Array;
    private readonly dropOffRun: number;
    private readonly blend: StretchBlend;
    private readonly ridgeNoise: FractalNoise;

    constructor(
        readonly themeBorder: IThemeBorder,
        boundary: IPlanBoundary | null,
        seed: number,
        strips: readonly IEdgeStrip[],
        openingNoise: FractalNoise
    ) {
        const { flatReach, dropHeight, dropSlopeAngle, stretches: profiles } = themeBorder;
        requireAbove("border drop slope", dropSlopeAngle, STEEPEST_WALKABLE_ANGLE);
        const riseRuns = RING_KINDS.map((kind) => {
            requireClosedProfile(kind, profiles[kind]);
            return riseRunOf(profiles[kind]);
        });
        this.profileWidth = Math.max(...riseRuns);
        this.crestWidth = Math.max(...RING_KINDS.map((kind) => profiles[kind].crestWidth));
        const walkStep = this.profileWidth / TERRAIN.borderProfileSampleCount;
        this.stretches = RING_KINDS.map((kind, index) => ({
            profile: profiles[kind],
            riseRun: riseRuns[index],
            crestEnd: flatReach + riseRuns[index] + profiles[kind].crestWidth,
            walkHeights: walkHeightsOf(profiles[kind], riseRuns[index], walkStep),
        }));
        const dropTangent = Math.tan(dropSlopeAngle);
        this.dropOffRun = dropHeight / dropTangent;
        this.outerReach =
            Math.max(...this.stretches.map(({ crestEnd }) => crestEnd)) + this.dropOffRun;

        const walkHeights = this.stretches.map((stretch) => stretch.walkHeights);
        const kindShares = new Float64Array(RING_KINDS.length);
        this.fenceReaches = Float64Array.from(RING_KINDS, (_, kindIndex) => {
            kindShares.fill(0);
            kindShares[kindIndex] = 1;
            return (
                walkLimitOf(walkHeights, kindShares, walkStep, flatReach) + TERRAIN.targetCellSize
            );
        });
        requireClosedSeams(walkHeights, this.fenceReaches, walkStep, flatReach);

        const vista = profiles.vista;
        const faceRun = (vista.profileHeight + vista.ridgeNoiseHeight + dropHeight) / dropTangent;
        requireAbove(
            "opening face angle",
            Math.atan(dropHeight / faceRun),
            STEEPEST_WALKABLE_ANGLE
        );
        this.openingFaceRun = faceRun;
        const face: IOpeningFace = {
            dropHeight,
            faceRun,
            solidReach: flatReach - EDGE_LIP_REACH,
        };
        this.openings = strips.map((strip) => new EdgeOpening(strip, face, openingNoise));

        const blendLength = clamp(
            this.profileWidth + this.crestWidth,
            RING_RULES.blendRange[0],
            RING_RULES.blendRange[1]
        );
        this.blend = new StretchBlend(
            boundary?.ring.length ? boundary.ring : FALLBACK_STRETCHES,
            blendLength / 2 / (boundary?.radius ?? 1)
        );
        this.ridgeNoise = new FractalNoise(seed + RIDGE_NOISE_SEED_OFFSET);
    }

    elevationOffsetAt(localX: number, localZ: number, footprintDistance: number): number {
        let offset = this.riseAt(localX, localZ, footprintDistance);
        for (let index = 0; index < this.openings.length; index += 1)
            offset = this.openings[index].surfaceAt(localX, localZ, offset);
        return offset;
    }

    fenceReachAt(localX: number, localZ: number): number {
        return this.blendedAt(this.fenceReaches, localX, localZ);
    }

    kindValuesOf(valueByKind: Record<RingKind, number>): Float64Array {
        return Float64Array.from(RING_KINDS, (kind) => valueByKind[kind]);
    }

    blendedAt(valueByKind: Float64Array, localX: number, localZ: number): number {
        const soleKind = this.blend.resolveAt(localX, localZ);
        if (soleKind !== MIXED_KINDS) return valueByKind[soleKind];

        const { shares } = this.blend;
        let value = 0;
        for (let kind = 0; kind < RING_KINDS.length; kind += 1)
            value += shares[kind] * valueByKind[kind];
        return value;
    }

    private riseAt(localX: number, localZ: number, footprintDistance: number): number {
        if (footprintDistance <= this.themeBorder.flatReach) return 0;

        const soleKind = this.blend.resolveAt(localX, localZ);
        if (soleKind !== MIXED_KINDS)
            return this.stretchRiseAt(soleKind, localX, localZ, footprintDistance);

        const { shares } = this.blend;
        let rise = 0;
        for (let kind = 0; kind < RING_KINDS.length; kind += 1)
            if (shares[kind] > 0)
                rise += shares[kind] * this.stretchRiseAt(kind, localX, localZ, footprintDistance);
        return rise;
    }

    private stretchRiseAt(
        kind: number,
        localX: number,
        localZ: number,
        footprintDistance: number
    ): number {
        const { flatReach, dropHeight } = this.themeBorder;
        const { profile, riseRun, crestEnd } = this.stretches[kind];
        const riseShare = smoothstep(flatReach, flatReach + riseRun, footprintDistance);

        const ridge =
            profile.ridgeNoiseHeight > 0
                ? this.ridgeNoise.sampleSigned(
                      localX * profile.ridgeNoiseScale,
                      localZ * profile.ridgeNoiseScale,
                      RIDGE_NOISE_OCTAVES,
                      RIDGE_NOISE_GAIN
                  ) * profile.ridgeNoiseHeight
                : 0;
        const dropOff =
            footprintDistance > crestEnd
                ? dropHeight * smoothstep(crestEnd, crestEnd + this.dropOffRun, footprintDistance)
                : 0;
        return (
            Math.pow(riseShare, profile.profileCurve) * (profile.profileHeight + ridge) - dropOff
        );
    }
}

class StretchBlend {
    readonly shares = new Float32Array(RING_KINDS.length);
    private readonly shareRows: Float32Array;
    private readonly soleKinds: Int8Array;
    private readonly uniformKind: number;

    constructor(stretches: readonly IRingStretch[], halfBlend: number) {
        const kind = stretches[0]?.kind;
        if (kind && stretches.every((stretch) => stretch.kind === kind)) {
            this.uniformKind = RING_KINDS.indexOf(kind);
            this.shareRows = new Float32Array(0);
            this.soleKinds = new Int8Array(0);
            return;
        }
        this.shareRows = StretchBlend.buildShareRows(stretches, halfBlend);
        this.soleKinds = StretchBlend.findSoleKinds(this.shareRows);
        const firstKind = this.soleKinds[0];
        this.uniformKind = this.soleKinds.every((kind) => kind === firstKind)
            ? firstKind
            : MIXED_KINDS;
    }

    resolveAt(localX: number, localZ: number): number {
        if (this.uniformKind !== MIXED_KINDS) return this.uniformKind;
        const position = (Math.atan2(localZ, localX) + Math.PI) / HEADING_STEP;
        const lowerRow = Math.floor(position);
        const soleKind = this.soleKinds[lowerRow];
        if (soleKind !== MIXED_KINDS) return soleKind;

        const kinds = RING_KINDS.length;
        const lowerStart = lowerRow * kinds;
        const upperStart = lowerStart + kinds;
        const upperWeight = position - lowerRow;
        for (let kind = 0; kind < kinds; kind += 1)
            this.shares[kind] = lerp(
                this.shareRows[lowerStart + kind],
                this.shareRows[upperStart + kind],
                upperWeight
            );
        return MIXED_KINDS;
    }

    private static findSoleKinds(shareRows: Float32Array): Int8Array {
        const kinds = RING_KINDS.length;
        const soleKinds = new Int8Array(HEADING_STEPS + 1).fill(MIXED_KINDS);
        for (let row = 0; row <= HEADING_STEPS; row += 1)
            for (let kind = 0; kind < kinds; kind += 1)
                if (
                    shareRows[row * kinds + kind] === 1 &&
                    shareRows[(row + 1) * kinds + kind] === 1
                )
                    soleKinds[row] = kind;
        return soleKinds;
    }

    private static buildShareRows(
        stretches: readonly IRingStretch[],
        halfBlend: number
    ): Float32Array {
        const kinds = RING_KINDS.length;
        const ordered = [...stretches].sort((first, second) => first.heading - second.heading);
        const count = ordered.length;
        const kindIndices = ordered.map(({ kind }) => RING_KINDS.indexOf(kind));
        const shareRows = new Float32Array((HEADING_STEPS + 2) * kinds);
        let nextStart = 0;
        let previousHeading = -Infinity;
        for (let row = 0; row < HEADING_STEPS + 2; row += 1) {
            const heading = wrapTurn(row * HEADING_STEP - Math.PI);
            if (heading < previousHeading) nextStart = 0;
            previousHeading = heading;
            while (nextStart < count && ordered[nextStart].heading <= heading) nextStart += 1;
            const current = nextStart === 0 ? count - 1 : nextStart - 1;

            const next = (current + 1) % count;
            const sinceStart = wrapTurn(heading - ordered[current].heading);
            const untilNext = wrapTurn(ordered[next].heading - heading);
            const rowStart = row * kinds;
            const currentKind = kindIndices[current];
            if (count > 1 && sinceStart < halfBlend) {
                const currentShare = smoothstep(-halfBlend, halfBlend, sinceStart);
                shareRows[rowStart + currentKind] += currentShare;
                shareRows[rowStart + kindIndices[(current + count - 1) % count]] +=
                    1 - currentShare;
            } else if (count > 1 && untilNext < halfBlend) {
                const currentShare = smoothstep(-halfBlend, halfBlend, untilNext);
                shareRows[rowStart + currentKind] += currentShare;
                shareRows[rowStart + kindIndices[next]] += 1 - currentShare;
            } else shareRows[rowStart + currentKind] = 1;
        }
        return shareRows;
    }
}

export class EdgeOpening {
    readonly frame: IBoxFrame;
    readonly yaw: number;
    readonly dropHeight: number;
    readonly extentX: number;
    readonly extentZ: number;
    rim = 0;
    private readonly faceRun: number;
    private readonly solidReach: number;
    private readonly outline: CutOutline;
    private readonly minX: number;
    private readonly maxX: number;
    private readonly minZ: number;
    private readonly maxZ: number;

    constructor(
        readonly strip: IEdgeStrip,
        { dropHeight, faceRun, solidReach }: IOpeningFace,
        noise: FractalNoise
    ) {
        const frame = edgeClaimOf(strip);
        const fade = TERRAIN.edgeStripFade;
        this.frame = frame;
        this.yaw = yawFromDirection(strip.outwardX, strip.outwardZ);
        this.dropHeight = dropHeight;
        this.faceRun = faceRun;
        this.solidReach = solidReach;
        this.extentX =
            frame.halfWidth * Math.abs(frame.cosine) + frame.halfDepth * Math.abs(frame.sine);
        this.extentZ =
            frame.halfWidth * Math.abs(frame.sine) + frame.halfDepth * Math.abs(frame.cosine);
        this.minX = frame.centerX - this.extentX;
        this.maxX = frame.centerX + this.extentX;
        this.minZ = frame.centerZ - this.extentZ;
        this.maxZ = frame.centerZ + this.extentZ;
        const cornerRadius = Math.min(faceRun, strip.halfWidth);
        const bulge = roundedBoxBulge(cornerRadius);
        this.outline = new CutOutline(
            {
                centerX: frame.centerX,
                centerZ: frame.centerZ,
                cosine: frame.cosine,
                sine: frame.sine,
                halfWidth: frame.halfWidth - bulge,
                halfDepth: frame.halfDepth - bulge,
                cornerRadius,
                growth: -fade,
                outerGrowth: 0,
                outerNoiseScale: 0,
                faceSide: 0,
                laneEdge: 0,
                laneBlend: 0,
            },
            noise,
            1 / (FULL_TURN * Math.sqrt(cornerRadius * fade))
        );
    }

    surfaceAt(x: number, z: number, surround: number): number {
        const share = this.cutShareAt(x, z);
        return share > 0 ? lerp(surround, -this.dropHeight, share) : surround;
    }

    depthAt(x: number, z: number): number {
        return this.dropHeight * this.cutShareAt(x, z);
    }

    isCut(x: number, z: number): boolean {
        return this.isWithin(x, z, 0) && this.outline.distanceAt(x, z) < 0;
    }

    cutDistanceWithin(x: number, z: number, reach: number): number {
        return this.isWithin(x, z, reach) ? this.outline.distanceAt(x, z) : Infinity;
    }

    isNearLip(x: number, z: number, outside: number): boolean {
        if (!this.isWithin(x, z, 0)) return false;
        const distance = this.outline.distanceAt(x, z);
        return (
            distance <= outside &&
            distance >= -this.faceRun * TERRAIN.stampRefinement.openingInsideShare
        );
    }

    distanceOutsideFrame(x: number, z: number): number {
        return distanceOutsideBoxFrame(x, z, this.frame);
    }

    sideAcrossAt(along: number, side: number, inset: number): number | null {
        return this.outline.edgeAcrossAt(along - this.frame.halfDepth, side, inset);
    }

    lipAlongAt(across: number, inset: number): number | null {
        const { strip, frame } = this;
        return this.outline.edgeAlongRay(
            strip.lipX + strip.outwardZ * across,
            strip.lipZ - strip.outwardX * across,
            strip.outwardX,
            strip.outwardZ,
            frame.halfDepth,
            -(inset + TERRAIN.edgeStripFade),
            inset
        );
    }

    settleRim(
        elevationAt: GroundSampler,
        footprintDistanceAt: GroundSampler,
        spacing: number
    ): void {
        const { strip, frame, solidReach } = this;
        const alongSteps = Math.max(1, Math.ceil(solidReach / spacing));
        const acrossSteps = Math.max(1, Math.ceil((frame.halfWidth * 2) / spacing));
        let rim = Infinity;
        for (let alongStep = 0; alongStep <= alongSteps; alongStep += 1) {
            const along = (solidReach * alongStep) / alongSteps;
            const rowX = strip.lipX + strip.outwardX * along;
            const rowZ = strip.lipZ + strip.outwardZ * along;
            for (let acrossStep = 0; acrossStep <= acrossSteps; acrossStep += 1) {
                const across = frame.halfWidth * ((acrossStep / acrossSteps) * 2 - 1);
                const x = rowX + strip.outwardZ * across;
                const z = rowZ - strip.outwardX * across;
                if (this.outline.distanceAt(x, z) >= 0 && footprintDistanceAt(x, z) <= solidReach)
                    rim = Math.min(rim, elevationAt(x, z));
            }
        }
        this.rim = rim;
    }

    private cutShareAt(x: number, z: number): number {
        if (!this.isWithin(x, z, 0)) return 0;
        const distance = this.outline.distanceAt(x, z);
        return distance < 0 ? smoothstep(0, this.faceRun, -distance) : 0;
    }

    private isWithin(x: number, z: number, margin: number): boolean {
        return (
            x >= this.minX - margin &&
            x <= this.maxX + margin &&
            z >= this.minZ - margin &&
            z <= this.maxZ + margin
        );
    }
}

function requireClosedProfile(kind: RingKind, profile: IBorderProfile): void {
    requireAbove(
        `${kind} border ridge noise limit`,
        closedRidgeLimit(kind, profile),
        profile.ridgeNoiseHeight
    );
}

function riseRunOf({
    steepestSlopeAngle,
    profileHeight,
    ridgeNoiseHeight,
    profileCurve,
}: IBorderProfile): number {
    const sampleCount = TERRAIN.borderProfileSampleCount;
    let steepestStep = 0;
    let previousShare = 0;
    for (let sample = 1; sample <= sampleCount; sample += 1) {
        const share = Math.pow(smoothstep(0, sampleCount, sample), profileCurve);
        steepestStep = Math.max(steepestStep, (share - previousShare) * sampleCount);
        previousShare = share;
    }
    return ((profileHeight + ridgeNoiseHeight) * steepestStep) / Math.tan(steepestSlopeAngle);
}

function walkHeightsOf(
    { profileHeight, ridgeNoiseHeight, profileCurve }: IBorderProfile,
    riseRun: number,
    walkStep: number
): Float64Array {
    const lowestHeight = profileHeight - ridgeNoiseHeight;
    return Float64Array.from(
        { length: TERRAIN.borderProfileSampleCount + 1 },
        (_, sample) =>
            Math.pow(smoothstep(0, riseRun, walkStep * sample), profileCurve) * lowestHeight
    );
}

function walkLimitOf(
    walkHeights: readonly Float64Array[],
    kindShares: Float64Array,
    walkStep: number,
    flatReach: number
): number {
    const sampleCount = TERRAIN.borderProfileSampleCount;
    let previousHeight = 0;
    for (let sample = 1; sample <= sampleCount; sample += 1) {
        let height = 0;
        for (let kind = 0; kind < walkHeights.length; kind += 1)
            if (kindShares[kind] > 0) height += kindShares[kind] * walkHeights[kind][sample];
        if ((height - previousHeight) / walkStep > CLIMBABLE_RISE)
            return flatReach + walkStep * sample;
        previousHeight = height;
    }
    return flatReach + walkStep * sampleCount;
}

function requireClosedSeams(
    walkHeights: readonly Float64Array[],
    fenceReaches: Float64Array,
    walkStep: number,
    flatReach: number
): void {
    const kindShares = new Float64Array(walkHeights.length);
    for (let first = 0; first < walkHeights.length; first += 1)
        for (let second = first + 1; second < walkHeights.length; second += 1)
            for (let step = 1; step < SEAM_CHECK_STEPS; step += 1) {
                const secondShare = step / SEAM_CHECK_STEPS;
                kindShares.fill(0);
                kindShares[first] = 1 - secondShare;
                kindShares[second] = secondShare;
                requireAbove(
                    `border fence margin across the ${RING_KINDS[first]} to ${RING_KINDS[second]} seam`,
                    lerp(fenceReaches[first], fenceReaches[second], secondShare) -
                        walkLimitOf(walkHeights, kindShares, walkStep, flatReach),
                    0
                );
            }
}

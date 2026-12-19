import type { RingKind, IRingStretch } from "@/types/realm";
import { RING_RULES, roomEdgeStripOf } from "@/constants/realm";
import { ascending, wrapTurn, FULL_TURN, createSeededRandom } from "@/lib/helpers";
import { roomFloorOf } from "@/services/realm/worldPlanner/PlanBasics";
import type { IRoomPlan } from "@/services/realm/worldPlanner/WorldPlanner";

interface IRingPiece {
    start: number;
    length: number;
    kind: RingKind | null;
}

export class RingPlanner {
    constructor(
        private readonly rooms: readonly IRoomPlan[],
        private readonly centre: readonly [number, number],
        private readonly radius: number,
        private readonly seed: number
    ) {}

    plan(): IRingStretch[] {
        const shortest = RING_RULES.minimumStretch / this.radius;
        const vistas = this.vistaArcs(shortest);
        const pieces: IRingPiece[] = vistas.map(({ start }) => ({
            start,
            length: 0,
            kind: "vista",
        }));
        const roomHeadings = this.rooms
            .map(({ region }) => this.headingOf(region.mapPosition[0], region.mapPosition[1]))
            .sort(ascending);
        for (const [index, heading] of roomHeadings.entries()) {
            const gap = wrapTurn(roomHeadings[(index + 1) % roomHeadings.length] - heading);
            const cut = wrapTurn(heading + gap / 2);
            if (!vistas.some((vista) => wrapTurn(cut - vista.start) < vista.length))
                pieces.push({ start: cut, length: 0, kind: null });
        }
        for (const { start, length } of vistas)
            pieces.push({ start: wrapTurn(start + length), length: 0, kind: null });
        pieces.sort((first, second) => first.start - second.start);
        for (const [index, piece] of pieces.entries())
            piece.length =
                wrapTurn(pieces[(index + 1) % pieces.length].start - piece.start) || FULL_TURN;
        RingPlanner.mergeShort(pieces, shortest);
        let free: RingKind = createSeededRandom(this.seed)() < 0.5 ? "bank" : "wall";
        const kinds = pieces.map(({ kind }): RingKind => {
            if (kind !== null) return kind;
            const picked = free;
            free = free === "bank" ? "wall" : "bank";
            return picked;
        });
        return pieces.flatMap(({ start }, index): IRingStretch[] =>
            pieces.length > 1 && kinds[(index - 1 + pieces.length) % pieces.length] === kinds[index]
                ? []
                : [{ heading: start, kind: kinds[index] }]
        );
    }

    private vistaArcs(shortest: number): { start: number; length: number }[] {
        const [centerX, centerZ] = this.centre;
        const radiusSquared = this.radius * this.radius;
        const blend = RING_RULES.blendRange[1] / this.radius;
        const arcs = this.rooms.flatMap(({ region, outward, lane }) => {
            if (!outward) return [];
            const strip = roomEdgeStripOf(roomFloorOf(region), outward, false, lane);
            const [startAngle, endAngle] = [-1, 1].map((side) => {
                const fromX = strip.lipX - side * strip.outwardZ * strip.halfWidth - centerX;
                const fromZ = strip.lipZ + side * strip.outwardX * strip.halfWidth - centerZ;
                const along = fromX * strip.outwardX + fromZ * strip.outwardZ;
                const travel =
                    Math.sqrt(along * along - (fromX * fromX + fromZ * fromZ - radiusSquared)) -
                    along;
                return Math.atan2(fromZ + strip.outwardZ * travel, fromX + strip.outwardX * travel);
            });
            const span = wrapTurn(endAngle - startAngle);
            const length = Math.max(span + 2 * blend, shortest);
            return [{ start: wrapTurn(startAngle - (length - span) / 2), length }];
        });
        arcs.sort((first, second) => first.start - second.start);
        const merged: { start: number; length: number }[] = [];
        for (const arc of arcs) {
            const previous = merged[merged.length - 1];
            if (previous && arc.start - (previous.start + previous.length) < shortest)
                previous.length = Math.max(
                    previous.length,
                    arc.start + arc.length - previous.start
                );
            else merged.push(arc);
        }
        const firstArc = merged[0];
        const lastArc = merged[merged.length - 1];
        if (
            merged.length > 1 &&
            firstArc.start + FULL_TURN - (lastArc.start + lastArc.length) < shortest
        ) {
            firstArc.length = firstArc.start + firstArc.length + FULL_TURN - lastArc.start;
            firstArc.start = lastArc.start;
            merged.pop();
        }
        return merged;
    }

    private headingOf(x: number, z: number): number {
        return wrapTurn(Math.atan2(z - this.centre[1], x - this.centre[0]));
    }

    private static mergeShort(pieces: IRingPiece[], shortest: number): void {
        for (let index = 0; index < pieces.length && pieces.length > 1;) {
            const piece = pieces[index];
            if (piece.kind !== null || piece.length >= shortest) {
                index += 1;
                continue;
            }
            const before = pieces[(index - 1 + pieces.length) % pieces.length];
            const after = pieces[(index + 1) % pieces.length];
            if (before.kind === null) before.length += piece.length;
            else {
                after.start = piece.start;
                after.length += piece.length;
            }
            pieces.splice(index, 1);
            index = 0;
        }
    }
}

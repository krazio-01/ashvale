import type { WebGLRenderer } from "three";
import { FRAME_RATE_METER } from "@/constants/ui";

const TIMER_EXTENSION = "EXT_disjoint_timer_query_webgl2";

const NANOSECONDS_PER_MILLISECOND = 1e6;

interface IGpuTimerExtension {
    readonly TIME_ELAPSED_EXT: number;
    readonly GPU_DISJOINT_EXT: number;
}

interface IGpuTimeTotals {
    gpuMsSum: number;
    gpuMsCount: number;
}

export class GpuFrameTimer {
    private readonly pending: WebGLQuery[] = [];
    private readonly free: WebGLQuery[] = [];
    private active: WebGLQuery | null = null;

    private constructor(
        private readonly gl: WebGL2RenderingContext,
        private readonly extension: IGpuTimerExtension
    ) {}

    static create(renderer: WebGLRenderer): GpuFrameTimer | null {
        const gl = renderer.getContext();
        if (!(gl instanceof WebGL2RenderingContext)) return null;
        const extension: IGpuTimerExtension | null = gl.getExtension(TIMER_EXTENSION);
        return extension ? new GpuFrameTimer(gl, extension) : null;
    }

    begin(): void {
        if (this.active || this.pending.length >= FRAME_RATE_METER.maxPendingGpuQueries) return;
        const { gl, extension } = this;
        const query = this.free.pop() ?? gl.createQuery();
        gl.beginQuery(extension.TIME_ELAPSED_EXT, query);
        this.active = query;
    }

    end(): void {
        const { gl, extension, active } = this;
        if (!active) return;
        gl.endQuery(extension.TIME_ELAPSED_EXT);
        this.pending.push(active);
        this.active = null;
    }

    collect(totals: IGpuTimeTotals): void {
        const { gl, extension, pending } = this;
        let query = pending[0];
        if (!query || !gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return;
        if (gl.getParameter(extension.GPU_DISJOINT_EXT)) {
            for (const discarded of pending) gl.deleteQuery(discarded);
            pending.length = 0;
            return;
        }
        do {
            pending.shift();
            totals.gpuMsSum +=
                gl.getQueryParameter(query, gl.QUERY_RESULT) / NANOSECONDS_PER_MILLISECOND;
            totals.gpuMsCount += 1;
            this.free.push(query);
            query = pending[0];
        } while (query && gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE));
    }

    dispose(): void {
        const { gl, pending, free, active } = this;
        if (active) gl.deleteQuery(active);
        for (const query of pending) gl.deleteQuery(query);
        for (const query of free) gl.deleteQuery(query);
        pending.length = 0;
        free.length = 0;
        this.active = null;
    }
}

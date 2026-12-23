import { BlendFunction, Effect, EffectAttribute, EffectPass } from "postprocessing";
import { Uniform, Vector3, Vector4 } from "three";
import type { Camera, WebGLRenderer, WebGLRenderTarget } from "three";
import { SCREEN_FEEDBACK } from "@/constants/effects";
import { STYLE } from "@/constants/world";
import { GRADE_FRAGMENT_SHADER, PUNCH_FRAGMENT_SHADER } from "@/shaders/colourGrade";
import { SCREEN_TINT_FRAGMENT_SHADER, SCREEN_WARP_FRAGMENT_SHADER } from "@/shaders/screenFeedback";
import { store } from "@/store/store";

class ColourEffect extends Effect {
    constructor(name: string, shader: string, uniforms: Map<string, Uniform<unknown>>) {
        super(name, shader, { blendFunction: BlendFunction.NORMAL, uniforms });
    }
}

class ScreenTintEffect extends Effect {
    private readonly frame = store.getState().hud.frame.screen;
    private readonly overlay: Uniform<Vector4>;
    private readonly vignette: Uniform<number>;
    private readonly saturation: Uniform<number>;
    private wasActive = false;

    constructor() {
        const overlay = new Uniform(new Vector4(0, 0, 0, 0));
        const vignette = new Uniform(0);
        const saturation = new Uniform(1);
        super("ScreenTintEffect", SCREEN_TINT_FRAGMENT_SHADER, {
            blendFunction: BlendFunction.NORMAL,
            uniforms: new Map<string, Uniform<unknown>>([
                ["overlay", overlay],
                ["vignette", vignette],
                ["saturation", saturation],
            ]),
        });
        this.overlay = overlay;
        this.vignette = vignette;
        this.saturation = saturation;
    }

    update(): void {
        const frame = this.frame;
        if (!frame.isActive && !this.wasActive) return;
        this.wasActive = frame.isActive;
        this.overlay.value.set(
            frame.overlayRed,
            frame.overlayGreen,
            frame.overlayBlue,
            frame.overlayAlpha
        );
        this.vignette.value = frame.vignette;
        this.saturation.value = frame.saturation;
    }
}

class ScreenWarpEffect extends Effect {
    readonly frame = store.getState().hud.frame.screen;
    private readonly aberration: Uniform<number>;
    private readonly radialBlur: Uniform<number>;

    constructor() {
        const aberration = new Uniform(0);
        const radialBlur = new Uniform(0);
        super("ScreenWarpEffect", SCREEN_WARP_FRAGMENT_SHADER, {
            blendFunction: BlendFunction.NORMAL,
            attributes: EffectAttribute.CONVOLUTION,
            uniforms: new Map<string, Uniform<unknown>>([
                ["aberration", aberration],
                ["radialBlur", radialBlur],
            ]),
        });
        this.aberration = aberration;
        this.radialBlur = radialBlur;
    }

    update(): void {
        this.aberration.value = this.frame.aberration * SCREEN_FEEDBACK.maximumAberrationShare;
        this.radialBlur.value = this.frame.radialBlur * SCREEN_FEEDBACK.maximumBlurShare;
    }
}

class ScreenWarpPass extends EffectPass {
    declare skipRendering: boolean;
    private isForced = false;
    private readonly warp: ScreenWarpEffect;

    constructor(camera: Camera) {
        const warp = new ScreenWarpEffect();
        super(camera, warp);
        this.warp = warp;
    }

    async drawnDuring<Result>(start: () => Promise<Result>): Promise<Result> {
        this.isForced = true;
        try {
            return await start();
        } finally {
            this.isForced = false;
        }
    }

    render(
        renderer: WebGLRenderer,
        inputBuffer: WebGLRenderTarget,
        outputBuffer: WebGLRenderTarget,
        deltaTime?: number,
        stencilTest?: boolean
    ): void {
        const { frame } = this.warp;
        const isDrawn = this.isForced || frame.aberration > 0 || frame.radialBlur > 0;
        this.skipRendering = !isDrawn;
        this.needsSwap = isDrawn;
        super.render(renderer, inputBuffer, outputBuffer, deltaTime, stencilTest);
    }
}

export function createScreenEffects(camera: Camera) {
    return { tint: new ScreenTintEffect(), warp: new ScreenWarpPass(camera) };
}

export function createColourEffects() {
    const { whiteBalance, vignette, punch } = STYLE.grade;

    const gradeUniforms = new Map<string, Uniform<unknown>>();
    gradeUniforms
        .set(
            "whiteBalance",
            new Uniform(new Vector3(whiteBalance.red, whiteBalance.green, whiteBalance.blue))
        )
        .set("vignette", new Uniform(vignette));

    const punchUniforms = new Map<string, Uniform<unknown>>();
    punchUniforms.set("saturation", new Uniform(1 + punch.amount * punch.saturation));

    return {
        grade: new ColourEffect("GradeEffect", GRADE_FRAGMENT_SHADER, gradeUniforms),
        punch: new ColourEffect("PunchEffect", PUNCH_FRAGMENT_SHADER, punchUniforms),
    };
}

import { SCREEN_FEEDBACK } from "@/constants/effects";
import { STYLE } from "@/constants/world";
import { glslFloat } from "@/shaders/sharedGlsl";

const { blurTaps } = SCREEN_FEEDBACK;

export const SCREEN_TINT_FRAGMENT_SHADER = `
    uniform vec4 overlay;
    uniform float vignette;
    uniform float saturation;

    void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 centred = uv - 0.5;
        float luma = dot(inputColor.rgb, vec3(${STYLE.grade.punch.lumaWeights.map(glslFloat).join(", ")}));
        vec3 colour = mix(vec3(luma), inputColor.rgb, saturation);
        colour *= 1.0 - vignette * dot(centred, centred) * 2.0;
        outputColor = vec4(mix(colour, overlay.rgb, overlay.a), inputColor.a);
    }
`;

export const SCREEN_WARP_FRAGMENT_SHADER = `
    uniform float aberration;
    uniform float radialBlur;

    vec3 sampleSplit(vec2 uv, vec2 split) {
        return vec3(
            texture2D(inputBuffer, uv - split).r,
            texture2D(inputBuffer, uv).g,
            texture2D(inputBuffer, uv + split).b
        );
    }

    void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 centred = uv - 0.5;
        vec2 split = centred * aberration;
        vec3 colour = inputColor.rgb;

        if (radialBlur > 0.0) {
            vec3 sum = vec3(0.0);
            for (int tap = 0; tap < ${blurTaps}; tap++) {
                float along = float(tap) / ${glslFloat(blurTaps - 1)};
                sum += sampleSplit(uv - centred * radialBlur * along, split);
            }
            colour = sum / ${glslFloat(blurTaps)};
        } else if (aberration > 0.0) {
            colour = sampleSplit(uv, split);
        }

        outputColor = vec4(colour, inputColor.a);
    }
`;

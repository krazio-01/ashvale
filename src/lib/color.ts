import { Matrix3, Color, Vector3 } from "three";
import type { IColorShift } from "@/types/themes";
import { clamp, FULL_TURN, lerp } from "@/lib/helpers";

export const OKLAB_MATRICES = {
    linearToCone: new Matrix3(
        0.4122214708,
        0.5363325363,
        0.0514459929,
        0.2119034982,
        0.6806995451,
        0.1073969566,
        0.0883024619,
        0.2817188376,
        0.6299787005
    ),
    coneToLab: new Matrix3(
        0.2104542553,
        0.793617785,
        -0.0040720468,
        1.9779984951,
        -2.428592205,
        0.4505937099,
        0.0259040371,
        0.7827717662,
        -0.808675766
    ),
    labToCone: new Matrix3(
        1,
        0.3963377774,
        0.2158037573,
        1,
        -0.1055613458,
        -0.0638541728,
        1,
        -0.0894841775,
        -1.291485548
    ),
    coneToLinear: new Matrix3(
        4.0767416621,
        -3.3077115913,
        0.2309699292,
        -1.2684380046,
        2.6097574011,
        -0.3413193965,
        -0.0041960863,
        -0.7034186147,
        1.707614701
    ),
};

export function blendColors(fromHex: string, toHex: string, ratio: number): string {
    const blended = new Color(fromHex).lerp(new Color(toHex), clamp(ratio, 0, 1));

    return `#${blended.getHexString()}`;
}

export function shiftColorPerceptual(hex: string, shift: IColorShift): string {
    return `#${perceptuallyShiftedColor(hex, shift).getHexString()}`;
}

export function shiftedColor(hex: string, shift: IColorShift): Color {
    const color = perceptuallyShiftedColor(hex, shift);
    return color.setHex(color.getHex());
}

function perceptuallyShiftedColor(
    hex: string,
    { hueShift, saturationScale, lightnessShift }: IColorShift
): Color {
    const lab = toOklab(hex);
    const { x: lightness, y: greenRed, z: blueYellow } = lab;
    const hue = Math.atan2(blueYellow, greenRed) + hueShift * FULL_TURN;
    const chroma = Math.hypot(greenRed, blueYellow) * saturationScale;

    return colorFromOklab(
        lab.set(
            clamp(lightness + lightnessShift, 0, 1),
            chroma * Math.cos(hue),
            chroma * Math.sin(hue)
        )
    );
}

export function oklabOf(hex: string): [number, number, number] {
    const { x, y, z } = toOklab(hex);
    return [x, y, z];
}

function toOklab(hex: string): Vector3 {
    const { r, g, b } = new Color(hex);
    const cone = new Vector3(r, g, b).applyMatrix3(OKLAB_MATRICES.linearToCone);
    return cone
        .set(Math.cbrt(cone.x), Math.cbrt(cone.y), Math.cbrt(cone.z))
        .applyMatrix3(OKLAB_MATRICES.coneToLab);
}

export function tintKeepingLightness(
    hex: string,
    tintHex: string,
    strength: number,
    lightnessShift: number
): string {
    const lab = toOklab(hex);
    const tint = toOklab(tintHex);
    const blend = clamp(strength, 0, 1);

    lab.set(
        clamp(lab.x + lightnessShift, 0, 1),
        lerp(lab.y, tint.y, blend),
        lerp(lab.z, tint.z, blend)
    );
    return `#${colorFromOklab(lab).getHexString()}`;
}

function colorFromOklab(lab: Vector3): Color {
    const cone = lab.applyMatrix3(OKLAB_MATRICES.labToCone);
    const { x, y, z } = cone
        .set(cone.x ** 3, cone.y ** 3, cone.z ** 3)
        .applyMatrix3(OKLAB_MATRICES.coneToLinear);

    return new Color(clamp(x, 0, 1), clamp(y, 0, 1), clamp(z, 0, 1));
}

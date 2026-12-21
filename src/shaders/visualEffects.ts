import { TREE_ORIGIN_ATTRIBUTE } from "@/shaders/materialPatches";
import { metresToUnits, GRAVITY_MAGNITUDE } from "@/constants/world";
import { CLEAR_VIEW_DISTANCE } from "@/constants/player";
import {
    BIRD_MODEL,
    BIRD_PARTS,
    CONTINUOUS_MOTION,
    CRACK_WIDTH,
    DUST_GRAIN,
} from "@/constants/effects";
import { FULL_TURN } from "@/lib/helpers";
import type { IShaderPatch } from "@/types/world";
import type {
    ICanopyFallSpec,
    IDebrisBurstSpec,
    IGroundRingSpec,
    IParticleBurstSpec,
    IRibbonTrailSpec,
} from "@/types/effects";
import { SHARED_GLSL, glslFloat } from "@/shaders/sharedGlsl";

export const RIBBON_TRAIL_VERTEX_SHADER = `
attribute float age;
attribute float edge;
varying float vAge;
varying float vEdge;
void main() {
    vAge = age;
    vEdge = edge;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const CONTINUOUS_MAXIMUM_COLORS = 4;

const [swayAlongRate, swayAcrossRate] = CONTINUOUS_MOTION.swayRates.map(glslFloat);

const [cameraFadeNear, cameraFadeFar] = CONTINUOUS_MOTION.cameraFadeMetres.map((metres) =>
    glslFloat(metresToUnits(metres))
);
const [cameraFadeNearSizes, cameraFadeFarSizes] =
    CONTINUOUS_MOTION.cameraFadeParticleSizes.map(glslFloat);
const [edgeOnFadeStart, edgeOnFadeEnd] = CONTINUOUS_MOTION.edgeOnFade.map(glslFloat);

export const CONTINUOUS_VERTEX_SHADER = `
attribute vec3 anchor;
attribute vec4 seed;
uniform float time;
uniform vec3 extent;
uniform float lift;
uniform float lifetime;
uniform vec3 velocity;
uniform float sway;
uniform vec2 sizeRange;
uniform float growth;
uniform float stretch;
uniform float flicker;
uniform vec3 colors[${CONTINUOUS_MAXIMUM_COLORS}];
uniform float colorCount;
varying vec2 vCorner;
varying float vFade;
varying vec3 vColor;
varying float vFlap;
varying vec4 vFog;
#ifdef GROUND_FADE
varying vec3 vWorld;
#endif

${SHARED_GLSL.maths}
${SHARED_GLSL.skyFog}
#ifdef GUSTS
${SHARED_GLSL.wind}
#endif

void main() {
    float age = fract(time / lifetime + seed.x);
    vec3 drift = velocity * age * lifetime
        + sway * vec3(sin(time * ${swayAlongRate} + seed.y * ${glslFloat(FULL_TURN)}), 0.0, cos(time * ${swayAcrossRate} + seed.z * ${glslFloat(FULL_TURN)}));
    vec3 spread = (seed.yzw - 0.5) * extent;
    float edgeFade = 1.0;
#ifdef FOLLOW_CAMERA
    vec3 box = max(extent, vec3(0.001));
    vec3 relative = mod(spread + drift - cameraPosition + box * 0.5, box) - box * 0.5;
    vec3 centre = cameraPosition + vec3(0.0, lift, 0.0) + relative;
    vec3 edge = abs(relative) / (box * 0.5);
    edgeFade = 1.0 - smoothstep(${glslFloat(CONTINUOUS_MOTION.boxEdgeFade)}, 1.0, max(edge.x, edge.z));
#else
    vec3 centre = anchor + vec3(0.0, lift, 0.0) + spread + drift;
#endif
#ifdef GUSTS
    float gust = windGustAt(centre.xz);
    centre.xz += windDirection * gust * ${glslFloat(metresToUnits(CONTINUOUS_MOTION.gust.pushMetres))};
    edgeFade *= smoothstep(${glslFloat(CONTINUOUS_MOTION.gust.band[0])}, ${glslFloat(CONTINUOUS_MOTION.gust.band[1])}, gust);
#endif
    float pulse = 1.0 - flicker * 0.5 * (sin(time * ${glslFloat(CONTINUOUS_MOTION.flickerRate)} + seed.y * ${glslFloat(CONTINUOUS_MOTION.flickerScatter)}) * 0.5 + 0.5);
    float size = mix(sizeRange.x, sizeRange.y, seed.w) * mix(1.0, growth, age) * pulse;
#ifdef FAR_PULL
    vec3 fromCamera = centre - cameraPosition;
    float pull = min(1.0, ${glslFloat(CLEAR_VIEW_DISTANCE)} / length(fromCamera));
    centre = cameraPosition + fromCamera * pull;
    size *= pull;
#endif
#ifdef FOLLOW_CAMERA
    edgeFade *= smoothstep(
        max(${cameraFadeNear}, size * ${cameraFadeNearSizes}),
        max(${cameraFadeFar}, size * ${cameraFadeFarSizes}),
        length(centre - cameraPosition)
    );
#endif
    vec2 corner = position.xy;
#ifdef SPINS
    corner = rotation2d(seed.z * ${glslFloat(FULL_TURN)} + time * (seed.x - 0.5) * 2.0) * corner;
#endif
    vFog = styleFogAt(centre);
    vCorner = position.xy * 2.0;
    vFade = smoothstep(0.0, ${glslFloat(CONTINUOUS_MOTION.fadeInShare)}, age) * (1.0 - smoothstep(${glslFloat(CONTINUOUS_MOTION.fadeOutShare)}, 1.0, age)) * edgeFade * pulse;
    vColor = colors[int(min(floor(fract(seed.y * 7.13 + seed.z * 3.71) * colorCount), colorCount - 1.0))];
    vFlap = sin(time * ${glslFloat(CONTINUOUS_MOTION.flapRate)} + seed.x * ${glslFloat(FULL_TURN)});
#ifdef GROUND_FADE
    vWorld = centre;
#endif
#ifdef FACES_UP
    vFade *= smoothstep(${edgeOnFadeStart}, ${edgeOnFadeEnd}, abs(normalize(cameraPosition - centre).y));
    vec3 flatCorner = centre + vec3(corner.x * size, 0.0, corner.y * size * stretch);
#ifdef GROUND_FADE
    vWorld = flatCorner;
#endif
    gl_Position = projectionMatrix * viewMatrix * vec4(flatCorner, 1.0);
#else
    vec4 viewCentre = viewMatrix * vec4(centre, 1.0);
    viewCentre.xy += corner * vec2(size, size * stretch);
    gl_Position = projectionMatrix * viewCentre;
#endif
#ifdef FAR_PULL
    if (pull < 1.0) gl_Position.z = gl_Position.w;
#endif
}`;

const { flock } = CONTINUOUS_MOTION;
const { wing } = BIRD_MODEL;
const [flockFadeStart, flockFadeEnd] = flock.fadeOutSeconds.map(glslFloat);
const [flareStart, flareEnd] = flock.flareBand.map(glslFloat);
const [foldStart, foldEnd] = flock.foldBand.map(glslFloat);
const [idleStart, idleEnd] = flock.idleBand.map(glslFloat);
const [shoulderX, shoulderY, shoulderZ] = wing.shoulder.map(glslFloat);
const [neckY, neckZ] = BIRD_MODEL.head.neck.map(glslFloat);
const birdPart = (name: keyof typeof BIRD_PARTS) => glslFloat(BIRD_PARTS[name]);

export const FLOCK_VERTEX_SHADER = `
attribute vec3 anchor;
attribute vec4 seed;
attribute vec2 flight;
attribute float part;
uniform float time;
uniform float lift;
uniform vec3 velocity;
uniform float sway;
uniform vec2 sizeRange;
uniform vec3 colors[${CONTINUOUS_MAXIMUM_COLORS}];
uniform float colorCount;
uniform vec3 beakColor;
uniform vec3 legColor;
varying vec3 vColor;
varying float vFade;
varying vec4 vFog;

${SHARED_GLSL.skyFog}
${SHARED_GLSL.light}

mat3 turnX(float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c);
}

mat3 turnY(float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c);
}

mat3 turnZ(float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0);
}

void main() {
    float away = step(flight.y, flight.x);
    float flown = time - flight.x - seed.x * ${glslFloat(flock.takeoffSpreadSeconds)};
    float airborne = max(flown, 0.0);
    float landing = (time - flight.y - seed.x * ${glslFloat(flock.landSpreadSeconds)}) / ${glslFloat(flock.landSeconds)};
    float leaving = away * step(0.0, flown);
    float seatedEarly = away * (1.0 - step(0.0, flown));
    float arriving = (1.0 - away) * step(0.0, landing) * (1.0 - step(1.0, landing));
    float seatedLate = (1.0 - away) * step(1.0, landing);
    float glide = clamp(landing, 0.0, 1.0);

    float fade = leaving * (1.0 - smoothstep(${flockFadeStart}, ${flockFadeEnd}, airborne))
        + arriving * smoothstep(0.0, ${glslFloat(flock.settleSeconds)}, landing * ${glslFloat(flock.landSeconds)})
        + seatedEarly + seatedLate;
    if (fade < 0.002) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }

    vec3 heading = normalize(vec3(seed.y - 0.5, 0.0, seed.z - 0.5) + vec3(0.001, 0.0, 0.0));
    float hop = ${glslFloat(metresToUnits(flock.hopMetres))} * sin(${glslFloat(Math.PI)} * clamp(airborne / ${glslFloat(flock.hopSeconds)}, 0.0, 1.0));
    vec3 flightPath = heading * velocity.x * airborne
        + vec3(0.0, lift * (1.0 - exp(-airborne * ${glslFloat(flock.riseRate)})) + ${glslFloat(metresToUnits(flock.climbMetres))} * airborne + hop, 0.0)
        + sway * min(airborne, 1.0) * vec3(sin(time * ${swayAlongRate} + seed.x * ${glslFloat(FULL_TURN)}), 0.0, cos(time * ${swayAcrossRate} + seed.w * ${glslFloat(FULL_TURN)}));
    vec3 approach = (-heading * ${glslFloat(metresToUnits(flock.landApproachMetres))} + vec3(0.0, ${glslFloat(metresToUnits(flock.landHeightMetres))}, 0.0)) * pow(1.0 - glide, 2.0);
    vec3 offset = flightPath * leaving + approach * arriving;

    float folding = smoothstep(${foldStart}, ${foldEnd}, glide);
    float flare = smoothstep(${flareStart}, ${flareEnd}, glide) * (1.0 - folding);
    float open = max(leaving * smoothstep(0.0, ${glslFloat(flock.wingOpenSeconds)}, airborne), arriving * (1.0 - folding));
    float pitch = leaving * ${glslFloat(flock.climbPitch)} + arriving * mix(-${glslFloat(flock.glidePitch)}, ${glslFloat(flock.flarePitch)}, smoothstep(${flareStart}, ${flareEnd}, glide)) * (1.0 - folding);
    float beat = sin(time * ${glslFloat(CONTINUOUS_MOTION.flapRate)} + seed.x * ${glslFloat(FULL_TURN)});
    float amplitude = ${glslFloat(flock.flapAmplitude)} * (1.0 + ${glslFloat(flock.flareFlapBoost)} * flare);
    float idleTurn = ${glslFloat(flock.idleTurn)} * (1.0 - open) * sin(time * ${glslFloat(flock.idleRate)} + seed.y * ${glslFloat(FULL_TURN)}) * smoothstep(${idleStart}, ${idleEnd}, sin(time * ${glslFloat(flock.idleGapRate)} + seed.z * ${glslFloat(FULL_TURN)}));

    vec3 local = position;
    vec3 localNormal = normal;
    if (part > ${birdPart("wing")} - 0.5 && part < ${birdPart("wing")} + 0.5) {
        float side = position.x < 0.0 ? -1.0 : 1.0;
        vec3 shoulder = vec3(side * ${shoulderX}, ${shoulderY}, ${shoulderZ});
        float along = clamp((abs(position.x) - ${shoulderX}) / ${glslFloat(wing.halfSpan - wing.shoulder[0])}, 0.0, 1.0);
        float beatAngle = open * (${glslFloat(flock.flapBias)} + amplitude * beat * (1.0 + ${glslFloat(flock.wingTipLag)} * along));
        mat3 turn = turnZ(side * beatAngle) * turnY(side * (1.0 - open) * ${glslFloat(flock.foldSweep)});
        vec3 reach = position - shoulder;
        reach.x *= mix(${glslFloat(flock.foldLength)}, 1.0, open);
        local = shoulder + turn * reach;
        localNormal = turn * normal;
    } else if (part > ${birdPart("head")} - 0.5 && part < ${birdPart("beak")} + 0.5) {
        vec3 neck = vec3(0.0, ${neckY}, ${neckZ});
        mat3 turn = turnY(idleTurn);
        local = neck + turn * (position - neck);
        localNormal = turn * normal;
    }

    mat3 orient = mat3(heading.z, 0.0, -heading.x, 0.0, 1.0, 0.0, heading.x, 0.0, heading.z) * turnX(-pitch);
    float size = mix(sizeRange.x, sizeRange.y, seed.w);
    vec3 world = anchor + offset + orient * local * size;
    vec3 worldNormal = orient * localNormal;

    vec3 base = colors[int(min(floor(fract(seed.y * 7.13 + seed.z * 3.71) * colorCount), colorCount - 1.0))];
    vec3 tint = part < ${birdPart("head")} + 0.5 ? base
        : part < ${birdPart("beak")} + 0.5 ? beakColor
        : part < ${birdPart("tail")} + 0.5 ? base * ${glslFloat(BIRD_MODEL.shades.tail)}
        : part < ${birdPart("wing")} + 0.5 ? base * ${glslFloat(BIRD_MODEL.shades.wing)}
        : legColor;
    vColor = tint * styleSkyLight(styleDiffuse(dot(worldNormal, styleSunDirection)));
    vFade = fade;
    vFog = styleFogAt(world);
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

export const FLOCK_FRAGMENT_SHADER = `
uniform float opacity;
varying vec3 vColor;
varying float vFade;
varying vec4 vFog;

void main() {
    gl_FragColor = vec4(mix(vColor, vFog.rgb, vFog.a), vFade * opacity);
}`;

const [grainWavelengthCoarse, grainWavelengthFine] = DUST_GRAIN.wavelengths.map(glslFloat);
const [erodeStart, erodeEnd] = DUST_GRAIN.erodeRange.map(glslFloat);
const [shadeUnder, shadeTop] = DUST_GRAIN.shade.map(glslFloat);

export const PARTICLE_FRAGMENT_SHADER = `
uniform float opacity;
#ifdef SHAPE_DUST
varying vec2 vDust;
#endif
#if defined(SHAPE_DUST) || defined(GROUND_FADE)
${SHARED_GLSL.maths}
#endif
#ifdef GROUND_FADE
uniform sampler2D styleGroundField;
uniform vec4 styleGroundFieldFrame;
uniform float groundFade;
varying vec3 vWorld;
#endif
varying vec2 vCorner;
varying float vFade;
varying vec3 vColor;
varying float vFlap;
varying vec4 vFog;

void main() {
    float radius = length(vCorner);
    float shade = 1.0;
#if defined(SHAPE_SPARK)
    float alpha = smoothstep(1.0, 0.0, radius);
    gl_FragColor = vec4(vColor * (1.0 + vFade), alpha * vFade);
    return;
#elif defined(SHAPE_GLOW)
    float alpha = pow(1.0 - smoothstep(0.0, 1.0, radius), 2.0);
#elif defined(SHAPE_MIST)
    float alpha = pow(1.0 - smoothstep(0.15, 1.0, radius), 2.0);
#elif defined(SHAPE_DUST)
    float grain = layeredNoise(vCorner * ${glslFloat(DUST_GRAIN.scale)} + vDust.x * ${glslFloat(DUST_GRAIN.seedSpread)}, vec2(${grainWavelengthCoarse}, ${grainWavelengthFine}), vec2(vDust.x * 9.0));
    float body = 1.0 - smoothstep(${glslFloat(DUST_GRAIN.bodyCore)}, 1.0, radius);
    float density = body * (${glslFloat(DUST_GRAIN.baseDensity)} + ${glslFloat(1 - DUST_GRAIN.baseDensity)} * grain);
    float erode = mix(${erodeStart}, ${erodeEnd}, vDust.y);
    float alpha = smoothstep(erode, erode + ${glslFloat(DUST_GRAIN.edgeSoftness)}, density);
    shade = mix(${shadeUnder}, ${shadeTop}, vCorner.y * 0.5 + 0.5);
#elif defined(SHAPE_WINGS)
    float openness = mix(${glslFloat(CONTINUOUS_MOTION.wings.closedShare)}, 1.0, abs(vFlap));
    vec2 wing = vec2((abs(vCorner.x) - ${glslFloat(CONTINUOUS_MOTION.wings.centreShare)} * openness) / max((1.0 - ${glslFloat(CONTINUOUS_MOTION.wings.centreShare)}) * openness, 0.05), vCorner.y * ${glslFloat(CONTINUOUS_MOTION.wings.height)});
    float alpha = step(length(wing), 1.0);
    if (alpha < 0.5) discard;
#elif defined(SHAPE_SHAFT)
    float alpha = (1.0 - smoothstep(0.0, 1.0, abs(vCorner.x))) * (1.0 - smoothstep(0.3, 1.0, abs(vCorner.y)));
#else
    float alpha = step(length(vCorner * vec2(1.0, 1.6)), 1.0);
    if (alpha < 0.5) discard;
#endif
#ifdef GROUND_FADE
    vec4 field = sampleFieldPoint(styleGroundField, styleGroundFieldFrame, vWorld.xz);
    alpha *= clamp((vWorld.y - field.r) / (groundFade * max(field.b, ${glslFloat(CONTINUOUS_MOTION.groundFadeSteepnessFloor)})), 0.0, 1.0);
#endif
    vec3 color = vColor * shade;
    float strength = alpha * opacity * vFade;
#ifdef ADDITIVE
    strength *= 1.0 - vFog.a;
    gl_FragColor = vec4(color * strength, strength);
#else
    gl_FragColor = vec4(mix(color, vFog.rgb, vFog.a), strength);
#endif
}`;

export function ribbonTrailFragmentShader({ look }: IRibbonTrailSpec): string {
    const [slowest, fastest] = look.streakSpeedRange;
    const [coreRise, corePeak] = look.coreBand.map(glslFloat);
    return `
uniform vec3 color;
uniform float intensity;
uniform float time;
varying float vAge;
varying float vEdge;

${SHARED_GLSL.maths}
float streaks(float u, float v) {
    float lane = floor(v * ${glslFloat(look.streakLanes)});
    float speed = mix(${glslFloat(slowest)}, ${glslFloat(fastest)}, hashScalar(vec2(lane)));
    return 1.0 - ${glslFloat(look.streakDepth)} + ${glslFloat(look.streakDepth)} * sin((u * ${glslFloat(look.streakFrequency)} - time * speed) + hashScalar(vec2(lane + 3.0)) * ${glslFloat(FULL_TURN)});
}

void main() {
    float life = 1.0 - vAge;
    float tail = life * life;
    float core = smoothstep(${coreRise}, ${corePeak}, vEdge) * (1.0 - smoothstep(${corePeak}, 1.0, vEdge));
    float glow = pow(max(vEdge, 0.0), ${glslFloat(look.glowFocus)}) * streaks(vAge, vEdge);
    float strength = (glow * ${glslFloat(look.glowGain)} + core * ${glslFloat(look.coreGain)}) * tail * intensity;
    vec3 tint = mix(color, vec3(1.0), clamp(core * ${glslFloat(look.whitening.core)} + glow * ${glslFloat(look.whitening.glow)}, 0.0, 1.0));
    gl_FragColor = vec4(tint * strength, strength);
}`;
}

function stretchedCorner(spec: IParticleBurstSpec, stretch: number, gravity: string): string {
    const heading =
        spec.stretchAlong === "up"
            ? "vec3 heading = vec3(0.0, 1.0, 0.0);"
            : `vec3 heading = velocity * exp(-${glslFloat(spec.drag)} * age) - vec3(0.0, ${gravity} * age, 0.0);`;
    const lift =
        spec.stretchAlong === "up" ? `centre.y += scale * ${glslFloat(stretch * 0.5)};` : "";
    return `    ${heading}
    vec2 along = (viewMatrix * vec4(heading, 0.0)).xy;
    along = length(along) > 1e-4 ? normalize(along) : vec2(0.0, 1.0);
    vec2 across = vec2(along.y, -along.x);
    float scale = size * mix(${glslFloat(1 - spec.sizeJitter)}, 1.0, birthSeed.y) * mix(1.0, ${glslFloat(spec.growth)}, life);
    ${lift}
    vec4 viewCentre = viewMatrix * vec4(centre, 1.0);
    viewCentre.xy += (across * corner.x + along * corner.y * ${glslFloat(stretch)}) * scale;`;
}

export function particleBurstVertexShader(spec: IParticleBurstSpec): string {
    const lifetime = glslFloat(spec.lifetimeSeconds);
    const drag = glslFloat(spec.drag);
    const travel = spec.drag > 0 ? `(1.0 - exp(-${drag} * age)) / ${drag}` : "age";
    const swirl = spec.swirlRadiansPerSecond ?? 0;
    const stretch = spec.stretch ?? 0;
    const gravity = glslFloat(GRAVITY_MAGNITUDE * spec.gravityScale);
    const fadeIn =
        spec.fadeInShare > 0 ? `smoothstep(0.0, ${glslFloat(spec.fadeInShare)}, life)` : "1.0";
    return `
attribute vec3 origin;
attribute vec3 velocity;
attribute vec3 tint;
attribute vec2 birthSeed;
uniform float time;
uniform float size;
#ifdef SHAPE_DUST
varying vec2 vDust;
#endif
varying vec2 vCorner;
varying float vFade;
varying vec3 vColor;
varying float vFlap;
varying vec4 vFog;

${SHARED_GLSL.maths}
${SHARED_GLSL.light}
${SHARED_GLSL.skyFog}

void main() {
    float age = time - birthSeed.x;
    if (age < 0.0 || age > ${lifetime}) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    float life = age / ${lifetime};
    float travelled = ${travel};
    vec3 offset = velocity * travelled;
${
    swirl
        ? `    offset.xz = rotation2d(age * ${glslFloat(swirl)}) * offset.xz;
`
        : ""
}    vec3 centre = origin + offset - vec3(0.0, ${glslFloat(0.5)} * ${gravity} * age * age, 0.0);
    vec2 corner = position.xy;
${
    stretch
        ? stretchedCorner(spec, stretch, gravity)
        : `#ifdef SPINS
    corner = rotation2d(birthSeed.y * ${glslFloat(FULL_TURN)} + age * (birthSeed.y - 0.5) * 4.0) * corner;
#endif
    vec4 viewCentre = viewMatrix * vec4(centre, 1.0);
    viewCentre.xy += corner * size * mix(${glslFloat(1 - spec.sizeJitter)}, 1.0, birthSeed.y) * mix(1.0, ${glslFloat(spec.growth)}, life);
#ifdef SHAPE_DUST
    viewCentre.z += ${glslFloat(DUST_GRAIN.cameraPush)} * size * mix(1.0, ${glslFloat(spec.growth)}, life);
#endif`
}
    gl_Position = projectionMatrix * viewCentre;
    vColor = tint;
    vFade = ${fadeIn} * (1.0 - life);
    vCorner = position.xy * 2.0;
    vFlap = 0.0;
#ifdef SHAPE_DUST
    vDust = vec2(birthSeed.y, life);
#endif
#ifndef ADDITIVE
    vColor = tint * styleSkyLight(styleSunDirection.y);
#endif
    vFog = styleFogAt(centre);
}`;
}

export function groundRingVertexShader(spec: IGroundRingSpec): string {
    const lifetime = glslFloat(spec.lifetimeSeconds);
    return `
attribute vec3 origin;
attribute vec3 tint;
attribute vec3 ring;
attribute vec3 ground;
uniform float time;
varying vec2 vRing;
varying float vLife;
varying float vSeed;
varying vec3 vColor;
varying vec4 vFog;

${SHARED_GLSL.maths}
${SHARED_GLSL.skyFog}

void main() {
    float age = time - ring.x;
    if (age < 0.0 || age > ${lifetime}) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    vLife = age / ${lifetime};
    float radius = ring.y * mix(${glslFloat(spec.startShare)}, 1.0, 1.0 - pow(1.0 - vLife, 3.0));
    vec2 span = position.xz * 2.0 * radius;
    float rise = ground.z + ground.x * span.x + ground.y * span.y;
    vec3 corner = origin + vec3(span.x, ${glslFloat(metresToUnits(spec.liftMetres))} + rise, span.y);
    gl_Position = projectionMatrix * viewMatrix * vec4(corner, 1.0);
    vRing = position.xz * 2.0;
    vSeed = ring.z;
    vColor = tint;
    vFog = styleFogAt(origin);
}`;
}

export function groundRingFragmentShader(spec: IGroundRingSpec): string {
    const width = glslFloat(spec.widthShare);
    const spokes = spec.spokes ?? 0;
    const cracks = spokes
        ? `
    float crackTurn = turn * ${glslFloat(spokes / FULL_TURN)} + vSeed * 7.0;
    float crackLine = min(fract(crackTurn), 1.0 - fract(crackTurn));
    float crackLength = 0.45 + 0.55 * hashScalar(vec2(floor(crackTurn + 0.5), vSeed));
    float crack = (1.0 - smoothstep(0.0, ${glslFloat(CRACK_WIDTH)} / max(reach, 0.2), crackLine))
        * (1.0 - smoothstep(crackLength - 0.12, crackLength, reach))
        * smoothstep(0.04, 0.16, reach)
        * (1.0 - smoothstep(0.5, 1.0, vLife));
    strength = crack * opacity;`
        : "";
    return `
uniform float opacity;
varying vec2 vRing;
varying float vLife;
varying float vSeed;
varying vec3 vColor;
varying vec4 vFog;

${spokes ? SHARED_GLSL.maths : ""}

void main() {
    float reach = length(vRing);
    float band = 1.0 - smoothstep(0.0, ${width}, abs(reach - (1.0 - ${width})));
    float turn = atan(vRing.y, vRing.x + 1e-5);
    float breakup = 0.5 + 0.5 * sin(turn * 7.0 + vSeed * 40.0) * sin(turn * 3.0 - vSeed * 17.0);
    float strength = band * mix(1.0, breakup, ${glslFloat(spec.breakup)}) * pow(1.0 - vLife, 1.5) * opacity;${cracks}
#ifdef ADDITIVE
    strength *= 1.0 - vFog.a;
    gl_FragColor = vec4(vColor * strength, strength);
#else
    gl_FragColor = vec4(mix(vColor, vFog.rgb, vFog.a), strength);
#endif
}`;
}

export function debrisBurstPatch(spec: IDebrisBurstSpec): IShaderPatch {
    const fall = GRAVITY_MAGNITUDE * spec.gravityScale;
    const [smallest, largest] = spec.sizeMetres.map(metresToUnits);
    const bounce = spec.bounce ?? 0;
    const skid = spec.skidShare ?? 1;
    return {
        vertex: {
            after: {
                common: `
attribute vec3 debrisOrigin;
attribute vec3 debrisVelocity;
attribute vec2 debrisBirth;`,
                beginnormal_vertex: `
float debrisAge = time - debrisBirth.x;
float debrisHop = 2.0 * max(debrisVelocity.y, 0.0) / ${glslFloat(fall)};
float debrisFirst = clamp(debrisAge, 0.0, debrisHop);
float debrisSecond = clamp(debrisAge - debrisHop, 0.0, debrisHop * ${glslFloat(bounce)});
float debrisFlight = debrisFirst + debrisSecond;
vec3 debrisSpin = (vec3(debrisBirth.y, fract(debrisBirth.y * 7.31), fract(debrisBirth.y * 3.17)) - 0.5) * ${glslFloat(spec.spinSpeed * 2)} * debrisFlight;
mat3 debrisTurn = turnOf(debrisSpin);
objectNormal = debrisTurn * objectNormal;`,
                begin_vertex: `
vec3 debrisCentre = debrisOrigin + debrisVelocity * debrisFirst - vec3(0.0, ${glslFloat(fall * 0.5)} * debrisFirst * debrisFirst, 0.0)
    + vec3(debrisVelocity.x * ${glslFloat(skid)}, debrisVelocity.y * ${glslFloat(bounce)}, debrisVelocity.z * ${glslFloat(skid)}) * debrisSecond
    - vec3(0.0, ${glslFloat(fall * 0.5)} * debrisSecond * debrisSecond, 0.0);
float debrisLife = debrisAge / ${glslFloat(spec.lifetimeSeconds)};
float debrisSize = mix(${glslFloat(smallest)}, ${glslFloat(largest)}, fract(debrisBirth.y * 13.7))
    * (1.0 - smoothstep(${glslFloat(1 - spec.shrinkShare)}, 1.0, debrisLife))
    * step(0.0, debrisAge) * step(debrisLife, 1.0);
transformed = debrisCentre + debrisTurn * (transformed * debrisSize);`,
            },
        },
    };
}

export function canopyFallPatch(spec: ICanopyFallSpec): IShaderPatch {
    const [slowest, fastest] = spec.fallSpeedMetres.map(metresToUnits);
    const [smallest, largest] = spec.sizeMetres.map(metresToUnits);
    const [flutterAlong, flutterAcross] = spec.flutterSpeeds;
    const reach = metresToUnits(spec.reachMetres);
    const tree = TREE_ORIGIN_ATTRIBUTE;
    return {
        vertex: {
            after: {
                common: `
attribute vec3 crownShape;
attribute vec4 leafSeed;
`,
                beginnormal_vertex: `
float leafSpeed = mix(${glslFloat(slowest)}, ${glslFloat(fastest)}, leafSeed.y);
float leafStart = mix(crownShape.x, crownShape.y, leafSeed.z);
float leafFallTime = leafStart / leafSpeed;
float leafCycle = leafFallTime + ${glslFloat(spec.restSeconds)};
float leafClock = time / leafCycle + leafSeed.x;
float leafRound = floor(leafClock);
float leafAge = fract(leafClock) * leafCycle;
float leafFalling = min(leafAge, leafFallTime);
float leafLanded = smoothstep(leafFallTime - ${glslFloat(spec.landingSeconds)}, leafFallTime, leafAge);
vec3 leafSpin = (leafSeed.wzy - 0.5) * ${glslFloat(spec.tumbleSpeed * 2)} * leafFalling * (1.0 - leafLanded);
mat3 leafTurn = turnOf(leafSpin + vec3(0.0, leafSeed.w * ${glslFloat(FULL_TURN)}, 0.0));
objectNormal = leafTurn * objectNormal;
objectNormal *= dot(objectNormal, styleSunDirection) < 0.0 ? -1.0 : 1.0;`,
                begin_vertex: `
vec2 leafSpot = hashPair(vec2(leafRound, leafSeed.w * 4096.0));
float leafRadius = sqrt(leafSpot.y) * crownShape.z;
vec3 leafCentre = ${tree}
    + vec3(cos(leafSpot.x * ${glslFloat(FULL_TURN)}) * leafRadius, leafStart - leafSpeed * leafFalling + ${glslFloat(metresToUnits(spec.groundLiftMetres))}, sin(leafSpot.x * ${glslFloat(FULL_TURN)}) * leafRadius)
    + vec3(windDirection.x, 0.0, windDirection.y) * ${glslFloat(metresToUnits(spec.driftMetres))} * leafFalling
    + vec3(sin(leafFalling * ${glslFloat(flutterAlong)} + leafSeed.x * ${glslFloat(FULL_TURN)}), 0.0, cos(leafFalling * ${glslFloat(flutterAcross)} + leafSeed.y * ${glslFloat(FULL_TURN)}))
        * ${glslFloat(metresToUnits(spec.flutterMetres))} * (1.0 - leafLanded);
float leafShrink = 1.0 - smoothstep(leafCycle - ${glslFloat(spec.shrinkSeconds)}, leafCycle, leafAge);
float leafNear = 1.0 - smoothstep(${glslFloat(reach * spec.reachFadeShare)}, ${glslFloat(reach)}, distance(leafCentre.xz, cameraPosition.xz));
transformed = leafCentre + leafTurn * (transformed * mix(${glslFloat(smallest)}, ${glslFloat(largest)}, leafSeed.w) * leafShrink * leafNear);`,
            },
        },
    };
}

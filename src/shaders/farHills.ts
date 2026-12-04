import { ATMOSPHERE, FAR_HILLS } from "@/constants/world";
import { SHARED_GLSL, glslFloat } from "@/shaders/sharedGlsl";

export const FAR_HILLS_VERTEX_SHADER = `
    attribute float heightShare;

    varying vec3 vWorldPosition;
    varying vec3 vWorldNormal;
    varying float vHeightShare;

    void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorldPosition = world.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vHeightShare = heightShare;
        gl_Position = projectionMatrix * viewMatrix * world;
    }
`;

export const FAR_HILLS_FRAGMENT_SHADER = `
    uniform vec3 hillBody;

    varying vec3 vWorldPosition;
    varying vec3 vWorldNormal;
    varying float vHeightShare;

    ${SHARED_GLSL.maths}
    ${SHARED_GLSL.skyFog}

    void main() {
        vec4 fog = styleFogAt(vWorldPosition);
        float lit = dot(normalize(vWorldNormal), styleSunDirection);
        vec3 body = hillBody * (1.0 + ${glslFloat(FAR_HILLS.litRange)} * lit);
        vec3 hazed = mix(body, fog.rgb, max(fog.a, ${glslFloat(FAR_HILLS.hazeFloor)}));
        vec3 color = mix(fog.rgb, hazed, smoothstep(0.0, ${glslFloat(FAR_HILLS.footShare)}, vHeightShare));
        color += (hashScalar(gl_FragCoord.xy) - 0.5) * ${glslFloat(ATMOSPHERE.skyDitherStrength)} / 255.0;
        gl_FragColor = vec4(color, 1.0);
    }
`;

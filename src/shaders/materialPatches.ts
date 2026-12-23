import { ShaderChunk } from "three";
import { LIGHT, SHADOW_BOX_SCALE, STYLE, metresToUnits } from "@/constants/world";
import { BURN } from "@/constants/effects";
import { STAND_IN, TRANSITION } from "@/constants/placement";
import { ERRORS } from "@/constants/strings";
import { FULL_TURN } from "@/lib/helpers";
import type { CanopyRole, IShaderPatch, SharedMaterial, MaterialRole } from "@/types/world";
import type { ObjectFadeLook } from "@/types/effects";
import { SHARED_GLSL, glslColor, glslFloat, glslFloats } from "@/shaders/sharedGlsl";

const CARD_BLENDED_FETCH_ON = "#undef texture2D\n#define texture2D cardBlendedFetch";
const CARD_BLENDED_FETCH_OFF = "#undef texture2D\n#define texture2D texture";
const DIRECT_LIGHT_LINE = "float dotNL = saturate( dot( geometryNormal, directLight.direction ) );";

const DIRECTIONAL_SHADOW_VARYING = "varying vec4 vDirectionalShadowCoord[ NUM_DIR_LIGHT_SHADOWS ];";

const SHADOW_CENTER_VARYING: readonly [string, string] = [
    DIRECTIONAL_SHADOW_VARYING,
    `${DIRECTIONAL_SHADOW_VARYING}\nvarying vec2 vStyleShadowCenter;`,
];

const DIRECT_SPECULAR_LINE =
    "reflectedLight.directSpecular += irradiance * BRDF_GGX_Multiscatter( directLight.direction, geometryViewDir, geometryNormal, material );";

const STYLED_LIGHTS = styleLightChunk();

const NORMAL_WITHOUT_FLIP = patchedChunk("normal_fragment_begin", [
    ["normal *= faceDirection;", ""],
]);

const FADED_SHADOW = fadedShadowChunk();

const WORLD_POSITION_CONDITION = worldPositionCondition();

const VERTEX_SHADING_VARYINGS = `#define STYLE_VERTEX_SHADING
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
#define STYLE_SHADOWED_LIGHT
centroid varying vec3 vStyleShadowedDiffuse;
#ifdef STYLE_SPECULAR
centroid varying vec3 vStyleShadowedSpecular;
#endif
#endif
centroid varying vec3 vStyleOpenDiffuse;
#ifdef STYLE_SPECULAR
centroid varying vec3 vStyleOpenSpecular;
#endif`;

const VERTEX_PHYSICAL_MATERIAL = patchedChunk("lights_physical_fragment", [
    [
        "vec3 dxy = max( abs( dFdx( nonPerturbedNormal ) ), abs( dFdy( nonPerturbedNormal ) ) );",
        "vec3 dxy = vec3( 0.0 );",
    ],
]);

export const TREE_ORIGIN_ATTRIBUTE = "treeOrigin";
export const FADE_ATTRIBUTE = "fadeState";
export const FADE_DIRECTION = { in: 1, out: -1 };

export const CANOPY_TINT_UNIFORMS: Record<CanopyRole, string> = {
    foliage: "styleCanopyTint",
    evergreen: "styleEvergreenTint",
};

export const SHARED_MATERIAL_PATCHES: Record<SharedMaterial, IShaderPatch> = {
    rock: {
        fragment: {
            after: {
                common: SHARED_GLSL.rockSurface,
                normal_fragment_maps: `
vec3 rockWorldNormal = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
diffuseColor.rgb = styleRockWeather(
    styleRockColor * styleRockDetailAt(vStyleWorldPosition, rockWorldNormal, dFdx(vStyleWorldPosition), dFdy(vStyleWorldPosition)).rgb,
    rockWorldNormal,
    vStyleWorldPosition.xz,
    1.0
);
float rockFoot = styleRockFootAt(vStyleWorldPosition);
if (rockFoot > 0.0) normal = normalize(mix(normal, styleGroundViewNormalAt(vStyleWorldPosition.xz), rockFoot));
`,
            },
        },
    },
};

export const STYLED_FOG: IShaderPatch = {
    vertex: {
        replace: {
            fog_pars_vertex: `varying vec3 vStyleWorldPosition;
            #ifdef STYLE_VERTEX_SHADING
            ${SHARED_GLSL.vertexSkyFog}
            centroid varying vec4 vStyleFog;
            #endif`,
            fog_vertex: `vec4 styleOriginPoint = vec4( 0.0, 0.0, 0.0, 1.0 );
            #ifdef USE_INSTANCING
            styleOriginPoint = instanceMatrix * styleOriginPoint;
            #endif
            ${WORLD_POSITION_CONDITION}
            vStyleWorldPosition = worldPosition.xyz;
            #else
            vec4 styleWorldPoint = vec4( transformed, 1.0 );
            #ifdef USE_INSTANCING
            styleWorldPoint = instanceMatrix * styleWorldPoint;
            #endif
            vStyleWorldPosition = ( modelMatrix * styleWorldPoint ).xyz;
            #endif
            #ifdef STYLE_VERTEX_SHADING
            vStyleFog = styleFogAt( vStyleWorldPosition );
            #endif`,
        },
    },
    fragment: {
        replace: {
            fog_pars_fragment: `varying vec3 vStyleWorldPosition;
            ${SHARED_GLSL.skyFog}
            #ifdef STYLE_VERTEX_SHADING
            centroid varying vec4 vStyleFog;
            #endif`,
            fog_fragment: `#if defined( STYLE_VERTEX_SHADING )
            gl_FragColor.rgb = mix( gl_FragColor.rgb, vStyleFog.rgb, vStyleFog.a );
            #elif defined( STYLE_ADDITIVE )
            gl_FragColor.rgb *= 1.0 - styleFogAt( vStyleWorldPosition ).a;
            #else
            gl_FragColor.rgb = styleFog( gl_FragColor.rgb, vStyleWorldPosition );
            #endif`,
        },
    },
};

export const STYLED_BASE: IShaderPatch = {
    vertex: {
        after: {
            common: `${SHARED_GLSL.maths}\n${SHARED_GLSL.worldVertexUniforms}`,
            shadowmap_vertex: `#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
            vStyleShadowCenter = ( directionalShadowMatrix[ 0 ] * vec4( cameraPosition, 1.0 ) ).xy;
            #endif`,
        },
        replace: {
            shadowmap_pars_vertex: patchedChunk("shadowmap_pars_vertex", [SHADOW_CENTER_VARYING]),
        },
    },
    fragment: {
        after: { common: SHARED_GLSL.maths },
        replace: {
            lights_physical_pars_fragment: STYLED_LIGHTS,
            shadowmap_pars_fragment: FADED_SHADOW,
        },
    },
};

export const TREE_ORIGIN: IShaderPatch = {
    vertex: {
        after: {
            common: `attribute vec3 ${TREE_ORIGIN_ATTRIBUTE};`,
            fog_vertex: `styleOriginPoint = vec4( ${TREE_ORIGIN_ATTRIBUTE}, 1.0 );`,
        },
    },
};

const GRADIENT_DITHER_GLSL = `#ifndef GRADIENT_DITHER
#define GRADIENT_DITHER
float gradientDither( vec2 pixel ) {
    return fract( ${glslFloat(TRANSITION.gradientNoise.scale)} * fract( dot( pixel, vec2( ${glslFloat(TRANSITION.gradientNoise.directionX)}, ${glslFloat(TRANSITION.gradientNoise.directionY)} ) ) ) );
}
#endif`;

export const FADE_TRANSITION: IShaderPatch = {
    vertex: {
        after: {
            common: `attribute vec2 ${FADE_ATTRIBUTE};
uniform float transitionSeconds;
flat varying float vFadeAlpha;
flat varying float vFadeFlip;`,
            begin_vertex: `float fadeProgress = clamp( ( time - ${FADE_ATTRIBUTE}.x ) / transitionSeconds, 0.0, 1.0 );
vFadeAlpha = ${FADE_ATTRIBUTE}.y == 0.0 ? 1.0 : ( ${FADE_ATTRIBUTE}.y > 0.0 ? fadeProgress : 1.0 - fadeProgress );
vFadeFlip = ${FADE_ATTRIBUTE}.y < 0.0 ? 1.0 : 0.0;`,
        },
    },
    fragment: {
        after: {
            common: `flat varying float vFadeAlpha;
flat varying float vFadeFlip;
${GRADIENT_DITHER_GLSL}`,
            alphatest_fragment: `if ( abs( vFadeFlip - gradientDither( gl_FragCoord.xy ) ) >= vFadeAlpha ) discard;`,
        },
    },
};

export const OBJECT_FADE_UNIFORM = "objectFade";

export const OBJECT_FADE_LOOKS: Record<ObjectFadeLook, IShaderPatch> = {
    dither: {
        fragment: {
            after: {
                common: `uniform float ${OBJECT_FADE_UNIFORM};
${GRADIENT_DITHER_GLSL}`,
                alphatest_fragment: `if ( gradientDither( gl_FragCoord.xy ) >= ${OBJECT_FADE_UNIFORM} ) discard;`,
            },
        },
    },
    burn: {
        fragment: {
            after: {
                common: `uniform float ${OBJECT_FADE_UNIFORM};`,
                alphatest_fragment: `vec2 burnPoint = vStyleWorldPosition.xz + vStyleWorldPosition.y * vec2( ${glslFloats(BURN.heightShear)} );
float burnPatch = smoothstep( 0.0, 1.0, layeredNoise( burnPoint, vec2( ${glslFloats(BURN.patchMetres.map(metresToUnits))} ), vec2( 0.0 ) ) );
float unburnt = burnPatch + ${glslFloat(BURN.charShare)} - ( 1.0 - ${OBJECT_FADE_UNIFORM} ) * ${glslFloat(1 + BURN.charShare)};
if ( unburnt <= 0.0 ) discard;
diffuseColor.rgb = mix( ${glslColor(BURN.charColor)}, diffuseColor.rgb, smoothstep( 0.0, ${glslFloat(BURN.charShare)}, unburnt ) );`,
                emissivemap_fragment: `float emberGlow = 1.0 - smoothstep( 0.0, ${glslFloat(BURN.emberShare)}, unburnt );
totalEmissiveRadiance = totalEmissiveRadiance * smoothstep( 0.0, ${glslFloat(BURN.charShare)}, unburnt ) + ${glslColor(BURN.emberColor)} * ( ${glslFloat(BURN.emberGain)} * emberGlow * emberGlow );`,
            },
        },
    },
};

export const MATERIAL_FEATURES = {
    windSway: {
        vertex: {
            after: {
                begin_vertex: `#ifdef USE_INSTANCING
                vec2 styleSwayAnchor = ( modelMatrix * instanceMatrix[ 3 ] ).xz;
                float styleSwayHeight = clamp( position.y / ${glslFloat(STYLE.canopy.sway.crownHeight)}, 0.0, ${glslFloat(STYLE.canopy.sway.heightCap)} );
                float styleSwing = mix( ${glslFloat(STYLE.canopy.sway.swingRange[0])}, ${glslFloat(STYLE.canopy.sway.swingRange[1])}, windGustAt( styleSwayAnchor ) );
                transformed.xz += windDirection * styleSwing * ${glslFloat(STYLE.canopy.sway.swing)} * styleSwayHeight * styleSwayHeight;
                transformed += objectNormal * sin( windFlutterPhase + dot( position, vec3( 3.1, 2.3, 2.7 ) ) + styleSwayAnchor.x )
                    * ${glslFloat(STYLE.canopy.sway.flutter)} * styleSwayHeight;
                #endif`,
            },
        },
    },
    clothSway: {
        vertex: {
            after: {
                common: `attribute float ${STYLE.cloth.swayAttribute};`,
                begin_vertex: `vec2 styleClothAnchor = vec2( 0.0 );
                vec4 styleClothWorld = modelMatrix * vec4( position, 1.0 );
                #ifdef USE_INSTANCING
                styleClothAnchor = vec2( instanceMatrix[ 3 ][ 0 ], instanceMatrix[ 3 ][ 2 ] );
                styleClothWorld = modelMatrix * instanceMatrix * vec4( position, 1.0 );
                #endif
                float styleClothPhase = dot( position, vec3( ${STYLE.cloth.waveNumbers.map(glslFloat).join(", ")} ) ) + dot( styleClothAnchor, vec2( 0.21, 0.17 ) );
                float styleClothHang = ${STYLE.cloth.swayAttribute};
                transformed.y += sin( windFlutterPhase + styleClothPhase ) * ${glslFloat(STYLE.cloth.ripple)} * styleClothHang;
                transformed.xz += windDirection * windGustAt( styleClothWorld.xz ) * ${glslFloat(STYLE.cloth.swing)} * styleClothHang;`,
            },
        },
    },
    leafGain: albedoGainPatch(STYLE.canopy.leafLuminanceTarget, STYLE.canopy.leafGainRange),
    barkGain: albedoGainPatch(STYLE.bark.luminanceTarget, STYLE.bark.gainRange),
    seasonShift: seasonShiftPatch(CANOPY_TINT_UNIFORMS.foliage),
    evergreenShift: seasonShiftPatch(CANOPY_TINT_UNIFORMS.evergreen),
    crownShade: {
        vertex: {
            after: {
                common: "varying float vStyleCrownShade;",
                beginnormal_vertex: "vStyleCrownShade = objectNormal.y;",
            },
        },
        fragment: {
            after: {
                common: "varying float vStyleCrownShade;",
                map_fragment: `diffuseColor.rgb *= mix(
                    ${glslFloat(STYLE.canopy.crownShade[0])},
                    ${glslFloat(STYLE.canopy.crownShade[1])},
                    smoothstep( ${glslFloat(STYLE.canopy.crownShadeBand[0])}, ${glslFloat(STYLE.canopy.crownShadeBand[1])}, vStyleCrownShade )
                );`,
            },
        },
    },
    twoSided: {
        fragment: { replace: { normal_fragment_begin: NORMAL_WITHOUT_FLIP } },
    },
    vertexShading: {
        vertex: {
            after: {
                common: VERTEX_SHADING_VARYINGS,
                clipping_planes_pars_vertex: `uniform float roughness;
                uniform float metalness;
                #include <bsdfs>
                #include <lights_pars_begin>
                ${STYLED_LIGHTS}`,
                fog_vertex: `{
                    vec4 diffuseColor = vec4( 1.0 );
                    float metalnessFactor = metalness;
                    float roughnessFactor = roughness;
                    ${VERTEX_PHYSICAL_MATERIAL}
                    vec3 styleNormal = normalize( transformedNormal );
                    vec3 styleViewDirection = normalize( - mvPosition.xyz );
                    ReflectedLight styleOpen = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );
                    #ifdef STYLE_SHADOWED_LIGHT
                    ReflectedLight styleShadowed = styleOpen;
                    #endif
                    IncidentLight directLight;
                    #if NUM_DIR_LIGHTS > 0
                    #pragma unroll_loop_start
                    for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {
                        getDirectionalLightInfo( directionalLights[ i ], directLight );
                        #if defined( STYLE_SHADOWED_LIGHT ) && ( UNROLLED_LOOP_INDEX == 0 )
                        RE_Direct( directLight, mvPosition.xyz, styleNormal, styleViewDirection, vec3( 0.0 ), material, styleShadowed );
                        #else
                        RE_Direct( directLight, mvPosition.xyz, styleNormal, styleViewDirection, vec3( 0.0 ), material, styleOpen );
                        #endif
                    }
                    #pragma unroll_loop_end
                    #endif
                    vec3 irradiance = getAmbientLightIrradiance( ambientLightColor );
                    #if NUM_HEMI_LIGHTS > 0
                    #pragma unroll_loop_start
                    for ( int i = 0; i < NUM_HEMI_LIGHTS; i ++ ) {
                        irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], styleNormal );
                    }
                    #pragma unroll_loop_end
                    #endif
                    RE_IndirectDiffuse( irradiance, mvPosition.xyz, styleNormal, styleViewDirection, vec3( 0.0 ), material, styleOpen );
                    vStyleOpenDiffuse = styleOpen.directDiffuse + styleOpen.indirectDiffuse;
                    #ifdef STYLE_SPECULAR
                    vStyleOpenSpecular = styleOpen.directSpecular;
                    #endif
                    #ifdef STYLE_SHADOWED_LIGHT
                    vStyleShadowedDiffuse = styleShadowed.directDiffuse;
                    #ifdef STYLE_SPECULAR
                    vStyleShadowedSpecular = styleShadowed.directSpecular;
                    #endif
                    #endif
                }`,
            },
        },
        fragment: {
            after: { common: VERTEX_SHADING_VARYINGS },
            replace: {
                lights_fragment_begin: `vec3 styleDiffuseLight = vStyleOpenDiffuse;
                #ifdef STYLE_SHADOWED_LIGHT
                DirectionalLightShadow styleShadowLight = directionalLightShadows[ 0 ];
                float styleShadow = receiveShadow ? getShadow( directionalShadowMap[ 0 ], styleShadowLight.shadowMapSize, styleShadowLight.shadowIntensity, styleShadowLight.shadowBias, styleShadowLight.shadowRadius, vDirectionalShadowCoord[ 0 ] ) : 1.0;
                styleDiffuseLight += vStyleShadowedDiffuse * styleShadow;
                #ifdef STYLE_SPECULAR
                reflectedLight.directSpecular += vStyleShadowedSpecular * styleShadow;
                #endif
                #endif
                reflectedLight.directDiffuse += material.diffuseColor * styleDiffuseLight;
                #ifdef STYLE_SPECULAR
                reflectedLight.directSpecular += vStyleOpenSpecular;
                #endif`,
                lights_fragment_end: "",
            },
        },
    },
    canopyBackLight: backLightPatch(glslFloat(STYLE.canopy.translucency)),
    cardTurn: {
        vertex: {
            after: {
                common: `attribute vec2 ${STAND_IN.centerAttribute};
                flat varying float vCardBlend;
                flat varying float vCardNextStep;`,
                uv_vertex: `mat4 cardInstance = mat4( 1.0 );
                #ifdef USE_INSTANCING
                cardInstance = instanceMatrix;
                #endif
                vec2 cardToCamera = ( inverse( modelMatrix * cardInstance ) * vec4( cameraPosition, 1.0 ) ).xz - ${STAND_IN.centerAttribute};
                float cardAngle = atan( cardToCamera.x, cardToCamera.y );
                float cardPosition = cardAngle / ${glslFloat(FULL_TURN / STAND_IN.views)};
                float cardView = floor( cardPosition );
                float cardShift = mod( cardView, ${glslFloat(STAND_IN.views)} ) / ${glslFloat(STAND_IN.views)};
                vCardBlend = cardPosition - cardView;
                vCardNextStep = mod( cardView + 1.0, ${glslFloat(STAND_IN.views)} ) / ${glslFloat(STAND_IN.views)} - cardShift;
                #ifdef USE_MAP
                vMapUv.x += cardShift;
                #endif
                #ifdef USE_NORMALMAP
                vNormalMapUv.x += cardShift;
                #endif`,
                beginnormal_vertex:
                    "objectNormal = vec3( sin( cardAngle ), 0.0, cos( cardAngle ) );",
                begin_vertex: `float cardOffset = position.x - ${STAND_IN.centerAttribute}.x;
                transformed = vec3( ${STAND_IN.centerAttribute}.x + cos( cardAngle ) * cardOffset, position.y, ${STAND_IN.centerAttribute}.y - sin( cardAngle ) * cardOffset );`,
            },
        },
        fragment: {
            after: {
                common: `flat varying float vCardBlend;
                flat varying float vCardNextStep;
                vec4 cardBlendedFetch( sampler2D atlas, vec2 uv ) {
                    return mix( texture( atlas, uv ), texture( atlas, uv + vec2( vCardNextStep, 0.0 ) ), vCardBlend );
                }`,
                clipping_planes_fragment: CARD_BLENDED_FETCH_ON,
                map_fragment: CARD_BLENDED_FETCH_OFF,
                normal_fragment_begin: CARD_BLENDED_FETCH_ON,
                normal_fragment_maps: CARD_BLENDED_FETCH_OFF,
            },
        },
    },
    cardLeaves: cardCutoutPatch("cardLeaf"),
    cardBark: cardCutoutPatch("1.0 - cardLeaf"),
    characterLight: {
        fragment: {
            after: {
                lights_fragment_end: `float styleFacing = clamp( dot( normal, normalize( vViewPosition ) ), 0.0, 1.0 );
                reflectedLight.indirectDiffuse += styleSkyFill * BRDF_Lambert( material.diffuseColor )
                    * ( ${glslFloat(STYLE.character.fill)} + ${glslFloat(STYLE.character.rim)} * pow( 1.0 - styleFacing, ${glslFloat(STYLE.character.rimFocus)} ) );`,
            },
        },
    },
} satisfies Record<string, IShaderPatch>;

export const MATERIAL_ROLE_FEATURES: Record<
    MaterialRole,
    readonly (keyof typeof MATERIAL_FEATURES)[]
> = {
    plain: [],
    bark: ["barkGain"],
    cloth: ["clothSway", "twoSided"],
    foliage: ["windSway", "leafGain", "seasonShift", "crownShade", "twoSided", "canopyBackLight"],
    evergreen: [
        "windSway",
        "leafGain",
        "evergreenShift",
        "crownShade",
        "twoSided",
        "canopyBackLight",
    ],
    fallingLeaf: ["seasonShift", "twoSided", "canopyBackLight"],
    foliageCard: ["cardTurn", "windSway", "seasonShift", "canopyBackLight", "cardLeaves"],
    evergreenCard: ["cardTurn", "windSway", "evergreenShift", "canopyBackLight", "cardLeaves"],
    barkCard: ["cardTurn", "cardBark"],
    groundCover: ["twoSided", "vertexShading"],
    character: ["characterLight"],
};

export function isCanopy(role: MaterialRole): role is CanopyRole {
    return role in CANOPY_TINT_UNIFORMS;
}

export function usesTreeOrigin(role: MaterialRole): boolean {
    return MATERIAL_ROLE_FEATURES[role].some(
        (feature) => feature === "seasonShift" || feature === "evergreenShift"
    );
}

export function backLightPatch(amount: string): IShaderPatch {
    const define = `#define STYLE_BACK_LIGHT ${amount}`;
    return {
        vertex: { after: { common: define } },
        fragment: { after: { common: define } },
    };
}

function cardCutoutPatch(keptShare: string): IShaderPatch {
    return {
        fragment: {
            after: {
                alphamap_fragment: `float cardLeaf = cardBlendedFetch( normalMap, vNormalMapUv ).a;
                diffuseColor.a *= ${keptShare};`,
            },
        },
    };
}

function seasonShiftPatch(tintUniform: string): IShaderPatch {
    return {
        vertex: {
            after: {
                common: `${SHARED_GLSL.seasonTint}\nuniform vec3 ${tintUniform};`,
                fog_vertex: `vStyleTreeTint = styleTreeTintAt( floor( ( modelMatrix * styleOriginPoint ).xz ), ${tintUniform} );`,
            },
        },
        fragment: {
            after: {
                common: SHARED_GLSL.seasonShift,
                map_fragment: "diffuseColor.rgb = styleSeasonShift( diffuseColor.rgb );",
            },
        },
    };
}

function albedoGainPatch(
    luminanceTarget: number,
    [minimumGain, maximumGain]: readonly [number, number]
): IShaderPatch {
    return {
        vertex: {
            after: {
                common: `#ifdef USE_MAP
                uniform sampler2D map;
                flat varying float vStyleAlbedoGain;
                #endif`,
                begin_vertex: `#ifdef USE_MAP
                vec4 styleAlbedoMean = textureLod( map, vec2( 0.5 ), 16.0 );
                float styleAlbedoLuminance = dot( styleAlbedoMean.rgb / max( styleAlbedoMean.a, 0.05 ), vec3( 0.299, 0.587, 0.114 ) );
                vStyleAlbedoGain = clamp(
                    ${glslFloat(luminanceTarget)} / max( styleAlbedoLuminance, 0.001 ),
                    ${glslFloat(minimumGain)},
                    ${glslFloat(maximumGain)}
                );
                #endif`,
            },
        },
        fragment: {
            after: {
                common: `#ifdef USE_MAP
                flat varying float vStyleAlbedoGain;
                #endif`,
                map_fragment: `#ifdef USE_MAP
                diffuseColor.rgb *= vStyleAlbedoGain;
                #endif`,
            },
        },
    };
}

function patchedChunk(
    name: keyof typeof ShaderChunk,
    replacements: readonly (readonly [string, string])[],
    untilMarker?: string
): string {
    const chunk = ShaderChunk[name];
    const patchedLength = untilMarker === undefined ? chunk.length : chunk.indexOf(untilMarker);
    if (patchedLength < 0) throw new Error(ERRORS.shaderHookMissing(name));
    let patched = chunk.slice(0, patchedLength);
    for (const [line, replacement] of replacements) {
        if (!patched.includes(line)) throw new Error(ERRORS.shaderHookMissing(name));
        patched = patched.replaceAll(line, replacement);
    }
    return patched + chunk.slice(patchedLength);
}

function styleLightChunk(): string {
    return `${SHARED_GLSL.light}\n${patchedChunk("lights_physical_pars_fragment", [
        [
            DIRECT_LIGHT_LINE,
            `float rawNL = dot( geometryNormal, directLight.direction );
            float dotNL = styleDiffuse( rawNL );
            #ifdef STYLE_BACK_LIGHT
            reflectedLight.directDiffuse += directLight.color * BRDF_Lambert( material.diffuseColor )
                * pow( max( dot( - geometryViewDir, directLight.direction ), 0.0 ), ${glslFloat(STYLE.backLightFocus)} )
                * styleTranslucency * STYLE_BACK_LIGHT;
            #endif`,
        ],
        [
            DIRECT_SPECULAR_LINE,
            `#ifdef STYLE_SPECULAR
            reflectedLight.directSpecular += styleSpecularWeight( rawNL ) * directLight.color * BRDF_GGX_Multiscatter( directLight.direction, geometryViewDir, geometryNormal, material );
            #endif`,
        ],
    ])}`;
}

function worldPositionCondition(): string {
    const condition = ShaderChunk.worldpos_vertex.trim().split("\n", 1)[0];
    if (!condition.startsWith("#if")) throw new Error(ERRORS.shaderHookMissing("worldpos_vertex"));
    return condition;
}

function fadedShadowChunk(): string {
    const edge = `max( abs( shadowCoord.x - vStyleShadowCenter.x ), abs( shadowCoord.y - vStyleShadowCenter.y ) ) * ${glslFloat(2 * SHADOW_BOX_SCALE)}`;
    return patchedChunk(
        "shadowmap_pars_fragment",
        [
            SHADOW_CENTER_VARYING,
            [
                "return mix( 1.0, shadow, shadowIntensity );",
                `return mix( 1.0, shadow, shadowIntensity * ( 1.0 - smoothstep( ${glslFloat(LIGHT.shadowEdgeFadeShare)}, 1.0, ${edge} ) ) );`,
            ],
        ],
        "float getPointShadow"
    );
}

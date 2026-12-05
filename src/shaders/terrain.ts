import { SHARED_GLSL, glslFloat } from "@/shaders/sharedGlsl";
import { LIGHT, TERRAIN_DETAIL } from "@/constants/world";
import type { IShaderPatch } from "@/types/world";

export const GROUND_MATERIAL_GLSL = `
    uniform sampler2D groundSplat;
    uniform sampler2D groundDetail;
    uniform vec2 groundSplatScales;
    uniform vec2 groundFineMaskOffset;
    uniform float groundBroadMaskWeight;
    uniform float groundDetailScale;
    uniform vec4 groundDetailStrengths;
    uniform vec2 trailWearBand;
    uniform float trailWearFalloff;

    uniform vec3 loamColor;
    uniform vec3 driedEarthColor;
    uniform vec3 dustColor;
    uniform vec3 mudColor;
    uniform vec3 gritColor;

    uniform float loamBaseWeight;
    uniform float materialSharpness;
    uniform vec2 trailWearGains;

    float trailWearAt(float trailDistance) {
        return pow(
            1.0 - smoothstep(trailWearBand.x, trailWearBand.y, trailDistance),
            trailWearFalloff
        );
    }

    vec4 groundMaterialShareAt(vec2 groundPosition, float trailWear) {
        vec4 broad = texture2D(groundSplat, groundPosition * groundSplatScales.x);
        vec4 fine = texture2D(
            groundSplat,
            groundPosition * groundSplatScales.y + groundFineMaskOffset
        );
        vec4 masks = mix(fine, broad, groundBroadMaskWeight);

        vec4 weights = vec4(
            masks.r,
            masks.g + trailWear * trailWearGains.x,
            masks.b + trailWear * trailWearGains.y,
            masks.a
        );

        return exp((weights - loamBaseWeight) * materialSharpness);
    }

    vec2 groundGrowthOf(vec4 share) {
        float total = 1.0 + share.x + share.y + share.z + share.w;

        return vec2((1.0 + share.x) / total, 1.0 / (1.0 + share.x));
    }

    vec3 groundColorOf(vec4 share, vec4 detail) {
        vec4 character = mix(1.0 - groundDetailStrengths, 1.0 + groundDetailStrengths, detail);
        float total = 1.0 + share.x + share.y + share.z + share.w;

        return (
            (loamColor + driedEarthColor * share.x) * character.r
            + dustColor * character.g * share.y
            + mudColor * character.b * share.z
            + gritColor * character.a * share.w
        ) / total;
    }
`;

export const COVER_CHANNELS_GLSL = `
    float packCoverMoisture(float dryness, float wetness) {
        return 0.5 + 0.5 * (dryness - wetness);
    }

    vec2 coverMoistureOf(vec4 cover) {
        return vec2(max(2.0 * cover.g - 1.0, 0.0), max(1.0 - 2.0 * cover.g, 0.0));
    }
`;

export const MEADOW_GLSL = `
    uniform vec3 meadowBase;
    uniform vec3 meadowTip;
    uniform vec3 meadowDry;
    uniform vec3 meadowVariety;
    uniform vec3 meadowEdge;
    uniform vec2 meadowClumpTone;
    uniform float meadowFloorHeight;
    uniform float meadowFloorVariety;
    uniform float meadowFloorDryness;
    uniform vec2 meadowCoreBand;
    uniform vec2 meadowCoverBand;

    ${COVER_CHANNELS_GLSL}

    vec3 meadowColorAt(float heightShare, float dryness, float variety, float tipJitter, float clump) {
        vec3 tip = mix(mix(meadowTip, meadowVariety, variety), meadowDry, dryness) * tipJitter;
        return mix(meadowBase, tip, smoothstep(0.0, 1.0, heightShare))
            * mix(meadowClumpTone.x, meadowClumpTone.y, clump);
    }

    vec3 meadowFloorColorAt(vec4 cover) {
        vec3 meadowFloor = meadowColorAt(
            meadowFloorHeight,
            coverMoistureOf(cover).x * meadowFloorDryness,
            meadowFloorVariety,
            1.0,
            cover.b
        );
        return mix(meadowEdge, meadowFloor, smoothstep(meadowCoreBand.x, meadowCoreBand.y, cover.a));
    }
`;

const PIT_LIGHT_GLSL = `
    uniform int pitCount;
    uniform sampler2D pitTable;

    struct PitLight {
        float weight;
        float skyOpenness;
        float sunVisibility;
        float wallOpenness;
        float sunLitShare;
        float transmission;
    };

    float pitSectorShare(float delta) {
        delta -= ${glslFloat(2 * Math.PI)} * floor(delta * ${glslFloat(0.5 / Math.PI)} + 0.5);
        return sin(clamp(delta + ${glslFloat(Math.PI / 4)}, ${glslFloat(-Math.PI / 2)}, ${glslFloat(Math.PI / 2)}))
            - sin(clamp(delta - ${glslFloat(Math.PI / 4)}, ${glslFloat(-Math.PI / 2)}, ${glslFloat(Math.PI / 2)}));
    }

    PitLight pitLightAt(vec2 groundPosition, float depth, vec3 normal, vec3 sunDirection) {
        PitLight light = PitLight(0.0, 1.0, 1.0, 1.0, 0.0, 1.0);
        bool isInside = false;
        vec2 local = vec2(0.0);
        vec4 rimData = vec4(0.0);
        vec4 frameData = vec4(0.0);
        for (int index = 0; index < pitCount; index++) {
            vec4 candidateRim = texelFetch(pitTable, ivec2(index * ${TERRAIN_DETAIL.pitLight.texelsPerPit}, 0), 0);
            vec4 candidateFrame = texelFetch(pitTable, ivec2(index * ${TERRAIN_DETAIL.pitLight.texelsPerPit} + 1, 0), 0);
            vec2 gap = groundPosition - candidateRim.xy;
            vec2 rotated = vec2(
                gap.x * candidateFrame.x - gap.y * candidateFrame.y,
                gap.x * candidateFrame.y + gap.y * candidateFrame.x
            );
            vec2 outside = max(abs(rotated) - candidateRim.zw, 0.0);
            if (outside.x + outside.y == 0.0) {
                isInside = true;
                local = rotated;
                rimData = candidateRim;
                frameData = candidateFrame;
                break;
            }
        }
        if (!isInside) return light;

        vec2 frame = frameData.xy;
        vec2 rim = rimData.zw;
        float depthShare = depth / max(frameData.z, 0.001);
        light.transmission = exp(-${glslFloat(-Math.log(TERRAIN_DETAIL.pitLight.floorTransmission))} * pow(depthShare, ${glslFloat(TERRAIN_DETAIL.pitLight.transmissionCurve)}));
        light.weight = smoothstep(0.0, ${glslFloat(TERRAIN_DETAIL.pitLight.blendDepth)}, depth);

        vec4 reach = max(vec4(rim.x - local.x, rim.y - local.y, rim.x + local.x, rim.y + local.y), 0.001);
        vec4 slope = depth / reach;
        vec4 overheadShare = 1.0 / (1.0 + slope * slope);
        vec4 sideShare = (${glslFloat(Math.PI / 2)} - atan(slope) - slope * overheadShare) * 0.5;
        light.wallOpenness = clamp(dot(sideShare, vec4(${glslFloat(2 / Math.PI)})), 0.0, 1.0);
        float up = max(normal.y, 0.0);
        vec2 across = vec2(normal.x * frame.x - normal.z * frame.y, normal.x * frame.y + normal.z * frame.x);
        float sideLength = length(across);
        float facing = atan(across.y, across.x + 1e-6);
        vec4 sectorShare = vec4(
            pitSectorShare(-facing),
            pitSectorShare(${glslFloat(Math.PI / 2)} - facing),
            pitSectorShare(${glslFloat(Math.PI)} - facing),
            pitSectorShare(${glslFloat(1.5 * Math.PI)} - facing)
        );
        float open = up * dot(overheadShare, vec4(0.25)) + sideLength * ${glslFloat(1 / Math.PI)} * dot(sideShare, sectorShare);
        float unobstructed = up + sideLength * 0.5;
        light.skyOpenness = unobstructed > 1e-4 ? clamp(open / unobstructed, 0.0, 1.0) : 1.0;

        vec2 sunFlat = sunDirection.xz;
        float sunFlatLength = length(sunFlat);
        vec2 towardSun = sunFlatLength > 1e-4 ? sunFlat / sunFlatLength : vec2(1.0, 0.0);
        vec2 sunLocal = vec2(towardSun.x * frame.x - towardSun.y * frame.y, towardSun.x * frame.y + towardSun.y * frame.x);
        vec2 forwardReach = vec2(sunLocal.x > 0.0 ? reach.x : reach.z, sunLocal.y > 0.0 ? reach.y : reach.w);
        vec2 backwardReach = vec2(sunLocal.x > 0.0 ? reach.z : reach.x, sunLocal.y > 0.0 ? reach.w : reach.y);
        vec2 sunAxes = max(abs(sunLocal), 1e-4);
        vec2 forwardSpan = forwardReach / sunAxes;
        vec2 backwardSpan = backwardReach / sunAxes;
        float sunSlope = sunDirection.y / max(sunFlatLength, 1e-4);
        float sunReach = min(forwardSpan.x, forwardSpan.y) * sunSlope;
        light.sunVisibility = smoothstep(-${glslFloat(TERRAIN_DETAIL.pitLight.sunPenumbra)}, ${glslFloat(TERRAIN_DETAIL.pitLight.sunPenumbra)}, sunReach - depth);
        light.sunLitShare = clamp(
            (min(forwardSpan.x, forwardSpan.y) + min(backwardSpan.x, backwardSpan.y)) * sunSlope / max(depth, 0.001),
            0.0,
            1.0
        );
        return light;
    }
`;

export const TERRAIN_BLEND_STAGES: Omit<IShaderPatch, "uniforms"> = {
    vertex: {
        after: {
            common: `
        attribute vec4 groundBlend;
        attribute float forestCover;
        attribute float groundCavity;
        attribute float pitDepth;
        varying float vGroundCavity;
        varying float vPitDepth;
        varying vec4 vGroundBlend;
        varying float vForestCover;
        varying vec2 vGroundPosition;`,
            begin_vertex: `
        vGroundBlend = groundBlend;
        vForestCover = forestCover;
        vGroundCavity = groundCavity;
        vPitDepth = pitDepth;
        vGroundPosition = position.xz;`,
        },
    },
    fragment: {
        after: {
            common: `
        uniform vec3 wetRiverbedColor;
        uniform vec3 litterColor;
        uniform vec3 mossColor;
        uniform float forestFloorStrength;
        uniform sampler2D grassCoverMap;
        uniform vec2 grassCoverOrigin;
        uniform float grassCoverSpan;
        ${MEADOW_GLSL}
        uniform sampler2D groundSurfaceGrass;
        uniform sampler2D groundSurfaceSoil;
        uniform sampler2D groundSurfaceLitter;
        uniform vec3 groundSurfaceScales;
        uniform vec3 groundSurfaceDetail;
        uniform float groundSurfaceSecondScale;
        uniform vec2 groundSurfaceBlendBand;
        uniform float groundSurfaceBumpDepth;

        vec4 groundSurfaceAt(
            sampler2D surface,
            vec2 groundPosition,
            vec4 groundGradient,
            float scale,
            float detail,
            float blend,
            float weight
        ) {
            if (weight < 0.002) return vec4(1.0, 1.0, 1.0, 0.5);

            vec2 point = groundPosition * scale;
            vec2 gradientX = groundGradient.xy * scale;
            vec2 gradientY = groundGradient.zw * scale;
            vec4 sampled = vec4(0.0);
            if (blend < 0.999)
                sampled += textureGrad(surface, point, gradientX, gradientY) * (1.0 - blend);
            if (blend > 0.001) {
                mat2 turn = mat2(0.8, -0.6, 0.6, 0.8) * groundSurfaceSecondScale;
                sampled += textureGrad(surface, turn * point + 0.31, turn * gradientX, turn * gradientY) * blend;
            }
            return vec4(mix(vec3(1.0), sampled.rgb * 2.0, detail), sampled.a);
        }

        ${SHARED_GLSL.rockSurface}

        vec3 groundBumpedNormal(vec3 surfaceNormal, float height) {
            vec3 sigmaX = dFdx(-vViewPosition);
            vec3 sigmaY = dFdy(-vViewPosition);
            vec3 basisX = cross(sigmaY, surfaceNormal);
            vec3 basisY = cross(surfaceNormal, sigmaX);
            float determinant = dot(sigmaX, basisX);
            vec2 heightSlope = vec2(dFdx(height), dFdy(height)) * groundSurfaceBumpDepth;
            vec3 gradient = sign(determinant) * (heightSlope.x * basisX + heightSlope.y * basisY);
            return normalize(abs(determinant) * surfaceNormal - gradient);
        }
        uniform float mossTileScale;
        uniform vec2 mossBand;
        varying float vPitDepth;
        varying vec4 vGroundBlend;
        varying float vForestCover;
        varying float vGroundCavity;
        varying vec2 vGroundPosition;
        ${PIT_LIGHT_GLSL}
        float pitTransmission = 1.0;
        ${GROUND_MATERIAL_GLSL}`,
            normal_fragment_maps: `
        normal = normalize(mix(groundBumpedNormal(normal, groundSurfaceHeight), normal, wallShare));`,
            fog_fragment: `
        gl_FragColor.rgb *= pitTransmission;`,
            lights_fragment_end: `
        reflectedLight.indirectDiffuse *= 1.0 - clamp(
            vGroundCavity * ${glslFloat(LIGHT.cavity.strength)},
            0.0,
            ${glslFloat(LIGHT.cavity.maxShare)}
        );
        if (vPitDepth > 0.0) {
            vec3 pitNormal = normalize(mix(smoothWorldNormal, faceWorldNormal, wallShare));
            PitLight pit = pitLightAt(vGroundPosition, vPitDepth, pitNormal, styleSunDirection);
            float skyWeight = (0.5 + 0.5 * pitNormal.y) * pit.skyOpenness;
            vec3 wallIrradiance = styleSkyFill * pit.wallOpenness
                + styleSunColor * (pit.sunLitShare * length(styleSunDirection.xz) * 0.5);
            vec3 pitIrradiance = styleSkyFill * skyWeight
                + material.diffuseColor * wallIrradiance * (1.0 - skyWeight);
            reflectedLight.indirectDiffuse = mix(
                reflectedLight.indirectDiffuse,
                BRDF_Lambert(material.diffuseColor) * pitIrradiance,
                pit.weight
            );
            float sunShare = mix(1.0, pit.sunVisibility, pit.weight);
            pitTransmission = mix(1.0, pit.transmission, pit.weight);
            reflectedLight.directDiffuse *= sunShare;
            reflectedLight.directSpecular *= sunShare;
        }`,
        },
        replace: {
            color_fragment: `vec3 smoothWorldNormal = normalize((vec4(vNormal, 0.0) * viewMatrix).xyz);
        vec3 styleWorldDx = dFdx(vStyleWorldPosition);
        vec3 styleWorldDy = dFdy(vStyleWorldPosition);
        vec3 faceCross = cross(dFdx(vViewPosition), dFdy(vViewPosition));
        vec3 faceWorldNormal = dot(faceCross, faceCross) > 1e-14
            ? normalize((vec4(faceCross, 0.0) * viewMatrix).xyz)
            : smoothWorldNormal;
        float wallShare = min(smoothstep(
            ${glslFloat(TERRAIN_DETAIL.rockSlopeStart)},
            ${glslFloat(TERRAIN_DETAIL.rockSlopeEnd)},
            1.0 - abs(faceWorldNormal.y)
        ), vGroundBlend.y);
        float rockShare = vGroundBlend.y;
        float trailWear = trailWearAt(vGroundBlend.x);
        vec4 groundDetailSample = texture2D(groundDetail, vGroundPosition * groundDetailScale);
        vec4 grassCover = texture2D(
            grassCoverMap,
            (vGroundPosition - grassCoverOrigin) / grassCoverSpan
        );
        float grassShare = grassCover.a * (1.0 - trailWear);
        float forestShare = vForestCover * forestFloorStrength * (1.0 - trailWear);
        float bareShare = 1.0 - rockShare;
        vec4 groundGradient = vec4(dFdx(vGroundPosition), dFdy(vGroundPosition));
        float surfaceBlend = smoothstep(
            groundSurfaceBlendBand.x,
            groundSurfaceBlendBand.y,
            groundDetailSample.b
        );
        vec4 grassSurface = groundSurfaceAt(
            groundSurfaceGrass,
            vGroundPosition,
            groundGradient,
            groundSurfaceScales.x,
            groundSurfaceDetail.x,
            surfaceBlend,
            grassShare * (1.0 - forestShare) * bareShare
        );
        vec4 soilSurface = groundSurfaceAt(
            groundSurfaceSoil,
            vGroundPosition,
            groundGradient,
            groundSurfaceScales.y,
            groundSurfaceDetail.y,
            surfaceBlend,
            ((1.0 - grassShare) * (1.0 - forestShare) + vGroundBlend.w) * bareShare
        );
        vec4 litterSurface = groundSurfaceAt(
            groundSurfaceLitter,
            vGroundPosition,
            groundGradient,
            groundSurfaceScales.z,
            groundSurfaceDetail.z,
            surfaceBlend,
            forestShare * bareShare
        );
        vec3 meadowColor = meadowFloorColorAt(grassCover) * grassSurface.rgb;
        float meadowShare = smoothstep(meadowCoverBand.x, meadowCoverBand.y, grassShare);
        vec3 openGroundColor = meadowColor;
        if (rockShare < 0.999 && meadowShare != 1.0 && forestShare != 1.0 && vGroundBlend.w != 1.0)
            openGroundColor = mix(
                groundColorOf(groundMaterialShareAt(vGroundPosition, trailWear), groundDetailSample) * soilSurface.rgb,
                meadowColor,
                meadowShare
            );
        vec3 coverColor = openGroundColor;
        if (forestShare != 0.0 && rockShare < 0.999) {
            float mossShare = smoothstep(
                mossBand.x,
                mossBand.y,
                texture2D(groundSplat, vGroundPosition * mossTileScale).r
            );
            coverColor = mix(
                openGroundColor,
                mix(litterColor, mossColor, mossShare) * litterSurface.rgb,
                forestShare
            );
        }
        vec3 groundColor = mix(coverColor, wetRiverbedColor * soilSurface.rgb, vGroundBlend.w);
        vec4 rockSurface = vec4(1.0, 1.0, 1.0, 0.5);
        vec3 surfaceColor = groundColor;
        if (rockShare != 0.0) {
            vec3 rockWorldNormal = normalize(mix(smoothWorldNormal, faceWorldNormal, wallShare));
            vec3 weatherNormal = vec3(
                rockWorldNormal.x,
                rockWorldNormal.y * (1.0 - wallShare),
                rockWorldNormal.z
            );
            rockSurface = rockShare < 0.002
                ? vec4(1.0, 1.0, 1.0, 0.5)
                : styleRockDetailAt(vStyleWorldPosition, faceWorldNormal, styleWorldDx, styleWorldDy);
            surfaceColor = mix(
                groundColor,
                styleRockWeather(vColor.rgb * rockSurface.rgb, weatherNormal, vStyleWorldPosition.xz, 0.0),
                rockShare
            );
        }
        float groundSurfaceHeight = mix(
            rockSurface.a,
            mix(
                mix(mix(soilSurface.a, grassSurface.a, grassShare), litterSurface.a, forestShare),
                soilSurface.a,
                vGroundBlend.w
            ),
            bareShare
        );
        diffuseColor.rgb *= surfaceColor * vGroundBlend.z;`,
        },
    },
};

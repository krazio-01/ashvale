"use client";
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Vector3 } from "three";
import type { Vector3Tuple } from "three";
import { fillOf, sunDirectionFromSky } from "@/themes/Environment";
import type { IThemeEnvironment } from "@/types/themes";
import { LIGHT, SHADOW_BOX_SCALE } from "@/constants/world";
import { useGameStore } from "@/hooks/useGameStore";
import { SHADOW_MAP_SIZES } from "@/constants/ui";
import { worldTierOf } from "@/store/settingsSlice";
import { ShadowLight } from "@/world/ShadowLight";

const SceneLighting = ({ environment }: { environment: IThemeEnvironment }) => {
    const { sky, lighting } = environment;
    const fill = useMemo(() => fillOf(environment), [environment]);
    const shadows = useGameStore((state) => state.settings.values.shadows);
    const shadowRange = useGameStore((state) => worldTierOf(state.settings.values).shadowRange);
    const shadowsEnabled = shadows !== "off";
    const shadowMapResolution =
        (shadowsEnabled ? SHADOW_MAP_SIZES[shadows] : LIGHT.shadowMapSize) * SHADOW_BOX_SCALE;
    const shadowBoxHalf = shadowRange * SHADOW_BOX_SCALE;
    const shadowStep = shadowRange * LIGHT.shadowStepShare;
    const renderer = useThree((state) => state.gl);
    const shadowLight = useMemo(() => new ShadowLight(renderer), [renderer]);
    const placed = useRef<{
        direction: Vector3Tuple | null;
        step: number;
        tallestCaster: number;
        anchorAcross: number;
        anchorRise: number;
        anchorHeight: number;
    }>({
        direction: null,
        step: Number.NaN,
        tallestCaster: Number.NaN,
        anchorAcross: Number.NaN,
        anchorRise: Number.NaN,
        anchorHeight: Number.NaN,
    });

    useEffect(() => {
        shadowLight.bindShadowMap();
        shadowLight.shadow.camera.updateProjectionMatrix();
        return () => shadowLight.dispose();
    }, [shadowLight, shadows, shadowRange]);

    const [keyDirection, rimPosition, shadowAcross, shadowRise] = useMemo<
        [Vector3Tuple, Vector3Tuple, Vector3, Vector3]
    >(() => {
        const sunDirection = sunDirectionFromSky(sky);
        const across = new Vector3()
            .crossVectors(shadowLight.shadow.camera.up, sunDirection)
            .normalize();

        return [
            [sunDirection.x, sunDirection.y, sunDirection.z],
            [
                -sunDirection.x * LIGHT.backLightDistance,
                LIGHT.rimElevation * LIGHT.backLightDistance,
                -sunDirection.z * LIGHT.backLightDistance,
            ],
            across,
            new Vector3().crossVectors(sunDirection, across),
        ];
    }, [sky, shadowLight]);

    useFrame(({ camera }) => {
        const { x, y, z } = camera.position;
        const across = x * shadowAcross.x + y * shadowAcross.y + z * shadowAcross.z;
        const rise = x * shadowRise.x + y * shadowRise.y + z * shadowRise.z;
        const last = placed.current;
        if (
            last.direction === keyDirection &&
            last.step === shadowStep &&
            last.tallestCaster === shadowLight.tallestCaster &&
            Math.abs(across - last.anchorAcross) <= shadowStep &&
            Math.abs(rise - last.anchorRise) <= shadowStep &&
            Math.abs(y - last.anchorHeight) <= shadowStep
        )
            return;
        const anchorAcross = Math.round(across / shadowStep) * shadowStep;
        const anchorRise = Math.round(rise / shadowStep) * shadowStep;
        const anchorHeight = Math.round(y / shadowStep) * shadowStep;
        last.direction = keyDirection;
        last.step = shadowStep;
        last.tallestCaster = shadowLight.tallestCaster;
        last.anchorAcross = anchorAcross;
        last.anchorRise = anchorRise;
        last.anchorHeight = anchorHeight;

        const determinant = shadowAcross.x * shadowRise.z - shadowAcross.z * shadowRise.x;
        const planeAcross = anchorAcross - anchorHeight * shadowAcross.y;
        const planeRise = anchorRise - anchorHeight * shadowRise.y;
        const anchorX = (planeAcross * shadowRise.z - shadowAcross.z * planeRise) / determinant;
        const anchorZ = (shadowAcross.x * planeRise - planeAcross * shadowRise.x) / determinant;

        const lightDistance = shadowLight.fitDepth(keyDirection, shadowBoxHalf);
        shadowLight.position.set(
            anchorX + keyDirection[0] * lightDistance,
            anchorHeight + keyDirection[1] * lightDistance,
            anchorZ + keyDirection[2] * lightDistance
        );
        shadowLight.target.position.set(anchorX, anchorHeight, anchorZ);
        shadowLight.target.updateMatrixWorld();
    });

    return (
        <>
            <color attach="background" args={[sky.belowHorizonColor]} />

            <hemisphereLight args={[fill.skyColor, fill.groundColor, fill.intensity]} />

            <primitive
                object={shadowLight}
                castShadow={shadowsEnabled}
                color={lighting.sunLightColor}
                intensity={lighting.sunLightIntensity}
                shadow-bias={LIGHT.shadowBias}
                shadow-normalBias={LIGHT.shadowNormalBias}
                shadow-radius={LIGHT.shadowRadius}
                shadow-mapSize-width={shadowMapResolution}
                shadow-mapSize-height={shadowMapResolution}
                shadow-camera-left={-shadowBoxHalf}
                shadow-camera-right={shadowBoxHalf}
                shadow-camera-top={shadowBoxHalf}
                shadow-camera-bottom={-shadowBoxHalf}
            />

            {lighting.rim && (
                <directionalLight
                    color={lighting.rim.color}
                    intensity={lighting.rim.intensity}
                    position={rimPosition}
                />
            )}
        </>
    );
};

export default SceneLighting;

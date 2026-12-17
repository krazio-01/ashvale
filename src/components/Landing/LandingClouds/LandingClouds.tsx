"use client";
import { useEffect, useMemo, useRef } from "react";
import {
    Camera,
    Group,
    IcosahedronGeometry,
    InstancedMesh,
    Matrix4,
    MeshBasicMaterial,
    Vector3,
} from "three";
import { useFrame } from "@react-three/fiber";
import { createSeededRandom, FULL_TURN, lerp, randomOffset } from "@/lib/helpers";
import { LANDING_CLOUDS } from "@/constants/ui";

const PUFFS = buildPuffs();

interface ICloudPuff {
    x: number;
    y: number;
    z: number;
    scale: number;
}

interface ICloudField {
    mesh: InstancedMesh<IcosahedronGeometry, MeshBasicMaterial>;
    matrices: Float32Array;
    depths: Float64Array;
    order: number[];
    shown: Int32Array;
    byDepth: (first: number, second: number) => number;
    forward: Vector3;
}

const LandingClouds = () => {
    const groupRef = useRef<Group>(null);
    const field = useMemo(() => buildCloudField(PUFFS), []);

    useEffect(
        () => () => {
            field.mesh.geometry.dispose();
            field.mesh.material.dispose();
            field.mesh.dispose();
        },
        [field]
    );

    useFrame(({ camera }, deltaSeconds) => {
        const group = groupRef.current;
        if (!group) return;
        group.rotation.y += LANDING_CLOUDS.driftSpeed * deltaSeconds;
        reorderPuffs(field, PUFFS, group.rotation.y, camera);
    });

    return (
        <group ref={groupRef}>
            <primitive object={field.mesh} />
        </group>
    );
};

function buildPuffs(): ICloudPuff[] {
    const nextRandom = createSeededRandom(LANDING_CLOUDS.seed);
    const puffs: ICloudPuff[] = [];

    for (let cluster = 0; cluster < LANDING_CLOUDS.count; cluster += 1) {
        const azimuth = nextRandom() * FULL_TURN;
        const clusterRadius = lerp(
            LANDING_CLOUDS.radiusMin,
            LANDING_CLOUDS.radiusMax,
            nextRandom()
        );
        const clusterHeight = lerp(
            LANDING_CLOUDS.minHeight,
            LANDING_CLOUDS.maxHeight,
            nextRandom()
        );
        const centerX = Math.cos(azimuth) * clusterRadius;
        const centerZ = Math.sin(azimuth) * clusterRadius;
        const puffCount = Math.round(
            lerp(LANDING_CLOUDS.puffsPerClusterMin, LANDING_CLOUDS.puffsPerClusterMax, nextRandom())
        );

        for (let puff = 0; puff < puffCount; puff += 1) {
            const spreadAngle = nextRandom() * FULL_TURN;
            const spread = nextRandom() * LANDING_CLOUDS.clusterSpread;

            puffs.push({
                x: centerX + Math.cos(spreadAngle) * spread,
                y:
                    clusterHeight +
                    randomOffset(nextRandom, LANDING_CLOUDS.clusterSpread / 2) * 0.35,
                z: centerZ + Math.sin(spreadAngle) * spread,
                scale: lerp(
                    LANDING_CLOUDS.puffRadiusMin,
                    LANDING_CLOUDS.puffRadiusMax,
                    nextRandom()
                ),
            });
        }
    }

    return puffs;
}

function reorderPuffs(
    field: ICloudField,
    puffs: readonly ICloudPuff[],
    yaw: number,
    camera: Camera
): void {
    const cosine = Math.cos(yaw);
    const sine = Math.sin(yaw);
    const forward = field.forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
    const depthPerX = cosine * forward.x - sine * forward.z;
    const depthPerZ = sine * forward.x + cosine * forward.z;
    for (let index = 0; index < puffs.length; index += 1) {
        const { x, y, z } = puffs[index];
        field.depths[index] = x * depthPerX + y * forward.y + z * depthPerZ;
    }
    const { order, shown, matrices } = field;
    order.sort(field.byDepth);
    const instanceArray = field.mesh.instanceMatrix.array;
    let firstChange = order.length;
    let lastChange = -1;
    for (let slot = 0; slot < order.length; slot += 1) {
        const puffIndex = order[slot];
        if (shown[slot] === puffIndex) continue;
        shown[slot] = puffIndex;
        const source = puffIndex * 16;
        const target = slot * 16;
        for (let element = 0; element < 16; element += 1) {
            instanceArray[target + element] = matrices[source + element];
        }
        if (firstChange > slot) firstChange = slot;
        lastChange = slot;
    }
    if (lastChange < 0) return;
    const attribute = field.mesh.instanceMatrix;
    const start = firstChange * 16;
    const end = (lastChange + 1) * 16;
    const pending = attribute.updateRanges[0];
    if (pending) {
        const last = Math.max(end, pending.start + pending.count);
        pending.start = Math.min(start, pending.start);
        pending.count = last - pending.start;
    } else attribute.addUpdateRange(start, end - start);
    attribute.needsUpdate = true;
}

function buildCloudField(puffs: readonly ICloudPuff[]): ICloudField {
    const mesh = new InstancedMesh(
        new IcosahedronGeometry(1, 0),
        new MeshBasicMaterial({
            color: LANDING_CLOUDS.color,
            transparent: true,
            opacity: LANDING_CLOUDS.opacity,
        }),
        puffs.length
    );
    mesh.instanceMatrix.onUpload(() => mesh.instanceMatrix.clearUpdateRanges());
    const matrices = new Float32Array(puffs.length * 16);
    const matrix = new Matrix4();
    for (const [index, puff] of puffs.entries()) {
        matrix.makeScale(puff.scale, puff.scale, puff.scale).setPosition(puff.x, puff.y, puff.z);
        matrix.toArray(matrices, index * 16);
        mesh.setMatrixAt(index, matrix);
    }
    const depths = new Float64Array(puffs.length);
    return {
        mesh,
        matrices,
        depths,
        order: puffs.map((_, index) => index),
        shown: Int32Array.from(puffs, (_, index) => index),
        byDepth: (first, second) => depths[second] - depths[first] || first - second,
        forward: new Vector3(),
    };
}

export default LandingClouds;

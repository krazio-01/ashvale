import { Mesh, InstancedBufferGeometry, BufferGeometry } from "three";
import type { Vector3Tuple, Object3D, Material } from "three";
import type { ICanopyCrown, ParticleShape } from "@/types/effects";
import type { GameEvents } from "@/events/EventEmitter";
import { PARTICLE_SHAPE_TRAITS } from "@/constants/effects";

export interface IEffectPlacement {
    anchors: readonly Vector3Tuple[];
    seats: readonly (readonly Vector3Tuple[])[];
    crowns: readonly ICanopyCrown[];
    scale: number;
    seed: number;
}

export abstract class Effect {
    readonly sceneObject: Object3D | null = null;

    abstract update(deltaSeconds: number): void;
    abstract clear(): void;
    abstract dispose(): void;
    place?(placement: IEffectPlacement): void;
    listen?(events: GameEvents): () => void;
}

export abstract class InstancedEffect<QuadMaterial extends Material> extends Effect {
    readonly sceneObject: Mesh;

    protected readonly geometry = new InstancedBufferGeometry();

    constructor(
        protected readonly material: QuadMaterial,
        quad: BufferGeometry,
        renderOrder: number
    ) {
        super();
        this.geometry.index = quad.index;
        for (const [name, attribute] of Object.entries(quad.attributes))
            this.geometry.setAttribute(name, attribute);
        this.geometry.instanceCount = 0;
        this.sceneObject = new Mesh(this.geometry, material);
        this.sceneObject.frustumCulled = false;
        this.sceneObject.renderOrder = renderOrder;
    }

    clear(): void {
        this.geometry.instanceCount = 0;
    }

    dispose(): void {
        this.sceneObject.removeFromParent();
        this.geometry.dispose();
        this.material.dispose();
    }
}

export function particleDefines(shape: ParticleShape, additive: boolean): Record<string, string> {
    return {
        [`SHAPE_${shape.toUpperCase()}`]: "",
        ...(additive ? { ADDITIVE: "" } : {}),
        ...(PARTICLE_SHAPE_TRAITS[shape].spins ? { SPINS: "" } : {}),
    };
}

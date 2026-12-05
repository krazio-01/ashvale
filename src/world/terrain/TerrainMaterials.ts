import { Color, DataTexture, FloatType, RGBAFormat, Vector2, Vector4 } from "three";
import type { CanvasTexture, IUniform, Vector3Tuple } from "three";
import { EFFECT_SURFACE } from "@/constants/effects";
import { GRASS, GROUND_COVER } from "@/constants/placement";
import {
    GROUND_MATERIAL,
    SOIL_COLOUR_SHIFTS,
    TERRAIN_DETAIL,
    TRAIL,
    metresToUnits,
} from "@/constants/world";
import { shiftedColor } from "@/lib/color";
import { clamp } from "@/lib/helpers";
import { buildTileableNoiseTexture } from "@/lib/noise";
import type { ISurfaceSample, SurfaceKind } from "@/types/effects";
import type { IThemeEnvironment, ITerrainProfile } from "@/types/themes";
import type { IGridSample, LandMap } from "@/world/terrain/LandMap";

const TRAIL_WEAR_BAND: [number, number] = [
    TRAIL.halfWidth,
    TRAIL.halfWidth + TRAIL.wearFalloffWidth,
];

export interface IGroundMaterials {
    loam: Color;
    driedEarth: Color;
    dust: Color;
    mud: Color;
    grit: Color;
}

export class GroundSurfaces {
    private readonly grid: IGridSample = {
        elevation: 0,
        trailDistance: 0,
        steepness: 0,
        footprintDistance: 0,
        waterDepth: 0,
    };
    private readonly ground: Record<SurfaceKind, Color>;
    private readonly cover: Record<SurfaceKind, Color>;
    private readonly waterDepth = metresToUnits(EFFECT_SURFACE.waterDepthMetres);

    constructor(
        private readonly landMap: LandMap,
        private readonly center: Vector3Tuple,
        environment: IThemeEnvironment
    ) {
        const materials = deriveGroundMaterials(environment.terrain);
        const { snowColor, snowAmount } = environment.rockSurface;
        const snow = new Color(snowColor);
        const settle = (color: Color) => color.lerp(snow, snowAmount);
        const water = new Color(environment.water.shallowColor).lerp(
            new Color(1, 1, 1),
            EFFECT_SURFACE.waterFoamShare
        );
        this.ground = {
            meadow: settle(materials.loam),
            path: settle(materials.dust),
            stone: settle(materials.grit),
            water,
        };
        this.cover = {
            ...this.ground,
            meadow: settle(shiftedColor(environment.terrain.grassColor, GRASS.tone.base)),
        };
    }

    sampleAt(x: number, z: number, out: ISurfaceSample): ISurfaceSample {
        const grid = this.landMap.sampleAt(x - this.center[0], z - this.center[2], this.grid);
        out.kind =
            grid.waterDepth > this.waterDepth
                ? "water"
                : grid.steepness > GROUND_COVER.steepGroundBand[1]
                  ? "stone"
                  : grid.trailDistance < GROUND_COVER.coverTrailBand[1]
                    ? "path"
                    : "meadow";
        out.lift = out.kind === "water" ? grid.waterDepth : 0;
        out.ground.copy(this.ground[out.kind]);
        out.cover.copy(this.cover[out.kind]);
        return out;
    }
}

export function meadowUniforms(grassColor: string): Record<string, IUniform> {
    const { tone, floor, edge } = GRASS;

    return {
        meadowBase: { value: shiftedColor(grassColor, tone.base) },
        meadowTip: { value: shiftedColor(grassColor, tone.tip) },
        meadowDry: { value: shiftedColor(grassColor, tone.dry) },
        meadowVariety: { value: shiftedColor(grassColor, tone.variety) },
        meadowEdge: { value: shiftedColor(grassColor, edge.shortGrass) },
        meadowClumpTone: { value: new Vector2(...floor.clumpTone) },
        meadowFloorHeight: { value: floor.heightShare },
        meadowFloorVariety: { value: floor.variety },
        meadowFloorDryness: { value: tone.dryAmount * tone.dryPatchGain },
        meadowCoreBand: { value: new Vector2(...floor.coreBand) },
        meadowCoverBand: { value: new Vector2(...floor.coverBand) },
    };
}

export function createPitTexture(landMap: LandMap): DataTexture {
    const { pits } = landMap;
    const { texelsPerPit } = TERRAIN_DETAIL.pitLight;
    const texels = Math.max(pits.length, 1) * texelsPerPit;
    const channels = new Float32Array(texels * 4);
    for (const [index, pit] of pits.entries()) {
        const rim = pit.lookBand.outward;
        channels.set(
            [
                pit.centerX,
                pit.centerZ,
                pit.halfWidth + rim,
                pit.halfDepth + rim,
                Math.cos(pit.yaw),
                Math.sin(pit.yaw),
                landMap.pitDepthAt(pit.centerX, pit.centerZ),
                0,
            ],
            index * texelsPerPit * 4
        );
    }
    const texture = new DataTexture(channels, texels, 1, RGBAFormat, FloatType);
    texture.needsUpdate = true;
    return texture;
}

export function pitTransmissionAt(depthShare: number): number {
    const { floorTransmission, transmissionCurve } = TERRAIN_DETAIL.pitLight;
    return Math.exp(Math.log(floorTransmission) * clamp(depthShare, 0, 1) ** transmissionCurve);
}

export function pitLightUniforms(
    landMap: LandMap,
    pitTexture: DataTexture
): Record<string, IUniform> {
    return { pitCount: { value: landMap.pits.length }, pitTable: { value: pitTexture } };
}

export function groundMaterialUniforms(
    splatTexture: CanvasTexture,
    detailTexture: CanvasTexture,
    materials: IGroundMaterials
) {
    return {
        groundSplat: { value: splatTexture },
        groundDetail: { value: detailTexture },
        groundSplatScales: {
            value: new Vector2(1 / GROUND_MATERIAL.broadTileSpan, 1 / GROUND_MATERIAL.fineTileSpan),
        },
        groundFineMaskOffset: { value: new Vector2(...GROUND_MATERIAL.fineMaskOffset) },
        groundBroadMaskWeight: { value: GROUND_MATERIAL.broadMaskWeight },
        groundDetailScale: { value: 1 / GROUND_MATERIAL.detailTileSpan },
        groundDetailStrengths: { value: new Vector4(...GROUND_MATERIAL.detailStrengths) },
        trailWearBand: { value: new Vector2(...TRAIL_WEAR_BAND) },
        trailWearFalloff: { value: TRAIL.wearFalloffExponent },
        loamColor: { value: materials.loam },
        driedEarthColor: { value: materials.driedEarth },
        dustColor: { value: materials.dust },
        mudColor: { value: materials.mud },
        gritColor: { value: materials.grit },
        loamBaseWeight: { value: GROUND_MATERIAL.loamBaseWeight },
        materialSharpness: { value: GROUND_MATERIAL.sharpness },
        trailWearGains: {
            value: new Vector2(GROUND_MATERIAL.trailDustGain, GROUND_MATERIAL.trailMudGain),
        },
    };
}

export function deriveGroundMaterials(profile: ITerrainProfile): IGroundMaterials {
    return {
        loam: shiftedColor(profile.soilColor, SOIL_COLOUR_SHIFTS.loam),
        driedEarth: shiftedColor(profile.soilColor, SOIL_COLOUR_SHIFTS.driedEarth),
        dust: shiftedColor(profile.soilColor, SOIL_COLOUR_SHIFTS.dust),
        mud: shiftedColor(profile.soilColor, SOIL_COLOUR_SHIFTS.mud),
        grit: shiftedColor(profile.rockColor, SOIL_COLOUR_SHIFTS.gritFromRock),
    };
}

export function buildGroundSplatTexture(seed: number): CanvasTexture {
    return buildTileableNoiseTexture(
        { ...GROUND_MATERIAL.maskNoise, tileCounts: GROUND_MATERIAL.maskTileCounts },
        seed
    );
}

export function buildGroundDetailTexture(seed: number): CanvasTexture {
    return buildTileableNoiseTexture(
        { ...GROUND_MATERIAL.maskNoise, tileCounts: GROUND_MATERIAL.detailTileCounts },
        seed + GROUND_MATERIAL.maskTileCounts.length
    );
}

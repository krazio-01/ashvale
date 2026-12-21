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
import type { GroundSampler } from "@/world/ChapterGeometry";
import type { IGridSample } from "@/world/terrain/landMap/TerrainGrid";
import type { LandMap } from "@/world/terrain/landMap/LandMap";

const TRAIL_WEAR_BAND: [number, number] = [
    TRAIL.halfWidth,
    TRAIL.halfWidth + TRAIL.wearFalloffWidth,
];

const LOG_PIT_FLOOR_TRANSMISSION = Math.log(TERRAIN_DETAIL.pitLight.floorTransmission);
const SPLAT_NOISE = { ...GROUND_MATERIAL.maskNoise, tileCounts: GROUND_MATERIAL.maskTileCounts };
const DETAIL_NOISE = { ...GROUND_MATERIAL.maskNoise, tileCounts: GROUND_MATERIAL.detailTileCounts };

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
    private readonly meadowCover: Color;
    private readonly waterDepth = metresToUnits(EFFECT_SURFACE.waterDepthMetres);

    constructor(
        private readonly landMap: LandMap,
        private readonly center: Vector3Tuple,
        environment: IThemeEnvironment
    ) {
        const { terrain, rockSurface } = environment;
        const { snowColor, snowAmount } = rockSurface;
        const snow = new Color(snowColor);
        const settle = (color: Color) => color.lerp(snow, snowAmount);
        const water = new Color(environment.water.shallowColor).lerp(
            new Color(1, 1, 1),
            EFFECT_SURFACE.waterFoamShare
        );
        this.ground = {
            meadow: settle(groundColor(terrain, "loam")),
            path: settle(groundColor(terrain, "dust")),
            stone: settle(groundColor(terrain, "grit")),
            water,
        };
        this.meadowCover = settle(shiftedColor(terrain.grassColor, GRASS.tone.base));
    }

    readonly elevationAt: GroundSampler = (worldX, worldZ) =>
        this.landMap.sampleAt(worldX - this.center[0], worldZ - this.center[2], this.grid)
            .elevation;

    sampleAt(x: number, z: number, out: ISurfaceSample): ISurfaceSample {
        const grid = this.landMap.sampleAt(x - this.center[0], z - this.center[2], this.grid);
        let kind: SurfaceKind;
        if (grid.waterDepth > this.waterDepth) {
            kind = "water";
        } else if (grid.steepness > GROUND_COVER.steepGroundBand[1]) {
            kind = "stone";
        } else if (grid.trailDistance < GROUND_COVER.coverTrailBand[1]) {
            kind = "path";
        } else {
            kind = "meadow";
        }

        out.kind = kind;
        out.lift = kind === "water" ? grid.waterDepth : 0;
        const ground = this.ground[kind];
        out.ground.copy(ground);
        out.cover.copy(kind === "meadow" ? this.meadowCover : ground);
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
    const channelsPerPit = texelsPerPit * 4;
    for (let index = 0; index < pits.length; index += 1) {
        const { centerX, centerZ, halfWidth, halfDepth, yaw, lookBand } = pits[index];
        const offset = index * channelsPerPit;
        channels[offset] = centerX;
        channels[offset + 1] = centerZ;
        channels[offset + 2] = halfWidth + lookBand.outward;
        channels[offset + 3] = halfDepth + lookBand.outward;
        channels[offset + 4] = Math.cos(yaw);
        channels[offset + 5] = Math.sin(yaw);
        channels[offset + 6] = landMap.pitDepthAt(centerX, centerZ);
    }
    const texture = new DataTexture(channels, texels, 1, RGBAFormat, FloatType);
    texture.needsUpdate = true;
    return texture;
}

export function pitTransmissionAt(depthShare: number): number {
    const { transmissionCurve } = TERRAIN_DETAIL.pitLight;
    return Math.exp(LOG_PIT_FLOOR_TRANSMISSION * clamp(depthShare, 0, 1) ** transmissionCurve);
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

function groundColor(profile: ITerrainProfile, material: keyof IGroundMaterials): Color {
    return material === "grit"
        ? shiftedColor(profile.rockColor, SOIL_COLOUR_SHIFTS.gritFromRock)
        : shiftedColor(profile.soilColor, SOIL_COLOUR_SHIFTS[material]);
}

export function deriveGroundMaterials(profile: ITerrainProfile): IGroundMaterials {
    return {
        loam: groundColor(profile, "loam"),
        driedEarth: groundColor(profile, "driedEarth"),
        dust: groundColor(profile, "dust"),
        mud: groundColor(profile, "mud"),
        grit: groundColor(profile, "grit"),
    };
}

export function buildGroundSplatTexture(seed: number): CanvasTexture {
    return buildTileableNoiseTexture(SPLAT_NOISE, seed);
}

export function buildGroundDetailTexture(seed: number): CanvasTexture {
    return buildTileableNoiseTexture(DETAIL_NOISE, seed + SPLAT_NOISE.tileCounts.length);
}

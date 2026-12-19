import type { IConcept } from "@/types/scenes";
import type { IThemeRecipes } from "@/types/themes";
import {
    BEACON_LOOKOUT,
    BEACON_POST,
    FORT_BOUNDARY,
    MONASTERY_BOUNDARY,
    MONASTERY_COURT,
    MONASTERY_SHRINE,
    MONK_CELLS,
    ROPE_CROSSING,
    SPIRE_MONASTERY,
    WATCH_FORT,
    WAYSIDE_CAIRNS,
    WAYSTATION,
    WAYSTATION_BOUNDARY,
    WAYSTATION_RAID,
    MONASTERY_BAND_FILL,
    HIGHLANDS_SCENES,
} from "@/themes/scenes/HighlandsScenes";
import {
    BATTLE_LINE,
    BATTLEFIELD_BOUNDARY,
    BATTLEFIELD_CAMP,
    BURIED_TEMPLE_SHRINE,
    KEEP_BOUNDARY,
    KEEP_COURTYARD,
    KEEP_LANE,
    MEMORIAL_CAIRN_SITE,
    SHATTERED_KEEP,
    SUNKEN_TEMPLE_COURT,
    TABLET_GLADE,
    TEMPLE_RUIN_BOUNDARY,
    KEEP_BAND_FILL,
    RUINS_SCENES,
} from "@/themes/scenes/RuinsScenes";
import {
    BANDIT_FARMSTEAD,
    FOX_TEMPLE_BOUNDARY,
    GREAT_ROOT_BOUNDARY,
    GREAT_ROOT_SHRINE,
    HUNTERS_BOUNDARY,
    WOODCUTTER_BOUNDARY,
    FOX_TEMPLE_COURTYARD,
    FOX_TEMPLE_SHRINE,
    FOX_TEMPLE_WAYSIDE,
    HUNTERS_DRYING_YARD,
    HUNTERS_WATCH_CAMP,
    WOODCUTTER_HUT,
    WOODCUTTER_LOG_YARD,
    WOODCUTTER_RAIDED_YARD,
    WOODLAND_BAND_FILL,
    WOODLAND_BOSS_ARENA,
    WOODLAND_LORE_GLADE,
    WOODLAND_TENT_CAMP,
    WOODLAND_SCENES,
} from "@/themes/scenes/WoodlandScenes";
import {
    BELL_TOWER_SQUARE,
    FENCE_GUARD,
    MARKET_BOUNDARY,
    MARKET_BRAWL,
    MARKET_NOTICE,
    MARKET_STALLS,
    TOWN_STREET,
    GUARD_POST,
    SMITHY_BRAWL,
    SMITHY_YARD,
    MILL_BOUNDARY,
    MILL_YARD,
    RIVER_MILL,
    TEA_COURTYARD,
    TEA_HOUSE_BOUNDARY,
    TEA_HOUSE_SHRINE,
    TEA_TERRACE,
    MARKET_BAND_FILL,
    SETTLEMENT_SCENES,
} from "@/themes/scenes/SettlementScenes";

const WOODLAND_CONCEPTS: readonly IConcept[] = [
    {
        id: "fox-spirit-temple",
        style: "mythic",
        scenes: {
            shrine: [FOX_TEMPLE_SHRINE],
            camp: [FOX_TEMPLE_COURTYARD],
            settled: [FOX_TEMPLE_WAYSIDE],
            edgeBlocker: FOX_TEMPLE_BOUNDARY,
        },
    },
    {
        id: "hunters-camp",
        style: "medieval",
        scenes: {
            camp: [WOODLAND_TENT_CAMP, HUNTERS_WATCH_CAMP],
            settled: [HUNTERS_DRYING_YARD],
            edgeBlocker: HUNTERS_BOUNDARY,
        },
    },
    {
        id: "woodcutters-clearing",
        style: "medieval",
        scenes: {
            camp: [WOODCUTTER_RAIDED_YARD, BANDIT_FARMSTEAD],
            settled: [WOODCUTTER_HUT, WOODCUTTER_LOG_YARD],
            edgeBlocker: WOODCUTTER_BOUNDARY,
            edgeGuard: [FENCE_GUARD],
        },
    },
    {
        id: "great-root-shrine",
        style: "mythic",
        scenes: {
            bossArena: [WOODLAND_BOSS_ARENA],
            arenaBand: WOODLAND_BAND_FILL,
            shrine: [GREAT_ROOT_SHRINE],
            side: [WOODLAND_LORE_GLADE],
            edgeBlocker: GREAT_ROOT_BOUNDARY,
        },
    },
];

const SETTLEMENT_CONCEPTS: readonly IConcept[] = [
    {
        id: "market-square",
        style: "medieval",
        scenes: {
            camp: [MARKET_BRAWL, GUARD_POST, SMITHY_BRAWL],
            settled: [MARKET_STALLS, TOWN_STREET],
            side: [MARKET_NOTICE, SMITHY_YARD],
            bossArena: [BELL_TOWER_SQUARE],
            arenaBand: MARKET_BAND_FILL,
            edgeBlocker: MARKET_BOUNDARY,
            edgeGuard: [FENCE_GUARD],
        },
    },
    {
        id: "river-mill",
        style: "medieval",
        scenes: {
            camp: [MILL_YARD],
            settled: [RIVER_MILL, TOWN_STREET],
            edgeBlocker: MILL_BOUNDARY,
            edgeGuard: [FENCE_GUARD],
        },
    },
    {
        id: "tea-house-courtyard",
        style: "mythic",
        scenes: {
            shrine: [TEA_HOUSE_SHRINE],
            camp: [TEA_COURTYARD],
            settled: [TEA_TERRACE],
            edgeBlocker: TEA_HOUSE_BOUNDARY,
        },
    },
];

const RUINS_CONCEPTS: readonly IConcept[] = [
    {
        id: "fallen-keep",
        style: "medieval",
        scenes: {
            camp: [KEEP_COURTYARD],
            settled: [KEEP_LANE],
            bossArena: [SHATTERED_KEEP],
            arenaBand: KEEP_BAND_FILL,
            edgeBlocker: KEEP_BOUNDARY,
        },
    },
    {
        id: "buried-temple",
        style: "mythic",
        scenes: {
            shrine: [BURIED_TEMPLE_SHRINE],
            camp: [SUNKEN_TEMPLE_COURT],
            side: [TABLET_GLADE],
            edgeBlocker: TEMPLE_RUIN_BOUNDARY,
        },
    },
    {
        id: "old-battlefield",
        style: "mixed",
        scenes: {
            camp: [BATTLEFIELD_CAMP],
            settled: [BATTLE_LINE],
            side: [MEMORIAL_CAIRN_SITE],
            edgeBlocker: BATTLEFIELD_BOUNDARY,
        },
    },
];

const HIGHLANDS_CONCEPTS: readonly IConcept[] = [
    {
        id: "cliff-monastery",
        style: "mythic",
        scenes: {
            shrine: [MONASTERY_SHRINE],
            camp: [MONASTERY_COURT],
            settled: [MONK_CELLS],
            bossArena: [SPIRE_MONASTERY],
            arenaBand: MONASTERY_BAND_FILL,
            edgeBlocker: MONASTERY_BOUNDARY,
        },
    },
    {
        id: "border-watch-fort",
        style: "medieval",
        scenes: {
            camp: [WATCH_FORT],
            settled: [BEACON_POST],
            side: [BEACON_LOOKOUT],
            edgeBlocker: FORT_BOUNDARY,
        },
    },
    {
        id: "mountain-waystation",
        style: "mixed",
        scenes: {
            shrine: [WAYSIDE_CAIRNS],
            camp: [WAYSTATION_RAID],
            settled: [WAYSTATION],
            side: [ROPE_CROSSING],
            edgeBlocker: WAYSTATION_BOUNDARY,
        },
    },
];

export const WOODLAND_RECIPES: IThemeRecipes = {
    scenes: WOODLAND_SCENES,
    concepts: WOODLAND_CONCEPTS,
};

export const SETTLEMENT_RECIPES: IThemeRecipes = {
    scenes: SETTLEMENT_SCENES,
    concepts: SETTLEMENT_CONCEPTS,
};

export const RUINS_RECIPES: IThemeRecipes = {
    scenes: RUINS_SCENES,
    concepts: RUINS_CONCEPTS,
};

export const HIGHLANDS_RECIPES: IThemeRecipes = {
    scenes: HIGHLANDS_SCENES,
    concepts: HIGHLANDS_CONCEPTS,
};

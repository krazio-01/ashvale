import GameCanvas from "@/components/GameCanvas/GameCanvas";
import { DEV_OVERRIDE_PARAMS } from "@/constants/strings";
import { DEV_OVERRIDES_ENABLED } from "@/constants/realm";

type SearchParams = Record<string, string | string[] | undefined>;

const RealmPage = async ({
    params,
    searchParams,
}: {
    params: Promise<{ owner: string; name: string }>;
    searchParams: Promise<SearchParams>;
}) => {
    const { owner, name } = await params;
    const chapterOverride = DEV_OVERRIDES_ENABLED ? readChapter(await searchParams) : null;

    return <GameCanvas owner={owner} name={name} chapterOverride={chapterOverride} />;
};

function readChapter(searchParams: SearchParams): number | null {
    const value = searchParams[DEV_OVERRIDE_PARAMS.chapter];
    const chapterIndex = typeof value === "string" ? Number.parseInt(value) : Number.NaN;

    return Number.isNaN(chapterIndex) ? null : chapterIndex;
}

export default RealmPage;

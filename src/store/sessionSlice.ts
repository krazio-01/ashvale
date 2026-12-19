import type { GetState, ISessionSlice, IStoreState, SetState } from "@/types/store";

export function createSessionSlice(
    set: SetState<IStoreState>,
    get: GetState<IStoreState>
): ISessionSlice {
    const patchSession = (change: Partial<ISessionSlice>): void =>
        set((state) => ({ session: { ...state.session, ...change } }));

    return {
        phase: "loading",
        chapterIndex: 0,
        isPaused: false,
        qualityReport: null,

        beginChapter(chapterIndex) {
            patchSession({ phase: "loading", chapterIndex, isPaused: false });
        },

        setPhase(phase) {
            if (get().session.phase !== phase) patchSession({ phase });
        },

        setPaused(isPaused) {
            if (get().session.isPaused !== isPaused) patchSession({ isPaused });
        },

        clearChapter(realmKey, chapterCount) {
            const { session, progression } = get();
            const nextChapterIndex = session.chapterIndex + 1;

            progression.reachChapter(realmKey, nextChapterIndex);
            if (nextChapterIndex < chapterCount) session.beginChapter(nextChapterIndex);
            else session.setPhase("ended");
        },

        setQualityReport(qualityReport) {
            if (get().session.qualityReport !== qualityReport) patchSession({ qualityReport });
        },
    };
}

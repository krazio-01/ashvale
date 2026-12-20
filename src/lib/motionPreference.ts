const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

class MotionPreference {
    isReduced = false;

    constructor() {
        if (typeof window === "undefined") return;
        const query = window.matchMedia(REDUCED_MOTION_QUERY);
        this.isReduced = query.matches;
        query.addEventListener("change", (event) => {
            this.isReduced = event.matches;
        });
    }
}

export const motionPreference = new MotionPreference();

import type { NextConfig } from "next";

const REVALIDATED_STATIC_CACHE = "public, max-age=86400, stale-while-revalidate=604800";

const nextConfig: NextConfig = {
    reactStrictMode: false,
    headers: async () => [
        {
            source: "/models/:path*",
            headers: [
                {
                    key: "Cache-Control",
                    value: "public, max-age=31536000, immutable",
                },
            ],
        },
        {
            source: "/models/characters/:path*",
            headers: [
                {
                    key: "Cache-Control",
                    value: "public, max-age=0, must-revalidate",
                },
            ],
        },
        {
            source: "/textures/:path*",
            headers: [{ key: "Cache-Control", value: REVALIDATED_STATIC_CACHE }],
        },
        {
            source: "/vendor/:path*",
            headers: [{ key: "Cache-Control", value: REVALIDATED_STATIC_CACHE }],
        },
    ],
};

export default nextConfig;

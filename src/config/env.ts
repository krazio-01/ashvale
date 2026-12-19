import "server-only";
import { ERRORS } from "@/constants/strings";

export const env = {
    mongoUri: requireEnv("MONGO_URI"),
    githubToken: requireEnv("GITHUB_TOKEN"),
};

function requireEnv(key: string): string {
    const value = process.env[key];

    if (value === undefined) throw new Error(ERRORS.missingEnvironmentVariable(key));

    return value;
}

import "server-only";
import axios from "axios";
import { ERRORS, HttpStatus } from "@/constants/strings";
import { HttpError } from "@/lib/ResponseWrapper";

const DEFAULT_TIMEOUT_MS = 15000;

const axiosInstance = axios.create({
    timeout: DEFAULT_TIMEOUT_MS,
    validateStatus: () => true,
});

interface IHttpResponse<T> {
    status: number;
    isSuccess: boolean;
    data: T;
    headers: Record<string, string>;
}

export async function httpGet<T>(
    url: string,
    requestHeaders?: Record<string, string>,
    timeoutMs?: number
): Promise<IHttpResponse<T>> {
    try {
        const response = await axiosInstance.get<T>(url, {
            headers: requestHeaders,
            timeout: timeoutMs,
        });

        const responseHeaders: Record<string, string> = {};

        for (const [name, value] of Object.entries(response.headers)) {
            if (value === undefined || value === null) continue;
            responseHeaders[name.toLowerCase()] = Array.isArray(value)
                ? value.join(", ")
                : String(value);
        }

        return {
            status: response.status,
            isSuccess: response.status >= 200 && response.status < 300,
            data: response.data,
            headers: responseHeaders,
        };
    } catch (error) {
        if (!axios.isAxiosError(error)) throw error;

        const isTimeout = error.code === "ECONNABORTED" || error.code === "ETIMEDOUT";
        const failureReason = isTimeout
            ? ERRORS.httpTimedOut(timeoutMs ?? DEFAULT_TIMEOUT_MS)
            : (error.code ?? error.message);

        throw new HttpError(ERRORS.httpFailed(url, failureReason), HttpStatus.BAD_GATEWAY);
    }
}

import axios from "axios";

import { env } from "../../../config/env.js";
import { logger } from "../../../utils/logger.js";
import { ModelProvider } from "./model.provider.js";
import {
    ProviderError,
    ProviderRequestQueue,
    buildRateLimitUserMessage,
    estimateRequestTokens,
    parseRateLimitInfo,
    sleep,
} from "./rate-limit.helper.js";

const MAX_RETRY_WAIT_MS = 65000;
const BASE_BACKOFF_MS = 1000;

export class NebiusProvider extends ModelProvider {
    constructor({
        queue = null,
        maxRetries = env.AI_MAX_RETRIES ?? 4,
        maxTokens = env.AI_MAX_TOKENS ?? 1024,
    } = {}) {
        super();
        this.client = null;
        this.maxRetries = maxRetries;
        this.maxTokens = maxTokens;
        this.queue =
            queue ||
            new ProviderRequestQueue({
                maxConcurrent: env.AI_MAX_CONCURRENT ?? 1,
                tpmLimit: env.AI_TPM_LIMIT ?? 8000,
            });
    }

    getClient() {
        if (!this.client) {
            if (!env.NEBIUS_BASE_URL) {
                throw new Error("NEBIUS_BASE_URL is not configured");
            }

            if (!env.NEBIUS_API_KEY) {
                throw new Error("NEBIUS_API_KEY is not configured");
            }

            if (!env.NEBIUS_MODEL) {
                throw new Error("NEBIUS_MODEL is not configured");
            }

            this.client = axios.create({
                baseURL: env.NEBIUS_BASE_URL,
                timeout: 120000,
                headers: {
                    Authorization: `Bearer ${env.NEBIUS_API_KEY}`,
                    "Content-Type": "application/json",
                },
            });
        }

        return this.client;
    }

    computeBackoffMs(attempt, suggestedWaitMs = null) {
        const exp = BASE_BACKOFF_MS * Math.pow(2, attempt);
        const jitter = Math.floor(Math.random() * 400);
        const backoff = exp + jitter;
        const waitMs = suggestedWaitMs !== null ? Math.max(suggestedWaitMs + 150, backoff) : backoff;
        return Math.min(waitMs, MAX_RETRY_WAIT_MS);
    }

    async executeWithRetry(client, body, estimatedTokens) {
        let attempt = 0;

        while (true) {
            try {
                const response = await client.post("/chat/completions", body);
                const actualTokens =
                    response.data?.usage?.total_tokens || estimatedTokens;
                this.queue.recordUsage(actualTokens);
                return response.data;
            } catch (error) {
                const status = error.response?.status;
                const data = error.response?.data;
                const headers = error.response?.headers || {};

                if (status === 429) {
                    const info = parseRateLimitInfo({ headers, data });
                    const isDailyLimit =
                        info.limitType === "TPD" || info.limitType === "RPD";
                    const waitTooLong =
                        info.suggestedWaitMs !== null &&
                        info.suggestedWaitMs > MAX_RETRY_WAIT_MS;

                    logger.warn("AI provider rate limit (429)", {
                        attempt: attempt + 1,
                        maxRetries: this.maxRetries,
                        limitType: info.limitType,
                        suggestedWaitMs: info.suggestedWaitMs,
                        estimatedTokens,
                    });

                    if (
                        isDailyLimit ||
                        waitTooLong ||
                        attempt >= this.maxRetries
                    ) {
                        const retryAfterSeconds = info.suggestedWaitMs
                            ? Math.ceil(info.suggestedWaitMs / 1000)
                            : null;

                        throw new ProviderError({
                            message: buildRateLimitUserMessage(info),
                            statusCode: 429,
                            code: "AI_RATE_LIMIT",
                            limitType: info.limitType,
                            retryAfterSeconds,
                        });
                    }

                    const delayMs = this.computeBackoffMs(
                        attempt,
                        info.suggestedWaitMs
                    );
                    attempt += 1;
                    await sleep(delayMs);
                    continue;
                }

                // Retry transient 5xx or network errors with bounded backoff
                const isTransient =
                    (status >= 500 && status < 600) ||
                    (!status &&
                        ["ECONNRESET", "ETIMEDOUT", "ECONNABORTED"].includes(
                            error.code
                        ));

                if (isTransient && attempt < Math.min(2, this.maxRetries)) {
                    const delayMs = this.computeBackoffMs(attempt);
                    logger.warn("Transient AI provider error, retrying", {
                        attempt: attempt + 1,
                        status: status || error.code || "network_error",
                        delayMs,
                    });
                    attempt += 1;
                    await sleep(delayMs);
                    continue;
                }

                if (status) {
                    logger.error("AI provider HTTP error", {
                        status,
                        code: data?.error?.code || null,
                    });
                    throw new ProviderError({
                        message:
                            status === 401 || status === 403
                                ? "AI provider authentication failed. Please check your configuration."
                                : "The AI service encountered an error processing your request. Please try again.",
                        statusCode: status >= 500 ? 502 : status,
                        code: "AI_PROVIDER_HTTP_ERROR",
                    });
                }

                logger.error("AI provider network failure", {
                    code: error.code || "UNKNOWN",
                });
                throw new ProviderError({
                    message:
                        "Unable to reach the AI service right now. Please try again shortly.",
                    statusCode: 503,
                    code: "AI_PROVIDER_UNAVAILABLE",
                });
            }
        }
    }

    async generate({ messages, tools = [], maxTokens = this.maxTokens }) {
        const client = this.getClient();

        const resolvedMaxTokens =
            Number.isFinite(maxTokens) && maxTokens > 0
                ? maxTokens
                : this.maxTokens;

        const body = {
            model: env.NEBIUS_MODEL,
            messages,
            temperature: 0.2,
            max_tokens: resolvedMaxTokens,
            ...(tools.length > 0 && {
                tool_choice: "auto",
                tools,
            }),
        };

        const estimatedTokens = estimateRequestTokens({
            messages,
            tools,
            maxTokens: resolvedMaxTokens,
        });

        return this.queue.enqueue(
            () => this.executeWithRetry(client, body, estimatedTokens),
            { estimatedTokens }
        );
    }
}

export const nebiusProvider = new NebiusProvider();

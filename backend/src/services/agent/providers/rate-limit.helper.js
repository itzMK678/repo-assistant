import { logger } from "../../../utils/logger.js";

/**
 * Custom error for AI provider failures with safe, user-facing messaging.
 */
export class ProviderError extends Error {
    constructor({
        message,
        statusCode = 502,
        code = "AI_PROVIDER_ERROR",
        limitType = null,
        retryAfterSeconds = null,
    }) {
        super(message);
        this.name = "ProviderError";
        this.statusCode = statusCode;
        this.code = code;
        this.limitType = limitType;
        this.retryAfterSeconds = retryAfterSeconds;
    }
}

/**
 * Parses duration strings such as "180ms", "31.357s", "5m45.6s", "1h2m", or numeric seconds.
 * Returns milliseconds, or null if unparseable.
 */
export function parseDurationMs(value) {
    if (value === undefined || value === null) return null;
    if (typeof value === "number" && Number.isFinite(value)) {
        return Math.max(0, Math.round(value * 1000));
    }

    const str = String(value).trim();
    if (!str) return null;

    // Plain number -> seconds (standard Retry-After header)
    if (/^\d+(\.\d+)?$/.test(str)) {
        return Math.max(0, Math.round(Number(str) * 1000));
    }

    // Compound durations like "5m45.6s", "31.357s", "180ms"
    const pattern = /(\d+(?:\.\d+)?)(ms|s|m|h)/gi;
    let totalMs = 0;
    let matched = false;
    let match;

    while ((match = pattern.exec(str)) !== null) {
        matched = true;
        const amount = Number(match[1]);
        const unit = match[2].toLowerCase();
        if (unit === "ms") totalMs += amount;
        else if (unit === "s") totalMs += amount * 1000;
        else if (unit === "m") totalMs += amount * 60 * 1000;
        else if (unit === "h") totalMs += amount * 60 * 60 * 1000;
    }

    return matched ? Math.max(0, Math.round(totalMs)) : null;
}

/**
 * Extracts rate-limit classification and retry delay from a 429 response.
 */
export function parseRateLimitInfo({ headers = {}, data = {} }) {
    const rawMessage =
        data?.error?.message ||
        data?.message ||
        "";
    const lower = rawMessage.toLowerCase();

    let limitType = "rate_limit";
    if (lower.includes("tokens per day") || lower.includes("(tpd)")) {
        limitType = "TPD";
    } else if (lower.includes("requests per day") || lower.includes("(rpd)")) {
        limitType = "RPD";
    } else if (lower.includes("tokens per minute") || lower.includes("(tpm)")) {
        limitType = "TPM";
    } else if (lower.includes("requests per minute") || lower.includes("(rpm)")) {
        limitType = "RPM";
    }

    const retryAfterMs = parseDurationMs(headers["retry-after"]);
    const tokenResetMs = parseDurationMs(headers["x-ratelimit-reset-tokens"]);
    const requestResetMs = parseDurationMs(headers["x-ratelimit-reset-requests"]);

    // Groq often includes "Please try again in 180ms" or "Please try again in 31.35s"
    let messageRetryMs = null;
    const msgMatch = rawMessage.match(/try again in\s+([0-9.]+(?:ms|s|m|h)(?:[0-9.]+(?:ms|s|m|h))?)/i);
    if (msgMatch) {
        messageRetryMs = parseDurationMs(msgMatch[1]);
    }

    const candidates = [retryAfterMs, messageRetryMs].filter((v) => v !== null && v > 0);
    if (limitType === "TPM" && tokenResetMs !== null && candidates.length === 0) {
        candidates.push(tokenResetMs);
    }
    if (limitType === "RPM" && requestResetMs !== null && candidates.length === 0) {
        candidates.push(requestResetMs);
    }

    const suggestedWaitMs = candidates.length > 0 ? Math.max(...candidates) : null;

    return {
        limitType,
        retryAfterMs,
        tokenResetMs,
        requestResetMs,
        messageRetryMs,
        suggestedWaitMs,
    };
}

/**
 * Builds a safe, user-friendly message without exposing raw provider internals.
 */
export function buildRateLimitUserMessage(info) {
    const retrySec = info.suggestedWaitMs
        ? Math.max(1, Math.ceil(info.suggestedWaitMs / 1000))
        : null;
    const waitHint = retrySec ? ` Please try again in about ${retrySec} seconds.` : " Please try again shortly.";

    switch (info.limitType) {
        case "TPD":
        case "RPD":
            return "The AI service has reached its daily usage limit. Please try again later.";
        case "RPM":
            return `The AI service is receiving too many requests right now.${waitHint}`;
        case "TPM":
            return `The AI service is temporarily busy due to token-per-minute limits.${waitHint}`;
        default:
            return `The AI service is temporarily rate-limited.${waitHint}`;
    }
}

/**
 * Rough token estimator (~3.5 chars per token + overhead) for pre-flight TPM pacing.
 */
export function estimateRequestTokens({ messages = [], tools = [], maxTokens = 0 }) {
    const payloadChars =
        JSON.stringify(messages).length +
        (tools.length > 0 ? JSON.stringify(tools).length : 0);
    const inputTokens = Math.ceil(payloadChars / 3.5) + 64;
    return inputTokens + Math.min(maxTokens || 0, 512);
}

/**
 * Serializes AI provider calls (concurrency = 1 by default) and tracks
 * recent token usage over a 60s window to avoid avoidable 429 TPM bursts.
 */
export class ProviderRequestQueue {
    constructor({
        maxConcurrent = 1,
        tpmLimit = 8000,
        safetyMargin = 0.9,
        minIntervalMs = 250,
    } = {}) {
        this.maxConcurrent = maxConcurrent;
        this.tpmLimit = tpmLimit;
        this.effectiveTpmBudget = Math.floor(tpmLimit * safetyMargin);
        this.minIntervalMs = minIntervalMs;

        this.activeCount = 0;
        this.queue = [];
        this.lastRequestAt = 0;
        this.usageWindow = []; // { timestamp, tokens }
    }

    pruneWindow(now = Date.now()) {
        const cutoff = now - 60000;
        while (this.usageWindow.length > 0 && this.usageWindow[0].timestamp <= cutoff) {
            this.usageWindow.shift();
        }
    }

    getRecentTokens(now = Date.now()) {
        this.pruneWindow(now);
        return this.usageWindow.reduce((sum, entry) => sum + entry.tokens, 0);
    }

    recordUsage(tokens, now = Date.now()) {
        if (Number.isFinite(tokens) && tokens > 0) {
            this.usageWindow.push({ timestamp: now, tokens });
            this.pruneWindow(now);
        }
    }

    async waitForBudget(estimatedTokens) {
        const now = Date.now();

        // Minimum spacing between consecutive requests
        const sinceLast = now - this.lastRequestAt;
        if (sinceLast < this.minIntervalMs) {
            await sleep(this.minIntervalMs - sinceLast);
        }

        // If estimated tokens alone fit in budget, check sliding 60s window
        if (estimatedTokens <= this.effectiveTpmBudget) {
            const currentNow = Date.now();
            const used = this.getRecentTokens(currentNow);
            if (used + estimatedTokens > this.effectiveTpmBudget && this.usageWindow.length > 0) {
                const oldest = this.usageWindow[0];
                const waitMs = Math.min(60000, Math.max(200, oldest.timestamp + 60000 - currentNow + 150));
                logger.debug(
                    `TPM pacing: waiting ${waitMs}ms (used=${used}, est=${estimatedTokens}, budget=${this.effectiveTpmBudget})`
                );
                await sleep(waitMs);
            }
        }

        this.lastRequestAt = Date.now();
    }

    enqueue(taskFn, { estimatedTokens = 0 } = {}) {
        return new Promise((resolve, reject) => {
            this.queue.push({ taskFn, estimatedTokens, resolve, reject });
            this.drain();
        });
    }

    async drain() {
        if (this.activeCount >= this.maxConcurrent || this.queue.length === 0) {
            return;
        }

        const item = this.queue.shift();
        this.activeCount += 1;

        try {
            await this.waitForBudget(item.estimatedTokens);
            const result = await item.taskFn();
            item.resolve(result);
        } catch (error) {
            item.reject(error);
        } finally {
            this.activeCount -= 1;
            this.drain();
        }
    }
}

export function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

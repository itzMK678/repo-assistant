import test from "node:test";
import assert from "node:assert/strict";

import {
    parseDurationMs,
    parseRateLimitInfo,
    buildRateLimitUserMessage,
    estimateRequestTokens,
    ProviderRequestQueue,
    ProviderError,
} from "../src/services/agent/providers/rate-limit.helper.js";
import { NebiusProvider } from "../src/services/agent/providers/nebius.provider.js";

test("parseDurationMs parses ms, s, m, and numeric strings", () => {
    assert.equal(parseDurationMs("180ms"), 180);
    assert.equal(parseDurationMs("31.357s"), 31357);
    assert.equal(parseDurationMs("5m45.6s"), 345600);
    assert.equal(parseDurationMs("2"), 2000);
    assert.equal(parseDurationMs(null), null);
});

test("parseRateLimitInfo classifies TPM, RPM, TPD, and extracts Groq retry delay", () => {
    const tpmInfo = parseRateLimitInfo({
        headers: {
            "retry-after": "1",
            "x-ratelimit-reset-tokens": "31.357s",
            "x-ratelimit-reset-requests": "5m45.6s",
        },
        data: {
            error: {
                message:
                    "Rate limit reached for model `openai/gpt-oss-120b` in organization `org_123` on tokens per minute (TPM): Limit 8000, Used 4181, Requested 3843. Please try again in 180ms.",
            },
        },
    });

    assert.equal(tpmInfo.limitType, "TPM");
    assert.equal(tpmInfo.retryAfterMs, 1000);
    assert.equal(tpmInfo.messageRetryMs, 180);
    assert.equal(tpmInfo.suggestedWaitMs, 1000);

    const tpdInfo = parseRateLimitInfo({
        headers: {},
        data: { error: { message: "Rate limit reached on tokens per day (TPD)" } },
    });
    assert.equal(tpdInfo.limitType, "TPD");

    const userMsg = buildRateLimitUserMessage(tpmInfo);
    assert.ok(!userMsg.includes("org_123"));
    assert.ok(!userMsg.includes("console.groq.com"));
    assert.ok(userMsg.includes("token-per-minute"));
});

test("ProviderRequestQueue serializes concurrent requests without dropping any", async () => {
    const queue = new ProviderRequestQueue({
        maxConcurrent: 1,
        tpmLimit: 8000,
        minIntervalMs: 10,
    });

    let active = 0;
    let maxActive = 0;

    const makeTask = (id) =>
        queue.enqueue(
            async () => {
                active += 1;
                maxActive = Math.max(maxActive, active);
                await new Promise((r) => setTimeout(r, 15));
                active -= 1;
                return id;
            },
            { estimatedTokens: 200 }
        );

    const results = await Promise.all([makeTask(1), makeTask(2), makeTask(3)]);
    assert.deepEqual(results, [1, 2, 3]);
    assert.equal(maxActive, 1);
});

test("NebiusProvider retries on 429 TPM and succeeds, and sends max_tokens", async () => {
    const queue = new ProviderRequestQueue({
        maxConcurrent: 1,
        tpmLimit: 8000,
        minIntervalMs: 0,
    });
    const provider = new NebiusProvider({ queue, maxRetries: 2, maxTokens: 512 });

    let calls = 0;
    let capturedBody = null;
    provider.client = {
        async post(_url, body) {
            calls += 1;
            capturedBody = body;
            if (calls === 1) {
                const err = new Error("Rate limited");
                err.response = {
                    status: 429,
                    headers: { "retry-after": "0.05" },
                    data: {
                        error: {
                            message:
                                "Rate limit reached on tokens per minute (TPM). Please try again in 50ms.",
                        },
                    },
                };
                throw err;
            }
            return {
                data: {
                    choices: [{ message: { role: "assistant", content: "ok" } }],
                    usage: { total_tokens: 300 },
                },
            };
        },
    };

    const res = await provider.generate({
        messages: [{ role: "user", content: "hello" }],
    });

    assert.equal(calls, 2);
    assert.equal(capturedBody.max_tokens, 512);
    assert.equal(res.choices[0].message.content, "ok");
});

test("NebiusProvider fails fast on TPD daily limit and bounds retries on persistent 429", async () => {
    const queue = new ProviderRequestQueue({
        maxConcurrent: 1,
        tpmLimit: 8000,
        minIntervalMs: 0,
    });
    const provider = new NebiusProvider({ queue, maxRetries: 1, maxTokens: 512 });

    let calls = 0;
    provider.client = {
        async post() {
            calls += 1;
            const err = new Error("Daily limit");
            err.response = {
                status: 429,
                headers: {},
                data: {
                    error: {
                        message: "Rate limit reached on tokens per day (TPD) in org_secret",
                    },
                },
            };
            throw err;
        },
    };

    await assert.rejects(
        () => provider.generate({ messages: [{ role: "user", content: "hi" }] }),
        (err) => {
            assert.ok(err instanceof ProviderError);
            assert.equal(err.statusCode, 429);
            assert.equal(err.limitType, "TPD");
            assert.ok(!err.message.includes("org_secret"));
            return true;
        }
    );
    assert.equal(calls, 1);
});

test("estimateRequestTokens returns positive estimate", () => {
    const est = estimateRequestTokens({
        messages: [{ role: "user", content: "hello world" }],
        tools: [],
        maxTokens: 1024,
    });
    assert.ok(est > 64);
});

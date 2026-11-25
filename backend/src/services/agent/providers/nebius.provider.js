
import axios from "axios";

import { env } from "../../../config/env.js";
import { ModelProvider } from "./model.provider.js";

export class NebiusProvider extends ModelProvider {
    constructor() {
        super();
        this.client = null;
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

    async generate({ messages, tools = [] }) {
        const client = this.getClient();

        const body = {
            model: env.NEBIUS_MODEL,
            messages,
            temperature: 0.2,
            ...(tools.length > 0 && {
                tool_choice: "auto",
                tools,
            }),
        };

        try {
            const response = await client.post(
                "/chat/completions",
                body
            );

            return response.data;
        } catch (error) {
            const status = error.response?.status;
            const data = error.response?.data;
            const headers = error.response?.headers || {};

            if (status === 429) {
                const message =
                    data?.error?.message ||
                    data?.message ||
                    "Provider rate limit exceeded.";

                const retryAfter =
                    headers["retry-after"] || "unknown";

                const tokenReset =
                    headers["x-ratelimit-reset-tokens"] || "unknown";

                const requestReset =
                    headers["x-ratelimit-reset-requests"] || "unknown";

                throw new Error(
                    [
                        `AI provider returned HTTP 429.`,
                        `Message: ${message}`,
                        `Retry after: ${retryAfter}`,
                        `Token limit reset: ${tokenReset}`,
                        `Request limit reset: ${requestReset}`,
                    ].join(" ")
                );
            }

            if (status) {
                throw new Error(
                    `AI provider returned HTTP ${status}: ${
                        data?.error?.message ||
                        data?.message ||
                        "Unknown provider error"
                    }`
                );
            }

            throw new Error(
                `AI provider request failed: ${
                    error.message || "Unknown network error"
                }`
            );
        }
    }
}

export const nebiusProvider = new NebiusProvider();

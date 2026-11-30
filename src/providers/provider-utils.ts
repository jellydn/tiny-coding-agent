/**
 * provider-utils.ts — shared helpers for LLM provider implementations.
 *
 * Extracted during Round 7 architecture deepening to eliminate the
 * duplicated `num()` helper, token-usage construction patterns, and
 * capabilities-caching + catalog fallback pattern that were replicated
 * across 4+ provider files.
 *
 * Each helper is small and independently testable. Providers import
 * what they need rather than inheriting a deep base class.
 */

import type { ModelCapabilities } from "./capabilities.js";
import { getModelCapabilitiesFromCatalog } from "./models-dev.js";
import type { TokenUsage } from "./types.js";

/**
 * How long a streaming request may wait for the server to start its response.
 * The OpenAI and Anthropic SDKs stop this timer once response headers arrive,
 * so it catches a stalled server without limiting slow generation afterwards.
 */
export const STREAM_RESPONSE_TIMEOUT_MS = 30_000;

/**
 * SDK retries for a streaming request (the SDK default is 2). With one retry, a
 * stalled server fails after about 2 x STREAM_RESPONSE_TIMEOUT_MS, and quick
 * transient errors such as 429 or 5xx still get a second attempt.
 */
export const STREAM_MAX_RETRIES = 1;

/** Longest server-requested wait (retry-after) the SDKs may sleep before retrying. */
export const MAX_RETRY_AFTER_MS = 10_000;

function retryAfterMs(headers: Headers): number | undefined {
	const ms = Number.parseFloat(headers.get("retry-after-ms") ?? "");
	if (!Number.isNaN(ms)) return ms;
	const value = headers.get("retry-after");
	if (!value) return undefined;
	const seconds = Number.parseFloat(value);
	return Number.isNaN(seconds) ? Date.parse(value) - Date.now() : seconds * 1000;
}

/**
 * Wrap fetch for the OpenAI and Anthropic SDKs. Both sleep for the full
 * retry-after the server sends before retrying, with no practical limit, so a
 * quota 429 with `retry-after: 32521` left the agent "Thinking" for hours.
 * When the requested wait exceeds MAX_RETRY_AFTER_MS, mark the response
 * `x-should-retry: false` so the SDK raises the error right away.
 */
export const fetchWithBoundedRetryAfter: typeof fetch = Object.assign(
	async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
		const response = await fetch(input, init);
		const wait = retryAfterMs(response.headers);
		if (wait === undefined || wait <= MAX_RETRY_AFTER_MS) return response;
		const headers = new Headers(response.headers);
		headers.set("x-should-retry", "false");
		return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
	},
	{ preconnect: fetch.preconnect }
);

/**
 * Safely extract a finite number from an unknown value.
 * Used by every provider to normalize API-specific token counts.
 */
export function num(v: unknown): number | undefined {
	return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/**
 * Options for building a TokenUsage from provider-specific field names.
 * Every provider returns token counts under different keys; this helper
 * normalises them into the shared TokenUsage shape.
 */
export interface TokenUsageFields {
	input?: number | undefined;
	output?: number | undefined;
	cached?: number | undefined;
	reasoning?: number | undefined;
}

/**
 * Build a normalized TokenUsage from extracted field values.
 * Returns undefined when no field has a value (provider didn't return usage).
 */
export function buildTokenUsage(fields: TokenUsageFields): TokenUsage | undefined {
	const { input, output, cached, reasoning } = fields;
	if (input === undefined && output === undefined) return undefined;
	return {
		inputTokens: input,
		outputTokens: output,
		totalTokens: input !== undefined && output !== undefined ? input + output : undefined,
		cachedTokens: cached && cached > 0 ? cached : undefined,
		reasoningTokens: reasoning && reasoning > 0 ? reasoning : undefined,
	};
}

// ─── Capabilities helpers ────────────────────────────────────────────────

/**
 * Options for {@link capabilitiesWithCatalogFallback}.
 */
export interface CapabilitiesFallbackOptions {
	model: string;
	providerType: string;
	contextWindow: number;
	maxOutputTokens: number;
	hasThinking?: boolean;
	supportsToolStreaming?: boolean;
}

/**
 * Build a ModelCapabilities object by consulting the models.dev catalog
 * first, then falling back to the supplied defaults.
 *
 * This is the common getCapabilities() pattern used by AnthropicProvider,
 * OpenAIProvider, ZaiProvider, and OpenRouterProvider — all four have
 * identical caching + catalog-lookup + fallback logic.
 *
 * @returns The catalog entry when found, or a fallback object constructed
 *          from the supplied defaults when the model is unknown.
 */
export function capabilitiesWithCatalogFallback(opts: CapabilitiesFallbackOptions): ModelCapabilities {
	const catalogCapabilities = getModelCapabilitiesFromCatalog(opts.model, opts.providerType);
	if (catalogCapabilities) {
		return catalogCapabilities;
	}

	return {
		modelName: opts.model,
		supportsTools: true,
		supportsStreaming: true,
		supportsSystemPrompt: true,
		supportsToolStreaming: opts.supportsToolStreaming ?? true,
		supportsThinking: opts.hasThinking ?? false,
		contextWindow: opts.contextWindow,
		maxOutputTokens: opts.maxOutputTokens,
		isVerified: false,
		source: "fallback",
	};
}

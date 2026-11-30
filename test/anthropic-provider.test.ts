import { describe, expect, it } from "bun:test";
import { AnthropicProvider, buildThinkingConfig } from "@/providers/anthropic.js";

describe("AnthropicProvider", () => {
	describe("constructor", () => {
		it("should initialize with config", () => {
			const provider = new AnthropicProvider({ apiKey: "test-key" });

			expect(provider).toBeDefined();
		});
	});

	describe("buildThinkingConfig", () => {
		it("should return undefined when disabled", () => {
			expect(buildThinkingConfig(false)).toBeUndefined();
		});

		it("should return config when enabled", () => {
			const result = buildThinkingConfig(true);
			expect(result).toEqual({ type: "enabled" as const, budget_tokens: 2000 });
		});

		it("should use custom budget when provided", () => {
			const result = buildThinkingConfig(true, 5000);
			expect(result?.budget_tokens).toBe(5000);
		});

		it("should use default budget when not provided", () => {
			const result = buildThinkingConfig(true);
			expect(result?.budget_tokens).toBe(2000);
		});
	});
});

describe("AnthropicProvider capabilities", () => {
	it("should return capabilities for known models", async () => {
		const provider = new AnthropicProvider({ apiKey: "test-key" });

		const capabilities = await provider.getCapabilities("claude-3-5-sonnet-20241022");

		expect(capabilities.modelName).toBe("claude-3-5-sonnet-20241022");
		expect(capabilities.supportsTools).toBe(true);
		expect(capabilities.supportsStreaming).toBe(true);
		expect(capabilities.supportsSystemPrompt).toBe(true);
		expect(capabilities.contextWindow).toBe(200000);
		expect(capabilities.maxOutputTokens).toBe(8192);
	});

	it("should cache capabilities", async () => {
		const provider = new AnthropicProvider({ apiKey: "test-key" });

		const caps1 = await provider.getCapabilities("claude-3-5-sonnet-20241022");
		const caps2 = await provider.getCapabilities("claude-3-5-sonnet-20241022");

		expect(caps1).toBe(caps2);
	});

	it("should warn for unknown models and use fallback context window", async () => {
		const provider = new AnthropicProvider({ apiKey: "test-key" });

		const capabilities = await provider.getCapabilities("unknown-model");

		expect(capabilities.modelName).toBe("unknown-model");
		expect(capabilities.contextWindow).toBe(200000); // fallback
	});

	it("should correctly report thinking support for different models", async () => {
		const provider = new AnthropicProvider({ apiKey: "test-key" });

		// Claude 3.5 models support thinking (per model registry)
		const caps = await provider.getCapabilities("claude-3-5-sonnet-20241022");
		expect(caps.supportsThinking).toBe(true);
	});
});

describe("AnthropicProvider stream usage", () => {
	const sse = (events: Array<Record<string, unknown>>) =>
		events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");

	it("should total input and final output tokens from message_delta", async () => {
		const body = sse([
			{
				type: "message_start",
				message: {
					id: "msg_1",
					type: "message",
					role: "assistant",
					model: "claude-test",
					content: [],
					stop_reason: null,
					stop_sequence: null,
					usage: { input_tokens: 42, output_tokens: 1, cache_read_input_tokens: 7 },
				},
			},
			{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
			{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } },
			{ type: "content_block_stop", index: 0 },
			{
				type: "message_delta",
				delta: { stop_reason: "end_turn", stop_sequence: null },
				usage: { output_tokens: 23, input_tokens: null },
			},
			{ type: "message_stop" },
		]);
		const server = Bun.serve({
			port: 0,
			fetch: () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
		});
		const previousBaseUrl = process.env.ANTHROPIC_BASE_URL;
		process.env.ANTHROPIC_BASE_URL = `http://localhost:${server.port}`;
		try {
			const provider = new AnthropicProvider({ apiKey: "test-key" });
			const chunks = [];
			for await (const chunk of provider.stream({
				model: "claude-test",
				messages: [{ role: "user", content: "hi" }],
			})) {
				chunks.push(chunk);
			}
			expect(chunks.at(-1)?.usage).toEqual({
				inputTokens: 42,
				outputTokens: 23,
				totalTokens: 65,
				cachedTokens: 7,
				reasoningTokens: undefined,
			});
		} finally {
			if (previousBaseUrl === undefined) delete process.env.ANTHROPIC_BASE_URL;
			else process.env.ANTHROPIC_BASE_URL = previousBaseUrl;
			server.stop(true);
		}
	});
});

import { describe, expect, it } from "bun:test";
import { OpenAIProvider } from "@/providers/openai.js";

describe("OpenAIProvider", () => {
	describe("constructor", () => {
		it("should initialize with config", () => {
			const provider = new OpenAIProvider({ apiKey: "test-key" });

			expect(provider).toBeDefined();
		});

		it("should initialize with config and baseUrl", () => {
			const provider = new OpenAIProvider({
				apiKey: "test-key",
				baseUrl: "https://custom.api.com",
			});

			expect(provider).toBeDefined();
		});
	});
});

describe("OpenAIProvider capabilities", () => {
	it("should return capabilities for known GPT-4o model", async () => {
		const provider = new OpenAIProvider({ apiKey: "test-key" });

		const capabilities = await provider.getCapabilities("gpt-4o");

		expect(capabilities.modelName).toBe("gpt-4o");
		expect(capabilities.supportsTools).toBe(true);
		expect(capabilities.supportsStreaming).toBe(true);
		expect(capabilities.supportsSystemPrompt).toBe(true);
		expect(capabilities.contextWindow).toBe(128000);
		expect(capabilities.maxOutputTokens).toBe(4096);
	});

	it("should return capabilities for o1 model with thinking enabled", async () => {
		const provider = new OpenAIProvider({ apiKey: "test-key" });

		const capabilities = await provider.getCapabilities("o1");

		expect(capabilities.modelName).toBe("o1");
		expect(capabilities.supportsThinking).toBe(true);
		expect(capabilities.supportsTools).toBe(true); // o1 supports function calling
		expect(capabilities.supportsSystemPrompt).toBe(true); // o1 supports developer/system messages
		expect(capabilities.contextWindow).toBe(200000);
		expect(capabilities.maxOutputTokens).toBe(100000);
	});

	it("should cache capabilities", async () => {
		const provider = new OpenAIProvider({ apiKey: "test-key" });

		const caps1 = await provider.getCapabilities("gpt-4o");
		const caps2 = await provider.getCapabilities("gpt-4o");

		expect(caps1).toBe(caps2);
	});

	it("should use fallback context window for unknown models", async () => {
		const provider = new OpenAIProvider({ apiKey: "test-key" });

		const capabilities = await provider.getCapabilities("unknown-model");

		expect(capabilities.modelName).toBe("unknown-model");
		expect(capabilities.contextWindow).toBe(16385); // fallback
	});

	it("should have correct capabilities for different model types", async () => {
		const provider = new OpenAIProvider({ apiKey: "test-key" });

		// Standard chat model
		const chatCaps = await provider.getCapabilities("gpt-3.5-turbo");
		expect(chatCaps.supportsTools).toBe(true);
		expect(chatCaps.supportsThinking).toBe(false);

		// Reasoning model (supports tools and system prompts)
		const reasonCaps = await provider.getCapabilities("o1-mini");
		expect(reasonCaps.supportsThinking).toBe(true);
		expect(reasonCaps.supportsTools).toBe(true);
		expect(reasonCaps.supportsSystemPrompt).toBe(true);
	});
});

describe("OpenAIProvider stream response timeout", () => {
	const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
		`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
	const options = { model: "test", messages: [{ role: "user" as const, content: "hi" }] };

	it("should fail when the server does not start a response", async () => {
		let requests = 0;
		const server = Bun.serve({
			port: 0,
			fetch: () => {
				requests++;
				return new Promise<Response>(() => {});
			},
		});
		try {
			const provider = new OpenAIProvider({
				apiKey: "test-key",
				baseUrl: `http://localhost:${server.port}/v1`,
				streamResponseTimeoutMs: 100,
			});
			const consume = async () => {
				for await (const _ of provider.stream(options)) {
					// drain
				}
			};
			await expect(consume()).rejects.toThrow(/timed out/i);
			expect(requests).toBe(2);
		} finally {
			server.stop(true);
		}
	}, 15_000);

	it("should not limit a response that starts in time but streams slowly", async () => {
		const server = Bun.serve({
			port: 0,
			fetch: () => {
				const encoder = new TextEncoder();
				const body = new ReadableStream({
					async start(controller) {
						controller.enqueue(encoder.encode(chunk({ role: "assistant", content: "slow " })));
						await Bun.sleep(400);
						controller.enqueue(encoder.encode(chunk({ content: "answer" }, "stop")));
						controller.close();
					},
				});
				return new Response(body, { headers: { "content-type": "text/event-stream" } });
			},
		});
		try {
			const provider = new OpenAIProvider({
				apiKey: "test-key",
				baseUrl: `http://localhost:${server.port}/v1`,
				streamResponseTimeoutMs: 100,
			});
			let content = "";
			for await (const c of provider.stream(options)) content += c.content ?? "";
			expect(content).toBe("slow answer");
		} finally {
			server.stop(true);
		}
	});
});

describe("OpenAIProvider rate limit", () => {
	it("should fail fast on a 429 whose retry-after is too long to wait", async () => {
		let requests = 0;
		const server = Bun.serve({
			port: 0,
			fetch: () => {
				requests++;
				return Response.json(
					{ type: "error", error: { type: "FreeUsageLimitError", message: "Free usage limit reached." } },
					{ status: 429, headers: { "retry-after": "32521" } }
				);
			},
		});
		try {
			const provider = new OpenAIProvider({ apiKey: "test-key", baseUrl: `http://localhost:${server.port}/v1` });
			const consume = async () => {
				for await (const _ of provider.stream({ model: "test", messages: [{ role: "user", content: "hi" }] })) {
					// drain
				}
			};
			await expect(consume()).rejects.toThrow(/429.*Free usage limit reached/);
			expect(requests).toBe(1);
		} finally {
			server.stop(true);
		}
	}, 10_000);

	it("should still retry a 429 with a short retry-after", async () => {
		let requests = 0;
		const server = Bun.serve({
			port: 0,
			fetch: () => {
				requests++;
				if (requests === 1) return Response.json({ error: "busy" }, { status: 429, headers: { "retry-after": "0" } });
				return new Response(
					`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n`,
					{ headers: { "content-type": "text/event-stream" } }
				);
			},
		});
		try {
			const provider = new OpenAIProvider({ apiKey: "test-key", baseUrl: `http://localhost:${server.port}/v1` });
			let content = "";
			for await (const c of provider.stream({ model: "test", messages: [{ role: "user", content: "hi" }] })) {
				content += c.content ?? "";
			}
			expect(content).toBe("ok");
			expect(requests).toBe(2);
		} finally {
			server.stop(true);
		}
	});
});

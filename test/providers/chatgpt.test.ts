import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { ChatGPTProvider } from "@/providers/chatgpt.js";
import type { Message } from "@/providers/types.js";

// The ChatGPT plan speaks the Responses API, so chat messages and tool calls must be translated.
describe("ChatGPTProvider", () => {
	let server: ReturnType<typeof Bun.serve>;
	let lastBody: Record<string, unknown> = {};
	let events: object[] = [];

	beforeAll(() => {
		server = Bun.serve({
			port: 0,
			async fetch(req) {
				lastBody = (await req.json()) as Record<string, unknown>;
				const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
				return new Response(sse, { headers: { "content-type": "text/event-stream" } });
			},
		});
	});

	afterAll(() => server.stop(true));

	const provider = () =>
		new ChatGPTProvider({ baseUrl: `http://localhost:${server.port}/v1`, getAccessToken: async () => "token" });

	it("sends a tool round trip as Responses items and returns the next tool call", async () => {
		events = [
			{
				type: "response.output_item.done",
				item: { type: "function_call", call_id: "c2", name: "grep", arguments: '{"pattern":"x"}' },
			},
			{ type: "response.completed", response: {} },
		];
		const messages: Message[] = [
			{ role: "system", content: "be brief" },
			{ role: "user", content: "read a.ts" },
			{ role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.ts" } }] },
			{ role: "tool", toolCallId: "c1", content: "file body" },
		];

		const response = await provider().chat({ model: "chatgpt/gpt-6.2-sol", messages });

		expect(lastBody).toMatchObject({
			model: "gpt-6.2-sol",
			instructions: "be brief",
			store: false,
			stream: true,
			input: [
				{ role: "user", content: "read a.ts" },
				{ type: "function_call", call_id: "c1", name: "read_file", arguments: '{"path":"a.ts"}' },
				{ type: "function_call_output", call_id: "c1", output: "file body" },
			],
		});
		expect(response.toolCalls).toEqual([{ id: "c2", name: "grep", arguments: { pattern: "x" } }]);
		expect(response.finishReason).toBe("tool_calls");
	});

	it("fails on a usage-limit event even after text started streaming", async () => {
		events = [
			{ type: "response.output_text.delta", delta: "partial" },
			{ type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded" } } },
		];
		await expect(
			provider().chat({ model: "chatgpt/gpt-6.2-sol", messages: [{ role: "user", content: "hi" }] })
		).rejects.toThrow(/subscription_sharing_usage_limit_exceeded.*chatgpt\.com\/settings\/usage/);
	});
});

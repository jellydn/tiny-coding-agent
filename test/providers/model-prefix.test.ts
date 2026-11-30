import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { ClinePassProvider } from "@/providers/clinepass.js";
import { CommandCodeProvider } from "@/providers/commandcode.js";
import { OllamaCloudProvider } from "@/providers/ollama-cloud.js";
import { OpenCodeGoProvider, OpenCodeProvider } from "@/providers/opencode.js";
import { OpenRouterProvider } from "@/providers/openrouter.js";
import type { LLMClient } from "@/providers/types.js";
import { ZaiCodingPlanProvider } from "@/providers/zai.js";

// Picker ids carry a routing prefix or suffix; each provider must send the bare model name.
describe("provider model name routing", () => {
	let server: ReturnType<typeof Bun.serve>;
	let lastModel: string | undefined;
	let lastHeaders: Headers | undefined;

	beforeAll(() => {
		server = Bun.serve({
			port: 0,
			async fetch(req) {
				const body = (await req.json()) as { model: string };
				lastModel = body.model;
				lastHeaders = req.headers;
				if (new URL(req.url).pathname === "/api/chat") {
					return Response.json({ model: body.model, message: { role: "assistant", content: "ok" }, done: true });
				}
				return Response.json({
					id: "c1",
					object: "chat.completion",
					choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
				});
			},
		});
	});

	afterAll(() => server.stop(true));

	const cases: Array<[string, (baseUrl: string) => LLMClient, string, string]> = [
		["OpenCode", (b) => new OpenCodeProvider({ apiKey: "k", baseUrl: `${b}/v1` }), "opencode/big-pickle", "big-pickle"],
		[
			"OpenCode Go",
			(b) => new OpenCodeGoProvider({ apiKey: "k", baseUrl: `${b}/v1` }),
			"opencode-go/kimi-k3.1-pro",
			"kimi-k3.1-pro",
		],
		[
			"Z.AI Coding Plan",
			(b) => new ZaiCodingPlanProvider({ apiKey: "k", baseUrl: `${b}/v1` }),
			"zai-coding-plan/glm-5.4",
			"glm-5.4",
		],
		[
			"ClinePass",
			(b) => new ClinePassProvider({ apiKey: "k", baseUrl: `${b}/v1` }),
			"cline-pass/deepseek-v4.1-flash",
			"deepseek-v4.1-flash",
		],
		[
			"Command Code",
			(b) => new CommandCodeProvider({ apiKey: "k", baseUrl: `${b}/v1` }),
			"commandcode/deepseek/deepseek-v4.1-flash",
			"deepseek/deepseek-v4.1-flash",
		],
		[
			"OpenRouter",
			(b) => new OpenRouterProvider({ apiKey: "k", baseUrl: `${b}/v1` }),
			"openrouter/openai/gpt-6.2-sol",
			"openai/gpt-6.2-sol",
		],
		["Ollama Cloud (:cloud)", (b) => new OllamaCloudProvider({ apiKey: "k", baseUrl: b }), "kimi-k3:cloud", "kimi-k3"],
		[
			"Ollama Cloud (-cloud)",
			(b) => new OllamaCloudProvider({ apiKey: "k", baseUrl: b }),
			"deepseek-v4.1-flash:1017-cloud",
			"deepseek-v4.1-flash:1017",
		],
	];

	for (const [name, create, pickerId, expected] of cases) {
		it(`${name} sends ${expected} for ${pickerId}`, async () => {
			const provider = create(`http://localhost:${server.port}`);
			await provider.chat({ model: pickerId, messages: [{ role: "user", content: "hi" }] });
			expect(lastModel).toBe(expected);
		});
	}

	it("ClinePass asks for the OpenAI response shape", async () => {
		const provider = new ClinePassProvider({ apiKey: "k", baseUrl: `http://localhost:${server.port}/v1` });
		await provider.chat({ model: "cline-pass/glm-5.3", messages: [{ role: "user", content: "hi" }] });
		expect(lastHeaders?.get("x-response-format")).toBe("openai");
	});

	it("OpenCode providers identify tiny-agent and keep one session id per provider", async () => {
		const provider = new OpenCodeGoProvider({ apiKey: "k", baseUrl: `http://localhost:${server.port}/v1` });
		const send = async () => {
			await provider.chat({ model: "opencode-go/glm-5.3", messages: [{ role: "user", content: "hi" }] });
			return { agent: lastHeaders?.get("user-agent"), session: lastHeaders?.get("x-opencode-session") };
		};
		const first = await send();
		const second = await send();
		expect(first.agent).toMatch(/^tiny-agent\//);
		expect(first.session).toMatch(/^[0-9a-f-]{36}$/);
		expect(second.session).toBe(first.session);
	});
});

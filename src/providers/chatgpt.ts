import OpenAI from "openai";
import type { ModelCapabilities } from "./capabilities.js";
import { CHATGPT_RESOURCE, CHATGPT_USAGE_URL, getChatGPTAccessToken } from "./chatgpt-auth.js";
import {
	buildTokenUsage,
	capabilitiesWithCatalogFallback,
	fetchWithBoundedRetryAfter,
	num,
	STREAM_RESPONSE_TIMEOUT_MS,
} from "./provider-utils.js";
import type { ChatOptions, ChatResponse, LLMClient, Message, StreamChunk, ToolCall } from "./types.js";

const CHATGPT_PREFIX = /^chatgpt\//;
const USAGE_LIMIT_CODES = new Set([
	"subscription_sharing_usage_limit_exceeded",
	"subscription_sharing_usage_unavailable",
]);

export interface ChatGPTProviderConfig {
	baseUrl?: string;
	/** Source of the OAuth access token; defaults to the saved ChatGPT sign-in. */
	getAccessToken?: () => Promise<string>;
}

interface ResponseEvent {
	type: string;
	delta?: string;
	message?: string;
	code?: string;
	item?: { type?: string; call_id?: string; name?: string; arguments?: string };
	response?: {
		usage?: Record<string, unknown>;
		error?: { code?: string; message?: string } | null;
		incomplete_details?: { reason?: string } | null;
	};
}

/** Convert chat messages into Responses API `instructions` plus input items. */
function toResponsesInput(messages: Message[]): { instructions?: string; input: Record<string, unknown>[] } {
	const system: string[] = [];
	const input: Record<string, unknown>[] = [];
	for (const m of messages) {
		if (m.role === "system") {
			system.push(m.content);
		} else if (m.role === "tool") {
			input.push({ type: "function_call_output", call_id: m.toolCallId, output: m.content });
		} else {
			if (m.content) input.push({ role: m.role, content: m.content });
			for (const tc of m.toolCalls ?? []) {
				input.push({ type: "function_call", call_id: tc.id, name: tc.name, arguments: JSON.stringify(tc.arguments) });
			}
		}
	}
	return { instructions: system.length > 0 ? system.join("\n\n") : undefined, input };
}

function parseArguments(args: string | undefined): Record<string, unknown> {
	try {
		return JSON.parse(args || "{}") as Record<string, unknown>;
	} catch {
		return {};
	}
}

function failureMessage(event: ResponseEvent): string {
	const code =
		event.response?.error?.code ?? event.code ?? event.response?.incomplete_details?.reason ?? "unknown_error";
	const detail = event.response?.error?.message ?? event.message ?? "";
	const hint = USAGE_LIMIT_CODES.has(code) ? ` Manage usage at ${CHATGPT_USAGE_URL}` : "";
	return `ChatGPT response ${event.type.replace("response.", "")}: ${code}${detail ? ` - ${detail}` : ""}.${hint}`;
}

/**
 * ChatGPT Plus/Pro plan via Sign in with ChatGPT. Requests go to the public
 * Responses API with the user's OAuth token; picker ids carry a `chatgpt/`
 * prefix that is stripped before each request.
 */
export class ChatGPTProvider implements LLMClient {
	private _baseUrl: string;
	private _getAccessToken: () => Promise<string>;

	constructor(config: ChatGPTProviderConfig = {}) {
		this._baseUrl = config.baseUrl ?? CHATGPT_RESOURCE;
		this._getAccessToken = config.getAccessToken ?? getChatGPTAccessToken;
	}

	async chat(options: ChatOptions): Promise<ChatResponse> {
		let content = "";
		let toolCalls: ToolCall[] | undefined;
		let usage: ChatResponse["usage"];
		for await (const chunk of this.stream(options)) {
			if (chunk.content) content += chunk.content;
			if (chunk.done) {
				toolCalls = chunk.toolCalls;
				usage = chunk.usage;
			}
		}
		return { content, toolCalls, finishReason: toolCalls ? "tool_calls" : "stop", usage };
	}

	async *stream(options: ChatOptions): AsyncGenerator<StreamChunk, void, unknown> {
		// A fresh client per request picks up a refreshed access token.
		const client = new OpenAI({
			apiKey: await this._getAccessToken(),
			baseURL: this._baseUrl,
			maxRetries: 0,
			fetch: fetchWithBoundedRetryAfter,
		});
		const { instructions, input } = toResponsesInput(options.messages);
		const effort = options.thinking?.effort;
		const body = {
			model: options.model.replace(CHATGPT_PREFIX, ""),
			instructions,
			input,
			// The ChatGPT plan flow requires stateless, streamed requests.
			store: false,
			stream: true,
			tools: options.tools?.map((t) => ({
				type: "function",
				name: t.name,
				description: t.description,
				parameters: t.parameters,
			})),
			...(effort && effort !== "none" ? { reasoning: { effort } } : {}),
			...(options.maxTokens ? { max_output_tokens: options.maxTokens } : {}),
		};
		const events = await client.responses.create(body as unknown as OpenAI.Responses.ResponseCreateParamsStreaming, {
			signal: options.signal,
			timeout: STREAM_RESPONSE_TIMEOUT_MS,
		});

		const toolCalls: ToolCall[] = [];
		for await (const event of events as unknown as AsyncIterable<ResponseEvent>) {
			switch (event.type) {
				case "response.output_text.delta":
					if (event.delta) yield { content: event.delta, done: false };
					break;
				case "response.output_item.done":
					if (event.item?.type === "function_call") {
						toolCalls.push({
							id: event.item.call_id ?? "",
							name: event.item.name ?? "",
							arguments: parseArguments(event.item.arguments),
						});
					}
					break;
				case "response.completed": {
					const usage = event.response?.usage;
					const inputDetails = usage?.input_tokens_details as Record<string, unknown> | undefined;
					const outputDetails = usage?.output_tokens_details as Record<string, unknown> | undefined;
					yield {
						toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
						done: true,
						usage: buildTokenUsage({
							input: num(usage?.input_tokens),
							output: num(usage?.output_tokens),
							cached: num(inputDetails?.cached_tokens),
							reasoning: num(outputDetails?.reasoning_tokens),
						}),
					};
					return;
				}
				case "response.failed":
				case "response.incomplete":
				case "error":
					throw new Error(failureMessage(event));
			}
		}
		throw new Error("ChatGPT stream ended before the response completed.");
	}

	async getCapabilities(model: string): Promise<ModelCapabilities> {
		return capabilitiesWithCatalogFallback({
			model: model.replace(CHATGPT_PREFIX, ""),
			providerType: "openai",
			contextWindow: 200000,
			maxOutputTokens: 32768,
			hasThinking: true,
		});
	}
}

import { randomUUID } from "node:crypto";
import { getVersion } from "../utils/version.js";
import type { ModelCapabilities } from "./capabilities.js";
import { OpenAIProvider } from "./openai.js";
import type { ChatOptions, ChatResponse, StreamChunk } from "./types.js";

export interface OpenCodeProviderConfig {
	apiKey: string;
	baseUrl?: string;
}

interface OpenCodeEndpoint {
	baseUrl: string;
	modelPrefix: string;
}

export const OPENCODE_BASE_URL = "https://opencode.ai/inference/openai/v1";
export const OPENCODE_GO_BASE_URL = "https://opencode.ai/inference/go/openai/v1";

/**
 * OpenCode (opencode.ai) is an OpenAI-compatible endpoint whose model names
 * are prefixed with `opencode/`. Inherits chat(), stream(), and tool-call
 * buffering from `OpenAIProvider`; overrides each method to strip the
 * prefix before delegating to super.
 */
export class OpenCodeProvider extends OpenAIProvider {
	private _modelPrefix: string;

	constructor(
		config: OpenCodeProviderConfig,
		endpoint: OpenCodeEndpoint = { baseUrl: OPENCODE_BASE_URL, modelPrefix: "opencode/" }
	) {
		super({
			apiKey: config.apiKey,
			baseUrl: config.baseUrl || endpoint.baseUrl,
			// OpenCode asks agents to identify themselves and send a stable session id;
			// the Go endpoint rejects requests without `x-opencode-session`.
			// A provider instance lives for one agent session, so one id per instance.
			defaultHeaders: { "User-Agent": `tiny-agent/${getVersion()}`, "x-opencode-session": randomUUID() },
		});
		this._modelPrefix = endpoint.modelPrefix;
	}

	private _stripPrefix(model: string): string {
		return model.startsWith(this._modelPrefix) ? model.slice(this._modelPrefix.length) : model;
	}

	override async chat(options: ChatOptions): Promise<ChatResponse> {
		return super.chat({ ...options, model: this._stripPrefix(options.model) });
	}

	override async *stream(options: ChatOptions): AsyncGenerator<StreamChunk, void, unknown> {
		yield* super.stream({ ...options, model: this._stripPrefix(options.model) });
	}

	override async getCapabilities(model: string): Promise<ModelCapabilities> {
		return super.getCapabilities(this._stripPrefix(model));
	}
}

/** OpenCode Go subscription: same API as OpenCode, own base URL, `opencode-go/` model prefix. */
export class OpenCodeGoProvider extends OpenCodeProvider {
	constructor(config: OpenCodeProviderConfig) {
		super(config, { baseUrl: OPENCODE_GO_BASE_URL, modelPrefix: "opencode-go/" });
	}
}

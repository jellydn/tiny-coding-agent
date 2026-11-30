import type { ModelCapabilities } from "./capabilities.js";
import { OllamaProvider } from "./ollama.js";
import type { ChatOptions, ChatResponse, LLMClient, StreamChunk } from "./types.js";

export interface OllamaCloudProviderConfig {
	apiKey: string;
	baseUrl?: string;
}

/**
 * Cloud model ids carry a `:cloud` or `-cloud` tag (the local Ollama daemon's
 * naming, also used for provider routing). ollama.com's API expects the bare
 * name, e.g. `gpt-oss:120b-cloud` -> `gpt-oss:120b`, `kimi-k3:cloud` -> `kimi-k3`.
 */
function toCloudModelName(model: string): string {
	return model.replace(/[:-]cloud$/, "");
}

export class OllamaCloudProvider implements LLMClient {
	private _delegate: OllamaProvider;

	constructor(config: OllamaCloudProviderConfig) {
		this._delegate = new OllamaProvider({
			apiKey: config.apiKey,
			baseUrl: config.baseUrl || "https://ollama.com",
		});
	}

	async chat(options: ChatOptions): Promise<ChatResponse> {
		return this._delegate.chat({ ...options, model: toCloudModelName(options.model) });
	}

	async *stream(options: ChatOptions): AsyncGenerator<StreamChunk, void, unknown> {
		yield* this._delegate.stream({ ...options, model: toCloudModelName(options.model) });
	}

	async getCapabilities(model: string): Promise<ModelCapabilities> {
		return this._delegate.getCapabilities(toCloudModelName(model));
	}
}

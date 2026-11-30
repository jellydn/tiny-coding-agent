import type { ModelCapabilities } from "./capabilities.js";
import { OpenAIProvider } from "./openai.js";
import type { ChatOptions, ChatResponse, StreamChunk } from "./types.js";

export interface CommandCodeProviderConfig {
	apiKey: string;
	baseUrl?: string;
}

export const COMMANDCODE_BASE_URL = "https://api.commandcode.ai/provider/v1";
const COMMANDCODE_PREFIX = /^commandcode\//;

/**
 * Command Code (commandcode.ai) Provider API: OpenAI-compatible chat/completions.
 * Picker ids carry a `commandcode/` routing prefix, stripped before each request
 * (Command Code's own ids, such as `deepseek/deepseek-v4.1-flash`, stay intact).
 */
export class CommandCodeProvider extends OpenAIProvider {
	constructor(config: CommandCodeProviderConfig) {
		super({ apiKey: config.apiKey, baseUrl: config.baseUrl || COMMANDCODE_BASE_URL });
	}

	override async chat(options: ChatOptions): Promise<ChatResponse> {
		return super.chat({ ...options, model: options.model.replace(COMMANDCODE_PREFIX, "") });
	}

	override async *stream(options: ChatOptions): AsyncGenerator<StreamChunk, void, unknown> {
		yield* super.stream({ ...options, model: options.model.replace(COMMANDCODE_PREFIX, "") });
	}

	override async getCapabilities(model: string): Promise<ModelCapabilities> {
		return super.getCapabilities(model.replace(COMMANDCODE_PREFIX, ""));
	}
}

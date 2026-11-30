import { getCachedOllamaModels } from "../providers/ollama-models.js";
import { GENERATED_PROVIDER_MODELS } from "./model-list.generated.js";

export interface ModelPickerItem {
	id: string;
	name: string;
	description: string;
	source?: "ollama-local" | "config";
}

export interface ProviderModels {
	openai: ModelPickerItem[];
	anthropic: ModelPickerItem[];
	ollama: ModelPickerItem[];
	ollamaCloud: ModelPickerItem[];
	openrouter: ModelPickerItem[];
	opencode: ModelPickerItem[];
	opencodeGo: ModelPickerItem[];
	zai: ModelPickerItem[];
	zaiCodingPlan: ModelPickerItem[];
	qwencloud: ModelPickerItem[];
	commandcode: ModelPickerItem[];
	clinepass: ModelPickerItem[];
}

export interface EnabledProviders {
	openai?: boolean;
	anthropic?: boolean;
	ollama?: boolean;
	ollamaCloud?: boolean;
	openrouter?: boolean;
	opencode?: boolean;
	opencodeGo?: boolean;
	zai?: boolean;
	zaiCodingPlan?: boolean;
	qwencloud?: boolean;
	commandcode?: boolean;
	clinepass?: boolean;
}

export const PROVIDER_NAMES: Record<string, string> = {
	openai: "OpenAI",
	anthropic: "Anthropic",
	ollama: "Ollama (Local)",
	ollamaCloud: "Ollama (Cloud)",
	openrouter: "OpenRouter",
	opencode: "OpenCode",
	opencodeGo: "OpenCode Go",
	zai: "Zai (Zhipu AI)",
	zaiCodingPlan: "Z.AI Coding Plan",
	qwencloud: "QwenCloud",
	commandcode: "Command Code",
	clinepass: "ClinePass",
};

const PROVIDER_MODELS: ProviderModels = {
	...GENERATED_PROVIDER_MODELS,
	// Shown when `ollama list` returns nothing; installed models replace these.
	ollama: [
		{ id: "gpt-oss:20b", name: "GPT-OSS 20B", description: "Local coding model" },
		{ id: "qwen3-coder", name: "Qwen3 Coder", description: "Local coding model" },
	],
};

export function getModelsForProviders(enabledProviders: EnabledProviders): ModelPickerItem[] {
	const seen = new Set<string>();
	const models: ModelPickerItem[] = [];

	function addModel(model: ModelPickerItem): void {
		if (!seen.has(model.id)) {
			seen.add(model.id);
			models.push(model);
		}
	}

	for (const [provider, enabled] of Object.entries(enabledProviders)) {
		if (!enabled) continue;

		if (provider === "ollama") {
			const localModels = getCachedOllamaModels();
			// Filter out :cloud and -cloud suffix models from local Ollama - they belong to ollamaCloud provider
			const localOnlyModels = localModels.filter((m) => !m.id.endsWith(":cloud") && !m.id.endsWith("-cloud"));
			const modelsToAdd = localOnlyModels.length > 0 ? localOnlyModels : PROVIDER_MODELS.ollama;
			for (const model of modelsToAdd) {
				addModel(model);
			}
		} else if (provider in PROVIDER_MODELS) {
			for (const model of PROVIDER_MODELS[provider as keyof ProviderModels]) {
				addModel(model);
			}
		}
	}

	return models;
}

export const DEFAULT_MODELS: ModelPickerItem[] = [...PROVIDER_MODELS.ollama];

/** Compute which providers are enabled from a raw config providers object. */
export function getEnabledProviders(providers: Record<string, unknown>): EnabledProviders {
	return {
		openai: !!providers.openai,
		anthropic: !!providers.anthropic,
		ollama: !!providers.ollama,
		ollamaCloud: !!providers.ollamaCloud,
		openrouter: !!providers.openrouter,
		opencode: !!providers.opencode,
		opencodeGo: !!providers.opencodeGo,
		zai: !!providers.zai,
		zaiCodingPlan: !!providers.zaiCodingPlan,
		qwencloud: !!providers.qwencloud,
		commandcode: !!providers.commandcode,
		clinepass: !!providers.clinepass,
	};
}

/**
 * Short display names for the CLI init output ("Provider: X").
 * Kept separate from PROVIDER_NAMES (which has longer descriptive names
 * like "Ollama (Local)" for the model picker UI).
 */
const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
	qwencloud: "QwenCloud",
	commandcode: "Command Code",
	clinepass: "ClinePass",
	opencodeGo: "OpenCode Go",
	opencode: "OpenCode",
	zaiCodingPlan: "Z.AI Coding Plan",
	openai: "OpenAI",
	anthropic: "Anthropic",
	ollamaCloud: "Ollama (Cloud)",
	ollama: "Ollama",
	zai: "Zai",
	openrouter: "OpenRouter",
};

/**
 * Priority order for display: newer / less common providers are checked
 * first so they appear as the "primary" provider when multiple are configured.
 */
const PROVIDER_DISPLAY_PRIORITY = Object.keys(PROVIDER_DISPLAY_NAMES) as readonly string[];

/** Return a human-readable display name for the first configured provider. */
export function getProviderDisplayName(providers: Record<string, unknown>): string {
	for (const key of PROVIDER_DISPLAY_PRIORITY) {
		if (providers[key]) {
			return PROVIDER_DISPLAY_NAMES[key] ?? key;
		}
	}
	return "Default";
}

import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outputFile = path.resolve(__dirname, "../src/ui/model-list.generated.ts");
const CATALOG_URL = "https://models.dev/api.json";

/** Newest paid models listed per provider. */
const MAX_LATEST = 8;
/** Specialized variants and moving aliases that are not general coding models. */
const EXCLUDED_IDS = /healthcare|legal|contributor|-latest$/;

interface CatalogModel {
	name: string;
	release_date?: string;
	tool_call?: boolean;
	status?: string;
	modalities?: { output?: string[] };
	limit?: { context?: number };
	cost?: { input?: number; output?: number };
	provider?: { npm?: string };
}

interface CatalogProvider {
	npm?: string;
	models: Record<string, CatalogModel>;
}

interface Source {
	/** Key in config.providers and in ProviderModels. */
	key: string;
	/** Provider id in the models.dev catalog. */
	catalog: string;
	/** Picker id: must route to `key` through detectProvider(). */
	toId: (id: string) => string;
	/** Pay-as-you-go platforms label zero-cost models "(Free)"; subscription plans do not. */
	markFree?: boolean;
	/** The gateway serves several APIs; our provider only speaks chat/completions. */
	chatCompletionsOnly?: boolean;
	/** Extra per-provider exclusions. */
	exclude?: RegExp;
	/** Paid models must match this (free models are always listed). */
	paidInclude?: RegExp;
	/** Curated subscription catalog: list every usable model, not only the newest. */
	listAll?: boolean;
}

const SOURCES: Source[] = [
	// Pro and Codex models are served only by the Responses API, which OpenAIProvider does not use.
	{ key: "openai", catalog: "openai", toId: (id) => id, exclude: /-pro$|codex/ },
	{ key: "anthropic", catalog: "anthropic", toId: (id) => id },
	{
		key: "ollamaCloud",
		catalog: "ollama-cloud",
		toId: (id) => (id.includes(":") ? `${id}-cloud` : `${id}:cloud`),
	},
	{
		key: "openrouter",
		catalog: "openrouter",
		toId: (id) => `openrouter/${id}`,
		markFree: true,
		// OpenRouter lists hundreds of models; show the newest from the major labs.
		paidInclude: /^(openai|anthropic|google|deepseek|moonshotai|z-ai|qwen|x-ai|mistralai|minimax)\//,
	},
	{
		key: "opencode",
		catalog: "opencode",
		toId: (id) => `opencode/${id}`,
		markFree: true,
		chatCompletionsOnly: true,
	},
	{
		key: "opencodeGo",
		catalog: "opencode-go",
		toId: (id) => `opencode-go/${id}`,
		markFree: true,
		chatCompletionsOnly: true,
	},
	{ key: "zai", catalog: "zai", toId: (id) => id, markFree: true },
	{ key: "zaiCodingPlan", catalog: "zai-coding-plan", toId: (id) => `zai-coding-plan/${id}` },
	{ key: "qwencloud", catalog: "alibaba-token-plan", toId: (id) => `qw/${id}` },
	// Claude models are served only on /messages, so keep chat/completions models.
	{
		key: "commandcode",
		catalog: "commandcode",
		toId: (id) => `commandcode/${id}`,
		markFree: true,
		chatCompletionsOnly: true,
	},
	// ClinePass catalog ids already carry the `cline-pass/` prefix.
	{ key: "clinepass", catalog: "cline-pass", toId: (id) => id, listAll: true },
];

function isUsable(id: string, model: CatalogModel, provider: CatalogProvider, source: Source): boolean {
	if (model.status === "deprecated" || !model.tool_call) return false;
	if (!model.modalities?.output?.includes("text")) return false;
	if (EXCLUDED_IDS.test(id) || source.exclude?.test(id)) return false;
	if (source.chatCompletionsOnly) {
		const npm = model.provider?.npm ?? provider.npm;
		if (npm !== "@ai-sdk/openai-compatible") return false;
	}
	return true;
}

/** Catalog name without a trailing "free" marker (added back uniformly) or an id-style path. */
function displayName(model: CatalogModel): string {
	const name = model.name.split("/").pop() ?? model.name;
	return name.replace(/\s*\(?free\)?$/i, "");
}

function describe(model: CatalogModel): string {
	const parts: string[] = [];
	if (model.release_date) {
		const date = new Date(`${model.release_date}T00:00:00Z`);
		parts.push(date.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }));
	}
	const context = model.limit?.context;
	if (context) {
		const size = context >= 1_000_000 ? `${Math.round(context / 100_000) / 10}M` : `${Math.round(context / 1000)}K`;
		parts.push(`${size} context`);
	}
	return parts.join(" · ");
}

function pick(provider: CatalogProvider, source: Source) {
	const usable = Object.entries(provider.models)
		.filter(([id, model]) => isUsable(id, model, provider, source))
		.sort(([, a], [, b]) => (b.release_date ?? "").localeCompare(a.release_date ?? ""));

	const isFree = (model: CatalogModel) => source.markFree && model.cost?.input === 0 && model.cost?.output === 0;
	const free = usable.filter(([, model]) => isFree(model));
	const latest = usable
		.filter(([id, model]) => !isFree(model) && (source.paidInclude?.test(id) ?? true))
		.slice(0, source.listAll ? undefined : MAX_LATEST);

	return [
		...free.map(([id, model]) => ({
			id: source.toId(id),
			name: `${displayName(model)} (Free)`,
			description: describe(model),
		})),
		...latest.map(([id, model]) => ({ id: source.toId(id), name: displayName(model), description: describe(model) })),
	];
}

async function generate() {
	const response = await fetch(CATALOG_URL);
	if (!response.ok) throw new Error(`Failed to fetch ${CATALOG_URL}: HTTP ${response.status}`);
	const catalog = (await response.json()) as Record<string, CatalogProvider>;

	const lists: Record<string, ReturnType<typeof pick>> = {};
	for (const source of SOURCES) {
		const provider = catalog[source.catalog];
		if (!provider) throw new Error(`Provider "${source.catalog}" not found in ${CATALOG_URL}`);
		lists[source.key] = pick(provider, source);
		console.log(`${source.key}: ${lists[source.key]?.length ?? 0} models`);
	}

	const output = `// Auto-generated by scripts/generate-model-list.ts from ${CATALOG_URL}
// DO NOT EDIT - run "bun run generate:models" to regenerate

import type { ProviderModels } from "./model-data.js";

export const GENERATED_PROVIDER_MODELS: Omit<ProviderModels, "ollama"> = ${JSON.stringify(lists, null, "\t")};
`;

	await fs.writeFile(outputFile, output);
	execFileSync("bunx", ["biome", "format", "--write", outputFile], { stdio: "ignore" });
	console.log(`Generated ${outputFile}`);
}

generate().catch((err) => {
	console.error(err);
	process.exit(1);
});

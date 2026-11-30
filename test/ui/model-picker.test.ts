import { describe, expect, it } from "bun:test";
import { detectProvider, type ProviderType } from "../../src/providers/model-registry.js";
import { getModelsForProviders } from "../../src/ui/components/ModelPicker.js";
import { PROVIDER_NAMES } from "../../src/ui/model-data.js";

describe("getModelsForProviders", () => {
	it("should list models for every provider and route each one back to it", () => {
		const providers = Object.keys(PROVIDER_NAMES) as ProviderType[];
		expect(providers).toContain("opencodeGo");
		expect(providers).toContain("zaiCodingPlan");

		for (const provider of providers) {
			const ids = getModelsForProviders({ [provider]: true }).map((m) => m.id);
			expect(ids.length).toBeGreaterThan(0);
			for (const id of ids) {
				expect({ id, provider: detectProvider(id) }).toEqual({ id, provider });
			}
		}
	});

	it("should return empty array when no providers enabled", () => {
		const models = getModelsForProviders({});
		expect(models).toHaveLength(0);
	});

	it("should return empty array when all providers disabled", () => {
		const models = getModelsForProviders({
			openai: false,
			anthropic: false,
			ollama: false,
			ollamaCloud: false,
			openrouter: false,
			opencode: false,
			zai: false,
			qwencloud: false,
			clinepass: false,
		});
		expect(models).toHaveLength(0);
	});
});

import * as fs from "node:fs/promises";
import { z } from "zod";
import type { Memory, MemoryCategory, MemoryStoreOptions } from "./memory-eviction.js";
import {
	countMemoryTokens,
	evictOldest,
	generateMemoryId,
	getCategoryMultiplier,
	shouldEvict,
} from "./memory-eviction.js";
import { signalHandlerManager } from "./signal-handler-manager.js";

export type { ContextStats, Memory, MemoryCategory, MemoryStoreOptions } from "./memory-eviction.js";

const SAVE_DEBOUNCE_MS = 100;

const isoDate = z.string().refine((s) => !Number.isNaN(Date.parse(s)));
/** One memory as the file stores it; an entry that does not match is skipped on load. */
const StoredMemorySchema = z.object({
	id: z.string(),
	content: z.string(),
	category: z.enum(["user", "project", "codebase"]),
	createdAt: isoDate,
	lastAccessedAt: isoDate.optional(),
	accessCount: z.number().int().nonnegative().optional(),
});
const StoredFileSchema = z.object({ memories: z.array(z.unknown()) });

const parseJson = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
};

export class MemoryStore {
	private _memories: Map<string, Memory> = new Map();
	private _sortedIds: string[] = []; // Sorted by lastAccessedAt descending
	private _filePath?: string;
	private _maxMemories: number;
	private _maxMemoryTokens?: number;
	private _saveTimeout?: NodeJS.Timeout;
	private _initPromise?: Promise<void>;

	get signalHandlersRegistered(): boolean {
		return signalHandlerManager.registeredStores.has(this);
	}

	constructor(options: MemoryStoreOptions = {}) {
		this._filePath = options.filePath;
		this._maxMemories = Math.max(1, options.maxMemories ?? 100);
		this._maxMemoryTokens = options.maxMemoryTokens;

		// _load handles every failure itself (a missing, unreadable, or corrupt file), so it never rejects.
		if (this._filePath) this._initPromise = this._load(this._filePath);
	}

	async init(): Promise<void> {
		await this._initPromise;
	}

	add(content: string, category: MemoryCategory = "user"): Memory {
		const now = new Date().toISOString();
		const memory: Memory = {
			id: generateMemoryId(),
			content,
			category,
			createdAt: now,
			lastAccessedAt: now,
			accessCount: 0,
		};

		this._memories.set(memory.id, memory);
		this._sortedIds.unshift(memory.id);
		this._evictIfNeeded();
		this._scheduleSave();

		return memory;
	}

	get(id: string): Memory | undefined {
		const memory = this._memories.get(id);
		if (memory) this._touch(memory);
		return memory;
	}

	/** Marks a memory as accessed now: the newest, so it moves to the front of the recency order, and is saved. */
	private _touch(memory: Memory): void {
		memory.lastAccessedAt = new Date().toISOString();
		memory.accessCount++;
		// Every held memory is in the recency order.
		this._sortedIds.splice(this._sortedIds.indexOf(memory.id), 1);
		this._sortedIds.unshift(memory.id);
		this._scheduleSave();
	}

	list(): Memory[] {
		// Every mutation updates _memories and _sortedIds together, so each id has its memory.
		return this._sortedIds.map((id) => this._memories.get(id) as Memory);
	}

	touchAll(): void {
		const now = new Date().toISOString();
		for (const memory of this._memories.values()) {
			memory.lastAccessedAt = now;
			memory.accessCount++;
		}
		this._sortedIds = Array.from(this._memories.keys());
		this._scheduleSave();
	}

	listByCategory(category: MemoryCategory): Memory[] {
		return this.list().filter((m) => m.category === category);
	}

	remove(id: string): boolean {
		if (!this._memories.delete(id)) return false;
		this._sortedIds.splice(this._sortedIds.indexOf(id), 1);
		this._scheduleSave();
		return true;
	}

	clear(): void {
		this._memories.clear();
		this._sortedIds = [];
		this._scheduleSave();
	}

	count(): number {
		return this._memories.size;
	}

	findRelevant(query: string, maxResults: number = 5): Memory[] {
		const queryWords = query.toLowerCase().split(/\s+/);
		const scored: Array<{ memory: Memory; score: number }> = [];

		for (const memory of this._memories.values()) {
			const content = memory.content.toLowerCase();
			const category = memory.category;

			// Calculate base score from word matches
			let score = 0;
			for (const word of queryWords) {
				if (content.includes(word)) {
					score += 10;
				}
			}

			// Apply category multiplier
			score *= getCategoryMultiplier(category);

			// Add frequency bonus
			score += Math.log(memory.accessCount + 1) * 2;

			if (score > 0) {
				scored.push({ memory, score });
			}
		}

		scored.sort((a, b) => b.score - a.score);

		return scored.slice(0, maxResults).map((s) => {
			this._touch(s.memory);
			return s.memory;
		});
	}

	toContextString(): string {
		const memories = this.list();
		if (memories.length === 0) {
			return "";
		}

		const lines: string[] = ["## Relevant Memories"];
		for (const memory of memories) {
			lines.push(`- [${memory.category}] ${memory.content}`);
		}
		return lines.join("\n");
	}

	countTokens(): number {
		return countMemoryTokens(this._memories);
	}

	async flush(): Promise<void> {
		clearTimeout(this._saveTimeout);
		this._saveTimeout = undefined;
		await this._save();
	}

	async close(): Promise<void> {
		this.removeSignalHandlers();
		await this.flush();
	}

	registerSignalHandlers(): void {
		if (typeof process === "undefined") return;
		signalHandlerManager.register(this);
	}

	removeSignalHandlers(): void {
		signalHandlerManager.unregister(this);
	}

	private _scheduleSave(): void {
		if (this._saveTimeout) return;
		this._saveTimeout = setTimeout(() => {
			this._saveTimeout = undefined;
			void this._save();
		}, SAVE_DEBOUNCE_MS);
	}

	private async _load(filePath: string): Promise<void> {
		let text: string;
		try {
			text = await fs.readFile(filePath, "utf-8");
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
			// A file the store cannot read must not be replaced by the next save.
			console.warn(`[MemoryStore] Cannot read ${filePath}: ${err}. Memories of this session will not be saved.`);
			this._filePath = undefined;
			return;
		}

		const file = StoredFileSchema.safeParse(parseJson(text));
		const entries = file.success ? file.data.memories : [];
		const now = new Date().toISOString();
		// Of two memories with one id, the more recently accessed one is kept (decision by Dung Huynh Duc, 2026-12-05).
		// Keyed by id, with the time as the file stores it, so the newest copy wins even among future times.
		const fromFile = new Map<string, { stored: number; memory: Memory }>();
		let adjusted = false;
		for (const entry of entries) {
			const parsed = StoredMemorySchema.safeParse(entry);
			if (!parsed.success) continue;
			const m = parsed.data;
			const stored = m.lastAccessedAt ?? m.createdAt;
			const kept = fromFile.get(m.id);
			if (kept && Date.parse(stored) <= kept.stored) continue;
			// A time after now is now, so the newest-first order and LRU eviction stay one rule
			// (decision by Dung Huynh Duc, 2026-12-09); createdAt stays as the file has it.
			const future = Date.parse(stored) > Date.parse(now);
			adjusted ||= future;
			const lastAccessedAt = future ? now : stored;
			fromFile.set(m.id, {
				stored: Date.parse(stored),
				memory: { ...m, lastAccessedAt, accessCount: m.accessCount ?? 0 },
			});
		}
		// Skipped entries and dropped duplicates are kept in a backup, never lost. Counted on the file alone,
		// so a memory added before the load finished cannot hide one.
		const dropped = !file.success || fromFile.size < entries.length;
		for (const { memory } of fromFile.values()) this._memories.set(memory.id, memory);
		this._sortedIds = [...this._memories.values()]
			.sort((a, b) => Date.parse(b.lastAccessedAt) - Date.parse(a.lastAccessedAt))
			.map((m) => m.id);
		// A file saved under larger limits is trimmed to these, oldest first.
		const held = this._memories.size;
		this._evictIfNeeded();

		if (dropped) await this._moveAside(filePath);
		// The file must hold what the store holds within the save delay: a trim or a time set to now changed it.
		else if (adjusted || this._memories.size < held) this._scheduleSave();
	}

	/**
	 * Keeps a file the store could not fully read: renames it to
	 * `<file>.corrupt-<time>`, and saves what it did read to a new file.
	 */
	private async _moveAside(filePath: string): Promise<void> {
		const backup = `${filePath}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
		try {
			await fs.rename(filePath, backup);
			console.warn(`[MemoryStore] ${filePath} has entries the store cannot read. It was moved to ${backup}.`);
			this._scheduleSave();
		} catch (err) {
			console.warn(`[MemoryStore] Cannot move ${filePath} aside: ${err}. Memories of this session will not be saved.`);
			this._filePath = undefined;
		}
	}

	private async _save(): Promise<void> {
		if (!this._filePath) {
			return;
		}

		try {
			const memoriesData = Array.from(this._memories.values()).map((m) => ({
				id: m.id,
				content: m.content,
				category: m.category,
				createdAt: m.createdAt,
				lastAccessedAt: m.lastAccessedAt,
				accessCount: m.accessCount,
			}));

			const data = {
				version: 1,
				updatedAt: new Date().toISOString(),
				memories: memoriesData,
			};
			await fs.writeFile(this._filePath, JSON.stringify(data, null, 2), "utf-8");
		} catch (err) {
			console.error(`[MemoryStore] Failed to save memories to ${this._filePath}: ${err}`);
		}
	}

	private _evictIfNeeded(): void {
		while (this._memories.size > 1) {
			const tokenCount = countMemoryTokens(this._memories);

			if (!shouldEvict(this._memories.size, this._maxMemories, tokenCount, this._maxMemoryTokens)) {
				break;
			}

			evictOldest(this._memories, this._sortedIds);
		}
	}
}

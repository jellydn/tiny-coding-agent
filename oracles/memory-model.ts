/**
 * The model and history grammar for `memory.oracle.ts`, kept in a test-free
 * module. The model is an LRU cache over plain records with logical access
 * times; it never imports production.
 */
import fc from "fast-check";

export const WORDS = ["alpha", "beta", "gamma"] as const;
export const CATEGORIES = ["user", "project", "codebase"] as const;
type Word = (typeof WORDS)[number];
type Category = (typeof CATEGORIES)[number];

export type Op =
	| { readonly k: "add"; readonly word: Word; readonly category: Category; readonly pad: number }
	| { readonly k: "get"; readonly pick: number }
	| { readonly k: "find"; readonly word: Word }
	| { readonly k: "remove"; readonly pick: number }
	| { readonly k: "touchAll" }
	| { readonly k: "clear" };

export interface FileMemory {
	readonly word: Word;
	readonly category: Category;
	/** Seconds before the clock's start; equal ages tie; a negative age is a time in the future. */
	readonly age: number;
	readonly count: number;
	readonly pad: number;
}

/** The clock's start; logical time 0. */
export const BASE = Date.UTC(2026, 0, 1);

/** Entries the store cannot read; loading skips each one (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05). */
export const BAD_ENTRIES: ReadonlyArray<unknown> = [
	null,
	"a string",
	{ id: "bad", category: "user", createdAt: "2026-01-01T00:00:00.000Z" },
	{ id: "bad", content: "bad entry", category: "user", createdAt: "not a date" },
	{ id: "bad", content: "bad entry", category: "secret", createdAt: "2026-01-01T00:00:00.000Z" },
];

/**
 * How the memory file is damaged before the store opens it: bytes cut off
 * the end, an entry the store cannot read, a second (older) memory with the
 * id of a file memory, or a folder where the file should be.
 */
export type Damage =
	| { readonly kind: "none" }
	| { readonly kind: "truncate"; readonly cut: number }
	| { readonly kind: "badEntry"; readonly entry: number; readonly at: number }
	| { readonly kind: "duplicate"; readonly of: number; readonly before: boolean }
	| { readonly kind: "folder" }
	/** The file exists but may only be written (mode 200): the store cannot read it, and must not replace it. */
	| { readonly kind: "locked" };

export interface History {
	readonly max: number;
	/** 0 means no token limit. */
	readonly tokens: number;
	readonly file: ReadonlyArray<FileMemory>;
	readonly ops: ReadonlyArray<Op>;
	/** After the calls: no reload, a reload after close(), or a reload once the debounced save ran without close(). */
	readonly reload: Reload;
	readonly damage: Damage;
	/** The first store is opened with `autoLoad: false`, an option a caller once could pass; it must still load the file. */
	readonly autoLoadOff: boolean;
	/** An add called right after the store is made, before its load finishes. */
	readonly early: { readonly word: Word; readonly category: Category; readonly pad: number } | null;
	/** The first file memory has the empty string as its id, which the file format allows. */
	readonly blankId: boolean;
}

export type Reload = "none" | "close" | "wait";

const word = fc.constantFrom(...WORDS);
const category = fc.constantFrom(...CATEGORIES);
const pad = fc.nat({ max: 6 });

const op: fc.Arbitrary<Op> = fc.oneof(
	{ weight: 5, arbitrary: fc.record({ k: fc.constant("add" as const), word, category, pad }) },
	{ weight: 3, arbitrary: fc.record({ k: fc.constant("get" as const), pick: fc.nat({ max: 11 }) }) },
	{ weight: 2, arbitrary: fc.record({ k: fc.constant("find" as const), word }) },
	{ weight: 1, arbitrary: fc.record({ k: fc.constant("remove" as const), pick: fc.nat({ max: 11 }) }) },
	{ weight: 1, arbitrary: fc.record({ k: fc.constant("touchAll" as const) }) },
	{ weight: 1, arbitrary: fc.record({ k: fc.constant("clear" as const) }) }
);

export const historyArb: fc.Arbitrary<History> = fc.record({
	max: fc.integer({ min: 1, max: 4 }),
	tokens: fc.constantFrom(0, 0, 0, 4, 8, 12, 20),
	file: fc.array(fc.record({ word, category, age: fc.integer({ min: -2, max: 3 }), count: fc.nat({ max: 3 }), pad }), {
		maxLength: 5,
	}),
	ops: fc.array(op, { maxLength: 10 }),
	reload: fc.constantFrom<Reload>("none", "close", "wait"),
	damage: fc.oneof(
		{ weight: 6, arbitrary: fc.record({ kind: fc.constant("none" as const) }) },
		{
			weight: 1,
			arbitrary: fc.record({ kind: fc.constant("truncate" as const), cut: fc.integer({ min: 1, max: 20 }) }),
		},
		{
			weight: 2,
			arbitrary: fc.record({
				kind: fc.constant("badEntry" as const),
				entry: fc.nat({ max: BAD_ENTRIES.length - 1 }),
				at: fc.nat({ max: 5 }),
			}),
		},
		{
			weight: 1,
			arbitrary: fc.record({ kind: fc.constant("duplicate" as const), of: fc.nat({ max: 4 }), before: fc.boolean() }),
		},
		{ weight: 1, arbitrary: fc.record({ kind: fc.constant("folder" as const) }) },
		{ weight: 1, arbitrary: fc.record({ kind: fc.constant("locked" as const) }) }
	),
	autoLoadOff: fc.constantFrom(false, false, false, false, false, true),
	early: fc.option(fc.record({ word, category, pad }), { freq: 4 }),
	blankId: fc.constantFrom(false, false, false, true),
});

// ---------------------------------------------------------------------------
// Plan

/** A step the driver runs and the model predicts. `at` is the logical time of the call, in ms after the start. */
export type Action =
	| { readonly k: "load" }
	| { readonly k: "add"; readonly content: string; readonly category: Category; readonly at: number }
	| { readonly k: "get" | "remove"; readonly content: string; readonly at: number }
	| { readonly k: "find"; readonly word: Word; readonly at: number }
	| { readonly k: "touchAll" | "clear"; readonly at: number };

export interface PlannedFileMemory {
	readonly id: string;
	readonly content: string;
	readonly category: Category;
	/** Logical time, in ms after the start (negative: before it). */
	readonly t: number;
	readonly count: number;
}

export interface Plan {
	readonly max: number;
	readonly tokens: number | undefined;
	readonly file: ReadonlyArray<PlannedFileMemory>;
	/** `load` comes first, or second after an add called before the load finishes. */
	readonly actions: ReadonlyArray<Action>;
	readonly reload: Reload;
	/** A duplicate names a file memory by index; with no file memories there is none. */
	readonly damage: Damage;
	readonly autoLoadOff: boolean;
}

/** Contents are unique: each carries its serial number. get and remove name one by content. */
export function resolve(history: History): Plan {
	const contents: string[] = [];
	const name = (w: Word, p: number) => {
		const c = `${w}${contents.length}${"~".repeat(p)}`;
		contents.push(c);
		return c;
	};
	const file = history.file.map((m, i) => ({
		id: i === 0 && history.blankId ? "" : `file${i}`,
		content: name(m.word, m.pad),
		category: m.category,
		t: 0 - 1000 * m.age, // not -0 for age 0
		count: m.count,
	}));
	// The early add runs at the start, as the load does; get and remove pick it like any other memory.
	const actions: Action[] = [];
	const { early } = history;
	if (early) actions.push({ k: "add", content: name(early.word, early.pad), category: early.category, at: 0 });
	actions.push({ k: "load" });
	for (const o of history.ops) {
		const at = actions.length;
		if (o.k === "add") actions.push({ k: "add", content: name(o.word, o.pad), category: o.category, at });
		else if (o.k === "get" || o.k === "remove") {
			const content = contents[o.pick % Math.max(1, contents.length)];
			if (content !== undefined) actions.push({ k: o.k, content, at });
		} else if (o.k === "find") actions.push({ k: "find", word: o.word, at });
		else actions.push({ k: o.k, at });
	}
	const d = history.damage;
	const damage: Damage =
		d.kind !== "duplicate" ? d : file.length === 0 ? { kind: "none" } : { ...d, of: d.of % file.length };
	return {
		max: history.max,
		tokens: history.tokens || undefined,
		file,
		actions,
		reload: history.reload,
		damage,
		autoLoadOff: history.autoLoadOff,
	};
}

/** The memory file the store opens, damage included. A duplicate is 500 ms older than the memory it copies. */
export function fileText(plan: Plan): string {
	const iso = (t: number) => new Date(BASE + t).toISOString();
	const entry = (id: string, content: string, category: Category, t: number, count: number) => ({
		id,
		content,
		category,
		createdAt: iso(t),
		lastAccessedAt: iso(t),
		accessCount: count,
	});
	const memories: unknown[] = plan.file.map((m) => entry(m.id, m.content, m.category, m.t, m.count));
	const d = plan.damage;
	if (d.kind === "badEntry") memories.splice(d.at % (memories.length + 1), 0, BAD_ENTRIES[d.entry]);
	if (d.kind === "duplicate") {
		const m = plan.file[d.of] as PlannedFileMemory;
		memories.splice(d.before ? d.of : d.of + 1, 0, entry(m.id, `${m.content}-old`, m.category, m.t - 500, 0));
	}
	const text = JSON.stringify({ version: 1, memories });
	return d.kind === "truncate" ? text.slice(0, -d.cut) : text;
}

/** A path the store cannot read: it loads nothing, saves nothing, and leaves the path as it was. */
export const cannotRead = (plan: Plan) => plan.damage.kind === "folder" || plan.damage.kind === "locked";

/** A file the store cannot fully load, which it must keep as a backup (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05). */
export const damaged = (plan: Plan) =>
	plan.damage.kind === "truncate" || plan.damage.kind === "badEntry" || plan.damage.kind === "duplicate";

// ---------------------------------------------------------------------------
// The model

export interface ModelMemory {
	readonly content: string;
	readonly category: Category;
	readonly t: number;
	readonly count: number;
	/** createdAt, as logical time: when it was added, or its time in the loaded file. */
	readonly created: number;
}
export type State = ReadonlyArray<ModelMemory>;
/** What a call returns, as the driver records it. */
export type Ret = null | boolean | string[] | { content: string; count: number };
export interface Outcome {
	readonly state: State;
	readonly ret: Ret;
}

/** A memory's size in the store's own token unit (src/core/tokens.ts: a token is four characters, rounded up). */
const tokensOf = (m: ModelMemory) => Math.ceil(m.content.length / 4) + Math.ceil(m.category.length / 4);

const key = (s: State) => JSON.stringify([...s].map((m) => [m.content, m.t, m.count]).sort());

/**
 * LRU eviction (ADR-008): while more than one memory is held and a limit is
 * passed, a least recently accessed memory goes. When several tie, any of
 * them may go, so every outcome is returned. One memory is always kept, even
 * over the token limit (decision by Dung Huynh Duc (GitHub jellydn),
 * 2026-12-05).
 */
export function evict(state: State, plan: Plan): State[] {
	const over = (s: State) =>
		s.length > 1 &&
		(s.length > plan.max || (plan.tokens !== undefined && s.reduce((n, m) => n + tokensOf(m), 0) > plan.tokens));
	if (!over(state)) return [state];
	const oldest = Math.min(...state.map((m) => m.t));
	const out = new Map<string, State>();
	for (const victim of state.filter((m) => m.t === oldest)) {
		for (const s of evict(
			state.filter((m) => m !== victim),
			plan
		))
			out.set(key(s), s);
	}
	return [...out.values()];
}

const touch = (m: ModelMemory, at: number): ModelMemory => ({ ...m, t: at, count: m.count + 1 });

/** Every outcome the contract allows for one action from one state. */
export function step(state: State, action: Action, plan: Plan): Outcome[] {
	const only = (s: State, ret: Ret): Outcome[] => [{ state: s, ret }];
	switch (action.k) {
		case "load": {
			// Loading trims to the limits, as an add would (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05).
			// A cut-off file loads nothing; a folder cannot be read. Bad entries and older duplicates are skipped.
			// Memories added before the load finished stay. The load runs at time 0, so a file memory accessed
			// later is accessed now: the order and LRU laws stay one (decision by Dung Huynh Duc (GitHub jellydn),
			// 2026-12-09); its createdAt stays as the file has it.
			const unreadable = plan.damage.kind === "truncate" || cannotRead(plan);
			const loaded = (unreadable ? [] : plan.file).map(({ content, category, t, count }) => ({
				content,
				category,
				t: Math.min(t, 0),
				count,
				created: t,
			}));
			return evict([...state, ...loaded], plan).map((s) => ({ state: s, ret: null }));
		}
		case "add": {
			const added = [
				...state,
				{ content: action.content, category: action.category, t: action.at, count: 0, created: action.at },
			];
			return evict(added, plan).map((s) => ({ state: s, ret: { content: action.content, count: 0 } }));
		}
		case "get": {
			const m = state.find((x) => x.content === action.content);
			if (!m) return only(state, null);
			const next = touch(m, action.at);
			return only(
				state.map((x) => (x === m ? next : x)),
				{ content: m.content, count: next.count }
			);
		}
		case "find": {
			// With maxResults above the store size, every memory with a positive score returns: one that holds the
			// word (10 points times its category weight) or that was accessed before (log(count + 1) * 2), ADR-008.
			const hit = (x: ModelMemory) => x.content.toLowerCase().includes(action.word) || x.count > 0;
			return only(
				state.map((x) => (hit(x) ? touch(x, action.at) : x)),
				state
					.filter(hit)
					.map((x) => x.content)
					.sort()
			);
		}
		case "remove": {
			const present = state.some((x) => x.content === action.content);
			return only(
				state.filter((x) => x.content !== action.content),
				present
			);
		}
		case "touchAll":
			return only(
				state.map((x) => touch(x, action.at)),
				null
			);
		case "clear":
			return only([], null);
	}
}

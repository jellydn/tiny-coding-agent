/**
 * This oracle owns `MemoryStore`'s promise to be an LRU cache: which
 * memories it keeps, the order `list()` returns them in, their access
 * stats, and a save and load that keeps all three. It owns the store's
 * public methods in `src/core/memory.ts` and the eviction in
 * `src/core/memory-eviction.ts`.
 *
 * ```ts
 * store.add(c)          // → afterwards at most maxMemories; the least recently accessed went first
 * store.get(id); store.list()[0]   // → that memory
 * store.findRelevant(q, 50)        // → every memory with q or with accessCount > 0; each one now newest, count + 1
 * new MemoryStore({ filePath, maxMemories: 2 })  // → at most 2 memories, the newest of the file
 * await store.close(); new MemoryStore({ filePath }).list() // → the same memories, stats, createdAt, and order
 * store.add(c); /* 100 ms, no close() *\/ new MemoryStore({ filePath }).list() // → includes c
 * new MemoryStore({ filePath /* cut off, or a bad entry *\/ })  // → loads the good entries; the file is kept as memories.json.corrupt-<time>
 * ```
 *
 * Why does reading a memory protect it? The store promises LRU eviction, so
 * with room for two, `add a; get(a); add b; findRelevant("a"); add c` must
 * keep a and c: a was used after b. A store that orders memories by when
 * they were added, or that moves a read memory only one place forward,
 * drops a instead, the memory the user just relied on.
 *
 * Two parts decide the answer. The recency order: each memory's
 * `lastAccessedAt`, set by `add`, `get`, every `findRelevant` hit, and
 * `touchAll`. The limits: `maxMemories` and `maxMemoryTokens`, checked after
 * `add` and after a load.
 *
 * Laws. Same memories as LRU: for every sequence of calls, after each call
 * the store holds what an LRU cache holds: at most `maxMemories`, and within
 * `maxMemoryTokens` unless one memory is left, evicting the least recently
 * accessed first (ADR-008: "Automatic LRU eviction at `maxMemories`",
 * "Token usage bounded"; decision by Dung Huynh Duc (GitHub jellydn),
 * 2026-12-05: loading a file trims it to the limits; decision by Dung Huynh
 * Duc (GitHub jellydn), 2026-12-05: a single memory over the token limit is
 * kept). Recency order: `list()` is sorted by `lastAccessedAt`, newest first
 * (memory.ts: "Sorted by lastAccessedAt descending"; test "should return
 * memories sorted by last accessed time"). Access stats: `get` and each
 * memory `findRelevant` returns gets `accessCount + 1` and the current time;
 * `add` starts at 0 (test "should update access stats when retrieving";
 * ADR-008's frequency boost). Round trip: a store loaded from the saved file
 * has the same `list()` and `createdAt`s, after close() or 100 ms after the
 * last change without it (ADR-008: persistent memories last "Until
 * evicted"; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: every
 * change reaches the file within the 100 ms save delay; decision by Dung
 * Huynh Duc (GitHub jellydn), 2026-12-05: the round trip keeps createdAt),
 * and a file the store could not fully load is kept byte for byte beside it
 * (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: move it aside,
 * skip bad entries, keep the newest of two memories with one id). A file
 * memory whose `lastAccessedAt` is after the load is loaded as accessed at
 * the load, so the order and the LRU laws stay one (decision by Dung Huynh
 * Duc (GitHub jellydn), 2026-12-09).
 * No error: no valid call throws, whatever the file holds. When several memories tie for least
 * recent, as after `touchAll`, any of them may be evicted, and tied
 * memories may come in any order.
 *
 * How the oracle knows. Histories are a file of up to five memories (with
 * ages that can tie or lie in the future, and an id that can be empty), an
 * add that can run before the load finishes, sometimes damaged: cut off, with an entry the store
 * cannot read, with an older copy of a memory's id, write-only (mode 200),
 * or a folder instead, `maxMemories` 1 to 4, an optional token limit, up to
 * ten calls, and sometimes a reload: after close(), or once the debounced
 * save comes due on the controlled clock without close(). A controlled clock ticks one
 * millisecond before each call, so every `lastAccessedAt` is exact. The
 * model in `memory-model.ts` steps an array of records and returns every
 * outcome the contract allows; the check matches each observed `list()` to
 * one of them by its memories and follows that branch. The driver records
 * each call's return, `list()` after each call, and at the end each backup's
 * name and text and the text of a file the store could not read.
 *
 * Limits. The ranking of `findRelevant` (scores, category weights, which
 * memories a small `maxResults` cuts) is not checked: calls pass a
 * `maxResults` above the store's size. A token is the store's own unit,
 * four characters rounded up (src/core/tokens.ts). Not part of these laws
 * for now (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06): `listByCategory`, `count`,
 * `toContextString`, and `countTokens`; signal handlers; whether a save
 * timer can still write after `close()`; console warnings; the file's
 * `version` and `updatedAt` fields; entries without `lastAccessedAt` or
 * `accessCount` (they are never generated); and which of two entries with
 * one id and the same `lastAccessedAt` is kept (duplicates are always
 * older). The `autoLoad` option is gone; a caller that still passes
 * `autoLoad: false` gets a store that loads its file (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06).
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { differs, type Observation, oracleProperty, pass, useOracleClock, violation } from "@tanstack/oracles";
import { vi } from "vitest";
import { MemoryStore } from "../src/core/memory.js";
import {
	type Action,
	BASE,
	cannotRead,
	damaged,
	fileText,
	type History,
	historyArb,
	type ModelMemory,
	type Outcome,
	type Plan,
	resolve,
	type State,
	step,
} from "./memory-model.js";

/** One memory as `list()` shows it: content, category, logical access time, access count. */
type Row = [string, string, number, number];
/** A reloaded memory: a Row plus its createdAt, as logical time. */
type ReloadRow = [string, string, number, number, number];

/** The save delay the round-trip law allows (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05). */
const SAVE_DELAY_MS = 100;
/** Wall time a fired save's write may take on a slow disk. */
const WRITE_BOUND_MS = 2000;
/**
 * What is left after the store closed: each backup's name and text, whether
 * the path is still a folder, and the text of a file the store could not read.
 */
interface Kept {
	backups: Array<{ name: string; text: string }>;
	folder: boolean;
	locked: string | null;
}
/** The backup name for a file moved aside while the clock reads BASE: `<file>.corrupt-<time>`. */
const BACKUP = `memories.json.corrupt-${new Date(BASE).toISOString().replace(/[:.]/g, "-")}`;
interface StepView {
	ret: unknown;
	list: Row[];
}

const rows = (store: MemoryStore): Row[] =>
	store.list().map((m) => [m.content, m.category, Date.parse(m.lastAccessedAt) - BASE, m.accessCount]);
const reloadRows = (store: MemoryStore): ReloadRow[] =>
	store
		.list()
		.map((m) => [
			m.content,
			m.category,
			Date.parse(m.lastAccessedAt) - BASE,
			m.accessCount,
			Date.parse(m.createdAt) - BASE,
		]);

const readOrNull = (filePath: string) => {
	try {
		return readFileSync(filePath, "utf-8");
	} catch {
		return null;
	}
};
const parses = (text: string) => {
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
};

/**
 * Lets the store's debounced save come due on the controlled clock, then
 * waits for its write. The load runs on real file I/O while the clock stands
 * still, so the wait starts once it is done: its own change (moving a
 * corrupt file aside) must be saved within the delay too. When no save timer
 * was pending, or one is still pending after the delay, no save came due and
 * the file cannot change. A save that fired writes on real file I/O, so its
 * write is awaited on the wall clock, with a bound.
 */
async function savedByDebounce(store: MemoryStore, filePath: string, writes: boolean): Promise<void> {
	await store.init();
	const before = readOrNull(filePath);
	const pending = vi.getTimerCount();
	await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
	// A path the store cannot read is never written; the kept observation checks that it was left alone.
	if (!writes || pending === 0 || vi.getTimerCount() > 0) return;
	const deadline = performance.now() + WRITE_BOUND_MS;
	while (performance.now() < deadline) {
		const now = readOrNull(filePath);
		if (now !== null && now !== before && parses(now)) return;
		await new Promise((resolve) => setImmediate(resolve));
	}
}

/**
 * The driver: the real store, a file under the OS temp folder, the
 * controlled clock. A throw is recorded as an observation, never swallowed.
 */
async function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), "memory-oracle-"));
	const filePath = join(dir, "memories.json");
	const clock = useOracleClock();
	const ids = new Map<string, string>();
	const options = { filePath, maxMemories: plan.max, maxMemoryTokens: plan.tokens };
	// The reload uses the default limits, so it shows every memory the file holds, not a trimmed view.
	const open = () => new MemoryStore({ filePath });
	try {
		vi.setSystemTime(BASE);
		for (const m of plan.file) ids.set(m.content, m.id);
		if (plan.damage.kind === "folder") mkdirSync(filePath);
		else if (plan.file.length > 0 || plan.damage.kind !== "none") writeFileSync(filePath, fileText(plan));
		if (plan.damage.kind === "locked") chmodSync(filePath, 0o200);
		// A cast, so the history stays legal after the option is gone; the store must load the file regardless.
		const store = new MemoryStore(plan.autoLoadOff ? ({ ...options, autoLoad: false } as typeof options) : options);
		for (const action of plan.actions) {
			if (action.k !== "load") vi.setSystemTime(BASE + action.at);
			try {
				observe("step", { ret: await run(store, action, ids), list: rows(store) } satisfies StepView);
			} catch (error) {
				observe("threw", (error as Error).message);
				return;
			}
		}
		if (plan.reload === "close") await store.close();
		if (plan.reload === "wait") await savedByDebounce(store, filePath, !cannotRead(plan));
		if (plan.reload !== "none") {
			const reloaded = open();
			await reloaded.init();
			observe("reload", reloadRows(reloaded));
			await reloaded.close();
		}
		if (plan.reload !== "close") await store.close();
		const backups = readdirSync(dir)
			.filter((n) => n.startsWith("memories.json."))
			.map((name) => ({ name, text: readFileSync(join(dir, name), "utf-8") }));
		if (plan.damage.kind === "locked") chmodSync(filePath, 0o600);
		observe("kept", {
			backups,
			folder: statSync(filePath, { throwIfNoEntry: false })?.isDirectory() ?? false,
			locked: plan.damage.kind === "locked" ? readFileSync(filePath, "utf-8") : null,
		} satisfies Kept);
	} finally {
		clock.release();
		rmSync(dir, { recursive: true, force: true });
	}
}

async function run(store: MemoryStore, action: Action, ids: Map<string, string>): Promise<unknown> {
	switch (action.k) {
		case "load":
			await store.init();
			return null;
		case "add": {
			const m = store.add(action.content, action.category);
			ids.set(m.content, m.id);
			return { content: m.content, count: m.accessCount };
		}
		case "get": {
			const m = store.get(ids.get(action.content) as string);
			return m ? { content: m.content, count: m.accessCount } : null;
		}
		case "find":
			return store
				.findRelevant(action.word, 50)
				.map((m) => m.content)
				.sort();
		case "remove":
			return store.remove(ids.get(action.content) as string);
		case "touchAll":
			store.touchAll();
			return null;
		case "clear":
			store.clear();
			return null;
	}
}

// ---------------------------------------------------------------------------
// The check walks the model: at each step it matches the observed memories to
// one allowed outcome and follows that branch, so a tie is free once.

interface Expected {
	plan: Plan;
}
const model = (plan: Plan): Expected => ({ plan });

const views = (trace: ReadonlyArray<Observation>) =>
	trace.filter((o) => o.checkpoint === "step").map((o) => o.value as StepView);
const contentsOf = (list: ReadonlyArray<Row> | State) =>
	list.map((m) => (Array.isArray(m) ? m[0] : (m as ModelMemory).content)).sort();
const modelRows = (s: State): Row[] =>
	[...s].map((m): Row => [m.content, m.category, m.t, m.count]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
const byContent = (list: Row[]) => [...list].sort((a, b) => (a[0] < b[0] ? -1 : 1));

/**
 * Follows the observed steps through the model. `onStep` sees each matched
 * outcome; when no outcome holds the observed memories, `onMismatch` decides.
 */
function walk(
	plan: Plan,
	trace: ReadonlyArray<Observation>,
	onMismatch: (i: number, allowed: Outcome[], view: StepView) => ReturnType<typeof violation> | undefined,
	onStep: (i: number, matched: Outcome, view: StepView) => ReturnType<typeof violation> | undefined
) {
	let state: State = [];
	const seen = views(trace);
	for (const [i, action] of plan.actions.entries()) {
		const view = seen[i];
		if (!view) return undefined;
		const allowed = step(state, action, plan);
		const want = JSON.stringify(contentsOf(view.list));
		const matched = allowed.find((o) => JSON.stringify(contentsOf(o.state)) === want);
		if (!matched) return onMismatch(i, allowed, view);
		const verdict = onStep(i, matched, view);
		if (verdict) return verdict;
		state = matched.state;
	}
	return undefined;
}

const SAME = "same memories as LRU";
const ORDER = "recency order";
const STATS = "access stats";
const ROUND_TRIP = "save and load round trip";
const NO_ERROR = "no error";

const threw = (trace: ReadonlyArray<Observation>) => trace.find((o) => o.checkpoint === "threw");

const checks = {
	[SAME]: (plan: Plan, trace: ReadonlyArray<Observation>) =>
		walk(
			plan,
			trace,
			(i, allowed, view) =>
				violation(`step ${i} (${plan.actions[i]?.k})`, "the store holds other memories than an LRU cache would", SAME, {
					actual: contentsOf(view.list),
					expected: allowed.map((o) => contentsOf(o.state)),
				}),
			() => undefined
		) ?? pass,
	[STATS]: (plan: Plan, trace: ReadonlyArray<Observation>) =>
		walk(
			plan,
			trace,
			() => undefined, // a wrong set of memories is the first law's to report
			(i, matched, view) =>
				differs(
					`step ${i} (${plan.actions[i]?.k})`,
					STATS,
					{ ret: view.ret, memories: byContent(view.list) },
					{
						ret: matched.ret,
						memories: modelRows(matched.state),
					}
				)
		) ?? pass,
	[ORDER]: (_plan: Plan, trace: ReadonlyArray<Observation>) => {
		for (const [i, view] of views(trace).entries()) {
			const at = view.list.findIndex((r, j) => j > 0 && r[2] > (view.list[j - 1] as Row)[2]);
			if (at > 0)
				return violation(`step ${i}`, "list() puts an older memory before a newer one", ORDER, {
					actual: view.list,
					expected: "newest first",
				});
		}
		return pass;
	},
	[ROUND_TRIP]: (plan: Plan, trace: ReadonlyArray<Observation>) => {
		const kept = trace.find((o) => o.checkpoint === "kept")?.value as Kept | undefined;
		const lost =
			kept &&
			differs(
				"kept",
				ROUND_TRIP,
				kept,
				{
					backups: damaged(plan) ? [{ name: BACKUP, text: fileText(plan) }] : [],
					folder: plan.damage.kind === "folder",
					locked: plan.damage.kind === "locked" ? fileText(plan) : null,
				},
				"a file the store could not load was not kept as it was"
			);
		if (lost) return lost;
		const reload = trace.find((o) => o.checkpoint === "reload")?.value as ReloadRow[] | undefined;
		const last = views(trace).at(-1);
		if (plan.reload === "none" || !reload || !last) return pass;
		// createdAt comes from the model: when each memory was added, or its time in the file.
		let final: State | undefined;
		let matchedSteps = 0;
		walk(
			plan,
			trace,
			() => undefined,
			(_i, matched) => {
				final = matched.state;
				matchedSteps++;
				return undefined;
			}
		);
		if (!final || matchedSteps !== plan.actions.length) return pass; // a wrong set of memories is the first law's
		const created = new Map(final.map((m) => [m.content, m.created]));
		const at = reload.findIndex((r, j) => j > 0 && r[2] > (reload[j - 1] as ReloadRow)[2]);
		if (at > 0)
			return violation("reload", "the reloaded list() puts an older memory first", ROUND_TRIP, {
				actual: reload,
				expected: "newest first",
			});
		return (
			differs(
				"reload",
				ROUND_TRIP,
				[...reload].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
				// A store that cannot read its path cannot save there either.
				cannotRead(plan) ? [] : byContent(last.list).map((r): ReloadRow => [...r, created.get(r[0]) ?? Number.NaN]),
				"the reloaded store differs from the saved one"
			) ?? pass
		);
	},
	[NO_ERROR]: (_plan: Plan, trace: ReadonlyArray<Observation>) =>
		differs("threw", NO_ERROR, threw(trace)?.value, undefined, "a call threw") ?? pass,
};

/** Every check first rejects a crash, so a throwing mutant fails each law, not only the no-error law. */
const checkFor = (law: keyof typeof checks) => (plan: Plan, trace: ReadonlyArray<Observation>) =>
	law !== NO_ERROR && threw(trace)
		? violation("threw", `a call threw: ${threw(trace)?.value}`, law)
		: checks[law](plan, trace);

// ---------------------------------------------------------------------------
// States, read from the plan through the model (first branch at each tie).

function states(plan: Plan): string[] {
	const out = new Set<string>();
	let state: State = [];
	const evictedSoFar = new Set<string>();
	let firstChange: string | undefined;
	let changed = false;
	for (const action of plan.actions) {
		const allowed = step(state, action, plan);
		const next = (allowed[0] as Outcome).state;
		if (action.k !== "load" && !changed && JSON.stringify(next) !== JSON.stringify(state)) {
			changed = true;
			if (action.k === "remove" || action.k === "clear" || action.k === "touchAll") firstChange = action.k;
		}
		if (action.k === "remove" && state.length > 0 && !state.some((m) => m.content === action.content))
			out.add("remove of a memory not held");
		if (allowed.length > 1) out.add("eviction among tied memories");
		if (action.k === "load" && plan.damage.kind === "none" && next.length < plan.file.length)
			out.add("file over the limits");
		if (action.k === "get" && state.length > 2) {
			const newest = [...state].sort((a, b) => b.t - a.t);
			if (newest.findIndex((m) => m.content === action.content) >= 2)
				out.add("get of a memory two or more places back");
		}
		if (action.k === "get" && evictedSoFar.has(action.content)) out.add("get of an evicted memory");
		if (action.k === "add") {
			const lost = state.filter((m) => !next.some((n) => n.content === m.content));
			for (const m of lost) evictedSoFar.add(m.content);
			if (lost.length > 0 && next.some((m) => m.count > 0)) out.add("eviction keeps a memory that was read");
			if (plan.tokens !== undefined && next.length === 1 && Math.ceil(action.content.length / 4) + 2 > plan.tokens)
				out.add("one memory over the token limit");
		}
		if (
			action.k === "find" &&
			Array.isArray((allowed[0] as Outcome).ret) &&
			((allowed[0] as Outcome).ret as string[]).length > 0
		)
			out.add("findRelevant returns memories");
		state = next;
	}
	const d = plan.damage;
	if (d.kind === "truncate") out.add("cut-off file");
	if (d.kind === "badEntry" && plan.file.length > 0) out.add("bad entry among good ones");
	if (d.kind === "duplicate") out.add(d.before ? "duplicate id, older copy first" : "duplicate id, older copy last");
	if (d.kind === "folder" && plan.actions.length > 1) out.add("folder at the memory path");
	if (plan.autoLoadOff && plan.file.length > 0 && plan.reload !== "none") out.add("autoLoad: false over a file");
	if (d.kind === "locked" && plan.actions.length > 1 && plan.reload !== "none")
		out.add("unreadable file at the memory path");
	// The first call that changes the store must start the save timer itself.
	if (plan.reload === "wait" && firstChange) out.add(`debounced save after a lone ${firstChange}`);
	if (plan.reload === "wait" && damaged(plan) && !firstChange && state.length > 0)
		out.add("debounced save of a moved-aside file's good entries");
	if (plan.reload !== "none" && state.length > 1) out.add("reload of several memories");
	if (plan.reload === "wait" && plan.actions.length > 1 && state.length > 0) out.add("reload after the debounced save");
	const early = plan.actions[0]?.k === "add";
	if (early && plan.file.length > 0) out.add("add before the load finishes");
	if (early && (d.kind === "badEntry" || d.kind === "duplicate")) out.add("add before the load of a damaged file");
	const loadable = !cannotRead(plan) && d.kind !== "truncate";
	if (loadable && plan.file.some((m) => m.t > 0) && plan.actions.some((a) => a.k === "add" && a.at > 0))
		out.add("add after a memory dated in the future loads");
	if (loadable && plan.reload === "wait" && !firstChange && plan.file.some((m) => m.t > 0))
		out.add("debounced save of a future time set to now");
	if (loadable && plan.file.some((m) => m.id === "") && plan.file.length > plan.max)
		out.add("empty id in a trimmed file");
	if (plan.reload === "wait" && d.kind === "none" && !firstChange && !early && plan.file.length > plan.max)
		out.add("debounced save of a load-time trim");
	return [...out];
}

// ---------------------------------------------------------------------------
// Constructed histories

const add = (word: "alpha" | "beta" | "gamma", pad = 0) => ({
	k: "add" as const,
	word,
	category: "user" as const,
	pad,
});
const base = (h: History, extra: Partial<History>): History => ({
	...h,
	file: [],
	tokens: 0,
	reload: "none",
	damage: { kind: "none" },
	autoLoadOff: false,
	early: null,
	blankId: false,
	...extra,
});

const twoInFile: History["file"] = [
	{ word: "alpha", category: "user", age: 2, count: 0, pad: 0 },
	{ word: "beta", category: "project", age: 1, count: 1, pad: 0 },
];

const constructed = [
	{
		// add a, b, c, get(a): a must come first.
		name: "deep get",
		enters: ["get of a memory two or more places back"],
		build: (h: History): History =>
			base(h, { max: 4, ops: [add("alpha"), add("beta"), add("gamma"), { k: "get", pick: 0 }] }),
	},
	{
		// Room for two: add a, get(a), add b, findRelevant(a), add c keeps a and c.
		name: "read memory survives",
		enters: ["eviction keeps a memory that was read", "findRelevant returns memories"],
		build: (h: History): History =>
			base(h, {
				max: 2,
				ops: [add("alpha"), { k: "get", pick: 0 }, add("beta"), { k: "find", word: "alpha" }, add("gamma")],
			}),
	},
	{
		// A file of three memories, room for two: the oldest goes on load.
		name: "file over the limit",
		enters: ["file over the limits"],
		build: (h: History): History =>
			base(h, {
				max: 2,
				file: [
					{ word: "alpha", category: "user", age: 3, count: 0, pad: 0 },
					{ word: "beta", category: "user", age: 1, count: 2, pad: 0 },
					{ word: "gamma", category: "user", age: 2, count: 0, pad: 0 },
				],
				ops: [],
			}),
	},
	{
		// touchAll ties a and b; the next add may evict either.
		name: "tied eviction",
		enters: ["eviction among tied memories"],
		build: (h: History): History =>
			base(h, { max: 2, ops: [add("alpha"), add("beta"), { k: "touchAll" }, add("gamma")] }),
	},
	{
		// Token limit 4; a long memory is kept alone, over the limit.
		name: "oversized memory",
		enters: ["one memory over the token limit"],
		build: (h: History): History => base(h, { max: 4, tokens: 4, ops: [add("beta"), add("alpha", 6)] }),
	},
	{
		// Room for one: b evicts a, so get(a) returns nothing.
		name: "get evicted",
		enters: ["get of an evicted memory"],
		build: (h: History): History => base(h, { max: 1, ops: [add("alpha"), add("beta"), { k: "get", pick: 0 }] }),
	},
	{
		// Three memories, one read, then close and reload.
		name: "reload",
		enters: ["reload of several memories"],
		build: (h: History): History =>
			base(h, { max: 4, reload: "close", ops: [add("alpha"), add("beta"), add("gamma"), { k: "get", pick: 0 }] }),
	},
	{
		// A file memory and two added ones, one read; no close(): the debounced save alone must carry them, createdAt included.
		name: "debounced reload",
		enters: ["reload of several memories", "reload after the debounced save"],
		build: (h: History): History =>
			base(h, {
				max: 4,
				reload: "wait",
				file: [{ word: "gamma", category: "project", age: 2, count: 1, pad: 0 }],
				ops: [add("alpha"), add("beta"), { k: "get", pick: 0 }],
			}),
	},
	{
		// Two file memories, the last byte cut off: the store starts empty, and the file is kept as a backup.
		name: "cut-off file",
		enters: ["cut-off file"],
		build: (h: History): History =>
			base(h, { max: 4, reload: "close", file: twoInFile, damage: { kind: "truncate", cut: 1 }, ops: [add("alpha")] }),
	},
	{
		// An entry without content between two good ones: the good ones load and work.
		name: "bad entry",
		enters: ["bad entry among good ones", "findRelevant returns memories"],
		build: (h: History): History =>
			base(h, {
				max: 4,
				reload: "close",
				file: twoInFile,
				damage: { kind: "badEntry", entry: 2, at: 1 },
				ops: [add("gamma"), { k: "find", word: "alpha" }],
			}),
	},
	{
		// An older copy of the first memory, before it: the newer one is kept.
		name: "older duplicate first",
		enters: ["duplicate id, older copy first"],
		build: (h: History): History =>
			base(h, {
				max: 4,
				reload: "wait",
				file: twoInFile,
				damage: { kind: "duplicate", of: 0, before: true },
				ops: [{ k: "get", pick: 0 }],
			}),
	},
	{
		// The same copy after it.
		name: "older duplicate last",
		enters: ["duplicate id, older copy last"],
		build: (h: History): History =>
			base(h, {
				max: 4,
				reload: "close",
				file: twoInFile,
				damage: { kind: "duplicate", of: 0, before: false },
				ops: [add("gamma")],
			}),
	},
	{
		// Two file memories; the only change is remove: that call alone must start the save.
		name: "lone remove",
		enters: ["debounced save after a lone remove"],
		build: (h: History): History =>
			base(h, { max: 4, reload: "wait", file: twoInFile, ops: [{ k: "remove", pick: 0 }] }),
	},
	{
		// The same with clear.
		name: "lone clear",
		enters: ["debounced save after a lone clear"],
		build: (h: History): History => base(h, { max: 4, reload: "wait", file: twoInFile, ops: [{ k: "clear" }] }),
	},
	{
		// The same with touchAll.
		name: "lone touchAll",
		enters: ["debounced save after a lone touchAll"],
		build: (h: History): History => base(h, { max: 4, reload: "wait", file: twoInFile, ops: [{ k: "touchAll" }] }),
	},
	{
		// A bad entry and no calls: moving the file aside must save the good entries within the delay.
		name: "moved aside, no calls",
		enters: ["debounced save of a moved-aside file's good entries"],
		build: (h: History): History =>
			base(h, { max: 4, reload: "wait", file: twoInFile, damage: { kind: "badEntry", entry: 2, at: 1 }, ops: [] }),
	},
	{
		// add a, add b, remove a twice: the second remove finds nothing and keeps b.
		name: "remove twice",
		enters: ["remove of a memory not held"],
		build: (h: History): History =>
			base(h, {
				max: 4,
				ops: [add("alpha"), add("beta"), { k: "remove", pick: 0 }, { k: "remove", pick: 0 }],
			}),
	},
	{
		// A file the store may write but not read: it starts empty, saves nothing, and the file stays as it was.
		name: "unreadable file",
		enters: ["unreadable file at the memory path"],
		build: (h: History): History =>
			base(h, { max: 4, reload: "close", file: twoInFile, damage: { kind: "locked" }, ops: [add("gamma")] }),
	},
	{
		// A caller passes autoLoad: false: the store still loads the file, so a save cannot replace its memories.
		name: "autoLoad false",
		enters: ["autoLoad: false over a file"],
		build: (h: History): History =>
			base(h, { max: 4, reload: "close", file: twoInFile, autoLoadOff: true, ops: [add("gamma")] }),
	},
	{
		// An add while the load still reads a file with a bad entry: the entry must still be kept in a backup.
		name: "add during a damaged load",
		enters: ["add before the load finishes", "add before the load of a damaged file", "bad entry among good ones"],
		build: (h: History): History =>
			base(h, {
				max: 4,
				reload: "close",
				file: twoInFile,
				damage: { kind: "badEntry", entry: 2, at: 1 },
				early: { word: "gamma", category: "user", pad: 0 },
				ops: [],
			}),
	},
	{
		// A file memory dated two seconds ahead, then two adds: the file memory must not stay first.
		name: "future memory",
		enters: ["add after a memory dated in the future loads"],
		build: (h: History): History =>
			base(h, {
				max: 4,
				file: [{ word: "alpha", category: "user", age: -2, count: 0, pad: 0 }],
				ops: [add("beta"), add("gamma")],
			}),
	},
	{
		// The same memory and no calls: the store holds it as accessed now, and the file must say so.
		name: "future memory saved",
		enters: ["debounced save of a future time set to now"],
		build: (h: History): History =>
			base(h, {
				max: 4,
				reload: "wait",
				file: [{ word: "alpha", category: "user", age: -2, count: 0, pad: 0 }],
				ops: [],
			}),
	},
	{
		// Room for one; the older file memory has the id "": loading must evict it and finish.
		name: "empty id trimmed",
		enters: ["empty id in a trimmed file", "file over the limits"],
		build: (h: History): History =>
			base(h, {
				max: 1,
				blankId: true,
				file: [
					{ word: "alpha", category: "user", age: 3, count: 0, pad: 0 },
					{ word: "beta", category: "user", age: 1, count: 0, pad: 0 },
				],
				ops: [],
			}),
	},
	{
		// Three file memories, room for two, no calls: the trim itself must reach the file within the delay.
		name: "trim saved",
		enters: ["debounced save of a load-time trim", "file over the limits"],
		build: (h: History): History =>
			base(h, {
				max: 2,
				reload: "wait",
				file: [
					{ word: "alpha", category: "user", age: 3, count: 0, pad: 0 },
					{ word: "beta", category: "user", age: 1, count: 2, pad: 0 },
					{ word: "gamma", category: "user", age: 2, count: 0, pad: 0 },
				],
				ops: [],
			}),
	},
	{
		// A folder at the path: the store works, saves nothing, and leaves the folder.
		name: "folder",
		enters: ["folder at the memory path"],
		build: (h: History): History =>
			base(h, { max: 4, reload: "close", damage: { kind: "folder" }, ops: [add("alpha"), { k: "get", pick: 0 }] }),
	},
];

const STATES = [
	"get of a memory two or more places back",
	"eviction keeps a memory that was read",
	"findRelevant returns memories",
	"file over the limits",
	"eviction among tied memories",
	"one memory over the token limit",
	"get of an evicted memory",
	"reload of several memories",
	"reload after the debounced save",
	"cut-off file",
	"bad entry among good ones",
	"duplicate id, older copy first",
	"duplicate id, older copy last",
	"folder at the memory path",
	"debounced save after a lone remove",
	"debounced save after a lone clear",
	"debounced save after a lone touchAll",
	"debounced save of a moved-aside file's good entries",
	"remove of a memory not held",
	"unreadable file at the memory path",
	"autoLoad: false over a file",
	"add before the load finishes",
	"add before the load of a damaged file",
	"add after a memory dated in the future loads",
	"debounced save of a future time set to now",
	"empty id in a trimmed file",
	"debounced save of a load-time trim",
];

const shared = {
	histories: {
		arbitrary: historyArb,
		runs: 40,
		bases: 2,
		fixedSeeds: [20261205],
		states: STATES,
		constructed,
	},
	resolve,
	reached: (plan: Plan) => states(plan),
	model,
	driver,
	timeout: 300_000,
} as const;

/** Wrong answers, each bound to a history where the check must reject it. */
const lastStep = (trace: ReadonlyArray<Observation>) => trace.findLastIndex((o) => o.checkpoint === "step");
const dropFirst = (trace: ReadonlyArray<Observation>) =>
	trace.map((o, i) =>
		i === lastStep(trace) ? { ...o, value: { ...(o.value as StepView), list: (o.value as StepView).list.slice(1) } } : o
	);

oracleProperty({
	...shared,
	id: "memory/same-memories-as-lru",
	owns: [
		"src/core/memory.ts#MemoryStore.constructor",
		"src/core/memory.ts#MemoryStore.init",
		"src/core/memory.ts#MemoryStore.add",
		"src/core/memory.ts#MemoryStore.get",
		"src/core/memory.ts#MemoryStore.list",
		"src/core/memory.ts#MemoryStore.findRelevant",
		"src/core/memory.ts#MemoryStore.remove",
		"src/core/memory.ts#MemoryStore.clear",
		"src/core/memory.ts#MemoryStore.touchAll",
		"src/core/memory.ts#MemoryStore.close",
	],
	law: {
		statement:
			"For every sequence of calls, after each call the store holds exactly the memories an LRU cache holds: at most maxMemories, within maxMemoryTokens unless one memory is left, evicting the least recently accessed first; any of several tied memories may go.",
		authority:
			"docs/adr/008-memory-system.md, Decision 1: 'Automatic LRU eviction at maxMemories'; Consequences: 'Token usage bounded'; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: loading a file trims it to the limits; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: a single memory over the token limit is kept.",
		limits: "A token is four characters rounded up (src/core/tokens.ts). At most five file memories and ten calls.",
	},
	check: checkFor(SAME),
	calibrations: [
		{
			name: "a kept memory goes missing",
			law: SAME,
			history: { constructed: "read memory survives" },
			corrupt: dropFirst,
		},
	],
});

oracleProperty({
	...shared,
	id: "memory/recency-order",
	owns: [
		"src/core/memory.ts#MemoryStore.constructor",
		"src/core/memory.ts#MemoryStore.init",
		"src/core/memory.ts#MemoryStore.add",
		"src/core/memory.ts#MemoryStore.get",
		"src/core/memory.ts#MemoryStore.list",
		"src/core/memory.ts#MemoryStore.findRelevant",
		"src/core/memory.ts#MemoryStore.remove",
		"src/core/memory.ts#MemoryStore.clear",
		"src/core/memory.ts#MemoryStore.touchAll",
		"src/core/memory.ts#MemoryStore.close",
	],
	law: {
		statement:
			"For every sequence of calls, list() after each call is sorted by lastAccessedAt, newest first; tied memories may come in any order.",
		authority:
			"src/core/memory.ts, _sortedIds: 'Sorted by lastAccessedAt descending'; test/memory.test.ts: 'should return memories sorted by last accessed time'.",
		limits: "The order of tied memories is free.",
	},
	check: checkFor(ORDER),
	calibrations: [
		{
			name: "list() reversed",
			law: ORDER,
			history: { constructed: "deep get" },
			corrupt: (trace) =>
				trace.map((o) =>
					o.checkpoint === "step"
						? { ...o, value: { ...(o.value as StepView), list: [...(o.value as StepView).list].reverse() } }
						: o
				),
		},
	],
});

oracleProperty({
	...shared,
	id: "memory/access-stats",
	owns: [
		"src/core/memory.ts#MemoryStore.constructor",
		"src/core/memory.ts#MemoryStore.init",
		"src/core/memory.ts#MemoryStore.add",
		"src/core/memory.ts#MemoryStore.get",
		"src/core/memory.ts#MemoryStore.list",
		"src/core/memory.ts#MemoryStore.findRelevant",
		"src/core/memory.ts#MemoryStore.remove",
		"src/core/memory.ts#MemoryStore.clear",
		"src/core/memory.ts#MemoryStore.touchAll",
		"src/core/memory.ts#MemoryStore.close",
	],
	law: {
		statement:
			"For every get and every memory findRelevant returns, accessCount goes up by 1 and lastAccessedAt becomes the time of the call; add starts at 0; each call returns what the store held.",
		authority:
			"test/memory.test.ts: 'should update access stats when retrieving'; docs/adr/008-memory-system.md: 'Access frequency boost via log(accessCount + 1) * 2'.",
		limits: "findRelevant is called with maxResults above the store size; its ranking is not checked.",
	},
	check: checkFor(STATS),
	calibrations: [
		{
			name: "get does not count",
			law: STATS,
			history: { constructed: "deep get" },
			corrupt: (trace) =>
				trace.map((o, i) =>
					i === lastStep(trace)
						? {
								...o,
								value: {
									...(o.value as StepView),
									list: (o.value as StepView).list.map((r): Row => [r[0], r[1], r[2], 0]),
								},
							}
						: o
				),
		},
	],
});

oracleProperty({
	...shared,
	id: "memory/round-trip",
	owns: [
		"src/core/memory.ts#MemoryStore.constructor",
		"src/core/memory.ts#MemoryStore.init",
		"src/core/memory.ts#MemoryStore.add",
		"src/core/memory.ts#MemoryStore.get",
		"src/core/memory.ts#MemoryStore.list",
		"src/core/memory.ts#MemoryStore.findRelevant",
		"src/core/memory.ts#MemoryStore.remove",
		"src/core/memory.ts#MemoryStore.clear",
		"src/core/memory.ts#MemoryStore.touchAll",
		"src/core/memory.ts#MemoryStore.close",
	],
	law: {
		statement:
			"For every sequence of calls, a store loaded from the file, after close() or 100 ms after the last change without close(), holds the same memories with the same category, lastAccessedAt, accessCount and createdAt (when it was added, or its time in the loaded file), newest first; a file the store could not fully load is kept byte for byte as <file>.corrupt-<time>, and a path it cannot read is left as it was.",
		authority:
			"docs/adr/008-memory-system.md, Session vs Persistent Memory: persistent memories last 'Until evicted'; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: every change reaches the file within the 100 ms save delay; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: the round trip keeps createdAt; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: a corrupt file is moved aside, bad entries are skipped, and of two memories with one id the newest is kept.",
		limits:
			"The reloaded store has the default limits, so it shows every memory the file holds; the file is not edited between close and load. A write-only file stands for any file the store may not read. Not covered for now (Decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06): writes after close(), the file's version and updatedAt fields, entries without lastAccessedAt or accessCount, and duplicates with equal times.",
	},
	check: checkFor(ROUND_TRIP),
	calibrations: [
		{
			name: "reload loses a memory",
			law: ROUND_TRIP,
			history: { constructed: "reload" },
			corrupt: (trace) =>
				trace.map((o) => (o.checkpoint === "reload" ? { ...o, value: (o.value as ReloadRow[]).slice(1) } : o)),
		},
		{
			name: "a cut-off file is not kept",
			law: ROUND_TRIP,
			history: { constructed: "cut-off file" },
			corrupt: (trace) =>
				trace.map((o) => (o.checkpoint === "kept" ? { ...o, value: { ...(o.value as Kept), backups: [] } } : o)),
		},
		{
			name: "a backup is named without its time",
			law: ROUND_TRIP,
			history: { constructed: "cut-off file" },
			corrupt: (trace) =>
				trace.map((o) =>
					o.checkpoint === "kept"
						? {
								...o,
								value: {
									...(o.value as Kept),
									backups: (o.value as Kept).backups.map((b) => ({ ...b, name: "memories.json.corrupt-undefined" })),
								},
							}
						: o
				),
		},
		{
			name: "createdAt shifts on save",
			law: ROUND_TRIP,
			history: { constructed: "debounced reload" },
			corrupt: (trace) =>
				trace.map((o) =>
					o.checkpoint === "reload"
						? { ...o, value: (o.value as ReloadRow[]).map((r): ReloadRow => [r[0], r[1], r[2], r[3], r[4] + 1]) }
						: o
				),
		},
	],
});

oracleProperty({
	...shared,
	id: "memory/no-error",
	owns: [
		"src/core/memory.ts#MemoryStore.constructor",
		"src/core/memory.ts#MemoryStore.init",
		"src/core/memory.ts#MemoryStore.add",
		"src/core/memory.ts#MemoryStore.get",
		"src/core/memory.ts#MemoryStore.list",
		"src/core/memory.ts#MemoryStore.findRelevant",
		"src/core/memory.ts#MemoryStore.remove",
		"src/core/memory.ts#MemoryStore.clear",
		"src/core/memory.ts#MemoryStore.touchAll",
		"src/core/memory.ts#MemoryStore.close",
	],
	law: {
		statement: "For every sequence of valid calls and every memory file content, no call throws.",
		authority:
			"src/core/memory.ts: add, get, list, findRelevant, remove, clear and touchAll return values; none documents a throw. Decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: the no-error law covers every file content.",
		limits: "Valid calls only: ids the store handed out, categories from the type.",
	},
	check: checkFor(NO_ERROR),
	calibrations: [
		{
			name: "a call throws",
			law: NO_ERROR,
			history: { constructed: "get evicted" },
			corrupt: (trace) => [...trace, { checkpoint: "threw", value: "boom" }],
		},
	],
});

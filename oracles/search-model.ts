/**
 * The model and history grammar for `search.oracle.ts`, kept in a test-free
 * module. The model computes each tool's whole output from the plan: it
 * matches globs segment by segment, never through a regular expression, and
 * never imports production.
 */
import fc from "fast-check";

/** Where the driver's temp folder appears in every expected and observed text. */
export const ROOT = "<root>";
/** Results the output shows before the truncation line (src/tools/search-utils.ts, MAX_RESULTS). */
export const SHOWN = 100;
/** Characters of a line the grep output keeps (src/tools/search-utils.ts, MAX_LINE_LENGTH). */
export const LINE_CUT = 200;

// ---------------------------------------------------------------------------
// Grammar. Every leaf is a primitive from a fixed list, so every history shrinks.

/** Folders, including the ones the search tools never enter (file-traversal.ts: hidden entries and node_modules). */
export const DIRS = ["", "src", "src/deep", "lib", "Lib", "src/a+b", ".hidden", "node_modules"] as const;
/** File names: case variants, and names with characters that are special in a regular expression. */
export const NAMES = [
	"a.ts",
	"A.ts",
	"b.TS",
	"c.js",
	"a+b.ts",
	"aab.ts",
	"ab.ts",
	"f(1).ts",
	"f1.ts",
	"$x.ts",
	"x",
	"README.md",
	".env",
] as const;
/** Lines: empty, case variants, regex characters, and one longer than the cut. */
export const LINES = [
	"alpha",
	"Alpha",
	"ALPHA beta",
	"",
	"a+b (x) $1",
	"gamma.ts",
	"x".repeat(250),
	"y".repeat(200),
	"\talpha  ",
	"    beta",
] as const;
/** Grep patterns, valid and not. Some match an empty line. */
export const REGEXES = ["alpha", "Alpha", "^a", "a$", "a.b", "\\(x\\)", "x*", "^$", "+", "(", "beta|gamma"] as const;
/** Glob tokens; a segment joins one to four of them. */
export const TOKENS = [
	"*",
	"?",
	"a",
	"A",
	"b",
	"x",
	"f",
	"1",
	"+",
	"(1)",
	"$x",
	".ts",
	".TS",
	".js",
	"src",
	"deep",
	"lib",
	"[ab]",
	"[!a]",
	"{ts,js}",
	"{a,src}",
	"[a-c]",
	"[!a-c]",
	"[0-9]",
	"{src/,}",
] as const;
/**
 * Where a call searches from, relative to the temp folder; `missing` does not exist, `src/a.ts` is a file when
 * generated, and `ln` is a link to the folder `src` when the history makes it.
 */
export const SEARCH_PATHS = ["", "src", "missing", "src/a.ts", "ln"] as const;
/** The most patterns a glob's braces may stand for (src/tools/search-utils.ts; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-09). */
export const MAX_BRACE_PATTERNS = 1024;

const idx = (n: number) => fc.nat({ max: n - 1 });

export interface FileSpec {
	readonly dir: number;
	readonly name: number;
	readonly lines: ReadonlyArray<number>;
	/** How many times the lines repeat; large counts reach the truncation line. */
	readonly repeat: number;
	/** Whether the text ends with a newline. */
	readonly newline: boolean;
	/** 0: a plain file, 1: a file nobody may read (mode 000), 2: a named pipe (FIFO) instead of a file. */
	readonly kind: number;
}
export interface GlobSpec {
	/** Each segment is `**` (-1) or a list of token indexes. */
	readonly segments: ReadonlyArray<ReadonlyArray<number> | -1>;
}
export type CallSpec =
	| { readonly k: "glob"; readonly pattern: GlobSpec; readonly at: number }
	| {
			readonly k: "grep";
			readonly regex: number;
			/** 0: not given, 1: true, 2: false. */
			readonly cs: number;
			readonly include: GlobSpec | null;
			readonly at: number;
	  };
/** A symlink: in a folder of DIRS with a name of NAMES, to a generated file (picked by index), to a folder, or to nothing. */
export interface LinkSpec {
	readonly dir: number;
	readonly name: number;
	/** 0: a file, 1: a folder (the temp folder itself, so following it would loop), 2: nothing. */
	readonly to: number;
	readonly pick: number;
}

export interface History {
	readonly files: ReadonlyArray<FileSpec>;
	/** Adds `d0/…/d21/deep.ts` (one line, "alpha"), 22 folders down. */
	readonly deep: boolean;
	/** Adds `many/m000.ts` … `many/m149.ts` (one line, "alpha" each), so a glob can list more than 100 files. */
	readonly many: boolean;
	readonly links: ReadonlyArray<LinkSpec>;
	/** Folders of DIRS (never the temp folder itself) that nobody may read or enter (mode 000). */
	readonly closed: ReadonlyArray<number>;
	/** Folders of DIRS that can be listed but not entered (mode 444): their names show, nothing in them opens. */
	readonly listOnly: ReadonlyArray<number>;
	readonly calls: ReadonlyArray<CallSpec>;
	/** Adds `ln`, a link to the folder `src`, which a call can name as its search path. */
	readonly searchLink: boolean;
}

const globArb: fc.Arbitrary<GlobSpec> = fc.record({
	segments: fc.array(
		fc.oneof(
			{ weight: 1, arbitrary: fc.constant(-1 as const) },
			{ weight: 3, arbitrary: fc.array(idx(TOKENS.length), { minLength: 1, maxLength: 4 }) }
		),
		{ minLength: 1, maxLength: 3 }
	),
});

const callArb: fc.Arbitrary<CallSpec> = fc.oneof(
	fc.record({ k: fc.constant("glob" as const), pattern: globArb, at: idx(SEARCH_PATHS.length) }),
	fc.record({
		k: fc.constant("grep" as const),
		regex: idx(REGEXES.length),
		cs: fc.nat({ max: 2 }),
		include: fc.option(globArb, { nil: null }),
		at: idx(SEARCH_PATHS.length),
	})
);

export const historyArb: fc.Arbitrary<History> = fc.record({
	files: fc.array(
		fc.record({
			dir: idx(DIRS.length),
			name: idx(NAMES.length),
			// No lines and no final newline is a file of zero bytes; no lines and a newline is one empty line.
			lines: fc.array(idx(LINES.length), { maxLength: 3 }),
			repeat: fc.oneof({ weight: 6, arbitrary: fc.integer({ min: 1, max: 3 }) }, fc.integer({ min: 40, max: 150 })),
			newline: fc.boolean(),
			kind: fc.oneof({ weight: 6, arbitrary: fc.constant(0) }, fc.integer({ min: 1, max: 2 })),
		}),
		{ maxLength: 8 }
	),
	deep: fc.boolean(),
	many: fc.boolean(),
	links: fc.array(
		fc.record({ dir: idx(DIRS.length), name: idx(NAMES.length), to: fc.nat({ max: 2 }), pick: fc.nat({ max: 7 }) }),
		{ maxLength: 2 }
	),
	closed: fc.array(fc.integer({ min: 1, max: DIRS.length - 1 }), { maxLength: 2 }),
	listOnly: fc.array(fc.integer({ min: 1, max: DIRS.length - 1 }), { maxLength: 1 }),
	calls: fc.array(callArb, { minLength: 1, maxLength: 4 }),
	searchLink: fc.boolean(),
});

// ---------------------------------------------------------------------------
// Plan

export interface PlannedFile {
	/** Path from the temp folder, with `/`. */
	readonly path: string;
	readonly content: string;
	readonly kind: "file" | "locked" | "fifo";
}
export type Call =
	| { readonly k: "glob"; readonly pattern: string; readonly at: string }
	| {
			readonly k: "grep";
			readonly regex: string;
			readonly caseSensitive: boolean | undefined;
			readonly include: string | undefined;
			readonly at: string;
	  };
export type PlannedLink =
	| { readonly path: string; readonly to: "file"; readonly target: PlannedFile }
	| { readonly path: string; readonly to: "folder" | "broken" };

export interface Plan {
	readonly links: ReadonlyArray<PlannedLink>;
	readonly files: ReadonlyArray<PlannedFile>;
	/** Folders nobody may read or enter, from the temp folder. */
	readonly closed: ReadonlyArray<string>;
	/** Folders that can be listed but not entered; never a closed one. */
	readonly listOnly: ReadonlyArray<string>;
	readonly calls: ReadonlyArray<Call>;
	readonly searchLink: boolean;
}

const globText = (g: GlobSpec) => g.segments.map((s) => (s === -1 ? "**" : s.map((t) => TOKENS[t]).join(""))).join("/");

/** Two specs with one path: the first wins. Each file ends with a newline. */
export function resolve(h: History): Plan {
	const files = new Map<string, string>();
	const kinds = new Map<string, PlannedFile["kind"]>();
	for (const f of h.files) {
		const dir = DIRS[f.dir] as string;
		const path = dir ? `${dir}/${NAMES[f.name]}` : (NAMES[f.name] as string);
		const lines = f.lines.map((l) => LINES[l] as string);
		if (!files.has(path)) kinds.set(path, (["file", "locked", "fifo"] as const)[f.kind] ?? "file");
		if (!files.has(path))
			files.set(
				path,
				`${Array.from({ length: f.repeat }, () => lines)
					.flat()
					.join("\n")}${f.newline ? "\n" : ""}`
			);
	}
	if (h.deep) files.set(`${Array.from({ length: 22 }, (_, i) => `d${i}`).join("/")}/deep.ts`, "alpha\n");
	if (h.many) for (let i = 0; i < 150; i++) files.set(`many/m${String(i).padStart(3, "0")}.ts`, "alpha\n");
	const calls = h.calls.map(
		(c): Call =>
			c.k === "glob"
				? { k: "glob", pattern: globText(c.pattern), at: SEARCH_PATHS[c.at] as string }
				: {
						k: "grep",
						regex: REGEXES[c.regex] as string,
						caseSensitive: [undefined, true, false][c.cs],
						include: c.include ? globText(c.include) : undefined,
						at: SEARCH_PATHS[c.at] as string,
					}
	);
	const planned = [...files].map(([path, content]) => ({ path, content, kind: kinds.get(path) ?? "file" }));
	const links: PlannedLink[] = [];
	for (const k of h.links) {
		const dir = DIRS[k.dir] as string;
		const path = dir ? `${dir}/${NAMES[k.name]}` : (NAMES[k.name] as string);
		if (files.has(path) || links.some((x) => x.path === path)) continue;
		// A search path that is itself a link is not generated (a limit of the oracle).
		if ((SEARCH_PATHS as ReadonlyArray<string>).includes(path)) continue;
		const target = planned[k.pick % Math.max(1, planned.length)];
		if (k.to === 0 && target) links.push({ path, to: "file", target });
		else links.push({ path, to: k.to === 1 ? "folder" : "broken" });
	}
	const closed = [...new Set(h.closed.map((d) => DIRS[d] as string))];
	const listOnly = [...new Set(h.listOnly.map((d) => DIRS[d] as string))].filter((d) => !closed.includes(d));
	return { files: planned, links, closed, listOnly, calls, searchLink: h.searchLink };
}

// ---------------------------------------------------------------------------
// The model

/** `{a,b}` stands for each alternative in turn (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05). */
export function expandBraces(pattern: string): string[] {
	const m = /\{([^{}]*)\}/.exec(pattern);
	if (!m) return [pattern];
	const [before, after] = [pattern.slice(0, m.index), pattern.slice(m.index + m[0].length)];
	return (m[1] as string).split(",").flatMap((alt) => expandBraces(before + alt + after));
}

/** Whether c is in a set's text: `x-y` is every character from x to y, and a `-` at either end is itself (as Node's path.matchesGlob). */
function inSet(set: string, c: string): boolean {
	for (let i = 0; i < set.length; i++) {
		const lo = set[i] as string;
		const hi = set[i + 2];
		if (set[i + 1] === "-" && hi !== undefined) {
			if (lo <= c && c <= hi) return true;
			i += 2;
		} else if (lo === c) return true;
	}
	return false;
}

/** One path segment against one pattern segment: `*` any run, `?` one character, `[ab]`/`[!a]` a set, else itself, case exact. */
function matchSegment(seg: string, name: string): boolean {
	if (seg === "") return name === "";
	const c = seg[0] as string;
	if (c === "*") {
		for (let k = 0; k <= name.length; k++) if (matchSegment(seg.slice(1), name.slice(k))) return true;
		return false;
	}
	if (name === "") return false;
	if (c === "?") return matchSegment(seg.slice(1), name.slice(1));
	const end = c === "[" ? seg.indexOf("]", 1) : -1;
	if (end > 0) {
		const negated = seg[1] === "!";
		const set = seg.slice(negated ? 2 : 1, end);
		return inSet(set, name[0] as string) !== negated && matchSegment(seg.slice(end + 1), name.slice(1));
	}
	return name[0] === c && matchSegment(seg.slice(1), name.slice(1));
}

/**
 * A `**` segment stands for zero or more folders; every other segment matches
 * exactly one. A `**` at the end stands for one or more parts: `src/**` lists
 * what is inside `src`, not a file named `src` (as Node's path.matchesGlob).
 */
function matchParts(segs: ReadonlyArray<string>, parts: ReadonlyArray<string>): boolean {
	if (segs.length === 0) return parts.length === 0;
	if (segs[0] === "**") {
		const least = segs.length === 1 ? 1 : 0;
		for (let k = least; k <= parts.length; k++) if (matchParts(segs.slice(1), parts.slice(k))) return true;
		return false;
	}
	return (
		parts.length > 0 && matchSegment(segs[0] as string, parts[0] as string) && matchParts(segs.slice(1), parts.slice(1))
	);
}

/**
 * Whether a file passes grep's `include`: a pattern without `/` matches the
 * file name at any depth, one with `/` the path under the search folder
 * (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05).
 */
export const includeMatches = (pattern: string, relPath: string) =>
	pattern.includes("/") ? globMatches(pattern, relPath) : globMatches(pattern, relPath.split("/").at(-1) as string);

/** Whether a path relative to the search folder matches a glob. */
export const globMatches = (pattern: string, relPath: string) =>
	expandBraces(pattern).some((p) => matchParts(p.split("/"), relPath.split("/")));

/** The tools never list a file under a hidden entry or node_modules (src/tools/file-traversal.ts, walkFiles). */
const visible = (path: string) => path.split("/").every((p) => !p.startsWith(".") && p !== "node_modules");

/** The files under a search folder, as [full path, path relative to the folder], in code-unit order of the path. */
const under = (dir: string, p: string) => dir === "" || p.startsWith(`${dir}/`);
/*
 * Permissions, as a user relies on them: a path can be looked at (stat,
 * open) when every folder above it can be entered, and a folder can be
 * listed when it can be looked at and read. A closed folder (000) can be
 * neither entered nor read; a list-only folder (444) can be read, not
 * entered, so its names show but nothing in it opens.
 */
const above = (p: string) => {
	const segs = p.split("/");
	return Array.from({ length: segs.length }, (_, i) => segs.slice(0, i).join("/"));
};
const enterable = (plan: Plan, d: string) => !plan.closed.includes(d) && !plan.listOnly.includes(d);
const reachable = (plan: Plan, p: string) => above(p).every((d) => enterable(plan, d));
const listable = (plan: Plan, d: string) => reachable(plan, d) && !plan.closed.includes(d);
/** Whether a walk from `at` comes upon p: every folder from `at` down to p's parent can be listed. */
const seen = (plan: Plan, at: string, p: string) =>
	visible(p) &&
	under(at, p) &&
	above(p)
		.filter((d) => d === at || under(at, d))
		.every((d) => listable(plan, d));

/**
 * What a walk from `at` lists: every plain or unreadable file it comes upon
 * (a file it cannot open counts as unreadable), and every link to a file it
 * can follow, at the link's path. A link to a folder, a broken link, a link
 * it cannot follow, and a named pipe are left out (decisions by Dung Huynh
 * Duc (GitHub jellydn), 2026-12-06: links to files only; special files left out).
 */
const listed = (plan: Plan, at: string): PlannedFile[] =>
	[
		...plan.files
			.filter((f) => seen(plan, at, f.path))
			.map((f): PlannedFile => (f.kind === "file" && !reachable(plan, f.path) ? { ...f, kind: "locked" } : f)),
		...plan.links.flatMap((k) =>
			k.to === "file" && seen(plan, at, k.path) && reachable(plan, k.path) && reachable(plan, k.target.path)
				? [{ ...k.target, path: k.path }]
				: []
		),
	].filter((f) => f.kind !== "fifo");

/** The files a walk from a search path reaches, as [file, path under the search path], in code-unit order of the path. */
function filesUnder(plan: Plan, at: string): Array<[PlannedFile, string]> {
	// A search path that is a file searches that file; its path under the search path is its name.
	const file = plan.files.find((f) => f.path === at);
	if (file) return file.kind === "fifo" ? [] : [[file, at.split("/").at(-1) as string]];
	return listed(plan, at)
		.map((f): [PlannedFile, string] => [f, at === "" ? f.path : f.path.slice(at.length + 1)])
		.sort(([a], [b]) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export interface Result {
	readonly success: boolean;
	readonly output?: string;
	readonly error?: string;
}

/** The first 100 results, then the exact number left out (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05). */
export const display = (results: ReadonlyArray<string>) =>
	results.length > SHOWN
		? `${results.slice(0, SHOWN).join("\n")}\n\n... (${results.length - SHOWN} more results truncated)`
		: results.join("\n");

/** Each path a tool could not read, one per line after the results (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06). */
export const SKIPPED = "Skipped (permission denied): ";

const full = (path: string) => `${ROOT}/${path}`;
const exists = (plan: Plan, at: string) => at === "" || paths(plan).some((p) => p === at || p.startsWith(`${at}/`));
/** Every path the tree holds: files, links, and the folders made on purpose. */
const paths = (plan: Plan) => [
	...plan.files.map((f) => f.path),
	...plan.links.map((k) => k.path),
	...plan.closed,
	...plan.listOnly,
];

/** The lines of a file: the text split at each newline, without the empty piece after the final one. */
const linesOf = (content: string) =>
	content === "" ? [] : content.split("\n").slice(0, content.endsWith("\n") ? -1 : undefined);

/** The files grep reads: those that pass `include`, before the unreadable ones are set aside. */
const grepFiles = (plan: Plan, call: Call & { k: "grep" }) =>
	filesUnder(plan, call.at).filter(([, rel]) => call.include === undefined || includeMatches(call.include, rel));

/** Every match the tool returns, before display: full paths for glob, `path:line: text` for grep. */
export function matches(plan: Plan, call: Call): string[] {
	if (call.k === "glob")
		return filesUnder(plan, call.at)
			.filter(([, rel]) => globMatches(call.pattern, rel))
			.map(([f]) => full(f.path));
	const regex = new RegExp(call.regex, call.caseSensitive === false ? "i" : "");
	return grepFiles(plan, call)
		.filter(([f]) => f.kind === "file")
		.flatMap(([f]) =>
			linesOf(f.content).flatMap((line, i) => {
				if (!regex.test(line)) return [];
				const text = line.length > LINE_CUT ? `${line.slice(0, LINE_CUT)}...` : line;
				return [`${full(f.path)}:${i + 1}: ${text}`];
			})
		);
}

/**
 * What a call could not read, in walk order: each folder it comes upon but
 * cannot list, and for grep each unreadable file it would search. A folder
 * sorts where `name/` does.
 */
export function skipped(plan: Plan, call: Call): string[] {
	const folderSet = new Set(paths(plan).flatMap((p) => [...above(p), p]));
	const folders = [...folderSet]
		.filter(
			(d) =>
				!plan.files.some((f) => f.path === d) &&
				!plan.links.some((k) => k.path === d) &&
				d !== call.at &&
				seen(plan, call.at, d) &&
				!listable(plan, d)
		)
		.map((d) => [`${d}/`, d] as const);
	const files =
		call.k === "grep"
			? grepFiles(plan, call)
					.filter(([f]) => f.kind === "locked")
					.map(([f]) => [f.path, f.path] as const)
			: [];
	return [...folders, ...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, p]) => full(p));
}

const validRegex = (source: string) => {
	try {
		new RegExp(source);
		return true;
	} catch {
		return false;
	}
};

/** Why a call returns an error instead of a list, or nothing. */
function failure(plan: Plan, call: Call): string | undefined {
	if (call.k === "grep" && !validRegex(call.regex)) return `Invalid regex pattern: ${call.regex}`;
	const glob = call.k === "glob" ? call.pattern : call.include;
	if (glob !== undefined && expandBraces(glob).length > MAX_BRACE_PATTERNS)
		return `Too many brace alternatives (more than ${MAX_BRACE_PATTERNS}): ${glob}`;
	const denied = `Permission denied: ${full(call.at)}`;
	// A path inside a folder that cannot be entered cannot even be looked at (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06).
	if (!reachable(plan, call.at)) return denied;
	if (!exists(plan, call.at)) return `Path not found: ${full(call.at)}`;
	if (plan.closed.includes(call.at)) return denied;
	// include comes first: a locked search file it does not match is never opened (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-09).
	if (call.k === "grep" && grepFiles(plan, call).some(([f]) => f.path === call.at && f.kind === "locked"))
		return denied;
	return undefined;
}

/**
 * The whole result of one call. A call from `ln`, the link to `src`, follows
 * it: it gives what a call from `src` gives, with each path under `ln`
 * (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-09: a folder link
 * named as the search path is followed).
 */
export function expected(plan: Plan, call: Call): Result {
	if (call.at !== "ln" || !plan.searchLink) return expectedAt(plan, call);
	const [from, to] = [full("src"), full("ln")];
	const swap = (text: string | undefined) => {
		const t = text?.replaceAll(`${from}/`, `${to}/`);
		return t?.endsWith(from) ? t.slice(0, -from.length) + to : t;
	};
	const r = expectedAt(plan, { ...call, at: "src" });
	return r.success ? { success: true, output: swap(r.output) } : { success: false, error: swap(r.error) };
}

function expectedAt(plan: Plan, call: Call): Result {
	const error = failure(plan, call);
	if (error) return { success: false, error };
	const found = matches(plan, call);
	const body = found.length > 0 ? display(found) : call.k === "glob" ? "No matching files found." : "No matches found.";
	const left = skipped(plan, call);
	return { success: true, output: left.length > 0 ? `${body}\n\n${left.map((p) => SKIPPED + p).join("\n")}` : body };
}

/** Where each call searches from, as the driver passes it. */
export const searchPath = (at: string) => (at === "" ? ROOT : full(at));

// ---------------------------------------------------------------------------
// States, read from the plan through the model.

export function reached(plan: Plan): string[] {
	const out = new Set<string>();
	if (plan.files.some((f) => !visible(f.path))) out.add("files the tools skip");
	for (const call of plan.calls)
		for (const [f] of filesUnder(plan, call.at))
			if (plan.links.some((k) => k.path === f.path)) out.add("link to a file listed");
	for (const k of plan.links)
		if (k.to !== "file" && plan.calls.some((c) => c.at === "" && visible(k.path))) out.add(`${k.to} link left out`);
	if (plan.files.some((f) => !f.content.endsWith("\n") && f.content !== "")) out.add("file without a final newline");
	for (const call of plan.calls) {
		const result = expected(plan, call);
		if (call.at === "ln" && plan.searchLink && result.success) out.add("folder link as search path");
		if (!result.success && result.error?.startsWith("Too many brace")) out.add("too many brace alternatives");
		if (
			call.k === "grep" &&
			call.include !== undefined &&
			plan.files.some((f) => f.path === call.at && f.kind === "locked") &&
			result.success
		)
			out.add("locked search file that include leaves out");
		if (call.k === "grep" && grepFiles(plan, call).some(([f]) => f.content === "") && result.success)
			out.add("file of zero bytes");
		const g = call.k === "glob" ? call.pattern : call.include;
		if (result.success && g && /\[!?[^\]]-/.test(g) && matches(plan, call).length > 0) out.add("set with a range");
		if (result.success && g?.includes("{src/,}") && matches(plan, call).length > 0) out.add("braces with a slash");
		if (!result.success)
			out.add(
				call.k === "grep" && !validRegex(call.regex)
					? "invalid regex"
					: result.error?.startsWith("Permission")
						? plan.closed.includes(call.at)
							? "closed search folder"
							: plan.closed.some((c) => under(c, call.at))
								? "search path inside a closed folder"
								: plan.listOnly.some((l) => under(l, call.at))
									? "search path inside a list-only folder"
									: "unreadable file as grep's search path"
						: "missing folder"
			);
		if (!result.success) continue;
		const left = skipped(plan, call);
		const parent = (p: string) => p.slice(0, p.lastIndexOf("/"));
		const inListOnly = (p: string) => plan.listOnly.some((l) => full(l) === parent(p));
		const isFile = (p: string) => paths(plan).some((x) => full(x) === p) && !plan.closed.some((c) => full(c) === p);
		if (left.some((p) => plan.closed.some((c) => full(c) === p))) out.add("closed folder skipped");
		if (left.some((p) => !isFile(p) && inListOnly(p))) out.add("folder in a list-only folder skipped");
		if (call.k === "grep" && left.some((p) => isFile(p) && !plan.listOnly.some((l) => full(l) === p)))
			out.add("unreadable file skipped by grep");
		if (call.k === "grep" && left.some((p) => isFile(p) && inListOnly(p)))
			out.add("file in a list-only folder skipped by grep");
		if (call.k === "glob" && matches(plan, call).some(inListOnly)) out.add("file in a list-only folder listed by glob");
		if (plan.listOnly.includes(call.at)) out.add("list-only search folder");
		if (
			call.k === "glob" &&
			matches(plan, call).some((m) => plan.files.some((f) => f.kind === "locked" && full(f.path) === m))
		)
			out.add("unreadable file listed by glob");
		if (plan.files.some((f) => f.kind === "fifo" && (f.path === call.at || seen(plan, call.at, f.path))))
			out.add(
				plan.files.some((f) => f.kind === "fifo" && f.path === call.at) ? "pipe as search path" : "pipe in the tree"
			);
		const found = matches(plan, call);
		if (found.length === SHOWN) out.add("exactly 100 results");
		if (found.length > SHOWN) out.add(`${call.k} over 100 results`);
		if (found.length > 2 * SHOWN) out.add("over 200 results");
		if (found.some((m) => m.startsWith(`${ROOT}/d0/`))) out.add("file 22 folders down");
		if (plan.files.some((f) => f.path === call.at)) out.add("search path is a file");
		if (found.some((m) => m.endsWith(`: ${"y".repeat(LINE_CUT)}`))) out.add("line of exactly 200 characters");
		const rels = filesUnder(plan, call.at).map(([, rel]) => rel);
		const glob = call.k === "glob" ? call.pattern : call.include;
		if (glob !== undefined) {
			const test = call.k === "grep" ? includeMatches : globMatches;
			const hit = rels.filter((r) => test(glob, r));
			if (glob.startsWith("**/") && hit.some((r) => !r.includes("/")))
				out.add("**/ matches a file with no folder above");
			if (glob.includes("/**/") && hit.some((r) => globMatches(glob.replace("/**/", "/"), r)))
				out.add("/**/ matches no folder");
			if (hit.some((r) => /[+()$]/.test(r)) && /[+()$]/.test(glob)) out.add("regex characters in a name");
			if (rels.some((r) => !test(glob, r) && test(glob.toLowerCase(), r.toLowerCase())))
				out.add("a name that differs only in case");
			if (glob.includes("{") && hit.length > 0) out.add("braces");
			if (glob.includes("[!") && hit.length > 0) out.add("negated set");
			if (call.k === "grep" && glob.includes("/") && hit.length > 0) out.add("include with a folder");
			if (call.k === "grep" && !glob.includes("/") && hit.some((r) => r.includes("/")))
				out.add("include name in a subfolder");
		}
		if (call.k === "grep") {
			if (call.caseSensitive === undefined && found.length < matches(plan, { ...call, caseSensitive: false }).length)
				out.add("grep without case_sensitive, case differs");
			if (found.some((m) => m.endsWith("..."))) out.add("line over 200 characters");
			if (found.some((m) => m.endsWith(": "))) out.add("empty line matched");
			if (found.some((m) => /: (\s|.*\s$)/.test(m))) out.add("line with leading or trailing space");
		}
	}
	return [...out];
}

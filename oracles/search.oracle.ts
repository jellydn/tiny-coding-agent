/**
 * This oracle owns what the `grep` and `glob` tools return for a folder of
 * files outside any git repository: which files and lines they report, in
 * what order, and the truncation line under a long list. It owns
 * `src/tools/search-tools.ts`, `src/tools/search-utils.ts`, and the walks in
 * `src/tools/file-traversal.ts`.
 *
 * ```ts
 * globTool.execute({ pattern: "**\/*.ts", path })  // → every .ts file under path, top level included, sorted by path
 * globTool.execute({ pattern: "lib/f(1).ts", path }) // → lib/f(1).ts only: every character but * ? [ ] { } matches itself
 * grepTool.execute({ pattern: "hello", path })     // → "file:line: text" for each line with "hello", case exact
 * grepTool.execute({ pattern, path, include: "*.ts" })        // → only lines in files named *.ts, at any depth
 * grepTool.execute({ pattern, path, include: "src/**\/*.ts" }) // → only lines in files whose path under path matches
 * grepTool.execute({ pattern: "^$", path })        // → every empty line too, each line exactly as in the file
 * globTool.execute({ pattern: "*", path })         // → 300 files: the first 100, then "... (200 more results truncated)"
 * ```
 *
 * Why does `**\/*.ts` miss nothing at the top level? A glob that turns `**`
 * into `.*` and `/` into itself needs a folder before the file, so the
 * project's own `a.ts` is left out, and a project file count built on
 * `**\/*${ext}` (src/agents/file-analyzer.ts) is short.
 *
 * Two parts decide each answer. The match: a glob is read segment by
 * segment, with `*` and `?` inside one segment, `[ab]`, `[a-c]`, and `[!a]`
 * for one character (`x-y` a range, as Node's `path.matchesGlob`), `{a,b}`
 * for alternatives (at most 1024 patterns in all, or the call fails with
 * "Too many brace alternatives"), `**` for zero or more folders (one
 * or more at the end), and every other character for itself, case exact.
 * The list: every match under the search folder, sorted by path (then by
 * line for grep), with files under a hidden entry or `node_modules` left
 * out, and a link to a file counted as a file at the link's path, while a
 * link to a folder or to nothing, and a named pipe, are left out; the
 * output shows its first 100, counts the rest, and then names each closed
 * folder (and, for grep, each unreadable file) it could not read. A search
 * path that cannot be read gives "Permission denied".
 *
 * Laws. Same files as a glob: for every folder tree and glob, `glob` lists
 * exactly the files whose path under the search folder matches, sorted by
 * path (tool description: "Find files by glob pattern (e.g., **\/*.ts)";
 * decisions by Dung Huynh Duc (GitHub jellydn), 2026-12-05: case exact,
 * braces, sorted, no depth limit, a trailing `/**` lists only what is
 * inside, `[!a]` is any one character but `a`; decision by Dung Huynh
 * Duc (GitHub jellydn), 2026-12-06: links to files only). Every matching line: for every tree,
 * regex, and `include`, `grep` returns `path:line: text` for exactly the
 * lines the regex matches, empty ones included (a file of zero bytes has
 * none), each as it is in the file; `include` is applied before a file is
 * opened, so a locked search file it leaves out gives "No matches found.";
 * an `include` without `/` matches the file name at any depth, one with
 * `/` the path under the search folder; lines over 200 characters are cut
 * and end in `...`; case is exact unless `case_sensitive` is false (tool
 * description: "Returns matching lines with file paths and line numbers",
 * "(default: true)"; decisions by Dung Huynh Duc (GitHub jellydn),
 * 2026-12-05: `include` as above, lines shown exactly; 2026-12-06: a link
 * to a file is searched as that file). True truncation count: a list
 * longer than 100 shows its first 100 and the exact number left out
 * (search-utils.ts, formatResults; decision by Dung Huynh Duc (GitHub
 * jellydn), 2026-12-05: the count is exact). No error: `execute` returns a
 * result for every call; an invalid regex gives "Invalid regex pattern",
 * a missing folder "Path not found".
 *
 * How the oracle knows. Histories are up to eight files from a fixed set of
 * folders (case variants, a folder with `+` in its name, a hidden folder,
 * `node_modules`) and names (case variants, `+ ( ) $`), lines repeated up
 * to 150 times, with or without a final newline, sometimes a file 22
 * folders down and 150 more files, up to two links (to a file, to the
 * temp folder itself, or to nothing), and up to four calls from the top,
 * from `src`, from a missing folder, or from the file `src/a.ts`. The
 * model in `search-model.ts` computes each call's whole result from the
 * plan; its glob matcher agrees with Node's `path.matchesGlob` on every
 * generated pattern. The driver builds the tree in the OS temp folder,
 * calls each tool, and records each result with the folder written
 * `<root>`.
 *
 * A folder link named as the search path is followed (decisions by Dung
 * Huynh Duc (GitHub jellydn), 2026-12-09: ranges as Node, brace cap,
 * include first, zero bytes hold no line, folder link followed).
 *
 * Limits. Trees inside a git repository belong to the gitignore oracle.
 * Patterns never hold a `.` or `..` segment, a backslash, or nested braces.
 * Files are UTF-8 text with `\n` line ends. The only search path that is a
 * link is `ln`, a link to `src`. A folder swapped for a link between the
 * listing and the read is not covered: the agent runs locally with the
 * user's own permissions (decision by Dung Huynh Duc (GitHub jellydn),
 * 2026-12-09). The tools keep only the first 100 results; the memory this
 * saves is not observed. Unreadable files and folders are mode 000 and
 * need a test runner that is not root, which reads every file. A call that
 * gives no result within 5 s counts as one that threw. Warnings the tools
 * print are not observed. Not part of these laws for now (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06):
 * the tools' names, descriptions, and parameter schemas, and a read error
 * other than a permission error (a file that vanishes mid-search, an I/O
 * error), which no history can cause.
 */
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	closeSync,
	constants,
	mkdirSync,
	mkdtempSync,
	openSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import { globTool, grepTool } from "../src/tools/search-tools.js";
import {
	type Call,
	DIRS,
	expected,
	type History,
	historyArb,
	LINES,
	NAMES,
	type Plan,
	REGEXES,
	type Result,
	ROOT,
	reached,
	resolve,
	SKIPPED,
	searchPath,
	TOKENS,
} from "./search-model.js";

/** How long one call may take before the driver records that it never returned. */
const CALL_BOUND_MS = 5000;

// ---------------------------------------------------------------------------
// The driver: the real tools on a real folder. A throw is recorded, never swallowed.

async function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), "search-oracle-"));
	const toRoot = (text?: string) => text?.replaceAll(dir, ROOT);
	try {
		for (const f of plan.files) {
			mkdirSync(dirname(join(dir, f.path)), { recursive: true });
			if (f.kind === "fifo") execFileSync("mkfifo", [join(dir, f.path)]);
			else writeFileSync(join(dir, f.path), f.content);
		}
		for (const c of [...plan.closed, ...plan.listOnly]) mkdirSync(join(dir, c), { recursive: true });
		if (plan.searchLink) symlinkSync(join(dir, "src"), join(dir, "ln"));
		for (const k of plan.links) {
			mkdirSync(dirname(join(dir, k.path)), { recursive: true });
			const target = k.to === "file" ? join(dir, k.target.path) : k.to === "folder" ? dir : join(dir, "nowhere");
			symlinkSync(target, join(dir, k.path));
		}
		for (const f of plan.files) if (f.kind === "locked") chmodSync(join(dir, f.path), 0);
		// Deepest first, so each folder can still be reached when it is closed.
		const shut = [...plan.closed.map((c) => [c, 0] as const), ...plan.listOnly.map((l) => [l, 0o444] as const)];
		for (const [c, mode] of [...shut].sort(([a], [b]) => b.length - a.length)) chmodSync(join(dir, c), mode);
		for (const call of plan.calls) {
			const path = searchPath(call.at).replace(ROOT, dir);
			let timer: NodeJS.Timeout | undefined;
			try {
				const run =
					call.k === "glob"
						? globTool.execute({ pattern: call.pattern, path })
						: grepTool.execute({
								pattern: call.regex,
								path,
								...(call.caseSensitive === undefined ? {} : { case_sensitive: call.caseSensitive }),
								...(call.include === undefined ? {} : { include: call.include }),
							});
				const bound = new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new Error(`no result within ${CALL_BOUND_MS} ms`)), CALL_BOUND_MS);
				});
				const r = await Promise.race([run, bound]);
				observe("call", {
					success: r.success,
					...(r.output === undefined ? {} : { output: toRoot(r.output) }),
					...(r.error === undefined ? {} : { error: toRoot(r.error) }),
				} satisfies Result);
			} catch (error) {
				observe("threw", (error as Error).message);
				return;
			} finally {
				clearTimeout(timer);
			}
		}
	} finally {
		// Shallowest first, so each folder can be reached when it is opened again.
		for (const c of [...plan.closed, ...plan.listOnly].sort((a, b) => a.length - b.length))
			chmodSync(join(dir, c), 0o755);
		// A read still waiting on a pipe sees a writer come and go, so it ends.
		for (const f of plan.files)
			if (f.kind === "fifo") closeSync(openSync(join(dir, f.path), constants.O_RDWR | constants.O_NONBLOCK));
		rmSync(dir, { recursive: true, force: true });
	}
}

// ---------------------------------------------------------------------------
// The check: each law reads one part of each call's result.

const TRUNCATED = "\n\n... (";
const SKIP_AT = `\n\n${SKIPPED}`;
/** The output split into the result list (with its truncation line) and the lines that name what was skipped. */
const parts = (r: Result) => {
	const at = r.output?.indexOf(SKIP_AT) ?? -1;
	return at < 0
		? { main: r.output, skipped: null }
		: { main: r.output?.slice(0, at), skipped: r.output?.slice(at + 2) };
};
/** The listed results, before the truncation line, and what was skipped. */
const body = (r: Result) => {
	const { main, skipped } = parts(r);
	return { success: r.success, error: r.error, list: main?.split(TRUNCATED)[0], skipped };
};
/** The truncation line, or nothing. */
const tail = (r: Result) => {
	const { main } = parts(r);
	const at = main?.indexOf(TRUNCATED) ?? -1;
	return at < 0 ? null : main?.slice(at + 2);
};

const SAME = "same files as a glob";
const LINES_LAW = "every matching line";
const COUNT = "true truncation count";
const NO_ERROR = "no error";

interface Expected {
	results: Result[];
}
const model = (plan: Plan): Expected => ({ results: plan.calls.map((c) => expected(plan, c)) });

const calls = (trace: ReadonlyArray<Observation>) =>
	trace.filter((o) => o.checkpoint === "call").map((o) => o.value as Result);
const threw = (trace: ReadonlyArray<Observation>) => trace.find((o) => o.checkpoint === "threw");

/** Compares one view of each call of one kind (or every call) with the model's. */
const compare =
	(law: string, kind: Call["k"] | null, view: (r: Result) => unknown) =>
	(plan: Plan, trace: ReadonlyArray<Observation>) => {
		const want = model(plan).results;
		for (const [i, got] of calls(trace).entries()) {
			const call = plan.calls[i] as Call;
			if (kind !== null && call.k !== kind) continue;
			const verdict = differs(`call ${i} (${call.k})`, law, view(got), view(want[i] as Result));
			if (verdict) return verdict;
		}
		return pass;
	};

const checks = {
	[SAME]: compare(SAME, "glob", body),
	[LINES_LAW]: compare(LINES_LAW, "grep", body),
	[COUNT]: compare(COUNT, null, tail),
	[NO_ERROR]: (_plan: Plan, trace: ReadonlyArray<Observation>) =>
		differs("threw", NO_ERROR, threw(trace)?.value, undefined, "a call threw") ?? pass,
};

/** Every law first rejects a throw, so a crashing mutant fails each law, not only the no-error law. */
const checkFor = (law: keyof typeof checks) => (plan: Plan, trace: ReadonlyArray<Observation>) =>
	law !== NO_ERROR && threw(trace)
		? violation("threw", `a call threw: ${threw(trace)?.value}`, law)
		: checks[law](plan, trace);

// ---------------------------------------------------------------------------
// Constructed histories, one or more per state.

const d = (name: (typeof DIRS)[number]) => DIRS.indexOf(name);
const n = (name: (typeof NAMES)[number]) => NAMES.indexOf(name);
const l = (line: (typeof LINES)[number]) => LINES.indexOf(line);
const r = (regex: (typeof REGEXES)[number]) => REGEXES.indexOf(regex);
const seg = (...tokens: Array<(typeof TOKENS)[number]>) => tokens.map((t) => TOKENS.indexOf(t));
const glob = (...segments: Array<ReadonlyArray<number> | -1>) => ({ segments });
const file = (
	dir: (typeof DIRS)[number],
	name: (typeof NAMES)[number],
	lines: Array<(typeof LINES)[number]>,
	repeat = 1,
	/** 0: plain, 1: unreadable, 2: a named pipe. */
	kind = 0
) => ({
	dir: d(dir),
	name: n(name),
	lines: lines.map(l),
	repeat,
	newline: true,
	kind,
});
const globCall = (pattern: ReturnType<typeof glob>, at = 0) => ({ k: "glob" as const, pattern, at });
const grepCall = (
	regex: (typeof REGEXES)[number],
	cs: number,
	include: ReturnType<typeof glob> | null = null,
	at = 0
) => ({
	k: "grep" as const,
	regex: r(regex),
	cs,
	include,
	at,
});
const history = (extra: Partial<History>): History => ({
	files: [],
	deep: false,
	many: false,
	links: [],
	closed: [],
	listOnly: [],
	calls: [],
	searchLink: false,
	...extra,
});

const constructed = [
	{
		// src/deep is closed, src/a.ts unreadable: grep names both as skipped, glob lists src/a.ts and names src/deep.
		name: "closed and unreadable in the tree",
		enters: ["closed folder skipped", "unreadable file skipped by grep", "unreadable file listed by glob"],
		build: (): History =>
			history({
				files: [
					file("src", "a.ts", ["alpha"], 1, 1),
					file("lib", "a.ts", ["alpha"]),
					file("src/deep", "a.ts", ["alpha"]),
				],
				closed: [d("src/deep")],
				calls: [grepCall("alpha", 1), globCall(glob(-1))],
			}),
	},
	{
		// src can be listed, not entered: glob lists src/a.ts, grep skips it, both skip src/deep; inside src is denied.
		name: "list-only folder",
		enters: [
			"file in a list-only folder listed by glob",
			"file in a list-only folder skipped by grep",
			"folder in a list-only folder skipped",
			"list-only search folder",
			"search path inside a list-only folder",
		],
		build: (): History =>
			history({
				files: [file("src", "a.ts", ["alpha"]), file("src/deep", "a.ts", ["alpha"]), file("lib", "a.ts", ["alpha"])],
				listOnly: [d("src")],
				calls: [grepCall("alpha", 1), globCall(glob(-1)), globCall(glob(-1), 1), grepCall("alpha", 1, null, 3)],
			}),
	},
	{
		// src is closed: searching src, or a path inside it, is denied.
		name: "closed search paths",
		enters: ["closed search folder", "search path inside a closed folder"],
		build: (): History =>
			history({
				files: [file("src", "a.ts", ["alpha"])],
				closed: [d("src")],
				calls: [grepCall("alpha", 1, null, 1), globCall(glob(-1), 3)],
			}),
	},
	{
		// grep on an unreadable file is denied; glob still lists it.
		name: "unreadable search file",
		enters: ["unreadable file as grep's search path"],
		build: (): History =>
			history({
				files: [file("src", "a.ts", ["alpha"], 1, 1)],
				calls: [grepCall("alpha", 1, null, 3), globCall(glob(seg("a", ".ts")), 3)],
			}),
	},
	{
		// Named pipes in the tree and as the search path: both tools leave them out and return.
		name: "pipes",
		enters: ["pipe in the tree", "pipe as search path"],
		build: (): History =>
			history({
				files: [
					file("", "a.ts", ["alpha"]),
					file("lib", "b.TS", ["alpha"], 1, 2),
					file("src", "a.ts", ["alpha"], 1, 2),
				],
				calls: [grepCall("alpha", 1), globCall(glob(-1)), grepCall("alpha", 1, null, 3)],
			}),
	},
	{
		// lib/ab.ts links to a.ts, and src/x links to the temp folder itself; glob ** and grep alpha.
		name: "links",
		enters: ["link to a file listed", "folder link left out"],
		build: (): History =>
			history({
				files: [file("", "a.ts", ["alpha"])],
				links: [
					{ dir: d("lib"), name: n("ab.ts"), to: 0, pick: 0 },
					{ dir: d("src"), name: n("x"), to: 1, pick: 0 },
				],
				calls: [globCall(glob(-1)), grepCall("alpha", 1)],
			}),
	},
	{
		// $x.ts links to nothing: both tools leave it out.
		name: "broken link",
		enters: ["broken link left out"],
		build: (): History =>
			history({
				files: [file("", "a.ts", ["alpha"])],
				links: [{ dir: d(""), name: n("$x.ts"), to: 2, pick: 0 }],
				calls: [globCall(glob(-1)), grepCall("alpha", 1)],
			}),
	},
	{
		// A hidden folder, node_modules, a dotfile, a file 22 folders down, and a case variant, grep with no case_sensitive.
		name: "skipped and deep",
		enters: ["files the tools skip", "file 22 folders down", "grep without case_sensitive, case differs"],
		build: (): History =>
			history({
				deep: true,
				files: [
					file(".hidden", "a.ts", ["alpha"]),
					file("node_modules", "a.ts", ["alpha"]),
					file("", ".env", ["alpha"]),
					file("src", "A.ts", ["Alpha"]),
				],
				calls: [grepCall("alpha", 0)],
			}),
	},
	{
		// An invalid regex, and a glob from a folder that does not exist.
		name: "errors",
		enters: ["invalid regex", "missing folder"],
		build: (): History =>
			history({ files: [file("", "a.ts", ["alpha"])], calls: [grepCall("(", 1), globCall(glob(seg("*")), 2)] }),
	},
	{
		// One file with exactly 100 matching lines: no truncation line.
		name: "exactly 100",
		enters: ["exactly 100 results"],
		build: (): History => history({ files: [file("", "a.ts", ["alpha"], 100)], calls: [grepCall("alpha", 1)] }),
	},
	{
		// 150 files in many/ and one at the top: **/*.ts lists 151, top level included.
		name: "glob over 100",
		enters: ["glob over 100 results", "**/ matches a file with no folder above"],
		build: (): History =>
			history({ many: true, files: [file("", "a.ts", ["alpha"])], calls: [globCall(glob(-1, seg("*", ".ts")))] }),
	},
	{
		// 300 matching lines in one file and 150 in another: the count must be 350, across files.
		name: "grep over 200",
		enters: ["grep over 100 results", "over 200 results"],
		build: (): History =>
			history({
				files: [file("", "a.ts", ["alpha", "Alpha", "ALPHA beta"], 100), file("src", "a.ts", ["alpha"], 150)],
				calls: [grepCall("alpha", 2)],
			}),
	},
	{
		// src/**/*.ts must list src/a.ts, with no folder for ** to stand for.
		name: "globstar between",
		enters: ["/**/ matches no folder"],
		build: (): History =>
			history({ files: [file("src", "a.ts", ["alpha"])], calls: [globCall(glob(seg("src"), -1, seg("*", ".ts")))] }),
	},
	{
		// lib/a+b.ts and lib/f(1).ts beside the names a regex reading would match instead.
		name: "regex characters",
		enters: ["regex characters in a name"],
		build: (): History =>
			history({
				files: [
					file("lib", "a+b.ts", ["alpha"]),
					file("lib", "aab.ts", ["alpha"]),
					file("lib", "ab.ts", ["alpha"]),
					file("lib", "f(1).ts", ["alpha"]),
					file("lib", "f1.ts", ["alpha"]),
					file("lib", "$x.ts", ["alpha"]),
				],
				calls: [
					globCall(glob(seg("lib"), seg("a", "+", "b", ".ts"))),
					globCall(glob(seg("lib"), seg("f", "(1)", ".ts"))),
					globCall(glob(seg("lib"), seg("$x", ".ts"))),
				],
			}),
	},
	{
		// Sets after the first character of a segment, two sets in one segment, and ? that matches.
		name: "sets inside a segment",
		enters: ["negated set"],
		build: (): History =>
			history({
				files: [file("lib", "aab.ts", ["alpha"]), file("lib", "ab.ts", ["alpha"]), file("lib", "f1.ts", ["alpha"])],
				calls: [
					globCall(glob(seg("lib"), seg("a", "[!a]", "*"))),
					globCall(glob(seg("lib"), seg("[ab]", "[!a]", "*"))),
					globCall(glob(seg("lib"), seg("?", "?", ".ts"))),
				],
			}),
	},
	{
		// lib/a.ts beside lib/A.ts and Lib/a.ts: case is exact.
		name: "case",
		enters: ["a name that differs only in case"],
		build: (): History =>
			history({
				files: [file("lib", "a.ts", ["alpha"]), file("lib", "A.ts", ["alpha"]), file("Lib", "a.ts", ["alpha"])],
				calls: [globCall(glob(seg("lib"), seg("a", ".ts")))],
			}),
	},
	{
		// Braces and a negated set.
		name: "sets",
		enters: ["braces", "negated set"],
		build: (): History =>
			history({
				files: [file("", "a.ts", ["alpha"]), file("", "c.js", ["alpha"]), file("", "b.TS", ["alpha"])],
				calls: [globCall(glob(-1, seg("*", "{ts,js}"))), globCall(glob(seg("[!a]", "*")))],
			}),
	},
	{
		// include with a folder: src/* picks src/a.ts, not a.ts. Without a folder, *.ts picks both.
		name: "include path",
		enters: ["include with a folder", "include name in a subfolder"],
		build: (): History =>
			history({
				files: [file("", "a.ts", ["alpha"]), file("src", "a.ts", ["alpha"]), file("src", "c.js", ["alpha"])],
				calls: [grepCall("alpha", 1, glob(seg("src"), seg("*"))), grepCall("alpha", 1, glob(seg("*", ".ts")))],
			}),
	},
	{
		// A 250-character line, an empty line that ^$ matches, and lines with leading and trailing space.
		name: "long and empty lines",
		enters: ["line over 200 characters", "empty line matched", "line with leading or trailing space"],
		build: (): History =>
			history({
				files: [
					file("", "a.ts", ["x".repeat(250) as (typeof LINES)[number], "", "\talpha  "]),
					file("src", "a.ts", ["    beta"]),
				],
				calls: [grepCall("x*", 1), grepCall("^$", 1)],
			}),
	},
	{
		// grep with src/a.ts as the search path, a file with no final newline, and a line of exactly 200 characters.
		name: "file path, no final newline",
		enters: ["search path is a file", "file without a final newline", "line of exactly 200 characters"],
		build: (): History =>
			history({
				files: [{ ...file("src", "a.ts", ["alpha", "y".repeat(200) as (typeof LINES)[number]]), newline: false }],
				calls: [grepCall("alpha", 1, null, 3), grepCall("x*", 1, null, 3), globCall(glob(seg("a", ".ts")), 3)],
			}),
	},
	{
		// ln links to src: a call from ln lists src's files under ln; a call from the top leaves ln out.
		name: "folder link as search path",
		enters: ["folder link as search path"],
		build: (): History =>
			history({
				files: [file("src", "a.ts", ["alpha"]), file("src/deep", "a.ts", ["alpha"]), file("lib", "a.ts", ["alpha"])],
				searchLink: true,
				calls: [globCall(glob(-1), 4), grepCall("alpha", 1, null, 4), globCall(glob(-1))],
			}),
	},
	{
		// Eleven brace groups stand for 2048 patterns, over the cap; ten stand for exactly 1024, which still work.
		name: "too many brace alternatives",
		enters: ["too many brace alternatives"],
		build: (): History => {
			const four = seg("{a,src}", "{a,src}", "{a,src}", "{a,src}");
			return history({
				files: [file("", "a.ts", ["alpha"])],
				calls: [
					globCall(glob(four, four, seg("{ts,js}", "{ts,js}", "{ts,js}"))),
					grepCall("alpha", 1, glob(four, four, seg("{ts,js}", "{ts,js}", "{ts,js}"))),
					globCall(glob(four, four, seg("{ts,js}", "{ts,js}"))),
					globCall(glob(seg("{a,src}", "{a,src}", "{ts,js}", "*"))),
				],
			});
		},
	},
	{
		// src/a.ts cannot be read: grep from it with include *.js never opens it; with *.ts it is denied.
		name: "include before denial",
		enters: ["locked search file that include leaves out"],
		build: (): History =>
			history({
				files: [file("src", "a.ts", ["alpha"], 1, 1)],
				calls: [grepCall("alpha", 1, glob(seg("*", ".js")), 3), grepCall("alpha", 1, glob(seg("*", ".ts")), 3)],
			}),
	},
	{
		// A file of zero bytes holds no line; a file of one newline holds one empty line.
		name: "zero bytes",
		enters: ["file of zero bytes"],
		build: (): History =>
			history({
				files: [
					{ ...file("", "a.ts", []), newline: false },
					file("", "b.TS", []),
					{ ...file("src", "c.js", []), newline: false },
				],
				calls: [grepCall("^$", 1), grepCall("x*", 1, null, 1)],
			}),
	},
	{
		// [a-c] is a range, so - is not in it; [!a-c] is any other character; [0-9] a digit.
		name: "ranges",
		enters: ["set with a range"],
		build: (): History =>
			history({
				files: [
					file("", "a.ts", ["alpha"]),
					file("", "b.TS", ["alpha"]),
					file("", "c.js", ["alpha"]),
					file("", "f1.ts", ["alpha"]),
					file("", "x", ["alpha"]),
				],
				calls: [
					globCall(glob(seg("[a-c]", ".ts"))),
					globCall(glob(seg("f", "[0-9]", ".ts"))),
					globCall(glob(seg("[!a-c]", "*"))),
					grepCall("alpha", 1, glob(seg("[a-c]", "*"))),
				],
			}),
	},
	{
		// {src/,}a.ts is src/a.ts or a.ts.
		name: "slash in braces",
		enters: ["braces with a slash"],
		build: (): History =>
			history({
				files: [file("", "a.ts", ["alpha"]), file("src", "a.ts", ["alpha"]), file("lib", "a.ts", ["alpha"])],
				calls: [globCall(glob(seg("{src/,}", "a", ".ts"))), grepCall("alpha", 1, glob(seg("{src/,}", "a", ".ts")))],
			}),
	},
];

const STATES = [...new Set(constructed.flatMap((c) => c.enters))];

const shared = {
	histories: { arbitrary: historyArb, runs: 30, bases: 1, fixedSeeds: [20261205], states: STATES, constructed },
	resolve,
	reached,
	model,
	driver,
	timeout: 300_000,
} as const;

/** Rewrites each call result in the trace. */
const mapCalls = (trace: ReadonlyArray<Observation>, f: (r: Result) => Result) =>
	trace.map((o) => (o.checkpoint === "call" ? { ...o, value: f(o.value as Result) } : o));

oracleProperty({
	...shared,
	id: "search/same-files-as-glob",
	owns: [
		"src/tools/search-tools.ts",
		"src/tools/search-utils.ts",
		"src/tools/file-traversal.ts#searchFiles",
		"src/tools/file-traversal.ts#globFiles",
	],
	law: {
		statement:
			"For every folder tree and every glob of *, ?, [..], [!..], {..,..}, ** and plain characters, glob lists exactly the files, and links to files, whose path under the search folder matches, sorted by path, readable or not, then one 'Skipped (permission denied): <path>' line for each closed folder it would enter; a link to a folder or to nothing, and a named pipe or other special file, are left out; a search path that cannot be read gives 'Permission denied: <path>': * and ? never match /, ** stands for zero or more folders (one or more at the end), every other character matches only itself, case exact.",
		authority:
			"src/tools/search-tools.ts, glob description: 'Find files by glob pattern (e.g., **/*.ts)'; decisions by Dung Huynh Duc (GitHub jellydn), 2026-12-05: glob matches case exactly, supports braces, lists results sorted by path, and has no depth limit; a trailing /** lists only what is inside the folder; [!a] is one character other than a; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06: links to files are followed, links to folders and broken links are left out; decisions by Dung Huynh Duc (GitHub jellydn), 2026-12-06: special files are left out, an unreadable search path gives Permission denied, and what a call could not read is named in its output.",
		limits: "No . or .. segments, backslashes, or nested braces. Trees are outside any git repository.",
	},
	check: checkFor(SAME),
	calibrations: [
		{
			name: "top-level file left out",
			law: SAME,
			history: { constructed: "glob over 100" },
			corrupt: (trace) => mapCalls(trace, (x) => ({ ...x, output: x.output?.replace(`${ROOT}/a.ts\n`, "") })),
		},
	],
});

oracleProperty({
	...shared,
	id: "search/every-matching-line",
	owns: [
		"src/tools/search-tools.ts",
		"src/tools/search-utils.ts",
		"src/tools/file-traversal.ts#searchFiles",
		"src/tools/file-traversal.ts#globFiles",
	],
	law: {
		statement:
			"For every folder tree, regex and include glob, grep returns 'path:line: text' for exactly the lines the regex matches in files and in links to files (at the link's path), then one 'Skipped (permission denied): <path>' line for each unreadable file it would search and each closed folder it would enter; named pipes and other special files are left out; empty lines included, each line as it is in the file, sorted by path and line; an include without / matches the file name at any depth, one with / the path under the search folder; a line over 200 characters is cut to 200 and ends in '...'; case is exact unless case_sensitive is false.",
		authority:
			"src/tools/search-tools.ts, grep description: 'Returns matching lines with file paths and line numbers'; case_sensitive: '(default: true)'; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: an include without / matches the file name at any depth, one with / the path under the search folder; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: each line is shown exactly, not trimmed; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06: links to files are followed, links to folders and broken links are left out; decisions by Dung Huynh Duc (GitHub jellydn), 2026-12-06: special files are left out, an unreadable search path gives Permission denied, and what a call could not read is named in its output.",
		limits: "UTF-8 files with \\n line ends. Trees are outside any git repository.",
	},
	check: checkFor(LINES_LAW),
	calibrations: [
		{
			name: "case ignored",
			law: LINES_LAW,
			history: { constructed: "skipped and deep" },
			corrupt: (trace) => mapCalls(trace, (x) => ({ ...x, output: `${x.output}\n${ROOT}/src/A.ts:1: Alpha` })),
		},
	],
});

oracleProperty({
	...shared,
	id: "search/true-truncation-count",
	owns: [
		"src/tools/search-tools.ts",
		"src/tools/search-utils.ts",
		"src/tools/file-traversal.ts#searchFiles",
		"src/tools/file-traversal.ts#globFiles",
	],
	law: {
		statement:
			"For every grep or glob call with more than 100 results, the output shows the first 100, then '... (N more results truncated)' with N the exact number left out; with 100 or fewer, no such line.",
		authority:
			"src/tools/search-utils.ts, formatResults: '... (N more results truncated)'; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: the count is exact.",
		limits: "At most about 600 results per call.",
	},
	check: checkFor(COUNT),
	calibrations: [
		{
			name: "count capped at 200 found",
			law: COUNT,
			history: { constructed: "grep over 200" },
			corrupt: (trace) => mapCalls(trace, (x) => ({ ...x, output: x.output?.replace(/\(\d+ more/, "(100 more") })),
		},
	],
});

oracleProperty({
	...shared,
	id: "search/no-error",
	owns: [
		"src/tools/search-tools.ts",
		"src/tools/search-utils.ts",
		"src/tools/file-traversal.ts#searchFiles",
		"src/tools/file-traversal.ts#globFiles",
	],
	law: {
		statement:
			"For every grep or glob call, on every tree, including unreadable files and folders and named pipes, execute returns a result and never throws.",
		authority:
			"src/tools/search-tools.ts: execute returns a ToolResult; AGENTS.md, Error Handling: 'Return structured results, never throw for expected failures'.",
		limits:
			"The folder is not changed while a call runs. Read errors other than permission errors, and the tools' parameter schemas, are not covered for now (Decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06).",
	},
	check: checkFor(NO_ERROR),
	calibrations: [
		{
			name: "a call throws",
			law: NO_ERROR,
			history: { constructed: "errors" },
			corrupt: (trace) => [...trace, { checkpoint: "threw", value: "boom" }],
		},
	],
});

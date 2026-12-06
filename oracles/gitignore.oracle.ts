/**
 * This oracle owns the promise that the `grep` and `glob` tools skip exactly
 * the files git ignores, checked on the file list each tool returns, and
 * that `read_file` refuses only relative paths to them. It owns
 * `src/tools/gitignore.ts`, the search walks in `src/tools/file-traversal.ts`
 * (`searchFiles`, `globFiles`), and `readFileTool`.
 *
 * ```ts
 * grepTool.execute({ pattern: ".", path })  // → one line from every file git keeps under path, no other file
 * globTool.execute({ pattern: "**", path }) // → every file git keeps under path, no other file
 * globTool.execute({ pattern: "**", path }) // → the same list wherever the project folder lives
 * grepTool.execute({ pattern: ".", path: "<project>/src" }) // → git's kept files under src/, relative rules intact
 * globTool.execute({ pattern: "**", path }) // → every file, when path is in no git work tree
 * readFileTool.execute({ path: "dist/a.js" })  // → refused when git ignores dist/a.js
 * readFileTool.execute({ path: "/abs/dist/a.js" }) // → the file's text, ignored or not
 * either search tool, any .gitignore text     // → success: true
 * ```
 *
 * The easy mistake is to treat a `.gitignore` line as a regular expression
 * over whatever path is at hand. A project checked out at `~/code/build`
 * with the rule `build` keeps every file in git, because git matches rules
 * against paths relative to the `.gitignore` that holds them; a matcher fed
 * absolute paths hides the whole project. The same slip makes `/dist` match
 * nothing, makes a rule in `src/.gitignore` anchor to the wrong folder, and
 * lets one unparsable line throw away its whole file.
 *
 * Three parts decide the answer. The rule base: each `.gitignore` folder
 * owns its rules, and a rule with a slash at its start or middle is anchored
 * there, while a rule without one matches a name at any depth below it. The
 * decision: the last matching rule wins, a deeper `.gitignore` overrides a
 * shallower one, and a file inside an ignored folder cannot be re-included.
 * The case setting: `core.ignoreCase` of the repository decides whether
 * letters fold.
 *
 * Laws. Same files as git: for every project in a git work tree, every set
 * of `.gitignore` files in its folders, and every `core.ignoreCase`, a search
 * from the project root returns exactly the files git keeps (ADR 009: "The
 * `grep` and `glob` tools respect `.gitignore` patterns"; gitignore(5),
 * PATTERN FORMAT; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05:
 * matching follows the repository's `core.ignoreCase`). Location: for every
 * folder name that holds the project and every `.gitignore` in that folder,
 * outside the work tree, the result is the one git gives (gitignore(5):
 * patterns "match relative to the location of the `.gitignore` file", read
 * "up to the top-level of the working tree"; decision by Dung Huynh Duc
 * (GitHub jellydn), 2026-12-05: reading stops at the repository root;
 * decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: outside any git
 * repository no `.gitignore` applies, so both tools return every file).
 * Subfolder search: for every search folder inside the project, the tools
 * return git's kept files under that folder, relative to it. No error: for
 * every `.gitignore` text, both tools return `success: true`. read_file: for
 * every file in a git work tree, a relative path is refused exactly when git
 * ignores the file, and an absolute path is read (the tool's own message,
 * "Use absolute path to read outside the repo"; decision by Dung Huynh Duc
 * (GitHub jellydn), 2026-12-05: absolute paths are always read). Where git is
 * surprising, the laws follow git: a class `[x-a]` holds its first bound,
 * an unclosed `[` makes its line match nothing, under `core.ignoreCase`
 * an escaped capital (`\A`) matches nothing, and a class takes all twelve
 * POSIX names, such as `[[:digit:]]`, where under `core.ignoreCase`
 * `[:upper:]` and `[:lower:]` hold every letter (decision by Dung Huynh Duc
 * (GitHub jellydn), 2026-12-06: named classes work as in git). A `.git`
 * that git refuses, a pointer to a missing folder or a file with no
 * `gitdir:` line, is no repository: no `.gitignore` applies (decision by
 * Dung Huynh Duc (GitHub jellydn), 2026-12-06).
 *
 * How the oracle knows. Histories are structured projects: file names and
 * rules built from a small alphabet (`a b A x # ! - 1` and space), with
 * escapes, `*`, `?`, `[lo-hi]` classes, `[[:name:]]` classes, `**`, negation, directory-only rules,
 * trailing spaces, comment and blank lines, and unclosed `[`. Most rules are
 * copied from the project's own paths and then rewritten character by
 * character, so they match often. The repository records `core.ignoreCase`
 * in each of git's boolean spellings, sometimes beside the same key in
 * another section, and `.git` is sometimes a worktree's `gitdir:` file. The model in
 * `gitignore-model.ts` decides git's answer from that structure without
 * parsing a line or building a regular expression; it was reconstructed
 * against real `git ls-files --others --exclude-standard` on 2,500 random
 * projects. The driver builds the project in a fresh git work tree under
 * the OS temp folder (or, for read_file, under the working folder, since a
 * Vitest worker cannot change it), runs the real tools, and records each
 * tool's file list relative to the search folder, or whether read_file
 * succeeded. The check compares them with the model's.
 *
 * Limits. Hidden entries and `node_modules` never appear: both tools skip
 * them as policy (file-traversal.ts), so histories do not generate them.
 * `.git/info/exclude` and `core.excludesFile` are not part of the promise.
 * Result caps are out of reach: projects hold at most 12 files.
 */

import { join, relative } from "node:path";
import { differs, type Observation, oracleProperty, pass } from "@tanstack/oracles";
import { readFileTool } from "../src/tools/file-tools.js";
import { globTool, grepTool } from "../src/tools/search-tools.js";
import {
	explain,
	type History,
	historyArb,
	inWorkTree,
	keptFiles,
	type Member,
	type Plan,
	type PosixName,
	type Rule,
	resolve,
	ruleMatches,
	type Token,
} from "./gitignore-model.js";
import { buildProject } from "./gitignore-project.js";

/** What a caller sees from one tool: success and the files it reported, relative to the search folder. */
type ToolView = { success: true; files: string[] } | { success: false; error: string };

function grepFiles(output: string, search: string): string[] {
	if (output === "No matches found.") return [];
	const files = output
		.split("\n")
		.map((line) => /^(.*):\d+: /.exec(line)?.[1])
		.filter((path): path is string => path !== undefined)
		.map((path) => relative(search, path));
	return [...new Set(files)].sort();
}

function globFilesOf(output: string, search: string): string[] {
	if (output === "No matching files found.") return [];
	return output
		.split("\n")
		.filter(Boolean)
		.map((path) => relative(search, path))
		.sort();
}

/**
 * The driver: a real git work tree, the real tools, one observation per
 * tool. A thrown error is recorded, never swallowed, so a crash is a
 * violation rather than a kill the check cannot see.
 */
async function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void): Promise<void> {
	const project = buildProject(plan);
	try {
		for (const tool of ["grep", "glob"] as const) {
			try {
				const result =
					tool === "grep"
						? await grepTool.execute({ pattern: ".", path: project.search })
						: await globTool.execute({ pattern: "**", path: project.search });
				const view: ToolView = result.success
					? {
							success: true,
							files:
								tool === "grep"
									? grepFiles(result.output ?? "", project.search)
									: globFilesOf(result.output ?? "", project.search),
						}
					: { success: false, error: result.error ?? "" };
				observe(tool, view);
			} catch (error) {
				observe(tool, { success: false, error: `threw: ${(error as Error).message}` });
			}
		}
	} finally {
		project.dispose();
	}
}

const toolView = (trace: ReadonlyArray<Observation>, tool: string) => trace.find((o) => o.checkpoint === tool)?.value;

function checkFiles(law: string) {
	return (_plan: Plan, trace: ReadonlyArray<Observation>, expected: ToolView) =>
		differs("grep", law, toolView(trace, "grep"), expected, "grep returned other files than git keeps") ??
		differs("glob", law, toolView(trace, "glob"), expected, "glob returned other files than git keeps") ??
		pass;
}

const modelFiles = (plan: Plan): ToolView => ({ success: true, files: keptFiles(plan) });

/** Drops the first file a tool reported: a tool that hides one kept file. */
function hideFirstFile(trace: ReadonlyArray<Observation>) {
	return trace.map((o) => {
		const view = o.value as ToolView;
		return o.checkpoint === "grep" && view.success ? { ...o, value: { ...view, files: view.files.slice(1) } } : o;
	});
}

// ---------------------------------------------------------------------------
// Building blocks for constructed histories

type Ch = "a" | "b" | "A" | "x" | "#" | "!" | " " | "\\" | "-" | "1" | "]" | ":" | "^";
const lit = (c: Ch, esc = false): Token => ({ k: "lit", c, esc });
const star: Token = { k: "star" };
const seg = (...toks: Token[]) => ({ globstar: false, toks });
function rule(parts: ReturnType<typeof seg>[], options: Partial<Omit<Rule, "parts">> = {}): Rule {
	return { neg: false, lead: false, dirOnly: false, trail: false, ...options, parts };
}
const name = (s: string) => [...s] as Ch[];
/** A set of one `[:name:]`, negated when `neg`. */
const posix = (n: PosixName, neg = false): Token => ({
	k: "set",
	neg,
	caret: false,
	members: [{ m: "posix", name: n }],
});
const path = (...names: string[]) => names.map(name);

/** A generated project with a chosen file first (so it survives conflicts) and a chosen `.gitignore` set. */
function withProject(
	base: History,
	files: ReturnType<typeof path>[],
	ignores: { dir: ReturnType<typeof path>; rules: Rule[]; comments?: boolean }[],
	extra: Partial<History> = {}
): History {
	return {
		...base,
		files: [...files, ...base.files].slice(0, 12),
		ignores: ignores.map((ig) => ({ comments: false, raw: [], ...ig })),
		// A sound `.git` unless the history says otherwise.
		config: { ...base.config, broken: 0, noConfig: false },
		...extra,
	};
}

// The grammar always draws a token for a segment; `normalizeRule` drops it for a globstar.
const globstar = { globstar: true, toks: [star] };
const isAnchored = (r: Rule) => r.lead || r.parts.length > 1;

/** The same plan with every whole-segment `**` read as a single `*`. */
function withoutGlobstars(plan: Plan): Plan {
	const flat = (r: Rule): Rule => ({ ...r, parts: r.parts.map((p) => (p.globstar ? seg(star) : p)) });
	return { ...plan, ignores: plan.ignores.map((ig) => ({ ...ig, rules: ig.rules.map(flat) })) };
}

/** Whether a rule in a nested `.gitignore` names that folder itself, beside files inside it. */
function namesOwnFolder(plan: Plan): boolean {
	return plan.ignores.some((ig) => {
		const name = ig.dir.split("/").at(-1) as string;
		return (
			ig.dir !== "" &&
			plan.files.some((f) => f.startsWith(`${ig.dir}/`)) &&
			ig.rules.some((r) => !r.neg && !isAnchored(r) && ruleMatches(r, [name], true, plan.ignoreCase))
		);
	});
}
const decisions = (plan: Plan) => plan.files.map((f) => explain(plan, f));

/** The states the same-files law depends on, read from the plan through the model. */
function sameFilesStates(plan: Plan): string[] {
	if (!inWorkTree(plan))
		return plan.files.some((f) => explain(plan, f).ignored) ? ["broken .git, a rule would hide a file"] : [];
	const ds = decisions(plan);
	const states: string[] = [];
	if (ds.some((d) => d.ignored && d.by && isAnchored(d.by.rule))) states.push("anchored rule ignores");
	if (ds.some((d) => d.by && d.by.dir !== "")) states.push("nested .gitignore decides");
	if (ds.some((d) => !d.ignored && d.by?.rule.neg)) states.push("negation re-includes");
	if (ds.some((d) => d.viaFolder)) states.push("inside ignored folder");
	if (plan.ignoreCase && JSON.stringify(keptFiles(plan)) !== JSON.stringify(keptFiles({ ...plan, ignoreCase: false })))
		states.push("case folds");
	const broken = plan.ignores.filter((ig) =>
		ig.rules.some((r) => r.parts.some((p) => p.toks.some((t) => t.k === "open")))
	);
	if (broken.some((ig) => ds.some((d) => d.ignored && d.by?.dir === ig.dir)))
		states.push("unclosed [ beside a working rule");
	if (
		ds.some(
			(d) =>
				d.ignored && d.by?.rule.parts[0]?.toks[0]?.k === "lit" && (d.by.rule.parts[0].toks[0] as { esc: boolean }).esc
		)
	)
		states.push("escaped literal ignores");
	// A rule ending in `\\` and trailing spaces: the backslash is escaped, so the spaces are dropped.
	if (
		ds.some(
			(d) =>
				d.ignored &&
				d.by?.rule.trail &&
				d.by.rule.parts.at(-1)?.toks.at(-1)?.k === "lit" &&
				(d.by.rule.parts.at(-1)?.toks.at(-1) as { c: string }).c === "\\"
		)
	)
		states.push("trailing spaces after an escaped backslash");
	const setWith = (d: (typeof ds)[number], m: string) =>
		d.by?.rule.parts.some((p) => p.toks.some((t) => t.k === "set" && t.members.some((x) => x.m === m)));
	if (ds.some((d) => d.ignored && setWith(d, "posix"))) states.push("named class ignores");
	if (
		plan.ignores.some((ig) =>
			ig.rules.some((r) =>
				r.parts.some((p) => p.toks.some((t) => t.k === "set" && t.members.some((x) => x.m === "unknown")))
			)
		)
	)
		states.push("unknown class name");
	if (ds.some((d) => d.ignored && setWith(d, "colon"))) states.push("[: without :] ignores");
	// The written spelling of core.ignoreCase decides: folding would change the kept files.
	const folds =
		JSON.stringify(keptFiles({ ...plan, ignoreCase: true })) !==
		JSON.stringify(keptFiles({ ...plan, ignoreCase: false }));
	if (folds && !plan.ignoreCase && plan.config.spelling % 6 !== 5) states.push("written false keeps case");
	if (folds && plan.ignoreCase && plan.config.spelling % 6 === 4) states.push("key without a value folds");
	if (folds && plan.config.noConfig) states.push("repository without config");
	if (JSON.stringify(keptFiles(plan)) !== JSON.stringify(keptFiles(withoutGlobstars(plan))))
		states.push("globstar spans zero or several folders");
	if (namesOwnFolder(plan)) states.push("a rule names its own .gitignore folder");
	if (plan.ignores.some((ig) => ig.text.includes("#a\n")) && plan.files.some((f) => f.split("/").includes("#a")))
		states.push("comment line beside a file it would name");
	if (ds.some((d) => d.by?.rule.dirOnly)) states.push("directory-only rule decides");
	if (ds.some((d) => d.by?.rule.parts.some((p) => p.globstar))) states.push("globstar decides");
	return states;
}

const SAME_FILES = "same files as git";

oracleProperty({
	id: "gitignore/same-files-as-git",
	owns: ["src/tools/gitignore.ts", "src/tools/file-traversal.ts#searchFiles", "src/tools/file-traversal.ts#globFiles"],
	law: {
		statement:
			"For every project in a git work tree, every set of .gitignore files in its folders, and every core.ignoreCase, grep and glob searching from the project root return exactly the files git keeps; under a broken .git, every file.",
		authority:
			"docs/adr/009-tool-confirmation.md, Gitignore Integration; gitignore(5), PATTERN FORMAT; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: matching follows the repository's core.ignoreCase; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06: all twelve named classes work as in git; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06: a .git git refuses (a pointer to a missing folder, or no gitdir: line) is no repository, so no .gitignore applies.",
		limits:
			"No hidden entries or node_modules (the tools skip them as policy); .git/info/exclude and core.excludesFile are not part of the promise; at most 12 files, below the result caps.",
	},
	histories: {
		arbitrary: historyArb({ location: false, searchFolder: false, raw: false }),
		runs: 25,
		bases: 2,
		fixedSeeds: [20261205],
		states: [
			"anchored rule ignores",
			"nested .gitignore decides",
			"negation re-includes",
			"inside ignored folder",
			"case folds",
			"unclosed [ beside a working rule",
			"escaped literal ignores",
			"globstar spans zero or several folders",
			"a rule names its own .gitignore folder",
			"comment line beside a file it would name",
			"trailing spaces after an escaped backslash",
			"named class ignores",
			"written false keeps case",
			"key without a value folds",
			"unknown class name",
			"[: without :] ignores",
			"broken .git, a rule would hide a file",
			"repository without config",
		],
		measured: ["directory-only rule decides", "globstar decides"],
		constructed: [
			{
				// `/b` ignores the top-level folder b and nothing deeper.
				name: "root-anchored folder",
				enters: ["anchored rule ignores", "inside ignored folder"],
				build: (base: History): History =>
					withProject(
						base,
						[path("b", "a"), path("x", "b", "a")],
						[{ dir: [], rules: [rule([seg(lit("b"))], { lead: true })] }]
					),
			},
			{
				// `a/.gitignore` holds `b`, which ignores a/b but not a top-level b.
				name: "nested rule",
				enters: ["nested .gitignore decides"],
				build: (base: History): History =>
					withProject(base, [path("a", "b"), path("b")], [{ dir: [name("a")], rules: [rule([seg(lit("b"))])] }]),
			},
			{
				// `b*` then `!bx`: bx is kept, ba is not.
				name: "re-include",
				enters: ["negation re-includes"],
				build: (base: History): History =>
					withProject(
						base,
						[path("bx"), path("ba")],
						[{ dir: [], rules: [rule([seg(lit("b"), star)]), rule([seg(lit("b"), lit("x"))], { neg: true })] }]
					),
			},
			{
				// Under core.ignoreCase, `a` ignores A.
				name: "case fold",
				enters: ["case folds"],
				build: (base: History): History =>
					withProject(base, [path("A"), path("b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						ignoreCase: true,
					}),
			},
			{
				// `.git` is a worktree's `gitdir:` file; core.ignoreCase in the real git folder still makes `a` ignore A.
				name: "worktree case fold",
				enters: ["case folds"],
				build: (base: History): History =>
					withProject(base, [path("A"), path("b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						ignoreCase: true,
						config: { spelling: 0, noise: false, gitFile: true, broken: 0, plain: 0, noConfig: false },
					}),
			},
			{
				// `a[b` matches nothing, not even ab; `b` on the next line still works.
				name: "unclosed bracket",
				enters: ["unclosed [ beside a working rule"],
				build: (base: History): History =>
					withProject(
						base,
						[path("ab"), path("b")],
						[{ dir: [], rules: [rule([seg(lit("a"), { k: "open", rest: ["b"] })]), rule([seg(lit("b"))])] }]
					),
			},
			{
				// `a/**/b` ignores a/b: the globstar spans zero folders.
				name: "globstar spans folders",
				enters: ["globstar spans zero or several folders"],
				build: (base: History): History =>
					withProject(
						base,
						[path("a", "b"), path("x", "b")],
						[{ dir: [], rules: [rule([seg(lit("a")), globstar, seg(lit("b"))])] }]
					),
			},
			{
				// `a/.gitignore` holds `a`: it ignores a/a, but never the folder a itself.
				name: "rule names its own folder",
				enters: ["a rule names its own .gitignore folder"],
				build: (base: History): History =>
					withProject(base, [path("a", "a"), path("a", "b")], [{ dir: [name("a")], rules: [rule([seg(lit("a"))])] }]),
			},
			{
				// The comment line `#a` names nothing, so the file #a stays.
				name: "comment line",
				enters: ["comment line beside a file it would name"],
				build: (base: History): History =>
					withProject(base, [path("#a"), path("b")], [{ dir: [], rules: [rule([seg(lit("b"))])], comments: true }]),
			},
			{
				// `\#` ignores the file named #, not a comment.
				name: "escaped hash",
				enters: ["escaped literal ignores"],
				build: (base: History): History =>
					withProject(base, [path("#"), path("a")], [{ dir: [], rules: [rule([seg(lit("#", true))])] }]),
			},
			{
				// `\\` and two trailing spaces: the backslash is escaped, so git drops the spaces and ignores the folder `\`.
				name: "escaped backslash, trailing spaces",
				enters: ["trailing spaces after an escaped backslash"],
				build: (base: History): History =>
					withProject(
						base,
						[path("\\", "a"), path("a")],
						[{ dir: [], rules: [rule([seg(lit("\\"))], { trail: true })] }]
					),
			},
			{
				// `[[:digit:]]` ignores the file 1 and keeps a.
				name: "named class",
				enters: ["named class ignores"],
				build: (base: History): History =>
					withProject(base, [path("1"), path("a")], [{ dir: [], rules: [rule([seg(posix("digit"))])] }]),
			},
			{
				// Each of the twelve names, behind its own two-letter prefix, decides one file (`[![:cntrl:]]` ignores a).
				name: "all twelve class names",
				enters: ["named class ignores"],
				build: (base: History): History => {
					const cases: [string, Token, string][] = [
						["aa", posix("alnum"), "1"],
						["ab", posix("alpha"), "a"],
						["ax", posix("blank"), " "],
						["aA", posix("cntrl", true), "a"],
						["ba", posix("digit"), "1"],
						["bb", posix("graph"), "#"],
						["bx", posix("lower"), "a"],
						["bA", posix("print"), " "],
						["xa", posix("punct"), "-"],
						["xb", posix("space"), " "],
						["xx", posix("upper"), "A"],
						["xA", posix("xdigit"), "a"],
					];
					const rules = cases.map(([pre, t]) => rule([seg(...[...pre].map((c) => lit(c as Ch)), t)]));
					return withProject(
						base,
						cases.map(([pre, , c]) => path(pre + c)),
						[0, 4, 8].map((k) => ({ dir: [], rules: rules.slice(k, k + 4) })),
						{ ignoreCase: false }
					);
				},
			},
			{
				// `.git` points at a missing folder: git refuses it, so `a` hides nothing.
				name: "broken .git pointer",
				enters: ["broken .git, a rule would hide a file"],
				build: (base: History): History =>
					withProject(base, [path("a"), path("b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						config: { spelling: 0, noise: false, gitFile: true, broken: 1, plain: 0, noConfig: false },
					}),
			},
			{
				// `.git` is a file with no `gitdir:` line: no repository, so `a` hides nothing.
				name: "no gitdir line",
				enters: ["broken .git, a rule would hide a file"],
				build: (base: History): History =>
					withProject(base, [path("a"), path("b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						config: { spelling: 0, noise: false, gitFile: true, broken: 2, plain: 0, noConfig: false },
					}),
			},
			{
				// `.git` points at an empty folder, not a git folder: git refuses it, so `a` hides nothing.
				name: "pointer to a plain folder",
				enters: ["broken .git, a rule would hide a file"],
				build: (base: History): History =>
					withProject(base, [path("a"), path("b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						config: { spelling: 0, noise: false, gitFile: true, broken: 3, plain: 0, noConfig: false },
					}),
			},
			{
				// `.git` points at a folder without HEAD, not a git folder: git refuses it, so `a` hides nothing.
				name: "pointer to a folder without HEAD",
				enters: ["broken .git, a rule would hide a file"],
				build: (base: History): History =>
					withProject(base, [path("a"), path("b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						config: { spelling: 0, noise: false, gitFile: true, broken: 3, plain: 6, noConfig: false },
					}),
			},
			{
				// `.git` points at a folder without objects, not a git folder: git refuses it, so `a` hides nothing.
				name: "pointer to a folder without objects",
				enters: ["broken .git, a rule would hide a file"],
				build: (base: History): History =>
					withProject(base, [path("a"), path("b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						config: { spelling: 0, noise: false, gitFile: true, broken: 3, plain: 5, noConfig: false },
					}),
			},
			{
				// `.git` points at a folder without refs, not a git folder: git refuses it, so `a` hides nothing.
				name: "pointer to a folder without refs",
				enters: ["broken .git, a rule would hide a file"],
				build: (base: History): History =>
					withProject(base, [path("a"), path("b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						config: { spelling: 0, noise: false, gitFile: true, broken: 3, plain: 3, noConfig: false },
					}),
			},
			{
				// No config file: git reads core.ignoreCase as false, so `a` keeps A.
				name: "repository without config",
				enters: ["repository without config"],
				build: (base: History): History =>
					withProject(base, [path("A"), path("b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						ignoreCase: true,
						config: { spelling: 0, noise: false, gitFile: false, broken: 0, plain: 0, noConfig: true },
					}),
			},
			{
				// Set syntax at its edges, each rule behind its own prefix so it decides one file:
				// `]` first, `!` after the negation, a `:` before a name, `[:` without `:]`, an
				// unknown name (matches nothing), an escaped `]`, and a range ending in an escaped `]` or a plain `1`.
				name: "set syntax",
				enters: ["named class ignores", "[: without :] ignores", "unknown class name"],
				build: (base: History): History => {
					const set = (neg: boolean, ...members: Member[]): Token => ({ k: "set", neg, caret: false, members });
					const ch = (c: Extract<Member, { m: "lit" }>["c"], esc = false): Member => ({ m: "lit", c, esc });
					const cases: [string, Token, string][] = [
						["a", set(false, ch("]")), "]"],
						["b", set(true, ch("x")), "!"],
						["x", set(false, ch("a"), ch(":"), { m: "posix", name: "digit" }), "1"],
						["A", set(false, { m: "colon", text: ["a"] }), ":"],
						["bb", set(false, { m: "colon", text: [] }), ":"],
						["xx", set(false, ch("]"), { m: "posix", name: "digit" }), "1"],
						["Ax", set(true, { m: "unknown" }), "a"],
						["ab", set(false, ch("]", true)), "]"],
						["bA", set(false, { m: "range", lo: "#", hi: "]", escLo: false, escHi: true }), "]"],
						["xA", set(false, { m: "range", lo: "#", hi: "1", escLo: false, escHi: false }), "1"],
					];
					const rules = cases.map(([pre, t]) => rule([seg(...[...pre].map((c) => lit(c as Ch)), t)]));
					return withProject(
						base,
						cases.map(([pre, , c]) => path(pre + c)),
						[0, 4, 8].map((k) => ({ dir: [], rules: rules.slice(k, k + 4) })),
						{ ignoreCase: false }
					);
				},
			},
			{
				// Under core.ignoreCase, `[[:upper:]]` ignores a, and `b[[:digit:]]` still keeps ba.
				name: "case classes under ignoreCase",
				enters: ["named class ignores", "case folds"],
				build: (base: History): History =>
					withProject(
						base,
						[path("a"), path("ba"), path("1")],
						[{ dir: [], rules: [rule([seg(posix("upper"))]), rule([seg(lit("b"), posix("digit"))])] }],
						{ ignoreCase: true }
					),
			},
			{
				// `a**` and `**b` are one star beside a letter: they ignore the file a itself and xb; `?x` ignores bx.
				name: "stars beside a letter",
				enters: [],
				build: (base: History): History =>
					withProject(
						base,
						[path("a"), path("xb"), path("bx"), path("x")],
						[
							{
								dir: [],
								rules: [
									rule([seg(lit("a"), star, star)]),
									rule([seg(star, star, lit("b"))]),
									rule([seg({ k: "any" }, lit("x"))]),
								],
							},
						]
					),
			},
			{
				// Under core.ignoreCase, `[A-A]` ignores a: the capital of a falls in the range.
				name: "case-folded range",
				enters: ["case folds"],
				build: (base: History): History =>
					withProject(
						base,
						[path("a"), path("b")],
						[
							{
								dir: [],
								rules: [rule([seg({ k: "class", neg: false, lo: "A", hi: "A", caret: false, escLo: false })])],
							},
						],
						{ ignoreCase: true }
					),
			},
			{
				// `ignorecase = false` written out: `a` keeps A.
				name: "written false",
				enters: ["written false keeps case"],
				build: (base: History): History =>
					withProject(base, [path("A"), path("b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						ignoreCase: false,
						config: { spelling: 0, noise: false, gitFile: false, broken: 0, plain: 0, noConfig: false },
					}),
			},
			{
				// The key `ignorecase` with no value means true: `a` ignores A.
				name: "key without a value",
				enters: ["key without a value folds", "case folds"],
				build: (base: History): History =>
					withProject(base, [path("A"), path("b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						ignoreCase: true,
						config: { spelling: 4, noise: false, gitFile: false, broken: 0, plain: 0, noConfig: false },
					}),
			},
		],
	},
	resolve,
	reached: (plan) => sameFilesStates(plan),
	model: modelFiles,
	driver,
	check: checkFiles(SAME_FILES),
	calibrations: [
		{
			name: "a tool hides one kept file",
			law: SAME_FILES,
			history: { constructed: "nested rule" },
			corrupt: hideFirstFile,
		},
	],
	timeout: 300_000,
});

// ---------------------------------------------------------------------------

const LOCATION = "project location does not matter";

function locationStates(plan: Plan): string[] {
	// Outside a work tree no rule applies; the state is that some rule would have hidden a file in a repository.
	if (!inWorkTree(plan))
		return plan.files.some((f) => explain(plan, f).ignored) ? ["no git repository, a rule would hide a file"] : [];
	const states: string[] = [];
	const projectRules = plan.ignores.flatMap((ig) => ig.rules);
	const parentSegs = [plan.parent];
	if (projectRules.some((r) => !r.neg && !isAnchored(r) && ruleMatches(r, parentSegs, true, plan.ignoreCase)))
		states.push("a project rule names the parent folder");
	if (
		plan.outerRules.some(
			(r) => !r.neg && plan.files.some((f) => ruleMatches(r, ["proj", ...f.split("/")], false, plan.ignoreCase))
		)
	)
		states.push("an outer rule would match a file");
	return states;
}

oracleProperty({
	id: "gitignore/location",
	owns: ["src/tools/gitignore.ts", "src/tools/file-traversal.ts#searchFiles", "src/tools/file-traversal.ts#globFiles"],
	law: {
		statement:
			"For every folder name that holds the project and every .gitignore in that folder, outside the work tree, grep and glob searching from the project root return exactly the files git keeps; when the project is in no git work tree, they apply no .gitignore and return every file.",
		authority:
			"gitignore(5), DESCRIPTION: patterns 'match relative to the location of the .gitignore file', read 'up to the top-level of the working tree'; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: reading stops at the repository root; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: outside any git repository no .gitignore applies.",
		limits: "The folders above the parent are the OS temp folder; the parent name uses the rule alphabet.",
	},
	histories: {
		arbitrary: historyArb({ location: true, searchFolder: false, raw: false }),
		runs: 25,
		bases: 2,
		fixedSeeds: [20261205],
		states: [
			"a project rule names the parent folder",
			"an outer rule would match a file",
			"no git repository, a rule would hide a file",
		],
		constructed: [
			{
				// The project lives in a folder named a, and the project's .gitignore says `a`.
				name: "rule names the parent",
				enters: ["a project rule names the parent folder"],
				build: (base: History): History =>
					withProject(base, [path("b"), path("x", "b")], [{ dir: [], rules: [rule([seg(lit("a"))])] }], {
						parent: ["a"],
						outer: [],
						inRepo: true,
					}),
			},
			{
				// The parent folder's .gitignore says `b`; git does not read it.
				name: "outer gitignore",
				enters: ["an outer rule would match a file"],
				build: (base: History): History =>
					withProject(base, [path("b"), path("x")], [], {
						parent: ["x"],
						outer: [rule([seg(lit("b"))])],
						inRepo: true,
					}),
			},
			{
				// No .git anywhere: the project's own `b` and the parent's `x` both stay unread.
				name: "outside any repository",
				enters: ["no git repository, a rule would hide a file"],
				build: (base: History): History =>
					withProject(base, [path("b"), path("x")], [{ dir: [], rules: [rule([seg(lit("b"))])] }], {
						parent: ["a"],
						outer: [rule([seg(lit("x"))])],
						inRepo: false,
					}),
			},
		],
	},
	resolve,
	reached: (plan) => locationStates(plan),
	model: modelFiles,
	driver,
	check: checkFiles(LOCATION),
	calibrations: [
		{
			name: "a tool hides one kept file",
			law: LOCATION,
			history: { constructed: "outer gitignore" },
			corrupt: hideFirstFile,
		},
	],
	timeout: 300_000,
});

// ---------------------------------------------------------------------------

const SUBFOLDER = "search from a subfolder";

function subfolderStates(plan: Plan): string[] {
	if (plan.search === "") return [];
	const states = ["search starts in a subfolder"];
	const under = plan.files.filter((f) => f.startsWith(`${plan.search}/`));
	const ds = under.map((f) => explain(plan, f));
	if (ds.some((d) => d.by && (d.by.dir === "" || plan.search.startsWith(`${d.by.dir}/`)) && d.by.dir !== plan.search))
		states.push("a rule above the search folder decides");
	if (
		under.length > ds.filter((d) => d.ignored).length &&
		plan.ignores.some((ig) => ig.dir === "" && ig.rules.some(isAnchored))
	)
		states.push("root has an anchored rule");
	// A placeholder name below the search folder: only the folders above it are judged.
	if (explain(plan, `${plan.search}/\u0000`).viaFolder) states.push("search folder inside an ignored folder");
	return states;
}

oracleProperty({
	id: "gitignore/subfolder-search",
	owns: ["src/tools/gitignore.ts", "src/tools/file-traversal.ts#searchFiles", "src/tools/file-traversal.ts#globFiles"],
	law: {
		statement:
			"For every search folder inside the project, grep and glob return exactly the files git keeps under that folder, relative to it.",
		authority:
			"gitignore(5), PATTERN FORMAT: a pattern with a separator 'is relative to the directory level of the particular .gitignore file itself'.",
		limits: "The search folder is a folder of the project; searches outside a git work tree are not covered.",
	},
	histories: {
		arbitrary: historyArb({ location: false, searchFolder: true, raw: false }),
		runs: 25,
		bases: 2,
		fixedSeeds: [20261205],
		states: [
			"search starts in a subfolder",
			"a rule above the search folder decides",
			"root has an anchored rule",
			"search folder inside an ignored folder",
		],
		constructed: [
			{
				// Root `/b` ignores the top-level b only; a search in a/ must still see a/b.
				name: "root anchored rule, search in a",
				enters: ["search starts in a subfolder", "root has an anchored rule"],
				build: (base: History): History =>
					withProject(
						base,
						[path("a", "b"), path("b"), path("a", "x")],
						[{ dir: [], rules: [rule([seg(lit("b"))], { lead: true })] }],
						{
							search: [name("a")],
						}
					),
			},
			{
				// Root `a/` ignores the folder a, so a search in a/b finds nothing.
				name: "search inside an ignored folder",
				enters: ["search starts in a subfolder", "search folder inside an ignored folder"],
				build: (base: History): History =>
					withProject(
						base,
						[path("a", "b", "x"), path("b")],
						[{ dir: [], rules: [rule([seg(lit("a"))], { dirOnly: true })] }],
						{
							search: [name("a"), name("b")],
						}
					),
			},
			{
				// Root `x` ignores a/x for a search in a/.
				name: "root rule above search",
				enters: ["search starts in a subfolder", "a rule above the search folder decides"],
				build: (base: History): History =>
					withProject(base, [path("a", "x"), path("a", "b")], [{ dir: [], rules: [rule([seg(lit("x"))])] }], {
						search: [name("a")],
					}),
			},
		],
	},
	resolve,
	reached: (plan) => subfolderStates(plan),
	model: modelFiles,
	driver,
	check: checkFiles(SUBFOLDER),
	calibrations: [
		{
			name: "a tool hides one kept file",
			law: SUBFOLDER,
			history: { constructed: "root rule above search" },
			corrupt: hideFirstFile,
		},
	],
	timeout: 300_000,
});

// ---------------------------------------------------------------------------

const NO_ERROR = "no error";

oracleProperty({
	id: "gitignore/no-error",
	owns: ["src/tools/gitignore.ts", "src/tools/file-traversal.ts#searchFiles", "src/tools/file-traversal.ts#globFiles"],
	law: {
		statement: "For every .gitignore text, grep and glob return success: true.",
		authority:
			"docs/adr/009-tool-confirmation.md, Gitignore Integration: the tools respect .gitignore files; nothing makes a .gitignore an error.",
		limits: "Text without line breaks per line, from a gitignore-heavy character set.",
	},
	histories: {
		arbitrary: historyArb({ location: false, searchFolder: false, raw: true }),
		runs: 25,
		bases: 2,
		fixedSeeds: [20261205],
		states: ["free-form line present"],
		constructed: [
			{
				// `[b-a]` and `a[` are not valid regular expressions.
				name: "regex-breaking lines",
				enters: ["free-form line present"],
				build: (base: History): History => ({
					...base,
					ignores: [{ dir: [], rules: [rule([seg(lit("b"))])], comments: false, raw: ["[b-a]", "a[", "\\"] }],
				}),
			},
		],
	},
	resolve,
	reached: (plan) =>
		plan.ignores.some((ig) => ig.text.split("\n").length - 1 > ig.rules.length) ? ["free-form line present"] : [],
	model: () => true,
	driver,
	check: (_plan, trace) =>
		differs("grep", NO_ERROR, (toolView(trace, "grep") as ToolView | undefined)?.success, true, "grep failed") ??
		differs("glob", NO_ERROR, (toolView(trace, "glob") as ToolView | undefined)?.success, true, "glob failed") ??
		pass,
	calibrations: [
		{
			name: "grep reports failure",
			law: NO_ERROR,
			history: { constructed: "regex-breaking lines" },
			corrupt: (trace) =>
				trace.map((o) => (o.checkpoint === "grep" ? { ...o, value: { success: false, error: "x" } } : o)),
		},
	],
	timeout: 300_000,
});

// ---------------------------------------------------------------------------

const READ_FILE = "read_file refuses only relative paths git ignores";

/**
 * The read_file driver. Vitest workers cannot change the working folder, so
 * the project is built under it and the relative path is taken from it.
 */
async function readDriver(plan: Plan, observe: (checkpoint: string, value: unknown) => void): Promise<void> {
	const project = buildProject(plan, process.cwd());
	try {
		const target = join(project.root, plan.read.file);
		const result = await readFileTool.execute({ path: plan.read.absolute ? target : relative(process.cwd(), target) });
		observe("read_file", { success: result.success });
	} catch (error) {
		observe("read_file", { success: false, threw: (error as Error).message });
	} finally {
		project.dispose();
	}
}

oracleProperty({
	id: "gitignore/read-file",
	owns: ["src/tools/gitignore.ts", "src/tools/file-tools.ts#readFileTool"],
	law: {
		statement:
			"For every file in a git work tree, read_file given a relative path refuses it exactly when git ignores it, and read_file given an absolute path reads it; under a broken .git no rule applies.",
		authority:
			"src/tools/file-tools.ts, read_file error: 'Use absolute path to read outside the repo'; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: absolute paths are always read; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06: a broken .git is no repository.",
		limits:
			"Files named from the rule alphabet, never sensitive names. The project is a git work tree: a Vitest worker cannot change its working folder, the working folder is inside this repository, and read_file rejects '..', so no relative path can reach a folder outside every repository. read_file's name, description, and parameter schema are not covered for now (Decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06).",
	},
	histories: {
		arbitrary: historyArb({ location: false, searchFolder: false, raw: false }),
		runs: 25,
		bases: 2,
		fixedSeeds: [20261205],
		states: [
			"relative path to an ignored file",
			"absolute path to an ignored file",
			"broken .git, relative path a rule names",
		],
		constructed: [
			{
				// Root `/b` ignores b; a relative path is refused.
				name: "relative ignored",
				enters: ["relative path to an ignored file"],
				build: (base: History): History =>
					withProject(base, [path("b"), path("a")], [{ dir: [], rules: [rule([seg(lit("b"))], { lead: true })] }], {
						read: { file: 0, absolute: false },
						inRepo: true,
					}),
			},
			{
				// Root `/b` ignores b; an absolute path still reads it.
				name: "absolute ignored",
				enters: ["absolute path to an ignored file"],
				build: (base: History): History =>
					withProject(base, [path("b"), path("a")], [{ dir: [], rules: [rule([seg(lit("b"))], { lead: true })] }], {
						read: { file: 0, absolute: true },
						inRepo: true,
					}),
			},
			{
				// `.git` points at a missing folder: no repository, so a relative path to b is read.
				name: "broken .git, relative",
				enters: ["broken .git, relative path a rule names"],
				build: (base: History): History =>
					withProject(base, [path("b"), path("a")], [{ dir: [], rules: [rule([seg(lit("b"))], { lead: true })] }], {
						read: { file: 0, absolute: false },
						inRepo: true,
						config: { spelling: 0, noise: false, gitFile: true, broken: 1, plain: 0, noConfig: false },
					}),
			},
		],
	},
	resolve,
	reached: (plan) => {
		if (!explain(plan, plan.read.file).ignored) return [];
		if (!inWorkTree(plan)) return plan.read.absolute ? [] : ["broken .git, relative path a rule names"];
		return [plan.read.absolute ? "absolute path to an ignored file" : "relative path to an ignored file"];
	},
	model: (plan) => ({ success: plan.read.absolute || !inWorkTree(plan) || !explain(plan, plan.read.file).ignored }),
	driver: readDriver,
	check: (_plan, trace, expected) =>
		differs("read_file", READ_FILE, trace.find((o) => o.checkpoint === "read_file")?.value, expected) ?? pass,
	calibrations: [
		{
			name: "an absolute path is refused",
			law: READ_FILE,
			history: { constructed: "absolute ignored" },
			corrupt: (trace) => trace.map((o) => (o.checkpoint === "read_file" ? { ...o, value: { success: false } } : o)),
		},
	],
	timeout: 300_000,
});

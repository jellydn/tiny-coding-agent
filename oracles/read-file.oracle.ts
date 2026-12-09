/**
 * This oracle owns the promise that a file the user names is reached:
 * `read_file` refuses only relative paths to files git ignores and reads
 * every absolute path, and grep and glob search any file named as their
 * search path, ignored or not. It owns `src/tools/gitignore.ts`,
 * `readFileTool`, and the walks in `src/tools/file-traversal.ts`; the
 * gitignore oracle owns the same rules as a folder search sees them.
 *
 * ```ts
 * readFileTool.execute({ path: "dist/a.js" })      // → refused: "is ignored by .gitignore", when git ignores dist/a.js
 * readFileTool.execute({ path: "/abs/dist/a.js" }) // → "[File: /abs/dist/a.js]\nMARK\n", ignored or not
 * readFileTool.execute({ path: "dist/a.js" })      // → read, under a .git that git refuses
 * grepTool.execute({ pattern: ".", path: "/abs/dist/a.js" }) // → "/abs/dist/a.js:1: MARK", ignored or not
 * globTool.execute({ pattern: "*", path: "/abs/dist/a.js" }) // → "/abs/dist/a.js"
 * ```
 *
 * The easy mistake is to apply the ignore rules to every path, so that a
 * path the user names on purpose is refused, or to apply them under a
 * `.git` that git itself does not accept as a repository.
 *
 * Laws. read_file: for every file in a git work tree, a relative path is
 * refused with the `.gitignore` reason exactly when git ignores the file,
 * and otherwise, and for an absolute path, the tool returns the file's
 * text under its `[File: path]` line (the tool's own message, "Use
 * absolute path to read outside the repo"; decision by Dung Huynh Duc
 * (GitHub jellydn), 2026-12-05: absolute paths are always read; decision
 * by Dung Huynh Duc (GitHub jellydn), 2026-12-06: a broken `.git` is no
 * repository). Named file: for every file, grep and glob given that file
 * as their search path search it, whatever `.gitignore` says, as rg does
 * for a path it is given (decision by Dung Huynh Duc (GitHub jellydn),
 * 2026-12-09).
 *
 * How the oracle knows. Histories are the gitignore oracle's projects, from
 * `gitignore-model.ts`, with one file chosen to read and a choice of
 * relative or absolute path. The model is `explain` from that file, which
 * was reconstructed against real git. The read_file driver builds the
 * project under the working folder, since a Vitest worker cannot change
 * it; the named-file driver builds it under the OS temp folder. Each runs
 * the real tools and records their text with the path written `<file>`.
 */

import { join, relative } from "node:path";
import { differs, type Observation, oracleProperty, pass } from "@tanstack/oracles";
import { readFileTool } from "../src/tools/file-tools.js";
import { globTool, grepTool } from "../src/tools/search-tools.js";
import { lit, path, rule, SOUND, seg, withProject } from "./gitignore-histories.js";
import { explain, type History, historyArb, inWorkTree, type Plan, resolve } from "./gitignore-model.js";
import { buildProject, FILE_CONTENT, within } from "./gitignore-project.js";

const READ_FILE = "read_file refuses only relative paths git ignores";
const NAMED = "a named file is searched";

/** What a caller sees: the text with the path written `<file>`, or whether the refusal names .gitignore. */
type ReadView = { success: true; output: string } | { success: false; gitignore: boolean };

const view = (r: { success: boolean; output?: string; error?: string }, target: string): ReadView =>
	r.success
		? { success: true, output: (r.output ?? "").replaceAll(target, "<file>") }
		: { success: false, gitignore: (r.error ?? "").includes("ignored by .gitignore") };

/**
 * The read_file driver. Vitest workers cannot change the working folder, so
 * the project is built under it and the relative path is taken from it.
 */
async function readDriver(plan: Plan, observe: (checkpoint: string, value: unknown) => void): Promise<void> {
	const project = buildProject(plan, process.cwd());
	try {
		const target = join(project.root, plan.read.file);
		const given = plan.read.absolute ? target : relative(process.cwd(), target);
		observe("read_file", view(await within(readFileTool.execute({ path: given })), given));
	} catch (error) {
		observe("read_file", { success: false, threw: (error as Error).message });
	} finally {
		project.dispose();
	}
}

/** The named-file driver: grep and glob each given the chosen file, by its absolute path, as the search path. */
async function namedDriver(plan: Plan, observe: (checkpoint: string, value: unknown) => void): Promise<void> {
	const project = buildProject(plan);
	try {
		const target = join(project.root, plan.read.file);
		observe("grep", view(await within(grepTool.execute({ pattern: ".", path: target })), target));
		observe("glob", view(await within(globTool.execute({ pattern: "*", path: target })), target));
	} catch (error) {
		observe("threw", (error as Error).message);
	} finally {
		project.dispose();
	}
}

const at = (trace: ReadonlyArray<Observation>, checkpoint: string) =>
	trace.find((o) => o.checkpoint === checkpoint)?.value;
const withText = (checkpoint: string, output: string) => (trace: ReadonlyArray<Observation>) =>
	trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: { success: true, output } } : o));

const ignoredRule = [{ dir: [], rules: [rule([seg(lit("b"))], { lead: true })] }];

oracleProperty({
	id: "gitignore/read-file",
	owns: ["src/tools/gitignore.ts", "src/tools/file-tools.ts#readFileTool"],
	law: {
		statement:
			"For every file in a git work tree, read_file given a relative path refuses it, naming .gitignore, exactly when git ignores it, and otherwise, as for an absolute path, returns the file's text under its [File: path] line; under a broken .git no rule applies.",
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
					withProject(base, [path("b"), path("a")], ignoredRule, {
						read: { file: 0, absolute: false },
						inRepo: true,
					}),
			},
			{
				// Root `/b` ignores b; an absolute path still reads it.
				name: "absolute ignored",
				enters: ["absolute path to an ignored file"],
				build: (base: History): History =>
					withProject(base, [path("b"), path("a")], ignoredRule, {
						read: { file: 0, absolute: true },
						inRepo: true,
					}),
			},
			{
				// `.git` points at a missing folder: no repository, so a relative path to b is read.
				name: "broken .git, relative",
				enters: ["broken .git, relative path a rule names"],
				build: (base: History): History =>
					withProject(base, [path("b"), path("a")], ignoredRule, {
						read: { file: 0, absolute: false },
						inRepo: true,
						config: { ...SOUND, gitFile: true, broken: 1 },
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
	model: (plan): ReadView =>
		plan.read.absolute || !inWorkTree(plan) || !explain(plan, plan.read.file).ignored
			? { success: true, output: `[File: <file>]\n${FILE_CONTENT}` }
			: { success: false, gitignore: true },
	driver: readDriver,
	check: (_plan, trace, expected) => differs("read_file", READ_FILE, at(trace, "read_file"), expected) ?? pass,
	calibrations: [
		{
			name: "an absolute path is refused",
			law: READ_FILE,
			history: { constructed: "absolute ignored" },
			corrupt: (trace) =>
				trace.map((o) => (o.checkpoint === "read_file" ? { ...o, value: { success: false, gitignore: true } } : o)),
		},
		{
			name: "a read returns other text",
			law: READ_FILE,
			history: { constructed: "absolute ignored" },
			corrupt: withText("read_file", "[File: <file>]\n"),
		},
		{
			name: "a refusal gives another reason",
			law: READ_FILE,
			history: { constructed: "relative ignored" },
			corrupt: (trace) =>
				trace.map((o) => (o.checkpoint === "read_file" ? { ...o, value: { success: false, gitignore: false } } : o)),
		},
	],
	timeout: 300_000,
});

oracleProperty({
	id: "gitignore/named-file",
	owns: ["src/tools/gitignore.ts", "src/tools/file-traversal.ts#searchFiles", "src/tools/file-traversal.ts#globFiles"],
	law: {
		statement:
			"For every file, grep and glob given that file's path as their search path search it, whatever .gitignore says: grep returns its line, glob returns its path.",
		authority:
			"Decision by Dung Huynh Duc (GitHub jellydn), 2026-12-09: a file named as the search path is searched, as rg does for a path it is given.",
		limits: "Files hold one line, MARK; the path is absolute.",
	},
	histories: {
		arbitrary: historyArb({ location: false, searchFolder: false, raw: false }),
		runs: 20,
		bases: 2,
		fixedSeeds: [20261209],
		states: ["ignored file named as the search path"],
		constructed: [
			{
				// Root `/b` ignores b; grep and glob given b's path still search it.
				name: "named ignored",
				enters: ["ignored file named as the search path"],
				build: (base: History): History =>
					withProject(base, [path("b"), path("a")], ignoredRule, { read: { file: 0, absolute: true }, inRepo: true }),
			},
		],
	},
	resolve,
	reached: (plan) =>
		inWorkTree(plan) && explain(plan, plan.read.file).ignored ? ["ignored file named as the search path"] : [],
	model: () => ({
		grep: { success: true, output: `<file>:1: ${FILE_CONTENT.trimEnd()}` },
		glob: { success: true, output: "<file>" },
	}),
	driver: namedDriver,
	check: (_plan, trace, expected) =>
		differs("threw", NAMED, at(trace, "threw"), undefined) ??
		differs("grep", NAMED, at(trace, "grep"), expected.grep) ??
		differs("glob", NAMED, at(trace, "glob"), expected.glob) ??
		pass,
	calibrations: [
		{
			name: "an ignored named file is skipped",
			law: NAMED,
			history: { constructed: "named ignored" },
			corrupt: withText("grep", "No matches found."),
		},
	],
	timeout: 300_000,
});

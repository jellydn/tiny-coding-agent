/**
 * This oracle owns the promise that `read_file` refuses only relative paths
 * to files git ignores, and reads every absolute path. It owns
 * `src/tools/gitignore.ts` and `readFileTool`; the gitignore oracle owns the
 * same rules as the search tools see them.
 *
 * ```ts
 * readFileTool.execute({ path: "dist/a.js" })      // → refused when git ignores dist/a.js
 * readFileTool.execute({ path: "/abs/dist/a.js" }) // → the file's text, ignored or not
 * readFileTool.execute({ path: "dist/a.js" })      // → read, under a .git that git refuses
 * ```
 *
 * The easy mistake is to apply the ignore rules to every path, so that an
 * absolute path the user names on purpose is refused, or to apply them
 * under a `.git` that git itself does not accept as a repository.
 *
 * Law. For every file in a git work tree, a relative path is refused
 * exactly when git ignores the file, and an absolute path is read (the
 * tool's own message, "Use absolute path to read outside the repo";
 * decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05: absolute paths
 * are always read; decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06:
 * a broken `.git` is no repository).
 *
 * How the oracle knows. Histories are the gitignore oracle's projects, from
 * `gitignore-model.ts`, with one file chosen to read and a choice of
 * relative or absolute path. The model is `explain` from that file, which
 * was reconstructed against real git. The driver builds the project under
 * the working folder, since a Vitest worker cannot change it, runs the real
 * tool, and records whether it succeeded.
 */

import { join, relative } from "node:path";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { readFileTool } from "../src/tools/file-tools.js";
import { lit, path, rule, seg, withProject } from "./gitignore-histories.js";
import { explain, type History, historyArb, inWorkTree, type Plan, resolve } from "./gitignore-model.js";
import { buildProject } from "./gitignore-project.js";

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

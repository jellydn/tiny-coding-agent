/**
 * Builds a plan's project on disk for the gitignore oracle: a real git work
 * tree (so production and `git` both see a repository root and its
 * `core.ignoreCase`) inside a parent folder that may hold its own
 * `.gitignore`, outside the work tree.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, closeSync, constants, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitConfig, Plan } from "./gitignore-model.js";

/** Every file holds one line, so a grep for `.` reports each file exactly once. */
export const FILE_CONTENT = "MARK\n";

/** How long one tool call may take; a call still waiting then (on a pipe, say) is recorded as having thrown. */
export const CALL_BOUND_MS = 5000;

/** The call's result, or a throw once CALL_BOUND_MS pass without one. */
export async function within<T>(run: Promise<T>): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const bound = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`no result within ${CALL_BOUND_MS} ms`)), CALL_BOUND_MS);
	});
	try {
		return await Promise.race([run, bound]);
	} finally {
		clearTimeout(timer);
	}
}

export interface Project {
	/** The git work tree. */
	readonly root: string;
	/** The folder the search starts in. */
	readonly search: string;
	/** Removes everything the project created. */
	readonly dispose: () => void;
}

// Index 4 writes the key without a value (true); index 5 leaves the key out when it is false (git's default).
const TRUE_SPELLINGS = ["true", "yes", "on", "1", "", "true"] as const;
const FALSE_SPELLINGS = ["false", "no", "off", "0", "false", undefined] as const;
const KEY_SPELLINGS = ["ignoreCase", "ignorecase", "IGNORECASE", "IgnoreCase", "ignorecase", "ignoreCase"] as const;

/**
 * core.ignoreCase in one of git's spellings (git-config(1), Values:
 * boolean; a key with no `=` is true), in a `[core]` section appended after
 * the one `git init` wrote. `noise` adds the key with the opposite value in
 * a section where git does not read it.
 */
function configText(ignoreCase: boolean, config: GitConfig): string {
	const i = config.spelling % TRUE_SPELLINGS.length;
	const key = KEY_SPELLINGS[i];
	const value = ignoreCase ? TRUE_SPELLINGS[i] : FALSE_SPELLINGS[i];
	const shown = config.quoted ? `"${value}" # set` : value;
	const entry = value === undefined ? "" : value === "" ? `\t${key}\n` : `\t${key} = ${shown}\n`;
	const noise = config.noise ? `[user]\n\tignorecase = ${!ignoreCase}\n` : "";
	return `[core]\n${entry}${noise}`;
}

/** Builds the project under `under` (the OS temp folder unless given), in a folder of its own. */
export function buildProject(plan: Plan, under = tmpdir()): Project {
	const base = mkdtempSync(join(under, ".gitignore-oracle-"));
	const parent = join(base, plan.parent);
	const root = join(parent, "proj");
	mkdirSync(root, { recursive: true });
	const { config } = plan;
	const pipes: string[] = [];
	const pipe = (at: string) => {
		execFileSync("mkfifo", [at]);
		pipes.push(at);
	};
	if (plan.inRepo && config.broken !== 0) {
		const plain = config.broken === 4 ? join(root, ".git") : join(base, "plain");
		mkdirSync(plain);
		if (config.plain & 1) writeFileSync(join(plain, "HEAD"), "ref: refs/heads/main\n");
		if (config.plain & 2) mkdirSync(join(plain, "objects"));
		if (config.plain & 4) mkdirSync(join(plain, "refs"));
		const pointers = [`gitdir: ${join(base, "missing")}\n`, "not a pointer\n", `gitdir: ${join(base, "plain")}\n`];
		if (config.broken !== 4) writeFileSync(join(root, ".git"), pointers[config.broken - 1] as string);
	} else if (plan.inRepo) {
		// The folder that holds `config`: the main repository's for a linked worktree.
		let gitDir = join(root, ".git");
		if (config.linked) {
			gitDir = join(base, "main", ".git");
			execFileSync("git", ["init", "-q", join(base, "main")]);
			execFileSync("git", ["-C", join(base, "main"), "worktree", "add", "-q", "--orphan", "-b", "wt", root]);
		} else if (config.gitFile) {
			gitDir = join(base, "gitdir");
			execFileSync("git", ["init", "-q", "--separate-git-dir", gitDir, root]);
		} else execFileSync("git", ["init", "-q", root]);
		if (config.noConfig || config.fifoConfig) rmSync(join(gitDir, "config"));
		if (config.fifoConfig) pipe(join(gitDir, "config"));
		else if (!config.noConfig) appendFileSync(join(gitDir, "config"), configText(plan.ignoreCase, config));
	}
	const bom = config.bom ? "\uFEFF" : "";
	if (plan.outerText) writeFileSync(join(parent, ".gitignore"), plan.outerText);
	for (const dir of plan.dirs) mkdirSync(join(root, dir), { recursive: true });
	for (const file of plan.files) writeFileSync(join(root, file), FILE_CONTENT);
	for (const ig of plan.ignores) writeFileSync(join(root, ig.dir, ".gitignore"), bom + ig.text);
	if (config.fifoIgnore && !plan.ignores.some((ig) => ig.dir === "")) pipe(join(root, ".gitignore"));
	return {
		root,
		search: plan.search === "" ? root : join(root, plan.search),
		dispose: () => {
			// A read still waiting on a pipe sees a writer come and go, so it ends.
			for (const p of pipes) closeSync(openSync(p, constants.O_RDWR | constants.O_NONBLOCK));
			rmSync(base, { recursive: true, force: true });
		},
	};
}

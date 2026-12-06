/**
 * Builds a plan's project on disk for the gitignore oracle: a real git work
 * tree (so production and `git` both see a repository root and its
 * `core.ignoreCase`) inside a parent folder that may hold its own
 * `.gitignore`, outside the work tree.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitConfig, Plan } from "./gitignore-model.js";

/** Every file holds one line, so a grep for `.` reports each file exactly once. */
export const FILE_CONTENT = "MARK\n";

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
	const entry = value === undefined ? "" : value === "" ? `\t${key}\n` : `\t${key} = ${value}\n`;
	const noise = config.noise ? `[user]\n\tignorecase = ${!ignoreCase}\n` : "";
	return `[core]\n${entry}${noise}`;
}

/** Builds the project under `under` (the OS temp folder unless given), in a folder of its own. */
export function buildProject(plan: Plan, under = tmpdir()): Project {
	const base = mkdtempSync(join(under, ".gitignore-oracle-"));
	const parent = join(base, plan.parent);
	const root = join(parent, "proj");
	mkdirSync(root, { recursive: true });
	if (plan.inRepo && plan.config.broken !== 0) {
		const plain = join(base, "plain");
		mkdirSync(plain);
		if (plan.config.plain & 1) writeFileSync(join(plain, "HEAD"), "ref: refs/heads/main\n");
		if (plan.config.plain & 2) mkdirSync(join(plain, "objects"));
		if (plan.config.plain & 4) mkdirSync(join(plain, "refs"));
		const pointers = [`gitdir: ${join(base, "missing")}\n`, "not a pointer\n", `gitdir: ${join(base, "plain")}\n`];
		writeFileSync(join(root, ".git"), pointers[plan.config.broken - 1] as string);
	} else if (plan.inRepo) {
		const gitDir = plan.config.gitFile ? join(base, "gitdir") : join(root, ".git");
		execFileSync("git", ["init", "-q", ...(plan.config.gitFile ? ["--separate-git-dir", gitDir] : []), root]);
		if (plan.config.noConfig) rmSync(join(gitDir, "config"));
		else appendFileSync(join(gitDir, "config"), configText(plan.ignoreCase, plan.config));
	}
	if (plan.outerText) writeFileSync(join(parent, ".gitignore"), plan.outerText);
	for (const dir of plan.dirs) mkdirSync(join(root, dir), { recursive: true });
	for (const file of plan.files) writeFileSync(join(root, file), FILE_CONTENT);
	for (const ig of plan.ignores) writeFileSync(join(root, ig.dir, ".gitignore"), ig.text);
	return {
		root,
		search: plan.search === "" ? root : join(root, plan.search),
		dispose: () => rmSync(base, { recursive: true, force: true }),
	};
}

/**
 * Building blocks for the constructed histories of the gitignore and
 * read_file oracles: tokens, rules, paths, and a project built on a
 * generated base history.
 */

import type { GitConfig, History, PosixName, Rule, Token } from "./gitignore-model.js";

/** A sound repository whose config writes core.ignoreCase plainly; a history overrides one field. */
export const SOUND: GitConfig = {
	spelling: 0,
	noise: false,
	gitFile: false,
	broken: 0,
	plain: 0,
	noConfig: false,
	linked: false,
	quoted: false,
	fifoConfig: false,
	fifoIgnore: false,
	bom: false,
};

export type Ch = "a" | "b" | "A" | "x" | "#" | "!" | " " | "\\" | "-" | "1" | "]" | ":" | "^";
export const lit = (c: Ch, esc = false): Token => ({ k: "lit", c, esc });
export const star: Token = { k: "star" };
export const seg = (...toks: Token[]) => ({ globstar: false, toks });
export function rule(parts: ReturnType<typeof seg>[], options: Partial<Omit<Rule, "parts">> = {}): Rule {
	return { neg: false, lead: false, dirOnly: false, trail: false, ...options, parts };
}
export const name = (s: string) => [...s] as Ch[];
/** A set of one `[:name:]`, negated when `neg`. */
export const posix = (n: PosixName, neg = false): Token => ({
	k: "set",
	neg,
	caret: false,
	members: [{ m: "posix", name: n }],
});
export const path = (...names: string[]) => names.map(name);

/** A generated project with a chosen file first (so it survives conflicts) and a chosen `.gitignore` set. */
export function withProject(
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
		// The rarer config fields are pinned off, so a random base cannot move an older history out of its state.
		config: { ...SOUND, spelling: base.config.spelling, noise: base.config.noise, gitFile: base.config.gitFile },
		...extra,
	};
}

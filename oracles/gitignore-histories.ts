/**
 * Building blocks for the constructed histories of the gitignore and
 * read_file oracles: tokens, rules, paths, and a project built on a
 * generated base history.
 */

import type { History, PosixName, Rule, Token } from "./gitignore-model.js";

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
		config: { ...base.config, broken: 0, noConfig: false },
		...extra,
	};
}

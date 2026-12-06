import * as fs from "node:fs/promises";
import * as path from "node:path";

/**
 * One `.gitignore` rule, compiled. Rules follow gitignore(5): a rule matches
 * paths relative to the folder of the `.gitignore` that holds it (`base`);
 * a rule with a slash at its start or middle is anchored there, and one
 * without matches a name at any depth below it.
 */
export interface GitignorePattern {
	/** Undefined for a line that can never match, such as one with an unclosed `[`. */
	pattern: RegExp | undefined;
	negate: boolean;
	directoryOnly: boolean;
	anchored: boolean;
	/** The rule's `.gitignore` folder, relative to the repository root ("" for the root). */
	base: string;
	/** Compiled for core.ignoreCase: the path is lowercased before matching. */
	ignoreCase: boolean;
}

/** Where ignore rules come from: the git work tree root and its core.ignoreCase. */
export interface IgnoreContext {
	root: string;
	ignoreCase: boolean;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/**
 * The repository a path belongs to: the nearest folder at or above it that
 * holds `.git`. Outside any repository there is none, and no `.gitignore`
 * applies, as git applies none. A `.git` git refuses (a pointer to a missing
 * folder, or a file with no `gitdir:` line) also means none, and the search
 * stops there as git's does.
 */
export async function findIgnoreContext(startPath: string): Promise<IgnoreContext | undefined> {
	const start = path.resolve(startPath);
	for (let dir = start; ; dir = path.dirname(dir)) {
		const gitPath = path.join(dir, ".git");
		const stats = await fs.stat(gitPath).catch(() => null);
		if (stats) {
			const gitDir = stats.isFile() ? await followGitFile(dir, gitPath) : gitPath;
			return gitDir === undefined ? undefined : { root: dir, ignoreCase: await readIgnoreCase(gitDir) };
		}
		if (path.dirname(dir) === dir) return undefined;
	}
}

/** The git folder a linked worktree's `.git` file points at; undefined when git would refuse it. */
async function followGitFile(root: string, gitPath: string): Promise<string | undefined> {
	const text = await fs.readFile(gitPath, "utf-8").catch(() => "");
	const pointer = /^gitdir:\s*(.+)$/m.exec(text)?.[1];
	if (pointer === undefined) return undefined;
	const gitDir = path.resolve(root, pointer.trim());
	// git accepts a git folder only: a `HEAD` file beside `objects` and `refs` folders.
	const kinds = await Promise.all(
		["HEAD", "objects", "refs"].map((name) => fs.stat(path.join(gitDir, name)).catch(() => null))
	);
	const [head, objects, refs] = kinds;
	return head?.isFile() && objects?.isDirectory() && refs?.isDirectory() ? gitDir : undefined;
}

/** Reads core.ignoreCase from the repository's config. */
async function readIgnoreCase(gitDir: string): Promise<boolean> {
	// Without a readable config, git uses the default: false.
	const config = await fs.readFile(path.join(gitDir, "config"), "utf-8").catch(() => "");
	// The last core.ignorecase entry wins; a key without `=` means true (git-config(1)).
	const entries = config
		.split(/^\s*\[/m)
		.filter((section) => /^\s*core\s*\]/i.test(section))
		.flatMap((section) => [...section.matchAll(/^\s*ignorecase\s*(?:=\s*(\S*))?\s*$/gim)]);
	const value = entries.at(-1);
	return value !== undefined && (value[1] === undefined || /^(true|yes|on|1)$/i.test(value[1]));
}

/**
 * Compiles the rules of one `.gitignore`. `base` is its folder relative to
 * the repository root. Blank lines, and a lone `!` or `/`, hold no rule.
 */
export function parseGitignore(content: string, base: string, ignoreCase: boolean): GitignorePattern[] {
	const patterns: GitignorePattern[] = [];

	for (const rawLine of content.split("\n")) {
		// Trailing spaces are ignored unless escaped; leading spaces are part of the pattern.
		let line = rawLine.replace(/\r$/, "");
		// A space is escaped only by an odd run of backslashes before it (`\\ ` is an escaped backslash, then a
		// space), so the run with its space has an even length.
		while (line.endsWith(" ") && (/\\* $/.exec(line) as RegExpExecArray)[0].length % 2 === 1) line = line.slice(0, -1);
		if (line.startsWith("#")) continue;

		const negate = line.startsWith("!");
		if (negate) line = line.slice(1);
		const directoryOnly = line.endsWith("/");
		if (directoryOnly) line = line.slice(0, -1);
		if (!line) continue;

		const anchored = line.includes("/");
		if (line.startsWith("/")) line = line.slice(1);
		const source = globToRegex(line, ignoreCase);

		patterns.push({
			pattern: source === undefined ? undefined : new RegExp(`^${source}$`),
			negate,
			directoryOnly,
			anchored,
			base,
			ignoreCase,
		});
	}

	return patterns;
}

/**
 * Converts one gitignore glob to a regular expression source, as fnmatch(3)
 * with FNM_PATHNAME and git's `**` rules decide it. Returns undefined for a
 * glob that can never match (an unclosed `[`, or a trailing `\`). Under
 * core.ignoreCase the path is lowercased before matching, so unescaped
 * letters are lowercased here; an escaped letter is kept as written, as git
 * does.
 */
function globToRegex(glob: string, ignoreCase: boolean): string | undefined {
	const literal = (c: string) => escapeRegex(ignoreCase ? c.toLowerCase() : c);
	let out = "";
	let i = 0;
	while (i < glob.length) {
		const c = glob[i] as string;
		if (c === "\\") {
			if (i + 1 >= glob.length) return undefined;
			out += escapeRegex(glob[i + 1] as string);
			i += 2;
		} else if (c === "*") {
			let end = i;
			while (glob[end] === "*") end++;
			const wholeSegment =
				end - i === 2 && (i === 0 || glob[i - 1] === "/") && (end === glob.length || glob[end] === "/");
			if (!wholeSegment) out += "[^/]*";
			else if (end === glob.length)
				out += ".+"; // everything inside; a path is never empty
			else {
				out += "(?:.*/)?";
				end++;
			}
			i = end;
		} else if (c === "?") {
			out += "[^/]";
			i++;
		} else if (c === "[") {
			const parsed = parseClass(glob, i + 1, ignoreCase);
			if (!parsed) return undefined;
			out += parsed.source;
			i = parsed.next;
		} else {
			out += literal(c);
			i++;
		}
	}
	return out;
}

/** The POSIX class names git's wildmatch knows, as regex class members over ASCII. */
const POSIX_CLASSES: Record<string, string> = {
	alnum: "A-Za-z0-9",
	alpha: "A-Za-z",
	blank: " \\t",
	cntrl: "\\x00-\\x1f\\x7f",
	digit: "0-9",
	graph: "!-~",
	lower: "a-z",
	print: " -~",
	punct: "!-\\/:-@\\[-`{-~",
	space: "\\t-\\r ",
	upper: "A-Z",
	xdigit: "0-9A-Fa-f",
};

/**
 * A `[...]` class from `start` (just after `[`). As in git's wildmatch, a
 * range `lo-hi` holds `lo` even when it is reversed, and under
 * core.ignoreCase a (lowercased) character also matches when its capital
 * falls in a range, and `[:upper:]` holds lower case too. A `[:name:]`
 * member with an unknown name makes the pattern match nothing; without its
 * `:]` it is a plain `[`. A class never matches `/`.
 */
function parseClass(glob: string, start: number, ignoreCase: boolean): { source: string; next: number } | undefined {
	let i = start;
	const negate = glob[i] === "!" || glob[i] === "^";
	if (negate) i++;
	let members = "";
	let first = true;
	while (i < glob.length && (first || glob[i] !== "]")) {
		first = false;
		if (glob[i] === "[" && glob[i + 1] === ":") {
			// Without a later `:]` (or any `]`, close -1), the `[` is a plain member.
			const close = glob.indexOf("]", i + 2);
			if (close > i + 2 && glob[close - 1] === ":") {
				const name = glob.slice(i + 2, close - 1);
				const set = Object.hasOwn(POSIX_CLASSES, name) ? POSIX_CLASSES[name] : undefined;
				if (set === undefined) return undefined;
				members += name === "upper" && ignoreCase ? `${set}a-z` : set;
				i = close + 1;
				continue;
			}
		}
		let lo = glob[i] as string;
		if (lo === "\\") {
			i++;
			lo = glob[i] ?? "";
		}
		i++;
		let hi: string | undefined;
		// A `-` at the very end leaves the class unclosed, which the check after the loop refuses.
		if (glob[i] === "-" && glob[i + 1] !== "]") {
			hi = glob[i + 1] === "\\" ? glob[i + 2] : glob[i + 1];
			i += glob[i + 1] === "\\" ? 3 : 2;
		}
		members += escapeRegex(lo);
		if (hi !== undefined && lo <= hi) {
			members += `${escapeRegex(lo)}-${escapeRegex(hi)}`;
			// The part of the range within A-Z, lowercased, for the lowercased path.
			const from = Math.max(lo.charCodeAt(0), 65);
			const to = Math.min(hi.charCodeAt(0), 90);
			if (ignoreCase && from <= to) members += `${String.fromCharCode(from + 32)}-${String.fromCharCode(to + 32)}`;
		}
	}
	if (i >= glob.length) return undefined;
	return { source: negate ? `[^/${members}]` : `(?!/)[${members}]`, next: i + 1 };
}

/**
 * Whether one rule decides the path given as segments from the repository
 * root. A rule applies only strictly inside its `.gitignore` folder.
 */
function matches(rule: GitignorePattern, segments: string[], isDirectory: boolean): boolean {
	const baseSegments = rule.base === "" ? [] : rule.base.split("/");
	const inside = baseSegments.length < segments.length && baseSegments.every((s, i) => s === segments[i]);
	const relative = rule.anchored ? segments.slice(baseSegments.length).join("/") : (segments.at(-1) as string);
	return (
		inside &&
		(isDirectory || !rule.directoryOnly) &&
		rule.pattern?.test(rule.ignoreCase ? relative.toLowerCase() : relative) === true
	);
}

/** The last matching rule decides; rules come shallowest `.gitignore` first. */
function decide(segments: string[], patterns: GitignorePattern[], isDirectory: boolean): boolean {
	let ignored = false;
	for (const rule of patterns) {
		if (matches(rule, segments, isDirectory)) ignored = !rule.negate;
	}
	return ignored;
}

/**
 * Whether git ignores a path, given relative to the repository root with
 * `/` separators (a `\\` is part of a name, as git reads it). A path
 * inside an ignored folder is ignored whatever later rules say: git cannot
 * re-include it.
 */
export function isIgnored(filePath: string, patterns: GitignorePattern[], isDirectory: boolean): boolean {
	const segments = filePath.split("/").filter(Boolean);
	for (let i = 1; i < segments.length; i++) {
		if (decide(segments.slice(0, i), patterns, true)) return true;
	}
	return decide(segments, patterns, isDirectory);
}

/** The rules of one folder's `.gitignore` (none when it has no `.gitignore`). */
export async function loadGitignore(context: IgnoreContext, dirPath: string): Promise<GitignorePattern[]> {
	const content = await fs.readFile(path.join(dirPath, ".gitignore"), "utf-8").catch(() => "");
	const base = path.relative(context.root, path.resolve(dirPath)).split(path.sep).join("/");
	return parseGitignore(content, base, context.ignoreCase);
}

/**
 * The rules that apply inside `dirPath`, a folder at or below the
 * repository root: every `.gitignore` from the root down to it, shallowest
 * first. Nothing above the root.
 */
export async function gitignoreChain(context: IgnoreContext, dirPath: string): Promise<GitignorePattern[]> {
	const relative = path.relative(context.root, path.resolve(dirPath));
	const segments = relative.split(path.sep).filter(Boolean);
	const chain: GitignorePattern[] = [];
	for (let i = 0; i <= segments.length; i++) {
		chain.push(...(await loadGitignore(context, path.join(context.root, ...segments.slice(0, i)))));
	}
	return chain;
}

/** Whether git ignores an existing path, from its repository's `.gitignore` files. */
export async function isPathIgnored(targetPath: string, isDirectory: boolean): Promise<boolean> {
	const resolved = path.resolve(targetPath);
	const context = await findIgnoreContext(path.dirname(resolved));
	// Outside any repository nothing is ignored. The root is a folder above the file, so the path is never empty
	// and never leaves it.
	return (
		context !== undefined &&
		isIgnored(
			path.relative(context.root, resolved).split(path.sep).join("/"),
			await gitignoreChain(context, path.dirname(resolved)),
			isDirectory
		)
	);
}

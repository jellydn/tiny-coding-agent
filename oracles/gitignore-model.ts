/**
 * The model and history grammar for `gitignore.oracle.ts`, kept in a
 * test-free module so the oracle file and a reconstruction against real
 * `git` can share them.
 *
 * A history describes a project as structure: file paths, `.gitignore`
 * files made of structured rules, the repository's `core.ignoreCase`, the
 * folder that holds the project, and the folder a search starts in. The
 * model reads that structure and answers, the way gitignore(5) states the
 * rules, which files git keeps. It never parses a rendered line and never
 * builds a regular expression, so it shares no step with production.
 */
import fc from "fast-check";

/**
 * Characters for file names and rule literals: `#`, `!`, space, and `\\`
 * exercise gitignore's escapes, `-`, `]`, `:`, and `^` its class syntax,
 * and `1` the digit classes.
 */
export const CHARS = ["a", "b", "A", "x", "#", "!", " ", "\\", "-", "1", "]", ":", "^"] as const;
/** Range bounds for `[lo-hi]` classes; `b-a` style reversed ranges are legal and match nothing. */
export const RANGE_CHARS = ["a", "b", "x", "A"] as const;

/** The twelve POSIX character class names git's wildmatch knows, as in `[[:digit:]]`. */
export const POSIX_NAMES = [
	"alnum",
	"alpha",
	"blank",
	"cntrl",
	"digit",
	"graph",
	"lower",
	"print",
	"punct",
	"space",
	"upper",
	"xdigit",
] as const;
/** Characters a set member may hold. `[` is left out: before `:` it starts a `[:name:]`. */
export const SET_CHARS = ["a", "A", "x", "1", "#", "-", "]", ":", "\\", "^", "!"] as const;

type Char = (typeof CHARS)[number];
type RangeChar = (typeof RANGE_CHARS)[number];
export type PosixName = (typeof POSIX_NAMES)[number];
type SetChar = (typeof SET_CHARS)[number];

/**
 * One member of a `[...]` set. Rendering escapes a character wherever it
 * would otherwise change the set's structure, so `esc` is only a choice
 * where an escape changes nothing.
 */
export type Member =
	| { readonly m: "lit"; readonly c: SetChar; readonly esc: boolean }
	| {
			readonly m: "range";
			readonly lo: SetChar;
			readonly hi: SetChar;
			readonly escLo: boolean;
			readonly escHi: boolean;
	  }
	| { readonly m: "posix"; readonly name: PosixName }
	/** `[:ab:]`, a name git does not know: the whole pattern matches nothing. */
	| { readonly m: "unknown" }
	/** `[:` without its `:]`: a plain `[` and `:`, then `text`; the next `]` closes the set, so it comes last. */
	| { readonly m: "colon"; readonly text: ReadonlyArray<"a" | "x" | "1"> };

/** One token of a path segment pattern (fnmatch with FNM_PATHNAME). */
export type Token =
	| { readonly k: "lit"; readonly c: Char; readonly esc: boolean }
	| { readonly k: "star" }
	| { readonly k: "any" }
	| {
			readonly k: "class";
			readonly neg: boolean;
			readonly lo: RangeChar;
			readonly hi: RangeChar;
			/** Write the negation as `^` instead of `!`. */
			readonly caret: boolean;
			/** Write the first bound escaped, as in `[\\a-b]`. */
			readonly escLo: boolean;
	  }
	/** An unclosed `[` and what follows it: gitignore(5) defers to fnmatch(3), where the whole pattern then never matches. */
	| { readonly k: "open"; readonly rest: ReadonlyArray<Char> }
	/** `[lo-]`: the class of `lo` and `-`. */
	| { readonly k: "dashEnd"; readonly lo: RangeChar }
	/** A `[...]` set of one to three members, negated with `!` (or `^` when `caret`). */
	| { readonly k: "set"; readonly neg: boolean; readonly caret: boolean; readonly members: ReadonlyArray<Member> };

/** A path segment of a rule: `**`, or a sequence of tokens. */
export interface Part {
	readonly globstar: boolean;
	readonly toks: ReadonlyArray<Token>;
}

/** One `.gitignore` line as structure. */
export interface Rule {
	readonly neg: boolean;
	readonly lead: boolean;
	readonly parts: ReadonlyArray<Part>;
	readonly dirOnly: boolean;
	/** Trailing spaces, which gitignore(5) ignores. */
	readonly trail: boolean;
}

/** How a derived rule rewrites one character of the name it copies. */
export type Mask = "keep" | "esc" | "any" | "class" | "range" | "notClass" | "star" | "flip" | "posix" | "set";

/**
 * A rule copied from one of the project's own paths, so that it matches
 * often: `file` picks the path, `cut` drops trailing segments to target a
 * folder, `take` keeps that many trailing segments (behind `**` when it
 * keeps fewer than all), `masks` rewrite characters in turn, and a
 * globstar can replace `globLen` segments from `globAt` (zero segments
 * inserts one). Resolving turns it into an ordinary `Rule`.
 */
export interface DerivedRule {
	readonly k: "derived";
	readonly neg: boolean;
	readonly lead: boolean;
	readonly dirOnly: boolean;
	readonly trail: boolean;
	readonly file: number;
	readonly cut: number;
	readonly take: number;
	readonly masks: ReadonlyArray<Mask>;
	readonly lo: RangeChar;
	readonly hi: RangeChar;
	readonly caret: boolean;
	readonly escLo: boolean;
	/** The class name a `posix` mask writes. */
	readonly posix: PosixName;
	/**
	 * A `set` mask writes the character into these members at `setAt`, as a
	 * literal or, when `setRange`, as the end of a range from `setLo`.
	 */
	readonly setNeg: boolean;
	readonly setMembers: ReadonlyArray<Member>;
	readonly setAt: number;
	readonly setRange: boolean;
	readonly setLo: SetChar;
	readonly globOn: boolean;
	readonly globAt: number;
	readonly globLen: number;
}

export type RuleSpec = Rule | DerivedRule;

export interface IgnoreFile {
	/** The folder that holds this `.gitignore`, relative to the project root. */
	readonly dir: ReadonlyArray<ReadonlyArray<Char>>;
	readonly rules: ReadonlyArray<RuleSpec>;
	/** Put a comment line and a blank line before each rule. */
	readonly comments: boolean;
	/** Free-form extra lines (only the no-error law generates them). */
	readonly raw: ReadonlyArray<string>;
}

/**
 * How the repository records core.ignoreCase. `spelling` picks one of git's
 * boolean spellings and a key casing; `noise` adds the same key with the
 * opposite value in another section; `gitFile` makes `.git` a `gitdir:`
 * pointer file, as a linked worktree has.
 */
export interface GitConfig {
	readonly spelling: number;
	readonly noise: boolean;
	readonly gitFile: boolean;
	/**
	 * 0 for a sound `.git`. Otherwise `.git` is broken: 1 a file that points
	 * at a missing folder, 2 a file with no `gitdir:` line, 3 a file that
	 * points at a folder that is not a git folder, 4 a folder that is not a
	 * git folder (an empty `.git` among them). git refuses each ("not a git
	 * repository") and looks no further up.
	 */
	readonly broken: number;
	/**
	 * For `broken` 3 and 4, what the folder holds, as bits: 1 a valid `HEAD`,
	 * 2 `objects`, 4 `refs`. Never all three, which make a git folder.
	 */
	readonly plain: number;
	/** A sound repository without its `config` file: git reads core.ignoreCase as false. */
	readonly noConfig: boolean;
	/** `.git` is a linked worktree's file (`git worktree add`): `objects`, `refs`, and `config` are in the common folder. */
	readonly linked: boolean;
	/** The value is written quoted, with a comment after it: `ignoreCase = "true" # set`. */
	readonly quoted: boolean;
	/** `config` is a named pipe: a special file is left out, so core.ignoreCase is false. */
	readonly fifoConfig: boolean;
	/** A named pipe named `.gitignore` in the root, when the root has no `.gitignore`: it holds no rules. */
	readonly fifoIgnore: boolean;
	/** Each `.gitignore` starts with a UTF-8 byte order mark, which git skips. */
	readonly bom: boolean;
}

export interface History {
	readonly files: ReadonlyArray<ReadonlyArray<ReadonlyArray<Char>>>;
	readonly ignores: ReadonlyArray<IgnoreFile>;
	readonly ignoreCase: boolean;
	readonly config: GitConfig;
	/** Whether the project is a git work tree at all. */
	readonly inRepo: boolean;
	/** A file to open with read_file (an index into the files), by absolute or relative path. */
	readonly read: { readonly file: number; readonly absolute: boolean };
	/** Name of the folder that holds the project folder; outside the git work tree. */
	readonly parent: ReadonlyArray<string>;
	/** A `.gitignore` in that parent folder, outside the work tree. */
	readonly outer: ReadonlyArray<Rule>;
	/** The folder the search starts in; resolved to its longest existing prefix. */
	readonly search: ReadonlyArray<ReadonlyArray<Char>>;
}

export interface PlannedIgnore {
	readonly dir: string;
	readonly rules: ReadonlyArray<Rule>;
	readonly text: string;
}

export interface Plan {
	/** Project-relative file paths, `/`-separated, sorted, with no file that is also a folder. */
	readonly files: ReadonlyArray<string>;
	/** Folders that must exist: every file's parents and every `.gitignore` folder. */
	readonly dirs: ReadonlyArray<string>;
	/** One entry per folder, shallowest first, rules in line order. */
	readonly ignores: ReadonlyArray<PlannedIgnore>;
	readonly ignoreCase: boolean;
	readonly config: GitConfig;
	readonly inRepo: boolean;
	/** The project-relative file read_file opens. */
	readonly read: { readonly file: string; readonly absolute: boolean };
	readonly parent: string;
	readonly outerText: string;
	readonly outerRules: ReadonlyArray<Rule>;
	/** The search folder, project-relative ("" is the project root). */
	readonly search: string;
}

// ---------------------------------------------------------------------------
// History grammar

/** true about once in `n + 1` draws. */
const rarely = (n: number) => fc.constantFrom(...Array.from({ length: n }, () => false), true);
const char = fc.constantFrom(...CHARS);
const rangeChar = fc.constantFrom(...RANGE_CHARS);
const posixName = fc.constantFrom(...POSIX_NAMES);
const setChar = fc.constantFrom(...SET_CHARS);
/** An unclosed `[` holds no `]`, which would close it. */
const openChar = fc.constantFrom(...CHARS.filter((c) => c !== "]"));
const member: fc.Arbitrary<Member> = fc.oneof(
	{ weight: 3, arbitrary: fc.record({ m: fc.constant("lit" as const), c: setChar, esc: rarely(3) }) },
	{
		weight: 2,
		arbitrary: fc.record({
			m: fc.constant("range" as const),
			lo: setChar,
			hi: setChar,
			escLo: rarely(3),
			escHi: rarely(3),
		}),
	},
	{ weight: 3, arbitrary: fc.record({ m: fc.constant("posix" as const), name: posixName }) },
	{ weight: 1, arbitrary: fc.record({ m: fc.constant("unknown" as const) }) },
	{
		weight: 1,
		arbitrary: fc.record({
			m: fc.constant("colon" as const),
			text: fc.array(fc.constantFrom("a" as const, "x" as const, "1" as const), { maxLength: 2 }),
		}),
	}
);
const name = fc.array(char, { minLength: 1, maxLength: 3 });
const folder = fc.array(name, { minLength: 0, maxLength: 2 });

const token: fc.Arbitrary<Token> = fc.oneof(
	{ weight: 6, arbitrary: fc.record({ k: fc.constant("lit" as const), c: char, esc: fc.boolean() }) },
	{ weight: 2, arbitrary: fc.record({ k: fc.constant("star" as const) }) },
	{ weight: 1, arbitrary: fc.record({ k: fc.constant("any" as const) }) },
	{
		weight: 1,
		arbitrary: fc.record({
			k: fc.constant("class" as const),
			neg: fc.boolean(),
			lo: rangeChar,
			hi: rangeChar,
			caret: fc.boolean(),
			escLo: rarely(3),
		}),
	},
	{ weight: 1, arbitrary: fc.record({ k: fc.constant("open" as const), rest: fc.array(openChar, { maxLength: 2 }) }) },
	{ weight: 1, arbitrary: fc.record({ k: fc.constant("dashEnd" as const), lo: rangeChar }) },
	{
		weight: 2,
		arbitrary: fc.record({
			k: fc.constant("set" as const),
			neg: fc.boolean(),
			caret: fc.boolean(),
			members: fc.array(member, { minLength: 1, maxLength: 3 }),
		}),
	}
);

const part: fc.Arbitrary<Part> = fc.record({
	globstar: rarely(4),
	toks: fc.array(token, { minLength: 1, maxLength: 3 }),
});

export const ruleArb: fc.Arbitrary<Rule> = fc.record({
	neg: rarely(3),
	lead: rarely(3),
	parts: fc.array(part, { minLength: 1, maxLength: 3 }),
	dirOnly: rarely(3),
	trail: rarely(5),
});

const derivedArb: fc.Arbitrary<DerivedRule> = fc.record({
	k: fc.constant("derived" as const),
	neg: rarely(3),
	lead: rarely(3),
	dirOnly: rarely(3),
	trail: rarely(5),
	file: fc.nat({ max: 11 }),
	cut: fc.constantFrom(0, 0, 0, 1, 2),
	take: fc.integer({ min: 1, max: 3 }),
	masks: fc.array(
		fc.constantFrom<Mask>(
			"keep",
			"keep",
			"keep",
			"esc",
			"any",
			"class",
			"range",
			"range",
			"notClass",
			"star",
			"flip",
			"posix",
			"set",
			"set"
		),
		{ maxLength: 6 }
	),
	lo: rangeChar,
	hi: rangeChar,
	caret: fc.boolean(),
	escLo: rarely(3),
	posix: posixName,
	setNeg: rarely(2),
	setMembers: fc.array(member, { maxLength: 2 }),
	setAt: fc.nat({ max: 2 }),
	setRange: rarely(2),
	setLo: setChar,
	globOn: rarely(2),
	globAt: fc.nat({ max: 3 }),
	globLen: fc.constantFrom(0, 0, 1, 2, 3),
});

const ruleSpecArb: fc.Arbitrary<RuleSpec> = fc.oneof(
	{ weight: 1, arbitrary: ruleArb },
	{ weight: 2, arbitrary: derivedArb }
);

/** Free-form `.gitignore` text without line breaks, biased to gitignore syntax. */
const rawLine = fc.string({
	unit: fc.constantFrom(
		"a",
		"b",
		"A",
		"*",
		"?",
		"[",
		"]",
		"!",
		"#",
		"\\",
		"/",
		"-",
		" ",
		"^",
		"(",
		")",
		"{",
		"}",
		"+",
		"$",
		"|",
		"."
	),
	maxLength: 8,
});

export interface ArbOptions {
	/** Vary the folder that holds the project, its outer `.gitignore`, and whether the project is a git work tree. */
	readonly location: boolean;
	/** Vary the search folder. */
	readonly searchFolder: boolean;
	/** Add free-form lines to each `.gitignore`. */
	readonly raw: boolean;
}

/** The project folder's parent when the location does not vary: a name no rule literal can spell. */
export const NEUTRAL_PARENT = "qq";

export function historyArb(options: ArbOptions): fc.Arbitrary<History> {
	return fc.record({
		files: fc.array(fc.array(name, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 12 }),
		ignores: fc.array(
			fc.record({
				dir: folder,
				rules: fc.array(ruleSpecArb, { minLength: 1, maxLength: 4 }),
				comments: rarely(3),
				raw: fc.array(rawLine, { maxLength: options.raw ? 3 : 0 }),
			}),
			{ minLength: 0, maxLength: 3 }
		),
		ignoreCase: fc.boolean(),
		config: fc.record({
			spelling: fc.nat({ max: 5 }),
			noise: rarely(3),
			gitFile: rarely(3),
			broken: fc.constantFrom(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4),
			plain: fc.nat({ max: 6 }),
			noConfig: rarely(9),
			linked: rarely(3),
			quoted: rarely(3),
			fifoConfig: rarely(12),
			fifoIgnore: rarely(12),
			bom: rarely(4),
		}),
		inRepo: options.location ? fc.constantFrom(true, true, true, false) : fc.constant(true),
		read: fc.record({ file: fc.nat({ max: 11 }), absolute: fc.boolean() }),
		parent: options.location
			? fc.array(fc.constantFrom<string>(...CHARS), { minLength: 1, maxLength: 3 })
			: fc.array(fc.constant(NEUTRAL_PARENT), { minLength: 1, maxLength: 1 }),
		outer: fc.array(ruleArb, { maxLength: options.location ? 3 : 0 }),
		search: fc.array(name, { minLength: options.searchFolder ? 1 : 0, maxLength: options.searchFolder ? 2 : 0 }),
	});
}

// ---------------------------------------------------------------------------
// Resolve: the legal plan for a history

const joinName = (n: ReadonlyArray<string>) => n.join("");
const joinPath = (segs: ReadonlyArray<ReadonlyArray<string>>) => segs.map(joinName).join("/");

/**
 * Normalizes a rule so that its rendered line means what its structure
 * says: a segment of stars alone collapses to one `*` (so it never renders
 * as a globstar), an unclosed `[` may only be the last token of the last
 * segment (so no later `]` closes it), and a literal `#` or `!` that would
 * start the line is escaped (so it is neither a comment nor a negation).
 */
export function normalizeRule(rule: Rule): Rule {
	const lastPart = rule.parts.length - 1;
	const parts = rule.parts.map((p, pi) => {
		if (p.globstar) return { globstar: true, toks: [] };
		// `[:` without `:]` ends at the set's closing `]`, so it may only be a set's last member.
		const kept = p.toks
			.filter((t) => t.k !== "open")
			.map((t) =>
				t.k === "set" ? { ...t, members: t.members.filter((m, i) => m.m !== "colon" || i === t.members.length - 1) } : t
			);
		// A segment of stars alone becomes one star; `a**` keeps both (git reads them as one `*`).
		const toks: Token[] = kept.every((t) => t.k === "star") ? kept.slice(0, 1) : [...kept];
		const open = p.toks.find((t) => t.k === "open");
		if (open && pi === lastPart) toks.push(open);
		if (toks.length === 0) toks.push({ k: "lit", c: "a", esc: false });
		return { globstar: false, toks };
	});
	// gitignore(5) drops trailing spaces, so a literal space that would end the line is escaped.
	const last = parts.at(-1);
	const end = last?.toks.at(-1);
	if (last && !rule.dirOnly && end?.k === "lit" && end.c === " " && !end.esc) {
		parts[parts.length - 1] = { globstar: false, toks: [...last.toks.slice(0, -1), { ...end, esc: true }] };
	}
	const first = parts[0]?.toks[0];
	if (!rule.neg && !rule.lead && first?.k === "lit" && (first.c === "#" || first.c === "!") && !first.esc) {
		parts[0] = { globstar: false, toks: [{ ...first, esc: true }, ...(parts[0]?.toks.slice(1) ?? [])] };
	}
	return { ...rule, parts };
}

function renderToken(t: Token): string {
	switch (t.k) {
		case "lit":
			// A backslash is always written escaped; any other literal only when `esc` says so.
			return t.esc || t.c === "\\" ? `\\${t.c}` : t.c;
		case "star":
			return "*";
		case "any":
			return "?";
		case "class":
			return `[${t.neg ? (t.caret ? "^" : "!") : ""}${t.escLo ? "\\" : ""}${t.lo}-${t.hi}]`;
		case "open":
			return `[${t.rest.map((c) => (c === "\\" ? "\\\\" : c)).join("")}`;
		case "dashEnd":
			return `[${t.lo}-]`;
		case "set":
			return `[${t.neg ? (t.caret ? "^" : "!") : ""}${t.members.map((_, k) => renderMember(t, k)).join("")}]`;
	}
}

/**
 * One set member as git's wildmatch reads it in place. A `\\` is always
 * escaped; `]` is literal only first; `!` and `^` first would negate; and an
 * unescaped `-` after a single character starts a range unless the set
 * ends right after it. A range or a `[:name:]` leaves no character for a
 * following `-` to start from.
 */
function renderMember(t: Extract<Token, { k: "set" }>, k: number): string {
	const m = t.members[k] as Member;
	const first = k === 0;
	const prev = t.members[k - 1];
	const afterChar = prev?.m === "lit";
	const write = (c: SetChar, esc: boolean, bound: "lit" | "lo" | "hi") => {
		const must =
			c === "\\" ||
			(c === "]" && !(first && bound !== "hi")) ||
			((c === "!" || c === "^") && first && !t.neg && bound !== "hi") ||
			(c === "-" && bound !== "hi" && afterChar && !(bound === "lit" && k === t.members.length - 1));
		return must || esc ? `\\${c}` : c;
	};
	switch (m.m) {
		case "lit":
			return write(m.c, m.esc, "lit");
		case "range":
			return `${write(m.lo, m.escLo, "lo")}-${write(m.hi, m.escHi, "hi")}`;
		case "posix":
			return `[:${m.name}:]`;
		case "unknown":
			return "[:ab:]";
		case "colon":
			return `[:${m.text.join("")}`;
	}
}

/** The `.gitignore` line for a normalized rule. */
export function renderRule(rule: Rule): string {
	const body = rule.parts.map((p) => (p.globstar ? "**" : p.toks.map(renderToken).join(""))).join("/");
	return `${rule.neg ? "!" : ""}${rule.lead ? "/" : ""}${body}${rule.dirOnly ? "/" : ""}${rule.trail ? "  " : ""}`;
}

export function resolve(history: History): Plan {
	// Files: a path that is also a folder of an earlier path (or the reverse) is dropped.
	const files: string[] = [];
	const dirSet = new Set<string>([""]);
	for (const segs of history.files) {
		const path = joinPath(segs);
		const parents = segs.slice(0, -1).map((_, i) => joinPath(segs.slice(0, i + 1)));
		if (files.includes(path) || dirSet.has(path) || parents.some((p) => files.includes(p))) continue;
		files.push(path);
		for (const p of parents) dirSet.add(p);
	}
	// .gitignore folders: rules for the same folder are concatenated, and the folder is created.
	const byDir = new Map<string, { rules: Rule[]; raw: string[]; comments: boolean }>();
	for (const ig of history.ignores) {
		const dir = joinPath(ig.dir);
		if (files.includes(dir) || files.some((f) => dir.startsWith(`${f}/`))) continue;
		const entry = byDir.get(dir) ?? { rules: [], raw: [], comments: false };
		entry.rules.push(...ig.rules.map((spec) => normalizeRule("k" in spec ? deriveRule(spec, files, dir) : spec)));
		entry.comments ||= ig.comments;
		entry.raw.push(...ig.raw);
		byDir.set(dir, entry);
		const segs = dir === "" ? [] : dir.split("/");
		for (let i = 1; i <= segs.length; i++) dirSet.add(segs.slice(0, i).join("/"));
	}
	const ignores = [...byDir.entries()]
		.sort(([a], [b]) => depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0))
		.map(([dir, { rules, raw, comments }]) => ({
			dir,
			rules,
			text: `${[...rules.flatMap((r) => (comments ? ["#a", "", renderRule(r)] : [renderRule(r)])), ...raw].join("\n")}\n`,
		}));
	// Search folder: its longest prefix that exists as a folder.
	let search = "";
	for (let i = 1; i <= history.search.length; i++) {
		const candidate = joinPath(history.search.slice(0, i));
		if (!dirSet.has(candidate)) break;
		search = candidate;
	}
	const outerRules = history.outer.map(normalizeRule);
	return {
		files: [...files].sort(),
		dirs: [...dirSet].filter((d) => d !== "").sort(),
		ignores,
		ignoreCase: history.ignoreCase && !history.config.noConfig && !history.config.fifoConfig,
		config: history.config,
		inRepo: history.inRepo,
		read: { file: files[history.read.file % files.length] as string, absolute: history.read.absolute },
		parent: history.parent.join(""),
		outerText: outerRules.length ? `${outerRules.map(renderRule).join("\n")}\n` : "",
		outerRules,
		search,
	};
}

function maskToken(c: Char, mask: Mask, spec: DerivedRule): Token {
	const { lo, hi, caret, escLo } = spec;
	const range = (RANGE_CHARS as ReadonlyArray<string>).includes(c) ? (c as RangeChar) : undefined;
	switch (mask) {
		case "esc":
			return { k: "lit", c, esc: true };
		case "any":
			return { k: "any" };
		case "star":
			return { k: "star" };
		case "flip":
			return { k: "lit", c: c === "a" ? "A" : c === "A" ? "a" : c, esc: false };
		case "class":
			return range ? { k: "class", neg: false, lo: range, hi, caret, escLo } : { k: "lit", c, esc: false };
		case "range":
			return { k: "class", neg: false, lo, hi, caret, escLo };
		case "notClass":
			return { k: "class", neg: true, lo, hi, caret, escLo };
		case "posix":
			return { k: "set", neg: false, caret, members: [{ m: "posix", name: spec.posix }] };
		case "set": {
			if (!(SET_CHARS as ReadonlyArray<string>).includes(c)) return { k: "lit", c, esc: false };
			const own: Member = spec.setRange
				? { m: "range", lo: spec.setLo, hi: c as SetChar, escLo, escHi: !escLo }
				: { m: "lit", c: c as SetChar, esc: escLo };
			const at = spec.setAt % (spec.setMembers.length + 1);
			const members = [...spec.setMembers.slice(0, at), own, ...spec.setMembers.slice(at)];
			return { k: "set", neg: spec.setNeg, caret, members };
		}
		default:
			return { k: "lit", c, esc: false };
	}
}

/** The ordinary rule a derived rule stands for, given the resolved files and its `.gitignore` folder. */
function deriveRule(spec: DerivedRule, files: ReadonlyArray<string>, dir: string): Rule {
	const segs = (files[spec.file % files.length] as string).split("/");
	const dirSegs = dir === "" ? [] : dir.split("/");
	const under = segs.length > dirSegs.length && dirSegs.every((d, i) => segs[i] === d);
	let rel = under ? segs.slice(dirSegs.length) : segs.slice(-1);
	rel = rel.slice(0, Math.max(1, rel.length - spec.cut));
	const take = spec.lead ? rel.length : Math.min(spec.take, rel.length);
	let next = 0;
	let parts: Part[] = rel.slice(rel.length - take).map((seg) => ({
		globstar: false,
		toks: [...seg].map((c) =>
			maskToken(c as Char, spec.masks[next++ % Math.max(1, spec.masks.length)] ?? "keep", spec)
		),
	}));
	if (spec.globOn) {
		const at = spec.globAt % (parts.length + 1);
		parts = [
			...parts.slice(0, at),
			{ globstar: true, toks: [] },
			...parts.slice(at + Math.min(spec.globLen, parts.length - at)),
		];
	}
	if (take > 1 && take < rel.length) parts = [{ globstar: true, toks: [] }, ...parts];
	return { neg: spec.neg, lead: spec.lead, dirOnly: spec.dirOnly, trail: spec.trail, parts };
}

const depth = (dir: string) => (dir === "" ? 0 : dir.split("/").length);

// ---------------------------------------------------------------------------
// The model: gitignore(5), stated over structure

const fold = (c: string) => c.toLowerCase();

/**
 * One character against a literal or a class, as git's wildmatch decides it.
 * With core.ignoreCase, git folds the path's character to lower case; an
 * unescaped literal folds too, but an escaped one (`\A`) is compared as
 * written, so an escaped capital never matches. A class `[lo-hi]` holds its
 * first bound even when the range is reversed (`[x-a]` holds `x`), and with
 * core.ignoreCase the folded character or its capital may fall in it.
 */
function tokenMatches(t: Token, c: string, ignoreCase: boolean): boolean {
	switch (t.k) {
		case "lit":
			if (!ignoreCase) return t.c === c;
			return t.esc ? fold(c) === t.c : fold(c) === fold(t.c);
		case "dashEnd": {
			const x = ignoreCase ? fold(c) : c;
			return x === t.lo || x === "-";
		}
		case "class": {
			const holds = (x: string) => x === t.lo || (t.lo <= x && x <= t.hi);
			const x = ignoreCase ? fold(c) : c;
			const hit = holds(x) || (ignoreCase && t.lo <= x.toUpperCase() && x.toUpperCase() <= t.hi);
			return hit !== t.neg;
		}
		case "set": {
			const x = ignoreCase ? fold(c) : c;
			return t.members.some((m) => memberHolds(m, x, ignoreCase)) !== t.neg;
		}
		default:
			return false;
	}
}

const between = (x: string, lo: string, hi: string) => lo <= x && x <= hi;
const isLower = (x: string) => between(x, "a", "z");
const isUpper = (x: string) => between(x, "A", "Z");
const isDigit = (x: string) => between(x, "0", "9");
const isAlpha = (x: string) => isLower(x) || isUpper(x);
/** Printable ASCII, space through `~`. */
const isPrint = (x: string) => between(x, " ", "~");

/**
 * A POSIX class over ASCII, as git's wildmatch reads it. The path character
 * arrives already folded under core.ignoreCase, and then `[:upper:]` also
 * holds lower-case letters, so both case classes hold every letter.
 */
function inPosix(name: PosixName, x: string, ignoreCase: boolean): boolean {
	switch (name) {
		case "alnum":
			return isAlpha(x) || isDigit(x);
		case "alpha":
			return isAlpha(x);
		case "blank":
			return x === " " || x === "\t";
		case "cntrl":
			return x < " " || x === "\x7f";
		case "digit":
			return isDigit(x);
		case "graph":
			return isPrint(x) && x !== " ";
		case "lower":
			return isLower(x);
		case "print":
			return isPrint(x);
		case "punct":
			return isPrint(x) && x !== " " && !isAlpha(x) && !isDigit(x);
		case "space":
			return x === " " || between(x, "\t", "\r");
		case "upper":
			return isUpper(x) || (ignoreCase && isLower(x));
		case "xdigit":
			return isDigit(x) || between(x, "a", "f") || between(x, "A", "F");
	}
}

/**
 * Whether a set member holds the (already folded) character. A range holds
 * its first bound even when reversed, and under core.ignoreCase a lower-case
 * letter also matches when its capital falls in the range. A single
 * character is compared as written, so under core.ignoreCase `A` holds
 * nothing.
 */
function memberHolds(m: Member, x: string, ignoreCase: boolean): boolean {
	switch (m.m) {
		case "lit":
			return x === m.c;
		case "range":
			return x === m.lo || between(x, m.lo, m.hi) || (ignoreCase && isLower(x) && between(x.toUpperCase(), m.lo, m.hi));
		case "posix":
			return inPosix(m.name, x, ignoreCase);
		case "unknown":
			return false;
		case "colon":
			return x === "[" || x === ":" || (m.text as ReadonlyArray<string>).includes(x);
	}
}

/** A pattern git never matches: an unclosed `[`, or a `[:name:]` with a name git does not know. */
const neverMatches = (t: Token) => t.k === "open" || (t.k === "set" && t.members.some((m) => m.m === "unknown"));

/** fnmatch on one path segment: `*` matches any run of characters, `?` one character. */
function segmentMatches(toks: ReadonlyArray<Token>, s: string, ignoreCase: boolean, ti = 0, si = 0): boolean {
	if (ti === toks.length) return si === s.length;
	const t = toks[ti] as Token;
	if (t.k === "star") {
		for (let k = si; k <= s.length; k++) if (segmentMatches(toks, s, ignoreCase, ti + 1, k)) return true;
		return false;
	}
	if (si === s.length) return false;
	const matched = t.k === "any" || tokenMatches(t, s[si] as string, ignoreCase);
	return matched && segmentMatches(toks, s, ignoreCase, ti + 1, si + 1);
}

/**
 * Anchored matching of rule segments against path segments: `**` matches
 * zero or more folders, except a trailing `/**`, which matches everything
 * inside (one or more segments).
 */
function partsMatch(
	parts: ReadonlyArray<Part>,
	segs: ReadonlyArray<string>,
	ignoreCase: boolean,
	pi = 0,
	si = 0
): boolean {
	if (pi === parts.length) return si === segs.length;
	const p = parts[pi] as Part;
	if (p.globstar) {
		const trailing = pi === parts.length - 1 && pi > 0;
		for (let k = trailing ? si + 1 : si; k <= segs.length; k++) {
			if (partsMatch(parts, segs, ignoreCase, pi + 1, k)) return true;
		}
		return false;
	}
	return (
		si < segs.length &&
		segmentMatches(p.toks, segs[si] as string, ignoreCase) &&
		partsMatch(parts, segs, ignoreCase, pi + 1, si + 1)
	);
}

/** Whether a rule matches a path given relative to its `.gitignore` folder. */
export function ruleMatches(rule: Rule, rel: ReadonlyArray<string>, isDir: boolean, ignoreCase: boolean): boolean {
	if (rule.parts.some((p) => p.toks.some(neverMatches))) return false;
	if (rule.dirOnly && !isDir) return false;
	// A slash at the start or in the middle anchors the rule to its .gitignore folder; otherwise it matches a name at any depth.
	const anchored = rule.lead || rule.parts.length > 1;
	if (anchored) return partsMatch(rule.parts, rel, ignoreCase);
	const only = rule.parts[0] as Part;
	return only.globstar || segmentMatches(only.toks, rel[rel.length - 1] as string, ignoreCase);
}

export interface Decision {
	readonly ignored: boolean;
	/** The rule that decided, with its `.gitignore` folder; undefined when no rule matched. */
	readonly by?: { readonly dir: string; readonly rule: Rule };
}

/**
 * Within one `.gitignore` the last matching rule decides, and a deeper
 * `.gitignore` overrides a shallower one. Files outside the work tree,
 * such as the parent folder's `.gitignore`, take no part.
 */
function decide(plan: Plan, segs: ReadonlyArray<string>, isDir: boolean): Decision {
	let decision: Decision = { ignored: false };
	for (const ig of plan.ignores) {
		const dirSegs = ig.dir === "" ? [] : ig.dir.split("/");
		if (dirSegs.length >= segs.length || dirSegs.some((d, i) => d !== segs[i])) continue;
		const rel = segs.slice(dirSegs.length);
		for (const rule of ig.rules) {
			if (ruleMatches(rule, rel, isDir, plan.ignoreCase)) decision = { ignored: !rule.neg, by: { dir: ig.dir, rule } };
		}
	}
	return decision;
}

/** A file inside an ignored folder stays ignored: no rule can re-include it. */
export function explain(plan: Plan, path: string): Decision & { readonly viaFolder: boolean } {
	const segs = path.split("/");
	for (let k = 1; k < segs.length; k++) {
		const d = decide(plan, segs.slice(0, k), true);
		if (d.ignored) return { ...d, viaFolder: true };
	}
	return { ...decide(plan, segs, false), viaFolder: false };
}

/**
 * The files git keeps under the search folder, relative to it, sorted.
 * Outside any git work tree no `.gitignore` applies, so every file is kept
 * (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-05).
 */
/**
 * Whether the project is a git work tree: a broken `.git` counts as none, so
 * no `.gitignore` applies (decision by Dung Huynh Duc (GitHub jellydn), 2026-12-06).
 */
export const inWorkTree = (plan: Plan) => plan.inRepo && plan.config.broken === 0;

export function keptFiles(plan: Plan): string[] {
	const prefix = plan.search === "" ? "" : `${plan.search}/`;
	return plan.files
		.filter((f) => f.startsWith(prefix) && !(inWorkTree(plan) && explain(plan, f).ignored))
		.map((f) => f.slice(prefix.length))
		.sort();
}

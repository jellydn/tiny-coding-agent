/**
 * search-utils.ts — shared formatting and utility helpers for search tools.
 *
 * Extracted from search-tools.ts (Round 7 Candidate #5) so the glob-matching
 * and result-truncation logic can be reused without duplication between the
 * grep and glob tools.
 */

import * as path from "node:path";

/** Maximum results returned by any search tool. */
export const MAX_RESULTS = 100;

/** Maximum line length before truncating output lines. */
export const MAX_LINE_LENGTH = 200;

/** The results of one search: the first MAX_RESULTS it found, kept, and how many more it found. */
export class ResultList {
	readonly shown: string[] = [];
	more = 0;

	add(result: string): void {
		if (this.shown.length < MAX_RESULTS) this.shown.push(result);
		else this.more++;
	}
}

/** The shown results, then the exact number left out. */
export function formatResults(results: ResultList): string {
	const output = results.shown.join("\n");
	return results.more > 0 ? `${output}\n\n... (${results.more} more results truncated)` : output;
}

/** Names each path a search could not read, one line each after the results, so the model sees it. */
export function formatSkipped(skipped: string[]): string {
	return skipped.length > 0 ? `\n\n${skipped.map((p) => `Skipped (permission denied): ${p}`).join("\n")}` : "";
}

/**
 * The error result of a failed grep or glob. The walk fails only with
 * ENOENT ("Path not found") or EACCES ("Permission denied"), so these two
 * messages are the whole set. Shared by grep and glob so both tools report
 * errors the same way.
 */
export function formatSearchError(err: unknown, searchPath: string): { success: false; error: string } {
	const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
	return { success: false, error: `${missing ? "Path not found" : "Permission denied"}: ${searchPath}` };
}

/** The most patterns a glob's braces may stand for; each group multiplies them. */
export const MAX_BRACE_PATTERNS = 1024;

/**
 * `{a,b}` stands for each alternative in turn; `src/*.{ts,tsx}` is `src/*.ts` or `src/*.tsx`. Throws a
 * RangeError, before expanding, when the groups stand for more than MAX_BRACE_PATTERNS patterns.
 */
function expandBraces(pattern: string): string[] {
	const count = [...pattern.matchAll(/\{([^{}]*)\}/g)].reduce((n, m) => n * (m[1] as string).split(",").length, 1);
	if (count > MAX_BRACE_PATTERNS)
		throw new RangeError(`Too many brace alternatives (more than ${MAX_BRACE_PATTERNS}): ${pattern}`);
	const expand = (p: string): string[] => {
		const m = /\{([^{}]*)\}/.exec(p);
		if (!m) return [p];
		const before = p.slice(0, m.index);
		const after = p.slice(m.index + m[0].length);
		return (m[1] as string).split(",").flatMap((alt) => expand(before + alt + after));
	};
	return expand(pattern);
}

const escapeRegex = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

/** A set's text as a regex class body: `x-y` is a range (one with x after y holds nothing), any other character itself. */
function setSource(set: string): string {
	let out = "";
	for (let i = 0; i < set.length; i++) {
		const lo = set[i] as string;
		const hi = set[i + 2];
		if (set[i + 1] === "-" && hi !== undefined) {
			if (lo <= hi) out += `${escapeRegex(lo)}-${escapeRegex(hi)}`;
			i += 2;
		} else out += escapeRegex(lo);
	}
	return out;
}

/** One path segment: `*` any run, `?` one character, `[ab]` or `[!a]` one character of a set, anything else itself. */
function segmentSource(segment: string): string {
	let out = "";
	for (let i = 0; i < segment.length; i++) {
		const c = segment[i] as string;
		const end = c === "[" ? segment.indexOf("]", i + 1) : -1;
		if (c === "*") out += "[^/]*";
		else if (c === "?") out += "[^/]";
		else if (end !== -1) {
			const negated = segment[i + 1] === "!";
			const body = setSource(segment.slice(negated ? i + 2 : i + 1, end));
			out += negated ? `[^/${body}]` : body === "" ? "(?!)" : `[${body}]`;
			i = end;
		} else out += escapeRegex(c);
	}
	return out;
}

/**
 * A glob as a regular expression over a `/`-separated path. A `**` segment
 * stands for zero or more folders, or for one or more parts at the end, so
 * `src/**` lists what is inside `src`. Case is exact.
 */
function globSource(pattern: string): string {
	const segments = pattern.split("/");
	return segments
		.map((segment, i) => {
			const last = i === segments.length - 1;
			if (segment === "**") return last ? "[^/]+(?:/[^/]+)*" : "(?:[^/]+/)*";
			return segmentSource(segment) + (last ? "" : "/");
		})
		.join("");
}

/**
 * Compiles a glob pattern once into a test for paths relative to the search
 * folder; a search calls it once and tests every file with the result.
 */
export function compileGlob(pattern: string): (filePath: string) => boolean {
	const regex = new RegExp(`^(?:${expandBraces(pattern).map(globSource).join("|")})$`);
	return (filePath) => regex.test(filePath.split(path.sep).join("/"));
}

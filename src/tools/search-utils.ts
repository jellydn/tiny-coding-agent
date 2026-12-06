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

/**
 * Format search results with truncation when they exceed the limit.
 */
export function formatResults(results: string[], maxResults: number = MAX_RESULTS): string {
	const truncated = results.length > maxResults;
	const output = results.slice(0, maxResults).join("\n");

	return truncated ? `${output}\n\n... (${results.length - maxResults} more results truncated)` : output;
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

/** `{a,b}` stands for each alternative in turn; `src/*.{ts,tsx}` is `src/*.ts` or `src/*.tsx`. */
function expandBraces(pattern: string): string[] {
	const m = /\{([^{}]*)\}/.exec(pattern);
	if (!m) return [pattern];
	const before = pattern.slice(0, m.index);
	const after = pattern.slice(m.index + m[0].length);
	return (m[1] as string).split(",").flatMap((alt) => expandBraces(before + alt + after));
}

const escapeRegex = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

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
			out += `[${negated ? "^/" : ""}${escapeRegex(segment.slice(negated ? i + 2 : i + 1, end))}]`;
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

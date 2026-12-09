/**
 * file-traversal.ts — shared file-tree walking for the search tools.
 *
 * Extracted from search-tools.ts (Round 10 Candidate #3). Both grep and
 * glob previously inlined the same stack-based, cycle-safe,
 * gitignore-aware directory walk (~45 duplicated lines each). This module
 * factors that traversal into a single walkFiles() helper that both tools
 * build on, plus the per-tool visitors searchFiles() and globFiles().
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { GitignorePattern } from "./gitignore.js";
import { findIgnoreContext, gitignoreChain, isIgnored, loadGitignore } from "./gitignore.js";
import { compileGlob, MAX_LINE_LENGTH, type ResultList } from "./search-utils.js";

/** A file discovered during a walk (directories are only descended into, never surfaced). */
export interface WalkedEntry {
	/** Full path of the entry. */
	path: string;
	/** Entry name (basename). */
	name: string;
	/** Path relative to the walk's base path; the file name when the base is a file. */
	relativePath: string;
}

export interface WalkFilesOptions {
	/** The directory (or file) to walk from. */
	basePath: string;
	/** Called for every file discovered, in the code-unit order of their paths. */
	onFile: (entry: WalkedEntry) => Promise<void> | void;
	/** Called, in the same order, for each folder inside the walk that cannot be read. */
	onSkipped?: (folderPath: string) => void;
}

/** An error the search tools report by its code (formatSearchError): ENOENT as "Path not found", EACCES as "Permission denied". */
function walkError(code: "ENOENT" | "EACCES", basePath: string): NodeJS.ErrnoException {
	return Object.assign(new Error(`${code}: ${basePath}`), { code });
}

const denied = (err: unknown) => {
	const code = (err as NodeJS.ErrnoException).code;
	return code === "EACCES" || code === "EPERM";
};

/** Sort key of a folder entry: a folder's contents sort where `name/` does, so files come out in path order. */
const sortKey = (name: string, isDir: boolean) => (isDir ? `${name}/` : name);

/**
 * Walk a file tree iteratively (explicit stack — no recursion-depth risk),
 * honoring .gitignore rules. A link to a file is walked as a file; links to
 * folders are never followed, so no folder is reached twice. Files arrive sorted by path, so results are the same
 * on every disk.
 *
 * The hidden-entry and node_modules skips are intentional search-tool
 * policy (grep/glob never surface those), baked in for the current
 * consumers. Only files reach onFile — directories are descended into,
 * not surfaced.
 *
 * Named pipes, sockets, and devices are left out: reading a pipe would wait
 * forever. Throws an ENOENT-tagged error when the base path does not exist,
 * and an EACCES-tagged one when it cannot be read.
 */
export async function walkFiles(options: WalkFilesOptions): Promise<void> {
	const { basePath, onFile, onSkipped } = options;
	// Ignore rules come from the repository the walk starts in, matched against repository-relative paths.
	const ignore = await findIgnoreContext(basePath);
	const repoPath = (p: string) =>
		path
			.relative(ignore?.root ?? "", path.resolve(p))
			.split(path.sep)
			.join("/");

	const stat = await fs.stat(basePath).catch((err: unknown) => {
		throw walkError(denied(err) ? "EACCES" : "ENOENT", basePath);
	});
	if (stat.isFile()) {
		const name = path.basename(basePath);
		await onFile({ path: basePath, name, relativePath: name });
		return;
	}

	/**
	 * A folder carries the ignore rules that apply inside it: its own `.gitignore` and every one above it.
	 * A task without rules is a file. A start that is neither file nor folder lists as nothing: readdir fails.
	 */
	type WalkTask = { path: string; relativePath: string; rules?: GitignorePattern[] };
	const rootRules = ignore ? await gitignoreChain(ignore, basePath) : [];
	const stack: WalkTask[] = [{ path: basePath, relativePath: "", rules: rootRules }];

	while (stack.length > 0) {
		const task = stack.pop()!;
		const { rules } = task;
		if (!rules) {
			await onFile({ path: task.path, name: path.basename(task.path), relativePath: task.relativePath });
			continue;
		}
		let entries: import("node:fs").Dirent[];
		try {
			entries = await fs.readdir(task.path, { withFileTypes: true });
		} catch (err) {
			if (!denied(err)) continue;
			if (task.path === basePath) throw walkError("EACCES", basePath);
			onSkipped?.(task.path);
			continue;
		}

		const children = new Map<string, WalkTask>();
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			if (entry.name === "node_modules") continue;

			const entryPath = path.join(task.path, entry.name);
			// A link counts as the file it points to; a link to a folder, or to nothing, is left out.
			if (entry.isSymbolicLink()) {
				if (!(await fs.stat(entryPath).catch(() => null))?.isFile()) continue;
			} else if (!entry.isFile() && !entry.isDirectory()) continue;
			const isDir = entry.isDirectory();
			if (isIgnored(repoPath(entryPath), rules, isDir)) continue;
			const relativePath = path.join(task.relativePath, entry.name);
			children.set(
				sortKey(entry.name, isDir),
				isDir
					? {
							path: entryPath,
							relativePath,
							rules: ignore ? [...rules, ...(await loadGitignore(ignore, entryPath))] : [],
						}
					: { path: entryPath, relativePath }
			);
		}
		// sort() compares code units. The stack pops the last push first, so push the largest key first.
		for (const key of [...children.keys()].sort().reverse()) stack.push(children.get(key) as WalkTask);
	}
}

/**
 * Search file contents under a path for lines matching a regex, appending
 * "path:line: content" entries to results. An include pattern without `/`
 * matches the file name at any depth; one with `/` matches the path under
 * the search path.
 */
export async function searchFiles(
	searchPath: string,
	regex: RegExp,
	includePattern: string | undefined,
	results: ResultList,
	skipped: string[] = []
): Promise<void> {
	const included = includePattern === undefined ? undefined : compileGlob(includePattern);
	const byPath = includePattern?.includes("/");
	await walkFiles({
		basePath: searchPath,
		onSkipped: (folder) => skipped.push(folder),
		onFile: async (entry) => {
			if (included && !included(byPath ? entry.relativePath : entry.name)) return;
			if (await searchInFile(entry.path, regex, results)) return;
			// The search path itself cannot be read: the whole search fails.
			if (entry.path === searchPath) throw walkError("EACCES", searchPath);
			skipped.push(entry.path);
		},
	});
}

/**
 * Read a file and append matching lines to results, each as it is in the
 * file (cut at MAX_LINE_LENGTH). Returns false when the file may not be
 * read; other read errors are logged and skipped (not thrown) so one bad
 * file doesn't abort the search.
 */
export async function searchInFile(filePath: string, regex: RegExp, results: ResultList): Promise<boolean> {
	try {
		const content = await fs.readFile(filePath, "utf-8");
		// A file of zero bytes holds no line.
		const lines = content === "" ? [] : content.split("\n");
		// The piece after a final newline is not a line.
		if (content.endsWith("\n")) lines.pop();

		for (const [i, line] of lines.entries()) {
			if (!regex.test(line)) continue;
			const shown = line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)}...` : line;
			results.add(`${filePath}:${i + 1}: ${shown}`);
		}
	} catch (err) {
		if (denied(err)) return false;
		const error = err as NodeJS.ErrnoException;
		// Log unexpected errors (ENOENT is common due to race conditions)
		if (error.code !== "ENOENT") console.warn(`Skipping ${filePath}: ${error.message}`);
	}
	return true;
}

/**
 * Find files under a base path whose path under it matches a glob pattern,
 * appending full paths to results.
 */
export async function globFiles(
	basePath: string,
	pattern: string,
	results: ResultList,
	skipped: string[] = []
): Promise<void> {
	const matches = compileGlob(pattern);
	await walkFiles({
		basePath,
		onSkipped: (folder) => skipped.push(folder),
		onFile: (entry) => {
			if (matches(entry.relativePath)) {
				results.add(entry.path);
			}
		},
	});
}

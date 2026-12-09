import { globFiles, searchFiles } from "./file-traversal.js";
import { formatResults, formatSearchError, formatSkipped, ResultList } from "./search-utils.js";
import type { Tool, ToolResult } from "./types.js";

export const grepTool: Tool = {
	name: "grep",
	description: "Search file contents with regex support. Returns matching lines with file paths and line numbers.",
	parameters: {
		type: "object",
		properties: {
			pattern: {
				type: "string",
				description: "The regex pattern to search for",
			},
			path: {
				type: "string",
				description: "The directory or file path to search in (defaults to current directory)",
			},
			case_sensitive: {
				type: "boolean",
				description: "Whether the search is case-sensitive (default: true)",
			},
			include: {
				type: "string",
				description:
					"Glob pattern to filter files: without '/' it matches the file name at any depth (e.g., '*.ts'); with '/' it matches the path under `path` (e.g., 'src/**/*.ts')",
			},
		},
		required: ["pattern"],
	},
	async execute(args: Record<string, unknown>): Promise<ToolResult> {
		const {
			pattern,
			path: searchPath,
			case_sensitive,
			include,
		} = args as {
			pattern: string;
			path?: string;
			case_sensitive?: boolean;
			include?: string;
		};

		try {
			const regex = new RegExp(pattern, case_sensitive === false ? "i" : "");

			const results = new ResultList();
			const skipped: string[] = [];
			await searchFiles(searchPath ?? ".", regex, include, results, skipped);
			const found = results.shown.length === 0 ? "No matches found." : formatResults(results);
			return { success: true, output: found + formatSkipped(skipped) };
		} catch (err) {
			if (err instanceof SyntaxError) {
				return { success: false, error: `Invalid regex pattern: ${pattern}` };
			}
			if (err instanceof RangeError) return { success: false, error: err.message };
			return formatSearchError(err, searchPath ?? ".");
		}
	},
};

export const globTool: Tool = {
	name: "glob",
	description: "Find files by glob pattern (e.g., **/*.ts). Returns matching file paths.",
	parameters: {
		type: "object",
		properties: {
			pattern: {
				type: "string",
				description: "Glob pattern to match files (e.g., '**/*.ts', 'src/**/*.js', '*.json')",
			},
			path: {
				type: "string",
				description: "The directory to search in (defaults to current directory)",
			},
		},
		required: ["pattern"],
	},
	async execute(args: Record<string, unknown>): Promise<ToolResult> {
		const { pattern, path: searchPath } = args as {
			pattern: string;
			path?: string;
		};

		try {
			const results = new ResultList();
			const skipped: string[] = [];
			await globFiles(searchPath ?? ".", pattern, results, skipped);
			const found = results.shown.length === 0 ? "No matching files found." : formatResults(results);
			return { success: true, output: found + formatSkipped(skipped) };
		} catch (err) {
			if (err instanceof RangeError) return { success: false, error: err.message };
			return formatSearchError(err, searchPath ?? ".");
		}
	},
};
export const searchTools: Tool[] = [grepTool, globTool];

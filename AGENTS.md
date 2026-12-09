# Tiny Coding Agent - Development Guide

## Build Commands

```bash
bun run dev              # Watch mode
bun run build            # Compile to binary (outputs tiny-agent)
bun run generate:skills  # Regenerate embedded skills
bun run generate:models  # Refresh the model picker list from models.dev
bun run typecheck        # Type check (tsc --noEmit)
bun run lint             # Lint (biome check)
bun run lint:fix         # Auto-fix lint issues
bun run format           # Format code (biome format)
bun run format:check     # Check formatting only
bun test                 # Run all tests
bun test <file>          # Run single test file (e.g., "bun test tools/file.test.ts")
bun test <pattern>       # Run tests matching pattern (e.g., "bun test memory")
bun test:watch           # Watch mode for TDD

# Release workflow (runs test, typecheck, lint first)
bun run release:patch    # Patch release
bun run release:minor    # Minor release
bun run release:major    # Major release
```

## Code Style

### Imports & Naming

```typescript
import * as fs from "node:fs/promises"; // Node built-ins with node: prefix
import OpenAI from "openai"; // External deps
import type { Tool } from "./types.js"; // Internal: .js extension

// Naming: kebab-case (files), PascalCase (classes/types), camelCase (vars/functions),
// SCREAMING_SNAKE_CASE (constants), _prefix (private members)
```

### TypeScript

- ES modules with TypeScript 5+, strict mode
- Compiler options in `tsconfig.json`:
  - `verbatimModuleSyntax`: Requires explicit `import type` for types
  - `noUncheckedIndexedAccess`: Accessing indexed types requires validation
  - `noImplicitOverride`: Override methods must use `override` keyword
- Paths: Use `@/*` alias (e.g., `import { Tool } from "@/tools/types.js"`)
- Use `satisfies` for type narrowing with validation
- Use `zod` for runtime validation of inputs and configs

### Strings & Variables

```typescript
const message = "text"; // Double quotes
let count = 0; // let only when reassigning
const timeout = args.timeout ?? 60000; // ?? for nullish coalescing defaults
```

### React & JSX

- Project uses Ink (React for CLI) for UI components
- Use function components with TypeScript interfaces for props
- Avoid class components

```typescript
import React from "react";
import { Box, Text } from "ink";

interface Props {
  message: string;
}

export const Message: React.FC<Props> = ({ message }) => (
  <Box><Text>{message}</Text></Box>
);
```

### Error Handling

Return structured results, never throw for expected failures:

```typescript
try {
  await fs.readFile(filePath, "utf-8");
} catch (err) {
  const error = err as NodeJS.ErrnoException;
  if (error.code === "ENOENT") {
    return { success: false, error: `File not found: ${filePath}` };
  }
  return { success: false, error: error.message };
}
```

Use specific error codes: `ENOENT`, `EACCES`, `EISDIR`, `ENOTDIR`.

### Async Patterns

```typescript
async function fetchData(url: string): Promise<Result<Data>> {
  try {
    const response = await fetch(url);
    if (!response.ok) return { success: false, error: `HTTP ${response.status}` };
    return { success: true, data: await response.json() };
  } catch (err) {
    return { success: false, error: (err as Error).message };
  }
}
```

### Tidying Practices

- **Guard Clauses**: Move preconditions to top, return early
- **Helper Variables**: Extract complex expressions
- **Dead Code**: Delete unused code
- **Normalize Symmetries**: Use consistent patterns

## Testing

Use bun:test with `describe`, `it`, `expect`. Clean up resources in beforeEach/afterEach:

```typescript
import { describe, it, expect, beforeEach, afterEach } from "bun:test";

describe("MemoryStore", () => {
  const tempFile = "/tmp/test-memory.json";

  beforeEach(() => {
    try {
      unlinkSync(tempFile);
    } catch {
      /* ignore */
    }
  });

  it("should evict oldest memories when over max limit", () => {
    const store = new MemoryStore({ filePath: tempFile, maxMemories: 3 });
    store.add("1");
    store.add("2");
    store.add("3");
    store.add("4");
    expect(store.count()).toBe(3);
  });
});
```

**Write tests that give confidence**: Test behavior, not implementation details.

## Project Structure

```
src/
  agents/     # Agent system (plan, build, explore agents, state management)
  core/       # Agent loop, memory, tokens
  tools/      # Built-in tools (file, bash, grep, glob, web)
  providers/  # LLM clients (OpenAI, Anthropic, Ollama, OpenRouter, OpenCode)
  mcp/        # MCP client integration
  cli/        # CLI interface
  config/     # Configuration loading
  skills/     # Skill loading (agentskills.io + custom SKILL.md files)
  ui/         # Ink React components for CLI output
  utils/      # Shared utilities
```

## Agent Workflow

1. **Understand First**: Read relevant files before making changes
2. **Plan First**: Propose a plan before editing, break into manageable steps
3. **Test-Driven**: Run tests after changes to verify correctness
4. **Typecheck & Lint**: Always run `bun run typecheck && bun run lint` after changes

## General Guidelines

- Keep responses concise and actionable
- Never run destructive commands
- Use our conventions for file names, tests, and commands
- Keep code clean and organized; avoid over-engineering
- Write clear, modular code with meaningful names
- Prefer self-documenting code; add comments where necessary
- Avoid tight coupling and excessive dependencies

<!-- BEGIN @tanstack/oracles (template 4) -->

## Oracle tests

This repository tests its design with `@tanstack/oracles`. An oracle
captures the code's design as laws and enforces them against an independent
model. Work oracle first, production second.

**Who owns what.** The laws belong to the people who maintain this
repository: what the code promises, the authority for each promise, and its
limits. Propose a law, but do not adopt or change one without their
approval. The production code that the oracles own is yours. Whenever you
change it, do a good job, not a minimal or lazy one: the fast, small,
elegant version, as an optimizing compiler for the oracle would write it.
Anything that keeps every oracle passing is allowed, so a big refactor is
fine when it makes the code better; the oracle is the review. Keep it in
proportion to the task: improve the code the work touches, and when you see
a larger win elsewhere, offer it instead of turning the task into a long
optimization project.

**How the work goes.**

- **Probe first.** Before you propose anything, call the real code with
  small scripts and show what they print. Every law and every finding comes
  with a probe that can be rerun.
- **Propose the laws, then build only the approved ones.** Each law is a
  "For every …" sentence with where its promise is written: the docs, a
  test, or a maintainer's decision. A question nobody has decided is fine:
  state it as a limit.
- **Red first, like TDD, but the oracle goes red.** A bug becomes a law and
  a history that fail on the unchanged code. Then fix production at once,
  and show the run going green.
- **Never weaken or quarantine an oracle:** no skip, no `test.fails`, no
  loosened expectation, no switch that turns a check off.
- **Build the strongest model the laws need.** Compare every observable
  result they speak about. The model states the rule a user relies on,
  never the code's algorithm, even when the docs describe that algorithm.
  Give each law a calibration: a wrong answer the check must reject.
- **When you work on oracles, run them only through the gap check, never
  Vitest alone.** CI runs `bun run test:oracles` (Vitest) as a plain
  pass/fail check; that step is not oracle work and needs no gap check. It
  prints each test file's result first, then each gap as it is judged, and
  ends with one `oracle-gaps: done` line. A run
  can take minutes: start it in the background with output to a log at a
  path of its own (never a fixed path under `/tmp`), and read the new lines
  every few seconds, acting on a failure first. Stop a
  run only by the process ID you recorded, never by name.
- **Green is not done.** A gap is a change to the owned code that no law
  notices. There are no equivalent mutants: never call one equivalent.
  Widen the histories or the check until the oracle sees it, and keep going
  until a bug or a design question turns up.
- **Report classes of bugs:** the rule broken, and the measured share of
  generated inputs that break it. Never call one minor.

**Skills.**

- To explore an area of the code (or the whole repository), find where an
  oracle would help, or propose a new one, read
  `node_modules/@tanstack/oracles/skills/oracles-explore/SKILL.md` in full
  and follow it.
- Before you create or change an oracle, or change production code that an
  oracle owns, read `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`
  in full and follow it.
- Before you review oracle work, read
  `node_modules/@tanstack/oracles/skills/oracles-review/SKILL.md` in full.
- Before you act on review findings, read
  `node_modules/@tanstack/oracles/skills/oracles-evaluate-review/SKILL.md` in
  full.
- Lint: not available here (TypeScript 7: typescript-eslint does not support
  it yet, so the `@tanstack/eslint-plugin-oracles` presets cannot parse the
  oracle files). Run `bun run lint` (Biome) on each oracle file and each
  changed production file after you edit it, and fix every report.
- Typecheck each oracle file after you edit it with `bun run typecheck`
  (Vitest strips types without checking them).
- Oracle files: `oracles/**/*.oracle.ts`, with their models in
  `oracles/*-model.ts`. Gap check: `bun run oracles:gaps` (it runs
  `oracle-gaps --package . --source <the owned files> --seed 1`; run it in
  the background with its output in a log of its own).

<!-- END @tanstack/oracles -->

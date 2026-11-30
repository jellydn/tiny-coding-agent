# Tiny Coding Agent Development Tasks
# Requires: just (https://github.com/casey/just)
# Install: cargo install just OR brew install just

# List available recipes
default:
    @just --list

# Run in watch mode
dev: generate
    bun --watch index.ts

# Generate embedded skills
generate-skills:
    bun run scripts/generate-embedded-skills.ts

# Generate gitignored source files (version constant and embedded skills)
generate:
    bun run generate:version
    bun run generate:skills

# Build the binary
build: generate
    bun build index.ts --compile --outfile=tiny-agent
    ln -sf tiny-agent tiny-agent-dev

# Run all tests
test:
    bun test

# Run tests in watch mode
test-watch:
    bun test --watch

# Run specific test file (e.g., just test-file tools/file.test.ts)
test-file FILE:
    bun test {{FILE}}

# Run tests matching pattern (e.g., just test-pattern memory)
test-pattern PATTERN:
    bun test {{PATTERN}}

# Type check
typecheck: generate
    bun run tsc --noEmit

# Lint code
lint:
    bun run lint

# Lint and auto-fix issues
lint-fix:
    bun run lint:fix

# Format code
format:
    bun run format

# Check formatting without modifying files
format-check:
    bun run format:check

# Quick check: lint and type check
check: lint typecheck

# Run all checks (test, typecheck, lint)
pre: test check

# Release patch version (bumps x.y.Z)
release-patch: pre
    bunx bumpp patch --yes

# Release minor version (bumps x.Y.z)
release-minor: pre
    bunx bumpp minor --yes

# Release major version (bumps X.y.z)
release-major: pre
    bunx bumpp major --yes

# Install dependencies and generate gitignored source files
install: && generate
    bun install

# Clean build artifacts
clean:
    rm -f tiny-agent tiny-agent-dev

# Run the built binary
run *ARGS:
    ./tiny-agent {{ARGS}}

# Full development cycle: clean, install, build, test
cycle: clean install build test

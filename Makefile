# Tiny Coding Agent Development Tasks
# Requires: make (usually pre-installed on Unix systems)

.DEFAULT_GOAL := help
.PHONY: help dev generate generate-version generate-skills build test test-watch typecheck lint lint-fix format format-check pre release-patch release-minor release-major install clean cycle check

# Default target: show help
help:
	@echo "Available targets:"
	@echo "  make dev              - Run in watch mode"
	@echo "  make generate         - Generate version constant and embedded skills"
	@echo "  make generate-version - Generate version constant"
	@echo "  make generate-skills  - Generate embedded skills"
	@echo "  make build            - Build the binary"
	@echo "  make test             - Run all tests"
	@echo "  make test-watch       - Run tests in watch mode"
	@echo "  make typecheck        - Type check"
	@echo "  make lint             - Lint code"
	@echo "  make lint-fix         - Lint and auto-fix issues"
	@echo "  make format           - Format code"
	@echo "  make format-check     - Check formatting"
	@echo "  make pre              - Run all checks (test, typecheck, lint)"
	@echo "  make release-patch    - Release patch version"
	@echo "  make release-minor    - Release minor version"
	@echo "  make release-major    - Release major version"
	@echo "  make install          - Install dependencies and generate files"
	@echo "  make clean            - Clean build artifacts"
	@echo "  make cycle            - Full development cycle"
	@echo "  make check            - Quick check (lint + typecheck)"

# Run in watch mode
dev:
	bun run dev

# Generate embedded skills
generate-skills:
	bun run scripts/generate-embedded-skills.ts

# Generate gitignored source files (version constant and embedded skills)
generate:
	bun run generate:version
	bun run generate:skills

# Generate build metadata
generate-version:
	bun run generate:version

# Build the binary
build:
	bun run build
	ln -sf tiny-agent tiny-agent-dev

# Run all tests
test:
	bun run test

# Run tests in watch mode
test-watch:
	bun run test:watch

# Type check
typecheck:
	bun run typecheck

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
install:
	bun install
	$(MAKE) generate

# Clean build artifacts
clean:
	rm -f tiny-agent tiny-agent-dev

# Full development cycle: clean, install, build, test
cycle: clean install build test

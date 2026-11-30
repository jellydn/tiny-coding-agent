# Tiny Coding Agent

<p align="center">
  <img src="docs/logo.svg" alt="Tiny Coding Agent Logo" width="120" height="120">
  <br>
  <a href="https://agents.md/"><img src="https://img.shields.io/badge/AGENTS.md-supported-green" alt="AGENTS.md supported"></a>
</p>

A lightweight, extensible coding agent built in TypeScript that helps developers with coding tasks across TypeScript, React, JavaScript, Node.js, Bash, and markdown/JSON.

## Features

- **Rich Terminal UI**: Ink-powered CLI with components for messages, spinners, and tool output
- **TTY Detection**: Automatically adapts to terminal capabilities with plain text fallback
- **Multi-Provider LLM Support**: Works with OpenAI, Anthropic, Ollama, OpenRouter, OpenCode, OpenCode Go, Z.AI, Z.AI Coding Plan, ClinePass, QwenCloud, and Command Code
- **MCP Client Integration**: Connect to Model Context Protocol servers for extended capabilities
- **Built-in Tools**: File operations, bash execution, grep, glob, and web search
- **Memory System**: User-initiated persistent storage with relevance-based retrieval
- **Agent Skills**: Reusable prompts from agentskills.io or custom SKILL.md files
- **Plugin System**: Extend the agent with custom tools
- **Lifecycle Hooks**: Review and modify plans before execution (e.g. plannotator)
- **JSON Output Mode**: Machine-readable output for tooling integration

## Quick Install

### One-line Install (macOS/Linux)

```bash
curl -fsSL https://raw.githubusercontent.com/jellydn/tiny-coding-agent/main/scripts/install.sh | sh
```

This downloads the latest release binary for your platform and installs it to `~/.local/bin/`.

**Safer alternative** (inspect before running):

```bash
curl -fsSL -o install.sh https://raw.githubusercontent.com/jellydn/tiny-coding-agent/main/scripts/install.sh
less install.sh  # inspect the script
sh install.sh
```

**Note:** After installation, add `~/.local/bin` to your PATH if not already present.

### Homebrew (macOS)

```bash
brew install jellydn/tap/tiny-agent
```

### Build from Source

```bash
git clone https://github.com/jellydn/tiny-coding-agent.git
cd tiny-coding-agent
bun install
bun run build
./tiny-agent --help
```

### System Requirements

| Requirement  | Minimum Version |
| ------------ | --------------- |
| macOS        | 11.0 (Big Sur)  |
| Linux        | glibc 2.28+     |
| Architecture | x64 or arm64    |

## Provider Login (Onboarding)

Connect an LLM provider so you can start chatting. The `login` command walks you through picking a provider and entering your API key — no manual config editing required.

```bash
tiny-agent login            # Interactive provider picker (recommended for first run)
tiny-agent login openai     # Connect OpenAI directly
tiny-agent login anthropic  # Connect Anthropic directly
tiny-agent login ollama     # Configure local Ollama (no API key needed)
tiny-agent login qwencloud # Connect QwenCloud directly
tiny-agent login opencodeGo    # Connect the OpenCode Go subscription
tiny-agent login zaiCodingPlan # Connect the Z.AI Coding Plan subscription
tiny-agent login status     # Show which providers are connected
```

**What it does:**

1. Shows your current provider connection status.
2. Lets you pick a provider (OpenAI, Anthropic, Ollama, OpenRouter, OpenCode, OpenCode Go, Z.AI, Z.AI Coding Plan, ClinePass, QwenCloud, Command Code).
3. Prompts for your API key with **masked input** (typed characters show as `*`).
4. Saves the key to `~/.tiny-agent/config.yaml` and suggests a default model for that provider.

Get an API key from your provider:

| Provider   | Where to get an API key                          |
| ---------- | ------------------------------------------------ |
| OpenAI     | <https://platform.openai.com/api-keys>           |
| Anthropic  | <https://console.anthropic.com/settings/keys>    |
| OpenRouter | <https://openrouter.ai/keys>                     |
| OpenCode   | <https://opencode.ai>                            |
| OpenCode Go | <https://opencode.ai/go> (subscription; uses your OpenCode key) |
| Z.AI       | <https://open.bigmodel.cn/usercenter/apikeys>    |
| Z.AI Coding Plan | <https://z.ai/manage-apikey/apikey-list> (subscription) |
| ClinePass  | <https://cline.bot>                              |
| QwenCloud  | <https://home.qwencloud.com> (requires Token Plan) |
| Ollama     | No key needed — runs locally. Install from <https://ollama.com> |

> **Tip:** For better security, store the key in an environment variable instead of the config file. After running `login`, replace `apiKey: sk-...` with `apiKey: ${OPENAI_API_KEY}` and `export OPENAI_API_KEY=your-key` in your shell profile.

## Provider Logout

Remove a provider's API key from your config. If the logged-out provider was your active default model, you'll be prompted to pick a new one from the remaining connected providers.

```bash
tiny-agent logout            # Interactive picker — choose which provider to disconnect
tiny-agent logout openai     # Remove OpenAI's API key directly
tiny-agent logout status     # Show which providers have keys set
```

**What it does:**

1. Shows your current provider connection status.
2. Lets you pick a provider to disconnect (only providers with an API key set are listed).
3. Removes the `apiKey` field from that provider's config entry — the provider entry itself is preserved (e.g. a custom `baseUrl` stays).
4. If the logged-out provider was the active default model, prompts you to select a new default from the remaining connected providers.

> **Note:** `logout` refuses for Ollama (local) since there's no API key to remove. Use `tiny-agent login ollama` to reconfigure the base URL instead.

## Troubleshooting

### "command not found: tiny-agent"

The binary is not in your PATH. Add it:

```bash
# For bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc

# For zsh
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
```

### API key errors

The quickest fix is to run the login command, which prompts for your key with masked input and writes it to the config file:

```bash
tiny-agent login        # Interactive picker
tiny-agent login openai # Or connect a specific provider directly
```

Alternatively, set your API key as an environment variable:

```bash
export OPENAI_API_KEY="your-key"
export ANTHROPIC_API_KEY="your-key"
export OLLAMA_API_KEY="your-key"
```

Or configure in `~/.tiny-agent/config.yaml`:

```yaml
providers:
  openai:
    apiKey: ${OPENAI_API_KEY}
```

Check which providers are connected at any time with `tiny-agent login status`.

## Uninstallation

To remove the installed binary:

```bash
rm ~/.local/bin/tiny-agent
```

Or if installed via Homebrew:

```bash
brew uninstall tiny-agent
brew untap jellydn/tap
```

## Configuration

A default config is automatically created on first run with:

- **Suggested Model**: GLM 4.7 (requires Zai API key) or Kimi 2.5 free from OpenCode (requires OpenCode Zen API key)
- **Local Fallback**: Ollama configured for local models
- **Context7 MCP**: Up-to-date library documentation (no API key needed)
- **All Tools**: Enabled by default (can be disabled in config)

To customize, create `~/.tiny-agent/config.yaml`:

### Full Configuration Example

```yaml
# Default model to use
defaultModel: qwen2.5-coder:7b

# System prompt (optional, overrides default)
systemPrompt: "You are a helpful coding assistant."

# Provider configurations
providers:
  # OpenAI (GPT models)
  openai:
    apiKey: ${OPENAI_API_KEY}
    baseUrl: https://api.openai.com/v1 # Optional: custom base URL

  # Anthropic (Claude models)
  anthropic:
    apiKey: ${ANTHROPIC_API_KEY}

  # Ollama (local or cloud)
  ollama:
    baseUrl: http://localhost:11434 # Local Ollama
    # For Ollama Cloud, use:
    # baseUrl: https://ollama.com
    # apiKey: ${OLLAMA_API_KEY}

  # OpenRouter
  openrouter:
    apiKey: ${OPENROUTER_API_KEY}

  # OpenCode
  opencode:
    apiKey: ${OPENCODE_API_KEY}

# MCP servers for extended capabilities (opt-in - only configured servers are enabled)
mcpServers:
  # Context7: Documentation lookups for libraries/frameworks
  context7:
    command: npx
    args: ["-y", "@upstash/context7-mcp"]

  # Serena: Semantic code operations (optional, requires uv)
  # Install uv first: curl -LsSf https://astral.sh/uv/install.sh | sh
  # serena:
  #   command: uvx
  #   args:
  #     [
  #       "--from",
  #       "git+https://github.com/oraios/serena",
  #       "serena-mcp-server",
  #       "--context",
  #       "ide",
  #       "--project",
  #       ".",
  #       "--open-web-dashboard",
  #       "false",
  #     ]

# Disable specific MCP tools by pattern (glob-style matching)
# disabledMcpPatterns:
#   - "mcp_serena_*memories*"    # Disable Serena memory tools
#   - "mcp_serena_*onboarding*"  # Disable Serena onboarding tools

# Lifecycle hooks (optional — review/modify plans before execution)
# hooks:
#   - name: plannotator-review-plan
#     event: post-plan-generate
#     command: plannotator
#     args: ["--review"]
#     inputMode: stdin
#     enabled: true
#     applyModifications: true
#   - name: plannotator-review-build
#     event: pre-build-execute
#     command: plannotator
#     args: ["--review"]
#     inputMode: stdin
#     enabled: false  # double review is opt-in

# Disable all MCP servers
# mcpServers: {}

# Or use CLI to manage MCP servers:
# tiny-agent mcp list              # List available servers
# tiny-agent mcp enable context7   # Enable context7
# tiny-agent mcp disable serena    # Disable serena

# Tool configurations
tools:
  read_file:
    enabled: true
  write_file:
    enabled: true
  edit_file:
    enabled: true
  list_directory:
    enabled: true
  bash:
    enabled: true
  grep:
    enabled: true
  glob:
    enabled: true
  web_search:
    enabled: false

# Memory settings (optional)
memoryFile: ~/.tiny-agent/memories.json
maxMemoryTokens: 2000

# Context tracking (optional)
maxContextTokens: 16000
trackContextUsage: true
```

### Ollama Cloud Setup

For access to larger cloud-hosted models via [Ollama Cloud](https://ollama.com/cloud):

Get your API key and export it as an environment variable:

```bash
export OLLAMA_API_KEY="your-api-key"
```

**Config:**

```yaml
defaultModel: gpt-oss:120b
providers:
  ollama:
    baseUrl: https://ollama.com
    apiKey: ${OLLAMA_API_KEY}
```

### QwenCloud (Token Plan)

[QwenCloud](https://home.qwencloud.com) provides an OpenAI-compatible API for Qwen3.x, DeepSeek V4, and GLM-5.2 models behind a static API key (requires a Token Plan subscription).

```bash
# Get API key from https://home.qwencloud.com
export QWENCLOUD_API_KEY="your-api-key"
```

**Config:**

```yaml
providers:
  qwencloud:
    apiKey: ${QWENCLOUD_API_KEY}
```

**Available models** (use the `qw/` prefix):

- `qw/glm-5.2` - GLM-5.2 (200K context)
- `qw/qwen3.8-max-preview` - Qwen3.8 Max Preview (262K, reasoning)
- `qw/qwen3.7-plus` - Qwen3.7 Plus (1M context, reasoning + vision)
- `qw/qwen3.7-max` - Qwen3.7 Max (262K, reasoning)
- `qw/qwen3.6-flash` - Qwen3.6 Flash (131K, fast + vision)
- `qw/deepseek-v4-pro` - DeepSeek V4 Pro (1M context, reasoning)

**Usage:**

```bash
tiny-agent --model qw/glm-5.2 "fix this bug"
tiny-agent --model qw/qwen3.8-max-preview "write a function"
```

### OpenCode Zen

[OpenCode Zen](https://opencode.ai/zen) provides curated, tested models for coding agents.

```bash
# Get API key from https://opencode.ai/auth
export OPENCODE_API_KEY="your-api-key"
```

**Config:**

```yaml
providers:
  opencode:
    apiKey: ${OPENCODE_API_KEY}
```

**Models:** the `/model` picker lists the newest OpenCode models and every free model, such as `opencode/big-pickle`. tiny-agent talks to OpenCode over chat/completions, so it lists only models served on that API (GLM, Kimi, DeepSeek, MiniMax, Qwen, and the free models). OpenCode's Claude, GPT, and Gemini models use other APIs and are not listed.

**Usage:**

```bash
tiny-agent --provider opencode --model opencode/big-pickle "fix this bug"
tiny-agent --provider opencode --model opencode/kimi-k3.1-pro "write a function"
```

### OpenCode Go (subscription)

[OpenCode Go](https://opencode.ai/go) is OpenCode's subscription plan. It uses your OpenCode API key and the `opencode-go/` model prefix.

```yaml
providers:
  opencodeGo:
    apiKey: ${OPENCODE_API_KEY}
```

```bash
tiny-agent --model opencode-go/kimi-k3.1-pro "fix this bug"
```

### Z.AI Coding Plan (subscription)

The [Z.AI Coding Plan](https://docs.z.ai/devpack/overview) serves GLM models on its own endpoint. Use your Z.AI API key and the `zai-coding-plan/` model prefix.

```yaml
providers:
  zaiCodingPlan:
    apiKey: ${ZAI_API_KEY}
```

```bash
tiny-agent --model zai-coding-plan/glm-5.4 "fix this bug"
```

### ClinePass (subscription)

[ClinePass](https://docs.cline.bot/getting-started/clinepass) ($9.99/mo) gives access to a curated set of open coding models through the Cline API. Create a key at [app.cline.bot](https://app.cline.bot) under **Settings > API Keys** and use the `cline-pass/` model prefix.

```yaml
providers:
  clinepass:
    apiKey: ${CLINE_API_KEY}
```

```bash
tiny-agent --model cline-pass/deepseek-v4.1-flash "fix this bug"
```

The picker lists every model in the ClinePass catalog, not only the newest ones.

### Command Code

[Command Code](https://commandcode.ai/docs/provider) serves its models over an OpenAI-compatible Provider API. Create a key in Command Code Studio and use the `commandcode/` model prefix.

```yaml
providers:
  commandcode:
    apiKey: ${CMD_API_KEY}
```

```bash
tiny-agent --model commandcode/deepseek/deepseek-v4.1-flash "fix this bug"
```

On the **Go ($1/mo)** plan, API requests are paid from credits, not from the Go allowance. Without credits, requests fail with `403 upgrade_required`. GOAT and higher plans include API access. Claude models are served only on Anthropic `/messages`, so the picker does not list them.

### Model picker list

The `/model` picker shows the newest models for each configured provider, plus each provider's free models, marked "(Free)". The list comes from the [models.dev](https://models.dev) catalog and is stored in `src/ui/model-list.generated.ts`. To refresh it:

```bash
bun run generate:models
```

## CLI Commands

| Command                     | Description                          |
| --------------------------- | ------------------------------------ |
| `tiny-agent chat`           | Interactive chat session             |
| `tiny-agent run "prompt"`   | Single prompt, then exit             |
| `tiny-agent login`          | Connect a provider (onboarding)      |
| `tiny-agent login status`   | Show provider connection status      |
| `tiny-agent logout`         | Remove a provider's API key          |
| `tiny-agent logout status`  | Show which providers have keys set   |
| `tiny-agent config`         | Show current config                  |
| `tiny-agent status`         | Show provider, MCP, tools            |
| `tiny-agent mcp`            | Manage MCP servers                   || `tiny-agent memory`         | Manage memories                                      |
| `tiny-agent skill`          | Manage skills                                        |
| `tiny-agent hooks`          | Manage lifecycle hooks                               |
| `tiny-agent review`         | Run review hooks on the current plan                 |

### MCP Server Management

```
tiny-agent mcp list              # List available MCP servers
tiny-agent mcp enable <name>     # Enable a default MCP server
tiny-agent mcp disable <name>    # Disable an MCP server
tiny-agent mcp add <name> <cmd>  # Add a custom MCP server
```

**Default MCP Servers:**

- **context7**: Documentation lookup via `@upstash/context7-mcp`
- **serena**: Semantic code operations (requires `uv`)

**Examples:**

```bash
# Enable serena (opt-in, requires uv)
tiny-agent mcp enable serena

# Disable serena
tiny-agent mcp disable serena

# Add a custom MCP server
tiny-agent mcp add myserver npx -y @org/mcp-server
```

### Options

| Option              | Description                                             |
| ------------------- | ------------------------------------------------------- |
| `--model <name>`    | Override default model                                  |
| `--provider <name>` | Override provider (openai\|anthropic\|ollama\|openrouter\|opencode\|opencodeGo\|zai\|zaiCodingPlan\|clinepass\|qwencloud\|commandcode) |
| `--json`            | Output in JSON format (for programmatic consumption)    |
| `--verbose, -v`     | Enable verbose logging                                  |
| `--save`            | Save conversation to file                               |
| `--no-memory`       | Disable memory                                          |
| `--allow-all, -y`   | Auto-approve all tool confirmations                     |

### Tool Confirmation

Dangerous tools require confirmation before execution:

- **Destructive**: `write_file`, `edit_file`, `bash` (git commit, rm, redirection)
- **Sensitive files**: `read_file` (.env, SSH keys, credentials)
- **External**: MCP tools

**Smart Detection**: Safe bash commands like `git status`, `ls`, `cat`, `npm test` skip confirmation.

**Interactive Prompt**:

```
⚠️  The following operations will be performed:
  [1] write_file: Will create or overwrite file
      (path="example.ts")
  [2] bash: Destructive command: rm file.txt

Approve all? (y/N), or enter number to approve individually:
```

**Bypass Confirmations**: Use `--allow-all` or `-y` flag for automation/CI.

## Agent Skills

Tiny-agent supports **Agent Skills** - reusable prompt templates that can be loaded and used during conversations. Skills are defined in `SKILL.md` files with YAML frontmatter.

### Built-in Skills

The agent includes several built-in skills for common tasks. Type `@` to see available skills, or use `/skill` to list them.

### Custom Skills Directory

Add your own skills by creating `SKILL.md` files in skill directories:

```yaml
# ~/.tiny-agent/skills/my-custom-skill/SKILL.md
---
name: my-custom-skill
description: A custom skill for XYZ tasks
allowedTools:
  - read_file
  - edit_file
  - write_file
---

You are an expert at XYZ. When given a task:
1. First analyze the codebase to understand the structure
2. Then implement the requested changes
3. Finally verify your changes work correctly
```

Enable custom skills directories in config:

```yaml
skillDirectories:
  - ~/.tiny-agent/skills/ # Global: available in all projects
  - .skills/ # Project-local: .skills/ directory in your project
```

### Skill Format

Each skill must have a `SKILL.md` file with:

```yaml
---
name: skill-name
description: Brief description of what the skill does
allowedTools: # Optional: restrict which tools can be used
  - read_file
  - write_file
license: MIT # Optional
---
# Skill content (Markdown)
Your skill prompt here...
```

The skill content is loaded as a system prompt modification when the skill is activated.

### Loading Skills

The agent supports skills from multiple sources:

- **[vercel/agent-skills](https://github.com/vercel-labs/agent-skills)**: Community-contributed skills (limited selection)

  ```bash
  git clone https://github.com/vercel-labs/agent-skills.git ~/.tiny-agent/skills/vercel-agent-skills
  ```

- **[skills.sh](https://skills.sh/)**: Browse and download individual skills from a larger registry

Skills are automatically discovered from `SKILL.md` files in your configured skill directories.

### Chat Commands

| Command         | Description                                            |
| --------------- | ------------------------------------------------------ |
| `/help`         | Show available commands                                |
| `/clear`        | Clear conversation history                             |
| `/model <name>` | Switch model                                           |
| `/login`        | Show provider connection status + onboarding guidance  |
| `/logout`       | Show logout guidance (use top-level `tiny-agent logout`)  |
| `/tools`        | View tool execution history                            |
| `/mcp`          | Show MCP server status                                 |
| `/memory`       | List stored memories                                   |
| `/skill [name]` | List all skills, or load a specific skill              |
| `@<skill-name>` | Load a skill (type @ to see picker)                    |
| `/review`       | Run review hooks on the current plan (e.g. plannotator) |
| `/exit`         | Exit chat (Ctrl+D also works)                          |

## Lifecycle Hooks

Hooks allow external commands to intercept the agent's lifecycle at defined points — review plans, modify content, approve or reject before execution. This is the foundation for human-in-the-loop integrations like [plannotator](https://github.com/backnotprop/plannotator).

### Lifecycle Events

| Event | When it fires | What the hook receives |
|-------|-------------|----------------------|
| `post-plan-generate` | After `planAgent()` generates a plan, before saving | Plan text (Markdown) |
| `pre-build-execute` | Before `buildAgent()` starts executing steps | Plan text (Markdown) |
| `post-explore-complete` | After `exploreAgent()` completes | Findings report text |

### Installing Presets

Install a built-in hook preset with a single command:

```bash
tiny-agent hooks install plannotator   # Install plannotator review hooks
tiny-agent hooks list                  # Show installed hooks
tiny-agent hooks presets               # List available presets
tiny-agent hooks enable <name>         # Enable a hook
tiny-agent hooks disable <name>        # Disable a hook
tiny-agent hooks remove <name>         # Remove a hook
```

**Plannotator** ([github.com/backnotprop/plannotator](https://github.com/backnotprop/plannotator)) opens the plan in a browser UI where you can annotate, edit, approve, or reject before execution. The plan-review hook is enabled by default; the build-review hook is disabled by default (double review is opt-in).

```bash
npm install -g plannotator   # or use npx plannotator
```

### Manual Configuration

Add hooks to `~/.tiny-agent/config.yaml`:

```yaml
hooks:
  - name: my-review-hook
    event: post-plan-generate
    command: ./review.sh
    args: ["--plan"]
    inputMode: stdin        # "stdin" (pipe) or "arg" (append as last arg)
    enabled: true
    timeoutMs: 0            # 0 = no timeout (wait for human review)
    applyModifications: true # use the hook's modified content
```

### Review from Chat

The `/review` chat command loads hooks from config, runs `post-plan-generate` hooks on the current plan, and saves the modified plan back to the state file — all without exiting the chat session.

```
> /review
```

Hooks are external CLI commands (not in-process plugins). They receive content via stdin and return modified content via stdout. If the hook binary isn't installed, it's skipped gracefully — the agent continues without review. See [ADR-015](docs/adr/015-lifecycle-hooks-system.md) for the full design.

## Custom Plugins

Add tools via `~/.tiny-agent/plugins/<name>.js`:

```javascript
export default {
  name: "my_tool",
  description: "What this tool does",
  parameters: {
    type: "object",
    properties: { input: { type: "string" } },
    required: ["input"],
  },
  async execute({ input }) {
    return { success: true, output: "result" };
  },
};
```

Enable in config:

```yaml
tools:
  my_tool: { enabled: true }
```

## Project Structure

```
src/
  core/       # Agent loop, memory, context
  tools/      # Built-in tools
  providers/  # LLM clients (OpenAI, Anthropic, Ollama)
  mcp/        # MCP client
  cli/        # CLI interface
  ui/         # Ink UI components (App, Message, Spinner, ToolOutput)
```

## Observability

Every agent run is traced end-to-end so you can debug failures, measure latency, and estimate cost. Trace metadata is emitted as structured JSON logs and OpenTelemetry spans, and the final stream chunk carries an `observability` summary.

### What is captured

- A unique `traceId` per run, propagated through retrieval, tool execution, and the LLM call.
- Structured JSON logs with `traceId`, `event`, `model`, `provider`, latency, token usage, estimated cost, and sanitized errors.
- OpenTelemetry spans: `http.request` → `retrieval` / `tool.execution` / `llm.request`, with `ai.*`, `tool.*`, and `retrieval.*` attributes.
- Normalized token usage (input / output / total / cached / reasoning) across providers. Missing usage is logged as `unavailable`, never fabricated.
- Estimated USD cost from `src/observability/model-pricing.json`, labeled as an estimate.

### Privacy

- Full prompt/response logging is **off by default**; only a redacted, truncated preview is stored.
- API keys, authorization headers, passwords, and `sk-…` tokens are redacted from logs and previews.
- Stack traces are never exposed to clients; only sanitized error type and message are logged.

### Demo

Run the trace demo without any API key:

```bash
bun run index.ts trace --mock "explain request tracing"
# or, after building:
./tiny-agent trace --mock "explain request tracing"
```

Output shows the trace ID, latency, token counts, and estimated cost. Add `--json` for a machine-readable response including the `meta` block.

### Configuration

Observability can be tuned via environment variables (override config-file values):

| Variable | Default | Description |
|----------|---------|-------------|
| `TINY_AGENT_TELEMETRY_ENABLED` | `true` | Enable OpenTelemetry tracing (console exporter). |
| `TINY_AGENT_LANGFUSE_ENABLED` | `false` | Enable optional Langfuse integration (also requires `LANGFUSE_*` env vars). |
| `TINY_AGENT_LOG_FULL_PROMPTS` | `false` | Log full prompt/response text instead of a redacted preview. |
| `TINY_AGENT_PREVIEW_LENGTH` | `200` | Max characters of the prompt/response preview. |
| `TINY_AGENT_DETAILED_RESPONSE_META` | `true` | Include detailed usage metadata in the response `meta` block. |
| `TINY_AGENT_PRICING_CONFIG` | _embedded_ | Path to an override pricing JSON file. |
| `LANGFUSE_SECRET_KEY` | _unset_ | Langfuse secret key (enables Langfuse when set with the public key). |
| `LANGFUSE_PUBLIC_KEY` | _unset_ | Langfuse public key. |
| `LANGFUSE_BASE_URL` | `https://cloud.langfuse.com` | Langfuse backend URL. |

The OpenTelemetry exporter is configurable (`src/observability/telemetry.ts`) so an OTLP backend can be added later without changing tracing logic. Langfuse and telemetry failures are isolated and never break a user request.

## Architecture

See [docs/adr/](docs/adr/) for architectural decisions:

- 001: Project Architecture
- 002: LLM Provider Abstraction
- 003: MCP Client Implementation
- 004: Context Management (Handoff)
- 005: Tool System Design
- 006: Plugin System
- 007: Model Registry Pattern
- 008: Memory System
- 009: Tool Confirmation System
- 010: Ink CLI Integration
- 011: Multi-Agent System (Plan/Build/Explore)
- 012: GatewayOpenAIProvider Base Class (30% threshold)
- 013: ClinePass Live Model Lookup
- 014: Login Command Onboarding Design
- 015: Lifecycle Hooks System
- 016: Agent Decomposition
- 017: Incremental Context Design
- 018: Deferred Tool Discovery
- 019: Code Mode Design

## Development

This project follows the [AGENTS.md](https://agents.md/) standard for guiding coding agents. See [AGENTS.md](AGENTS.md) for:

- Build commands: `bun run dev`, `bun run build`, `bun test`
- TypeScript conventions and code style
- Testing patterns with bun:test

### Fresh Clone Setup

Two source files are generated: `src/utils/version-constant.ts` (gitignored, so not in a fresh clone) and `src/skills/embedded-content.ts`. Generate them after you clone, or `dev`, `build`, and type checks fail with `Cannot find module './version-constant.js'`:

```bash
git clone https://github.com/jellydn/tiny-coding-agent.git
cd tiny-coding-agent
just install       # bun install + generate both files
```

Without Just, run the same steps:

```bash
bun install
bun run generate:version
bun run generate:skills
```

`make install` does the same. The `dev`, `build`, `test`, and `typecheck` package scripts (and the Make and Just recipes that call them) regenerate the version file automatically, and `build` also regenerates the skills file. Run `just generate` or `make generate` to regenerate both after you change skills or the version.

### Using Make or Just

For easier development, you can use either **Make** (traditional) or **Just** (modern alternative):

**Using Make** (pre-installed on most Unix systems):
```bash
make help          # Show all available targets
make dev           # Run in watch mode
make build         # Build the binary
make test          # Run tests
make check         # Quick check (lint + typecheck)
```

**Using Just** (install with `cargo install just` or `brew install just`):
```bash
just               # List all available recipes
just dev           # Run in watch mode
just build         # Build the binary
just test          # Run tests
just check         # Quick check (lint + typecheck)
```

Both provide the same functionality - choose whichever you prefer!

For a complete list of commands and more details, see the [Development Tasks Guide](docs/development-tasks.md).

## License

MIT

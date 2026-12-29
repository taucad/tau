---
title: 'ACP Agent Policy'
description: 'Rules every external ACP agent profile and host must meet for install locations, discovery, probes, refusals, fix commands, sign-in, version floors, default permission modes, and how its tool calls and task lists map onto Tau presentation.'
status: active
created: '2026-11-15'
updated: '2026-12-28'
related:
  - docs/policy/agent-prose-policy.md
  - docs/research/acp-agent-install-paths-blueprint.md
  - docs/research/external-agent-acp-topology.md
  - docs/research/task-list-consistency-blueprint.md
  - docs/policy/testing-policy.md
  - docs/policy/compatibility-policy.md
  - docs/policy/library-api-policy.md
---

# ACP Agent Policy

Internal reference for adding or changing an external ACP agent profile (Claude Code, Codex, Grok Build and later ones) and for any host that discovers, probes or signs in to one.

## Rationale

An external agent runs the user's own vendor CLI under the user's own login. Vendors install that CLI in different places, a desktop app starts without the user's shell PATH, and adapters describe sign-in in their own terms. Tau's first three agents diverged by accident: one had app-bundle fallbacks, one had no fix commands, a slow probe was reported as "not installed", and one sign-in card offered Tau's own binary. A profile is the only per-agent knowledge in the tree, so it must be complete, and one conformance suite must hold every profile to the same rules.

## Scope

This policy covers `acpAgentProfiles`, discovery, the version probe, refusal codes, fix commands, re-discovery, sign-in commands and the permission mode a chat starts in, in the desktop app and in `tau serve`. Inside a turn it covers only how the agent's tool calls and task lists map onto Tau's presentation (rule 15); what an external agent's text must read like, and what Tau sends an agent to that end, is the [Agent Prose Policy](agent-prose-policy.md) (its rule 15).

## Rules

### 1. One Profile, Complete

Declare everything Tau knows about an agent's install locations, its install, update and login commands, and its version floor in its entry of `acpAgentProfiles` (`packages/host/src/acp/registry.ts`). Every reviewed profile satisfies `ReviewedAcpAgentProfile`. Never add a table, switch or string keyed by agent id for these concerns in another tier; surfaces render the descriptor.

**Why**: Three partial tables in three files is how one agent came to have no fix commands and another a wrong one.

**Enforced by**: `ReviewedAcpAgentProfile` (compile time) and `packages/host/src/acp/registry.conformance.test.ts`.

| Field                                       | Rule                                                                                                              |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `cli`, `minimumCliVersion`, `versionSample` | Required. The sample is a real `--version` line                                                                   |
| `fallbackExecutables`                       | A key for `darwin`, `linux` and `win32`; an empty list carries a comment saying no location outside PATH is known |
| `installCommand`, `updateCommand`           | A `posix` and a `windows` line, from the vendor's documentation                                                   |
| `updates`                                   | The npm package, the vendor installer's own directories and what turns updates off, each with evidence (rule 16)  |
| `loginCommand`                              | Starts with `cli`                                                                                                 |
| `loginArgs`                                 | The words of `loginCommand` after `cli`, none needing quotes; `[cli, ...loginArgs]` spells `loginCommand`         |
| `defaultModePreference`                     | Mode ids, `auto` first, each with its adapter evidence (rule 14)                                                  |

### 2. Declare Verified Install Locations

Search PATH first, then the profile's fallbacks in order. A fallback is a vendor installer directory, a Homebrew prefix or a vendor app bundle. Give each entry a comment that cites the vendor's document, the vendor's installer source, or a dated observation. Leave out a location nobody verified. Use `*` only as a whole path segment; it resolves to the newest version. Apply the version floor to a fallback exactly as to PATH.

**Why**: A guessed path is searched forever, and an unlisted vendor path refuses an installed agent.

CORRECT:

```typescript
fallbackExecutables: {
  // From x.ai/cli/install.sh:206 (BIN_DIR), read 2026-11-15.
  darwin: ['~/.grok/bin/grok', '~/.local/bin/grok'],
  linux: ['~/.grok/bin/grok', '~/.local/bin/grok'],
  // From x.ai/cli/install.ps1:374, read 2026-11-15.
  win32: ['~/.grok/bin/grok.exe'],
},
```

INCORRECT:

```typescript
// apps/desktop: a directory added to the app's PATH so one agent is found
const fallbackPathEntries = () => ['/opt/homebrew/bin', join(homedir(), '.grok/bin')];
```

An undocumented vendor location is allowed only as the last entry for its platform, with a dated observation, and is re-observed at each quarterly pin review.

### 3. Launch Parity

Resolve the same executable from Finder, the Dock, the Start menu, a `.desktop` entry, a terminal and `tau serve`. Never make discovery depend on the login-shell import.

**Why**: A desktop app starts with the launcher's PATH, not the user's shell PATH.

The process that runs a turn must give the adapter the same account variables that discovery saw. On the desktop, discovery runs in main, but turns spawn from the services utility, whose environment has no `HOME` or `USER`. So main hands each adapter its allowlisted values on `spawnEnv` (`withMainAgentEnvironment`).

**Why**: Claude Code finds its macOS keychain sign-in by `USER`. Without it, a signed-in CLI answered "not logged in" on every turn, while discovery listed it as available.

### 4. Run the File You Found, Never Through a Shell

Use the located file for the version probe, the session and `executableEnv`. Never start a CLI with `shell: true`. On Windows, never select a `.cmd` or `.bat` file. Locate a `*` fallback again before a spawn when its file is gone.

**Why**: A shell adds quoting and injection risk; Node does not spawn a shim without one; a versioned path moves when the vendor app updates.

### 5. Refuse With the Code That Is True

| Outcome                                                             | Code                                      | Fix command |
| ------------------------------------------------------------------- | ----------------------------------------- | ----------- |
| No file on PATH or at any fallback, or `ENOENT`                     | `CLI_NOT_FOUND`                           | install     |
| Parsed version below the floor                                      | `CLI_TOO_OLD`                             | update      |
| Timeout, signal, non-zero exit, permission or any other probe error | `EXTERNAL_AGENT_UNAVAILABLE`              | none        |
| Adapter package missing, or without a bin                           | `ADAPTER_NOT_INSTALLED`, `ADAPTER_NO_BIN` | none        |

Never report a failed probe as "not installed". Never refuse an agent because its model probe failed or its version line could not be parsed; log a warning for the latter.

CORRECT:

```typescript
if (error.killed) {
  return {
    id,
    code: 'EXTERNAL_AGENT_UNAVAILABLE',
    message: `${path} --version did not answer within ${budget} ms.`,
  };
}
```

INCORRECT:

```typescript
catch (error) {
  return { id, code: 'CLI_NOT_FOUND', message: String(error) };
}
```

### 6. Log Every Refusal With Its Message

Log the agent id, the code and a message naming what was tried: the path or the locations searched, the elapsed time against the budget, the exit code or signal. `tau serve` prints the message and the fix command. Keep the message on the host; never put it on the descriptor or send it to telemetry.

**Why**: A code without its message cannot be diagnosed, and the message holds local paths.

### 7. Keep the Library Probe Budgets

Use the version and model probe budgets from `packages/host`. Never pass a smaller `probeTimeout` from a host.

**Why**: A host-local override made one surface refuse what another advertised.

### 8. Clear a Refusal When the User Fixes It

Where a host has a user-facing agent list, re-probe refused profiles on the next listing, at most once per 30 s, and re-post the adapters. Do not disturb running sessions.

Re-discover every agent every ten minutes on every host, the desktop and `tau serve` alike, and fold each answer in with `refreshAcpAgentDiscovery`: a model one answer omits stays listed until `acpModelWithdrawalRefreshes` refreshes in a row have omitted it, and an agent whose model probe answered nothing keeps its list. At most one refresh per ten minutes counts towards that withdrawal.

On the desktop, also refresh in the background when a listing is answered from a discovery older than a minute, and tell every open window when the descriptors change. Opening the model picker lists again when its listing is older than a minute.

**Why**: Claude Code listed only its unversioned aliases on a boot under load, so one short list is not a withdrawal; but a list kept forever offers a model the CLI withdrew, and every turn on it fails.

### 9. Fix Commands Come From the Profile

Resolve one `fixCommand` on the host for the host's own platform and send it on the refused descriptor. Use vendor-documented commands only. Send none for a code the user cannot act on.

**Why**: The host knows its platform; a surface can only guess it.

### 10. Show a Sign-In Command That Works

List Tau's `cli-login` method first on every sign-in surface. Name the CLI by its bare name when it was found on PATH and by its quoted absolute path otherwise. Drop an advertised terminal command that runs the host's own runtime or names the adapter's module path. Quote every surfaced command for the host's shell. On POSIX, single-quote an argument that is empty or holds anything outside `[A-Za-z0-9_@%+=:,./-]`, writing each `'` inside it as `'\''`. On Windows, double-quote an argument that is empty or holds whitespace, `"`, `'`, `` ` `` or `$`, escape each `` ` ``, `"` and `$` inside it with a backtick, and write a quoted program as `& "..."` so PowerShell runs it.

**Why**: An adapter describes sign-in as its own process invocation, which is Tau's binary when Tau hosts the adapter.

CORRECT:

```text
claude auth login
'/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex' login
```

INCORRECT:

```text
/Applications/Tau.app/Contents/Frameworks/Tau Helper.app/Contents/MacOS/Tau Helper .../claude-agent-acp/dist/index.js --cli auth login --claudeai
```

Run a sign-in only in the desktop's sign-in tab, and only the profile's own:

- The page names an agent id and nothing else. Main finds the adapter in its own discovery and starts it with `acpLoginLaunch`: the located `executablePath` (located again, rule 4), the profile's `loginArgs` and the adapter's own environment (`acpAdapterEnvironment`, so `configEnv` such as `CLAUDE_CONFIG_DIR` applies). Never a shell, a renderer-supplied string or a command an adapter advertised.
- Open each sign-in as its own workbench tab beside the Terminal, one per agent; never inside the user's shell. Show the command filled in exactly as the card shows it (bare on `PATH`, the quoted path for a fallback, D10); start it only on the user's Enter or click.
- Tau code never parses, logs, stores or forwards the tab's input or output beyond drawing it; the vendor's page opens in the default browser, never in a Tau window.
- One running sign-in per agent; stop it when its tab, window or the app closes. The tab ends when the CLI exits and reports the exit code alone: a real exit 0 retries the refused turn once, as **Try again** would; a non-zero exit or a signal leaves the card with how it ended. Key the offer on the host that refused the turn, not on the composer. Add no polling.
- A surface with no local Terminal (a browser, a remote host) keeps the command to copy.

**Why**: The user completes the vendor's own flow in a process Tau starts but never reads, which keeps sign-in inside the vendor's terms (`docs/research/claude-code-acp-terms-review.md`, Finding 2) and lands the login where the agent reads it.

### 11. Tie the Version Floor to the Adapter Pin

Change an adapter pin, its `minimumCliVersion` and, when the banner changed, its `versionSample` in the same commit.

### 12. Descriptor Evolution

Add a descriptor field only as optional, and land it in the wire schema, the API DTO and the UI one release before any host emits it. Do not add a refusal code for a condition an existing code describes.

**Why**: Every tier parses the descriptor strictly, so an older client drops the whole agent list when it meets an unknown field or code.

### 13. Conformance and Qualification

Every profile passes `registry.conformance.test.ts` and `login.conformance.test.ts` unmodified; adding a profile adds no test file. `login.adapter-contract.integration.test.ts` passes against each pinned adapter. Before a profile ships, and at each quarterly pin review, run the opt-in real-vendor smokes and record them in Tau Brain. State a platform with no recorded device run as unqualified in `apps/docs/content/docs/editor/external-agents.mdx`.

### 14. Start in Auto, Never in Bypass

A new chat starts in the first mode of the profile's `defaultModePreference` that the agent or its current model offers. The list starts with `auto`, then the most permissive mode that still keeps a vendor safety boundary: the agent edits workspace files without asking but does not lift every check. Never list a plan mode or a bypass mode (`bypassModeIds`: Claude `bypassPermissions`, Codex `agent-full-access`, Grok `always-approve`). The one exception is `grokNoAutoFallback`, Grok's `always-approve` while Grok has not reported Auto as enabled (PR5 amendment, operator 2026-11-17T03:42Z). The host applies the rule before the prompt, keyed on mode ids (`packages/host/src/acp/acp-modes.ts`); no surface adds its own.

Keep a mode the person picked for as long as the agent offers it, through model switches and restarts. A chat Tau defaulted follows its model: it falls back when the model loses `auto` and returns to `auto` when it comes back. A chat whose record predates this rule keeps its mode. Filter plan values out of the mode menu and never apply one; show the adapter's mode names and descriptions unchanged.

| Agent       | Advertised                                                       | Starts in                                |
| ----------- | ---------------------------------------------------------------- | ---------------------------------------- |
| Claude Code | `auto` (supporting models), `default`, `acceptEdits`, `dontAsk`… | `auto`, else `acceptEdits`               |
| Codex       | `read-only`, `agent`, `agent-full-access`                        | `agent`                                  |
| Grok        | `ask`, `auto` (once enabled), `always-approve`                   | `auto`, else `always-approve` (operator) |

**Why**: Operator ruling PR5 (2026-11-17T03:25Z): a fresh chat that asks before writing `main.ts` is not acceptable, and plan mode is no longer relevant. It replaces, for new chats, the earlier rule of keeping the user's native permission mode.

**Enforced by**: `acp-modes.test.ts` (no profile lists a plan or bypass id but the ruled Grok fallback) and the `default permission mode (PR5)` cases in `acp-session.machine.test.ts` and `run.integration.test.ts`.

### 15. Map Calls, Questions and Task Lists Onto Tau's Presentation

An agent's calls, questions and task lists read the same as Tau's own agent's. Map each through the shared host and UI seams, never through a table or branch keyed by agent id in a surface.

| Concern                    | Where it maps                                                                                                                                              | Rule                                                                                                                                                                                                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A call to Tau's MCP server | `normalizedTauMcpCall` (`packages/host/src/acp/session.ts`)                                                                                                | Record the canonical Tau tool name and its parsed arguments, so the call draws the native Tau card. Add the agent's MCP spelling there: Claude `mcp__tau__<tool>`, Grok `use_tool` with `tau__<tool>`, Codex `rawInput.server` and `rawInput.tool`                                                          |
| Any other call's name      | `acpNativeToolNamePaths`, or the profile's `nativeToolName`                                                                                                | Read the agent's programmatic tool name into `call.nativeName` (Grok Build's is `_meta["x.ai/tool"].name`); a title is a fallback, not a name. UI surfaces read it through `agentToolName`                                                                                                                  |
| A call's summary           | `apps/libs/chat-ui/src/utils/external-call-summary.ts`                                                                                                     | Recognise the title or kind once, for every agent                                                                                                                                                                                                                                                           |
| The agent's task list      | ACP `plan` update, read by `apps/libs/chat-ui/src/utils/task-list-source.ts`                                                                               | Send the whole list as a `plan` on every change. Use only `pending`, `in_progress` and `completed`; the adapter maps any other vendor status to the nearest of them. The chat's latest list from any agent draws the one task card                                                                          |
| The agent's own todo tool  | `agentTaskListToolNames` in `task-list-source.ts`                                                                                                          | When the tool also sends the list as a `plan`, add its name with the source evidence, so the call draws no row. A tool whose list reaches Tau no other way stays a row until its adapter sends the plan                                                                                                     |
| The agent's question       | `elicitation-questions.ts` (ACP form elicitation: Claude `AskUserQuestion`, Codex `request_user_input`) or the agent's own extension (`grok-questions.ts`) | Map it into the shared question record, keyed by the agent's tool call id, so the call draws Tau's question card. Add the tool's native name to `questionToolNames` in `apps/libs/chat-ui/src/utils/question-tool.ts` with source evidence, so the call stands alone and the sidebar reads it as a question |
| A plan document            | `plan_update` with `markdown` or `file`                                                                                                                    | Stays the Agent plan section; it is not a task list                                                                                                                                                                                                                                                         |

**Why**: Operator rulings 2026-12-04: task updates and questions from every agent, Tau's own and each ACP agent, use the same task card and question card, and a future agent gets the same MCP, question and task-list mapping. Per-agent rendering is how one agent's list came to show as a checkbox panel while Tau's showed as a card, and how Grok's question sat folded inside an activity summary.

**Enforced by**: `apps/ui/app/utils/assistant-message-activity.test.ts` (each task-list source read into Tau's task shape, the newest list winning across agents, no row for an agent's own todo tool, and every agent's question standing alone), the task-card cases in `apps/ui/app/routes/w.$workspace.$project/chat-message.test.tsx`, `packages/host/src/acp/session-projection.test.ts` (Grok's native name), and `elicitation-questions.test.ts` and `grok-questions.test.ts`.

### 16. Offer an Update, Run It Only on a Click

An agent's models come from its CLI, so an old CLI hides new models. On the desktop, say so and offer the update; never install, update or switch a CLI by itself.

- `listAcpCliInstalls` lists every copy with its version and who installed it, read from the real path after links. Report a place it does not recognise as `unknown`, show its version and offer no command.
- Check for a newer version only for an installed CLI, when a window first asks and then at most once a day while the app runs. Compare a Homebrew copy with its own cask or formula, and a Claude Code copy on the stable channel with `stable`. The request names the package and nothing about the person.
- Do not check when the person turned the CLI's updates off, or when `TAU_DESKTOP_UPDATES=off` or a locked install says Tau may not.
- Run `acpUpdateLaunch` in a visible terminal, on the person's click, with rule 10's limits: the page names an agent id, main chooses the command, and Tau reads none of the output. Then refresh the versions and the model lists. A running turn finishes on the version it started with.
- Offer a newer copy already on the computer before an update, and use it only when the person chooses it. Never offer a copy inside another application (Claude.app, ChatGPT.app): it stays a last resort, even when it is newer.
- Keep paths and versions off the descriptor. They reach this computer's page on their own IPC channel. A paired `tau serve` host shows neither.

**Why**: Claude Code adds a model only from a given CLI version, and a CLI that Tau starts for a chat does not update itself. A guessed command installs a second copy beside the first.

**Enforced by**: `packages/host/src/acp/installs.test.ts`, `apps/desktop/src/main/external-agent-installs.test.ts` and `apps/ui/app/components/settings/external-agent-settings.test.tsx`.

## Anti-Patterns

- Passing `probeTimeout` from a host to make boot faster.
- Showing an adapter's advertised terminal command without checking what it runs.
- Testing sign-in only against a fake agent whose auth methods differ from the real adapter's.
- Copying an install command from a blog post or from memory.
- Running a sign-in through a shell, or keying its launch to an agent id outside the profile.
- Defaulting a chat in the UI, or choosing a mode by agent id outside the profile.
- Drawing an agent's task list with its own component, or showing its todo tool call beside the task card.

## Adding an Agent Checklist

- [ ] Profile entry with every field and an evidence comment on each fallback and command
- [ ] Adapter pin, if the agent needs one; no edit outside `registry.ts` except that dependency
- [ ] `versionSample` is a real line and the floor matches the adapter pin
- [ ] `defaultModePreference` read from the adapter's own mode list, with no plan or bypass id
- [ ] A Tau MCP call records its canonical Tau name in `normalizedTauMcpCall`, and other calls carry the agent's programmatic tool name (rule 15)
- [ ] The adapter's source shows how it reports its task list: an ACP `plan` per change draws the task card; an own todo tool that also sends the plan is in `agentTaskListToolNames` with that evidence (rule 15)
- [ ] The adapter's source shows how it asks the person: a form elicitation or extension maps into the question record, and the question tool's native name is in `questionToolNames` (rule 15)
- [ ] `pnpm nx test host --watch=false` passes, including both conformance files and the adapter contract test
- [ ] Opt-in smoke on at least one real install per supported platform recorded in Tau Brain, or the platform stated as unqualified
- [ ] The docs page lists the agent

## Known Limitations

- Installs under an npm prefix or a version manager (nvm, Volta, asdf, mise) are found through PATH only; the login-shell import covers them on the desktop.
- `tau serve` refreshes the agents it started with every ten minutes, but does not add an agent when none was startable at start; restart it after installing the first one.
- A refusal's update command is the vendor's primary one and may not upgrade a package-manager install; the desktop's Update uses the copy's own installer (rule 16).
- WinGet copies are updated by hand: Windows cannot replace an executable that is running.
- A web UI newer than a paired daemon shows a refused agent without a fix command until the daemon updates.

## References

- Research: `docs/research/acp-agent-install-paths-blueprint.md`, `docs/research/external-agent-acp-topology.md`
- Related: `docs/policy/testing-policy.md`, `docs/policy/compatibility-policy.md`

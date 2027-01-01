# @taucad/github-highlighter

## Responsibility

Chrome extension that highlights the Tau file formats GitHub shows as plain text

- Nx project: `github-highlighter`
- Project root: `tools/github-highlighter`
- Placement: `tools`
- Build mode: tsdown, one classic script; `dist` is the unpacked extension
- Tags: `scope:shared, type:tool`

## Entrypoints

- `src/content.ts`: the content script; paints with the CSS Custom Highlight API
- `src/github-page.ts`: reads code out of GitHub's file and diff pages
- `src/language.ts`: the formats GitHub leaves plain
- `public/`: the manifest and the token colours

## Commands

```bash
pnpm nx lint github-highlighter
pnpm nx typecheck github-highlighter
pnpm nx build github-highlighter
pnpm nx check-github github-highlighter # Real Chromium against live GitHub
```

## Local maintenance

Read every applicable ancestor before editing this project:

- [root AGENTS](../../AGENTS.md)
- [tools AGENTS](../AGENTS.md)

Then follow the [AGENTS policy](../../docs/policy/agents-md-policy.md), the [project README](./README.md), and these owners:

- [Create Package workflow](../../.agents/skills/create-package/SKILL.md)
- [Learning maintenance](../../.agents/skills/update-agent-memory/SKILL.md)
- [Workspace project policy](../../docs/policy/workspace-project-policy.md)
- [Testing policy](../../docs/policy/testing-policy.md)

Keep this file limited to verified local entrypoints, invariants and checks. Put cross-project standards in their policy owner and repeatable procedures in a shared skill.

## Project notes

- Never change GitHub's elements: React owns them. Colours are ranges over its text.
- Grammars and token classes belong to `@taucad/grammars`; fix a wrong token there, not here.
- GitHub's markup is not under test in CI. Run `check-github` after a change.

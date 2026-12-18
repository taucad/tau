# AGENTS.md

## Commands

Run from the workspace root with pnpm and the actual Nx project name:

```bash
pnpm nx show projects
pnpm nx show project <project>
pnpm nx lint <project> # oxlint then ESLint
pnpm nx lint <project> --files=<path>
pnpm nx test <project> --watch=false
pnpm nx typecheck <project>
pnpm nx build <project>
pnpm nx affected -t lint test build typecheck
pnpm docs:validate
pnpm nx run scripts:validate-agent-config
pnpm nx serve ui # Production server after build
pnpm infra:up # Local PostgreSQL and Redis
pnpm infra:down
pnpm db:generate
pnpm db:migrate
```

Use Nx tasks and workspace generators; inspect help/source for unfamiliar flags.

## Scope and authority

Before editing, read `AGENTS.md` from the root through each target parent, in order; combine chains for multiple paths. Apply the policy conditions below and include applicable instruction paths in delegated briefs. Start a bounded native task in its narrowest suitable directory when supported; root-started tasks still read target descendants.

System, developer and current user instructions take precedence. [Design](docs/policy/design-policy.md) governs user-facing design. Applicable normative policies cannot be weakened by operational AGENTS files or skills. Local AGENTS narrow ancestor operation within their directory, consistently with those policies; skills implement that task contract. Resolve contradictions at the owning source.

Codex and Claude read canonical `AGENTS.md` files directly. Shared skills live in [.agents/skills](.agents/skills); `.claude/skills` is a discovery alias. Native permissions, trust and tool availability are host responsibilities.

## Architecture and owners

Project configuration and exports define current interfaces.

- [apps/ui](apps/ui): CAD workspace and browser composition; `app/workers/agent-host.impl.ts` wires the host/tools
- [packages/agent-host](packages/agent-host): Portable CAD-agent execution and session log; `src/index.ts`, browser/node entrypoints
- [libs/agent-tools](libs/agent-tools): Host-neutral tool registry, skills, GeoSpec and capture
- [libs/chat](libs/chat): Wire/tool schemas, prompts and RPC contracts
- [apps/api](apps/api): NestJS/Fastify auth, billing, storage and models; `api-chat` owns name/commit generation
- [apps/desktop](apps/desktop): Electron desktop composition and packaging
- [apps/docs](apps/docs): Static docs site and its gates
- [apps/libs](apps/libs): Private app capabilities: billing hooks, fs-client, converter, LSP
- [packages/runtime](packages/runtime): Multi-kernel runtime, clients, transports, artifacts and plugin contracts
- [packages/plugins](packages/plugins): Standalone kernel/bundler/middleware/transcoder toolkits; available toolkits differ from product-selected kernels
- [packages](packages): Public host/jobs/filesystem/GeoSpec/React/CLI/Three.js APIs
- [packages/ui](packages/ui): Published design system and `styles/tokens.css`
- [libs](libs): Shared events/RPC authority, contracts, memory, telemetry, types and tooling
- [tools](tools), [scripts](scripts), [.github](.github), [infra](infra): Generators/build tooling, maintenance/validation, CI/release and infrastructure

`packages/**` and `libs/**` never depend on `apps/libs/**`.

## Required policy routes

Read the owners for each touched concern:

- TS/JS/declarations: [lint](docs/policy/lint-policy.md), [TypeScript](docs/policy/typescript-policy.md), [JSDoc](docs/policy/jsdoc-policy.md); public APIs also [library API](docs/policy/library-api-policy.md)
- Tests/specs/harnesses/CI failures: [testing](docs/policy/testing-policy.md); React/jsdom adds [React testing](docs/policy/react-testing-policy.md); TLA+/Lean specs add [formal verification](docs/policy/formal-verification-policy.md)
- XState: [XState](docs/policy/xstate-policy.md); revision graphs/checkouts/machines/sync also [revisions](docs/policy/revisions-policy.md)
- React/Tailwind/tokens/accessibility: [DESIGN](docs/policy/design-policy.md), [React](docs/policy/react-policy.md), [UI](docs/policy/ui-policy.md), [color](docs/policy/color-policy.md), [accessibility](docs/policy/accessibility-policy.md), [pages](docs/policy/page-composition-policy.md); [reuse first](docs/architecture/ui-components.md)
- Agent capabilities/upgrades/telemetry: [observability](docs/policy/agent-observability-policy.md)
- Prompts/tools/transcripts/compaction/offloading: [context](docs/policy/context-engineering-policy.md), [filesystem](docs/policy/filesystem-context-policy.md)
- App-library placement/manifests: [workspace projects](docs/policy/workspace-project-policy.md); use `create-package`
- Filesystem/runtime/app/UI event fan-out: [event fan-out](docs/policy/event-fanout-policy.md)
- Filesystem authority, rooted views, mounts or watches: [filesystem](docs/policy/filesystem-policy.md), [authority](docs/policy/filesystem-authority-policy.md)
- Three.js/TSL, cameras, materials, graphics machines or capture: [graphics backend](docs/policy/graphics-backend-policy.md)
- Parameter sidecars: [record](docs/policy/parameter-record-policy.md); parameter panes, rows and their viewer feedback: [presentation](docs/policy/parameter-presentation-policy.md)
- Geometry assertions/GeoSpec: [GeoSpec](docs/policy/geospec-policy.md), [testing](docs/policy/testing-policy.md)
- Policy/research/MDX: [documentation](docs/policy/documentation-policy.md); use `create-policy`/`create-research`; published content also follows docs-site gates
- AGENTS, skills, agent/MCP config: [agent instructions](docs/policy/agents-md-policy.md), [MCP capabilities](docs/policy/mcp-tool-budget-policy.md); use `create-skill`
- Dependencies/commits/releases/size limits: [npm](docs/policy/npm-policy.md) (§ 7: never ask about in-band raises), [commit](docs/policy/commit-policy.md), applicable procedure and authorization
- Cloud services, deploys, IaC, DNS, secrets, billing operations: [handbooks](docs/handbooks); use `create-handbook` to update affected pages and the go-live checklist in the same change. Outage, customer-impacting failure or credential leak: `create-incident` first; records in [incidents](docs/incidents)
- Generated outputs or temporary files: [tool output locations](docs/policy/tool-output-location-policy.md)

## Skills and collaboration

Use relevant shared skills and required helpers for authorized work. Model invocation is on by default; loading grants no publication, external messaging, destructive action or expanded scope.

Use `create-research`, `create-charter`, `superplan`, `work-charter`, `create-cloud-project` and `update-agent-memory` for their workflows. Preserve approved plans and one coordinator-owned queue. Worker briefs name task/attempt IDs, exclusive paths, instructions, checks and evidence writers. Land `main` PRs only via merge-queue auto-merge; never merge directly or bypass it.

## Repository and evidence boundaries

`docs/{research,reference,handbooks,incidents}` link into optional `repos/tau-brain`, mounted sparsely per checkout by the `pnpm agent-env` hook. Write through `docs/...`, validate from Tau root and commit with `pnpm agent-env commit`. Follow the [artifact contract](.agents/skills/create-research/artifacts.md). Workers without Brain return evidence to the permitted parent; ordinary install/build/test/runtime works without Brain.

`tools/repositories/catalog.yaml` is the public source catalog; authorized checkouts may overlay `repos/tau-brain/repos.yaml`. Use the `repos` skill for dependency-source investigation and catalog entries. Checkouts are optional.

## Learned User Preferences

- Investigation requests produce findings before implementation; trace the concrete root cause and verify hypotheses in current source.
- Honor the selected scope: defer nonessential MVP features, and complete all work in an explicitly authorized migration without weakening its invariants.
- Reuse existing patterns and established standards. When every option overengineers the problem, reframe the problem before choosing.
- Verify the changed behavior with meaningful checks; remove temporary diagnosis logs while retaining useful error reporting.

## Learned Workspace Facts

- Reconcile owned diffs with newer committed changes before transfer; hash guards do not prove behavior survives.

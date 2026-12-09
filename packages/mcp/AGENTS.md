# @taucad/mcp

`@taucad/mcp` is the Model Context Protocol server for Tau's CAD tools. External agents in Tau's chat and a person's own MCP client both read its `instructions` and tool descriptions.

## Policy routes

- The `instructions` text and any sentence that tells a model what to report (`src/tau-mcp.ts`): read the [agent prose policy](../../docs/policy/agent-prose-policy.md), rules 15 and 16.

## Commands

Run from the workspace root:

```bash
pnpm nx lint mcp
pnpm nx test mcp --watch=false
pnpm nx typecheck mcp
```

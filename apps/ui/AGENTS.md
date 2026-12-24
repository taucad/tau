# Web UI

This app owns the browser shell, editor, file manager, chat presentation, and browser composition of the portable CAD-agent host.

## Local Rules

- Build CAD turns with `useCadAgentConfig` and `useCadChatClient`. Show the transcript as the store's fold of the host log (`selectTranscript`), not the AI SDK; API `DefaultChatTransport` is only for project- and commit-name profiles.
- Send each turn gesture to the resident host with one stable command id and its chosen execution; the host log, not a mounted view, decides admission and placement.
- Treat the portable host event log as authoritative; a local chat reads its own segment from the file. Rebuild the transcript from the whole log, never a second history.
- Close project-scoped workers, services, and subscriptions when project identity changes. Route editor, file, and revision transitions through their owning XState machines and filesystem authorities.
- Finalize only interrupted tail tool parts: consult the RPC ledger for live tails and the host log for rebuilt tails. Follow [Interrupted Tool-Call Contract Policy](../../docs/policy/interrupted-tool-call-contract.md).
- Keep the streaming skeleton in the run's single `TurnGroup`. Use `Chat.startupRequest` for durable first turns; `ChatSessionStore` restores refused or stopped sends with attachments.
- Device composer records: chat-ui `db/composer-record-store`, `machines/composer-record.machine`, `hooks/composer-record`. Attachments: chat-ui `db/attachment-store`, `utils/attachment.utils`, `hooks/use-attachment-source`. Build user messages only with `buildUserMessage` (`#utils/chat.utils`).
- Load editor code only for mounted source panes; keep grammars lazy. Follow [Language Contribution Policy](../../docs/policy/language-contribution-policy.md) and [Filesystem Policy](../../docs/policy/filesystem-policy.md).
- Follow the [chat request config](../../docs/policy/chat-request-config-policy.md), [SSR bundle](../../docs/policy/ssr-bundle-policy.md) and [progressive loading](../../docs/policy/progressive-loading-policy.md) policies.

## Checks

Run the root Nx targets for `ui`. Verify visible interaction changes in a real browser.

Quote focused test paths containing `$` so the shell preserves route parameters.

## Interaction and serving contracts

- Reuse existing UI owners and name them in the change. Copy/Copy-Link controls use `app/components/copy-button.tsx` and its success tick. Sharing/publication controls remain usable before render success so broken projects can be shared for diagnosis.
- Activity wrappers follow the stable first aggregatable group, never a changing group count. Keep an established wrapper mounted until a non-foldable category ends its run.
- Wrap each activity row in `ChatActivityRow`; no group, row or thought opens itself.
- File loading uses the filesystem owner's typed text/binary/too-large/orphaned/error outcomes. The canonical content classifier reads a 512-byte prefix with BOM/NUL handling; an extension must not decide whether the editor leaves its loading state.
- Keep `app/routes.ts` minimal and route modules under `app/routes`. Build-time Netlify values and SSR runtime values have different lifetimes; `app/environment.config.ts` owns runtime resolution. Keep the server's `tslib` runtime dependency and defer expensive analytics initialization and grammar loading.
- For serving/deployment, read [infrastructure instructions](../../infra/AGENTS.md). `server.ts` and `app/lib/server-args.ts` own explicit host/HTTPS options and cross-origin headers. Preserve the LAN CA-trust explanation and CA/page QR targets when host and HTTPS are enabled; never install trust certificates implicitly.
- Derive selector trigger labels from the same selected-state authority as their menus. Theme labels use the durable preference that also drives SSR and rendering; do not create a second display-only source.
- Keep Better Auth multi-session disabled; do not wire its plugins, endpoints, or UI.
- Global React Query side effects consume the root shared `QueryClient`; do not create a second client.

<!-- Browser lane proof run; reverted before merge. -->

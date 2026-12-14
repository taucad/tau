Branded ids ID2 (R6), the agent placement host id. The page's chat session store keeps a chat's placement as an
`AgentHostId` from `@taucad/project-core/agent-host-id` where it kept the plain `TauAgentHostId` string union, and
compares it with the parsed `desktopAgentHostId` constant where it compared it with the literal `'desktop'`. The turn
admission hook compares the daemon's host with the parsed `originAgentHostId` constant where it compared it with
`'origin'`, and the chat client takes the parsed `CadAgentConfig` where it took the schema's input type. The id's text
is unchanged; a stored placement this build cannot read is dropped for that chat alone, with a warning, and the chat
loads unplaced. The store's text is this change applied over the ID2 request split
(`2026-12-14-branded-ids-id2e-request-split.md`): its startup request id, its seed's clearing and its gesture refusal
key are kept as that note gives them.

A send's persistence, delivery, hold and release are computed and ordered as before; only the placement host id's type
and the constants it is compared against changed. The model's actions, guards, invariants and verdicts are unchanged.
The model is unchanged, and TLC was not run for this note.

```sha256
2895fab2ef2c94a7a1ff57e03c4e40435c4b07829ec0b2588b43c9be374d5e72  apps/ui/app/chat-clients/_internal/use-turn-admission.ts
b324b13bb1448498203f65fc2a8985ee648a2ac380628ab4d33f013bc7d69e1f  apps/ui/app/chat-clients/use-cad-chat-client.ts
cad314174032f163cfcf7001e42022e1e8d7088aa0aef37a7932712c7a2acb50  apps/ui/app/services/chat-session-store.ts
```

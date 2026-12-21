The chat composer reads the selected external agent's latest session presentation through `useActiveAcpSessionData`
(`components/chat/use-composer-agent.ts`) instead of computing it inline. The hook reads the same session snapshot with
the same `latestAcpSessionData` selector, so the composer passes the same value to its bar as before; the error cards'
Switch model reads it the same way to open the composer's agent and model sheet.

A send's persistence, delivery, hold and release are computed and ordered as before; only where the session
presentation is read moved. The model's actions, guards, invariants and verdicts are unchanged. The model is unchanged,
and TLC was not run for this note.

```sha256
4e6e2818917a179c5335fafd80c9876ebde17edca361c871433e6f25b92dabf9  apps/ui/app/components/chat/chat-textarea.tsx
```

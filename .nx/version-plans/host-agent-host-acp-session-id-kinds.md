---
host: minor
---

`@taucad/host` names an external agent's ACP session and its agent host by the `AcpSessionId` and `AgentHostId` kinds from `@taucad/agent-host/wire` (branded ids ID2). `openAcpSession` takes `acpSessionId` as an `AcpSessionId`, and `AcpSession.acpSessionId` and `AcpTurnOutcome.acpSessionId` are one. ACP frames keep the protocol's own `sessionId` string: the session id an agent's `session/new` answer gives is parsed where Tau adopts it, and an open whose answer gives none that parses (empty, or over 1024 characters) fails with `EXTERNAL_AGENT_FAILED` rather than adopt a session it could never resume. A chat's recorded session is read per field: a recorded session or host id that does not parse is reported and read as absent, so the turn opens a fresh session.

---
agent-host: minor
---

`@taucad/agent-host` names the agent host and an external agent's ACP session by their kinds (branded ids ID2). `@taucad/agent-host/wire` re-exports `AgentHostId`, `agentHostIdSchema`, `originAgentHostId` and `desktopAgentHostId` from `@taucad/project-core/agent-host-id`, and `AcpSessionId` and `acpSessionIdSchema` from `@taucad/project-core/acp-session-id`. An external turn's agent selector (`config.agent.hostId`) parses as an agent host id, with the same bound of 1 to 256 characters, and `ExternalSessionState.acpSessionId` is an `AcpSessionId`. A chat's history is read per row: a recorded session whose id does not parse is skipped and reported, and the agent's earlier session is resumed instead; a stored selector whose host id does not parse is reported and read as naming no host.

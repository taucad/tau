---
project-core: minor
---

`@taucad/project-core/agent-host-id` declares the agent host id kind (branded ids ID2): `AgentHostId` with `agentHostIdSchema`, which validates and brands, and the two reserved hosts parsed once, `originAgentHostId` (the daemon that served the page) and `desktopAgentHostId` (the desktop app's launcher). An agent host id is opaque, because a loopback daemon is named by its origin and a paired device by the id the API lists: any characters, 1 to 256 of them, the bound the agent host's admission already held. `@taucad/project-core/acp-session-id` declares `AcpSessionId` with `acpSessionIdSchema`: one session an external agent opened over the Agent Client Protocol, in whatever shape the agent minted it, any characters, 1 to 1024 of them.

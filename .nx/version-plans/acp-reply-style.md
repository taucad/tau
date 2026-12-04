---
host: minor
agent-host: minor
---

An external agent (Codex, Claude, Grok) can be told who reads its replies. A turn's admission takes an optional `proseStyle` (`standard` or `human`, `agentChannelProseStyleSchema`); `TauAgentAdmissionConfig.proseStyle` carries it to the runner.

Under `human` the ACP runner sends one more embedded resource, `tau://reply-style`, as the last of Tau's blocks: plain-language guidance for a person who makes parts and does not read code. The `tau://agent-guidance` block beside it carries a kernel routing digest that asks for no kernel announcement. A vendor session is sent both once: on its first prompt, or on its first `human` prompt when it began without them. The chat's session record marks the session (`acpReplyStyleSessionId`), so a resumed session is not sent them again.

With no `proseStyle`, or `standard`, every block is as it was. The admission object is strict, so a host built before this release refuses a turn that carries the field: a client sends it only to override the host's default.

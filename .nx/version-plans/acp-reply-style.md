---
host: minor
---

An external agent (Codex, Claude, Grok) is told who reads its replies. The ACP runner sends one more embedded resource, `tau://reply-style`, as the last of Tau's blocks: plain-language guidance for a person who makes parts and does not read code. The `tau://agent-guidance` block beside it carries a kernel routing digest that asks for no kernel announcement. A vendor session is sent both once: on its first prompt, or on its next prompt when it began without them. The chat's session record marks the session (`acpReplyStyleSessionId`), so a resumed session is not sent them again.

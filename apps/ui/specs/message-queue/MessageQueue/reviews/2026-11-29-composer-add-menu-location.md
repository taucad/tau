Composer + menu carries the creation location.

`chat-textarea.tsx` passes Home's creation location to the composer's + menu as `creationLocation`, which replaces the
`creationLocationControl` element it rendered beside the editor. This affects only presentation: the location sets
where a new project is saved, and never reaches the draft, the outbox, a send or a turn request. No action or verdict
changes.

```sha256
a95913c3e018ecbb3b643d843743f47dc939137b85e2405f14e8342bac1ec989  apps/ui/app/components/chat/chat-textarea.tsx
```

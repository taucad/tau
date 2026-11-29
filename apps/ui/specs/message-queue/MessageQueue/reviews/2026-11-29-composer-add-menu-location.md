Composer + menu carries the creation location.

`chat-textarea.tsx` passes Home's creation location to the composer's + menu as `creationLocation`, which replaces the
`creationLocationControl` element it rendered beside the editor. This affects only presentation: the location sets
where a new project is saved, and never reaches the draft, the outbox, a send or a turn request. No action or verdict
changes.

```sha256
b9b3f12273ab5db4893d5208f1cecf48280a16dc070ea0ae43588390335530bc  apps/ui/app/components/chat/chat-textarea.tsx
```

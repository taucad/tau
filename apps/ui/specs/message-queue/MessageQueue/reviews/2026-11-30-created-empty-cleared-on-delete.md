A deleted chat's created-empty fact is cleared before `#invalidateDeletedProjection` checks for a projection, so a chat
deleted before it was ever opened (no projection) no longer keeps the fact for the store's lifetime. Only the transcript's
initial `empty` versus `loading` presentation is affected; nothing enters or leaves `Queue` differently. No action or
verdict changes.

```sha256
61634b23fc2234816c96c47d01c078b7166cecc3a3b4b2fd3cc46e741612df58  apps/ui/app/services/chat-session-store.ts
```

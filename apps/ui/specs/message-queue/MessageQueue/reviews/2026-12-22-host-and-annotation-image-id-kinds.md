Two ids this seam passes take their kinds. `use-turn-admission.ts` parses the document's own host id
(`host_` and a UUID, minted once when the module loads) into an `AgentHostId`; the text is the same one, and the format
admits every UUID. `use-chat.tsx` types the annotated image an attachment belongs to as an `AnnotationImageId`, in a
type only.

MessageQueue.tla names neither a host nor an annotated image. No step of the queue, its admission or its persistence
changes order or outcome, so the model still holds. The model is unchanged, and TLC was not run for this note.

```sha256
b35670340885979cc9d6452206528db06bd4179ca98e7923116f289102960cf4  apps/ui/app/chat-clients/_internal/use-turn-admission.ts
85bf2a4eed1d92b25c70d6c3a07ca872e3aaf7fdbfb7bf9bb8ebaf6ec776d79b  apps/ui/app/hooks/use-chat.tsx
```

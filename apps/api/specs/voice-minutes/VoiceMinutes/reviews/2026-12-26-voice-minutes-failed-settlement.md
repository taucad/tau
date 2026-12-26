The reviewed text of the meter now starts at the block's length and lead, because the hold's lifetime is set for them.

The first hold is tracked like the later ones, so a stopping process waits for it and gives it back. A settlement that
fails now ends the conversation. Its block stays pending as after a crash: `Sweep` settles it, at no charge when the
seconds were never recorded. The model already lets a process stop at that point, so it holds unchanged.

```sha256
743cd0791ae454b1bc7f106db101ba0e509cbb286e37f91b626b9e2de30c48a5  apps/api/app/api/voice/conversation-meter.ts#blockSeconds
```

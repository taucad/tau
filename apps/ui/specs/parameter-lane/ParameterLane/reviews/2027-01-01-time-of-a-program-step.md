The pump (`chat-parameters.tsx`) sends a sample through `timeProgramStep` while the program lane is on, which reads the
clock before and after the send and keeps how long the slowest step that the program drew took, for the count of release
checks. What is sent, when, and what the pump waits for are unchanged, so no action of the model changes. The count
itself only observes the unit: it sends the unit nothing.

```sha256

```

```sha256
f16a52fe470dcd0dbe6cb51437a715c05133f5fb040d2663507824e85ea4d79f  apps/ui/app/routes/w.$workspace.$project/chat-parameters.tsx
```

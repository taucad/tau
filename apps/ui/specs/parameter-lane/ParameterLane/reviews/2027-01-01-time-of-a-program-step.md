The pump (`chat-parameters.tsx`) sends a sample through `timeProgramStep` while the program lane is on, which reads the
clock before and after the send and keeps how long the slowest step that the program drew took, for the count of release
checks. What is sent, when, and what the pump waits for are unchanged, so no action of the model changes. The count
itself only observes the unit: it sends the unit nothing.

```sha256

```

```sha256
2d9a2e0ef063c37e0047e55a47402008b8b60aa3077ead2ba2d998bb55c042d4  apps/ui/app/routes/w.$workspace.$project/chat-parameters.tsx
```

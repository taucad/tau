The pump (`chat-parameters.tsx`) sends a sample through `timeProgramStep`, which reads the clock before and after the send
and keeps how long the slowest step that the program drew took, for the count of release checks. What is sent, when, and
what the pump waits for are unchanged, so no action of the model changes. The count itself only observes the unit: it
sends the unit nothing.

```sha256

```

```sha256
19fc4ede96669c5478ccdc951498fd653525c66b59658ab46119042123d5f2af  apps/ui/app/routes/w.$workspace.$project/chat-parameters.tsx
```

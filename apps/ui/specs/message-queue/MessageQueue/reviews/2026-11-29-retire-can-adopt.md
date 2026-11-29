The composer adopts a served input without waiting for a live draft actor again.

`ChatTextarea` passed `useHandOffAdoption` a `canAdopt` flag (#3017) that held the adoption while its draft actor was
stopped, because a phone open disposed the chat session under a suspended boundary and showed the composer once with
the disposed session. The open no longer disposes it (the docks' stylesheet loads with the phone layout, and the
session gate has its own boundary below the provider), and `useChatSession` publishes a re-acquired session at once,
so the flag is retired. Input ownership only: the adopted text still reaches the draft before any send, the message
never enters `Queue` until it is sent, and no action or verdict changes.

```sha256
087ea6b2c5c199aa273897396ed57a59d7f807dbfdc481eda5dc1666f12feb70  apps/ui/app/components/chat/chat-textarea.tsx
```

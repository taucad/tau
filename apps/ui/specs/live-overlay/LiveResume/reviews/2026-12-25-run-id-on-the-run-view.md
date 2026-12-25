A run's view now carries its run id, set from the row that creates or extends it. `reconcileCapturedLive` reads the id
from the view instead of parsing the key the view is stored under. Both are the same text.

Which parts are captured, their offsets and the order they are applied in did not change. LiveResume.tla has one run and
names no id, so the model is unchanged, and TLC was not run for this note.

```sha256
47bf7ccae57b258bf5a81840c28ec24ea2f323516d203212a100112f3eafc251  apps/ui/app/machines/chat-projection.logic.ts#reconcileCapturedLive
```

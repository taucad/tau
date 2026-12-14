Branded ids ID2, chat id kind. The browser leadership's chat table and the launcher's live fan-out now name each chat by
the agent host's `ChatId` kind instead of `string`: `open`, the fan-out's owner, tail and relay callbacks, and its
subscriptions take a `ChatId`. A launcher lease whose stored chat id no longer parses is warned about and left as it
is, never resumed (OQ-B5).

The change is to types only: every live event, cursor, tail and relay step is computed and delivered as before, and the
chats the fan-out serves are the chats it served, since a page can only open or subscribe to a chat whose id parses.
The model's actions, guards, invariants and verdicts are unchanged; the model is unchanged and TLC was not run for this
note.

```sha256
e1a93fa2df3176bbb57c5f2a3c541c5e1dcb6f8d5a67a4237a2d41503b04ad72  packages/agent-host/src/browser/leadership.ts
4dc744814c1fd28c4e9cfcaa180f6b2c2dd29a61347c522b29e6c9cb6ba7124e  packages/agent-host/src/launchers/agent-launcher.ts#createFanOut
```

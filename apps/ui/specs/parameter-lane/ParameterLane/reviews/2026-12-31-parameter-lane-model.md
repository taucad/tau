First review: the model was written from ruling PA-10 d and compared with these sources action by action.

`cad.machine.ts` changed with it in four places, each held by a configuration named after what it was before
(`cancel-keeps-wanted`, `failure-keeps-wanted`, `refused-loses-record`, `commit-keeps-wanted`), and its transitions of the
lane name their actions. The pump (`chat-parameters.tsx`) is an environment here: its waits may end at any time, so a
change of a wait keeps the model, and a change of what it sends at a release or a cancel does not.

```sha256
c7808317a869bcccd1e55f2bb0953c62a2623b0c82a3f03d3f7271e753547e10  apps/ui/app/machines/cad.machine.ts
ee38cf679a6ac648e57b2bb7f8f5f2018e0738fc025c3be1e2988dbad3333cbb  apps/ui/app/machines/parameter-anchors.ts
803c27fbd97a8b9a4b8d9012cadf63b5b63530e9ead40645786c985ac1b4c408  apps/ui/app/machines/parameter-lane.ts
a9d7a0d7dc79a462d328b0a4c58643a3ae0a06bbe1b18405237916fe58c6b95d  apps/ui/app/routes/w.$workspace.$project/chat-parameters.tsx
58eb55937be9a0d61934c1d8f4f71606acf55f80bdbef0076a048821232beaf7  apps/ui/app/utils/estimate-rules.ts
```

# The first steps of both sides

The model was carried in from the charter before this code was written, with `told` added. `board::step` is the board's actions: `Heard` is `TakeArm`, `TakeBeat` or `TakeStop` with the same guards (`takes`), `Tick` is `Tick`, `Gone` is `Quiet`, and `Number`, `Connected` and `Linked` together are `Connect`, or `PowerLoss` when the board has started anew. After `Gone` the code takes no frame until the next link, which is less than the model allows. `app::step` answers a tick with one frame at most: `Hear` and then `AskToMove`, `Heart`, `StopAgain` or `TakeBack`. It asks for more than the model does before it says "arm" (an idle board) or "beat" (an armed one), so what it does is among what was checked.

```sha256
7d2c7d81603445cbbb89fe53737d63440ff08874d43cf9ea0b5ee2eb3b9ddc42  core/link/src/app.rs
19b8f0738446a913c07348d899e474d928dc9448abd6014000fd1cb20aea3263  core/link/src/board.rs
```

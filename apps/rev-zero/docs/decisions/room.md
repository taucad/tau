# Decisions: the room

## D248: The room says where light comes from, and a rule says how bright it is

The owner found models in the room far too dim, and their light restless. ARKit's picture of the room was taken at its word. It begins nearly black, grows brighter as more of the room is seen, and is far too dark for a lamp or a window. The light was also taken from the picture nearest to the phone, so a walk round the model could change it.

- **Every picture gets the same light in all** (`RoomAround.evened`), so a new one changes where light comes from and not how bright the model is. A lamp counts for no more than six times the middle, and a quarter of the light is even, so that no side goes black.
- **How bright that is shown is `room_glow`** in `core/src/protocol/glow.rs`. A quarter of the difference between rooms is left, within half a power of two down and a quarter up. It is reached slowly, and small changes are ignored.
- **The picture is the one nearest to the model.**
- **A slider in the room adds or takes up to two powers of two**, while Debugging is on. “Adjust brightness” in the menu at the top opens it, and the cross on it or the same line of the menu closes it. It is there to find the right measure on a phone, and is to go or to move once that is found.

The simulator has no camera. `--demo room-dim` lights the model from a made-up room that is almost black but for one lamp, and CI fails when the model is dark in it. How steady the light is with a real camera, only a phone can show.

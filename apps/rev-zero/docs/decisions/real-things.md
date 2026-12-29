# Real things

## D351: A real thing is our own model of published measures

`content/things` holds what people put beside a model to try it: phones, a bank card, coins, a pencil, a battery, a mug, a bottle, a screw, a nut and two tools. Each is drawn by us, from a size and weight that somebody has published, and `things.json` names where. Nobody's drawing is copied and no maker's mark is on any. A phone is named by its screen, and its detail says whose size it has, because that is what a person looks for.

A thing is an assembly of its own, so that it can state its weight. What is one substance names its row in the table of materials (`tau:material:id`), and the kernel weighs it. What is many things inside, such as a phone, has its weight as a whole (`physics:mass`), because no density of its outside would be true. It names what others touch, which for a phone is its glass. A battery's sleeve and the yellow alloy of the euro coins are not named, because the table has no row that fits. What a maker does not publish, such as the depth of a lens, was estimated, and `over` in the list says how far the thing reaches beyond its published size.

`core/examples/things.rs` builds each and fails when it is not as large, not as heavy, does not stand on the ground, or has no source.

## D352: Bringing one in is placing it

A tap on "Bring in a real thing", at the end of the list of parts, opens the page, and a tap there puts one to the right of the last thing, or on another side when there is no room. Then the view moves back until all of the scene is in it, since the new thing stands at its edge. The assistant does the same with `place_beside` and `real_thing`, so it need not draw a phone from memory, and it can put one on top of something too. It is the same step in the scene as any other thing: Undo takes it back, and it can be renamed, coloured, moved and taken away.

Its files are copied into the project, in the folder `things`, once for however many of it stand there. So a project stays whole when it is shared, and does not change when the app has a better phone. If the person or the assistant has changed those files, another one is like theirs and nothing is written over. Beside files from another version of the app the new ones go into a folder `things-2`.

# Decisions: pictures

## D255: Pictures are looked through in a row, and drawn on for the next message

The owner asked for a way to go through recent pictures that belong together, and to open them for zooming, drawing and sharing.

What the assistant saw stood one under another, so four looks at a model were four screens to scroll. Steps that follow one another now share one row of pictures, `PictureCarousel`, under the last of them. While the work goes on there is one row with everything seen so far. It has a place of its own below the steps, so a new step never moves it from what the person looks at.

`Slideshow` shows these pictures, and those the person sent, as large as the screen. It was the system's Quick Look, which D580 replaced.

- **Which pictures**: all of the same work, or all of the same message, as far as they are kept.
- **Before they are sent**, the pictures over the words open in it too. One that was drawn on takes the place of the one it was, as the message has not gone anywhere yet.
- **Copies**: the viewer gets copies with the project's name, because a shared picture should not be called by a number. They last until the next time.
- **The model as it was** when a picture was taken had the tap, and is under a long hold on it now (D215). The tap does the same on every picture.
- **What was drawn on** is added to the draft when the viewer closes, because a circle around something is nearly always the start of a request. It is not sent. The person takes it out as any other picture. In a thread it goes into the thread's draft, and from a worker, which is not written to, into the assistant's.

A picture of the assistant's is 512 pixels square, as the model gets it, so zooming in shows no more than the assistant saw.

## D580: The slideshow is a viewer of our own

The owner showed how it should look: a cross, beside it the name with "1 of 2" under it, and at the right one capsule with the pencil and the share button. Nothing stands at the foot. A swipe down closes it. This amends D255.

Quick Look has bars of its own that no app can change, keeps its buttons at the foot, and says "Toy car 1" where a count is wanted. Since iOS 18 it also has no swipe down unless the app names a view for each picture.

- **The system does the work**: `UIPageViewController` turns the pages, `UIScrollView` zooms, PencilKit draws with the system's pens. The row at the top is ours, and since D1450 the way in and out.
- **What a finger does when** is `slide_step` in `core/src/protocol/slideshow.rs`, with proofs: a finger that draws turns no page and closes nothing, one that moves a zoomed picture does not close it, and what was drawn is handed over once.
- **The name** is the project's. The number that Quick Look had to put into it is the count now, and one picture alone has none.
- **It opens with the row at the top**, on the page's own ground, and a tap leaves the picture alone on black. Another tap brings the row back. While drawing a tap is a dot, so the row stays.
- **The way out keeps what was drawn**, as before, so there is nothing to confirm. "Undo" takes lines back.
- **A picture that is out of sight in its row** shrinks to the middle of the screen, because there is no small one to go to.

A Mac keeps the system's panel, which has the arrow keys and Escape.

## D1450: A picture flies out of its place and back, and a finger that pulls it decides by its way

The owner asked that a picture grows out of the place it has in the conversation and shrinks back into it, and that a pull moves the picture itself: going away closes it, coming back restores it. This amends D580, which left both to the system's zoom transition. That moves the whole screen with its ground and bar, hides the page below, and closes by a rule of its own that no app can read or change.

- **The picture flies, and nothing else** (`PictureFlight`). It is cut to what the small one shows (`slide_filling`), so the two are the same where they meet. Its place is empty meanwhile. The page below stays where it is and is seen through the ground.
- **Under a finger** the spot that was touched stays under it while the picture gets smaller (`slide_held`, `slide_shift`). The row at the top goes first.
- **The way at the end decides**, not how far it is (`slide_lets_go`): down and away closes, back up restores. For a finger that rested, it is the way it went last, and a tremble of 8 points is no turn. A picture that was moved less than 40 points stays unless it was flung.
- **Only up and down count.** Somebody who flings a picture back often goes past its place, and by plain distance that would be away again.
- **A picture on its way back can be caught** again. One that closes takes up the speed of the finger.
- **With Reduce Motion** it fades in and out. Under a finger it still moves, because the finger moves it.

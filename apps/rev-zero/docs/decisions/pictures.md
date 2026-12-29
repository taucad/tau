# Decisions: pictures

## D255: Pictures are looked through in a row, and drawn on for the next message

The owner asked for a way to go through recent pictures that belong together, and to open them for zooming, drawing and sharing.

What the assistant saw stood one under another, so four looks at a model were four screens to scroll. Steps that follow one another now share one row of pictures, `PictureCarousel`, under the last of them. While the work goes on there is one row with everything seen so far. It has a place of its own below the steps, so a new step never moves it from what the person looks at.

`Slideshow` is the system's Quick Look, for these pictures and for those the person sent. It had been used through SwiftUI, which does not say when somebody drew on a picture, and which closes the viewer when the row that opened it goes away, as rows do while the assistant works.

- **Which pictures**: all of the same work, or all of the same message, as far as they are kept.
- **Before they are sent**, the pictures over the words open in it too. One that was drawn on takes the place of the one it was, as the message has not gone anywhere yet.
- **Copies**: the viewer gets copies with the project's name, because drawing changes the file, and because a shared picture should not be called by a number. They last until the next time.
- **The model as it was** when a picture was taken had the tap, and is under a long hold on it now (D215). The tap does the same on every picture.
- **What was drawn on** is added to the draft when the viewer closes, because a circle around something is nearly always the start of a request. It is not sent. The person takes it out as any other picture. In a thread it goes into the thread's draft, and from a worker, which is not written to, into the assistant's.

In CI's simulator the viewer opens on the picture alone, without its buttons. So does SwiftUI's `quickLookPreview`, and other ways of presenting it made no difference. In a navigation bar of ours it had buttons, but no picture and no pencil. How it opens on a phone has to be looked at by hand.

A picture of the assistant's is 512 pixels square, as the model gets it, so zooming in shows no more than the assistant saw.

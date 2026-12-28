# Decisions: shapes of the screen

## D190: What stands beside the model goes by the room in the window, not by the device

An app in Split View can be as narrow as a phone, and a phone on its side is as wide as a small iPad and has no lower half for a panel to cover. The rule is `columns` in `core/src/protocol/columns.rs`. A panel stands beside the model from 660 points of width, and the list of projects too when the window is also at least 500 high. From 1060 there is room for both; below that the list waits while a panel is open and comes back after it. Three proofs hold for every size: the model keeps at least 300 points, more room never takes a column away, and a list that waits comes back when the panel closes.

## D191: In a low window the words come first

A phone on its side has about 400 points of height, and its keyboard takes half. Under 500 points the pictures of a request stand small among the buttons and not above its words, the words take two lines before they scroll, the photo library leaves the top row in sight, the name is at half its size, and a model is framed between the two rows of buttons.

## D192: The keyboard does not count as a smaller window

Otherwise the list would leave as soon as somebody types on an iPad in landscape, and come back after.

## D193: VoiceOver can turn a model, and says what the assistant answered

A drag over a model means nothing to VoiceOver, so the model has actions to turn it, to see it from above or below and to see all of it. Its name and the selected part are read out, and so is an answer when it arrives, except in a voice conversation, which speaks for itself. A row of the parts is one element with its own name, whether it is selected, and an action to show what is inside.

## D194: CI photographs a phone on its side and narrow windows on an iPad, but not an iPad in landscape

The app can ask a phone to turn and can make its own window smaller, so `--shape` does both with the photographs there already are. iPadOS refuses to turn for an app, and only a UI test can turn its simulator, which this app does not have. All screens were looked at once that way, with a tool that was not kept. An iPad in landscape has the same columns as any window that is wide enough, so its rule is proved even where its picture is not taken.

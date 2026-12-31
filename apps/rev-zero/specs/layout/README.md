# What a layout tells, and the screen shows

`Layout.tla` specifies when the app may change the screen for something that it learned from laying it out, such as whether the line that says what the assistant does is in sight.

## What holds

| Property      | In plain words                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| `AlwaysDraws` | Every layout comes to its end and is drawn, whatever each of them sees                                 |
| `ComesToRest` | Once nothing slides any more the app comes to rest, and the screen shows what the last layout has seen |

`ComesToRest` assumes that a slide ends, and that two layouts see the same when nothing slides. A button that takes the room of the part it is about would break that, so the bar keeps its height.

## What the app did before

`before-never-draws` changes the screen at once, in the middle of the layout. It must fail: the part is in sight, the bar changes, the layout is done again at another moment of the slide, the part is out of sight, and the bar changes back. A log of the app standing still shows just these steps, more than 300 times in one layout, while the list of projects slid away on an iPad.

## What it leaves out

- Widths and heights that are measured and used at once, such as that of the bar's row. A part of the screen needs them before it is first drawn. CI fails a view in which anything is told 300 times before the app can draw (`Loops`).
- What the system does with a layout that is asked for while another one is going on.

## Actions and the code

| Action | What performs it                                                                                                       |
| ------ | ---------------------------------------------------------------------------------------------------------------------- |
| `Lay`  | SwiftUI, which calls the actions of `onScrollVisibilityChange` in `ActivityRow` and `onScrollGeometryChange` in `Talk` |
| `Turn` | The main queue, with what `AfterLayout.tell` has put there                                                             |
| `Stop` | The end of an animation                                                                                                |

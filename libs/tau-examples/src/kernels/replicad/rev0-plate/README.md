# Rev0 Plate

A plate with rounded corners that carries the Rev0 wordmark, made to be 3D printed. By default it is 250 mm wide, so that it prints in one piece on a 256 mm bed, and the space between the mark and the edge is the same 12.5 mm on all four sides, with the sides of the letters counted as part of the mark. The height follows from that: about 94 mm.

The letters are those of [`rev0-logo`](../rev0-logo/README.md), which owns the brand. `wordmark.ts` repeats them because a project holds only its own files, so a change to the brand has to be made in both.

## Colour by height

The mark has three tones, and each stands at its own height on the plate. Each step is a full slab under the next one, so no layer holds two colours and three filament changes make the whole mark.

| Part        | From (mm) | To (mm) | Tone      |
| ----------- | --------: | ------: | --------- |
| Plate       |       0.0 |     4.0 | `#ffffff` |
| Undersides  |       4.0 |     4.6 | `#a9a9a9` |
| Right sides |       4.6 |     5.2 | `#6f6f6f` |
| Letters     |       5.2 |     6.4 | `#000000` |

The heights are whole layers at 0.2 mm. Print it face up, without supports.

## Parameters

| Parameter      | Default | Meaning                                                 |
| -------------- | ------: | ------------------------------------------------------- |
| `width`        |     250 | Width of the plate                                      |
| `margin`       |    12.5 | Space between the mark and every edge                   |
| `cornerRadius` |      10 | Corners of the plate                                    |
| `thickness`    |       4 | Plate without the mark                                  |
| `sideStep`     |     0.6 | Height of each of the two lower tones                   |
| `letterStep`   |     1.2 | Height of the letters above them                        |
| `halves`       | `false` | Two halves and two keys, for a bed shorter than `width` |
| `spacing`      |      10 | Space between the halves as laid out                    |
| `keyClearance` |    0.15 | Gap on every side of a key in its pocket                |

## Two halves

With `halves` set, the plate is cut in the clear strip between the e and the v, so the cut passes through no letter. Use it for a plate longer than the bed: at a `width` of 300 the halves are 147.4 mm and 152.6 mm wide and fit a 180 mm bed one at a time. Two bow-tie keys sit in pockets in the back and hold the halves together; glue them in.

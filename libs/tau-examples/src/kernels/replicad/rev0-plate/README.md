# Rev0 Plate

A plate with rounded corners that carries the Rev0 wordmark, made to be 3D printed. By default it is 300 mm wide, and the space between the mark and the edge is the same 15 mm on all four sides, with the sides of the letters counted as part of the mark. The height follows from that: about 113 mm.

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
| `width`        |     300 | Width of the plate                                      |
| `margin`       |      15 | Space between the mark and every edge                   |
| `cornerRadius` |      12 | Corners of the plate                                    |
| `thickness`    |       4 | Plate without the mark                                  |
| `sideStep`     |     0.6 | Height of each of the two lower tones                   |
| `letterStep`   |     1.2 | Height of the letters above them                        |
| `halves`       | `false` | Two halves and two keys, for a bed shorter than `width` |
| `spacing`      |      10 | Space between the halves as laid out                    |
| `keyClearance` |    0.15 | Gap on every side of a key in its pocket                |

## Two halves

With `halves` set, the plate is cut in the clear strip between the e and the v, so the cut passes through no letter. The halves are 147.4 mm and 152.6 mm wide. Two bow-tie keys sit in pockets in the back and hold the halves together; glue them in.

The one-piece plate needs a bed at least 300 mm long. It does not fit a 256 mm square bed at any angle.

# The bill of materials

What there is to buy and to make for a project, from what, and by whom. It is one list for every way of making and for every purchase. The owner asked for it, so that parts can be given to machines and suppliers. To match those with real ones comes later.

The rules are in `core/src/protocol/bom_*.rs` with their proofs in `core/proofs/src/bom_*.rs`, and the statements for a list of any length in [`specs/bom-lean`](../../specs/bom-lean/README.md). `core/src/bom` measures the pieces and hands the rules the numbers. Try it on Linux with `cargo run --release --example bill`.

D1021 to D1060 are for this subject.

## D1021: Every piece is on one line, and the line says what is known

A piece is to buy, to make, of a kind that nobody has said how to make, or not built. What is inside something that is bought whole is counted there and nowhere else ([D720](warehouse.md)). A piece without a way is never "to make", and what could not be looked at is named with its reason, because a list that is short by one part looks complete.

The list is of everything in the scene, and of any version, not only of what is on the screen. It measures every piece, so it is never part of a build.

## D1022: What a project says of its parts is a file of the model

It is `bom.json`, and it holds facts: what a fact is about, a word and a text.

```json
{ "schema": 1, "facts": {
  "target:Shed saw": { "kind": "machine", "woodworking": "yes" },
  "way:woodworking": { "to": "Shed saw" },
  "row:/ChickenCoop/Coop>/Model/Rafter": { "to": "Ana", "note": "Cut the notches too" }
} }
```

So to say something is a change like any other. Undo takes it back, an idea can say something else, and it is saved and shared with the model. Until now only the ways of parts were kept, beside the model, where none of that held.

| About    | Its name                                               | Its words                             |
| -------- | ------------------------------------------------------ | ------------------------------------- |
| `piece`  | One piece                                              | `to` `way` `note` `sku` `url` `pack`  |
| `row`    | All pieces whose names differ in a copy's number only  | The same                              |
| `way`    | A way of making, in the words of [D613](designs.md)    | `to`                                  |
| `target` | A machine or a supplier                                | `kind`, `url`, and each way with `yes` |
| `item`   | A part of the library with its values                  | `sku` `url` `pack`                    |
| `stock`  | A material with its size                               | `to` `note` `sku` `url`               |
| `extra`  | A purchase that no model shows, such as glue           | `to` `count` `unit` `note` `sku` `url` |

A word that an older app does not know stays in the file. A file of a newer form is not read and not written, and the page says so.

## D1023: A part goes by its name

Pieces are named as the model names them. Where an assembly takes a whole file as one part, the name of the piece in that file comes after a `>`. So a rafter of the coop has a name, though the coop is one part of its assembly.

What is said of a piece goes before what is said of its row, word by word. Said of all copies, it is said of the row, and a copy that a slider adds later is meant too. Said of some, the others keep what held for them (`a_word_reaches_only_who_is_meant`).

A renamed part loses what was said of it. We had worked out how facts could follow a part through a rename, with a model of two devices, and took it out: whether two shapes are the same part is a guess, and a wrong guess gives somebody's work to another. Instead it is told. The page lists what is about no part, and one tap says which part it is now. The assistant hears of it in the result of the change that did it, when it still knows the new name. One case nobody can tell: a name that is handed to another part keeps its facts.

## D1024: Two people who say different words both keep theirs

`bom.json` is brought together fact by fact and word by word, between devices, in ideas and with GitHub. Only the same word said in two ways is a question, and the question has words such as "Rafter: Carpenter, and there Shed saw".

## D1025: Who makes or sells a part

A machine or a supplier has a name and the ways it can do. A part goes to one of them by its own word, or else to the one that its way usually goes to. Nobody can be said too.

A part is _given_ only when that one is in the project and does this way. Otherwise the line says what is wrong, and nothing goes back quietly to what is usual. A name can be changed, and all that goes there goes along. When one is removed, what went there says that it is gone.

## D1026: The person's pick of a way is such a word

[D615](designs.md) kept it beside the model. Picks from before are written into `bom.json` once, as a step that can be undone, when the project is next opened and its model can be read.

## D1028: What is made from is bought too

Filament and resin are in grams, blocks each with its size, sheet metal by area with the largest piece, and timber as the boards to ask for ([D1004](designs.md)). The amounts are those that the weight of a part goes by. What a supplier makes needs no material here. What a machine makes does, and so does a part that nobody has yet.

## D1029: An amount says how sure it is

"About" stands before an amount that rests on a material nobody named. "At least" stands there when a part could not be measured, with the number of those parts. What is known is never rounded down.

## D1032: The list is a table for other programs

It goes out as comma-separated values. Each field is in quotes, and one that a spreadsheet would take for a formula has an apostrophe before it, because names can come from a model that somebody else wrote.

## Not in it

Prices, stock in shops, orders, and real machines and suppliers. How plates are laid out on a printer's bed is not worked out either.

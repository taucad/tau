# When the result of a test stands

Every part of a model has a list of tests. `core/src/protocol/verify.rs` says how each one stands, and `core/src/verify/record.rs` keeps the results. `Checklist.lean` proves, for models, tests and histories of any size, that a kept result may be shown in place of a new run. `core/proofs/src/verify.rs` proves with Kani that the functions of the app say what they should.

## Run it

```sh
scripts/specs.sh quick
```

## What holds

| Theorem                                   | In plain words                                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `stands_true`                             | A result that stands is what a run from nothing would give for the model as it is now          |
| `untouched`                               | A change to anything that a test does not read leaves its result in force                      |
| `due_has_reason`                          | A test that had a result and is due reads something that changed                               |
| `changed_is_seen`                         | When something that a test reads has changed, its old result is not taken for a new one        |
| `never_twice`                             | In no history of changes is a question worked out twice while its result is kept               |
| `undo_free`                               | A model that reads as it did before has its results, whatever happened in between              |
| `limit_needs_no_run`                      | Another limit is another comparison and no other run                                           |
| `complete_true`                           | What is called complete passes every test that it needs                                        |
| `new_neighbour`                           | A change that makes a test needed that never ran leaves nothing complete                       |
| `moved_together`, `moved_apart`           | Parts that move as a whole read the same, and a part that moves by itself never does           |
| `elsewhere`                               | A change to faces that do not reach a region leaves the list of faces that do                  |
| `clear_many`, `clear_both`, `clear_fixed` | Two different inputs are never written down the same before the text gets its name             |
| `kept_under_its_own_name`                 | An answer that is found by its name is what a run would give now, whatever that run was handed |

## What it assumes

- **A test reads what it says it reads.** `Tests.answer` is given the values at `Tests.reads` and nothing else. The code sees to that in three ways, and `cargo run --example tested` and `heat_studies` try each. A place reaches a test only as the whole steps that are in its name (`Place` in `list.rs`). A study is handed nothing in the stead of every part that its name leaves out (`seen` in `study/stand.rs`). And a run names what it was handed once more, and keeps no result when that is another name.
- **Two different texts never get the same name.** Names have 128 bits of a SHA-256. That two inputs never give one text is proved.
- **Only a whole run writes a result**, under the name that it read when it began. The folder is the app's own and no part of the project.
- **The answer is right.** That is for the check of each kind of test to show.
- **That the code finds a result as the theorems do** is compared by `cargo run --example checklist`: 400 random changes to a machine of 12 parts, each list against one worked out from nothing.
- **A claim about a region needs only the faces that reach it.** `elsewhere` says what follows from that. It is not proved here that it is so, and no test reads only a region yet.

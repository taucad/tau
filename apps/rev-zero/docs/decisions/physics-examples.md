# Decisions: examples of physics

[The page of examples](../physics-examples.md) has what each one measures.

## D339: An example measures itself, on the file that people open

There are no unit tests, and a proof cannot say whether a solver behaves like the world. So each kind of physics has an example that is held against a formula or a published value, with a band that is written down first. The check reads the very USD file that comes with the app, so it covers the reader, the materials, the shapes and the solver together, and an example cannot work in the check and fail in the app because the two differ.

An example is measured by a function in Rust, not by a list of numbers in the file: a pull that grows until something gives way, or sixteen drops with a mean, is a small program. A warning of the reader is a failure too, and so is a run that breaks or measures nothing. What the app would have to excuse is not a good example.

Formulas come before earlier results of our own. A recorded result only says that nothing changed, not that it was right.

## D340: Experiments are a group of their own, and the assistant does not offer them

What shows physics stands together on the page of examples, under "With gravity". When somebody asks for a thing, the app may offer an example that already is it ([decider.md](../decider.md)). Experiments are left out of that: nobody asks for a ball at a pane of glass, each further choice makes the small model slower and less sure, and it was measured with the choices it has now. An example without a `meaning` in `Example.swift` is an experiment.

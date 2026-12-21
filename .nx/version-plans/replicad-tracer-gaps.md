---
replicad: patch
---

The operation tier keys a finder instance passed in an argument or option (`fillet({ filter: new EdgeFinder().inDirection('Z'), radius })`) by the clauses Replicad logged for it, only when the log is proven complete (each clause carries the finder's filter count, and the last equals the finder's): a log without counts, a combinator logged with its callbacks, or a `Plane` or `Vector` argument logged by reference leaves the finder opaque, so the tier never answers with a selection the finder does not make. A sketch made with its constructor (`new Sketch(wire)`) keeps the wire's entries as the parents of what is made from it. With Replicad 1.2.1-taulabs.3, which keys `new Sketch`, `new CompoundSketch`, `new Drawing` and the kernel step of `drawParametricFunction`, a trace replays models that use them instead of refusing them with `parity-unavailable`.

A finder instance is keyed only when it is exactly an `EdgeFinder`, `FaceFinder` or `CornerFinder` with no member of its own. A recorded finder callback (`fillet(1, (e) => e.inDirection('X'))`) now runs once: the library selects with a replay of the clauses it recorded, so a callback whose clauses depend on state it changes builds what it keyed. An array or plain-object argument with an accessor is computed instead of keyed.

---
replicad: patch
---

The operation tier keys a finder instance passed in an argument or option (`fillet({ filter: new EdgeFinder().inDirection('Z'), radius })`) by the clauses Replicad logged for it, and a sketch made with its constructor (`new Sketch(wire)`) keeps the wire's entries as the parents of what is made from it. With Replicad 1.2.1-taulabs.3, which keys `new Sketch`, `new CompoundSketch`, `new Drawing` and the kernel step of `drawParametricFunction`, a trace replays models that use them instead of refusing them with `parity-unavailable`.

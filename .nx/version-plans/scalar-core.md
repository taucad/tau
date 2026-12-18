---
scalar-core: minor
---

New package `@taucad/scalar-core`: the scalar program of a parametric BRep artifact (instruction set version 0). `createScalarProgramBuilder` builds a program with shared identical instructions and folded constants; `validateScalarProgram` checks one; `evaluateScalarProgram` and `createScalarEvaluator` evaluate it in 64-bit floats, the evaluator running only the instructions that depend on a slot that moved; `failedScalarGuards` checks guards with the margins of their source, which a guard can raise but never lower. `planPreview` plans one parameter preview step into the program, anchors or kernel lane and never runs a kernel. The `./tracer` entry holds the traced scalar and the runtime a kernel worker installs for a traced build; `./rewrite` is the source rewrite a bundler applies to project modules when a kernel asks for tracing.

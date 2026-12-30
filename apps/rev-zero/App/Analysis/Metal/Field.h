#pragma once
// What Field.metal and Runner.swift both read.

#define NONE 0xffffffffu

/// Its corners are points of the same grid, x fastest. `full` says how much of it the part fills.
struct Cube { unsigned int corners[8]; float full; unsigned int region; };
struct Turn { float a, b; };
/// How the solve stands. `missing` is the square of what is still missing.
struct Tally { float work, keep, far, missing; unsigned int steps; };

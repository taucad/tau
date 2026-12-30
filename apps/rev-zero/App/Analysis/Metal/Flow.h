#pragma once
// What Flow.metal and FlowRunner.swift both read.

/// In `first`: a cube that is solid, and one that no link belongs to.
#define SOLID 0xfffffffeu
#define PLAIN 0xffffffffu

/// Air that does not simply come from the next cube: `mix[0] * now[from[0]] + mix[1] * now[from[1]] + add`.
struct Link { unsigned int cube, way, from[2]; float mix[2], add; };
/// `whirls` is 25.455844 times the square of Smagorinsky's number.
struct Air { unsigned int nx, ny, nz; float slow, whirls, push[3]; };
/// An open side of the box, one cube deep. `pull` is how hard the air outside pulls.
struct End { unsigned int axis, isFar, isSpeed; float pull; };

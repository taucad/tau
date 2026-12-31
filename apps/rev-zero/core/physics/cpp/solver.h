// All that Rust sees of MuJoCo. Every call that can fail says so with `false`, and `solver_said` has the reason.
#pragma once
#include <stddef.h>
#include <stdint.h>

extern "C" {
struct Solver;

struct SolverFile { const char* name; const uint8_t* bytes; size_t length; };

// Where a hand takes hold. `soft` is -1 for a body, and then `at` is in the body's own frame.
struct SolverHand { int32_t body; int32_t soft; int32_t point; double at[3]; double to[3]; double stiffness; double most; };

struct SolverSizes { int32_t bodies, softs, points, pulls, ties, tendons, state; double timestep; bool exact; };

// What one constraint pulls with. For one that is not at a place, such as two joints that move together, `force` has
// one number and the rest is nothing.
struct SolverStrain { double at[3]; double force[3]; double torque[3]; };

// `points` counts the points of its path, which can change as it goes round things.
struct SolverTendon { double length; double tension; size_t first; size_t points; };

// What has come in, been kept and been lost since the account was opened, in joules. `kept` is what the model holds now: how fast
// it is, how high, and what its springs hold. Bodies that go their own way are no part of it, and bring in what they push with.
struct SolverAccount { double kept, hand, pulls, led, lost, yielded; };

// What went wrong in a step: 0 nothing, 1 it moved out of reach, 2 too many contacts, 3 the engine gave up.
struct SolverHealth { int32_t kind; int32_t body; double time; };

const char* solver_said(void);
Solver* solver_new(const char* text, size_t length, const SolverFile* files, size_t count);
void solver_free(Solver*);
SolverSizes solver_sizes(const Solver*);
// kind: 0 body, 1 soft body, 2 pull, 3 tie, 4 tendon.
const char* solver_name(const Solver*, int32_t kind, int32_t index);
void solver_soft(const Solver*, int32_t soft, int32_t* first, int32_t* count);
// `led` are `count` bodies that go their own way. `places` has 7 numbers for each of them, for a
// step ago, for now and for after each step.
SolverHealth solver_step(Solver*, int32_t steps, const SolverHand* hand, const int32_t* led, int32_t count, const double* places);
// Whether a body floats freely, so that it can be led.
bool solver_can_lead(const Solver*, int32_t body);
double solver_time(const Solver*);
// Begins to keep an account. It takes some time in every step.
bool solver_open_account(Solver*);
bool solver_account(const Solver*, SolverAccount*);
void solver_pull(Solver*, int32_t pull, double amount);
// Which way things fall from now on, and how fast: 3 numbers, in m/s².
void solver_fall(Solver*, const double* gravity);
// Whether a constraint holds now.
bool solver_held(const Solver*, int32_t constraint);
void solver_hold(Solver*, int32_t constraint, bool held);
// `places` has 7 numbers a body, `points` 3 a point, `pulls` one each.
// `still` is for how long nothing has moved, in seconds.
void solver_frame(const Solver*, double* time, double* still, double* places, double* points, double* pulls, SolverStrain* ties,
                  SolverTendon* tendons, double* hand);
// How many points all tendons' paths have now, and the points themselves, 3 numbers each. Infinite ones
// stand where a pulley divides a tendon.
int32_t solver_path(const Solver*);
void solver_paths(const Solver*, double* points);
void solver_save(const Solver*, double* state);
bool solver_restore(Solver*, const double* state);
}

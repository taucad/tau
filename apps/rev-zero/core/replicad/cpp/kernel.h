// What Rust calls. Every function may be called from any thread; one runs at a time.
#pragma once
#include <cstddef>
#include <cstdint>

extern "C" {
struct RzEngine; struct RzPlan; struct RzShape; struct RzMesh; struct RzFile;
struct RzStop { bool (*asked)(const void*); const void* who; };
struct RzText { const char* at; size_t length; };
struct RzModule { RzText path, code; };
// Why a call gave no answer. Memory that ran short says nothing about the model: the next call may do better.
enum RzError : uint32_t { RzFine = 0, RzFailed = 1, RzStopped = 2, RzMemory = 3 };

// Answers `__solid(text)` of a script with a text, given back through `give`. Null in a library that never asks.
struct RzSolids { void (*ask)(const void* who, RzText asked, void* to, void (*give)(void* to, RzText answer)); const void* who; };
RzEngine* rz_open(RzText library, RzSolids);
void rz_close(RzEngine*);
// Bytes kept between runs, roughly. `rz_trim` lets go of the oldest until `bytes` are left.
size_t rz_kept(RzEngine*);
void rz_trim(RzEngine*, size_t bytes);

// `font` is a TrueType file in base64, or empty for a model without text. With `flat` the plan has no parts, and the
// flat patterns of the model's sheet metal as a DXF file instead.
RzPlan* rz_run(RzEngine*, const RzModule* modules, size_t count, RzText entry, RzText values, RzText font, bool flat, RzStop);
// `trace` is where a script was when it failed, a call on each line, or empty. The module given as
// `modules[n]` is called `module:n` there, and its lines count from 1.
RzError rz_plan_error(const RzPlan*, RzText* message, RzText* trace);
size_t rz_plan_parts(const RzPlan*);
const RzShape* rz_plan_part(const RzPlan*, size_t, uint8_t name[16], double color[4], bool* painted, double finish[2], bool* finished, RzText* title);
// What a part is a copy of. Copies of one shape have one name, wherever they are.
struct RzPiece { const RzShape* shape; uint8_t name[16]; double move[12]; };  // `move` is three rows of four
RzPiece rz_plan_whole(const RzPlan*, size_t part);
// The same for each shape that was put into the part, if it is a compound that a script made.
size_t rz_plan_pieces(const RzPlan*, size_t part);
RzPiece rz_plan_piece(const RzPlan*, size_t part, size_t);
size_t rz_plan_echoes(const RzPlan*);
RzText rz_plan_echo(const RzPlan*, size_t);
RzText rz_plan_flat(const RzPlan*);
void rz_plan_free(RzPlan*);

RzShape* rz_shape_share(const RzShape*);
void rz_shape_free(RzShape*);

// The diagonal of the box around all the shapes, in mm. From their exact surfaces, so a little generous.
RzError rz_size(RzEngine*, const RzShape* const* shapes, size_t count, double* size);

// Triangles of one shape, or of several fused into one. They face outward.
RzMesh* rz_mesh(RzEngine*, const RzShape* const* shapes, size_t count, double tolerance, double angle, RzStop);
RzError rz_mesh_error(const RzMesh*, RzText* message);
const double* rz_mesh_points(const RzMesh*, size_t* count);
const uint32_t* rz_mesh_triangles(const RzMesh*, size_t* count);
void rz_mesh_free(RzMesh*);

// The shapes as a STEP file, each a product with the title beside it. Exact, in millimetres.
RzFile* rz_step(RzEngine*, const RzShape* const* shapes, const RzText* titles, size_t count, RzStop);
RzError rz_file_error(const RzFile*, RzText* message);
RzText rz_file_text(const RzFile*);
void rz_file_free(RzFile*);
}

// What Rust calls. Every function may be called from any thread; one runs at a time.
#pragma once
#include <cstddef>
#include <cstdint>

extern "C" {
struct RzEngine; struct RzPlan; struct RzShape; struct RzMesh; struct RzCorners; struct RzGaps; struct RzFile;
struct RzStop { bool (*asked)(const void*); const void* who; };
struct RzText { const char* at; size_t length; };
struct RzModule { RzText path, code; };
// Why a call gave no answer. Memory that ran short says nothing about the model: the next call may do better.
enum RzError : uint32_t { RzFine = 0, RzFailed = 1, RzStopped = 2, RzMemory = 3 };

// Answers `__solid(text)` of a script with a text, given back through `give`. Null in a library that never asks.
struct RzSolids { void (*ask)(const void* who, RzText asked, void* to, void (*give)(void* to, RzText answer)); const void* who; };
RzEngine* rz_open(RzText library, RzSolids);
void rz_close(RzEngine*);
// Bytes kept between runs, roughly. `rz_trim` lets go of what is worth least until `bytes` are left.
size_t rz_kept(RzEngine*);
void rz_trim(RzEngine*, size_t bytes);
// A call in this engine does not end. Others can go on without it, and neither the engine nor a shape or plan of it may be
// used or freed after this.
void rz_leave(RzEngine*);
// For the check of the above: a call that has every thread of OpenCascade, never ends and never asks.
void rz_stall(RzEngine*);

// `font` is a TrueType file in base64, or empty for a model without text. What a run is for: the parts of
// the model, or no parts and a text about its sheet metal instead. That is the flat patterns as a DXF file, or for each
// part a line with the sides of its flat pattern in mm, which is empty when it has none.
enum RzWant : uint32_t { RzParts = 0, RzFlat = 1, RzSides = 2 };
RzPlan* rz_run(RzEngine*, const RzModule* modules, size_t count, RzText entry, RzText values, RzText font, RzWant, RzStop);
// `trace` is where a script was when it failed, a call on each line, or empty. The module given as
// `modules[n]` is called `module:n` there, and its lines count from 1.
RzError rz_plan_error(const RzPlan*, RzText* message, RzText* trace);
size_t rz_plan_parts(const RzPlan*);
const RzShape* rz_plan_part(const RzPlan*, size_t, uint8_t name[16], double color[4], bool* painted, double finish[2], bool* finished, RzText* title);
// What a part is a copy of. Copies of one shape have one name, wherever they are.
struct RzPiece { const RzShape* shape; uint8_t name[16]; double move[12]; };  // `move` is three rows of four
// Its density in kg/m³, or 0 when the model gives none.
double rz_plan_made_of(const RzPlan*, size_t part, RzText* material);
RzText rz_plan_made(const RzPlan*, size_t part);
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

// Triangles of one shape, or of several fused into one. They face outward. `edges` asks for `rz_mesh_sides` as well.
RzMesh* rz_mesh(RzEngine*, const RzShape* const* shapes, size_t count, double tolerance, double angle, bool edges, RzStop);
RzError rz_mesh_error(const RzMesh*, RzText* message);
const double* rz_mesh_points(const RzMesh*, size_t* count);
const uint32_t* rz_mesh_triangles(const RzMesh*, size_t* count);
// The face each triangle is on, counted as `TopExp_Explorer` meets them, from 0. A face without triangles counts.
const uint32_t* rz_mesh_faces(const RzMesh*, size_t* count);
// The exact surface of each face, those without triangles too.
enum RzKind : uint32_t { RzFree = 0, RzPlane = 1, RzCylinder = 2, RzCone = 3, RzBall = 4, RzTorus = 5 };
// `at` is a point of a plane or an axis, or the middle of a ball or a torus. `along` is the direction of the axis, or across
// a plane, and is of length one. `sizes`: the radius; for a cone the radius at `at` and how much it grows for each
// millimetre along the axis; for a torus the radius of the ring and that of its tube.
struct RzSurface { double at[3]; double along[3]; double sizes[2]; uint32_t kind; };
const RzSurface* rz_mesh_surfaces(const RzMesh*, size_t* count);
// The sides of triangles that follow an exact edge, from corner `a` to corner `b` of the face `face`. The edge lies between its
// control points, `controls` of them in the order of the way, which follow those of the side before. There are none when the edge
// is of a kind that has no exact ones. The model leaves open by `tolerance` where the edge is.
struct RzSide { uint32_t a, b, face, controls; double tolerance; };
const RzSide* rz_mesh_sides(const RzMesh*, size_t* count);
const double* rz_mesh_controls(const RzMesh*, size_t* count);
void rz_mesh_free(RzMesh*);

// The corners of the triangles of `rz_mesh`, found on the exact surfaces of their shape.
RzCorners* rz_corners(RzEngine*, const RzShape*, const double* points, const uint32_t* triangles, const uint32_t* faces, size_t count, RzStop);
RzError rz_corners_error(const RzCorners*, RzText* message);
// The area of each triangle, as seen along the outward normals of its corners.
const double* rz_corners_areas(const RzCorners*);
void rz_corners_free(RzCorners*);
// How far the surface of another build lies outside of each corner of each triangle, along the outward normal in mm. No
// numbers when it has no face near one of the triangles.
RzGaps* rz_gaps(RzEngine*, const RzCorners* from, const RzShape* to, RzStop);
RzError rz_gaps_error(const RzGaps*, RzText* message);
const double* rz_gaps_corners(const RzGaps*, size_t* count);
void rz_gaps_free(RzGaps*);
// The same for two shapes whose faces, edges and corners hang together in the same way.
RzError rz_structure(RzEngine*, const RzShape*, uint64_t* number);

// The volume in mm³ and its centre, from the exact surfaces, to a share of `accuracy`.
RzError rz_volume(RzEngine*, const RzShape*, double accuracy, double volume[4]);

// What the calls of scripts took since this was asked last: for each kind a line with its name, how often it was asked for, how
// often it had to be worked out, and the microseconds of all of these and of the longest, with tabs between.
RzFile* rz_spent(RzEngine*);

// The shapes as a STEP file, each a product with the title beside it. Exact, in millimetres.
RzFile* rz_step(RzEngine*, const RzShape* const* shapes, const RzText* titles, size_t count, RzStop);
RzError rz_file_error(const RzFile*, RzText* message);
RzText rz_file_text(const RzFile*);
void rz_file_free(RzFile*);
}

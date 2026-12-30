// Compares builds of one model, surface by surface.
#pragma once
#include <TopoDS_Face.hxx>
#include <TopoDS_Shape.hxx>
#include <cstdint>
#include <functional>
#include <vector>

// The corners of a shape's triangles, each with its place on the exact surface and the direction that is outward there.
struct Corners {
  struct Spot { gp_Pnt at; gp_Vec normal; double u, v; };
  TopoDS_Shape shape; std::vector<TopoDS_Face> faces; std::vector<int> order;
  std::vector<Spot> spots; std::vector<uint32_t> of, face;  // three spots and one face for each triangle
  std::vector<double> areas;  // of each triangle, as seen along the outward directions of its corners
};
using Check = std::function<void()>;
Corners corners(const TopoDS_Shape& shape, const double* points, const uint32_t* triangles, const uint32_t* faces, size_t count, const Check& check);
// Three numbers for each triangle, or none when a triangle has no face near it in `to`.
std::vector<double> gaps(const Corners& from, const TopoDS_Shape& to, const Check& check);
uint64_t structure(const TopoDS_Shape& shape);
void measure(const TopoDS_Shape& shape, double accuracy, double volume[4]);

// What the binding tables share.
#pragma once
#include "bind.hpp"
#include <BRepBuilderAPI_MakeShape.hxx>
#include <BRepBuilderAPI_TransitionMode.hxx>
#include <BRepBuilderAPI_WireError.hxx>
#include <BRepFill_TypeOfContact.hxx>
#include <BRepOffset_Mode.hxx>
#include <ChFi3d_FilletShape.hxx>
#include <GeomAbs_CurveType.hxx>
#include <GeomAbs_JoinType.hxx>
#include <GeomAbs_Shape.hxx>
#include <GeomAbs_SurfaceType.hxx>
#include <Extrema_ExtAlgo.hxx>
#include <Message_ProgressIndicator.hxx>
#include <NCollection_Array1.hxx>
#include <NCollection_List.hxx>
#include <TopAbs_Orientation.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <TopoDS_Shape.hxx>
#include <gp_Pnt.hxx>
#include <gp_Pnt2d.hxx>

template <class T> using H = opencascade::handle<T>;
using Shapes = NCollection_List<TopoDS_Shape>;
using Points = NCollection_Array1<gp_Pnt>;
using Points2d = NCollection_Array1<gp_Pnt2d>;
using Numbers = NCollection_Array1<double>;
using Counts = NCollection_Array1<int>;

template <> std::vector<std::pair<const char*, TopAbs_ShapeEnum>>& js::names<TopAbs_ShapeEnum>();
template <> std::vector<std::pair<const char*, TopAbs_Orientation>>& js::names<TopAbs_Orientation>();
template <> std::vector<std::pair<const char*, GeomAbs_Shape>>& js::names<GeomAbs_Shape>();
template <> std::vector<std::pair<const char*, GeomAbs_JoinType>>& js::names<GeomAbs_JoinType>();
template <> std::vector<std::pair<const char*, GeomAbs_CurveType>>& js::names<GeomAbs_CurveType>();
template <> std::vector<std::pair<const char*, GeomAbs_SurfaceType>>& js::names<GeomAbs_SurfaceType>();
template <> std::vector<std::pair<const char*, BRepOffset_Mode>>& js::names<BRepOffset_Mode>();
template <> std::vector<std::pair<const char*, BRepBuilderAPI_TransitionMode>>& js::names<BRepBuilderAPI_TransitionMode>();
template <> std::vector<std::pair<const char*, BRepBuilderAPI_WireError>>& js::names<BRepBuilderAPI_WireError>();
template <> std::vector<std::pair<const char*, BRepFill_TypeOfContact>>& js::names<BRepFill_TypeOfContact>();
template <> std::vector<std::pair<const char*, ChFi3d_FilletShape>>& js::names<ChFi3d_FilletShape>();
template <> std::vector<std::pair<const char*, Extrema_ExtAlgo>>& js::names<Extrema_ExtAlgo>();

struct Uv { double u = 0, v = 0; };
template <> struct js::Ret<Uv> { static void to(Out& o, const Uv& r) {
  o.kind = Out::Record; o.fields.resize(2); const char* keys[] = {"U", "V"}; double at[] = {r.u, r.v};
  for (int i = 0; i < 2; i++) { o.fields[i].first = keys[i]; o.fields[i].second.kind = Out::Number; o.fields[i].second.n = at[i]; }
} };

// The solids and features of shapes.cpp.
void declareShapes();

using namespace js;
// Lets a long operation be stopped part-way. OpenCascade asks between its steps, from any thread.
struct Watch : Message_ProgressIndicator {
  const Runtime* own = runtime();  // it is asked on threads that have none
  bool UserBreak() override { return own->stop(); }
  void Show(const Message_ProgressScope&, const bool) override {}
};
template <class F> inline void watched(F f) { H<Watch> w = new Watch; f(w->Start()); if (runtime()->stop()) throw Stopped(); }
inline void build(BRepBuilderAPI_MakeShape& s) { watched([&](const Message_ProgressRange& r) { s.Build(r); }); }
inline TopoDS_Shape built(BRepBuilderAPI_MakeShape& s) { if (!s.IsDone()) build(s); return s.Shape(); }

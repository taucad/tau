// Trial: Replicad's TypeScript in Apple's JavaScript engine, over native OpenCascade.
//
// It binds the part of OpenCascade that seven example models use. A model that needs more fails with
// the name of what is missing.
#include "bind.hpp"
#include <BRepAdaptor_CompCurve.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_BooleanOperation.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepGProp.hxx>
#include <BRepGProp_Face.hxx>
#include <BRepLib.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepOffsetAPI_MakeOffsetShape.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <BndLib_Add2dCurve.hxx>
#include <Bnd_Box.hxx>
#include <Bnd_Box2d.hxx>
#include <GCE2d_MakeArcOfCircle.hxx>
#include <GCE2d_MakeArcOfEllipse.hxx>
#include <GCE2d_MakeSegment.hxx>
#include <GProp_GProps.hxx>
#include <Geom2dAPI_InterCurveCurve.hxx>
#include <Geom2dAPI_PointsToBSpline.hxx>
#include <Geom2dAPI_ProjectPointOnCurve.hxx>
#include <Geom2dAdaptor_Curve.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <Geom2d_BezierCurve.hxx>
#include <Geom2d_Circle.hxx>
#include <Geom2d_Ellipse.hxx>
#include <Geom2d_Line.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GeomLib.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BezierCurve.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <Geom_Plane.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <NCollection_List.hxx>
#include <Poly_Triangulation.hxx>
#include <ShapeFix_Solid.hxx>
#include <ShapeFix_Wire.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopoDS.hxx>
#include <gp_GTrsf2d.hxx>
#ifdef __APPLE__
#include <mach/mach.h>
#endif
#include <chrono>
#include <fstream>
#include <iostream>
#include <sstream>

using namespace js;
template <class T> using H = opencascade::handle<T>;
using Shapes = NCollection_List<TopoDS_Shape>;
using Points2d = NCollection_Array1<gp_Pnt2d>;

#define E(x) {#x, x}
#define NAMES(T, ...) template <> std::vector<std::pair<const char*, T>>& js::names<T>() { static std::vector<std::pair<const char*, T>> v{__VA_ARGS__}; return v; }
NAMES(TopAbs_ShapeEnum, E(TopAbs_COMPOUND), E(TopAbs_COMPSOLID), E(TopAbs_SOLID), E(TopAbs_SHELL), E(TopAbs_FACE), E(TopAbs_WIRE), E(TopAbs_EDGE), E(TopAbs_VERTEX), E(TopAbs_SHAPE))
NAMES(TopAbs_Orientation, E(TopAbs_FORWARD), E(TopAbs_REVERSED), E(TopAbs_INTERNAL), E(TopAbs_EXTERNAL))
NAMES(GeomAbs_Shape, E(GeomAbs_C0), E(GeomAbs_G1), E(GeomAbs_C1), E(GeomAbs_G2), E(GeomAbs_C2), E(GeomAbs_C3), E(GeomAbs_CN))
NAMES(GeomAbs_JoinType, E(GeomAbs_Arc), E(GeomAbs_Tangent), E(GeomAbs_Intersection))
NAMES(GeomAbs_CurveType, E(GeomAbs_Line), E(GeomAbs_Circle), E(GeomAbs_Ellipse), E(GeomAbs_Hyperbola), E(GeomAbs_Parabola), E(GeomAbs_BezierCurve), E(GeomAbs_BSplineCurve), E(GeomAbs_OffsetCurve), E(GeomAbs_OtherCurve))
NAMES(GeomAbs_SurfaceType, E(GeomAbs_Plane), E(GeomAbs_Cylinder), E(GeomAbs_Cone), E(GeomAbs_Sphere), E(GeomAbs_Torus), E(GeomAbs_BezierSurface), E(GeomAbs_BSplineSurface), E(GeomAbs_SurfaceOfRevolution), E(GeomAbs_SurfaceOfExtrusion), E(GeomAbs_OffsetSurface), E(GeomAbs_OtherSurface))
NAMES(BRepOffset_Mode, E(BRepOffset_Skin), E(BRepOffset_Pipe), E(BRepOffset_RectoVerso))
NAMES(BRepBuilderAPI_TransitionMode, E(BRepBuilderAPI_Transformed), E(BRepBuilderAPI_RightCorner), E(BRepBuilderAPI_RoundCorner))
NAMES(BRepBuilderAPI_WireError, E(BRepBuilderAPI_WireDone), E(BRepBuilderAPI_EmptyWire), E(BRepBuilderAPI_DisconnectedWire), E(BRepBuilderAPI_NonManifoldWire))
NAMES(BRepFill_TypeOfContact, E(BRepFill_NoContact), E(BRepFill_Contact), E(BRepFill_ContactOnBorder))
NAMES(ChFi3d_FilletShape, E(ChFi3d_Rational), E(ChFi3d_QuasiAngular), E(ChFi3d_Polynomial))

// Replicad's own batch boolean: one general fuse for many shapes, then merged faces.
struct BatchResult { TopoDS_Shape shape; bool done = false, errors = false; std::string message; };
struct Batch {};
template <class Op> BatchResult batch(const Shapes& args, const Shapes& tools, int glue, bool simplify, double angular, double fuzzy) {
  Op op;
  op.SetArguments(args); op.SetTools(tools);
  op.SetGlue(static_cast<BOPAlgo_GlueEnum>(glue)); op.SetFuzzyValue(fuzzy); op.SetNonDestructive(false);
  op.Build();
  if (simplify && op.IsDone() && !op.HasErrors()) op.SimplifyResult(true, true, angular);
  BatchResult r; r.done = op.IsDone(); r.errors = op.HasErrors(); if (r.errors) { std::ostringstream m; op.DumpErrors(m); r.message = m.str(); } if (r.done) r.shape = op.Shape();
  return r;
}
static void split(const Shapes& all, Shapes& first, Shapes& rest) { for (const TopoDS_Shape& s : all) (first.IsEmpty() ? first : rest).Append(s); }
struct Hasher {}; struct Statics {};
struct Mesher {};

static void declare() {
  Def<gp_XYZ>("gp_XYZ").m("X", [](gp_XYZ& s) { return s.X(); }).m("Y", [](gp_XYZ& s) { return s.Y(); }).m("Z", [](gp_XYZ& s) { return s.Z(); });
  Def<gp_XY>("gp_XY").ctor<double, double>();
  Def<gp_Pnt>("gp_Pnt").ctor<>().ctor<double, double, double>().ctor<gp_XYZ&>().m("X", [](gp_Pnt& s) { return s.X(); }).m("Y", [](gp_Pnt& s) { return s.Y(); }).m("Z", [](gp_Pnt& s) { return s.Z(); }).m("XYZ", [](gp_Pnt& s) { return s.XYZ(); }).m("Transformed", [](gp_Pnt& s, gp_Trsf& t) { return s.Transformed(t); });
  Def<gp_Vec>("gp_Vec").ctor<>().ctor<double, double, double>().ctor<gp_XYZ&>().ctor<gp_Pnt&, gp_Pnt&>().m("X", [](gp_Vec& s) { return s.X(); }).m("Y", [](gp_Vec& s) { return s.Y(); }).m("Z", [](gp_Vec& s) { return s.Z(); }).m("XYZ", [](gp_Vec& s) { return s.XYZ(); }).m("IsEqual", [](gp_Vec& s, gp_Vec& o, double l, double a) { return s.IsEqual(o, l, a); });
  Def<gp_Dir>("gp_Dir").ctor<double, double, double>().ctor<gp_XYZ&>().ctor<gp_Vec&>().m("X", [](gp_Dir& s) { return s.X(); }).m("Y", [](gp_Dir& s) { return s.Y(); }).m("Z", [](gp_Dir& s) { return s.Z(); }).m("XYZ", [](gp_Dir& s) { return s.XYZ(); });
  Def<gp_Ax1>("gp_Ax1").ctor<gp_Pnt&, gp_Dir&>();
  Def<gp_Ax2>("gp_Ax2").ctor<gp_Pnt&, gp_Dir&>().ctor<gp_Pnt&, gp_Dir&, gp_Dir&>();
  Def<gp_Ax3>("gp_Ax3").ctor<>().ctor<gp_Ax2&>().ctor<gp_Pnt&, gp_Dir&>().ctor<gp_Pnt&, gp_Dir&, gp_Dir&>();
  Def<gp_Pln>("gp_Pln").ctor<gp_Ax3&>().ctor<gp_Pnt&, gp_Dir&>();
  Def<gp_Circ>("gp_Circ").ctor<gp_Ax2&, double>();
  Def<gp_Elips>("gp_Elips").ctor<gp_Ax2&, double, double>();
  Def<gp_Cylinder>("gp_Cylinder").m("Radius", [](gp_Cylinder& s) { return s.Radius(); }).m("Direct", [](gp_Cylinder& s) { return s.Direct(); });
  Def<gp_Trsf>("gp_Trsf").ctor<>().m("SetTranslation", [](gp_Trsf& s, gp_Vec& v) { s.SetTranslation(v); }).m("SetRotation", [](gp_Trsf& s, gp_Ax1& a, double r) { s.SetRotation(a, r); }).m("SetTransformation", [](gp_Trsf& s, gp_Ax3& a, gp_Ax3& b) { s.SetTransformation(a, b); }).m("SetTransformation", [](gp_Trsf& s, gp_Ax3& a) { s.SetTransformation(a); }).m("SetScale", [](gp_Trsf& s, gp_Pnt& p, double k) { s.SetScale(p, k); }).m("SetMirror", [](gp_Trsf& s, gp_Ax2& a) { s.SetMirror(a); }).m("SetMirror", [](gp_Trsf& s, gp_Pnt& a) { s.SetMirror(a); });
  Def<gp_Pnt2d>("gp_Pnt2d").ctor<>().ctor<double, double>().m("X", [](gp_Pnt2d& s) { return s.X(); }).m("Y", [](gp_Pnt2d& s) { return s.Y(); });
  Def<gp_Vec2d>("gp_Vec2d").ctor<>().ctor<double, double>().m("X", [](gp_Vec2d& s) { return s.X(); }).m("Y", [](gp_Vec2d& s) { return s.Y(); });
  Def<gp_Dir2d>("gp_Dir2d").ctor<>().ctor<double, double>();
  Def<gp_Ax2d>("gp_Ax2d").ctor<gp_Pnt2d&, gp_Dir2d&>();
  Def<gp_Circ2d>("gp_Circ2d").ctor<gp_Ax2d&, double>();
  Def<gp_Elips2d>("gp_Elips2d").ctor<gp_Ax2d&, double, double>().ctor<gp_Ax2d&, double, double, bool>();
  Def<gp_Trsf2d>("gp_Trsf2d").ctor<>().m("SetTranslation", [](gp_Trsf2d& s, gp_Vec2d& v) { s.SetTranslation(v); }).m("SetRotation", [](gp_Trsf2d& s, gp_Pnt2d& p, double a) { s.SetRotation(p, a); }).m("SetScale", [](gp_Trsf2d& s, gp_Pnt2d& p, double a) { s.SetScale(p, a); }).m("SetMirror", [](gp_Trsf2d& s, gp_Pnt2d& p) { s.SetMirror(p); }).m("SetMirror", [](gp_Trsf2d& s, gp_Ax2d& p) { s.SetMirror(p); });
  Def<gp_GTrsf2d>("gp_GTrsf2d").ctor<>().ctor<gp_Trsf2d&>().m("SetAffinity", [](gp_GTrsf2d& s, gp_Ax2d& a, double r) { s.SetAffinity(a, r); }).m("Multiply", [](gp_GTrsf2d& s, gp_GTrsf2d& o) { s.Multiply(o); }).m("SetTranslationPart", [](gp_GTrsf2d& s, gp_XY& o) { s.SetTranslationPart(o); });

  Def<TopoDS_Shape>("TopoDS_Shape").m("IsNull", [](TopoDS_Shape& s) { return s.IsNull(); }).m("IsSame", [](TopoDS_Shape& s, TopoDS_Shape& o) { return s.IsSame(o); }).m("ShapeType", [](TopoDS_Shape& s) { return s.ShapeType(); }).m("Orientation", [](TopoDS_Shape& s) { return s.Orientation(); }).m("Reversed", [](TopoDS_Shape& s) { return s.Reversed(); });
#define SUB(K) Def<TopoDS_##K>("TopoDS_" #K).base<TopoDS_Shape>(); st.s(#K, [](TopoDS_Shape& s) { return TopoDS_##K(TopoDS::K(s)); });
  Def<Statics> st("TopoDS");
  SUB(Vertex) SUB(Edge) SUB(Wire) SUB(Face) SUB(Shell) SUB(Solid) SUB(Compound)
  Def<Shapes>("NCollection_List_TopoDS_Shape").ctor<>().m("Append", [](Shapes& s, TopoDS_Shape& v) { s.Append(v); });
  Def<TopExp_Explorer>("TopExp_Explorer").ctor<TopoDS_Shape&, TopAbs_ShapeEnum>().ctor<TopoDS_Shape&, TopAbs_ShapeEnum, TopAbs_ShapeEnum>().m("More", [](TopExp_Explorer& s) { return s.More(); }).m("Next", [](TopExp_Explorer& s) { s.Next(); }).m("Current", [](TopExp_Explorer& s) { return TopoDS_Shape(s.Current()); });
  Def<Hasher>("ReplicadShapeHasher").s("HashCode", [](TopoDS_Shape& s, double) { return static_cast<int>(std::hash<TopoDS_Shape>{}(s) & 0x7fffffff); });

  Def<Geom2d_Curve>("Geom2d_Curve").m("FirstParameter", [](Geom2d_Curve& s) { return s.FirstParameter(); }).m("LastParameter", [](Geom2d_Curve& s) { return s.LastParameter(); }).m("Value", [](Geom2d_Curve& s, double u) { return s.Value(u); }).m("D1", [](Geom2d_Curve& s, double u, gp_Pnt2d& p, gp_Vec2d& v) { s.D1(u, p, v); }).m("Reverse", [](Geom2d_Curve& s) { s.Reverse(); }).m("Copy", [](Geom2d_Curve& s) { return H<Geom2d_Curve>(H<Geom2d_Curve>::DownCast(s.Copy())); }).m("Mirrored", [](Geom2d_Curve& s, gp_Pnt2d& p) { return H<Geom2d_Curve>(H<Geom2d_Curve>::DownCast(s.Mirrored(p))); }).m("Mirrored", [](Geom2d_Curve& s, gp_Ax2d& p) { return H<Geom2d_Curve>(H<Geom2d_Curve>::DownCast(s.Mirrored(p))); });
#define C2(K) Def<Geom2d_##K>("Geom2d_" #K).base<Geom2d_Curve>()
  C2(BSplineCurve).m("Segment", [](Geom2d_BSplineCurve& s, double a, double b) { s.Segment(a, b, Precision::PConfusion()); }).m("Segment", [](Geom2d_BSplineCurve& s, double a, double b, double t) { s.Segment(a, b, t); });
  C2(BezierCurve).ctor<Points2d&>().m("Segment", [](Geom2d_BezierCurve& s, double a, double b) { s.Segment(a, b); });
  C2(Circle).ctor<gp_Circ2d&>(); C2(Ellipse).ctor<gp_Elips2d&>(); C2(Line).ctor<gp_Pnt2d&, gp_Dir2d&>();
  C2(TrimmedCurve).ctor<H<Geom2d_Curve>, double, double, bool, bool>();
  Def<Geom_Curve>("Geom_Curve");
  Def<Geom_BSplineCurve>("Geom_BSplineCurve").base<Geom_Curve>(); Def<Geom_BezierCurve>("Geom_BezierCurve").base<Geom_Curve>(); Def<Geom_TrimmedCurve>("Geom_TrimmedCurve").base<Geom_Curve>();
  Def<Geom_Surface>("Geom_Surface").m("UReversed", [](Geom_Surface& s) { return s.UReversed(); });
  Def<Geom_CylindricalSurface>("Geom_CylindricalSurface").base<Geom_Surface>().ctor<gp_Ax3&, double>();
  Def<Points2d>("NCollection_Array1_gp_Pnt2d").ctor<int, int>().m("SetValue", [](Points2d& s, int i, gp_Pnt2d& p) { s.SetValue(i, p); });

  Def<GCE2d_MakeSegment>("GC_MakeSegment2d").ctor<gp_Pnt2d&, gp_Pnt2d&>().m("Value", [](GCE2d_MakeSegment& s) { return H<Geom2d_TrimmedCurve>(s.Value()); });
  Def<GCE2d_MakeArcOfCircle>("GC_MakeArcOfCircle2d").ctor<gp_Pnt2d&, gp_Pnt2d&, gp_Pnt2d&>().ctor<gp_Pnt2d&, gp_Vec2d&, gp_Pnt2d&>().m("Value", [](GCE2d_MakeArcOfCircle& s) { return H<Geom2d_TrimmedCurve>(s.Value()); });
  Def<GCE2d_MakeArcOfEllipse>("GC_MakeArcOfEllipse2d").ctor<gp_Elips2d&, double, double, bool>().m("Value", [](GCE2d_MakeArcOfEllipse& s) { return H<Geom2d_TrimmedCurve>(s.Value()); });
  Def<Geom2dAPI_InterCurveCurve>("Geom2dAPI_InterCurveCurve").ctor<>().m("Init", [](Geom2dAPI_InterCurveCurve& s, H<Geom2d_Curve> a, H<Geom2d_Curve> b, double t) { s.Init(a, b, t); }).m("Init", [](Geom2dAPI_InterCurveCurve& s, H<Geom2d_Curve> a, double t) { s.Init(a, t); }).m("NbPoints", [](Geom2dAPI_InterCurveCurve& s) { return s.NbPoints(); }).m("NbSegments", [](Geom2dAPI_InterCurveCurve& s) { return s.NbSegments(); }).m("Segment", [](Geom2dAPI_InterCurveCurve& s, int i) { Curves2d r; s.Segment(i, r.first, r.second); return r; }).m("Point", [](Geom2dAPI_InterCurveCurve& s, int i) { return s.Point(i); });
  Def<Geom2dAPI_ProjectPointOnCurve>("Geom2dAPI_ProjectPointOnCurve").ctor<gp_Pnt2d&, H<Geom2d_Curve>>().m("LowerDistance", [](Geom2dAPI_ProjectPointOnCurve& s) { return s.LowerDistance(); }).m("LowerDistanceParameter", [](Geom2dAPI_ProjectPointOnCurve& s) { return s.LowerDistanceParameter(); });
  Def<Geom2dAPI_PointsToBSpline>("Geom2dAPI_PointsToBSpline").ctor<>().m("Init", [](Geom2dAPI_PointsToBSpline& s, Points2d& p, int a, int b, GeomAbs_Shape c, double t) { s.Init(p, a, b, c, t); }).m("IsDone", [](Geom2dAPI_PointsToBSpline& s) { return s.IsDone(); }).m("Curve", [](Geom2dAPI_PointsToBSpline& s) { return H<Geom2d_BSplineCurve>(s.Curve()); });
  Def<Geom2dAdaptor_Curve>("Geom2dAdaptor_Curve").ctor<H<Geom2d_Curve>>().m("GetType", [](Geom2dAdaptor_Curve& s) { return s.GetType(); });
  Def<Bnd_Box2d>("Bnd_Box2d").ctor<>().m("GetXMin", [](Bnd_Box2d& s) { return s.GetXMin(); }).m("GetXMax", [](Bnd_Box2d& s) { return s.GetXMax(); }).m("GetYMin", [](Bnd_Box2d& s) { return s.GetYMin(); }).m("GetYMax", [](Bnd_Box2d& s) { return s.GetYMax(); }).m("IsOut", [](Bnd_Box2d& s, Bnd_Box2d& o) { return s.IsOut(o); }).m("IsOut", [](Bnd_Box2d& s, gp_Pnt2d& o) { return s.IsOut(o); });
  struct AddCurve2d {}; Def<AddCurve2d>("BndLib_Add2dCurve").s("Add", [](H<Geom2d_Curve> c, double t, Bnd_Box2d& b) { BndLib_Add2dCurve::Add(c, t, b); });
  Def<Bnd_Box>("Bnd_Box").ctor<>().m("CornerMin", [](Bnd_Box& s) { return s.CornerMin(); }).m("CornerMax", [](Bnd_Box& s) { return s.CornerMax(); }).m("IsVoid", [](Bnd_Box& s) { return s.IsVoid(); });
  struct BndLibS {}; Def<BndLibS>("BRepBndLib").s("AddOptimal", [](TopoDS_Shape& s, Bnd_Box& b, bool t, bool u) { BRepBndLib::AddOptimal(s, b, t, u); });
  struct GeomLibS {}; Def<GeomLibS>("GeomLib").s("To3d", [](gp_Ax2& a, H<Geom2d_Curve> c) { return H<Geom_Curve>(GeomLib::To3d(a, c)); }).s("GTransform", [](H<Geom2d_Curve> c, gp_GTrsf2d& t) { return H<Geom2d_Curve>(GeomLib::GTransform(c, t)); });
  struct ToolS {}; Def<ToolS>("BRep_Tool").s("Pnt", [](TopoDS_Vertex& v) { return gp_Pnt(BRep_Tool::Pnt(v)); }).s("Surface", [](TopoDS_Face& f) { return H<Geom_Surface>(BRep_Tool::Surface(f)); });
  struct ToolsS {}; Def<ToolsS>("BRepTools").s("UVBounds", [](TopoDS_Face& f, double, double, double, double) { std::vector<double> v(4); BRepTools::UVBounds(f, v[0], v[1], v[2], v[3]); return v; });
  struct LibS {}; Def<LibS>("BRepLib").s("BuildCurves3d", [](TopoDS_Shape& s) { return BRepLib::BuildCurves3d(s); });
  struct PropS {}; Def<PropS>("BRepGProp").s("SurfaceProperties", [](TopoDS_Shape& s, GProp_GProps& p, double e, bool k) { return BRepGProp::SurfaceProperties(s, p, e, k); }).s("VolumeProperties", [](TopoDS_Shape& s, GProp_GProps& p) { BRepGProp::VolumeProperties(s, p); });
  Def<GProp_GProps>("GProp_GProps").ctor<>().m("CentreOfMass", [](GProp_GProps& s) { return s.CentreOfMass(); }).m("Mass", [](GProp_GProps& s) { return s.Mass(); });
  Def<BRepGProp_Face>("BRepGProp_Face").ctor<TopoDS_Face&, bool>().m("Normal", [](BRepGProp_Face& s, double u, double v, gp_Pnt& p, gp_Vec& n) { s.Normal(u, v, p, n); });

  Def<Adaptor3d_Curve>("Adaptor3d_Curve").m("D1", [](Adaptor3d_Curve& s, double u, gp_Pnt& p, gp_Vec& v) { s.D1(u, p, v); }).m("Value", [](Adaptor3d_Curve& s, double u) { return s.Value(u); }).m("FirstParameter", [](Adaptor3d_Curve& s) { return s.FirstParameter(); }).m("LastParameter", [](Adaptor3d_Curve& s) { return s.LastParameter(); }).m("IsClosed", [](Adaptor3d_Curve& s) { return s.IsClosed(); }).m("GetType", [](Adaptor3d_Curve& s) { return s.GetType(); });
  Def<BRepAdaptor_Curve>("BRepAdaptor_Curve").base<Adaptor3d_Curve>().ctor<TopoDS_Edge&>();
  Def<BRepAdaptor_CompCurve>("BRepAdaptor_CompCurve").base<Adaptor3d_Curve>().ctor<TopoDS_Wire&, bool>();
  Def<BRepAdaptor_Surface>("BRepAdaptor_Surface").ctor<TopoDS_Face&>().ctor<TopoDS_Face&, bool>().m("GetType", [](BRepAdaptor_Surface& s) { return s.GetType(); }).m("D0", [](BRepAdaptor_Surface& s, double u, double v, gp_Pnt& p) { s.D0(u, v, p); }).m("Cylinder", [](BRepAdaptor_Surface& s) { return s.Cylinder(); });

  Def<BRepBuilderAPI_MakeShape>("BRepBuilderAPI_MakeShape").m("Build", [](BRepBuilderAPI_MakeShape& s) { s.Build(); }).m("Shape", [](BRepBuilderAPI_MakeShape& s) { return TopoDS_Shape(s.Shape()); }).m("IsDone", [](BRepBuilderAPI_MakeShape& s) { return s.IsDone(); });
#define MK(K) Def<K>(#K).base<BRepBuilderAPI_MakeShape>()
  MK(BRepBuilderAPI_MakeVertex).ctor<gp_Pnt&>().m("Vertex", [](BRepBuilderAPI_MakeVertex& s) { return TopoDS_Vertex(s.Vertex()); });
  MK(BRepBuilderAPI_MakeEdge).ctor<H<Geom_Curve>>().ctor<H<Geom2d_Curve>, H<Geom_Surface>>().ctor<gp_Pnt&, gp_Pnt&>().ctor<gp_Circ&>().ctor<gp_Elips&>().m("Edge", [](BRepBuilderAPI_MakeEdge& s) { return TopoDS_Edge(s.Edge()); });
  MK(BRepBuilderAPI_MakeWire).ctor<>().ctor<TopoDS_Edge&>().m("Add", [](BRepBuilderAPI_MakeWire& s, TopoDS_Edge& e) { s.Add(e); }).m("Add", [](BRepBuilderAPI_MakeWire& s, TopoDS_Wire& e) { s.Add(e); }).m("Error", [](BRepBuilderAPI_MakeWire& s) { return s.Error(); }).m("Wire", [](BRepBuilderAPI_MakeWire& s) { return TopoDS_Wire(s.Wire()); });
  MK(BRepBuilderAPI_MakeFace).ctor<TopoDS_Wire&, bool>().ctor<TopoDS_Face&, TopoDS_Wire&>().ctor<H<Geom_Surface>, TopoDS_Wire&, bool>().m("Add", [](BRepBuilderAPI_MakeFace& s, TopoDS_Wire& w) { s.Add(w); }).m("Face", [](BRepBuilderAPI_MakeFace& s) { return TopoDS_Face(s.Face()); });
  MK(BRepBuilderAPI_Transform).ctor<TopoDS_Shape&, gp_Trsf&, bool, bool>();
  Def<BRepBuilderAPI_Sewing>("BRepBuilderAPI_Sewing").ctor<double, bool, bool, bool, bool>().m("Add", [](BRepBuilderAPI_Sewing& s, TopoDS_Shape& v) { s.Add(v); }).m("Perform", [](BRepBuilderAPI_Sewing& s) { s.Perform(); }).m("SewedShape", [](BRepBuilderAPI_Sewing& s) { return TopoDS_Shape(s.SewedShape()); });
  Def<BRepExtrema_DistShapeShape>("BRepExtrema_DistShapeShape").ctor<>().m("LoadS1", [](BRepExtrema_DistShapeShape& s, TopoDS_Shape& v) { s.LoadS1(v); }).m("LoadS2", [](BRepExtrema_DistShapeShape& s, TopoDS_Shape& v) { s.LoadS2(v); }).m("Perform", [](BRepExtrema_DistShapeShape& s) { return s.Perform(); }).m("Value", [](BRepExtrema_DistShapeShape& s) { return s.Value(); });
  MK(BRepFilletAPI_MakeFillet).ctor<TopoDS_Shape&, ChFi3d_FilletShape>().m("Add", [](BRepFilletAPI_MakeFillet& s, double r, TopoDS_Edge& e) { s.Add(r, e); });
  MK(BRepOffsetAPI_MakeOffsetShape).ctor<>().m("PerformByJoin", [](BRepOffsetAPI_MakeOffsetShape& s, TopoDS_Shape& f, double o, double t, BRepOffset_Mode m, bool i, bool j, GeomAbs_JoinType k, bool r) { s.PerformByJoin(f, o, t, m, i, j, k, r); });
  MK(BRepOffsetAPI_MakeThickSolid).ctor<>().m("MakeThickSolidByJoin", [](BRepOffsetAPI_MakeThickSolid& s, TopoDS_Shape& f, Shapes& l, double o, double t, BRepOffset_Mode m, bool i, bool j, GeomAbs_JoinType k, bool r) { s.MakeThickSolidByJoin(f, l, o, t, m, i, j, k, r); });
  MK(BRepOffsetAPI_MakePipeShell).ctor<TopoDS_Wire&>().m("SetMode", [](BRepOffsetAPI_MakePipeShell& s, bool f) { s.SetMode(f); }).m("SetMode", [](BRepOffsetAPI_MakePipeShell& s, TopoDS_Wire& w, bool a, BRepFill_TypeOfContact k) { s.SetMode(w, a, k); }).m("SetMode", [](BRepOffsetAPI_MakePipeShell& s, TopoDS_Shape& w) { return s.SetMode(w); }).m("SetTransitionMode", [](BRepOffsetAPI_MakePipeShell& s, BRepBuilderAPI_TransitionMode m) { s.SetTransitionMode(m); }).m("Add", [](BRepOffsetAPI_MakePipeShell& s, TopoDS_Shape& p, bool a, bool b) { s.Add(p, a, b); }).m("MakeSolid", [](BRepOffsetAPI_MakePipeShell& s) { return s.MakeSolid(); });
  MK(BRepOffsetAPI_ThruSections).ctor<bool, bool, double>().m("AddWire", [](BRepOffsetAPI_ThruSections& s, TopoDS_Wire& w) { s.AddWire(w); });
  MK(BRepPrimAPI_MakeBox).ctor<gp_Pnt&, gp_Pnt&>().m("Solid", [](BRepPrimAPI_MakeBox& s) { return TopoDS_Solid(s.Solid()); });
  MK(BRepPrimAPI_MakeCylinder).ctor<gp_Ax2&, double, double>();
  MK(BRepPrimAPI_MakePrism).ctor<TopoDS_Shape&, gp_Vec&, bool, bool>();
  Def<ShapeFix_Solid>("ShapeFix_Solid").ctor<>().m("SolidFromShell", [](ShapeFix_Solid& s, TopoDS_Shell& w) { return TopoDS_Solid(s.SolidFromShell(w)); });
  Def<ShapeFix_Wire>("ShapeFix_Wire").ctor<TopoDS_Wire&, TopoDS_Face&, double>().m("FixEdgeCurves", [](ShapeFix_Wire& s) { return s.FixEdgeCurves(); });
  Def<BatchResult>("ReplicadBooleanBatchResult").m("IsDone", [](BatchResult& r) { return r.done; }).m("HasErrors", [](BatchResult& r) { return r.errors; }).m("Shape", [](BatchResult& r) { return TopoDS_Shape(r.shape); }).m("Errors", [](BatchResult& r) { return "The boolean failed: " + r.message; });
  Def<Batch>("ReplicadBooleanBatch")
      .s("Fuse", [](Shapes& a, bool, int g, bool s, double ang, double f) { Shapes x, y; split(a, x, y);
        // A plain fuse refuses shapes of mixed dimensions; the general one accepts them.
        auto r = batch<BRepAlgoAPI_Fuse>(x, y, g, s, ang, f); if (!r.errors) return r;
        BRepAlgoAPI_BuilderAlgo op; op.SetArguments(a); op.SetGlue(static_cast<BOPAlgo_GlueEnum>(g)); op.SetFuzzyValue(f); op.Build(); if (s && op.IsDone()) op.SimplifyResult(true, true, ang);
        BatchResult q; q.done = op.IsDone(); q.errors = op.HasErrors(); if (q.done) q.shape = op.Shape(); return q;
        return batch<BRepAlgoAPI_Fuse>(x, y, g, s, ang, f); })
      .s("Common", [](Shapes& a, bool, int g, bool s, double ang, double f) { Shapes x, y; split(a, x, y); return batch<BRepAlgoAPI_Common>(x, y, g, s, ang, f); })
      .s("Cut", [](Shapes& a, Shapes& t, bool, int g, bool s, double ang, double f) { return batch<BRepAlgoAPI_Cut>(a, t, g, s, ang, f); });
  // Rev0's own: mesh here, so triangles never pass through JavaScript.
  Def<Mesher>("Rev0").s("triangles", [](TopoDS_Shape& s, double t, double a) {
    BRepMesh_IncrementalMesh(s, t, false, a, false); int n = 0;
    for (TopExp_Explorer f(s, TopAbs_FACE); f.More(); f.Next()) { TopLoc_Location l; auto p = BRep_Tool::Triangulation(TopoDS::Face(f.Current()), l); if (!p.IsNull()) n += p->NbTriangles(); }
    return n; }).s("volume", [](TopoDS_Shape& s) { GProp_GProps p; BRepGProp::VolumeProperties(s, p); return p.Mass(); }).s("calls", []() { return static_cast<double>(calls()); });
}

// ---- wiring the tables into a context
static Slot* slotOf(JSObjectRef f) { return static_cast<Slot*>(JSObjectGetPrivate(f)); }
static Val onCall(Ctx c, JSObjectRef f, JSObjectRef self, size_t n, const Val* v, Val* ex) {
  Slot* s = slotOf(f); void* p = nullptr;
  if (s->isMethod && !(p = cast(boxOf(c, self), s->owner))) { *ex = error(c, s->label + ": the object was deleted"); return JSValueMakeUndefined(c); }
  return dispatch(c, *s, p, n, v, ex);
}
static JSObjectRef onNew(Ctx c, JSObjectRef f, size_t n, const Val* v, Val* ex) {
  Val r = dispatch(c, *slotOf(f), nullptr, n, v, ex);
  return JSValueIsObject(c, r) ? const_cast<JSObjectRef>(r) : JSObjectMake(c, nullptr, nullptr);
}
static void drop(Box* b) { if (b && b->ptr) { void* p = b->ptr; b->ptr = nullptr; b->drop(p); } }
static void onFinalize(JSObjectRef o) { Box* b = static_cast<Box*>(JSObjectGetPrivate(o)); drop(b); delete b; }
static Val onDelete(Ctx c, JSObjectRef, JSObjectRef self, size_t, const Val*, Val*) { drop(boxOf(c, self)); return JSValueMakeUndefined(c); }
// Another owner of the same reference-counted object. Only curves and surfaces are cloned this way.
static Val onClone(Ctx c, JSObjectRef, JSObjectRef self, size_t, const Val*, Val* ex) {
  Box* b = boxOf(c, self); Class* t = b ? b->type : nullptr; while (t && t->base) t = t->base;
  if (!b || !b->ptr || !(t == &classOf<Geom2d_Curve>() || t == &classOf<Geom_Curve>() || t == &classOf<Geom_Surface>())) { *ex = error(c, "This object cannot be cloned"); return JSValueMakeUndefined(c); }
  return fromTransient(c, static_cast<Standard_Transient*>(b->ptr), *b->type, b->ptr);
}
static Val onDeleted(Ctx c, JSObjectRef, JSObjectRef self, size_t, const Val*, Val*) { Box* b = boxOf(c, self); return JSValueMakeBoolean(c, b && !b->ptr); }

static JSObjectRef install(JSGlobalContextRef c, const std::vector<Class*>& classes) {
  JSClassDefinition d = kJSClassDefinitionEmpty; d.className = "Native"; d.finalize = onFinalize; instanceClass() = JSClassCreate(&d);
  JSClassDefinition f = kJSClassDefinitionEmpty; f.className = "NativeFunction"; f.callAsFunction = onCall; f.callAsConstructor = onNew; JSClassRef fn = JSClassCreate(&f);
  auto set = [&](JSObjectRef o, const std::string& k, Val v) { JSObjectSetProperty(c, o, Str(k), v, 0, nullptr); };
  JSObjectRef oc = JSObjectMake(c, nullptr, nullptr);
  for (Class* k : classes) { k->proto = JSObjectMake(c, nullptr, nullptr); JSValueProtect(c, k->proto);
    set(k->proto, "delete", JSObjectMakeFunctionWithCallback(c, Str("delete"), onDelete)); set(k->proto, "clone", JSObjectMakeFunctionWithCallback(c, Str("clone"), onClone)); set(k->proto, "isDeleted", JSObjectMakeFunctionWithCallback(c, Str("isDeleted"), onDeleted)); }
  for (Class* k : classes) {
    if (k->base) JSObjectSetPrototype(c, k->proto, k->base->proto);
    for (auto& [n, v] : k->methods) set(k->proto, n, JSObjectMake(c, fn, new Slot{k->name + "#" + n, k, &v, true}));
    JSObjectRef ctor = JSObjectMake(c, fn, new Slot{"new " + k->name, k, &k->ctors, false});
    for (auto& [n, v] : k->statics) set(ctor, n, JSObjectMake(c, fn, new Slot{k->name + "." + n, k, &v, false}));
    set(oc, k->name, ctor);
  }
  return oc;
}

// What the system charges this process, in MB. On Apple systems it is the figure an app is killed for.
static double memory() {
#ifdef __APPLE__
  task_vm_info_data_t info; mach_msg_type_number_t n = TASK_VM_INFO_COUNT;
  return task_info(mach_task_self(), TASK_VM_INFO, reinterpret_cast<task_info_t>(&info), &n) == KERN_SUCCESS ? info.phys_footprint / 1e6 : 0;
#else
  long pages = 0, resident = 0; std::ifstream("/proc/self/statm") >> pages >> resident; return resident * 4096 / 1e6;
#endif
}
static double now() { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
static Val onLog(Ctx c, JSObjectRef, JSObjectRef, size_t n, const Val* v, Val*) { for (size_t i = 0; i < n; i++) std::cout << text(c, v[i]) << (i + 1 < n ? " " : "\n"); std::cout.flush(); return JSValueMakeUndefined(c); }
static Val onNow(Ctx c, JSObjectRef, JSObjectRef, size_t, const Val*, Val*) { return JSValueMakeNumber(c, now()); }
static Val onRss(Ctx c, JSObjectRef, JSObjectRef, size_t, const Val*, Val*) { return JSValueMakeNumber(c, memory()); }

// One project's life: a new engine, the models, and everything given back.
static bool run(const std::string& source, const std::string& only) {
  double t = now();
  JSGlobalContextRef c = JSGlobalContextCreateInGroup(nullptr, nullptr);
  JSObjectRef g = JSContextGetGlobalObject(c);
  auto fn = [&](const char* n, JSObjectCallAsFunctionCallback f) { JSObjectSetProperty(c, g, Str(n), JSObjectMakeFunctionWithCallback(c, Str(n), f), 0, nullptr); };
  fn("log", onLog); fn("now", onNow); fn("memory", onRss);
  JSObjectSetProperty(c, g, Str("__oc"), install(c, registry()), 0, nullptr);
  JSObjectSetProperty(c, g, Str("__only"), string(c, only), 0, nullptr);
  double ready = now() - t;
  Val ex = nullptr;
  JSEvaluateScript(c, Str(source), nullptr, nullptr, 1, &ex);
  if (ex) std::cout << "FAILED " << text(c, ex) << "\n";
  for (Class* k : registry()) JSValueUnprotect(c, k->proto);
  JSGlobalContextRelease(c);
  std::cout << "engine ready in " << ready << " ms, memory after closing " << memory() << " MB\n";
  return !ex;
}

// trial <bundle.js> [models, or empty for all] [times to open and close]
int main(int argc, char** argv) {
  if (argc < 2) { std::cerr << "usage: trial <bundle.js> [models] [times]\n"; return 2; }
  declare();
  std::stringstream source; source << std::ifstream(argv[1]).rdbuf();
  std::cout << "memory at the start " << memory() << " MB\n";
  bool ok = true;
  for (int i = 0, times = argc > 3 ? atoi(argv[3]) : 1; i < times; i++) ok = run(source.str(), argc > 2 ? argv[2] : "") && ok;
  return ok ? 0 : 1;
}

// The part of OpenCascade that Replicad uses. A script that needs more is refused with the name of
// what is missing. `const` marks what a call only reads (see bind.hpp).
#include "occt.hpp"
#include "simplify.hpp"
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
#include <Message_ProgressIndicator.hxx>
#include <NCollection_List.hxx>
#include <Poly_Triangulation.hxx>
#include <ShapeFix_Solid.hxx>
#include <ShapeFix_Wire.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopoDS.hxx>
#include <gp_GTrsf2d.hxx>
#include <sstream>

using namespace js;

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
NAMES(Extrema_ExtAlgo, E(Extrema_ExtAlgo_Grad), E(Extrema_ExtAlgo_Tree))

// Replicad's own batch boolean: one general fuse for many shapes, then merged faces.
struct BatchResult { TopoDS_Shape shape; bool done = false, errors = false; std::string message; };
struct Batch {};
template <class Op> BatchResult batch(const Shapes& args, const Shapes& tools, int glue, bool simplify, double angular, double fuzzy) {
  Kept<Op> op;
  op.SetArguments(args); op.SetTools(tools);
  op.SetGlue(static_cast<BOPAlgo_GlueEnum>(glue)); op.SetFuzzyValue(fuzzy); op.SetRunParallel(true); op.SetNonDestructive(true);
  watched([&](const Message_ProgressRange& r) { op.Build(r); });
  if (simplify && op.IsDone() && !op.HasErrors()) op.SimplifyResult(true, true, angular);
  BatchResult r; r.done = op.IsDone(); r.errors = op.HasErrors(); if (r.errors) { std::ostringstream m; op.DumpErrors(m); r.message = m.str(); } if (r.done) r.shape = op.Shape();
  return r;
}
static void split(const Shapes& all, Shapes& first, Shapes& rest) { for (const TopoDS_Shape& s : all) (first.IsEmpty() ? first : rest).Append(s); }
struct Hasher {}; struct Statics {};

void js::declare() {
  Def<gp_XYZ>("gp_XYZ").m("X", [](const gp_XYZ& s) { return s.X(); }).m("Y", [](const gp_XYZ& s) { return s.Y(); }).m("Z", [](const gp_XYZ& s) { return s.Z(); });
  Def<gp_XY>("gp_XY").ctor<double, double>();
  Def<gp_Pnt>("gp_Pnt").ctor<>().ctor<double, double, double>().ctor<gp_XYZ&>().m("X", [](const gp_Pnt& s) { return s.X(); }).m("Y", [](const gp_Pnt& s) { return s.Y(); }).m("Z", [](const gp_Pnt& s) { return s.Z(); }).m("XYZ", [](const gp_Pnt& s) { return s.XYZ(); }).m("Transformed", [](const gp_Pnt& s, const gp_Trsf& t) { return s.Transformed(t); });
  Def<gp_Vec>("gp_Vec").ctor<>().ctor<double, double, double>().ctor<gp_XYZ&>().ctor<gp_Pnt&, gp_Pnt&>().m("X", [](const gp_Vec& s) { return s.X(); }).m("Y", [](const gp_Vec& s) { return s.Y(); }).m("Z", [](const gp_Vec& s) { return s.Z(); }).m("XYZ", [](const gp_Vec& s) { return s.XYZ(); }).m("IsEqual", [](const gp_Vec& s, const gp_Vec& o, double l, double a) { return s.IsEqual(o, l, a); });
  Def<gp_Dir>("gp_Dir").ctor<double, double, double>().ctor<gp_XYZ&>().ctor<gp_Vec&>().m("X", [](const gp_Dir& s) { return s.X(); }).m("Y", [](const gp_Dir& s) { return s.Y(); }).m("Z", [](const gp_Dir& s) { return s.Z(); }).m("XYZ", [](const gp_Dir& s) { return s.XYZ(); });
  Def<gp_Ax1>("gp_Ax1").ctor<gp_Pnt&, gp_Dir&>();
  Def<gp_Ax2>("gp_Ax2").ctor<gp_Pnt&, gp_Dir&>().ctor<gp_Pnt&, gp_Dir&, gp_Dir&>();
  Def<gp_Ax3>("gp_Ax3").ctor<>().ctor<gp_Ax2&>().ctor<gp_Pnt&, gp_Dir&>().ctor<gp_Pnt&, gp_Dir&, gp_Dir&>();
  Def<gp_Pln>("gp_Pln").ctor<gp_Ax3&>().ctor<gp_Pnt&, gp_Dir&>();
  Def<gp_Circ>("gp_Circ").ctor<gp_Ax2&, double>();
  Def<gp_Elips>("gp_Elips").ctor<gp_Ax2&, double, double>();
  Def<gp_Cylinder>("gp_Cylinder").m("Radius", [](const gp_Cylinder& s) { return s.Radius(); }).m("Direct", [](const gp_Cylinder& s) { return s.Direct(); });
  Def<gp_Trsf>("gp_Trsf").ctor<>().m("SetTranslation", [](gp_Trsf& s, const gp_Vec& v) { s.SetTranslation(v); }).m("SetRotation", [](gp_Trsf& s, const gp_Ax1& a, double r) { s.SetRotation(a, r); }).m("SetTransformation", [](gp_Trsf& s, const gp_Ax3& a, const gp_Ax3& b) { s.SetTransformation(a, b); }).m("SetTransformation", [](gp_Trsf& s, const gp_Ax3& a) { s.SetTransformation(a); }).m("SetScale", [](gp_Trsf& s, const gp_Pnt& p, double k) { s.SetScale(p, k); }).m("SetMirror", [](gp_Trsf& s, const gp_Ax2& a) { s.SetMirror(a); }).m("SetMirror", [](gp_Trsf& s, const gp_Pnt& a) { s.SetMirror(a); });
  Def<gp_Pnt2d>("gp_Pnt2d").ctor<>().ctor<double, double>().m("X", [](const gp_Pnt2d& s) { return s.X(); }).m("Y", [](const gp_Pnt2d& s) { return s.Y(); });
  Def<gp_Vec2d>("gp_Vec2d").ctor<>().ctor<double, double>().m("X", [](const gp_Vec2d& s) { return s.X(); }).m("Y", [](const gp_Vec2d& s) { return s.Y(); });
  Def<gp_Dir2d>("gp_Dir2d").ctor<>().ctor<double, double>();
  Def<gp_Ax2d>("gp_Ax2d").ctor<gp_Pnt2d&, gp_Dir2d&>();
  Def<gp_Circ2d>("gp_Circ2d").ctor<gp_Ax2d&, double>();
  Def<gp_Elips2d>("gp_Elips2d").ctor<gp_Ax2d&, double, double>().ctor<gp_Ax2d&, double, double, bool>();
  Def<gp_Trsf2d>("gp_Trsf2d").ctor<>().m("SetTranslation", [](gp_Trsf2d& s, const gp_Vec2d& v) { s.SetTranslation(v); }).m("SetRotation", [](gp_Trsf2d& s, const gp_Pnt2d& p, double a) { s.SetRotation(p, a); }).m("SetScale", [](gp_Trsf2d& s, const gp_Pnt2d& p, double a) { s.SetScale(p, a); }).m("SetMirror", [](gp_Trsf2d& s, const gp_Pnt2d& p) { s.SetMirror(p); }).m("SetMirror", [](gp_Trsf2d& s, const gp_Ax2d& p) { s.SetMirror(p); });
  Def<gp_GTrsf2d>("gp_GTrsf2d").ctor<>().ctor<gp_Trsf2d&>().m("SetAffinity", [](gp_GTrsf2d& s, const gp_Ax2d& a, double r) { s.SetAffinity(a, r); }).m("Multiply", [](gp_GTrsf2d& s, const gp_GTrsf2d& o) { s.Multiply(o); }).m("SetTranslationPart", [](gp_GTrsf2d& s, const gp_XY& o) { s.SetTranslationPart(o); });

  Def<TopoDS_Shape>("TopoDS_Shape").m("IsNull", [](const TopoDS_Shape& s) { return s.IsNull(); }).m("IsSame", [](const TopoDS_Shape& s, const TopoDS_Shape& o) { return s.IsSame(o); }).m("ShapeType", [](const TopoDS_Shape& s) { return s.ShapeType(); }).m("Orientation", [](const TopoDS_Shape& s) { return s.Orientation(); }).m("Reversed", [](const TopoDS_Shape& s) { return s.Reversed(); });
#define SUB(K) Def<TopoDS_##K>("TopoDS_" #K).base<TopoDS_Shape>(); st.s(#K, [](const TopoDS_Shape& s) { return TopoDS_##K(TopoDS::K(s)); });
  Def<Statics> st("TopoDS");
  SUB(Vertex) SUB(Edge) SUB(Wire) SUB(Face) SUB(Shell) SUB(Solid) SUB(Compound)
  Def<Shapes>("NCollection_List_TopoDS_Shape").ctor<>().m("Append", [](Shapes& s, const TopoDS_Shape& v) { s.Append(v); });
  Def<TopExp_Explorer>("TopExp_Explorer").working().ctor<TopoDS_Shape&, TopAbs_ShapeEnum>().ctor<TopoDS_Shape&, TopAbs_ShapeEnum, TopAbs_ShapeEnum>().m("More", [](const TopExp_Explorer& s) { return s.More(); }).m("Next", [](TopExp_Explorer& s) { s.Next(); }).m("Current", [](const TopExp_Explorer& s) { return TopoDS_Shape(s.Current()); });
  Def<Hasher>("ReplicadShapeHasher").s("HashCode", [](const TopoDS_Shape& s, double) { return static_cast<int>(std::hash<TopoDS_Shape>{}(s) & 0x7fffffff); });

  classOf<Geom2d_Curve>().copy = [](void* p) { return hold(static_cast<Geom2d_Curve*>(p)->Copy().get()); };
  Def<Geom2d_Curve>("Geom2d_Curve").m("FirstParameter", [](const Geom2d_Curve& s) { return s.FirstParameter(); }).m("LastParameter", [](const Geom2d_Curve& s) { return s.LastParameter(); }).m("Value", [](const Geom2d_Curve& s, double u) { return s.Value(u); }).m("D1", [](const Geom2d_Curve& s, double u, gp_Pnt2d& p, gp_Vec2d& v) { s.D1(u, p, v); }).m("Reverse", [](Geom2d_Curve& s) { s.Reverse(); }).m("Copy", [](const Geom2d_Curve& s) { return H<Geom2d_Curve>(H<Geom2d_Curve>::DownCast(s.Copy())); }).m("Mirrored", [](const Geom2d_Curve& s, const gp_Pnt2d& p) { return H<Geom2d_Curve>(H<Geom2d_Curve>::DownCast(s.Mirrored(p))); }).m("Mirrored", [](const Geom2d_Curve& s, const gp_Ax2d& p) { return H<Geom2d_Curve>(H<Geom2d_Curve>::DownCast(s.Mirrored(p))); });
#define C2(K) Def<Geom2d_##K>("Geom2d_" #K).base<Geom2d_Curve>()
  C2(BSplineCurve).m("Segment", [](Geom2d_BSplineCurve& s, double a, double b) { s.Segment(a, b, Precision::PConfusion()); }).m("Segment", [](Geom2d_BSplineCurve& s, double a, double b, double t) { s.Segment(a, b, t); });
  C2(BezierCurve).ctor<Points2d&>().m("Segment", [](Geom2d_BezierCurve& s, double a, double b) { s.Segment(a, b); });
  C2(Circle).ctor<gp_Circ2d&>(); C2(Ellipse).ctor<gp_Elips2d&>(); C2(Line).ctor<gp_Pnt2d&, gp_Dir2d&>();
  C2(TrimmedCurve).ctor<H<Geom2d_Curve>, double, double, bool, bool>();
  Def<Geom_Curve>("Geom_Curve");
  Def<Geom_BSplineCurve>("Geom_BSplineCurve").base<Geom_Curve>(); Def<Geom_BezierCurve>("Geom_BezierCurve").base<Geom_Curve>(); Def<Geom_TrimmedCurve>("Geom_TrimmedCurve").base<Geom_Curve>();
  Def<Geom_Surface>("Geom_Surface").m("UReversed", [](const Geom_Surface& s) { return s.UReversed(); });
  Def<Geom_CylindricalSurface>("Geom_CylindricalSurface").base<Geom_Surface>().ctor<gp_Ax3&, double>();
  Def<Points2d>("NCollection_Array1_gp_Pnt2d").ctor<int, int>().m("SetValue", [](Points2d& s, int i, const gp_Pnt2d& p) { s.SetValue(i, p); });

  Def<GCE2d_MakeSegment>("GC_MakeSegment2d").ctor<gp_Pnt2d&, gp_Pnt2d&>().m("Value", [](const GCE2d_MakeSegment& s) { return H<Geom2d_TrimmedCurve>(s.Value()); });
  Def<GCE2d_MakeArcOfCircle>("GC_MakeArcOfCircle2d").ctor<gp_Pnt2d&, gp_Pnt2d&, gp_Pnt2d&>().ctor<gp_Pnt2d&, gp_Vec2d&, gp_Pnt2d&>().m("Value", [](const GCE2d_MakeArcOfCircle& s) { return H<Geom2d_TrimmedCurve>(s.Value()); });
  Def<GCE2d_MakeArcOfEllipse>("GC_MakeArcOfEllipse2d").ctor<gp_Elips2d&, double, double, bool>().m("Value", [](const GCE2d_MakeArcOfEllipse& s) { return H<Geom2d_TrimmedCurve>(s.Value()); });
  Def<Geom2dAPI_InterCurveCurve>("Geom2dAPI_InterCurveCurve").ctor<>().m("Init", [](Geom2dAPI_InterCurveCurve& s, H<Geom2d_Curve> a, H<Geom2d_Curve> b, double t) { s.Init(a, b, t); }).m("Init", [](Geom2dAPI_InterCurveCurve& s, H<Geom2d_Curve> a, double t) { s.Init(a, t); }).m("NbPoints", [](const Geom2dAPI_InterCurveCurve& s) { return s.NbPoints(); }).m("NbSegments", [](const Geom2dAPI_InterCurveCurve& s) { return s.NbSegments(); }).m("Segment", [](const Geom2dAPI_InterCurveCurve& s, int i) { Curves2d r; s.Segment(i, r.first, r.second); return r; }).m("Point", [](const Geom2dAPI_InterCurveCurve& s, int i) { return s.Point(i); });
  Def<Geom2dAPI_ProjectPointOnCurve>("Geom2dAPI_ProjectPointOnCurve").ctor<gp_Pnt2d&, H<Geom2d_Curve>>().m("LowerDistance", [](const Geom2dAPI_ProjectPointOnCurve& s) { return s.LowerDistance(); }).m("LowerDistanceParameter", [](const Geom2dAPI_ProjectPointOnCurve& s) { return s.LowerDistanceParameter(); });
  Def<Geom2dAPI_PointsToBSpline>("Geom2dAPI_PointsToBSpline").ctor<>().m("Init", [](Geom2dAPI_PointsToBSpline& s, const Points2d& p, int a, int b, GeomAbs_Shape c, double t) { s.Init(p, a, b, c, t); }).m("IsDone", [](const Geom2dAPI_PointsToBSpline& s) { return s.IsDone(); }).m("Curve", [](const Geom2dAPI_PointsToBSpline& s) { return H<Geom2d_BSplineCurve>(s.Curve()); });
  Def<Geom2dAdaptor_Curve>("Geom2dAdaptor_Curve").ctor<H<Geom2d_Curve>>().m("GetType", [](const Geom2dAdaptor_Curve& s) { return s.GetType(); });
  Def<Bnd_Box2d>("Bnd_Box2d").ctor<>().m("GetXMin", [](const Bnd_Box2d& s) { return s.GetXMin(); }).m("GetXMax", [](const Bnd_Box2d& s) { return s.GetXMax(); }).m("GetYMin", [](const Bnd_Box2d& s) { return s.GetYMin(); }).m("GetYMax", [](const Bnd_Box2d& s) { return s.GetYMax(); }).m("IsOut", [](const Bnd_Box2d& s, const Bnd_Box2d& o) { return s.IsOut(o); }).m("IsOut", [](const Bnd_Box2d& s, const gp_Pnt2d& o) { return s.IsOut(o); });
  struct AddCurve2d {}; Def<AddCurve2d>("BndLib_Add2dCurve").s("Add", [](H<Geom2d_Curve> c, double t, Bnd_Box2d& b) { BndLib_Add2dCurve::Add(c, t, b); });
  Def<Bnd_Box>("Bnd_Box").ctor<>().m("CornerMin", [](const Bnd_Box& s) { return s.CornerMin(); }).m("CornerMax", [](const Bnd_Box& s) { return s.CornerMax(); }).m("IsVoid", [](const Bnd_Box& s) { return s.IsVoid(); });
  struct BndLibS {}; Def<BndLibS>("BRepBndLib").s("AddOptimal", [](const TopoDS_Shape& s, Bnd_Box& b, bool t, bool u) { BRepBndLib::AddOptimal(s, b, t, u); });
  struct GeomLibS {}; Def<GeomLibS>("GeomLib").s("To3d", [](const gp_Ax2& a, H<Geom2d_Curve> c) { return H<Geom_Curve>(GeomLib::To3d(a, c)); }).s("GTransform", [](H<Geom2d_Curve> c, const gp_GTrsf2d& t) { return H<Geom2d_Curve>(GeomLib::GTransform(c, t)); });
  struct ToolS {}; Def<ToolS>("BRep_Tool").s("Pnt", [](const TopoDS_Vertex& v) { return gp_Pnt(BRep_Tool::Pnt(v)); }).s("Surface", [](const TopoDS_Face& f) { return H<Geom_Surface>(BRep_Tool::Surface(f)); });
  struct ToolsS {}; Def<ToolsS>("BRepTools").s("OuterWire", [](const TopoDS_Face& f) { return BRepTools::OuterWire(f); }).s("UVBounds", [](const TopoDS_Face& f, double, double, double, double) { std::vector<double> v(4); BRepTools::UVBounds(f, v[0], v[1], v[2], v[3]); return v; });
  struct LibS {}; Def<LibS>("BRepLib").s("BuildCurves3d", [](TopoDS_Shape& s) { return BRepLib::BuildCurves3d(s); });
  struct PropS {}; Def<PropS>("BRepGProp").s("LinearProperties", [](const TopoDS_Shape& s, GProp_GProps& p, bool k, bool t) { BRepGProp::LinearProperties(s, p, k, t); }).s("SurfaceProperties", [](const TopoDS_Shape& s, GProp_GProps& p, double e, bool k) { return BRepGProp::SurfaceProperties(s, p, e, k); }).s("SurfaceProperties", [](const TopoDS_Shape& s, GProp_GProps& p, bool, bool k) { BRepGProp::SurfaceProperties(s, p, 1e-5, k); })
      // The form without an accuracy is 8% low on a twisted gear and reports nothing.
      .s("VolumeProperties", [](const TopoDS_Shape& s, GProp_GProps& p, bool c, bool k, bool) { BRepGProp::VolumeProperties(s, p, 1e-5, c, k); });
  Def<GProp_GProps>("GProp_GProps").ctor<>().m("CentreOfMass", [](const GProp_GProps& s) { return s.CentreOfMass(); }).m("Mass", [](const GProp_GProps& s) { return s.Mass(); });
  Def<BRepGProp_Face>("BRepGProp_Face").ctor<TopoDS_Face&, bool>().m("Normal", [](const BRepGProp_Face& s, double u, double v, gp_Pnt& p, gp_Vec& n) { s.Normal(u, v, p, n); });

  Def<Adaptor3d_Curve>("Adaptor3d_Curve").m("D1", [](const Adaptor3d_Curve& s, double u, gp_Pnt& p, gp_Vec& v) { s.D1(u, p, v); }).m("Value", [](const Adaptor3d_Curve& s, double u) { return s.Value(u); }).m("FirstParameter", [](const Adaptor3d_Curve& s) { return s.FirstParameter(); }).m("LastParameter", [](const Adaptor3d_Curve& s) { return s.LastParameter(); }).m("IsClosed", [](const Adaptor3d_Curve& s) { return s.IsClosed(); }).m("GetType", [](const Adaptor3d_Curve& s) { return s.GetType(); });
  Def<BRepAdaptor_Curve>("BRepAdaptor_Curve").base<Adaptor3d_Curve>().ctor<TopoDS_Edge&>().m("GeomCurve", [](const BRepAdaptor_Curve& s) { return H<Geom_Curve>(s.GeomCurve()); });
  Def<BRepAdaptor_CompCurve>("BRepAdaptor_CompCurve").base<Adaptor3d_Curve>().ctor<TopoDS_Wire&, bool>();
  Def<BRepAdaptor_Surface>("BRepAdaptor_Surface").ctor<TopoDS_Face&>().ctor<TopoDS_Face&, bool>().m("GetType", [](const BRepAdaptor_Surface& s) { return s.GetType(); }).m("D0", [](const BRepAdaptor_Surface& s, double u, double v, gp_Pnt& p) { s.D0(u, v, p); }).m("Cylinder", [](const BRepAdaptor_Surface& s) { return s.Cylinder(); });

  Def<BRepBuilderAPI_MakeShape>("BRepBuilderAPI_MakeShape").working().m("Build", [](BRepBuilderAPI_MakeShape& s) { build(s); }).m("Shape", [](BRepBuilderAPI_MakeShape& s) { return built(s); }).m("IsDone", [](const BRepBuilderAPI_MakeShape& s) { return s.IsDone(); });
#define MK(K) Def<K>(#K).base<BRepBuilderAPI_MakeShape>()
  MK(BRepBuilderAPI_MakeVertex).ctor<gp_Pnt&>().m("Vertex", [](BRepBuilderAPI_MakeVertex& s) { return TopoDS_Vertex(s.Vertex()); });
  MK(BRepBuilderAPI_MakeEdge).ctor<H<Geom_Curve>>().ctor<H<Geom2d_Curve>, H<Geom_Surface>>().ctor<gp_Pnt&, gp_Pnt&>().ctor<gp_Circ&>().ctor<gp_Elips&>().m("Edge", [](BRepBuilderAPI_MakeEdge& s) { return TopoDS_Edge(s.Edge()); });
  MK(BRepBuilderAPI_MakeWire).ctor<>().ctor<TopoDS_Edge&>().m("Add", [](BRepBuilderAPI_MakeWire& s, const TopoDS_Edge& e) { s.Add(e); }).m("Add", [](BRepBuilderAPI_MakeWire& s, const TopoDS_Wire& e) { s.Add(e); }).m("Error", [](const BRepBuilderAPI_MakeWire& s) { return s.Error(); }).m("Wire", [](BRepBuilderAPI_MakeWire& s) { return TopoDS_Wire(s.Wire()); });
  MK(BRepBuilderAPI_MakeFace).ctor<TopoDS_Wire&, bool>().ctor<TopoDS_Face&, TopoDS_Wire&>().ctor<H<Geom_Surface>, TopoDS_Wire&, bool>().m("Add", [](BRepBuilderAPI_MakeFace& s, const TopoDS_Wire& w) { s.Add(w); }).m("Face", [](const BRepBuilderAPI_MakeFace& s) { return TopoDS_Face(s.Face()); });
  MK(BRepBuilderAPI_Transform).ctor<TopoDS_Shape&, gp_Trsf&, bool, bool>();
  Def<BRepBuilderAPI_Sewing>("BRepBuilderAPI_Sewing").working().ctor<double, bool, bool, bool, bool>().m("Add", [](BRepBuilderAPI_Sewing& s, const TopoDS_Shape& v) { s.Add(v); }).m("Perform", [](BRepBuilderAPI_Sewing& s) { s.Perform(); }).m("SewedShape", [](const BRepBuilderAPI_Sewing& s) { return TopoDS_Shape(s.SewedShape()); });
  Def<BRepExtrema_DistShapeShape>("BRepExtrema_DistShapeShape").working().ctor<>().m("LoadS1", [](BRepExtrema_DistShapeShape& s, const TopoDS_Shape& v) { s.LoadS1(v); }).m("LoadS2", [](BRepExtrema_DistShapeShape& s, const TopoDS_Shape& v) { s.LoadS2(v); }).m("Perform", [](BRepExtrema_DistShapeShape& s) { return s.Perform(); }).m("Value", [](const BRepExtrema_DistShapeShape& s) { return s.Value(); });
  MK(BRepFilletAPI_MakeFillet).ctor<TopoDS_Shape&, ChFi3d_FilletShape>().m("Add", [](BRepFilletAPI_MakeFillet& s, double r, const TopoDS_Edge& e) { s.Add(r, e); });
  MK(BRepOffsetAPI_MakeOffsetShape).ctor<>().m("PerformByJoin", [](BRepOffsetAPI_MakeOffsetShape& s, const TopoDS_Shape& f, double o, double t, BRepOffset_Mode m, bool i, bool j, GeomAbs_JoinType k, bool r) { s.PerformByJoin(f, o, t, m, i, j, k, r); });
  MK(BRepOffsetAPI_MakeThickSolid).ctor<>().m("MakeThickSolidByJoin", [](BRepOffsetAPI_MakeThickSolid& s, const TopoDS_Shape& f, const Shapes& l, double o, double t, BRepOffset_Mode m, bool i, bool j, GeomAbs_JoinType k, bool r) { s.MakeThickSolidByJoin(f, l, o, t, m, i, j, k, r); });
  MK(BRepOffsetAPI_MakePipeShell).ctor<TopoDS_Wire&>().m("SetMode", [](BRepOffsetAPI_MakePipeShell& s, bool f) { s.SetMode(f); }).m("SetMode", [](BRepOffsetAPI_MakePipeShell& s, const TopoDS_Wire& w, bool a, BRepFill_TypeOfContact k) { s.SetMode(w, a, k); }).m("SetMode", [](BRepOffsetAPI_MakePipeShell& s, const TopoDS_Shape& w) { return s.SetMode(w); }).m("SetTransitionMode", [](BRepOffsetAPI_MakePipeShell& s, BRepBuilderAPI_TransitionMode m) { s.SetTransitionMode(m); }).m("Add", [](BRepOffsetAPI_MakePipeShell& s, const TopoDS_Shape& p, bool a, bool b) { s.Add(p, a, b); }).m("MakeSolid", [](BRepOffsetAPI_MakePipeShell& s) { return s.MakeSolid(); });
  MK(BRepOffsetAPI_ThruSections).ctor<bool, bool, double>().m("AddWire", [](BRepOffsetAPI_ThruSections& s, const TopoDS_Wire& w) { s.AddWire(w); });
  MK(BRepPrimAPI_MakeBox).ctor<gp_Pnt&, gp_Pnt&>().m("Solid", [](BRepPrimAPI_MakeBox& s) { return TopoDS_Solid(s.Solid()); });
  MK(BRepPrimAPI_MakeCylinder).ctor<gp_Ax2&, double, double>();
  MK(BRepPrimAPI_MakePrism).ctor<TopoDS_Shape&, gp_Vec&, bool, bool>();
  Def<ShapeFix_Solid>("ShapeFix_Solid").working().ctor<>().m("SolidFromShell", [](ShapeFix_Solid& s, const TopoDS_Shell& w) { return TopoDS_Solid(s.SolidFromShell(w)); });
  Def<ShapeFix_Wire>("ShapeFix_Wire").working().ctor<TopoDS_Wire&, TopoDS_Face&, double>().m("FixEdgeCurves", [](ShapeFix_Wire& s) { return s.FixEdgeCurves(); });
  Def<BatchResult>("ReplicadBooleanBatchResult").m("IsDone", [](const BatchResult& r) { return r.done; }).m("HasErrors", [](const BatchResult& r) { return r.errors; }).m("Shape", [](const BatchResult& r) { return TopoDS_Shape(r.shape); }).m("Errors", [](const BatchResult& r) { return "The boolean failed: " + r.message; });
  declareShapes();
  Def<Batch>("ReplicadBooleanBatch")
      .s("Fuse", [](const Shapes& a, bool, int g, bool s, double ang, double f) { Shapes x, y; split(a, x, y);
        // A plain fuse refuses shapes of mixed dimensions; the general one accepts them.
        auto r = batch<BRepAlgoAPI_Fuse>(x, y, g, s, ang, f); if (!r.errors) return r;
        Kept<BRepAlgoAPI_BuilderAlgo> op; op.SetArguments(a); op.SetGlue(static_cast<BOPAlgo_GlueEnum>(g)); op.SetFuzzyValue(f); op.SetRunParallel(true); op.SetNonDestructive(true);
        watched([&](const Message_ProgressRange& r) { op.Build(r); });
        if (s && op.IsDone()) op.SimplifyResult(true, true, ang);
        BatchResult q; q.done = op.IsDone(); q.errors = op.HasErrors(); if (q.done) q.shape = op.Shape(); return q; })
      .s("Common", [](const Shapes& a, bool, int g, bool s, double ang, double f) { Shapes x, y; split(a, x, y); return batch<BRepAlgoAPI_Common>(x, y, g, s, ang, f); })
      .s("Cut", [](const Shapes& a, const Shapes& t, bool, int g, bool s, double ang, double f) { return batch<BRepAlgoAPI_Cut>(a, t, g, s, ang, f); });
}

// ---- wiring the tables into a context
static Slot* slotOf(JSObjectRef f) { return static_cast<Slot*>(JSObjectGetPrivate(f)); }
static Val onCall(Ctx c, JSObjectRef f, JSObjectRef self, size_t n, const Val* v, Val* ex) {
  Slot* s = slotOf(f); Box* b = s->isMethod ? boxOf(c, self) : nullptr;
  if (s->isMethod && !(b && b->state && b->state->type->is(s->owner))) { *ex = error(c, s->label + ": the object was deleted"); return JSValueMakeUndefined(c); }
  return dispatch(c, *s, b, n, v, ex);
}
static JSObjectRef onNew(Ctx c, JSObjectRef f, size_t n, const Val* v, Val* ex) {
  Val r = dispatch(c, *slotOf(f), nullptr, n, v, ex);
  return JSValueIsObject(c, r) ? const_cast<JSObjectRef>(r) : JSObjectMake(c, nullptr, nullptr);
}
static void onFinalize(JSObjectRef o) { delete static_cast<Box*>(JSObjectGetPrivate(o)); }
static Val onDelete(Ctx c, JSObjectRef, JSObjectRef self, size_t, const Val*, Val*) { if (Box* b = boxOf(c, self)) b->state.reset(); return JSValueMakeUndefined(c); }
static Val onClone(Ctx c, JSObjectRef, JSObjectRef self, size_t, const Val*, Val* ex) {
  Box* b = boxOf(c, self); if (!b || !b->state) { *ex = error(c, "This object cannot be cloned"); return JSValueMakeUndefined(c); }
  return give(c, b->type, b->state);
}
static Val onDeleted(Ctx c, JSObjectRef, JSObjectRef self, size_t, const Val*, Val*) { Box* b = boxOf(c, self); return JSValueMakeBoolean(c, b && !b->state); }

JSObjectRef js::install(JSGlobalContextRef c, Runtime& r) {
  static JSClassRef fn = [] {
    JSClassDefinition d = kJSClassDefinitionEmpty; d.className = "Native"; d.finalize = onFinalize; instanceClass() = JSClassCreate(&d);
    JSClassDefinition f = kJSClassDefinitionEmpty; f.className = "NativeFunction"; f.callAsFunction = onCall; f.callAsConstructor = onNew; return JSClassCreate(&f);
  }();
  // The tables never change, so each function keeps one entry for the life of the program.
  static std::map<const void*, Slot> slots;
  auto slot = [&](const std::string& label, Class* k, std::vector<Overload>& v, bool method) { return &slots.try_emplace(&v, Slot{label, k, &v, method}).first->second; };
  auto set = [&](JSObjectRef o, const std::string& k, Val v) { JSObjectSetProperty(c, o, Str(k), v, 0, nullptr); };
  Val shared[] = {JSObjectMakeFunctionWithCallback(c, Str("delete"), onDelete), JSObjectMakeFunctionWithCallback(c, Str("clone"), onClone), JSObjectMakeFunctionWithCallback(c, Str("isDeleted"), onDeleted)};
  JSObjectRef oc = JSObjectMake(c, nullptr, nullptr);
  r.protos.clear();
  for (Class* k : registry()) {
    JSObjectRef p = JSObjectMake(c, nullptr, nullptr);
    JSValueProtect(c, p);
    r.protos.push_back(p);
    set(p, "delete", shared[0]); set(p, "clone", shared[1]); set(p, "isDeleted", shared[2]);
  }
  for (Class* k : registry()) {
    JSObjectRef p = r.protos[k->id];
    if (k->base) JSObjectSetPrototype(c, p, r.protos[k->base->id]);
    for (auto& [n, v] : k->methods) set(p, n, JSObjectMake(c, fn, slot(k->name + "#" + n, k, v, true)));
    JSObjectRef ctor = JSObjectMake(c, fn, slot("new " + k->name, k, k->ctors, false));
    for (auto& [n, v] : k->statics) set(ctor, n, JSObjectMake(c, fn, slot(k->name + "." + n, k, v, false)));
    set(oc, k->name, ctor);
  }
  return oc;
}

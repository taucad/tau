// The rest of the tables: solids, features and curve conversions.
#include "occt.hpp"
#include "simplify.hpp"
#include <Adaptor2d_Curve2d.hxx>
#include <Adaptor3d_Curve.hxx>
#include <BRepAdaptor_Curve2d.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeShell.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepFeat_MakeDPrism.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <BRepGProp.hxx>
#include <BRepOffsetAPI_DraftAngle.hxx>
#include <BRepOffsetAPI_MakeFilling.hxx>
#include <BRepOffsetAPI_MakeOffset.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepPrimAPI_MakeHalfSpace.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepPrimAPI_MakeSphere.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <Bnd_Box.hxx>
#include <Bnd_Box2d.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <GCE2d_MakeCircle.hxx>
#include <GCE2d_MakeEllipse.hxx>
#include <GProp_GProps.hxx>
#include <Geom2dAPI_ExtremaCurveCurve.hxx>
#include <Geom2dAdaptor_Curve.hxx>
#include <Geom2dConvert_ApproxCurve.hxx>
#include <Geom2dConvert_BSplineCurveToBezierCurve.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <Geom2d_BezierCurve.hxx>
#include <Geom2d_Circle.hxx>
#include <Geom2d_Ellipse.hxx>
#include <Geom2d_OffsetCurve.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GeomAPI_PointsToBSpline.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <GeomConvert.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_BezierCurve.hxx>
#include <Geom_Circle.hxx>
#include <Geom_SphericalSurface.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <HLRAlgo_Projector.hxx>
#include <HLRBRep_Algo.hxx>
#include <HLRBRep_HLRToShape.hxx>
#include <Law_Linear.hxx>
#include <Law_S.hxx>
#include <ShapeFix_Face.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <gp_Ax22d.hxx>
#include <gp_GTrsf.hxx>
#include <gp_Sphere.hxx>

// A call that only reads, takes nothing and keeps its name.
#define READ(T, M) .m(#M, [](const T& s) { return s.M(); })
#define MAKE(K) Def<K>(#K).base<BRepBuilderAPI_MakeShape>()

template <class Op> static void prepare(Op& s) { s.SetRunParallel(true); s.SetNonDestructive(true); }
template <class Op> static void declareBoolean(const char* name) {
  Def<Op>(name).template base<BRepBuilderAPI_MakeShape>().template ctor<>()
      .m("SetArguments", [](Op& s, const Shapes& v) { s.SetArguments(v); }).m("SetTools", [](Op& s, const Shapes& v) { s.SetTools(v); })
      .m("SetNonDestructive", [](Op&, bool) {}).m("SetGlue", [](Op& s, int g) { s.SetGlue(static_cast<BOPAlgo_GlueEnum>(g)); })
      .m("Build", [](Op& s) { prepare(s); build(s); }).m("HasErrors", [](const Op& s) { return s.HasErrors(); })
      .m("SimplifyResult", [](Op& s, bool e, bool f, double a) { s.SimplifyResult(e, f, a); })
      .m("Modified", [](Op& s, const TopoDS_Shape& v) { return Shapes(s.Modified(v)); }).m("IsDeleted", [](Op& s, const TopoDS_Shape& v) { return s.IsDeleted(v); });
}

struct ToBezier : Geom2dConvert_BSplineCurveToBezierCurve { using Geom2dConvert_BSplineCurveToBezierCurve::Geom2dConvert_BSplineCurveToBezierCurve; };

static void declareCurves() {
  Def<gp_Ax1>() READ(gp_Ax1, Location) READ(gp_Ax1, Direction);
  Def<gp_Ax2>() READ(gp_Ax2, Location) READ(gp_Ax2, Direction) READ(gp_Ax2, XDirection) READ(gp_Ax2, YDirection)
      .m("SetLocation", [](gp_Ax2& s, const gp_Pnt& p) { s.SetLocation(p); }).m("SetDirection", [](gp_Ax2& s, const gp_Dir& d) { s.SetDirection(d); })
      .m("SetXDirection", [](gp_Ax2& s, const gp_Dir& d) { s.SetXDirection(d); }).m("SetYDirection", [](gp_Ax2& s, const gp_Dir& d) { s.SetYDirection(d); });
  Def<gp_Ax3>() READ(gp_Ax3, Location) READ(gp_Ax3, Direction) READ(gp_Ax3, XDirection) READ(gp_Ax3, YDirection);
  Def<gp_Dir2d>() READ(gp_Dir2d, X) READ(gp_Dir2d, Y).m("Angle", [](const gp_Dir2d& s, const gp_Dir2d& o) { return s.Angle(o); });
  Def<gp_Ax2d>() READ(gp_Ax2d, Location) READ(gp_Ax2d, Direction);
  Def<gp_Ax22d>("gp_Ax22d").ctor<gp_Pnt2d&, gp_Dir2d&, gp_Dir2d&>();
  Def<gp_Circ2d>().ctor<gp_Ax22d&, double>() READ(gp_Circ2d, Radius) READ(gp_Circ2d, Location) READ(gp_Circ2d, IsDirect) READ(gp_Circ2d, Axis) READ(gp_Circ2d, XAxis);
  Def<gp_Elips2d>().ctor<gp_Ax22d&, double, double>() READ(gp_Elips2d, MajorRadius) READ(gp_Elips2d, MinorRadius) READ(gp_Elips2d, Location) READ(gp_Elips2d, IsDirect) READ(gp_Elips2d, Axis) READ(gp_Elips2d, XAxis);
  Def<gp_Circ>() READ(gp_Circ, Radius) READ(gp_Circ, Location) READ(gp_Circ, Position);
  Def<gp_Elips>() READ(gp_Elips, MajorRadius) READ(gp_Elips, MinorRadius) READ(gp_Elips, Position);
  Def<gp_Trsf>() READ(gp_Trsf, Inverted).m("SetMirror", [](gp_Trsf& s, const gp_Ax1& a) { s.SetMirror(a); });
  Def<gp_XYZ>().ctor<double, double, double>();
  Def<gp_GTrsf>("gp_GTrsf").ctor<>().m("SetAffinity", [](gp_GTrsf& s, const gp_Ax1& a, double k) { s.SetAffinity(a, k); }).m("Multiply", [](gp_GTrsf& s, const gp_GTrsf& o) { s.Multiply(o); }).m("Transforms", [](const gp_GTrsf& s, gp_XYZ& p) { s.Transforms(p); });

  Def<Numbers>("NCollection_Array1_double") READ(Numbers, Lower) READ(Numbers, Upper).m("Value", [](const Numbers& s, int i) { return s.Value(i); });
  Def<Counts>("NCollection_Array1_int") READ(Counts, Lower) READ(Counts, Upper).m("Value", [](const Counts& s, int i) { return s.Value(i); });
  Def<Points2d>() READ(Points2d, Lower) READ(Points2d, Upper).m("Value", [](const Points2d& s, int i) { return s.Value(i); });
  Def<Points>("NCollection_Array1_gp_Pnt").ctor<int, int>() READ(Points, Lower) READ(Points, Upper).m("Value", [](const Points& s, int i) { return s.Value(i); }).m("SetValue", [](Points& s, int i, const gp_Pnt& p) { s.SetValue(i, p); });

#define SPLINE(T) READ(T, Degree) READ(T, IsRational) READ(T, NbPoles) READ(T, Poles).m("Pole", [](const T& s, int i) { return s.Pole(i); }).m("Weights", [](const T& s) { return Numbers(*s.Weights()); })
#define KNOTS(T) READ(T, Knots) READ(T, Multiplicities) READ(T, IsPeriodic)
  Def<Geom2d_BezierCurve>().ctor<Points2d&, Numbers&>() SPLINE(Geom2d_BezierCurve);
  Def<Geom2d_BSplineCurve>().ctor<Points2d&, Numbers&, Counts&, int, bool>().ctor<Points2d&, Numbers&, Numbers&, Counts&, int, bool>() SPLINE(Geom2d_BSplineCurve) KNOTS(Geom2d_BSplineCurve);
  Def<Geom_BezierCurve>().ctor<Points&>() SPLINE(Geom_BezierCurve);
  Def<Geom_BSplineCurve>() SPLINE(Geom_BSplineCurve) KNOTS(Geom_BSplineCurve);
  Def<Geom2d_TrimmedCurve>().m("SetTrim", [](Geom2d_TrimmedCurve& s, double a, double b, bool same, bool adjust) { s.SetTrim(a, b, same, adjust); });
  Def<Geom2d_OffsetCurve>("Geom2d_OffsetCurve").base<Geom2d_Curve>().ctor<H<Geom2d_Curve>, double, bool>();
  Def<Geom2d_Curve>().m("Mirrored", [](const Geom2d_Curve& s, const gp_Ax2d& a) { return H<Geom2d_Curve>::DownCast(s.Mirrored(a)); });

  Def<Adaptor2d_Curve2d>("Adaptor2d_Curve2d") READ(Adaptor2d_Curve2d, FirstParameter) READ(Adaptor2d_Curve2d, LastParameter) READ(Adaptor2d_Curve2d, GetType) READ(Adaptor2d_Curve2d, Circle) READ(Adaptor2d_Curve2d, Ellipse) READ(Adaptor2d_Curve2d, Bezier) READ(Adaptor2d_Curve2d, BSpline) READ(Adaptor2d_Curve2d, ShallowCopy);
  Def<Geom2dAdaptor_Curve>().base<Adaptor2d_Curve2d>() READ(Geom2dAdaptor_Curve, Curve);
  Def<BRepAdaptor_Curve2d>("BRepAdaptor_Curve2d").base<Geom2dAdaptor_Curve>().ctor<TopoDS_Edge&, TopoDS_Face&>();
  Def<Adaptor3d_Curve>() READ(Adaptor3d_Curve, IsPeriodic) READ(Adaptor3d_Curve, Period) READ(Adaptor3d_Curve, Circle) READ(Adaptor3d_Curve, Ellipse) READ(Adaptor3d_Curve, Bezier) READ(Adaptor3d_Curve, BSpline);

  Def<GC_MakeArcOfCircle>("GC_MakeArcOfCircle").ctor<gp_Pnt&, gp_Pnt&, gp_Pnt&>().ctor<gp_Pnt&, gp_Vec&, gp_Pnt&>().m("Value", [](const GC_MakeArcOfCircle& s) { return H<Geom_TrimmedCurve>(s.Value()); });
  Def<GCE2d_MakeCircle>("GC_MakeCircle2d").ctor<gp_Pnt2d&, double, bool>().m("Value", [](const GCE2d_MakeCircle& s) { return H<Geom2d_Circle>(s.Value()); });
  Def<GCE2d_MakeEllipse>("GC_MakeEllipse2d").ctor<gp_Elips2d&>().m("Value", [](const GCE2d_MakeEllipse& s) { return H<Geom2d_Ellipse>(s.Value()); });
  Def<Geom2dAPI_ExtremaCurveCurve>("Geom2dAPI_ExtremaCurveCurve").ctor<H<Geom2d_Curve>, H<Geom2d_Curve>, double, double, double, double>() READ(Geom2dAPI_ExtremaCurveCurve, LowerDistance) READ(Geom2dAPI_ExtremaCurveCurve, NbExtrema);
  Def<Geom2dConvert_ApproxCurve>("Geom2dConvert_ApproxCurve").ctor<H<Adaptor2d_Curve2d>, double, GeomAbs_Shape, int, int>() READ(Geom2dConvert_ApproxCurve, Curve) READ(Geom2dConvert_ApproxCurve, IsDone);
  Def<ToBezier>("Geom2dConvert_BSplineCurveToBezierCurve").ctor<H<Geom2d_BSplineCurve>, double, double, double>() READ(ToBezier, NbArcs).m("Arc", [](ToBezier& s, int i) { return s.Arc(i); });
  Def<GeomAPI_PointsToBSpline>("GeomAPI_PointsToBSpline").ctor<>().m("Init", [](GeomAPI_PointsToBSpline& s, const Points& p, int a, int b, GeomAbs_Shape c, double t) { s.Init(p, a, b, c, t); })
      .m("Init", [](GeomAPI_PointsToBSpline& s, const Points& p, double u, double v, double w, int d, GeomAbs_Shape c, double t) { s.Init(p, u, v, w, d, c, t); }) READ(GeomAPI_PointsToBSpline, IsDone) READ(GeomAPI_PointsToBSpline, Curve);
}

static void declareSurfaces() {
  classOf<Geom_Surface>().copy = [](void* p) { return hold(static_cast<Geom_Surface*>(p)->Copy().get()); };
  Def<gp_Sphere>("gp_Sphere").ctor<>().m("SetRadius", [](gp_Sphere& s, double r) { s.SetRadius(r); });
  Def<Geom_SphericalSurface>("Geom_SphericalSurface").base<Geom_Surface>().ctor<gp_Sphere&>();
  Def<Geom_BSplineSurface>("Geom_BSplineSurface").base<Geom_Surface>() READ(Geom_BSplineSurface, NbUPoles) READ(Geom_BSplineSurface, NbVPoles)
      .m("Pole", [](const Geom_BSplineSurface& s, int u, int v) { return s.Pole(u, v); }).m("SetPole", [](Geom_BSplineSurface& s, int u, int v, const gp_Pnt& p) { s.SetPole(u, v, p); });
  struct Convert {}; Def<Convert>("GeomConvert").s("CurveToBSplineCurve", [](H<Geom_Curve> c) { return GeomConvert::CurveToBSplineCurve(c); }).s("SurfaceToBSplineSurface", [](H<Geom_Surface> v) { return GeomConvert::SurfaceToBSplineSurface(v); });
  Def<GeomAPI_ProjectPointOnSurf>("GeomAPI_ProjectPointOnSurf").ctor<gp_Pnt&, H<Geom_Surface>, Extrema_ExtAlgo>()
      .m("LowerDistanceParameters", [](const GeomAPI_ProjectPointOnSurf& s, double, double) { Uv r; s.LowerDistanceParameters(r.u, r.v); return r; });
}

void declareShapes() {
  declareCurves();
  declareSurfaces();
  Def<TopoDS_Shape>().m("IsEqual", [](const TopoDS_Shape& s, const TopoDS_Shape& o) { return s.IsEqual(o); });
  Def<Shapes>() READ(Shapes, Size) READ(Shapes, IsEmpty).m("First", [](const Shapes& s) { return TopoDS_Shape(s.First()); });
  Def<TopoDS_Compound>().grows().ctor<>();
  Def<Bnd_Box>().m("Add", [](Bnd_Box& s, const Bnd_Box& o) { s.Add(o); }).m("IsOut", [](const Bnd_Box& s, const Bnd_Box& o) { return s.IsOut(o); }).m("IsOut", [](const Bnd_Box& s, const gp_Pnt& p) { return s.IsOut(p); });
  Def<Bnd_Box2d>().m("Add", [](Bnd_Box2d& s, const Bnd_Box2d& o) { s.Add(o); });
  struct Limits {}; Def<Limits>("Precision").s("Confusion", [] { return Precision::Confusion(); });
  // `Add` writes inside the compound, which its name must show.
  Def<BRep_Builder>("TopoDS_Builder").ctor<>().m("MakeCompound", [](const BRep_Builder& s, TopoDS_Compound& c) { s.MakeCompound(c); }).m("Add", [](const BRep_Builder& s, TopoDS_Compound& c, const TopoDS_Shape& v) { s.Add(c, v); });
  Def<BRepBuilderAPI_MakeFace>().ctor<gp_Pln&>().ctor<TopoDS_Face&>().ctor<TopoDS_Wire&>();
  Def<BRepBuilderAPI_MakeEdge>().ctor<H<Geom_Curve>, double, double>();

  MAKE(BRepPrimAPI_MakeSphere).ctor<double>();
  MAKE(BRepPrimAPI_MakeRevol).ctor<TopoDS_Shape&, gp_Ax1&, double, bool>();
  Def<BRepPrimAPI_MakePrism>().m("FirstShape", [](BRepPrimAPI_MakePrism& s) { return s.FirstShape(); }).m("LastShape", [](BRepPrimAPI_MakePrism& s) { return s.LastShape(); });
  MAKE(BRepPrimAPI_MakeHalfSpace).ctor<TopoDS_Face&, gp_Pnt&>().m("Solid", [](const BRepPrimAPI_MakeHalfSpace& s) { return TopoDS_Solid(s.Solid()); });
  MAKE(BRepBuilderAPI_MakeShell).ctor<H<Geom_Surface>, bool>().m("Shell", [](const BRepBuilderAPI_MakeShell& s) { return TopoDS_Shell(s.Shell()); });
  MAKE(BRepBuilderAPI_MakeSolid).ctor<>().m("Add", [](BRepBuilderAPI_MakeSolid& s, const TopoDS_Shell& v) { s.Add(v); }).m("Solid", [](BRepBuilderAPI_MakeSolid& s) { return TopoDS_Solid(s.Solid()); });
  MAKE(BRepFilletAPI_MakeChamfer).ctor<TopoDS_Shape&>().m("Add", [](BRepFilletAPI_MakeChamfer& s, double d, const TopoDS_Edge& e) { s.Add(d, e); }).m("Add", [](BRepFilletAPI_MakeChamfer& s, double a, double b, const TopoDS_Edge& e, const TopoDS_Face& f) { s.Add(a, b, e, f); }).m("AddDA", [](BRepFilletAPI_MakeChamfer& s, double d, double a, const TopoDS_Edge& e, const TopoDS_Face& f) { s.AddDA(d, a, e, f); });
  MAKE(BRepOffsetAPI_MakeOffset).ctor<TopoDS_Face&, GeomAbs_JoinType, bool>().ctor<TopoDS_Wire&, GeomAbs_JoinType, bool>().m("Perform", [](BRepOffsetAPI_MakeOffset& s, double o, double a) { s.Perform(o, a); });
  MAKE(BRepOffsetAPI_DraftAngle).ctor<TopoDS_Shape&>().m("Add", [](BRepOffsetAPI_DraftAngle& s, const TopoDS_Face& f, const gp_Dir& d, double a, const gp_Pln& p, bool k) { s.Add(f, d, a, p, k); }).m("ModifiedShape", [](const BRepOffsetAPI_DraftAngle& s, const TopoDS_Shape& v) { return s.ModifiedShape(v); });
  MAKE(BRepOffsetAPI_MakeFilling).ctor<int, int, int, bool, double, double, double, double, int, int>().m("Add", [](BRepOffsetAPI_MakeFilling& s, const TopoDS_Edge& e, GeomAbs_Shape c, bool b) { return s.Add(e, c, b); }).m("Add", [](BRepOffsetAPI_MakeFilling& s, const gp_Pnt& p) { return s.Add(p); });
  MAKE(BRepFeat_MakeDPrism).ctor<TopoDS_Shape&, TopoDS_Face&, TopoDS_Face&, double, int, bool>().m("Perform", [](BRepFeat_MakeDPrism& s, double h) { s.Perform(h); }).m("PerformThruAll", [](BRepFeat_MakeDPrism& s) { s.PerformThruAll(); });
  declareBoolean<Kept<BRepAlgoAPI_Fuse>>("BRepAlgoAPI_Fuse");
  declareBoolean<Kept<BRepAlgoAPI_Cut>>("BRepAlgoAPI_Cut");
  declareBoolean<Kept<BRepAlgoAPI_Common>>("BRepAlgoAPI_Common");
  declareBoolean<Kept<BRepAlgoAPI_Splitter>>("BRepAlgoAPI_Splitter");
  Def<Kept<BRepAlgoAPI_Cut>>().ctor<TopoDS_Shape&, TopoDS_Shape&>();

  Def<BRepOffsetAPI_ThruSections>().m("AddVertex", [](BRepOffsetAPI_ThruSections& s, const TopoDS_Vertex& v) { s.AddVertex(v); });
  Def<Law_Function>("Law_Function").m("Trim", [](const Law_Function& s, double a, double b, double t) { return s.Trim(a, b, t); });
  Def<Law_S>("Law_S").base<Law_Function>().ctor<>().m("Set", [](Law_S& s, double a, double u, double b, double v) { s.Set(a, u, b, v); });
  Def<Law_Linear>("Law_Linear").base<Law_Function>().ctor<>().m("Set", [](Law_Linear& s, double a, double u, double b, double v) { s.Set(a, u, b, v); });
  Def<BRepOffsetAPI_MakePipeShell>().m("SetLaw", [](BRepOffsetAPI_MakePipeShell& s, const TopoDS_Wire& w, H<Law_Function> l, bool c, bool k) { s.SetLaw(w, l, c, k); })
      .m("FirstShape", [](BRepOffsetAPI_MakePipeShell& s) { return s.FirstShape(); }).m("LastShape", [](BRepOffsetAPI_MakePipeShell& s) { return s.LastShape(); });

  Def<ShapeFix_Face>("ShapeFix_Face").working().ctor<TopoDS_Face&>().m("FixOrientation", [](ShapeFix_Face& s) { return s.FixOrientation(); }).m("Face", [](const ShapeFix_Face& s) { return TopoDS_Face(s.Face()); });
  struct Unify : ShapeUpgrade_UnifySameDomain { Unify(const TopoDS_Shape& s, bool e, bool f, bool c) : ShapeUpgrade_UnifySameDomain(apart(s, nullptr), e, f, c) {} };
  Def<Unify>("ShapeUpgrade_UnifySameDomain").working().ctor<TopoDS_Shape&, bool, bool, bool>().m("Build", [](Unify& s) { s.Build(); }).m("Shape", [](const Unify& s) { return TopoDS_Shape(s.Shape()); });
  Def<BRepCheck_Analyzer>("BRepCheck_Analyzer").working().ctor<TopoDS_Shape&, bool>().m("IsValid", [](const BRepCheck_Analyzer& s) { return s.IsValid(); });

  Def<HLRAlgo_Projector>("HLRAlgo_Projector").ctor<gp_Ax2&>();
  Def<HLRBRep_Algo>("HLRBRep_Algo").working().ctor<>().m("Add", [](HLRBRep_Algo& s, const TopoDS_Shape& v, int n) { s.Add(v, n); }).m("Projector", [](HLRBRep_Algo& s, const HLRAlgo_Projector& p) { s.Projector(p); }).m("Update", [](HLRBRep_Algo& s) { s.Update(); }).m("Hide", [](HLRBRep_Algo& s) { s.Hide(); });
#define LINES(M) .m(#M, [](HLRBRep_HLRToShape& s) { return s.M(); })
  Def<HLRBRep_HLRToShape>("HLRBRep_HLRToShape").working().ctor<H<HLRBRep_Algo>>() LINES(VCompound) LINES(Rg1LineVCompound) LINES(OutLineVCompound) LINES(HCompound) LINES(Rg1LineHCompound) LINES(OutLineHCompound);
}

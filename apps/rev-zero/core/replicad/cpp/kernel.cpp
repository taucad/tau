// Runs a model and gives its shapes to Rust.
#include "kernel.h"
#include "bind.hpp"
#include "gaps.hpp"
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_BuilderAlgo.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <BRepBndLib.hxx>
#include <Bnd_Box.hxx>
#include <GeomConvert.hxx>
#include <GeomConvert_BSplineCurveToBezierCurve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BezierCurve.hxx>
#include <Geom_Conic.hxx>
#include <Geom_Line.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <Interface_Static.hxx>
#include <Message.hxx>
#include <Message_Messenger.hxx>
#include <Message_ProgressIndicator.hxx>
#include <OSD_Parallel.hxx>
#include <OSD_ThreadPool.hxx>
#include <Poly_PolygonOnTriangulation.hxx>
#include <Poly_Triangulation.hxx>
#include <STEPControl_Controller.hxx>
#include <STEPControl_Writer.hxx>
#include <Precision.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS_Iterator.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <gp_Cone.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Pln.hxx>
#include <gp_Sphere.hxx>
#include <gp_Torus.hxx>
#include <algorithm>
#include <cmath>
#include <mutex>
#include <sstream>
#include <thread>

using namespace js;

// Checks between looks at the clock: one check is one turn of a loop or one call.
static constexpr double checksEach = 10'000;
// Looks before a script is refused. Counted, not timed, so every device refuses the same scripts.
static constexpr int mostLooks = 20'000;

struct RzEngine {
  Runtime runtime;
  JSContextGroupRef group = JSContextGroupCreate();
  JSStringRef library;
  RzSolids solids;
  std::atomic<size_t> most = size_t(256) << 20;
  std::atomic<bool> forgets = false;  // everything, as soon as nobody is in here
};
struct RzShape { Ref<State> state; };
struct Piece { RzShape shape; gp_Trsf move; };
struct RzPlan {
  struct Part { RzShape shape; double color[4]; bool painted; double finish[2]; bool finished; std::string title, material, made; double density; Piece whole; std::vector<Piece> pieces; };
  RzError error = RzFine; std::string message, trace, flat;
  std::vector<Part> parts; std::vector<std::string> echoes;
  int looks = 0;
  RzSolids solids{};
};
struct RzMesh { RzError error = RzFine; std::string message; std::vector<double> points; std::vector<uint32_t> triangles, faces; std::vector<RzSurface> surfaces; std::vector<RzSide> sides; std::vector<double> controls; };
struct RzCorners { RzError error = RzFine; std::string message; Corners found; };
struct RzGaps { RzError error = RzFine; std::string message; std::vector<double> found; };

struct RzFile { RzError error = RzFine; std::string message, text; };

static RzText view(const std::string& s) { return {s.data(), s.size()}; }
static std::string copy(RzText t) { return std::string(t.at, t.length); }
// The bindings are shared by every engine, so one call runs at a time. A call can also never end: then its engine is left
// behind with the lock it holds (`rz_leave`), and everybody else goes on with another lock.
struct Door {
  using Lock = std::recursive_timed_mutex;
  std::mutex small;  // for what is below, and never held while OpenCascade works
  std::shared_ptr<Lock> lock = std::make_shared<Lock>();
  std::vector<std::function<void()>> waiting;  // what was let go of while somebody was in there

  static Door& one() { static Door& door = *new Door; return door; }  // it outlives every thread
  std::shared_ptr<Lock> now() { std::lock_guard<std::mutex> l(small); return lock; }
  // Null when it was told to stop before its turn came.
  std::shared_ptr<Lock> enter(RzStop stop) {
    for (;;) {
      auto mine = now();
      if (mine->try_lock_for(std::chrono::milliseconds(50))) { if (mine == now()) { empty(); return mine; } mine->unlock(); }
      else if (stop.asked && stop.asked(stop.who)) return nullptr;
    }
  }
  // Never waits, or whoever lets go of a shape would wait for the work of somebody else.
  void soon(std::function<void()> what) {
    if (auto mine = now(); mine->try_lock()) { empty(); what(); mine->unlock(); return; }
    std::lock_guard<std::mutex> l(small); waiting.push_back(std::move(what));
  }
  void leave() {
    std::lock_guard<std::mutex> l(small); lock = std::make_shared<Lock>();
    new auto(std::move(waiting)); waiting.clear();  // it can share something with the thread that is left
  }
 private:
  void empty() { std::vector<std::function<void()>> all; { std::lock_guard<std::mutex> l(small); all.swap(waiting); } for (auto& what : all) what(); }
};
struct Turn {
  std::shared_ptr<Door::Lock> held;
  RzEngine* engine;
  Turn(RzEngine* e, RzStop stop) : held(Door::one().enter(stop)), engine(e) {
    if (!held) throw Stopped();
    static bool once = (declare(), true); (void)once;
    // An app that is closed takes the pool apart and waits for its threads. One that never ends would keep it open.
    static auto& kept = *new opencascade::handle<OSD_ThreadPool>(OSD_ThreadPool::DefaultPool()); (void)kept;
    runtime() = &e->runtime; e->runtime.asked = stop.asked; e->runtime.who = stop.who; leftBehind = &e->runtime.left; mine() = this;
  }
  ~Turn() { mine() = nullptr; leftBehind = nullptr; engine->runtime.asked = nullptr; runtime() = nullptr; held->unlock(); }
  static Turn*& mine() { static thread_local Turn* t = nullptr; return t; }
};

// While another kernel works, nothing here is in use, and its step can take long. Without this every other model would wait
// for it. The turn that this one interrupts goes on as it was.
struct Aside {
  Turn* turn = Turn::mine(); Runtime* own = runtime(); RzStop stop{own->asked, own->who};
  Aside() { runtime() = nullptr; leftBehind = nullptr; turn->held->unlock(); }
  ~Aside() { turn->held = Door::one().enter({}); runtime() = own; own->asked = stop.asked; own->who = stop.who; leftBehind = &own->left; Turn::mine() = turn; }
};

static JSObjectRef object(Ctx c, Val v) { return JSValueIsObject(c, v) ? const_cast<JSObjectRef>(v) : nullptr; }
static Val get(Ctx c, JSObjectRef o, const char* k) { return JSObjectGetProperty(c, o, Str(k), nullptr); }
static RzPlan* planOf(JSObjectRef f) { return static_cast<RzPlan*>(JSObjectGetPrivate(f)); }
static Val onEcho(Ctx c, JSObjectRef f, JSObjectRef, size_t n, const Val* v, Val*) {
  std::string line; for (size_t i = 0; i < n; i++) line += (i ? " " : "") + text(c, v[i]);
  auto& echoes = planOf(f)->echoes; if (echoes.size() < 200) echoes.push_back(line.substr(0, 2'000));
  return JSValueMakeUndefined(c);
}
static Val onSpend(Ctx c, JSObjectRef f, JSObjectRef, size_t, const Val*, Val* ex) {
  RzPlan* p = planOf(f);
  bool stop = runtime()->stop();
  if (stop || p->looks >= mostLooks) {
    // The counter stays at zero, so a script that catches this meets it again at once.
    p->error = stop ? RzStopped : RzFailed; p->message = "The model runs for too long";
    JSObjectSetProperty(c, JSContextGetGlobalObject(c), Str("__fuel"), JSValueMakeNumber(c, 0), 0, nullptr);
    *ex = error(c, p->message);
  } else {
    p->looks++;
    JSObjectSetProperty(c, JSContextGetGlobalObject(c), Str("__fuel"), JSValueMakeNumber(c, checksEach), 0, nullptr);
  }
  return JSValueMakeUndefined(c);
}

// One step of another kernel than OpenCascade. Its steps cannot stop halfway, so each looks first.
static Val onSolid(Ctx c, JSObjectRef f, JSObjectRef, size_t n, const Val* v, Val* ex) {
  RzPlan* p = planOf(f); std::string asked = n ? text(c, v[0]) : "", answer;
  if (runtime()->stop()) { p->error = RzStopped; p->message = "Stopped"; *ex = error(c, p->message); return JSValueMakeUndefined(c); }
  { Aside aside; p->solids.ask(p->solids.who, {asked.data(), asked.size()}, &answer, [](void* to, RzText given) { *static_cast<std::string*>(to) = copy(given); }); }
  return string(c, answer);
}

// ---- copies
// Moving a shape in OpenCascade makes another place for the same topology (`TShape`), and only a mirror makes new
// geometry. So the steps behind a shape are followed back to where its topology was made. All copies end up there, and
// the triangles of that one serve for them all.
static const TopoDS_Shape* shapeIn(const Ref<State>& s) {
  return s && s->value && s->type->is(&classOf<TopoDS_Shape>()) ? static_cast<TopoDS_Shape*>(cast(s->value.get(), s->type, &classOf<TopoDS_Shape>())) : nullptr;
}
size_t js::bulk(const std::vector<Ref<State>>& made) {
  TopTools_IndexedMapOfShape all;
  for (auto& s : made) {
    const TopoDS_Shape* shape = shapeIn(s);
    if (!shape && s->value && s->type == &classOf<BatchResult>()) shape = &static_cast<BatchResult*>(s->value.get())->shape;
    if (shape && !shape->IsNull()) TopExp::MapShapes(*shape, all);
  }
  return static_cast<size_t>(all.Extent()) * 140;
}
static bool isSame(const TopoDS_Shape& a, const TopoDS_Shape& b) { return a.IsPartner(b) && a.Orientation() == b.Orientation(); }
// One step back from `at.shape`, or false where it was made.
static bool back(Piece& at) {
  const TopoDS_Shape* now = shapeIn(at.shape.state);
  if (!now || now->IsNull()) return false;
  auto follow = [&](const Ref<State>& from) {
    const TopoDS_Shape* then = shapeIn(from);
    if (!then || then->IsNull() || !isSame(*now, *then)) return false;
    at.move.Multiply(now->Location().Transformation() * then->Location().Transformation().Inverted());
    at.shape.state = from; return true;
  };
  const Step* made = at.shape.state->made.get();
  // A builder comes between a shape and what it was made from.
  for (int i = 0; made && i < 16; i++) {
    if (follow(made->self)) return true;
    for (const In& in : made->in) if (in.kind == In::Object && follow(in.o)) return true;
    if (made->owner == &classOf<BRepBuilderAPI_Transform>() && !made->self && made->in.size() > 1) {
      const Ref<State>& from = made->in[0].o; const Ref<State>& by = made->in[1].o;
      if (!shapeIn(from) || !by->value) return false;
      const gp_Trsf& move = *static_cast<const gp_Trsf*>(by->value.get());
      if (!move.IsNegative() || std::abs(std::abs(move.ScaleFactor()) - 1) > 1e-12) return false;
      at.move.Multiply(move); at.shape.state = from; return true;
    }
    if (!made->self || shapeIn(made->self) || made->owner == &classOf<BRep_Builder>()) return false;
    made = made->self->made.get();
  }
  return false;
}
static Piece origin(Ref<State> s) { Piece at{{std::move(s)}, gp_Trsf()}; while (back(at)) {} return at; }
// The shapes that a script put into a compound, in their order. False if it is anything else.
static bool open(const Piece& whole, std::vector<Piece>& out) {
  const TopoDS_Shape* all = shapeIn(whole.shape.state);
  if (!all || all->IsNull() || all->ShapeType() != TopAbs_COMPOUND) return false;
  std::vector<Ref<State>> inside;
  for (const State* s = whole.shape.state.get(); s && s->made && s->made->owner == &classOf<BRep_Builder>() && s->made->in.size() == 2; s = s->made->in[0].o.get()) inside.push_back(s->made->in[1].o);
  std::reverse(inside.begin(), inside.end());
  size_t n = 0; bool good = !inside.empty();
  for (TopoDS_Iterator i(*all); good && i.More(); i.Next(), n++) { const TopoDS_Shape* s = n < inside.size() ? shapeIn(inside[n]) : nullptr; good = s && i.Value().IsEqual(*s); }
  if (!good || n != inside.size()) return false;
  for (auto& s : inside) {
    Piece one = origin(s); gp_Trsf move = whole.move; move.Multiply(one.move); one.move = move;
    if (!open(one, out)) out.push_back(std::move(one));
  }
  return true;
}
static RzPiece view(const Piece& p) {
  RzPiece r{&p.shape, {}, {}}; const Name& n = p.shape.state->name;
  for (int b = 0; b < 8; b++) { r.name[b] = uint8_t(n.a >> (8 * b)); r.name[8 + b] = uint8_t(n.b >> (8 * b)); }
  for (int i = 0; i < 12; i++) r.move[i] = p.move.Value(i / 4 + 1, i % 4 + 1);
  return r;
}

static std::string describe(Ctx c, Val ex) {
  if (JSObjectRef o = object(c, ex)) { Val m = get(c, o, "message"); if (JSValueIsString(c, m)) return text(c, m); }
  return text(c, ex);
}
static void execute(RzEngine* e, RzPlan* p, const RzModule* modules, size_t count, RzText entry, RzText values, RzText font, RzWant want) {
  JSGlobalContextRef c = JSGlobalContextCreateInGroup(e->group, nullptr);
  JSObjectRef g = JSContextGetGlobalObject(c);
  auto set = [&](JSObjectRef o, const char* k, Val v) { JSObjectSetProperty(c, o, Str(k), v, kJSPropertyAttributeDontEnum, nullptr); };
  auto fn = [&](const char* k, JSObjectCallAsFunctionCallback f) {
    JSClassDefinition d = kJSClassDefinitionEmpty; d.callAsFunction = f; JSClassRef k2 = JSClassCreate(&d);
    set(g, k, JSObjectMake(c, k2, p)); JSClassRelease(k2);
  };
  Val ex = nullptr;
  fn("__echo", onEcho); fn("__spend", onSpend);
  if ((p->solids = e->solids).ask) fn("__solid", onSolid);
  set(g, "__fuel", JSValueMakeNumber(c, checksEach));
  set(g, "__oc", install(c, e->runtime));
  auto run = [&](JSStringRef source, JSStringRef from) { if (!ex) return JSEvaluateScript(c, source, nullptr, from, 1, &ex); return Val(nullptr); };
  auto call = [&](const char* name, std::vector<Val> with) -> JSObjectRef {
    JSObjectRef f = ex ? nullptr : object(c, get(c, g, name)); if (!f) return nullptr;
    Val r = JSObjectCallAsFunction(c, f, nullptr, with.size(), with.data(), &ex); return ex ? nullptr : object(c, r);
  };
  run(e->library, nullptr);
  for (size_t i = 0; i < count; i++) {
    std::string code = "(function(__import,__export,__all){" + copy(modules[i].code) + "\n})";
    if (Val f = run(Str(code), Str("module:" + std::to_string(i))); f && !ex) call("__module", {string(c, copy(modules[i].path)), f});
  }
  if (font.length) call("__font", {string(c, copy(font))});
  call("__start", {string(c, copy(entry)), string(c, copy(values))});
  // Promises settle as a call returns. One run on a Mac was seen to skip that, so a model gets a few more returns.
  for (int i = 0; i < 8 && !ex; i++) {
    JSObjectRef settled = object(c, get(c, g, "__settled"));
    Val done = settled ? JSObjectCallAsFunction(c, settled, nullptr, 0, nullptr, &ex) : nullptr;
    if (!done || JSValueToBoolean(c, done)) break;
  }
  if (JSObjectRef parts = call("__finish", {JSValueMakeNumber(c, want)})) {
    if (want != RzParts) p->flat = text(c, JSObjectGetPropertyAtIndex(c, parts, 0, nullptr));
    int n = static_cast<int>(JSValueToNumber(c, get(c, parts, "length"), nullptr));
    for (int i = 0; i < n && !ex && want == RzParts; i++) {
      JSObjectRef part = object(c, JSObjectGetPropertyAtIndex(c, parts, i, nullptr));
      Box* b = part ? boxOf(c, get(c, part, "shape")) : nullptr;
      if (!b || !b->state) { ex = error(c, "The model gave something that is not a shape"); break; }
      RzPlan::Part made{{b->state}, {}, false, {}, false, text(c, get(c, part, "name")), text(c, get(c, part, "material")), text(c, get(c, part, "made")), JSValueToNumber(c, get(c, part, "density"), nullptr), origin(b->state), {}};
      open(made.whole, made.pieces);
      if (JSObjectRef color = object(c, get(c, part, "color"))) {
        for (unsigned k = 0; k < 3; k++) made.color[k] = JSValueToNumber(c, JSObjectGetPropertyAtIndex(c, color, k, nullptr), nullptr);
        made.color[3] = JSValueToNumber(c, get(c, part, "opacity"), nullptr); made.painted = true;
      }
      if (JSObjectRef finish = object(c, get(c, part, "finish"))) {
        for (unsigned k = 0; k < 2; k++) made.finish[k] = JSValueToNumber(c, JSObjectGetPropertyAtIndex(c, finish, k, nullptr), nullptr);
        made.finished = true;
      }
      p->parts.push_back(std::move(made));
    }
  }
  if (ex && p->error == RzFine) { p->error = runtime()->stop() ? RzStopped : RzFailed; p->message = describe(c, ex); }
  if (runtime()->ranShort) { p->error = RzMemory; p->message = "Out of memory"; }
  if (JSObjectRef o = object(c, ex)) { Val t = get(c, o, "stack"); if (JSValueIsString(c, t)) p->trace = text(c, t); }
  if (p->error != RzFine) p->parts.clear();
  for (JSObjectRef o : e->runtime.protos) JSValueUnprotect(c, o);
  e->runtime.protos.clear();
  JSGlobalContextRelease(c);
}

namespace {
struct Watch : Message_ProgressIndicator {
  const Runtime* own = runtime();  // it is asked on threads that have none
  bool UserBreak() override { return own->stop(); }
  void Show(const Message_ProgressScope&, const bool) override {}
};
}

static TopoDS_Shape shapeOf(const RzShape* s) { return *static_cast<TopoDS_Shape*>(cast(need(s->state), s->state->type, &classOf<TopoDS_Shape>())); }
static RzSurface surface(const TopoDS_Face& face) {
  RzSurface s{}; BRepAdaptor_Surface exact(face, false);
  auto put = [&](RzKind kind, const gp_Ax3& place, double first, double second) {
    s.kind = kind; s.sizes[0] = first; s.sizes[1] = second;
    place.Location().Coord(s.at[0], s.at[1], s.at[2]); place.Direction().Coord(s.along[0], s.along[1], s.along[2]);
  };
  switch (exact.GetType()) {
    case GeomAbs_Plane: put(RzPlane, exact.Plane().Position(), 0, 0); break;
    case GeomAbs_Cylinder: put(RzCylinder, exact.Cylinder().Position(), exact.Cylinder().Radius(), 0); break;
    case GeomAbs_Cone: { gp_Cone c = exact.Cone(); put(RzCone, c.Position(), c.RefRadius(), std::tan(c.SemiAngle())); break; }
    case GeomAbs_Sphere: put(RzBall, exact.Sphere().Position(), exact.Sphere().Radius(), 0); break;
    case GeomAbs_Torus: put(RzTorus, exact.Torus().Position(), exact.Torus().MajorRadius(), exact.Torus().MinorRadius()); break;
    default: break;
  }
  return s;
}
// The control points of a curve between two of its times, in the order of these. None if it has no exact ones.
static std::vector<gp_Pnt> controls(opencascade::handle<Geom_Curve> curve, double from, double to) {
  std::vector<gp_Pnt> out;
  while (auto part = opencascade::handle<Geom_TrimmedCurve>::DownCast(curve)) curve = part->BasisCurve();
  if (!curve->IsKind(STANDARD_TYPE(Geom_BSplineCurve)) && !curve->IsKind(STANDARD_TYPE(Geom_BezierCurve)) && !curve->IsKind(STANDARD_TYPE(Geom_Conic)) && !curve->IsKind(STANDARD_TYPE(Geom_Line))) return out;
  if (curve->IsKind(STANDARD_TYPE(Geom_Line)) || std::abs(to - from) < Precision::PConfusion()) return {curve->Value(from), curve->Value(to)};
  // In two halves, for then the control points of a circle are no further from the side than the circle.
  double low = std::min(from, to), high = std::max(from, to), half = (low + high) / 2;
  for (auto [start, end] : {std::pair(low, half), std::pair(half, high)}) {
    GeomConvert_BSplineCurveToBezierCurve pieces(GeomConvert::CurveToBSplineCurve(new Geom_TrimmedCurve(curve, start, end)));
    for (int i = 1; i <= pieces.NbArcs(); i++) {
      auto piece = pieces.Arc(i);
      // Every point of the piece lies between its control points, but only while no weight is below zero.
      for (int k = 1; k <= piece->NbPoles(); k++) { if (!(piece->Weight(k) > 0)) return {}; out.push_back(piece->Pole(k)); }
    }
  }
  if (from > to) std::reverse(out.begin(), out.end());
  return out;
}
// Each side of a triangle that follows an edge of the face.
static void sides(RzMesh& out, const TopoDS_Face& face, uint32_t number, uint32_t base, const opencascade::handle<Poly_Triangulation>& t, const TopLoc_Location& at) {
  for (TopExp_Explorer e(face, TopAbs_EDGE); e.More(); e.Next()) {
    const TopoDS_Edge& edge = TopoDS::Edge(e.Current());
    auto along = BRep_Tool::PolygonOnTriangulation(edge, t, at);
    if (along.IsNull()) continue;
    double first, last; auto curve = BRep_Tool::Curve(edge, first, last);
    // An edge that is one point, as at the pole of a ball, has no curve.
    bool point = BRep_Tool::Degenerated(edge);
    for (int i = 1; i < along->NbNodes(); i++) {
      RzSide side{base + along->Node(i), base + along->Node(i + 1), number, 0, BRep_Tool::Tolerance(edge)};
      std::vector<gp_Pnt> points;
      if (point) points = {BRep_Tool::Pnt(TopExp::FirstVertex(edge))};
      else if (!curve.IsNull() && along->HasParameters()) points = controls(curve, along->Parameter(i), along->Parameter(i + 1));
      side.controls = static_cast<uint32_t>(points.size());
      for (const gp_Pnt& p : points) out.controls.insert(out.controls.end(), {p.X(), p.Y(), p.Z()});
      out.sides.push_back(side);
    }
  }
}

static void mesh(RzMesh& out, const RzShape* const* shapes, size_t count, double tolerance, double angle, bool edges) {
  auto check = [] { if (runtime()->stop()) throw Stopped(); };
  opencascade::handle<Watch> watch = new Watch;
  TopoDS_Shape whole;
  if (count == 1) whole = shapeOf(shapes[0]);
  else {
    NCollection_List<TopoDS_Shape> first, rest;
    for (size_t i = 0; i < count; i++) (i ? rest : first).Append(shapeOf(shapes[i]));
    Standard_Transient::NextOrder() = Standard_Transient::NextShapeOrder() = 0;
    BRepAlgoAPI_Fuse op; op.SetArguments(first); op.SetTools(rest); op.SetRunParallel(true); op.SetNonDestructive(true);
    op.Build(watch->Start()); check();
    if (!op.IsDone() || op.HasErrors()) throw std::runtime_error("The parts could not be joined");
    whole = op.Shape();
  }
  if (whole.IsNull()) return;
  // Triangles are kept inside the shape they are made for. A copy keeps them out of the shapes that
  // are remembered, so they take no memory there and no later step can depend on them.
  Standard_Transient::NextOrder() = Standard_Transient::NextShapeOrder() = 0;  // the same triangles every time
  whole = BRepBuilderAPI_Copy(whole, false, false).Shape();
  // Joining and cutting can leave walls inside a solid, which bound nothing. Their edges count as inner ones, and
  // OpenCascade then fills such a wall again for each piece of its rim: minutes to hours for one wall with holes.
  auto bounds = [](const TopoDS_Shape& face) { return face.Orientation() == TopAbs_FORWARD || face.Orientation() == TopAbs_REVERSED; };
  TopoDS_Shape skin = whole;
  for (TopExp_Explorer f(whole, TopAbs_FACE); f.More(); f.Next()) if (!bounds(f.Current())) {
    BRep_Builder make; TopoDS_Compound only; make.MakeCompound(only);
    for (f.ReInit(); f.More(); f.Next()) if (bounds(f.Current())) make.Add(only, f.Current());
    skin = only; break;
  }
  IMeshTools_Parameters how; how.Deflection = tolerance; how.Angle = angle; how.InParallel = true;
  opencascade::handle<Watch> second = new Watch;
  BRepMesh_IncrementalMesh(skin, how, second->Start()); check();
  uint32_t number = 0;
  for (TopExp_Explorer f(whole, TopAbs_FACE); f.More(); f.Next(), number++) {
    const TopoDS_Face& face = TopoDS::Face(f.Current());
    out.surfaces.push_back(surface(face));
    if (!bounds(face)) continue;
    TopLoc_Location at; auto t = BRep_Tool::Triangulation(face, at);
    if (t.IsNull()) continue;
    uint32_t base = static_cast<uint32_t>(out.points.size() / 3) - 1; gp_Trsf move = at.Transformation();
    for (int i = 1; i <= t->NbNodes(); i++) { gp_Pnt p = t->Node(i).Transformed(move); out.points.insert(out.points.end(), {p.X(), p.Y(), p.Z()}); }
    bool flip = (face.Orientation() == TopAbs_REVERSED) != move.IsNegative();
    for (int i = 1; i <= t->NbTriangles(); i++) { int a, b, c; t->Triangle(i).Get(a, b, c); if (flip) std::swap(b, c); out.triangles.insert(out.triangles.end(), {base + a, base + b, base + c}); out.faces.push_back(number); }
    if (edges) sides(out, face, number, base, t, at);
  }
}

static void step(RzFile& out, const RzShape* const* shapes, const RzText* titles, size_t count) {
  // It would print a report of every transfer.
  static bool once = (STEPControl_Controller::Init(), Message::DefaultMessenger()->ChangePrinters().Clear(), true); (void)once;
  STEPControl_Writer writer;
  opencascade::handle<Watch> watch = new Watch;
  Message_ProgressScope whole(watch->Start(), "", static_cast<double>(count));
  for (size_t i = 0; i < count; i++) {
    std::string title = copy(titles[i]);
    Interface_Static::SetCVal("write.step.product.name", title.empty() ? "Part" : title.c_str());
    // Without a copy the transfer would leave its marks in shapes that are remembered.
    auto done = writer.Transfer(BRepBuilderAPI_Copy(shapeOf(shapes[i]), false, false).Shape(), STEPControl_AsIs, true, whole.Next());
    if (runtime()->stop()) throw Stopped();
    if (done != IFSelect_RetDone) throw std::runtime_error("A part could not be written as an exact solid");
  }
  std::ostringstream text;
  if (writer.WriteStream(text) != IFSelect_RetDone) throw std::runtime_error("The file could not be written");
  out.text = std::move(text).str();
}

// Runs what may fail, and keeps why it did.
template <class T, class F> static T* tried(RzEngine* e, RzStop stop, F work) {
  auto* o = new T;
  try { Turn t(e, stop); guarded([&] { work(*o, [] { if (runtime()->stop()) throw Stopped(); }); }); }
  catch (const Stopped&) { o->error = RzStopped; }
  catch (const Standard_OutOfMemory&) { o->error = RzMemory; }
  catch (const std::bad_alloc&) { o->error = RzMemory; }
  catch (const Standard_Failure& x) { o->error = RzFailed; o->message = std::string(x.ExceptionType()) + " " + x.what(); }
  catch (const std::exception& x) { o->error = RzFailed; o->message = x.what(); }
  return o;
}

extern "C" {
RzEngine* rz_open(RzText library, RzSolids solids) { auto* e = new RzEngine; e->solids = solids; e->library = JSStringCreateWithUTF8CString(copy(library).c_str()); return e; }
void rz_close(RzEngine* e) { Door::one().soon([e] { e->runtime.memory.steps.clear(); JSStringRelease(e->library); JSContextGroupRelease(e->group); delete e; }); }
size_t rz_kept(RzEngine* e) { return *e->runtime.memory.kept; }
void rz_stall(RzEngine* e) {
  Turn t(e, {});
  guarded([] { OSD_Parallel::For(0, 2 * OSD_ThreadPool::DefaultPool()->NbThreads(), [](int) { for (;;) std::this_thread::sleep_for(std::chrono::hours(1)); }, false); });
}
void rz_leave(RzEngine* e) { e->runtime.left = true; Door::one().leave(); }
// While a call runs, that call does it when it ends.
void rz_trim(RzEngine* e, size_t bytes) {
  if (bytes) e->most = bytes; else e->forgets = true;
  auto lock = Door::one().now();
  if (!lock->try_lock()) return;
  if (!e->runtime.left) e->runtime.memory.forget(e->forgets.exchange(false) ? 0 : e->most.load());
  lock->unlock();
}
RzPlan* rz_run(RzEngine* e, const RzModule* modules, size_t count, RzText entry, RzText values, RzText font, RzWant want, RzStop stop) {
  auto* p = new RzPlan;
  try {
    Turn t(e, stop);
    e->runtime.ranShort = false;
    try { execute(e, p, modules, count, entry, values, font, want); }
    catch (const std::bad_alloc&) { p->error = RzMemory; p->message = "Out of memory"; p->parts.clear(); }
    catch (const std::exception& x) { p->error = RzFailed; p->message = x.what(); p->parts.clear(); }
    e->runtime.memory.finish();
    // A model of many files is held to its room after each of them.
    e->runtime.memory.forget(e->forgets.exchange(false) ? 0 : e->most.load());
  }
  catch (const Stopped&) { p->error = RzStopped; p->message = "Stopped"; }
  return p;
}
RzError rz_plan_error(const RzPlan* p, RzText* m, RzText* t) { *m = view(p->message); *t = view(p->trace); return p->error; }
size_t rz_plan_parts(const RzPlan* p) { return p->parts.size(); }
const RzShape* rz_plan_part(const RzPlan* p, size_t i, uint8_t name[16], double color[4], bool* painted, double finish[2], bool* finished, RzText* title) {
  auto& part = p->parts[i]; const Name& n = part.shape.state->name;
  for (int b = 0; b < 8; b++) { name[b] = uint8_t(n.a >> (8 * b)); name[8 + b] = uint8_t(n.b >> (8 * b)); }
  std::copy(part.color, part.color + 4, color); *painted = part.painted;
  std::copy(part.finish, part.finish + 2, finish); *finished = part.finished; *title = view(part.title); return &part.shape;
}
double rz_plan_made_of(const RzPlan* p, size_t i, RzText* id) { *id = view(p->parts[i].material); return p->parts[i].density; }
RzText rz_plan_made(const RzPlan* p, size_t i) { return view(p->parts[i].made); }
RzPiece rz_plan_whole(const RzPlan* p, size_t i) { return view(p->parts[i].whole); }
size_t rz_plan_pieces(const RzPlan* p, size_t i) { return p->parts[i].pieces.size(); }
RzPiece rz_plan_piece(const RzPlan* p, size_t i, size_t n) { return view(p->parts[i].pieces[n]); }
size_t rz_plan_echoes(const RzPlan* p) { return p->echoes.size(); }
RzText rz_plan_echo(const RzPlan* p, size_t i) { return view(p->echoes[i]); }
RzText rz_plan_flat(const RzPlan* p) { return view(p->flat); }
void rz_plan_free(RzPlan* p) { Door::one().soon([p] { delete p; }); }
RzShape* rz_shape_share(const RzShape* s) { return new RzShape(*s); }
void rz_shape_free(RzShape* s) { Door::one().soon([s] { delete s; }); }
RzError rz_size(RzEngine* e, const RzShape* const* shapes, size_t count, double* size) {
  Turn t(e, {}); *size = 0;
  try {
    guarded([&] {
      Bnd_Box box;
      for (size_t i = 0; i < count; i++) BRepBndLib::Add(shapeOf(shapes[i]), box, false);
      if (!box.IsVoid()) *size = std::sqrt(box.SquareExtent());
    });
    return RzFine;
  }
  catch (const Standard_OutOfMemory&) { return RzMemory; }
  catch (const std::bad_alloc&) { return RzMemory; }
  catch (const Standard_Failure&) { return RzFailed; }
  catch (const std::exception&) { return RzFailed; }
}
RzMesh* rz_mesh(RzEngine* e, const RzShape* const* shapes, size_t count, double tolerance, double angle, bool edges, RzStop stop) {
  auto* m = new RzMesh;
  try { Turn t(e, stop); guarded([&] { mesh(*m, shapes, count, tolerance, angle, edges); }); }
  catch (const Stopped&) { m->error = RzStopped; }
  catch (const Standard_OutOfMemory&) { m->error = RzMemory; }
  catch (const std::bad_alloc&) { m->error = RzMemory; }
  catch (const Standard_Failure& x) { m->error = RzFailed; m->message = std::string(x.ExceptionType()) + " " + x.what(); }
  catch (const std::exception& x) { m->error = RzFailed; m->message = x.what(); }
  return m;
}
RzError rz_mesh_error(const RzMesh* m, RzText* t) { *t = view(m->message); return m->error; }
const double* rz_mesh_points(const RzMesh* m, size_t* n) { *n = m->points.size() / 3; return m->points.data(); }
const uint32_t* rz_mesh_triangles(const RzMesh* m, size_t* n) { *n = m->triangles.size() / 3; return m->triangles.data(); }
const uint32_t* rz_mesh_faces(const RzMesh* m, size_t* n) { *n = m->faces.size(); return m->faces.data(); }
const RzSurface* rz_mesh_surfaces(const RzMesh* m, size_t* n) { *n = m->surfaces.size(); return m->surfaces.data(); }
const RzSide* rz_mesh_sides(const RzMesh* m, size_t* n) { *n = m->sides.size(); return m->sides.data(); }
const double* rz_mesh_controls(const RzMesh* m, size_t* n) { *n = m->controls.size() / 3; return m->controls.data(); }
void rz_mesh_free(RzMesh* m) { delete m; }
RzCorners* rz_corners(RzEngine* e, const RzShape* shape, const double* points, const uint32_t* triangles, const uint32_t* faces, size_t count, RzStop stop) {
  return tried<RzCorners>(e, stop, [&](RzCorners& o, auto check) { o.found = corners(shapeOf(shape), points, triangles, faces, count, check); });
}
RzError rz_corners_error(const RzCorners* c, RzText* t) { *t = view(c->message); return c->error; }
const double* rz_corners_areas(const RzCorners* c) { return c->found.areas.data(); }
void rz_corners_free(RzCorners* c) { Door::one().soon([c] { delete c; }); }
RzGaps* rz_gaps(RzEngine* e, const RzCorners* from, const RzShape* to, RzStop stop) {
  return tried<RzGaps>(e, stop, [&](RzGaps& o, auto check) { o.found = gaps(from->found, shapeOf(to), check); });
}
RzError rz_gaps_error(const RzGaps* g, RzText* t) { *t = view(g->message); return g->error; }
const double* rz_gaps_corners(const RzGaps* g, size_t* n) { *n = g->found.size(); return g->found.data(); }
void rz_gaps_free(RzGaps* g) { delete g; }
RzError rz_structure(RzEngine* e, const RzShape* shape, uint64_t* number) {
  Turn t(e, {});
  try { guarded([&] { *number = structure(shapeOf(shape)); }); return RzFine; }
  catch (const Standard_OutOfMemory&) { return RzMemory; }
  catch (const std::bad_alloc&) { return RzMemory; }
  catch (const Standard_Failure&) { return RzFailed; }
  catch (const std::exception&) { return RzFailed; }
}
RzError rz_volume(RzEngine* e, const RzShape* shape, double accuracy, double volume[4]) {
  Turn t(e, {});
  try { guarded([&] { measure(shapeOf(shape), accuracy, volume); }); return RzFine; }
  catch (const Standard_OutOfMemory&) { return RzMemory; }
  catch (const std::bad_alloc&) { return RzMemory; }
  catch (const Standard_Failure&) { return RzFailed; }
  catch (const std::exception&) { return RzFailed; }
}
RzFile* rz_step(RzEngine* e, const RzShape* const* shapes, const RzText* titles, size_t count, RzStop stop) {
  auto* f = new RzFile;
  try { Turn t(e, stop); guarded([&] { step(*f, shapes, titles, count); }); }
  catch (const Stopped&) { f->error = RzStopped; }
  catch (const Standard_OutOfMemory&) { f->error = RzMemory; }
  catch (const std::bad_alloc&) { f->error = RzMemory; }
  catch (const Standard_Failure& x) { f->error = RzFailed; f->message = std::string(x.ExceptionType()) + " " + x.what(); }
  catch (const std::exception& x) { f->error = RzFailed; f->message = x.what(); }
  return f;
}
RzFile* rz_spent(RzEngine* e) {
  auto* f = new RzFile;
  try {
    // A call that was told to stop can still be in there, or never end. Counts are not worth waiting long for.
    auto until = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    Turn t(e, {[](const void* end) { return std::chrono::steady_clock::now() > *static_cast<const std::chrono::steady_clock::time_point*>(end); }, &until});
    for (auto& [of, spent] : e->runtime.memory.spent) {
      auto [slot, type] = of; auto& label = slot->label;
      auto whole = [](double it) { return std::to_string(static_cast<uint64_t>(it)); };
      f->text += (type ? type->name + label.substr(std::min(label.find('#'), label.size())) : label) + "\t" + std::to_string(spent.asked) + "\t" + std::to_string(spent.ran) + "\t" + whole(spent.took) + "\t" + whole(spent.longest) + "\n";
    }
    e->runtime.memory.spent.clear();
  }
  catch (const Stopped&) { f->error = RzFailed; f->message = "OpenCascade is still busy"; }
  catch (const std::bad_alloc&) { f->error = RzMemory; }
  catch (const std::exception& x) { f->error = RzFailed; f->message = x.what(); }
  return f;
}
RzError rz_file_error(const RzFile* f, RzText* t) { *t = view(f->message); return f->error; }
RzText rz_file_text(const RzFile* f) { return view(f->text); }
void rz_file_free(RzFile* f) { delete f; }
}

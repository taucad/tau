// Compares builds of one model, surface by surface.
//
// A build that differs from another by a little more of one size has the same faces, each a little elsewhere. How far it
// went at a corner of a triangle is read from the exact surfaces and not from other triangles, so that a small step says
// how fast the surface moves.
#include "gaps.hpp"
#include <BRepAdaptor_Surface.hxx>
#include <BRepBndLib.hxx>
#include <BRepClass_FaceClassifier.hxx>
#include <BRepGProp.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <Geom_Surface.hxx>
#include <ShapeAnalysis_Surface.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <algorithm>
#include <cmath>
#include <map>
#include <memory>
#include <stdexcept>
#include <unordered_map>

static std::vector<TopoDS_Face> facesOf(const TopoDS_Shape& whole) {
  std::vector<TopoDS_Face> faces;
  for (TopExp_Explorer f(whole, TopAbs_FACE); f.More(); f.Next()) faces.push_back(TopoDS::Face(f.Current()));
  return faces;
}
// How faces, wires, edges and corners hang together, in the order in which OpenCascade keeps them. The same list for two
// shapes means that their faces belong together one by one, unless the model repeats itself.
static std::vector<int> order(const TopoDS_Shape& whole, const std::vector<TopoDS_Face>& faces) {
  TopTools_IndexedMapOfShape edges, corners;
  TopExp::MapShapes(whole, TopAbs_EDGE, edges); TopExp::MapShapes(whole, TopAbs_VERTEX, corners);
  std::vector<int> list{edges.Extent(), corners.Extent()};
  for (const TopoDS_Face& face : faces) {
    list.insert(list.end(), {-1, face.Orientation(), BRepAdaptor_Surface(face, false).GetType()});
    for (TopExp_Explorer w(face, TopAbs_WIRE); w.More(); w.Next()) {
      list.push_back(-2);
      for (TopExp_Explorer e(w.Current(), TopAbs_EDGE); e.More(); e.Next()) {
        list.insert(list.end(), {edges.FindIndex(e.Current()), e.Current().Orientation()});
        for (TopExp_Explorer v(e.Current(), TopAbs_VERTEX); v.More(); v.Next()) list.push_back(corners.FindIndex(v.Current()));
      }
    }
  }
  return list;
}
static uint64_t mix(uint64_t a, uint64_t b) { __uint128_t m = static_cast<__uint128_t>(a ^ 0xa0761d6478bd642f) * (b ^ 0xe7037ed1a0b428db); return static_cast<uint64_t>(m) ^ static_cast<uint64_t>(m >> 64); }

// A number for how faces, edges and corners hang together, whatever their order: each gets a number from its kind and
// then, a few times over, from those of its neighbours.
uint64_t structure(const TopoDS_Shape& whole) {
  std::vector<TopoDS_Face> faces = facesOf(whole);
  TopTools_IndexedMapOfShape edges, corners;
  TopExp::MapShapes(whole, TopAbs_EDGE, edges); TopExp::MapShapes(whole, TopAbs_VERTEX, corners);
  std::vector<uint64_t> f(faces.size()), e(edges.Extent() + 1, 1), v(corners.Extent() + 1, 1);
  std::vector<std::pair<size_t, int>> sides; std::vector<std::pair<int, int>> ends;
  for (size_t i = 0; i < faces.size(); i++) {
    size_t wires = 0; for (TopExp_Explorer w(faces[i], TopAbs_WIRE); w.More(); w.Next()) wires++;
    f[i] = mix(BRepAdaptor_Surface(faces[i], false).GetType(), wires);
    for (TopExp_Explorer x(faces[i], TopAbs_EDGE); x.More(); x.Next()) sides.push_back({i, edges.FindIndex(x.Current())});
  }
  for (int i = 1; i <= edges.Extent(); i++) for (TopExp_Explorer x(edges(i), TopAbs_VERTEX); x.More(); x.Next()) ends.push_back({i, corners.FindIndex(x.Current())});
  for (int round = 0; round < 6; round++) {
    std::vector<uint64_t> e2(e.size()), v2(v.size()), f2(f.size());
    for (auto [i, k] : sides) e2[k] += mix(f[i], 3);
    for (auto [k, n] : ends) { e2[k] += mix(v[n], 5); v2[n] += mix(e[k], 7); }
    for (size_t k = 0; k < e.size(); k++) e[k] = mix(e[k], e2[k]);
    for (size_t n = 0; n < v.size(); n++) v[n] = mix(v[n], v2[n]);
    for (auto [i, k] : sides) f2[i] += mix(e[k], 11);
    for (size_t i = 0; i < f.size(); i++) f[i] = mix(f[i], f2[i]);
  }
  uint64_t sum = mix(faces.size(), edges.Extent()) + corners.Extent();
  for (uint64_t one : f) sum += mix(one, 13);
  return sum;
}

namespace {
// A place on a surface and its normal there, in the space of the model.
struct Place { gp_Pnt at; gp_Vec u, v, normal; bool clear; };
struct Skin {
  TopoDS_Face face; BRepAdaptor_Surface surface; double outward;
  opencascade::handle<Geom_Surface> placed; std::unique_ptr<ShapeAnalysis_Surface> finder;
  struct Sample { gp_Pnt at; double u, v; }; std::vector<Sample> samples; size_t across = 0;
  std::vector<double> away; std::vector<size_t> starts;
  explicit Skin(const TopoDS_Face& f) : face(f), surface(f, false), outward(f.Orientation() == TopAbs_REVERSED ? -1 : 1), placed(BRep_Tool::Surface(f)) {
    // A mirrored place turns the surface inside out, and with it which side is outward.
    if (surface.Trsf().IsNegative()) outward = -outward;
  }
  Place at(double u, double v) const {
    Place s; surface.D1(u, v, s.at, s.u, s.v); s.normal = s.u.Crossed(s.v);
    double size = s.normal.Magnitude(); s.clear = size > 1e-9 * (s.u.SquareMagnitude() + s.v.SquareMagnitude());
    if (s.clear) s.normal *= outward / size;
    return s;
  }
  // The place that is nearest to a point, from a guess. False when the steps do not settle.
  bool settle(const gp_Pnt& p, double& u, double& v, Place& s) const {
    for (int i = 0; i < 20; i++) {
      s = at(u, v);
      if (!s.clear) return false;
      gp_Vec to(s.at, p);
      double uu = s.u.SquareMagnitude(), uv = s.u.Dot(s.v), vv = s.v.SquareMagnitude(), a = to.Dot(s.u), b = to.Dot(s.v), all = uu * vv - uv * uv;
      // From far off a tight round these steps come nearer only slowly, and those that know the bend do not.
      if (i > 3) {
        gp_Pnt q; gp_Vec du1, dv1, u2, v2, w; surface.D2(u, v, q, du1, dv1, u2, v2, w);
        double bu = uu - to.Dot(u2), bw = uv - to.Dot(w), bv = vv - to.Dot(v2), bent = bu * bv - bw * bw;
        if (bent > 1e-6 * all && bu > 0) { uu = bu; uv = bw; vv = bv; all = bent; }
      }
      double du = (a * vv - b * uv) / all, dv = (b * uu - a * uv) / all;
      if (gp_Vec(s.u * du + s.v * dv).Magnitude() < 1e-10) return true;
      u += du; v += dv;
    }
    return false;
  }
  // Places spread over the face, for a surface that no formula answers for. OpenCascade would go through its own for
  // every point again, which takes minutes on a vase.
  void sample() {
    double u0, u1, v0, v1; BRepTools::UVBounds(face, u0, u1, v0, v1);
    auto many = [](int spans) { return std::clamp(4 * spans, 16, 96); };
    int nu = many(surface.NbUIntervals(GeomAbs_C2)), nv = many(surface.NbVIntervals(GeomAbs_C2));
    across = nv;
    // Between the edges, because an edge can be a single point with no direction.
    for (int i = 0; i < nu; i++) for (int k = 0; k < nv; k++) {
      double u = u0 + (u1 - u0) * (i + 0.5) / nu, v = v0 + (v1 - v0) * (k + 0.5) / nv;
      samples.push_back({surface.Value(u, v), u, v});
    }
  }
  bool find(const gp_Pnt& p, double& u, double& v, Place& s, bool surely = false) {
    if (surface.GetType() > GeomAbs_Torus) {
      if (samples.empty()) sample();
      // From each sample that is nearer than those beside it, the nearest first. A surface can come by more than once.
      away.resize(samples.size()); starts.clear();
      for (size_t i = 0; i < samples.size(); i++) away[i] = samples[i].at.SquareDistance(p);
      size_t rows = samples.size() / across;
      for (size_t i = 0; i < samples.size(); i++) {
        size_t row = i / across, place = i % across;
        if ((row > 0 && away[i - across] < away[i]) || (row + 1 < rows && away[i + across] < away[i]) || (place > 0 && away[i - 1] < away[i]) || (place + 1 < across && away[i + 1] < away[i])) continue;
        starts.push_back(i);
      }
      size_t few = std::min<size_t>(starts.size(), 6);
      std::partial_sort(starts.begin(), starts.begin() + few, starts.end(), [&](size_t a, size_t b) { return away[a] < away[b]; });
      double least = away[starts[0]] + 1e-12; bool found = false;
      for (size_t i = 0; i < few; i++) {
        double a = samples[starts[i]].u, b = samples[starts[i]].v; Place other;
        if (!settle(p, a, b, other) || other.at.SquareDistance(p) > least) continue;
        least = other.at.SquareDistance(p); u = a; v = b; s = other; found = true;
      }
      if (found) return true;
      if (!surely) return false;
    }
    if (!finder) finder = std::make_unique<ShapeAnalysis_Surface>(placed);
    gp_Pnt2d guess = finder->ValueOfUV(p, 1e-7); u = guess.X(); v = guess.Y();
    return settle(p, u, v, s);
  }
};
// The faces of another build, each read when it is first asked for.
struct Skins {
  std::vector<TopoDS_Face> faces; std::vector<std::unique_ptr<Skin>> read; std::vector<Bnd_Box> boxes;
  explicit Skins(std::vector<TopoDS_Face> f) : faces(std::move(f)), read(faces.size()) {}
  Skin& operator[](size_t i) { if (!read[i]) read[i] = std::make_unique<Skin>(faces[i]); return *read[i]; }
};
}

static Bnd_Box boxOf(const TopoDS_Face& f) { Bnd_Box b; BRepBndLib::Add(f, b, false); return b; }

Corners corners(const TopoDS_Shape& shape, const double* points, const uint32_t* triangles, const uint32_t* faces, size_t count, const Check& check) {
  Corners out; out.shape = shape; out.faces = facesOf(shape); out.order = order(shape, out.faces);
  auto point = [&](uint32_t i) { return gp_Pnt(points[3 * i], points[3 * i + 1], points[3 * i + 2]); };
  for (size_t i = 0; i < count;) {
    check();
    uint32_t face = faces[i];
    if (face >= out.faces.size()) throw std::runtime_error("The triangles are of another shape");
    Skin skin(out.faces[face]);
    std::unordered_map<uint32_t, uint32_t> known;  // triangles of one face share their corners
    for (; i < count && faces[i] == face; i++) {
      const uint32_t* t = triangles + 3 * i;
      out.face.push_back(face);
      gp_XYZ middle = (point(t[0]).XYZ() + point(t[1]).XYZ() + point(t[2]).XYZ()) / 3;
      for (int k = 0; k < 3; k++) {
        auto at = known.find(t[k]);
        if (at == known.end()) {
          // At the tip of a cone there is no outward direction, and a little way into the triangle there is.
          Corners::Spot spot; Place place; bool found = false;
          for (double way : {0.0, 1e-3, 1e-2, 0.1, 0.5}) {
            if ((found = skin.find(point(t[k]).XYZ() * (1 - way) + middle * way, spot.u, spot.v, place, true))) break;
          }
          if (!found) throw std::runtime_error("A surface has no direction at a corner");
          spot.at = place.at; spot.normal = place.normal;
          at = known.emplace(t[k], static_cast<uint32_t>(out.spots.size())).first; out.spots.push_back(spot);
        }
        out.of.push_back(at->second);
      }
      // Seen along the surface's own directions. Long triangles on a tight round stand askew, and their own area is too large.
      gp_Vec across = gp_Vec(point(t[0]), point(t[1])).Crossed(gp_Vec(point(t[0]), point(t[2]))), sum;
      for (int k = 0; k < 3; k++) sum += out.spots[out.of[out.of.size() - 3 + k]].normal;
      out.areas.push_back(across.Dot(sum) / 6);
    }
  }
  return out;
}

// Where `skin` is nearest to a spot. The guess is the spot's own place on its surface.
static bool nearest(Skin& skin, const Corners::Spot& spot, double& u, double& v, Place& there) {
  u = spot.u; v = spot.v;
  bool found = skin.settle(spot.at, u, v, there);
  // Another build may count along its surface from elsewhere. Then the nearest place is not where the guess led.
  double u2, v2; Place other;
  if ((!found || there.at.Distance(spot.at) > 1e-2 || there.normal.Dot(spot.normal) < 0) && skin.find(spot.at, u2, v2, other) && (!found || other.at.Distance(spot.at) < there.at.Distance(spot.at))) {
    u = u2; v = v2; there = other; found = true;
  }
  return found;
}

// Finds the face for each triangle by where it is, for a build that keeps its faces in another order or has some more.
static bool pair(const Corners& from, Skins& others, std::vector<uint32_t>& to, double reach, const Check& check) {
  for (size_t i = 0; i < from.face.size();) {
    check();
    uint32_t face = from.face[i];
    Bnd_Box own = boxOf(from.faces[face]); own.Enlarge(reach);
    auto kind = BRepAdaptor_Surface(from.faces[face], false).GetType();
    std::vector<uint32_t> near;
    for (uint32_t k = 0; k < others.faces.size(); k++) if (!own.IsOut(others.boxes[k]) && others[k].surface.GetType() == kind) near.push_back(k);
    struct Way { bool good; double away, gap; };
    std::unordered_map<uint64_t, Way> known;  // triangles share their corners
    auto way = [&](uint32_t spot, uint32_t k) {
      auto [at, fresh] = known.try_emplace(uint64_t{spot} << 32 | k);
      if (fresh) {
        const Corners::Spot& s = from.spots[spot]; double u, v; Place there;
        bool good = nearest(others[k], s, u, v, there) && there.normal.Dot(s.normal) > 0.9;
        at->second = good ? Way{true, there.at.Distance(s.at), gp_Vec(s.at, there.at).Dot(s.normal)} : Way{};
      }
      return at->second;
    };
    for (; i < from.face.size() && from.face[i] == face; i++) {
      // The middle of the triangle, on the surface.
      const Corners::Spot *a = &from.spots[from.of[3 * i]], *b = &from.spots[from.of[3 * i + 1]], *c = &from.spots[from.of[3 * i + 2]];
      struct Near { double away; uint32_t face; double u, v, gaps[3]; };
      std::vector<Near> found; Bnd_Box mine;
      for (const Corners::Spot* s : {a, b, c}) mine.Add(s->at);
      mine.Enlarge(reach);
      for (uint32_t k : near) {
        if (mine.IsOut(others.boxes[k])) continue;
        // Every corner has to be near, or a surface that only crosses here would do.
        double most = 0, gaps[3]; int n = 0; bool good = true;
        for (; good && n < 3; n++) {
          Way one = way(from.of[3 * i + n], k);
          good = one.good && one.away <= reach; most = std::max(most, one.away); gaps[n] = one.gap;
        }
        if (!good) continue;
        Corners::Spot middle{gp_Pnt((a->at.XYZ() + b->at.XYZ() + c->at.XYZ()) / 3), a->normal, a->u, a->v};
        Place there; double u, v;
        if (nearest(others[k], middle, u, v, there)) found.push_back({most, k, u, v, {gaps[0], gaps[1], gaps[2]}});
      }
      if (found.empty()) return false;
      std::sort(found.begin(), found.end(), [](const Near& x, const Near& y) { return x.away < y.away; });
      // The nearest of those that have the triangle inside their edges. Surfaces go on past them.
      uint32_t best = found[0].face;
      auto alike = [&](const Near& n) { for (int k = 0; k < 3; k++) if (std::abs(n.gaps[k] - found[0].gaps[k]) > 1e-9) return false; return true; };
      if (!std::all_of(found.begin(), found.end(), alike)) for (const Near& n : found) {
        auto state = BRepClass_FaceClassifier(others.faces[n.face], gp_Pnt2d(n.u, n.v), 1e-6).State();
        if (state == TopAbs_IN || state == TopAbs_ON) { best = n.face; break; }
      }
      to.push_back(best);
    }
  }
  return true;
}

// The gaps when the triangles have these faces, or none when a surface is out of reach.
static std::vector<double> gapsTo(const Corners& from, Skins& others, const std::vector<uint32_t>& face, double reach, const Check& check) {
  std::map<std::pair<uint32_t, uint32_t>, double> known; std::vector<double> out;
  out.reserve(from.of.size());
  for (size_t i = 0; i < from.of.size(); i++) {
    if (i % 3000 == 0) check();
    uint32_t spot = from.of[i], other = face[i / 3];
    auto at = known.find({spot, other});
    if (at == known.end()) {
      double u, v; Place there;
      if (!nearest(others[other], from.spots[spot], u, v, there) || there.at.Distance(from.spots[spot].at) > reach) return {};
      at = known.emplace(std::pair(spot, other), gp_Vec(from.spots[spot].at, there.at).Dot(from.spots[spot].normal)).first;
    }
    out.push_back(at->second);
  }
  return out;
}

std::vector<double> gaps(const Corners& from, const TopoDS_Shape& to, const Check& check) {
  Skins others(facesOf(to));
  Bnd_Box all; for (const TopoDS_Face& f : others.faces) { others.boxes.push_back(boxOf(f)); all.Add(others.boxes.back()); }
  if (all.IsVoid()) return {};
  // A small step moves nothing further than this. Whatever seems to is another face.
  double reach = 0.01 * std::sqrt(all.SquareExtent());
  if (order(to, others.faces) == from.order) {
    // Where a model repeats itself, two of the same can still have changed places.
    std::vector<double> found = gapsTo(from, others, from.face, reach, check);
    if (!found.empty()) return found;
  }
  std::vector<uint32_t> face;
  return pair(from, others, face, reach, check) ? gapsTo(from, others, face, reach, check) : std::vector<double>();
}

void measure(const TopoDS_Shape& shape, double accuracy, double volume[4]) {
  GProp_GProps found; BRepGProp::VolumeProperties(shape, found, accuracy, false, false);
  gp_Pnt middle = found.CentreOfMass();
  volume[0] = found.Mass(); volume[1] = middle.X(); volume[2] = middle.Y(); volume[3] = middle.Z();
}

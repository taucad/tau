// Merging faces and edges that go on in each other, without touching the shapes they came from.
#pragma once
#include "occt.hpp"
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_BuilderAlgo.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepBndLib.hxx>
#include <BRepTools_History.hxx>
#include <BRepTools_ReShape.hxx>
#include <BRep_Builder.hxx>
#include <Bnd_Box.hxx>
#include <NCollection_IndexedMap.hxx>
#include <NCollection_Map.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Iterator.hxx>
#include <algorithm>
#include <stdexcept>
#include <vector>

// ShapeUpgrade_UnifySameDomain writes curves for its own use into the edges of round faces, and into those of the shapes
// a boolean was made from too, because the result shares them. Its safe mode does not change that. Such a shape is
// remembered, and the next one made from it was wrong: a cylinder that was cut twice came back with half of it doubled.
// So the edges of round faces are copied first. Everything else stays shared.
inline TopoDS_Shape apart(const TopoDS_Shape& shape, occ::handle<BRepTools_History>* history) {
  NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher> edges;
  for (TopExp_Explorer f(shape, TopAbs_FACE); f.More(); f.Next())
    if (BRepAdaptor_Surface(TopoDS::Face(f.Current()), false).GetType() != GeomAbs_Plane) TopExp::MapShapes(f.Current(), TopAbs_EDGE, edges);
  if (edges.IsEmpty()) return shape;
  occ::handle<BRepTools_ReShape> put = new BRepTools_ReShape;
  BRep_Builder build;
  for (int i = 1; i <= edges.Extent(); i++) {
    TopoDS_Shape edge = edges(i).Oriented(TopAbs_FORWARD), copy = edge.EmptyCopied();
    for (TopoDS_Iterator v(edge, false); v.More(); v.Next()) build.Add(copy, v.Value());
    put->Replace(edge, copy);
  }
  TopoDS_Shape made = put->Apply(shape);
  if (history) *history = put->History();
  return made;
}

// Whether a face is gone that no other shape comes near. A cut or a join only changes faces that the other shapes
// reach, so then the result is wrong, whatever the operation says of itself. OpenCascade does this where edges or
// faces lie almost on each other: a screw hole across the line where a flat side goes over into a curved one took away
// the part around it, or left it full of walls.
template <class Op> bool lost(Op& op) {
  std::vector<std::pair<TopoDS_Shape, Bnd_Box>> all;
  for (const auto* some : {&op.Tools(), &op.Arguments()})
    for (const TopoDS_Shape& shape : *some) { all.emplace_back(shape, Bnd_Box()); BRepBndLib::Add(shape, all.back().second, false); }
  NCollection_Map<TopoDS_Shape, TopTools_ShapeMapHasher> bound;
  auto bounds = [](const TopoDS_Shape& face) { return face.Orientation() == TopAbs_FORWARD || face.Orientation() == TopAbs_REVERSED; };
  for (TopExp_Explorer f(op.Shape(), TopAbs_FACE); f.More(); f.Next()) if (bounds(f.Current())) bound.Add(f.Current());
  auto is_there = [&](const TopoDS_Shape& face) {
    if (bound.Contains(face)) return true;
    for (const TopoDS_Shape& now : op.Modified(face)) if (bound.Contains(now)) return true;
    return false;
  };
  for (const TopoDS_Shape& shape : op.Arguments())
    for (TopExp_Explorer f(shape, TopAbs_FACE); f.More(); f.Next()) {
      if (!bounds(f.Current())) continue;
      Bnd_Box box; BRepBndLib::Add(f.Current(), box, false);
      if (std::all_of(all.begin(), all.end(), [&](const auto& other) { return other.first.IsSame(shape) || other.second.IsOut(box); }) && !is_there(f.Current())) return true;
    }
  return false;
}

template <class Op> struct Kept : Op {
  using Op::Op;
  void Build(const Message_ProgressRange& range = Message_ProgressRange()) override {
    Op::Build(range);
    if constexpr (requires(Op& op) { op.Tools(); } && !std::is_same_v<Op, BRepAlgoAPI_Common>) {
      if (!range.UserBreak() && this->IsDone() && !this->HasErrors() && lost(*this))
        throw std::runtime_error("The parts could not be cut or joined: faces that no tool reaches were lost. Move the tool a little, so that it does not cut across the line where a flat face goes over into a curved one, or along another edge");
    }
  }
  void SimplifyResult(bool edges, bool faces, double angular) {
    if (this->HasErrors()) return;
    occ::handle<BRepTools_History> copied;
    this->myShape = apart(this->myShape, &copied);
    if (!copied.IsNull() && this->HasHistory()) this->myHistory->Merge(copied);
    Op::SimplifyResult(edges, faces, angular);
  }
};

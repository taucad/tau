// Merging faces and edges that go on in each other, without touching the shapes they came from.
#pragma once
#include "occt.hpp"
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_BuilderAlgo.hxx>
#include <BRepTools_History.hxx>
#include <BRepTools_ReShape.hxx>
#include <BRep_Builder.hxx>
#include <NCollection_IndexedMap.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Iterator.hxx>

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

template <class Op> struct Kept : Op {
  using Op::Op;
  void SimplifyResult(bool edges, bool faces, double angular) {
    if (this->HasErrors()) return;
    occ::handle<BRepTools_History> copied;
    this->myShape = apart(this->myShape, &copied);
    if (!copied.IsNull() && this->HasHistory()) this->myHistory->Merge(copied);
    Op::SimplifyResult(edges, faces, angular);
  }
};

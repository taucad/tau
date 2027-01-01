//! Which line a piece is on. `specs/bom-lean/Lines.lean` has the counts for a model of any size.

use crate::any_below;
use crate::protocol::*;

/// Every piece has a place, and the place says what it is: inside something bought; a thing to buy, built or not; a thing to
/// make, only when it has a shape and a way; a named gap otherwise. Nothing is "to make" of which nobody can say how, nothing is
/// left out because it could not be built, and only what is on a line to make can take material.
#[kani::proof]
fn every_piece_has_one_place() {
    let (is_inside, is_built): (bool, bool) = (kani::any(), kani::any());
    let way = if kani::any() { Some(PART_WAYS[any_below(PART_WAYS.len())]) } else { None };
    let line = bom_line(is_inside, is_built, way);
    assert!((line == BomLine::Inside) == is_inside);
    assert!((line == BomLine::Buy) == (!is_inside && way == Some(PartWay::Bought)));
    assert!((line == BomLine::Make) == (!is_inside && is_built && way.is_some() && way != Some(PartWay::Bought)));
    assert!((line == BomLine::Unclear) == (!is_inside && is_built && way.is_none()));
    assert!((line == BomLine::NotBuilt) == (!is_inside && !is_built && way != Some(PartWay::Bought)));
}

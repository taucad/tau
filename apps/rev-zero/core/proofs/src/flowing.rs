use crate::protocol::{FlowMeasure, FlowWay, flow_seen};

/// A stream has a place exactly when there is an opening to leave by. Only what goes round a part pushes it along, and only
/// what goes through one costs pressure.
#[kani::proof]
#[kani::unwind(4)]
fn a_stream_goes_round_or_through() {
    let openings: usize = kani::any();
    let way = FlowWay::of(openings);
    let is_through = openings > 0;
    let is_placed: bool = kani::any();
    assert!(way.takes(is_placed) == (is_placed == is_through));
    let has = |what: FlowMeasure| way.measures().contains(&what);
    assert!(has(FlowMeasure::Fastest));
    assert!(has(FlowMeasure::PressureLoss) == is_through);
    assert!(has(FlowMeasure::Drag) != is_through && has(FlowMeasure::Lift) != is_through);
}

/// A picture shows all of the part and nothing outside of the box, for every size of either.
#[kani::proof]
fn a_picture_shows_all_of_the_part() {
    let [cells, first, last, before, behind]: [usize; 5] = kani::any();
    kani::assume(first <= last && last < cells);
    let [from, many] = flow_seen(cells, [first, last], [before, behind]);
    assert!(from <= first && many > last - from);
    assert!(many <= cells && from <= cells - many);
    // And as much round it as was asked for, where the box has it.
    assert!(from == 0 || first - from == before);
    assert!(from + many == cells || from + many - 1 - last == behind);
}

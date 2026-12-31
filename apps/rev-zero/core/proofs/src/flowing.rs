use crate::protocol::{FlowMeasure, FlowWay, flow_seen};

/// A stream has a place exactly when there is an opening to leave by. Only what goes round a part pushes it along, only what
/// goes through one costs pressure, and only what is shut in slows down with time.
#[kani::proof]
#[kani::unwind(4)]
fn a_flow_goes_one_way() {
    let [openings, streams, spins]: [usize; 3] = kani::any();
    let Some(way) = FlowWay::of(openings, streams, spins) else {
        // Something turns, and something also comes in or can leave.
        assert!(spins > 0 && (openings > 0 || streams > 0));
        return;
    };
    let (is_within, is_through) = (spins > 0, openings > 0);
    assert!(!(is_within && (is_through || streams > 0)));
    let is_placed: bool = kani::any();
    assert!(way.takes(is_placed) == (is_placed == is_through));
    assert!(way.is_over_time() == is_within);
    let has = |what: FlowMeasure| way.measures().contains(&what);
    assert!(has(FlowMeasure::Fastest));
    assert!(has(FlowMeasure::PressureLoss) == is_through);
    assert!(has(FlowMeasure::Left) == is_within);
    let is_round = !is_within && !is_through;
    assert!(has(FlowMeasure::Drag) == is_round && has(FlowMeasure::Lift) == is_round);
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

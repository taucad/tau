use crate::design::any_design;
use crate::protocol::*;

pub fn any_way() -> PartWay {
    match kani::any::<u8>() % 6 {
        0 => PartWay::Printing,
        1 => PartWay::Resin,
        2 => PartWay::SheetMetal,
        3 => PartWay::Machining,
        4 => PartWay::Woodworking,
        _ => PartWay::Bought,
    }
}

fn perhaps_a_way() -> Option<PartWay> {
    kani::any::<bool>().then(any_way)
}

/// What the person picked holds whatever else is said, and what the model says holds against its name, its material and the
/// project.
#[kani::proof]
fn the_person_goes_first_and_the_model_second() {
    let (picked, stated, is_standard, suits) = (perhaps_a_way(), perhaps_a_way(), kani::any(), kani::any());
    let way = way_of(picked, stated, is_standard, any_design(), |_| suits);
    assert!(picked.is_none() || way == picked);
    assert!(picked.is_some() || stated.is_none() || way == stated);
}

/// Where nobody says anything, a part is made in the project's way or not at all: a screw is never printed, a steel pin is
/// never printed, and a realistic design claims nothing.
#[kani::proof]
fn a_part_that_nobody_speaks_of_follows_the_project() {
    let (is_standard, design, suits) = (kani::any(), any_design(), kani::any());
    let way = way_of(None, None, is_standard, design, |_| suits);
    match way {
        Some(PartWay::Bought) => assert!(is_standard),
        Some(_) => assert!(!is_standard && suits && design_of_way(way) == design && design != Design::Realistic),
        None => assert!(!is_standard && (!suits || design == Design::Realistic)),
    }
}

/// The two tables of ways and designs agree, so no part is judged by the rules of another way.
#[kani::proof]
fn a_way_and_its_design_lead_to_each_other() {
    let (way, design) = (any_way(), any_design());
    assert_eq!(design_of_way(way_of_design(design)), design);
    assert!(way == PartWay::Bought || way_of_design(design_of_way(Some(way))) == Some(way));
    assert_eq!(design_of_way(Some(PartWay::Bought)), Design::Realistic);
}

/// Pieces that are one body are judged by a way that every made piece of it has. Two ways are never settled in favour of
/// one, and what is bought never decides.
#[kani::proof]
#[kani::unwind(5)]
fn a_body_is_judged_only_by_the_way_of_all_that_is_made() {
    let ways = [perhaps_a_way(), perhaps_a_way(), perhaps_a_way()];
    let made = |way: Option<PartWay>| design_of_way(way) != Design::Realistic;
    let together = way_together(ways);
    let (one, other): (usize, usize) = (kani::any(), kani::any());
    kani::assume(one < 3 && other < 3);
    match together {
        Ok(way) => assert!(!made(ways[one]) || ways[one] == way),
        Err(()) => {}
    }
    if made(ways[one]) && made(ways[other]) && ways[one] != ways[other] {
        assert!(together.is_err());
    }
    assert!(together != Ok(None) || !made(ways[one]));
}

/// Whatever is judged for its own way makes the whole model one that is judged, so its check is never left out.
#[kani::proof]
#[kani::unwind(4)]
fn no_part_that_is_judged_is_forgotten() {
    let (design, ways) = (any_design(), [any_way(), any_way()]);
    let judged = is_judged(design, ways);
    assert!(judged || !design_is_judged(design));
    assert!(judged || ways.iter().all(|way| !design_is_judged(design_of_way(Some(*way)))));
    let way = way_of(None, None, kani::any(), design, |_| kani::any());
    assert!(judged || !design_is_judged(design_of_way(way)));
}

/// The assistant has the rules of every way that a part has: the project's own, or besides them. Nobody gets rules that no
/// part is made by, and what is bought brings none.
#[kani::proof]
#[kani::unwind(4)]
fn every_way_that_is_judged_brings_its_rules() {
    let (goal, design, ways) = (any_design(), any_design(), [any_way(), any_way()]);
    let is_of = |way: PartWay| way != PartWay::Bought && design_of_way(Some(way)) == goal;
    let is_asked = is_of(ways[0]) || is_of(ways[1]);
    assert_eq!(is_besides(goal, design, ways), is_asked && goal != design);
}

/// Every way has a word of its own that leads back to it, so what a project keeps is read as it was picked.
#[kani::proof]
#[kani::unwind(16)]
fn a_word_leads_back_to_its_way() {
    let way = any_way();
    assert_eq!(PartWay::named(way.word()), Some(way));
}

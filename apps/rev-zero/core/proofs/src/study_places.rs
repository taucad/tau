use crate::study_rules::{self as rules, Has, Takes, Whose};

/// At rest there is an answer only when something is kept somewhere.
#[kani::proof]
fn nothing_kept_has_no_answer() {
    let (is_over_time, is_kept) = (kani::any(), kani::any());
    assert!(rules::has_answer(is_over_time, is_kept) || (!is_over_time && !is_kept));
    assert!(!rules::has_answer(false, false));
}

/// A stream that is no number, or runs along the surface, brings nothing in.
#[kani::proof]
fn only_a_stream_that_enters_comes_in() {
    let most: f64 = kani::any();
    kani::assume(most >= 0.0);
    assert!(!rules::comes_in(f64::NAN, most) && !rules::comes_in(0.0, most));
}

/// Air and radiation do not take the surface from each other, and every other hold is found both times. What only says how
/// warm a part is at the start never takes a place.
#[kani::proof]
fn air_and_radiation_share_a_surface() {
    let how = match kani::any::<u8>() % 4 {
        0 => Takes::Film,
        1 => Takes::Radiates,
        2 => Takes::Starts,
        _ => Takes::Other,
    };
    let without_radiation = rules::is_looked_for(how, Takes::Radiates);
    let without_film = rules::is_looked_for(how, Takes::Film);
    match how {
        Takes::Film => assert!(without_radiation && !without_film),
        Takes::Radiates => assert!(!without_radiation && without_film),
        Takes::Starts => assert!(!without_radiation && !without_film),
        Takes::Other => assert!(without_radiation && without_film),
    }
}

/// Every kind of cube has a number of its own, which is its place in the list, however many there are.
#[kani::proof]
fn a_kind_has_its_own_number() {
    let many: usize = kani::any();
    match rules::next_kind(many) {
        Some(number) => assert_eq!(usize::from(number), many),
        None => assert!(many > 255),
    }
}

/// The part that a cube has less of never gets more than half of it. For any two shares of a cube, also when somebody mixes them up.
#[kani::proof]
fn less_is_never_more_than_half() {
    let (much, less): (f64, f64) = (kani::any(), kani::any());
    kani::assume(much > 0.0 && much <= 1.0 && less > 0.0 && less <= 1.0);
    let step = rules::blend(much, less);
    assert!(2 * step <= rules::BLENDS);
}

/// A small piece is never halved again, so halving ends. A piece is taken whole only when all of it is in the place, or
/// when it is small and its middle is.
#[kani::proof]
fn halving_ends() {
    let (is_all, is_none, is_small, middle): (bool, bool, bool, bool) = (kani::any(), kani::any(), kani::any(), kani::any());
    let has = rules::has(is_all, is_none, is_small, || middle);
    assert!(!is_small || has != Has::Part);
    assert!(has != Has::Whole || is_all || (is_small && middle && !is_none));
    assert!(has != Has::Nothing || is_none || (is_small && !middle));
}

/// Of two parts that end flush exactly one has the face, so it is neither lost nor counted twice. What is touched, or lies
/// inside, belongs to nobody, whatever else takes it.
#[kani::proof]
fn a_shared_face_counts_once() {
    let first: bool = kani::any();
    let hidden = |is_first| rules::is_hidden(false, false, true, is_first);
    assert!(hidden(first) != hidden(!first));
    let (is_touched, is_inside, is_flush, is_first): (bool, bool, bool, bool) = (kani::any(), kani::any(), kani::any(), kani::any());
    let is_hidden = rules::is_hidden(is_touched, is_inside, is_flush, is_first);
    assert!(is_hidden || !(is_touched || is_inside));
    assert!(!is_hidden || is_touched || is_inside || is_flush);
    let is_taken = kani::any();
    let whose = rules::whose(is_hidden, is_taken);
    assert_eq!(whose == Whose::Nobodys, is_hidden);
    assert_eq!(whose == Whose::Rest, !is_hidden && !is_taken);
}

/// What touches faces the other part and is no further than the gap that counts. What is flush looks the same way, so
/// nothing is both.
#[kani::proof]
fn what_touches_is_near() {
    let (along, gap, beside, leans): (f64, f64, f64, f64) = (kani::any(), kani::any(), kani::any(), kani::any());
    let (touch, flush) = (rules::faces_touch(along, gap, beside, leans), rules::faces_are_flush(along, gap));
    assert!(!(touch && flush));
    assert!(!touch || (along < 0.0 && gap <= rules::TOUCHES));
    assert!(!flush || (along > 0.0 && gap <= rules::TOUCHES));
}

/// Two triangles that share an edge work it out from the same end, so a line through that edge is on one side of it for both.
#[kani::proof]
fn a_shared_edge_is_one_edge() {
    let (a, b): ([f64; 2], [f64; 2]) = (kani::any(), kani::any());
    kani::assume(a.iter().chain(&b).all(|v| !v.is_nan()));
    assert!(rules::in_order(a, b) == rules::in_order(b, a));
}

/// Of the edges of a triangle none or two go from one side of a line to the other, for any three corners, so whoever is
/// outside crosses an even number of them.
#[kani::proof]
fn a_triangle_closes() {
    let (corners, line): ([f64; 3], f64) = (kani::any(), kani::any());
    let across = (0..3).filter(|i| rules::spans(corners[*i], corners[(*i + 1) % 3], line)).count();
    assert!(across == 0 || across == 2);
    assert!(!rules::is_odd(across));
}

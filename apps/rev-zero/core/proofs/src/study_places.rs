use crate::study_rules::{self as rules, Has, Heard, Takes, Whose};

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

/// A tone that lasts longer is never heard less, one that is no number is not heard, and a closed hollow rings.
#[kani::proof]
fn what_lasts_longer_is_heard_as_well() {
    let rank = |lasts| match rules::heard(lasts) {
        Heard::Not => 0,
        Heard::Fades => 1,
        Heard::Rings => 2,
    };
    let (short, long): (f64, f64) = (kani::any(), kani::any());
    assert!(rank(None) == 2 && rank(Some(f64::NAN)) == 0);
    assert!(!(short <= long) || rank(Some(short)) <= rank(Some(long)));
    assert!((rank(Some(short)) == 0) == !(short >= rules::RINGS));
}

/// A finer grid is begun only when all of it fits, for any size.
#[kani::proof]
fn a_finer_grid_fits() {
    let (needs, room): (u64, u64) = (kani::any(), kani::any());
    assert_eq!(rules::has_room_for_finer(needs, room), 8 * u128::from(needs) <= u128::from(room));
}

/// Tones are settled only when two grids agree on how many there are and the lowest is near enough, which nothing unknown
/// and no wrong number is. That there are none takes three grids.
#[kani::proof]
fn tones_settle_on_two_grids_that_agree() {
    let (before, now, grids): (Option<usize>, usize, usize) = (kani::any(), kani::any(), kani::any());
    let (lowest, enough): (Option<f64>, f64) = (kani::any(), kani::any());
    if rules::is_settled(before, now, lowest, enough, grids) {
        assert!(before == Some(now));
        assert!(if now == 0 { grids >= 3 } else { matches!(lowest, Some(off) if off <= enough && !off.is_nan()) });
    }
    assert!(now == 0 || !rules::is_settled(before, now, None, enough, grids));
}

/// Parts are weighed one by one only when they fill at most a five-hundredth more than all of them do together. Whatever is
/// no number is not taken for that.
#[kani::proof]
fn nothing_is_weighed_twice() {
    let (apart, together): (f64, f64) = (kani::any(), kani::any());
    kani::assume(together >= 0.0 && together < 1e9);
    assert!(rules::counts_twice(apart, together) || apart <= together + together / 256.0);
    assert!(rules::counts_twice(f64::NAN, together) && rules::counts_twice(apart, f64::NAN));
}

/// What sinks, fills, or has an arm that is no number never counts as coming back.
#[kani::proof]
fn only_an_arm_turns_back() {
    let (arm, least): (f64, f64) = (kani::any(), kani::any());
    kani::assume(least >= 0.0);
    assert!(!rules::turns_back(None, least));
    assert!(!rules::turns_back(Some(arm), least) || arm > 0.0);
}

/// The search for the last angle it comes back from goes forward or closes in, so it ends, and it never leaves what is
/// known: every angle it tries is past one that it comes back from and before one that it does not.
#[kani::proof]
fn a_lean_is_closed_in_on() {
    let back: f64 = kani::any();
    let lost: Option<f64> = kani::any();
    kani::assume(back >= 0.0 && back <= 180.0 && lost.is_none_or(|lost| lost > back && lost <= 180.0));
    match rules::next_lean(back, lost) {
        Some(next) => assert!(next > back && next <= 180.0 && lost.is_none_or(|lost| next < lost)),
        None => assert!(lost.map_or(back == 180.0, |lost| lost - back <= 0.5)),
    }
}

/// A print comes off the bed above its foot and below its top.
#[kani::proof]
fn a_print_comes_off_on_the_way() {
    let high: f64 = kani::any();
    kani::assume(high > 1e-9 && high < 1e3);
    let loose = rules::loose_at(high);
    assert!(loose > 0.0 && loose <= high / 2.0);
    assert!(loose >= 2e-3 || loose == high / 2.0);
}

/// It always grows, and is done after as many steps as were allowed.
#[kani::proof]
fn a_print_is_done_in_time() {
    let layers: u32 = kani::any();
    let most = 24;
    let by = rules::grows_by(layers, most);
    assert!(by > 0 && u64::from(by) * u64::from(most) >= u64::from(layers));
}

/// No more cubes are solved for than were allowed, unless one layer is all there is.
#[kani::proof]
fn a_print_has_few_enough_cubes() {
    let (many, most): (f64, f64) = (kani::any(), kani::any());
    match rules::layers_until_loose(many, most) {
        4 => assert!(many <= most),
        2 => assert!(many / 8.0 <= most && !(many <= most)),
        layers => assert!(layers == 1),
    }
}

/// What is added for thinner layers is never less than nothing and never more than the whole change.
#[kani::proof]
fn thinner_layers_add_a_share() {
    let (thick, real): (f64, f64) = (kani::any(), kani::any());
    kani::assume(real > 0.0 && real.is_finite() && thick.is_finite());
    let share = rules::still_to_come(thick, real);
    assert!((0.0..=1.0).contains(&share));
}

/// Every share that is tried lies between one that is too little and one that is enough, so the search ends, and with one
/// that is enough. Without a reason to end there is always one to try.
#[kani::proof]
fn a_lighter_shape_is_looked_for_between_the_two() {
    let (fails, holds, guess, fine): (u32, u32, u32, u32) = kani::any();
    let is_close: bool = kani::any();
    kani::assume(fails <= holds && holds <= 1000);
    match rules::next_share(fails, holds, guess, fine, is_close) {
        Some(next) => assert!(!is_close && fails < next && next < holds),
        None => assert!(is_close || holds - fails <= (holds / fine.max(1)).max(1)),
    }
    kani::cover!(rules::next_share(fails, holds, guess, fine, is_close).is_some());
}

/// A knock is followed through at least two moments and at most as many as were allowed, each later than the last.
#[kani::proof]
fn a_knock_is_followed_to_its_end() {
    let (seconds, lowest, highest): (f64, f64, f64) = (kani::any(), kani::any(), kani::any());
    kani::assume(seconds > 1e-9 && seconds < 1e4 && lowest > 1e-3 && lowest <= highest && highest < 1e9);
    let (step, many) = rules::follows(seconds, lowest, highest);
    assert!(step > 0.0 && step.is_finite());
    assert!((2..=rules::MOMENTS).contains(&many));
}

/// Nothing is said of a part that is shaken as fast as its last tone or faster, and what is said is never less than nothing.
#[kani::proof]
fn only_slow_shaking_is_judged() {
    let (missing, ratio): (f64, f64) = (kani::any(), kani::any());
    kani::assume((0.0..=1.0).contains(&missing) && ratio >= 0.0);
    match rules::left_out(missing, ratio) {
        Some(off) => assert!(ratio < 0.9 && off >= 0.0 && off < 5.0),
        None => assert!(!(ratio < 0.9)),
    }
    assert!(rules::left_out(missing, f64::NAN).is_none());
}

#[kani::proof]
fn a_knock_leaves_out_a_share() {
    let missing: f64 = kani::any();
    kani::assume(missing >= 0.0);
    assert!(rules::left_out_of_a_knock(missing).map_or(missing > 1.0, |off| (0.0..=0.77).contains(&off)));
    assert!(rules::left_out_of_a_knock(f64::NAN).is_none());
}

/// It always loses some of its swing, so shaking it at a tone never swings it without end.
#[kani::proof]
fn a_swing_always_fades() {
    let share = rules::usual_damping(kani::any());
    assert!(share >= 0.01);
}

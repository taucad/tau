//! What a pin carries against what it may: that nothing passes without numbers, that a failure is sure, and what the amperes of a
//! way are. That a way of any length carries no more than is said here is `carries_no_more` in `specs/electronics/Moments.lean`.
use crate::any_below;
use crate::protocol::circuit::*;
use crate::protocol::pin_current::*;
use crate::protocol::wiring_rules::worse;
use crate::wiring_rules::{a_circuit, ONE, PART, PIN};

fn any_most() -> Most {
    Most { met: kani::any(), above: kani::any() }
}

/// A limit passes only where nothing is beyond it, and fails only where something beyond it surely occurs. What nobody says is
/// never a pass.
#[kani::proof]
fn a_pin_passes_only_below_its_limit() {
    let (limit, most): (Option<f64>, Most) = (kani::any(), any_most());
    match carries(limit, most) {
        Stands::Passed => assert!(limit.zip(most.above).is_some_and(|(limit, above)| above <= limit)),
        Stands::Failed => assert!(limit.is_some_and(|limit| most.met > limit)),
        Stands::NotKnown => assert!(limit.zip(most.above).is_none_or(|(limit, above)| !(above <= limit))),
    }
    kani::cover!(carries(limit, most) == Stands::Passed);
}

/// A sum is never less than either of its parts, and is not known as soon as one of them is not.
#[kani::proof]
fn a_sum_hides_nothing() {
    let (sum, more): (Option<f64>, Option<f64>) = (kani::any(), kani::any());
    let is_some_amperes = |one: Option<f64>| one.is_none_or(|one| one >= 0.0 && one.is_finite());
    kani::assume(is_some_amperes(sum) && is_some_amperes(more));
    match added(sum, more) {
        None => assert!(sum.is_none() || more.is_none()),
        Some(all) => assert!(sum.is_some_and(|one| all >= one) && more.is_some_and(|one| all >= one)),
    }
}

/// The smaller of two bounds is one of them, and known where one is.
#[kani::proof]
fn a_lesser_bound_is_one_of_them() {
    let (one, other): (Option<u8>, Option<u8>) = (kani::any(), kani::any());
    let (one, other) = (one.map(f64::from), other.map(f64::from));
    let got = lesser(one, other);
    assert!(got == one || got == other);
    assert!(got.is_some() == (one.is_some() || other.is_some()));
    assert!([one, other].into_iter().flatten().all(|bound| got.is_some_and(|got| got <= bound)));
}

/// What flows through ohms at the most uses up all the volts, so nothing more can flow. Without ohms it is not known.
#[kani::proof]
#[kani::solver(cadical)]
fn no_more_goes_through() {
    let (volts, ohms) = (f64::from(kani::any::<i8>() >> 3), f64::from(kani::any::<u8>() >> 4));
    match through(volts, ohms) {
        Some(amperes) => assert!(amperes >= 0.0 && amperes.is_finite() && amperes * ohms >= volts),
        None => assert!(ohms == 0.0 && volts > 0.0),
    }
}

/// What surely flows is no more than the stated current, leaves the diodes what they keep, and is nought where there is no room.
#[kani::proof]
#[kani::solver(cadical)]
fn what_surely_flows_has_room() {
    let (volts, kept) = (f64::from(kani::any::<i8>() >> 3), f64::from(kani::any::<u8>() >> 4));
    let (ohms, amperes) = (f64::from(kani::any::<u8>() >> 4), if kani::any() { f64::INFINITY } else { f64::from(kani::any::<u8>() >> 4) });
    let got = surely(volts, kept, ohms, amperes);
    assert!(got >= 0.0 && got.is_finite() && got <= amperes);
    assert!(got == 0.0 || kept + got * ohms <= volts);
    kani::cover!(got > 0.0);
}

/// Whether the rule takes nothing exactly when each loaded pin is within its limit, each way, and so are the loaded pins of each
/// part together. A pin with nothing on it is never told of, and one that is alone is not told of twice.
#[kani::proof]
#[kani::unwind(5)]
fn no_pin_passes_beyond_its_limit() {
    const MILLIAMPERES: [f64; 3] = [0.0, 1.0, 3.0];
    let amperes = || MILLIAMPERES[any_below(3)];
    let maybe = || if kani::any() { Some(amperes()) } else { None };
    let pins = vec![Pin { part: 0, current_most: maybe(), ..PIN }, Pin { part: any_below(2) as u32, current_most: maybe(), ..PIN }];
    let parts = vec![Part { pins_current_most: maybe(), ..PART }, Part { pins_current_most: maybe(), ..PART }];
    let circuit = a_circuit(parts, pins, Vec::new(), Vec::new(), None);
    let most = || Most { met: 0.0, above: maybe() };
    let carried = [0, 1].map(|pin| Carried { pin, is_loaded: kani::any(), most: [most(), most()] });
    let surely = amperes();
    let (mut stands, mut told) = (Stands::Passed, [0u8; 2]);
    pin_current(&circuit, &carried, |_| [Most { met: surely, above: None }, Most::UNKNOWN], &mut |here: Stands, pin: u32, other: Option<u32>, _: Option<[f64; 2]>| {
        assert!(here != Stands::Passed && carried[pin as usize].is_loaded);
        told[usize::from(other.is_some())] += 1;
        stands = worse(stands, here);
    });
    if stands == Stands::Passed {
        for one in carried.iter().filter(|one| one.is_loaded) {
            let limit = circuit.pins[one.pin as usize].current_most;
            assert!(one.most.iter().all(|most| limit.zip(most.above).is_some_and(|(limit, above)| above <= limit)));
        }
    }
    let is_pair = carried[0].is_loaded && carried[1].is_loaded && circuit.pins[1].part == 0;
    if is_pair && told[1] == 0 {
        let limit = circuit.parts[0].pins_current_most;
        for way in 0..2 {
            let above = carried[0].most[way].above.zip(carried[1].most[way].above);
            assert!(limit.zip(above).is_some_and(|(limit, (one, other))| one + other <= limit));
        }
        assert!(limit.is_some_and(|limit| surely <= limit));
    }
    assert!(is_pair || told[1] == 0);
    kani::cover!(is_pair && stands == Stands::Passed);
    kani::cover!(stands == Stands::Failed);
}

const METALS: usize = 3;

fn some_through(volts: f64, _: f64) -> Option<f64> {
    if volts <= 0.0 {
        Some(0.0)
    } else if kani::any() {
        Some(1.0)
    } else {
        None
    }
}

fn some_surely(_: f64, _: f64, _: f64, _: f64) -> f64 {
    if kani::any() { 1.0 } else { 0.0 }
}

/// A pin whose rails are the metals 1 and 2, on the metal 0 with these laws of other parts.
fn carried_on<const LAWS: usize>(laws: [Law; LAWS]) -> [Most; 2] {
    let bounds: [Bound; METALS] = [0; METALS].map(|_| Bound { least: Some(0.0), most: if kani::any() { Some(1.0) } else { None } });
    let got = along(&[0, 1, 2], |_| false, &laws, &bounds, 0, |from: u32, to: u32| {
        assert!(from < METALS as u32 && to < METALS as u32);
        if kani::any() { Some(1.0) } else { None }
    });
    assert!(got.iter().all(|most| most.met >= 0.0 && most.above.is_none_or(|above| above >= 0.0)));
    got
}

fn a_law(a: u32, b: u32, form: Form) -> Law {
    let sort = if matches!(form, Form::Takes(_)) { Sort::Load } else { Sort::Edge };
    Law { part: 0, a, b, form, sort, when: When::Always }
}

const OWN: Form = Form::Drives { ohms: ONE, low: 2 };

fn any_form() -> Form {
    match any_below(5) {
        0 => Form::Resists(ONE),
        1 => Form::Passes { volts: ONE, amperes: 1.0, softness: 1.0 },
        2 => Form::Switches { is_closed: kani::any() },
        3 => Form::Takes([0.0, 1.0]),
        _ => Form::Feeds { volts: ONE, ohms: ONE },
    }
}

/// Whatever one thing lies wherever between the metals, the way from the pin ends and reaches outside no list. What gives by itself
/// at the pin is "not known", and nothing at the pin is nothing carried.
#[kani::proof]
#[kani::unwind(4)]
#[kani::stub(crate::protocol::pin_current::through, some_through)]
#[kani::stub(crate::protocol::pin_current::surely, some_surely)]
fn one_thing_at_a_pin() {
    let (a, b, form) = (any_below(METALS) as u32, any_below(METALS) as u32, any_form());
    let got = carried_on([a_law(0, 1, OWN), a_law(a, b, form)]);
    let is_there = (a == 0) != (b == 0);
    if !is_there {
        assert!(got == [Most { met: 0.0, above: Some(0.0) }; 2]);
    } else if matches!(form, Form::Feeds { .. }) {
        assert!(got == [Most::UNKNOWN; 2]);
    }
    kani::cover!(got[0].met > 0.0);
    kani::cover!(got[1].met > 0.0);
}

/// A way goes on through a second part to the ground or to the other rail. Each has a proof of its own, as the prover needs more
/// than a minute for one.
fn two_parts(second: Form, a: u32, b: u32) -> [Most; 2] {
    // The pin's own rails are both the metal 2, so that nothing else is at the metal between.
    carried_on([a_law(0, 2, OWN), a_law(0, 1, Form::Resists(ONE)), a_law(a, b, second)])
}

#[kani::proof]
#[kani::unwind(4)]
#[kani::stub(crate::protocol::pin_current::through, some_through)]
#[kani::stub(crate::protocol::pin_current::surely, some_surely)]
fn a_way_goes_on_through_ohms() {
    let got = two_parts(Form::Resists(ONE), 1, 2);
    kani::cover!(got[0].met > 0.0 && got[1].met > 0.0);
}

/// Up a diode nothing surely goes, and down it something may.
#[kani::proof]
#[kani::unwind(4)]
#[kani::stub(crate::protocol::pin_current::through, some_through)]
#[kani::stub(crate::protocol::pin_current::surely, some_surely)]
fn a_way_goes_one_way_through_a_diode() {
    let got = two_parts(Form::Passes { volts: ONE, amperes: 1.0, softness: 1.0 }, 2, 1);
    assert!(got[0].met == 0.0);
    kani::cover!(got[1].met > 0.0);
}

/// A way that ends at a load carries no more than the load takes, and gets nothing back from it.
#[kani::proof]
#[kani::unwind(4)]
#[kani::stub(crate::protocol::pin_current::through, some_through)]
#[kani::stub(crate::protocol::pin_current::surely, some_surely)]
fn a_way_ends_at_a_load() {
    let got = two_parts(Form::Takes([0.0, 1.0]), 1, 2);
    assert!(got[0].met == 0.0 && got[0].above.is_some_and(|above| above <= 1.0));
    assert!(got[1] == Most { met: 0.0, above: Some(0.0) });
}

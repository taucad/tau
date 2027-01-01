//! Proofs of `core/src/protocol/weight.rs`.

use crate::protocol::*;

fn any_part() -> PartWeight {
    match kani::any::<u8>() {
        0 => PartWeight::Unknown,
        1 => PartWeight::Assumed { micrograms: kani::any() },
        2 => PartWeight::Given { micrograms: kani::any() },
        _ => PartWeight::Stated { micrograms: kani::any() },
    }
}

fn any_sum() -> WeightSum {
    WeightSum { micrograms: kani::any(), assumed: kani::any(), stated: kani::any(), unknown: kani::any() }
}

/// Whether what is said of a sum owns up to an assumption, and to a part that is missing.
fn admits(claim: WeightClaim) -> (bool, bool) {
    match claim {
        WeightClaim::Exact => (false, false),
        WeightClaim::Assumed => (true, false),
        WeightClaim::AtLeast { assumed } => (assumed, true),
        WeightClaim::Nothing => (false, true),
    }
}

/// The start of the induction: nothing is known of no parts.
#[kani::proof]
fn no_parts_have_no_weight() {
    assert!(WeightSum::default() == WeightSum { micrograms: 0, assumed: 0, stated: 0, unknown: 0 });
    assert!(weight_claim(WeightSum::default()) == WeightClaim::Nothing);
}

/// The step: from any sum, adding any part keeps what was assumed or missing, and adds its own. With the start, that holds
/// for any number of parts. No part takes weight away.
#[kani::proof]
fn a_part_leaves_its_mark_on_the_sum() {
    let (sum, part) = (any_sum(), any_part());
    let next = sum.with(part);
    assert!((next.assumed > 0) == (sum.assumed > 0 || matches!(part, PartWeight::Assumed { .. })));
    assert!((next.stated > 0) == (sum.stated > 0 || matches!(part, PartWeight::Stated { .. } | PartWeight::Given { .. })));
    assert!((next.unknown > 0) == (sum.unknown > 0 || part == PartWeight::Unknown));
    let own = match part {
        PartWeight::Given { micrograms } | PartWeight::Stated { micrograms } | PartWeight::Assumed { micrograms } => micrograms,
        PartWeight::Unknown => 0,
    };
    assert!(next.micrograms == sum.micrograms.checked_add(own).unwrap_or(u64::MAX));
}

/// A sum is called exact only if every part was stated, and whatever is assumed or missing is said. `Nothing` stands for
/// no known part at all, so there is no number to qualify.
#[kani::proof]
fn a_claim_hides_nothing() {
    let sum = any_sum();
    let claim = weight_claim(sum);
    let known = sum.assumed > 0 || sum.stated > 0;
    assert!((claim == WeightClaim::Nothing) == !known);
    assert!((claim == WeightClaim::Exact) == (sum.stated > 0 && sum.assumed == 0 && sum.unknown == 0));
    if known {
        assert!(admits(claim) == (sum.assumed > 0, sum.unknown > 0));
    }
}

/// Two parts come to the same in either order, so by swapping neighbours any number of them do.
#[kani::proof]
fn the_order_of_parts_does_not_matter() {
    let (sum, a, b) = (any_sum(), any_part(), any_part());
    assert!(sum.with(a).with(b) == sum.with(b).with(a));
}

/// What the app calls is the sum that the steps above are about.
#[kani::proof]
#[kani::unwind(4)]
fn parts_are_added_one_by_one() {
    let (a, b, c) = (any_part(), any_part(), any_part());
    assert!(weight_together(vec![a, b, c]) == WeightSum::default().with(a).with(b).with(c));
}

/// Only a volume and a density above nothing give a weight, and it is never nothing.
#[kani::proof]
fn a_weight_comes_from_a_real_volume_and_density() {
    let (volume, density): (f64, f64) = (kani::any(), kani::any());
    if let Some(weight) = micrograms(volume, density) {
        assert!(volume > 0.0 && density > 0.0);
        assert!(weight >= 1);
    }
}

/// Under a kilogram, what is shown is within half a step of the weight, and within one part in a hundred from five grams up.
/// Nothing that is shown as a number is shown as 0, and a thousand grams are a kilogram.
#[kani::proof]
#[kani::solver(cadical)]
fn a_small_weight_is_shown_as_it_is() {
    let weight: u32 = kani::any();
    let (count, step) = match weight_shown(u64::from(weight)) {
        WeightShown::Trace => return assert!(weight < 50_000),
        WeightShown::TenthsOfGram { count } => {
            assert!(count >= 1 && count < 1_000);
            (count, 100_000)
        }
        WeightShown::Grams { count } => {
            assert!(count >= 100 && count < 1_000);
            (count, 1_000_000)
        }
        WeightShown::HundredthsOfKilogram { count } => return assert!(weight >= 999_500_000 && count >= 100),
    };
    assert!((count * step).abs_diff(weight) <= step / 2);
    assert!(weight < 5_000_000 || step / 2 <= weight / 100);
}

/// From a kilogram up it is within half a step too. A weight is `whole` steps and a `rest`, so how far off it is depends on
/// the rest alone, and the prover is not asked to divide.
#[kani::proof]
fn a_large_weight_is_shown_as_it_is() {
    let (whole, rest): (u64, u64) = (kani::any(), kani::any());
    // What a division by a step gives.
    kani::assume(rest < COARSE && whole <= u64::MAX / COARSE);
    let count = up_or_down(whole, rest);
    if count == whole {
        assert!(rest * 2 < COARSE);
    } else {
        assert!(count == whole + 1 && (COARSE - rest) * 2 <= COARSE);
    }
}

/// A part is never more than its shape full of material, nor more than was taken for it, whatever the estimates say.
/// Without an estimate it is its shape.
#[kani::proof]
fn a_part_takes_at_least_what_is_in_it() {
    let (solid, in_part, bought) = (kani::any(), kani::any(), kani::any());
    let (made, taken) = weighed(solid, in_part, bought);
    assert!(made <= solid && made <= taken);
    assert!(in_part.is_some() || made == solid);
    assert!(bought.is_some() || taken == made);
}

/// The most things of the tree that the next proof weighs.
const THINGS: usize = 5;

/// Which weights are in a sum, a bit for each: what a thing gives, and after those what its shape weighs. `None` when nobody
/// knows one of them, as `plus` in `specs/warehouse-lean/Weight.lean` has it.
type Counted = Option<u16>;

/// Two sums together. No weight is in both.
fn plus(a: Counted, b: Counted) -> Counted {
    let (a, b) = (a?, b?);
    assert!(a & b == 0);
    Some(a | b)
}

/// Any tree of things that hold things, each with a mass or none and a shape or none, weighs the same in the app as by the
/// recursion that Lean proves the laws of (`weigh` in `specs/warehouse-lean/Weight.lean`). The app has only the shapes, in a
/// list: it asks for each whose mass counts, takes every such mass once, and adds what the other shapes weigh. The same
/// weights are in both sums and each is there once, so by the proofs above both come to the same. A thing with nothing drawn
/// in it is not in the app's list, so it weighs nothing whatever it gives, as one that is hidden always did.
#[kani::proof]
#[kani::unwind(7)]
#[kani::solver(cadical)]
fn a_given_mass_counts_once_for_all_that_is_in_it() {
    // Each thing comes after the one that holds it. The first holds all.
    let holder: [usize; THINGS] = kani::any();
    let masses: [Option<u64>; THINGS] = kani::any();
    // Whether it has a shape, and whether that has a material.
    let (is_shape, is_known): ([bool; THINGS], [bool; THINGS]) = (kani::any(), kani::any());
    for thing in 1..THINGS {
        kani::assume(holder[thing] < thing);
    }
    let (mass_of, shape_of) = (|thing: usize| 1_u16 << thing, |thing: usize| 1_u16 << (THINGS + thing));

    let mut inside: [Counted; THINGS] = [Some(0); THINGS];
    let mut is_drawn = is_shape;
    for thing in (0..THINGS).rev() {
        let own = if is_shape[thing] { is_known[thing].then_some(shape_of(thing)) } else { Some(0) };
        // What is inside becomes what the thing weighs with it.
        inside[thing] = match masses[thing] {
            _ if !is_drawn[thing] => Some(0),
            Some(mass) if mass > 0 => Some(mass_of(thing)),
            _ => plus(own, inside[thing]),
        };
        if thing > 0 {
            inside[holder[thing]] = plus(inside[holder[thing]], inside[thing]);
            is_drawn[holder[thing]] |= is_drawn[thing];
        }
    }

    let (mut counted, mut is_unknown) = (0, false);
    for thing in 0..THINGS {
        if !is_shape[thing] {
            continue;
        }
        // It and those around it, with nothing given after the outermost.
        let (mut around, mut given) = ([thing; THINGS], [None; THINGS]);
        given[0] = masses[thing];
        for step in 1..THINGS {
            let inner = around[step - 1];
            if inner > 0 {
                around[step] = holder[inner];
                given[step] = masses[holder[inner]];
            } else {
                around[step] = 0;
            }
        }
        match weight_given(given) {
            Some((place, micrograms)) => {
                let by = around[place];
                assert!(micrograms > 0 && masses[by] == Some(micrograms));
                // Shapes with the same answer are one row.
                counted |= mass_of(by);
            }
            None if is_known[thing] => counted |= shape_of(thing),
            None => is_unknown = true,
        }
    }
    // An unknown is said, and never passes for nothing.
    assert!(is_unknown == inside[0].is_none());
    assert!(inside[0].is_none_or(|whole| whole == counted));
    kani::cover!(!is_unknown && counted.count_ones() == 3);
}

/// Every mass that a file can give in USD's own type becomes the nearest whole microgram, and only one above nought is
/// given. Checked with whole numbers, not with those that the rule itself counts in.
#[kani::proof]
#[kani::solver(kissat)]
fn a_given_mass_is_the_nearest_microgram() {
    let written: f32 = kani::any();
    let given = mass_given(f64::from(written));
    if written.is_nan() || written.is_infinite() || written <= 0.0 {
        return assert!(given.is_none());
    }
    // `written` is `digits` times two to the power of `power - 149`.
    let (bits, power) = (written.to_bits(), (written.to_bits() >> 23).saturating_sub(1));
    let digits = if bits >> 23 == 0 { bits } else { bits & 0x7f_ffff | 0x80_0000 };
    // Below two to the power of 54.
    let nano = u64::from(digits) * 1_000_000_000;
    if power >= 149 {
        // Whole kilograms, from eight thousand tonnes up. What no longer fits is taken for as much as does.
        let doubled = power - 149;
        let exact = if doubled <= nano.leading_zeros() { nano << doubled } else { u64::MAX };
        return assert!(given == Some(exact));
    }
    let fraction = 149 - power;
    // From 56 on it is less than half a microgram. A half goes up.
    let nearest = if fraction < 56 { (nano + (1 << (fraction - 1))) >> fraction } else { 0 };
    assert!(given.unwrap_or(0) == nearest);
}

/// Whatever is written, and in whatever unit: what is given is above nought.
#[kani::proof]
fn a_mass_of_nought_is_not_given() {
    let kilograms: f64 = kani::any();
    if let Some(micrograms) = mass_given(kilograms) {
        assert!(kilograms > 0.0 && micrograms > 0);
    }
    assert!(weight_given([mass_given(0.0), Some(0), None]).is_none());
}

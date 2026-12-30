//! Proofs of `core/src/protocol/weight.rs`.

use crate::protocol::*;

fn any_part() -> PartWeight {
    match kani::any::<u8>() {
        0 => PartWeight::Unknown,
        1 => PartWeight::Assumed { micrograms: kani::any() },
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
    assert!((next.stated > 0) == (sum.stated > 0 || matches!(part, PartWeight::Stated { .. })));
    assert!((next.unknown > 0) == (sum.unknown > 0 || part == PartWeight::Unknown));
    let own = match part {
        PartWeight::Stated { micrograms } | PartWeight::Assumed { micrograms } => micrograms,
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

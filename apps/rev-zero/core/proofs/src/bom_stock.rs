//! What a piece takes, and what all take together. `specs/bom-lean/Stock.lean` has the sums and the rounding for numbers of any
//! size.

use crate::any_below;
use crate::protocol::*;

fn any_way() -> PartWay {
    PART_WAYS[any_below(PART_WAYS.len())]
}

fn any_piece() -> StockPiece {
    StockPiece { bought: kani::any(), sides: kani::any(), flat: kani::any() }
}

/// Only what is bought takes nothing. Whatever is made takes something of the form that its way has, or it is said that nobody
/// can say how much: no way is left without an answer, and no measure is taken from another way.
#[kani::proof]
fn only_what_is_bought_takes_nothing() {
    let (way, piece) = (any_way(), any_piece());
    let need = stock_need(way, &piece);
    assert!((need == StockNeed::Nothing) == (way == PartWay::Bought));
    match way {
        PartWay::Bought => {}
        PartWay::Printing | PartWay::Resin => match piece.bought {
            Some(cubic_mm) => assert!(need == StockNeed::Bulk { cubic_mm }),
            None => assert!(need == StockNeed::Unknown),
        },
        PartWay::SheetMetal => assert!(matches!(need, StockNeed::Plate { .. }) == piece.flat.is_some() && (piece.flat.is_some() || need == StockNeed::Unknown)),
        PartWay::Machining => assert!(matches!(need, StockNeed::Block { .. } | StockNeed::Unknown)),
        PartWay::Woodworking => match piece.sides {
            Some(sides) => assert!(need == StockNeed::Wood { sides }),
            None => assert!(need == StockNeed::Unknown),
        },
    }
}

/// A block holds its part with the allowance on both ends of every side, is no more than a millimetre larger than that,
/// and is in whole millimetres. A sheet is the box around the flat pattern with the longer side as its length. Where the
/// number cannot hold a block, nobody says a smaller one.
#[kani::proof]
fn a_block_and_a_sheet_hold_their_part() {
    let piece = any_piece();
    match (piece.sides, stock_need(PartWay::Machining, &piece)) {
        (Some(sides), StockNeed::Block { sides: block }) => {
            let at = any_below(3);
            let least = u64::from(sides[at]) + 2 * u64::from(BLOCK_ALLOWANCE);
            assert!(u64::from(block[at]) >= least && u64::from(block[at]) - least < 10 && block[at] % 10 == 0);
        }
        (Some(sides), StockNeed::Unknown) => assert!(sides.into_iter().any(|side| side > u32::MAX - 2 * BLOCK_ALLOWANCE - 10)),
        (None, StockNeed::Unknown) => {}
        _ => unreachable!(),
    }
    match (piece.flat, stock_need(PartWay::SheetMetal, &piece)) {
        (Some([a, b, c]), StockNeed::Plate { thick, long, wide }) => {
            assert!(thick == c && wide <= long && (long == a && wide == b || long == b && wide == a));
        }
        (None, StockNeed::Unknown) => {}
        _ => unreachable!(),
    }
}

/// What a need adds to its line: nothing for what is bought or sawn, something missing for what nobody can say, and else its
/// amount. What rests on an assumed material is never called sure.
#[kani::proof]
fn a_need_is_in_its_sum() {
    let is_assumed: bool = kani::any();
    let need = stock_need(any_way(), &any_piece());
    let part = stock_part(&need, is_assumed);
    assert!(part.is_none() == matches!(need, StockNeed::Nothing | StockNeed::Wood { .. }));
    assert!((part == Some(StockPart::Missing)) == (need == StockNeed::Unknown));
    assert!(!is_assumed || !matches!(part, Some(StockPart::Sure(_))));
    match need {
        StockNeed::Bulk { cubic_mm } => assert!(part == Some(StockPart::Guess(cubic_mm))),
        StockNeed::Plate { long, wide, .. } => {
            let area = u64::from(long) * u64::from(wide);
            assert!(part == Some(if is_assumed { StockPart::Guess(area) } else { StockPart::Sure(area) }));
        }
        StockNeed::Block { .. } => assert!(part == Some(StockPart::Guess(1))),
        _ => {}
    }
}

fn any_part() -> StockPart {
    match any_below(3) {
        0 => StockPart::Sure(kani::any()),
        1 => StockPart::Guess(kani::any()),
        _ => StockPart::Missing,
    }
}

/// One more thing in a sum of any state: what is known of it is added exactly, and what cannot be added, because nobody can
/// say it or because the number would not hold it, is counted as missing. A sum never goes down, and one that misses
/// something never says that it is whole.
#[kani::proof]
fn one_more_never_hides() {
    let sum = StockSum { amount: kani::any(), sure: kani::any(), guessed: kani::any(), missing: kani::any() };
    let part = any_part();
    let next = sum.with(part);
    assert!(next.amount >= sum.amount && next.missing >= sum.missing && next.sure >= sum.sure && next.guessed >= sum.guessed);
    match part {
        StockPart::Missing => assert!(next.amount == sum.amount && next.missing > 0),
        StockPart::Sure(amount) | StockPart::Guess(amount) => match sum.amount.checked_add(amount) {
            Some(total) => assert!(next.amount == total && next.missing == sum.missing),
            None => assert!(next.amount == sum.amount && next.missing > 0),
        },
    }
    let claim = stock_claim(next);
    assert!(next.missing == 0 || matches!(claim, StockClaim::AtLeast { .. } | StockClaim::Nothing));
    assert!(next.guessed == 0 || !matches!(claim, StockClaim::Exact | StockClaim::Nothing));
    assert_eq!(claim == StockClaim::Exact, next.sure > 0 && next.guessed == 0 && next.missing == 0);
    kani::cover!(matches!(part, StockPart::Sure(_)) && next.missing > sum.missing);
}

/// Four things from nothing (`sum_is`, `exact_iff`, `never_overstated_as_known` of `Stock.lean`): the sum is no more than what
/// is known, it is that when nothing is missing and the number holds it, and it is called exact only when every amount was
/// measured. `one_more_never_hides` carries this to any number of things.
#[kani::proof]
fn a_sum_says_how_sure_it_is() {
    let parts: [StockPart; 4] = std::array::from_fn(|_| any_part());
    let (mut sum, mut known, mut all_sure, mut none_missing) = (StockSum::default(), 0u128, true, true);
    for part in parts.into_iter() {
        sum = sum.with(part);
        match part {
            StockPart::Sure(amount) => known += u128::from(amount),
            StockPart::Guess(amount) => {
                known += u128::from(amount);
                all_sure = false;
            }
            StockPart::Missing => {
                all_sure = false;
                none_missing = false;
            }
        }
    }
    assert!(u128::from(sum.amount) <= known && sum.sure + sum.guessed + sum.missing == 4);
    if none_missing && known <= u128::from(u64::MAX) {
        assert!(u128::from(sum.amount) == known && sum.missing == 0);
    }
    if stock_claim(sum) == StockClaim::Exact {
        assert!(all_sure && u128::from(sum.amount) == known);
    }
    if !none_missing {
        assert!(matches!(stock_claim(sum), StockClaim::AtLeast { .. } | StockClaim::Nothing));
    }
}

/// No number of pieces, size of pack, value or step makes the rounding fail: for every number that the app can hold.
#[kani::proof]
fn rounding_never_fails() {
    let _ = packs_for(kani::any(), kani::any());
    let _ = round_up(kani::any(), kani::any());
    let _ = grams_to_buy(kani::any());
    let _ = stock_micrograms(kani::any(), kani::any());
}

/// The packs hold all the pieces, and one pack less would not (`packs_enough` of `Stock.lean`, which has it for every
/// number). The bound is counts and packs below 4,096; `rounding_never_fails` has that no larger number fails.
#[kani::proof]
fn packs_hold_all_the_pieces() {
    let (count, pack): (u32, u32) = kani::any();
    kani::assume(count < 1 << 12 && pack < 1 << 12);
    let packs = u64::from(packs_for(count, pack));
    let size = u64::from(if pack == 0 { 1 } else { pack });
    assert!(packs * size >= u64::from(count));
    assert!(count == 0 || (packs - 1) * size < u64::from(count));
    assert!(packs_for(count, 1) == count && packs_for(count, 0) == count);
}

/// A number that is shown in a coarser unit is enough and not a whole step too much (`roundUp_enough`, `roundUp_least`).
/// The bound is values and steps below 4,096.
#[kani::proof]
fn what_is_shown_is_enough() {
    let (value, step): (u32, u32) = kani::any();
    kani::assume(value < 1 << 12 && step < 1 << 12);
    let steps = round_up(u64::from(value), step);
    let size = u64::from(if step == 0 { 1 } else { step });
    assert!(steps * size >= u64::from(value));
    assert!(value == 0 || (steps - 1) * size < u64::from(value));
}

/// Grams to buy are never too few, and never a whole gram too many. The bound is weights below 2^32 micrograms, which is
/// 4.29 kilograms; `rounding_never_fails` has that no larger weight fails, and `roundUp_enough` of `Stock.lean` has every
/// number.
#[kani::proof]
#[kani::solver(cadical)]
fn grams_are_never_too_few() {
    const GRAM: u64 = 1_000_000;
    let micrograms: u64 = kani::any();
    kani::assume(micrograms < 1 << 32);
    let grams = grams_to_buy(micrograms);
    assert!(grams * GRAM >= micrograms);
    assert!(micrograms == 0 || (grams - 1) * GRAM < micrograms);
}

/// How a sum is spoken of is what its counts say: nothing when nothing is in it, "at least" when something is missing,
/// "about" when something rests on what is usual, and exact otherwise. "At least" says too whether the rest is a guess.
#[kani::proof]
fn a_claim_is_what_the_counts_say() {
    let sum = StockSum { amount: kani::any(), sure: kani::any(), guessed: kani::any(), missing: kani::any() };
    let claim = stock_claim(sum);
    assert_eq!(claim == StockClaim::Nothing, sum.sure == 0 && sum.guessed == 0);
    assert_eq!(claim == StockClaim::Exact, sum.sure > 0 && sum.guessed == 0 && sum.missing == 0);
    assert_eq!(claim == StockClaim::Guess, sum.guessed > 0 && sum.missing == 0);
    assert_eq!(claim == StockClaim::AtLeast { guess: true }, sum.guessed > 0 && sum.missing > 0);
    assert_eq!(claim == StockClaim::AtLeast { guess: false }, sum.sure > 0 && sum.guessed == 0 && sum.missing > 0);
}

/// A weight is the volume times the density, for volumes to a sixteenth of a cubic metre and densities to 65,535 kg/m3.
/// Above them it is the same `checked_mul`, which gives `None` where the number does not hold it. Kani does not finish on all 96 bits.
#[kani::proof]
fn a_weight_is_volume_times_density() {
    let (cubic_mm, density): (u64, u32) = (kani::any(), kani::any());
    kani::assume(cubic_mm < 1 << 26 && density < 1 << 16);
    assert!(stock_micrograms(cubic_mm, density) == Some(cubic_mm * u64::from(density)));
}

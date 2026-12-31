//! How far the values of a program can go, whatever a person asks of them. The reader needs it before a wave goes to a servo.
//!
//! Proved in `core/proofs/src/electronics_usd.rs`, which reads this file by its path.

#[cfg(kani)]
use crate::bench::table::{self, BOUND, DEEP, ONE, STEPS, Step, Table, VALUES, Value};
#[cfg(not(kani))]
use rev_zero_link::table::{self, BOUND, DEEP, ONE, STEPS, Step, Table, VALUES, Value};

/// Why a board cannot count a number.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Uncounted {
    /// It would be nought there, and something may be divided by it.
    TooSmall,
    TooLarge,
}

/// A number of the file as the table counts it: to the nearest millionth, a half away from nought.
pub fn millionths(number: f64) -> Result<i64, Uncounted> {
    let whole = (number * ONE as f64).round();
    // What is no number is not within them either.
    if !(-(BOUND as f64)..=BOUND as f64).contains(&whole) {
        return Err(Uncounted::TooLarge);
    }
    if whole == 0.0 && number != 0.0 {
        return Err(Uncounted::TooSmall);
    }
    Ok(whole as i64)
}

/// The least and the most that a number can be.
pub type Span = [i64; 2];

/// Of a number about which nothing can be said. The evaluator holds each to this.
pub const ANY: Span = [-BOUND, BOUND];

/// What the evaluator itself makes of two numbers.
fn made(step: Step, a: i64, b: i64) -> Option<i64> {
    table::work_out(&[Step::Number(a), Step::Number(b), step], 0, &[0; VALUES])
}

pub fn hull(all: [i64; 4]) -> Span {
    let mut span = [all[0]; 2];
    let mut at = 1;
    while at < 4 {
        if all[at] < span[0] {
            span[0] = all[at];
        }
        if all[at] > span[1] {
            span[1] = all[at];
        }
        at += 1;
    }
    span
}

/// Two spans into one. Each step that joins two numbers only rises or only falls in either of them while the other stands
/// still, but a division whose divisor can be nought. So its least and its most are at the ends.
pub fn joined(step: Step, a: Span, b: Span) -> Span {
    if step == Step::Divide && b[0] <= 0 && b[1] >= 0 {
        return ANY;
    }
    match [made(step, a[0], b[0]), made(step, a[0], b[1]), made(step, a[1], b[0]), made(step, a[1], b[1])] {
        [Some(first), Some(second), Some(third), Some(last)] => hull([first, second, third, last]),
        _ => ANY,
    }
}

/// Where a formula can come out, from where the values before it can be.
fn formula(value: &Value, spans: &[Span; VALUES]) -> Span {
    let mut stack = [ANY; DEEP];
    let mut deep = 0;
    let mut at = 0;
    while at < value.steps as usize && at < STEPS {
        deep = match value.formula[at] {
            Step::Number(number) if deep < DEEP => {
                stack[deep] = [number, number];
                deep + 1
            }
            Step::Value(which) if deep < DEEP && (which as usize) < VALUES => {
                stack[deep] = spans[which as usize];
                deep + 1
            }
            step if deep >= 2 && !matches!(step, Step::Number(_) | Step::Value(_)) => {
                stack[deep - 2] = joined(step, stack[deep - 2], stack[deep - 1]);
                deep - 1
            }
            _ => return ANY,
        };
        at += 1;
    }
    if deep == 1 { stack[0] } else { ANY }
}

/// Where a value can be: its start, what is asked of it, and all between, since it may take its time. Never outside its ends.
pub fn within(value: &Value, wanted: Span) -> Span {
    let least = if wanted[0] < value.start { wanted[0] } else { value.start };
    let most = if wanted[1] > value.start { wanted[1] } else { value.start };
    [least.clamp(value.least, value.most), most.clamp(value.least, value.most)]
}

/// Where each value of a table that [`table::look_at`] lets by can be, before and after any number of ticks.
pub fn reach(table: &Table) -> [Span; VALUES] {
    let mut spans = [ANY; VALUES];
    let mut at = 0;
    while at < table.values as usize && at < VALUES {
        let value = &table.value[at];
        let wanted = if value.is_live {
            ANY
        } else if value.steps == 0 {
            [value.start; 2]
        } else {
            formula(value, &spans)
        };
        spans[at] = within(value, wanted);
        at += 1;
    }
    spans
}

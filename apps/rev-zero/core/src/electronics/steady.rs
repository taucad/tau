//! Works out where a small model of flows settles, over fractions. It is given parts of the physical core and nothing of
//! circuits, and it is given them by `laws::hand`, whole or not at all.
//!
//! Nothing here decides: every number of a model is a fraction, so nothing is rounded on the way, and the answer is put back into
//! every equation by `protocol/circuit_study.rs`, where one that does not hold to the last place is none. So how it is found is not
//! proved, and need not be. That there is no second one is `specs/electronics/Corners.lean`, and `examples/circuits.rs` holds answers against
//! their formulas. That fractions add and multiply rightly is assumed of `dashu-ratio`.

use dashu_ratio::RBig;

use super::parts::dim;
use super::steady_takes::TAKES;
use crate::laws::{Curve, Part, Prim, Shape, Signal, check, hand, takes::Needs};
use crate::protocol::circuit_study::{Exact, Line, Row, Says, answered, equations};

impl Exact for RBig {
    fn nought() -> Self {
        Self::ZERO
    }
    fn one() -> Self {
        Self::ONE
    }
    fn plus(&self, other: &Self) -> Self {
        self + other
    }
    fn times(&self, other: &Self) -> Self {
        self * other
    }
    fn minus(&self) -> Self {
        -self
    }
}

/// Why there is no answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Unanswered {
    /// The solver has no word for these parts, by their numbers.
    NotTaken(Vec<u32>),
    /// The parts contradict each other, or leave more than one answer.
    NotOne,
}

/// How a model has settled.
#[derive(Clone, Debug, PartialEq)]
pub struct Settled {
    /// The rate of each coordinate.
    pub rates: Vec<RBig>,
    /// The efforts of each part, one for each of its measures.
    pub efforts: Vec<Vec<RBig>>,
}

/// Where these parts settle. The first `metals` coordinates count volts over time, and the others charge.
///
/// # Errors
/// When a part is not taken, or when there is not exactly one answer.
pub fn settle(parts: &[Part], coordinates: u32, metals: u32) -> Result<Settled, Unanswered> {
    let own = |prim| if let Prim::Own(own) = prim { dim(own, metals) } else { crate::laws::Dim::NONE };
    let unfit = check(parts, own);
    if !unfit.is_empty() {
        return Err(Unanswered::NotTaken(unfit.into_iter().map(|one| one.part).collect()));
    }
    let id = |at: usize| parts[at].id;
    let named = |left: Vec<usize>| Unanswered::NotTaken(left.into_iter().map(id).collect());
    let given = hand(parts, |part| TAKES.iter().any(|row| row.takes(&Needs::of(part)))).map_err(named)?;
    let lines: Vec<Option<Line<RBig>>> = given.iter().map(|part| line(part, coordinates)).collect();
    let left: Vec<usize> = (0..lines.len()).filter(|at| lines[*at].is_none()).collect();
    if !left.is_empty() {
        return Err(named(left));
    }
    let lines: Vec<Line<RBig>> = lines.into_iter().flatten().collect();
    let sizes: Vec<usize> = lines.iter().map(|line| line.measures.len()).collect();
    let unknowns = coordinates as usize + sizes.iter().sum::<usize>();
    let mut rates = answered(&equations(coordinates, &lines), |rows| solve(rows, unknowns)).ok_or(Unanswered::NotOne)?;
    let mut rest = rates.split_off(coordinates as usize).into_iter();
    let efforts = sizes.into_iter().map(|size| rest.by_ref().take(size).collect()).collect();
    Ok(Settled { rates, efforts })
}

/// A part as numbers, where it is one that settles in a line.
fn line(part: &Part, coordinates: u32) -> Option<Line<RBig>> {
    let steady = |signal: &Signal| if let Signal::Steady(number) = signal { RBig::try_from(*number).ok() } else { None };
    // A line of the rate through nought, by its slope.
    let through = |curve: &Curve| curve.as_line().filter(|[_, at]| *at == 0.0).map(|[slope, _]| slope);
    let says = match &part.shape {
        Shape::Responds { by: Signal::Steady(1.0), rest, resist, within: None } if through(rest) == Some(0.0) => {
            Says::Answers(RBig::try_from(through(resist)?).ok()?)
        }
        Shape::Passes(table) => Says::Passes(table.iter().map(steady).collect::<Option<_>>()?),
        Shape::Gives(given) => Says::Gives(given.iter().map(steady).collect::<Option<_>>()?),
        Shape::Sets(set) => {
            let rate = |[value, rate, second]: &[Signal; 3]| match (value, rate, second) {
                (Signal::Clock(value), Signal::Steady(rate), Signal::Steady(0.0)) if through(value) == Some(*rate) => RBig::try_from(*rate).ok(),
                _ => None,
            };
            Says::Sets(set.iter().map(rate).collect::<Option<_>>()?)
        }
        // What stays where it is has no rate.
        Shape::Bounds { lo: Some(0.0), hi: Some(0.0) } => Says::Sets(vec![RBig::ZERO; part.measures.len()]),
        _ => return None,
    };
    let term = |term: &crate::laws::Term| match term.of {
        Prim::Own(own) if own < coordinates => Some((own, RBig::try_from(term.times).ok()?)),
        _ => None,
    };
    let measures = part.measures.iter().map(|measure| measure.0.iter().map(term).collect::<Option<Vec<_>>>()).collect::<Option<_>>()?;
    Some(Line { measures, says })
}

/// Takes one unknown after the other out of the equations. `None` when that does not give each of them one number.
fn solve(rows: &[Row<RBig>], unknowns: usize) -> Option<Vec<RBig>> {
    // Each row with its terms by their unknowns, none twice and none that is nought.
    let mut rows: Vec<(Vec<(u32, RBig)>, RBig)> = rows
        .iter()
        .map(|row| {
            let mut left = (Vec::new(), row.is.clone());
            row.terms.iter().for_each(|(unknown, times)| add(&mut left.0, *unknown, times.clone()));
            left
        })
        .collect();
    let mut taken: Vec<(u32, Vec<(u32, RBig)>, RBig)> = Vec::with_capacity(unknowns);
    while !rows.is_empty() {
        // The shortest row and in it the unknown that the fewest others have, so that the rows stay short.
        let at = (0..rows.len()).min_by_key(|at| rows[*at].0.len())?;
        let (mut terms, mut is) = rows.swap_remove(at);
        if terms.is_empty() {
            // Said twice, or said against something else.
            if is == RBig::ZERO {
                continue;
            }
            return None;
        }
        let others = |unknown: u32| rows.iter().filter(|(terms, _)| terms.iter().any(|(one, _)| *one == unknown)).count();
        let best = (0..terms.len()).min_by_key(|at| others(terms[*at].0))?;
        let (unknown, by) = terms.remove(best);
        terms.iter_mut().for_each(|(_, times)| *times = &*times / &by);
        is = is / &by;
        for (other, right) in &mut rows {
            let Some(place) = other.iter().position(|(one, _)| *one == unknown) else { continue };
            let (_, much) = other.remove(place);
            terms.iter().for_each(|(one, times)| add(other, *one, -(times * &much)));
            *right -= &is * &much;
        }
        taken.push((unknown, terms, is));
    }
    if taken.len() != unknowns {
        return None;
    }
    let mut found = vec![RBig::ZERO; unknowns];
    for (unknown, terms, is) in taken.into_iter().rev() {
        found[unknown as usize] = terms.iter().fold(is, |sum, (one, times)| sum - times * &found[*one as usize]);
    }
    Some(found)
}

fn add(terms: &mut Vec<(u32, RBig)>, unknown: u32, times: RBig) {
    if times == RBig::ZERO {
        return;
    }
    match terms.iter().position(|(one, _)| *one == unknown) {
        Some(at) => {
            terms[at].1 += times;
            if terms[at].1 == RBig::ZERO {
                terms.swap_remove(at);
            }
        }
        None => terms.push((unknown, times)),
    }
}

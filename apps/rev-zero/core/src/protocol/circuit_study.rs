//! What is decided when a circuit is worked out at rest: which states are tried, whether an answer is one, and what may be
//! said of it.
//!
//! An island is worked out with each of its ranges at its least and at its most, in every state of its switches and driven
//! pins. That this is enough is `specs/electronics/Corners.lean`. The rules here are proved in `proofs/src/circuit_study.rs`.
//! They take any numbers that add and multiply without rounding, so that they are proved with whole ones and run with
//! fractions.

use super::circuit::Stands;

/// A larger island needs a checker of its own, which is not there yet (ELC-W19).
pub const MOST_METALS: usize = 8;
pub const MOST_RANGES: usize = 12;
/// `tau:study:states:most`, where a study does not say it.
pub const MOST_STATES: u64 = 4096;

// ---- States

/// How many states an island has: its ways to stand times the corners of its ranges.
pub fn states(ways: &[u32], ranges: usize) -> u64 {
    let corners = if ranges < 32 { 1u64 << ranges } else { u64::MAX };
    ways.iter().fold(corners, |all, one| all.saturating_mul(u64::from(*one)))
}

/// Whether every one of them is tried.
pub fn is_tried_whole(ways: &[u32], ranges: usize, most: u64) -> bool {
    ranges <= MOST_RANGES && states(ways, ranges) <= most
}

/// Whether a range is at its most in this state, and not at its least.
pub fn is_at_most(state: u32, range: usize) -> bool {
    state >> range & 1 == 1
}

/// In which of its ways the thing at the place `which` stands in this state.
pub fn way(state: u32, ranges: usize, ways: &[u32], which: usize) -> u32 {
    let mut left = state >> ranges;
    let mut at = 0;
    while at < which {
        left /= ways[at];
        at += 1;
    }
    left % ways[which]
}

// ---- Equations

/// Numbers that add and multiply without rounding.
pub trait Exact: Clone + PartialOrd {
    fn nought() -> Self;
    fn one() -> Self;
    fn plus(&self, other: &Self) -> Self;
    fn times(&self, other: &Self) -> Self;
    fn minus(&self) -> Self;
}

/// A sum of so many times some unknowns, and what it is.
#[derive(Clone, Debug, PartialEq)]
pub struct Row<N> {
    pub terms: Vec<(u32, N)>,
    pub is: N,
}

/// What a part of the physical core says at rest, where its numbers do not change. The rates are those of its measures.
#[derive(Clone, Debug, PartialEq)]
pub enum Says<N> {
    /// Each effort is so many times its rate.
    Answers(N),
    /// Each effort is made of the rates by a table, row after row.
    Passes(Vec<N>),
    /// Each effort is this, the other way round.
    Gives(Vec<N>),
    /// Each rate is this, whatever the effort.
    Sets(Vec<N>),
}

/// A part: for each of its measures how it moves with each coordinate, and what it says.
#[derive(Clone, Debug, PartialEq)]
pub struct Line<N> {
    pub measures: Vec<Vec<(u32, N)>>,
    pub says: Says<N>,
}

/// The equations of parts that have settled. The unknowns are the rate of each coordinate and after them the effort of each
/// measure of each part. First comes what each measure's law says, and then that the efforts cancel at each coordinate.
pub fn equations<N: Exact>(coordinates: u32, lines: &[Line<N>]) -> Vec<Row<N>> {
    let mut rows = Vec::new();
    let mut effort = coordinates;
    for line in lines {
        for at in 0..line.measures.len() {
            rows.push(law(line, at, effort + at as u32));
        }
        effort += line.measures.len() as u32;
    }
    rows.extend((0..coordinates).map(|at| cancels(at, coordinates, lines)));
    rows
}

/// That the efforts cancel at one coordinate: each as many times as its measure moves with it.
pub fn cancels<N: Exact>(at: u32, coordinates: u32, lines: &[Line<N>]) -> Row<N> {
    let mut terms = Vec::new();
    let mut effort = coordinates;
    for line in lines {
        for measure in &line.measures {
            for (coordinate, times) in measure {
                if *coordinate == at {
                    terms.push((effort, times.clone()));
                }
            }
            effort += 1;
        }
    }
    Row { terms, is: N::nought() }
}

/// What a part says of the effort of one of its measures.
pub fn law<N: Exact>(line: &Line<N>, at: usize, effort: u32) -> Row<N> {
    // The effort less so many times each rate.
    let mut terms = Vec::new();
    let mut less = |times: &N, measure: &[(u32, N)]| {
        for (coordinate, by) in measure {
            terms.push((*coordinate, times.times(by).minus()));
        }
    };
    match &line.says {
        Says::Answers(slope) => less(slope, &line.measures[at]),
        Says::Passes(table) => {
            for (from, measure) in line.measures.iter().enumerate() {
                less(&table[at * line.measures.len() + from], measure);
            }
        }
        Says::Gives(given) => return Row { terms: vec![(effort, N::one())], is: given[at].minus() },
        Says::Sets(rates) => return Row { terms: line.measures[at].clone(), is: rates[at].clone() },
    }
    terms.push((effort, N::one()));
    Row { terms, is: N::nought() }
}

/// Whether these numbers make every equation hold, to the last place.
pub fn is_answer<N: Exact>(rows: &[Row<N>], numbers: &[N]) -> bool {
    rows.iter().all(|row| {
        let mut sum = N::nought();
        for (unknown, times) in &row.terms {
            let Some(number) = numbers.get(*unknown as usize) else { return false };
            sum = sum.plus(&times.times(number));
        }
        sum == row.is
    })
}

/// The answer that a solver finds, where it is one. Whoever solves is not believed: nothing else hands out an answer.
pub fn answered<N: Exact>(rows: &[Row<N>], solve: impl FnOnce(&[Row<N>]) -> Option<Vec<N>>) -> Option<Vec<N>> {
    solve(rows).filter(|numbers| is_answer(rows, numbers))
}

// ---- What may be said

/// Every product of a number of the one range with one of the other lies between these.
pub fn product<N: Exact>(one: &[N; 2], other: &[N; 2]) -> [N; 2] {
    let all = [one[0].times(&other[0]), one[0].times(&other[1]), one[1].times(&other[0]), one[1].times(&other[1])];
    let (mut least, mut most) = (all[0].clone(), all[0].clone());
    for next in &all[1..] {
        if *next < least {
            least = next.clone();
        }
        if *next > most {
            most = next.clone();
        }
    }
    [least, most]
}

/// Whether a load may stand so: what it takes it takes only while its supply is not below its return. A state in which one does
/// not bounds what occurs and is no state that occurs.
pub fn draws_so<N: Exact>(amperes: &N, supply: &N, back: &N) -> bool {
    *amperes <= N::nought() || supply >= back
}

/// Whether a diode may stand so: along its arrow, no more than the current of its stated point, and with a drop only while there is
/// a current.
pub fn conducts_so<N: Exact>(amperes: &N, most: &N, has_drop: bool) -> bool {
    amperes <= most && if has_drop { *amperes > N::nought() } else { *amperes >= N::nought() }
}

/// Holds what is got against a least and a most. `within` holds all that can occur, and both ends of `met` do occur. What lies
/// between the two is in no state for sure, so a limit that only that breaks is not known.
pub fn judge<N: PartialOrd>(met: Option<&[N; 2]>, within: &[N; 2], limits: [Option<&N>; 2]) -> Stands {
    let keeps = |got: &[N; 2]| limits[0].is_none_or(|least| got[0] >= *least) && limits[1].is_none_or(|most| got[1] <= *most);
    if keeps(within) {
        Stands::Passed
    } else if met.is_some_and(|met| !keeps(met)) {
        Stands::Failed
    } else {
        Stands::NotKnown
    }
}

/// Between which two numbers the least is of what is got, and between which its most. The numbers are kept without the limits,
/// and a limit is held against its side of them as every other (`within`): that says the same as [`judge`].
pub fn sides<N: Clone>(met: &[N; 2], within: &[N; 2]) -> [[N; 2]; 2] {
    [[within[0].clone(), met[0].clone()], [met[1].clone(), within[1].clone()]]
}

/// Holds a power against its most. `met` is the most of the states that were tried, and `above` is one that no state is
/// beyond. A product can be greater between two corners than at each, so between the two nothing can be said.
pub fn judge_power<N: PartialOrd>(met: &N, above: &N, limit: &N) -> Stands {
    if met > limit {
        Stands::Failed
    } else if above <= limit {
        Stands::Passed
    } else {
        Stands::NotKnown
    }
}

/// Nought degrees Celsius in kelvin. A file says a greatest temperature in kelvin, and a person reads degrees.
pub const KELVIN: f64 = 273.15;
/// The air around a part, in degrees Celsius: from a cool room to a warm one. No file says another yet.
pub const AIR: [f64; 2] = [20.0, 40.0];

/// How warm a part is once it has settled: the air, and for each watt that it takes up so many degrees more. All of it is one lump,
/// and what it takes up becomes heat.
pub fn warmed<N: Exact>(watts: &N, per_watt: &N, air: &N) -> N {
    air.plus(&watts.times(per_watt))
}

/// How the working out went that a result stands on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Went {
    /// Something holds the volts of what is asked, in every state that is tried.
    pub is_held: bool,
    /// Each state that was tried has an answer that was put back into its equations.
    pub is_answered: bool,
    /// The ranges stand for all that the parts can do: each diode conducts within its stated point, and no part would pull its
    /// supply below its return.
    pub is_covered: bool,
    /// Each regulator that it stands on has its input and gives no more than it can (ELC-I19).
    pub is_fed: bool,
    /// How many states were tried, and how many there are.
    pub tried: u64,
    pub of: u64,
}

/// How a result stands. `own` is what its numbers say.
///
/// What nothing holds has no volts, so no limit on it is kept: that is a failure and needs no number. Everything else that is
/// missing makes it "not clear".
pub fn stands(own: Stands, went: Went) -> Stands {
    if !went.is_held {
        Stands::Failed
    } else if went.is_answered && went.is_covered && went.is_fed && went.tried == went.of {
        own
    } else {
        Stands::NotKnown
    }
}

/// Of how much a result speaks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Speaks {
    EveryState(u64),
    States { tried: u64, of: u64 },
    /// Nothing holds it, or it could not be worked out.
    OfNone,
}

/// What stands beside every result.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Beside {
    pub speaks: Speaks,
    /// How many of the numbers that it read are assumed.
    pub assumed: u32,
}

/// "In every state" is said only where each was tried, has an answer, and stands for all between (ELC-I8).
pub fn beside(went: Went, assumed: u32) -> Beside {
    let speaks = if !went.is_held || !went.is_answered {
        Speaks::OfNone
    } else if went.tried == went.of && went.is_covered && went.is_fed {
        Speaks::EveryState(went.of)
    } else {
        Speaks::States { tried: went.tried, of: went.of }
    };
    Beside { speaks, assumed }
}

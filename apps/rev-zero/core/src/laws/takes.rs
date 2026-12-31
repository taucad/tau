//! What a solver takes, as data, and how a model is handed to one: whole, or not at all.
//!
//! `specs/physics/Solver.lean` proves what handing over promises, and `core/proofs` that this is it.

use super::part::{Part, Prim, Shape, Signal};

/// What a part does, as far as solvers differ. A law that answers has two rows, because most solvers take only lines.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Does {
    Carries,
    Answers,
    AnswersBent,
    Rubs,
    Bounds,
    Passes,
    Gives,
    Sets,
}

/// What it does that to. One for each [`Prim`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Sees {
    Own,
    Apart,
    Place,
    Distance,
    Along,
    Wraps,
    Lean,
    Gap,
    Slip,
    Slope,
    Level,
}

/// Where its numbers come from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum By {
    Steady,
    Clock,
    Live,
    /// Something else of the model: a value, a rate or an effort.
    Reads,
}

/// What a part may also have.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Also {
    /// Several measures under one law.
    Several,
    /// A measure that adds more than one thing.
    Sums,
    /// It can let go.
    LetsGo,
    /// It begins later than the model, or ends.
    Comes,
}

/// One thing that a solver takes: what is done, and to what, and what there may be beside that.
#[derive(Clone, Copy, Debug)]
pub struct Row {
    pub does: Does,
    pub sees: &'static [Sees],
    pub by: &'static [By],
    pub also: &'static [Also],
}

/// What a part asks of a solver.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Needs {
    pub does: Does,
    pub sees: Vec<Sees>,
    pub by: Vec<By>,
    pub also: Vec<Also>,
}

/// Whether everything that is needed is there.
pub fn is_within<T: PartialEq>(needed: &[T], there: &[T]) -> bool {
    needed.iter().all(|one| there.contains(one))
}

impl Row {
    pub fn takes(&self, needs: &Needs) -> bool {
        self.does == needs.does && is_within(&needs.sees, self.sees) && is_within(&needs.by, self.by) && is_within(&needs.also, self.also)
    }
}

/// Everything, or the places of what is not taken.
///
/// # Errors
/// When something is not taken. The list then has all of it, in order, and nothing else.
pub fn hand<T>(all: &[T], takes: impl Fn(&T) -> bool) -> Result<&[T], Vec<usize>> {
    let left: Vec<usize> = (0..all.len()).filter(|index| !takes(&all[*index])).collect();
    if left.is_empty() { Ok(all) } else { Err(left) }
}

fn seen(prim: Prim) -> Sees {
    match prim {
        Prim::Own(_) => Sees::Own,
        Prim::Apart { .. } => Sees::Apart,
        Prim::Place { .. } => Sees::Place,
        Prim::Distance { .. } => Sees::Distance,
        Prim::Along(_) => Sees::Along,
        Prim::Wraps { .. } => Sees::Wraps,
        Prim::Lean { .. } => Sees::Lean,
        Prim::Gap { .. } => Sees::Gap,
        Prim::Slip { .. } => Sees::Slip,
        Prim::Slope { .. } => Sees::Slope,
        Prim::Level { .. } => Sees::Level,
    }
}

fn sources(signal: &Signal, out: &mut Vec<By>) {
    match signal {
        Signal::Steady(_) => out.push(By::Steady),
        Signal::Clock(_) => out.push(By::Clock),
        Signal::Live(_) => out.push(By::Live),
        Signal::Value(_) | Signal::Rate(_) | Signal::Effort { .. } => out.push(By::Reads),
        Signal::Plus(two) | Signal::Times(two) => two.iter().for_each(|one| sources(one, out)),
        Signal::Curve(_, of) => sources(of, out),
    }
}

impl Needs {
    pub fn of(part: &Part) -> Self {
        let mut by = Vec::new();
        part.shape.signals().into_iter().for_each(|signal| sources(signal, &mut by));
        let does = match &part.shape {
            Shape::Responds { rest, resist, .. } if rest.as_line().is_some() && resist.as_line().is_some() => Does::Answers,
            Shape::Responds { .. } => Does::AnswersBent,
            Shape::Carries(_) => Does::Carries,
            Shape::Rubs(_) => Does::Rubs,
            Shape::Bounds { .. } => Does::Bounds,
            Shape::Passes(_) => Does::Passes,
            Shape::Gives(_) => Does::Gives,
            Shape::Sets(_) => Does::Sets,
        };
        let mut sees: Vec<Sees> = part.measures.iter().flat_map(|measure| &measure.0).map(|term| seen(term.of)).collect();
        let has = [
            (Also::Several, part.measures.len() > 1),
            (Also::Sums, part.measures.iter().any(|measure| measure.0.len() > 1)),
            (Also::LetsGo, part.most.is_some() || part.group.is_some()),
            (Also::Comes, part.begins.is_some() || part.ends.is_some()),
        ];
        let also = has.into_iter().filter(|(_, has)| *has).map(|(also, _)| also).collect();
        (by.sort_unstable(), sees.sort_unstable());
        (by.dedup(), sees.dedup());
        Self { does, sees, by, also }
    }
}

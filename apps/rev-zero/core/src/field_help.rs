//! The app's graphics processor for the solvers here (`App/Analysis/Metal/FieldHelper.swift`). They ask, wait, and go on
//! with the processor when no help comes, so whoever asks has to be on a thread that may wait.
//!
//! Nothing here decides: `protocol/field_run.rs` says what is worth it and when the app gives up, the engine judges every
//! correction, and `flow_places.rs` says whether a flow is to be believed.

use std::sync::Arc;

use rev_zero_analysis::{
    Cpu, Lumps, Plan, Ready, Refusal, Runner, Stop,
    flow::{Duct, Ducted, Record, Stream, Streamed},
};

use crate::field_work::{FieldLists, FieldProblem, bytes, lists, numbers};
use crate::flow_places::adds_up;
use crate::flow_work::{FlowLists, flow_lists};
use crate::protocol::field_is_worth;

/// Something that can do the sums. It is not trusted. Whatever it cannot do it answers with nothing.
#[uniffi::export(with_foreign)]
pub trait FieldHelp: Send + Sync {
    fn field(&self, lists: FieldLists) -> Option<Arc<dyn FieldSeat>>;
    fn flow(&self, lists: FlowLists) -> Option<Arc<dyn FlowSeat>>;
}

/// One problem that it has in its memory.
#[uniffi::export(with_foreign)]
pub trait FieldSeat: Send + Sync {
    fn correct(&self, round: FieldRound, lumps: Arc<FieldMoves>, stop: Arc<FieldStop>) -> Option<FieldFound>;
}

/// One flow that it has in its memory.
#[uniffi::export(with_foreign)]
pub trait FlowSeat: Send + Sync {
    /// Does so many steps, and gives what each link felt in all of them. The steps that count need four bytes a number;
    /// before that two will do.
    fn run(&self, steps: u32, is_exact: bool, stop: Arc<FieldStop>) -> Option<Vec<u8>>;
    /// Where the flow stands, four bytes a number in the order of [`FlowLists::now`].
    fn now(&self) -> Option<Vec<u8>>;
}

/// What a correction is wanted for.
#[derive(uniffi::Record)]
pub struct FieldRound {
    pub right: Vec<u8>,
    /// What part of it may be left.
    pub share: f64,
    /// A new solve begins. Otherwise the search goes on from the way it was on.
    pub is_fresh: bool,
}

#[derive(uniffi::Record)]
pub struct FieldFound {
    pub correction: Vec<u8>,
    pub steps: u32,
}

/// Whether the answer is still wanted.
#[derive(uniffi::Object)]
pub struct FieldStop(pub(crate) Stop);

#[uniffi::export]
impl FieldStop {
    #[uniffi::constructor]
    #[allow(clippy::new_without_default)]
    pub fn new() -> Self {
        Self(Stop::default())
    }

    pub fn now(&self) {
        self.0.now();
    }

    pub fn is_set(&self) -> bool {
        self.0.is_set()
    }
}

/// How the lumps of a solid go.
#[derive(uniffi::Object)]
pub struct FieldMoves(Option<Lumps>);

#[uniffi::export]
impl FieldMoves {
    /// How each lump moves and turns, for what is missing on it. Asked in every step, between `Collect` and `Shift`.
    pub fn moves(&self, missing: Vec<u8>) -> Result<Vec<u8>, FieldProblem> {
        let Some(lumps) = &self.0 else { return Ok(vec![]) };
        let missing: Vec<f64> = numbers(&missing).into_iter().map(f64::from).collect();
        let best = lumps.best(missing.as_chunks::<6>().0)?;
        Ok(best.as_flattened().iter().flat_map(|v| (*v as f32).to_le_bytes()).collect())
    }
}

/// Asks for help with what is worth it, and has the processor do the rest.
pub struct Helped {
    help: Arc<dyn FieldHelp>,
    is_always: bool,
}

impl Helped {
    pub fn new(help: Arc<dyn FieldHelp>) -> Self {
        Self { help, is_always: false }
    }

    /// Also with what is too small to be worth it, to measure that.
    pub(crate) fn always(help: Arc<dyn FieldHelp>) -> Self {
        Self { help, is_always: true }
    }
}

impl Runner for Helped {
    fn ready(&self, plan: Plan) -> Result<Box<dyn Ready>, Refusal> {
        let is_worth = plan.levels.first().is_some_and(|l| field_is_worth(l.nodes as u64, l.values as u64));
        // A plan that has no lists for it goes to the processor, which takes them all.
        let seat = if is_worth || self.is_always { lists(&plan).ok().and_then(|lists| self.help.field(lists)) } else { None };
        match seat {
            Some(seat) => {
                let lumps = Arc::new(FieldMoves(plan.lumps.clone()));
                Ok(Box::new(Seated::There { seat, lumps, plan: Box::new(plan) }))
            }
            None => Cpu.ready(plan),
        }
    }
}

enum Seated {
    There { seat: Arc<dyn FieldSeat>, lumps: Arc<FieldMoves>, plan: Box<Plan> },
    /// It gave up once, and its memory is free again.
    Here(Box<dyn Ready>),
}

impl Ready for Seated {
    fn correct(&mut self, right: &[f32], bring: f64, fresh: bool, stop: &Stop, found: &mut [f32]) -> Result<u32, Refusal> {
        if let Self::There { seat, lumps, plan } = self {
            let round = FieldRound { right: bytes(right), share: bring, is_fresh: fresh };
            let given = seat.correct(round, lumps.clone(), Arc::new(FieldStop(stop.clone())));
            if stop.is_set() {
                return Err(Refusal::Stopped);
            }
            if let Some(FieldFound { correction, steps }) = given {
                let numbers = numbers(&correction);
                if numbers.len() == found.len() && numbers.iter().all(|v| v.is_finite()) {
                    found.copy_from_slice(&numbers);
                    return Ok(steps);
                }
            }
            *self = Self::Here(Cpu.ready(std::mem::take(plan.as_mut()))?);
        }
        // The processor has no way of its own yet, so its first search begins anew whatever `fresh` says.
        let Self::Here(own) = self else { return Err(Refusal::Stopped) };
        own.correct(right, bring, fresh, stop, found)
    }
}

/// Works a stream out, with help if there is any. One that was given up, or that does not add up, is done again here.
pub fn streamed(stream: &Stream, help: Option<&Arc<dyn FieldHelp>>, stop: &Stop) -> Result<Streamed, Refusal> {
    or_here(help.and_then(|help| stream_helped(stream, help.as_ref(), stop)), stop, || stream.run(stop))
}

/// The same for a flow through a part.
pub fn ducted(duct: &Duct, help: Option<&Arc<dyn FieldHelp>>, stop: &Stop) -> Result<Ducted, Refusal> {
    or_here(help.and_then(|help| duct_helped(duct, help.as_ref(), stop)), stop, || duct.run(stop))
}

fn or_here<T>(given: Option<T>, stop: &Stop, here: impl FnOnce() -> Result<T, Refusal>) -> Result<T, Refusal> {
    if stop.is_set() {
        return Err(Refusal::Stopped);
    }
    given.map_or_else(here, Ok)
}

fn seat(help: &dyn FieldHelp, record: &Record) -> Option<Arc<dyn FlowSeat>> {
    help.flow(flow_lists(record).ok()?)
}

fn duct_helped(duct: &Duct, help: &dyn FieldHelp, stop: &Stop) -> Option<Ducted> {
    let mut run = duct.begin().ok()?;
    let seat = seat(help, &run.record())?;
    while let Some(batch) = run.next() {
        seat.run(batch.steps, batch.exact, Arc::new(FieldStop(stop.clone())))?;
        run.take(batch.steps, || Some(numbers(&seat.now()?))).ok()?;
    }
    let found = run.finish().ok()?;
    adds_up(&found.unaccounted).then_some(found)
}

fn stream_helped(stream: &Stream, help: &dyn FieldHelp, stop: &Stop) -> Option<Streamed> {
    let mut run = stream.begin().ok()?;
    let seat = seat(help, &run.record())?;
    while let Some(batch) = run.next() {
        let felt = seat.run(batch.steps, batch.exact, Arc::new(FieldStop(stop.clone())))?;
        run.take(batch.steps, &numbers(&felt)).ok()?;
    }
    let found = run.finish(numbers(&seat.now()?)).ok()?;
    adds_up(&found.unaccounted).then_some(found)
}

//! Whether a written model can be read at all. What cannot is refused with the number of its part and the reason, and is
//! never made to fit.

use super::curve::Curve;
use super::part::{Measure, Part, Prim, Shape, Signal};
use super::quantity::Dim;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// Another part has its number.
    Twice,
    /// It reads the effort of a part or a component that is not there.
    Unknown { part: u32, component: u8 },
    /// It has an effort at which it lets go and no group to let go with.
    Alone,
    /// It is in a group in which nothing says at which effort to let go.
    Never,
    /// A measure adds things that do not count the same.
    Adds,
    /// Its measures share one number and do not count the same.
    Mixed,
    /// It has not as many numbers as measures.
    Sized,
    /// One of its numbers would make energy, or is none.
    Unsound,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Unfit {
    pub part: u32,
    pub why: Why,
}

/// What of a part has to go together with the others.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Facts {
    pub id: u32,
    pub size: usize,
    pub has_most: bool,
    pub group: Option<u32>,
}

/// What is wrong with a part among all: its number is another's, or it is weak without a group, or in a group in which
/// nothing is. The first part with a number keeps it.
pub fn among(all: &[Facts], at: usize) -> Option<Why> {
    let own = all[at];
    if all[..at].iter().any(|other| other.id == own.id) {
        return Some(Why::Twice);
    }
    match own.group {
        None => own.has_most.then_some(Why::Alone),
        Some(_) => (!all.iter().any(|other| other.group == own.group && other.has_most)).then_some(Why::Never),
    }
}

/// Whether there is such a component of such a part.
pub fn is_known(all: &[Facts], part: u32, component: u8) -> bool {
    all.iter().any(|other| other.id == part && usize::from(component) < other.size)
}

/// What a list counts, if all of it counts the same. `None` says that it does not.
pub fn alike(mut dims: impl Iterator<Item = Dim>) -> Option<Dim> {
    let first = dims.next()?;
    dims.all(|dim| dim == first).then_some(first)
}

impl Signal {
    /// Every effort that it reads.
    fn reads(&self, tell: &mut impl FnMut(u32, u8)) {
        match self {
            Self::Effort { part, component } => tell(*part, *component),
            Self::Plus(two) | Self::Times(two) => two.iter().for_each(|one| one.reads(tell)),
            Self::Curve(_, of) => of.reads(tell),
            Self::Steady(_) | Self::Clock(_) | Self::Live(_) | Self::Value(_) | Self::Rate(_) => {}
        }
    }

    fn is_finite(&self) -> bool {
        match self {
            Self::Steady(number) => number.is_finite(),
            Self::Clock(curve) => curve.is_finite(),
            Self::Plus(two) | Self::Times(two) => two.iter().all(Self::is_finite),
            Self::Curve(curve, of) => curve.is_finite() && of.is_finite(),
            Self::Live(_) | Self::Value(_) | Self::Rate(_) | Self::Effort { .. } => true,
        }
    }

    /// Whether it is a number that does not change and is below nought.
    fn is_below(&self) -> bool {
        matches!(self, Self::Steady(number) if *number < 0.0)
    }
}

impl Shape {
    pub(super) fn signals(&self) -> Vec<&Signal> {
        match self {
            Self::Responds { by, .. } => vec![by],
            Self::Rubs(most) => vec![most],
            Self::Passes(all) | Self::Gives(all) => all.iter().collect(),
            Self::Sets(all) => all.iter().flatten().collect(),
            Self::Carries(_) | Self::Bounds { .. } => Vec::new(),
        }
    }

    /// Whether one number of it stands for all components.
    fn shares(&self) -> bool {
        match self {
            Self::Carries(_) | Self::Rubs(_) | Self::Bounds { .. } | Self::Responds { .. } => true,
            Self::Passes(_) | Self::Gives(_) | Self::Sets(_) => false,
        }
    }

    fn fits(&self, size: usize) -> bool {
        match self {
            Self::Passes(table) => table.len() == size * size,
            Self::Gives(given) => given.len() == size,
            Self::Sets(set) => set.len() == size,
            Self::Responds { .. } | Self::Carries(_) | Self::Rubs(_) | Self::Bounds { .. } => true,
        }
    }

    /// Whether it can make no energy, as far as its numbers are known before it runs. `size` is how many components it has.
    fn is_sound(&self, size: usize) -> bool {
        match self {
            Self::Responds { by, rest, resist, within } => {
                let is_line = |curve: &Curve| curve.as_line().is_some();
                let is_held = within.is_none_or(|within| 0.0 <= within && is_line(rest) && is_line(resist));
                let is_whole = rest.is_finite() && resist.is_finite() && within.is_none_or(f64::is_finite);
                is_whole && !by.is_below() && rest.rises() && resist.rises() && resist.at(0.0) == 0.0 && is_held
            }
            Self::Carries(m) => 0.0 <= *m && m.is_finite(),
            Self::Rubs(most) => !most.is_below(),
            Self::Bounds { lo, hi } => {
                lo.is_none_or(|lo| hi.is_none_or(|hi| lo <= hi)) && [lo, hi].into_iter().flatten().all(|end| end.is_finite())
            }
            // Each entry is the one across from it the other way round. Two steady ones are compared, and of others it is
            // asked that one is written as the other times minus one.
            Self::Passes(table) => (0..size).all(|i| (0..=i).all(|j| is_turned(&table[i * size + j], &table[j * size + i]))),
            Self::Gives(_) | Self::Sets(_) => true,
        }
    }
}

fn is_turned(one: &Signal, other: &Signal) -> bool {
    let is_minus = |one: &Signal, other: &Signal| matches!(one, Signal::Times(two) if two[0] == Signal::Steady(-1.0) && two[1] == *other);
    match (one, other) {
        (Signal::Steady(one), Signal::Steady(other)) => *one == -*other,
        _ => is_minus(one, other) || is_minus(other, one),
    }
}

/// What a measure counts. `Err` when it adds what does not count the same, and `Ok(None)` for one that is always nought.
fn dim(measure: &Measure, of: &impl Fn(Prim) -> Dim) -> Result<Option<Dim>, Why> {
    if measure.0.is_empty() {
        return Ok(None);
    }
    let dims = measure.0.iter().map(|term| term.counts.times(of(term.of))).collect::<Option<Vec<_>>>();
    alike(dims.ok_or(Why::Adds)?.into_iter()).map(Some).ok_or(Why::Adds)
}

fn one(all: &[Facts], at: usize, part: &Part, of: &impl Fn(Prim) -> Dim) -> Result<(), Why> {
    if let Some(why) = among(all, at) {
        return Err(why);
    }
    let size = part.measures.len();
    let signals = part.shape.signals();
    if size == 0 || !part.shape.fits(size) {
        return Err(Why::Sized);
    }
    let mut unknown = None;
    let mut look = |part, component| {
        if !is_known(all, part, component) {
            unknown = Some(Why::Unknown { part, component });
        }
    };
    signals.iter().for_each(|signal| signal.reads(&mut look));
    unknown.map_or(Ok(()), Err)?;
    let dims = part.measures.iter().map(|measure| dim(measure, of)).collect::<Result<Vec<_>, _>>()?;
    let known: Vec<Dim> = dims.into_iter().flatten().collect();
    if (part.shape.shares() || part.most.is_some()) && !known.is_empty() && alike(known.into_iter()).is_none() {
        return Err(Why::Mixed);
    }
    let is_number = |number: Option<f64>| number.is_none_or(|number| 0.0 <= number && number.is_finite());
    let is_back = part.back.is_none_or(|back| (0.0..=1.0).contains(&back));
    let is_sound = part.shape.is_sound(size) && signals.iter().all(|signal| signal.is_finite()) && is_number(part.most) && is_back;
    if is_sound { Ok(()) } else { Err(Why::Unsound) }
}

/// Everything that keeps a model from being read, one reason for each part. `of` says what each primitive counts.
pub fn check(parts: &[Part], of: impl Fn(Prim) -> Dim) -> Vec<Unfit> {
    let facts = |part: &Part| Facts { id: part.id, size: part.measures.len(), has_most: part.most.is_some(), group: part.group };
    let all: Vec<Facts> = parts.iter().map(facts).collect();
    let wrong = |(at, part): (usize, &Part)| one(&all, at, part, &of).err().map(|why| Unfit { part: part.id, why });
    parts.iter().enumerate().filter_map(wrong).collect()
}

//! A circuit worked out at rest in every state that it declares, and each of its limits held against what comes out.
//!
//! Nothing here decides: `protocol/circuit_study.rs` says which states are tried, which of them surely occur, whether an answer is
//! one and what may be said of it, and `protocol/wiring.rs` which metals are worked out together and what holds them. That the
//! corners of the ranges are enough is `specs/electronics/Corners.lean`. This file asks them in turn. That it asks for all that a
//! result stands on is read and not proved, and `examples/circuits.rs` holds what comes out against formulas and `bounds`.
//!
//! One piece is solved at a time: an island with what holds its edge, or a law whose ends are all held. What a load takes is
//! a given at each of its ends, so a question over two pieces matches their states by the ranges that both have.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::rc::Rc;

use dashu_ratio::RBig;

use super::circuit::{Circuit, Form, Island, Kind, Law, Sort, Stands, Unarmed, Way, back_of, is_driven, is_reading, supply_of};
use super::islands::Found;
use super::names;
use super::parts::{GROUND, Stance, Stood, ground, numbers, stood};
use super::steady::{Unanswered, settle};
use super::usd::Written;
use super::wiring::{Leads, held_metals, is_held_in, leads_ever, settles, takes_from};
use super::wiring_rules::{Names, Through, reach};
use crate::laws::Part;
use crate::protocol::pin_current::Most;
use crate::protocol::circuit_study::{
    AIR, Beside, KELVIN, MOST_METALS, MOST_STATES, Speaks, Went, beside, conducts_so, draws_so, sides, is_at_most, is_tried_whole, judge, judge_power, product, stands, states, warmed, way,
};

/// What is asked of a circuit.
#[derive(Clone, Copy)]
pub struct Asked<'a> {
    /// Whether the boards run their programs. One without a program drives nothing.
    pub runs: bool,
    /// `tau:study:states:most`.
    pub most: u64,
    pub is_assumed: &'a dyn Fn(Read) -> bool,
    /// Is shown each model before it is solved.
    pub watch: &'a dyn Fn(&Handed),
    /// What other versions of the same circuit share with this one.
    pub shared: Option<&'a RefCell<Shared>>,
}

/// What was solved of some versions of a circuit, by everything that an answer depends on.
#[derive(Default)]
pub struct Shared {
    solved: HashMap<Vec<u64>, (Rc<Solved>, BTreeMap<u32, u64>)>,
    /// How many solves were not needed for it.
    pub(super) spared: u64,
}

impl Default for Asked<'_> {
    fn default() -> Self {
        Self { runs: true, most: MOST_STATES, is_assumed: &|_| false, watch: &|_| {}, shared: None }
    }
}

/// A number of the file, by the part or the pin that has it and by its attribute.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Read {
    Part(u32, &'static str),
    Pin(u32, &'static str),
}

/// Which numbers of a file are assumed.
pub fn assumed(written: &Written) -> impl Fn(Read) -> bool + '_ {
    let all: BTreeSet<(&str, &str)> =
        written.model.sources_of_numbers.iter().filter(|number| number.is_assumed).map(|number| (number.path.as_str(), number.name.as_str())).collect();
    move |read| match read {
        Read::Part(part, name) => all.contains(&(written.model.part_paths[part as usize].as_str(), name)),
        Read::Pin(pin, name) => all.contains(&(written.pin_paths[pin as usize].as_str(), name)),
    }
}

/// A model as it is given to the solver.
pub struct Handed<'a> {
    pub parts: &'a [Part],
    /// The law that each part comes from, as its place in the list. The ground comes from none.
    pub of: &'a [Option<u32>],
    /// The metal of each coordinate that has one.
    pub metals: &'a [Option<u32>],
    /// The law in whose place a current stands, while it is asked what that law sees.
    pub instead: Option<u32>,
}

/// One limit that is held against the circuit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Check {
    /// A source or a regulator gives no more than it may, and a regulator is given nothing.
    Gives(u32),
    /// A regulator's input is within what it needs.
    Input(u32),
    /// A linear regulator's input is so much above its output.
    Dropout(u32),
    /// The volts across a part are what it is rated for.
    Rated(u32),
    /// A part turns no more power into heat, or into work, than it may.
    Power(u32),
    /// A part gets no warmer than it may, in the air of a room ([`AIR`]).
    Warmth(u32),
    /// What a source gives in the moment that it is plugged in. This and the next two are answered by `inrush.rs`.
    Inrush(u32),
    /// How far the volts of a part sink, and those of a pin, when parts begin to take their most.
    Sags(u32),
    SagsAt(u32),
    Survives(u32),
    Works(u32),
    /// While the first pin is driven high the second reads it as high.
    High(u32, u32),
    Low(u32, u32),
}

impl Check {
    /// Whether it is about a moment, which `inrush.rs` answers.
    pub fn is_moment(&self) -> bool {
        matches!(self, Self::Inrush(_) | Self::Sags(_) | Self::SagsAt(_))
    }
}

/// Why something is not clear, or fails without a number.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Why {
    /// Nothing holds the volts of this pin.
    NothingHolds(u32),
    /// The island of this pin has so many metals.
    Large(u32, u32),
    /// It has more states than are tried, so only the usual one was.
    Many(u32, u64),
    Transistor(u32),
    /// The diode would block or carry more than its stated point.
    Diode(u32),
    /// The part would pull its supply below its return.
    Pulls(u32),
    /// The laws at this pin contradict each other, or leave more than one answer.
    NotOne(u32),
    /// The return of this regulator is not held, so what it takes is not known beforehand.
    ReturnMoves(u32),
    /// What this regulator needs is not so, or not clear, and this stands on it.
    Regulator(u32),
    /// Regulators feed each other round.
    Circle(u32),
    /// The library does not say a number that this needs.
    Unstated(u32),
    /// A coil takes part in it.
    Coil(u32),
    /// Two capacitors that do not stand side by side.
    Apart(u32, u32),
    /// Nobody says what ohms this source has inside.
    Inside(u32),
    /// Nobody says what ohms this capacitor has in series.
    Series(u32),
    /// The limit is between what the corners reach and what no state is beyond.
    Between,
}

/// The numbers of what a regulator needs.
const NEEDS: [&str; 4] = [names::INPUT_LEAST, names::INPUT_MOST, names::DROPOUT, names::REGULATOR_CURRENT_MOST];

/// Everything that some checks can read of a circuit. Their name is made of it (`keys.rs`), and a run that worked out anything
/// else has no result.
pub struct Reads {
    pub(super) asked: Vec<(Check, Vec<(Of, i32)>, Option<u8>)>,
    pub(super) laws: Vec<u32>,
    pub(super) regulators: Vec<u32>,
    /// Each metal at an end of a law, and whether it is the ground, is held, hangs in a piece, and is held there always or ever.
    pub(super) metals: BTreeMap<u32, [bool; 5]>,
    /// The pin that each piece is called by, and how many metals it has.
    pub(super) named: Vec<(u32, u32)>,
    pub(super) assumed: Vec<Read>,
    pieces: BTreeSet<usize>,
}

/// What is asked for one limit.
struct Put {
    sum: Sum,
    limits: [Option<f64>; 2],
    /// Only the states in which this law stands so.
    only: Option<(u32, Stance)>,
    /// The regulator whose own need it is.
    but: Option<u32>,
    /// The numbers of the limit itself.
    reads: Vec<Read>,
}

/// How one limit stands.
#[derive(Clone, Debug, PartialEq)]
pub struct Judged {
    pub check: Check,
    pub stands: Stands,
    /// The least and the most that it gets in the states that surely occur, where that is known. For a power it is the most that a
    /// state reaches, and what no state is beyond.
    pub got: Option<[f64; 2]>,
    pub limits: [Option<f64>; 2],
    /// Between which two numbers its least is, and its most. Nothing where nothing may be said, whatever the limits are.
    pub sure: Option<[[f64; 2]; 2]>,
    pub beside: Beside,
    pub why: Vec<Why>,
}

/// Which number of a range is taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    Least,
    Value,
    Most,
}

/// What can be asked of the pieces: the volts of a metal over the ground, or the amperes that leave the metal of one end of a
/// law into the part.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Of {
    Volts(u32),
    Out(u32, u8),
}

/// The same so many times each.
type Sum = Vec<(Of, i32)>;

/// Whether loads are taken as stated or as anything from nought up to it. What is found with the second holds whatever they
/// really draw, and shows that they draw what is stated.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Loads {
    Stated,
    Any,
}

/// What is worked out alone.
struct Piece {
    metals: Vec<u32>,
    /// Its laws, and then those that hold its edge.
    laws: Vec<u32>,
    chain: Vec<u32>,
    island: Option<Island>,
    /// Something holds it in each state, and in some.
    is_sure: bool,
    is_ever: bool,
}

/// A choice that a state makes: a number of a law, or how the law stands.
type Factor = (u32, u8);
const STANCE: u8 = u8::MAX;
type Choices = Vec<(Factor, u8)>;

struct Values {
    volts: BTreeMap<u32, RBig>,
    /// From the first end of each law to its other.
    amps: BTreeMap<u32, RBig>,
}

struct Tried {
    choices: Choices,
    /// Nothing where nothing holds the piece.
    values: Option<Values>,
}

struct Solved {
    states: Vec<Tried>,
    /// The laws with more than one way to stand, and the numbers with a range.
    ways: Vec<(u32, Vec<Stance>)>,
    ranges: Vec<(Factor, [f64; 3])>,
    is_whole: bool,
    /// Why there is no answer.
    why: Vec<Why>,
}

impl Solved {
    /// The same with other numbers for its metals.
    fn with_metals(&self, other: impl Fn(&u32) -> Option<u32>) -> Solved {
        let moved = |values: &Values| Values { volts: values.volts.iter().filter_map(|(metal, volts)| Some((other(metal)?, volts.clone()))).collect(), amps: values.amps.clone() };
        let states = self.states.iter().map(|tried| Tried { choices: tried.choices.clone(), values: tried.values.as_ref().map(moved) }).collect();
        Solved { states, ways: self.ways.clone(), ranges: self.ranges.clone(), is_whole: self.is_whole, why: self.why.clone() }
    }
}

impl Shared {
    fn take(&mut self, key: &[u64]) -> Option<(Rc<Solved>, BTreeMap<u32, u64>)> {
        let (solved, names) = self.solved.get(key)?.clone();
        self.spared += solved.states.iter().filter(|tried| tried.values.is_some()).count() as u64;
        Some((solved, names))
    }
}

struct Reckoned {
    /// Holds all that can occur.
    range: Option<[RBig; 2]>,
    /// The same over the states that surely occur.
    met: Option<[RBig; 2]>,
    pieces: Vec<usize>,
    is_held: bool,
    why: Vec<Why>,
    tried: u64,
    of: u64,
}

/// What was worked out with nothing missing: all that can occur, and the same over the states that surely do.
pub(super) struct Surely {
    pub range: [RBig; 2],
    pub met: [RBig; 2],
    pub went: Went,
}

/// A circuit while it is worked out.
pub struct Study<'a> {
    circuit: &'a Circuit,
    found: &'a Found,
    asked: Asked<'a>,
    is_held: Vec<bool>,
    pieces: Vec<Piece>,
    /// Where the volts of a metal are found.
    of_metal: HashMap<u32, usize>,
    solved: HashMap<(usize, Loads), Rc<Solved>>,
    /// The regulators whose input is being worked out.
    under_way: Vec<u32>,
}

fn exact(number: f64) -> RBig {
    // The reader lets no number in that is none.
    RBig::try_from(number).unwrap_or(RBig::ZERO)
}

fn near(number: &RBig) -> f64 {
    number.to_f64().value()
}

/// The two numbers next to a range that hold it.
fn outward([least, most]: &[RBig; 2]) -> [f64; 2] {
    let (low, high) = (near(least), near(most));
    [if exact(low) > *least { low.next_down() } else { low }, if exact(high) < *most { high.next_up() } else { high }]
}

fn add(all: &mut Vec<Why>, more: impl IntoIterator<Item = Why>) {
    more.into_iter().for_each(|one| {
        if !all.contains(&one) {
            all.push(one);
        }
    });
}

fn widen(range: &mut Option<[RBig; 2]>, by: [RBig; 2]) {
    match range {
        None => *range = Some(by),
        Some([least, most]) => {
            let [low, high] = by;
            if low < *least {
                *least = low;
            }
            if high > *most {
                *most = high;
            }
        }
    }
}

impl<'a> Study<'a> {
    pub fn new(circuit: &'a Circuit, found: &'a Found, asked: Asked<'a>) -> Self {
        let is_held = held_metals(circuit, &found.sets, &found.laws);
        let mut study =
            Self { circuit, found, asked, is_held, pieces: Vec::new(), of_metal: HashMap::new(), solved: HashMap::new(), under_way: Vec::new() };
        for island in found.islands.iter().filter(|island| settles(&found.laws, island)) {
            let laws: Vec<u32> = island.laws.iter().copied().filter(|law| study.is_steady(*law)).collect();
            // At rest a leg that only a capacitor leads to hangs in the air, and the rest has its volts without it.
            let has_law = |metal: &u32| laws.iter().any(|law| study.ends(*law).iter().any(|(_, end)| end == metal));
            let metals: Vec<u32> = island.metals.iter().copied().filter(has_law).collect();
            study.add_piece(metals.clone(), laws, Some(Island { metals, ..island.clone() }));
        }
        for (at, law) in (0..).zip(&found.laws) {
            let is_rim = study.ends(at).iter().all(|(_, metal)| study.is_held[*metal as usize]);
            if is_rim && law.sort != Sort::Hold && study.is_steady(at) {
                study.add_piece(Vec::new(), vec![at], None);
            }
        }
        for metal in (0..study.is_held.len() as u32).filter(|metal| study.is_held[*metal as usize]).collect::<Vec<_>>() {
            study.add_piece(vec![metal], Vec::new(), None);
        }
        study
    }

    fn add_piece(&mut self, metals: Vec<u32>, laws: Vec<u32>, island: Option<Island>) {
        // Whatever holds an edge, down to the ground.
        let mut chain: Vec<u32> = Vec::new();
        let mut edge: Vec<u32> = metals.clone();
        edge.extend(laws.iter().flat_map(|law| self.ends(*law)).map(|(_, metal)| metal));
        while let Some(metal) = edge.pop() {
            for (at, law) in (0..).zip(&self.found.laws) {
                let (upper, lower) = (self.metal(law.a), self.metal(law.b));
                if law.sort == Sort::Hold && upper == metal && self.is_held[metal as usize] && self.is_held[lower as usize] && !chain.contains(&at) {
                    chain.push(at);
                    edge.push(lower);
                }
            }
        }
        let is_held = |leads: &dyn Fn(&Law) -> Leads| {
            island.as_ref().is_none_or(|island| is_held_in(self.circuit, &self.found.sets, &self.found.laws, island, leads))
        };
        // The least that the laws lead, and the most.
        let is_sure = is_held(&|law| match self.stances(law)[..] {
            [Stance::On, Stance::Low] | [Stance::Low, Stance::On] => Leads::OneOf,
            [one] => self.leads(law, one),
            _ => Leads::Nowhere,
        });
        let is_ever = is_held(&|law| match self.stances(law)[..] {
            [one] => self.leads(law, one),
            _ => leads_ever(law),
        });
        for metal in &metals {
            self.of_metal.entry(*metal).or_insert(self.pieces.len());
        }
        self.pieces.push(Piece { metals, laws, chain, island, is_sure, is_ever });
    }

    fn law(&self, at: u32) -> &'a Law {
        &self.found.laws[at as usize]
    }

    fn metal(&self, pin: u32) -> u32 {
        self.found.sets.metal[pin as usize]
    }

    fn is_steady(&self, law: u32) -> bool {
        self.law(law).is_steady()
    }

    /// The ends of a law, by their places, with their metals.
    fn ends(&self, law: u32) -> Vec<(u8, u32)> {
        let law = self.law(law);
        let mut ends = vec![(0, self.metal(law.a)), (1, self.metal(law.b))];
        if let Form::Drives { low, .. } = law.form {
            ends.push((2, self.metal(low)));
        }
        ends
    }

    /// A pin to name a piece by: one of a part that a person can point at.
    fn pin_of(&self, piece: usize) -> u32 {
        let piece = &self.pieces[piece];
        let is_there = |pin: &u32| piece.metals.contains(&self.metal(*pin));
        let kind = |pin: &u32| self.circuit.parts[self.circuit.pins[*pin as usize].part as usize].kind;
        let mut pins = (0..self.circuit.pins.len() as u32).filter(is_there);
        pins.clone().find(|pin| !matches!(kind(pin), Kind::Breadboard | Kind::Wire)).or_else(|| pins.next()).unwrap_or(0)
    }

    /// The ways in which a law stands in the states that are declared.
    fn stances(&self, law: &Law) -> Vec<Stance> {
        match law.form {
            Form::Switches { .. } => vec![Stance::Off, Stance::On],
            Form::Drives { .. } => match self.circuit.channels.iter().find(|channel| channel.pin == law.a) {
                // A pin that no program names: nobody says what its chip does.
                None => vec![Stance::Low, Stance::On, Stance::Off],
                Some(_) if !self.asked.runs => vec![Stance::Off],
                Some(channel) if channel.unarmed == Unarmed::Open => vec![Stance::Low, Stance::On, Stance::Off],
                Some(_) => vec![Stance::Low, Stance::On],
            },
            _ => vec![Stance::Always],
        }
    }

    fn leads(&self, law: &Law, stance: Stance) -> Leads {
        match (law.form, stance) {
            (_, Stance::Off) => Leads::Nowhere,
            (_, Stance::Low) => Leads::Third,
            (Form::Drives { .. }, _) => Leads::Second,
            _ => leads_ever(law),
        }
    }

    // ---- What a load takes

    /// Whether something holds both ends of a load, always and ever. While nothing does it takes nothing.
    fn is_fed(&self, law: u32) -> [bool; 2] {
        let of = |metal: u32| match self.of_metal.get(&metal) {
            _ if self.is_held[metal as usize] => [true; 2],
            Some(piece) => [self.pieces[*piece].is_sure, self.pieces[*piece].is_ever],
            None => [false; 2],
        };
        self.ends(law).into_iter().map(|(_, metal)| of(metal)).fold([true; 2], |all, one| [all[0] && one[0], all[1] && one[1]])
    }

    /// What a load takes, from least to most.
    fn takes(&mut self, at: u32, loads: Loads) -> Result<[f64; 3], Vec<Why>> {
        let law = self.law(at);
        let [is_sure, is_ever] = self.is_fed(at);
        if self.metal(law.a) == self.metal(law.b) || !is_ever {
            return Ok([0.0; 3]);
        }
        let [mut least, mut most] = match law.form {
            Form::Takes(range) => range,
            Form::Converts { way, efficiency_least, own } => {
                let given = self.converted(law.part, loads)?;
                let [low, high] = match (way, efficiency_least, self.circuit.parts[law.part as usize].regulator) {
                    (Way::Linear, ..) => [&given[0] + exact(own.least), &given[1] + exact(own.most)],
                    (Way::Switching, Some(efficiency), Some(regulator)) if efficiency > 0.0 && regulator.input_least > 0.0 => {
                        let volts = exact(regulator.volts.most);
                        [exact(own.least), &given[1] * volts / (exact(efficiency) * exact(regulator.input_least)) + exact(own.most)]
                    }
                    _ if given[1] == RBig::ZERO => [exact(own.least), exact(own.most)],
                    _ => return Err(vec![Why::Unstated(law.part)]),
                };
                outward(&[low, high])
            }
            _ => [0.0; 2],
        };
        if (loads == Loads::Any && least > 0.0) || !is_sure {
            (least, most) = (least.min(0.0), most.max(0.0));
        }
        // What a load takes as a rule nobody says, so the usual state has its most.
        Ok([least, most, most])
    }

    /// What is taken from a regulator's output, as far as its input has to bring it.
    fn converted(&mut self, part: u32, loads: Loads) -> Result<[RBig; 2], Vec<Why>> {
        let sum = self.given(part);
        if sum.is_empty() {
            return Ok([RBig::ZERO, RBig::ZERO]);
        }
        let holds = self.circuit.parts[part as usize].regulator.map(|regulator| self.is_held[self.metal(regulator.output) as usize]);
        if holds != Some(true) {
            return Err(vec![Why::ReturnMoves(part)]);
        }
        if self.under_way.contains(&part) {
            return Err(vec![Why::Circle(part)]);
        }
        self.under_way.push(part);
        let got = self.reckon(&sum, loads, None);
        self.under_way.pop();
        let nought = |number: RBig| if number < RBig::ZERO { RBig::ZERO } else { number };
        match got.range {
            Some([least, most]) if got.tried == got.of => Ok([nought(least), nought(most)]),
            _ => Err(got.why),
        }
    }

    /// The amperes that leave the metal which a source or a regulator holds, but for its own.
    fn given(&self, part: u32) -> Sum {
        let own = |law: &&Law| law.part == part && matches!(law.form, Form::Holds(_) | Form::Feeds { .. });
        let Some(law) = self.found.laws.iter().find(own) else { return Vec::new() };
        self.out_of(self.metal(law.a), part, &mut vec![self.metal(law.a)])
    }

    fn out_of(&self, metal: u32, part: u32, seen: &mut Vec<u32>) -> Sum {
        let mut sum = Vec::new();
        let is_regulator = self.circuit.parts[part as usize].regulator.is_some();
        for (at, law) in (0..).zip(&self.found.laws) {
            if !self.is_steady(at) || law.part == part && law.sort == Sort::Hold || is_regulator && !takes_from(self.circuit, part, law) {
                continue;
            }
            if law.sort == Sort::Hold {
                // What stands on this one passes its own current on.
                let above = self.metal(law.a);
                if self.metal(law.b) == metal && !seen.contains(&above) {
                    seen.push(above);
                    sum.extend(self.out_of(above, law.part, seen));
                }
                continue;
            }
            sum.extend(self.ends(at).into_iter().filter(|(_, end)| *end == metal).map(|(end, _)| (Of::Out(at, end), 1)));
        }
        sum
    }

    // ---- Solving a piece

    fn solve(&mut self, at: usize, loads: Loads) -> Rc<Solved> {
        if let Some(solved) = self.solved.get(&(at, loads)) {
            return solved.clone();
        }
        let solved = self.shared(at, loads);
        self.solved.insert((at, loads), solved.clone());
        solved
    }

    /// What another version solved of the same piece, or an answer of its own. In a version the laws keep their places and the metals
    /// have other numbers, so a metal is called by the first end of a law that is at it.
    fn shared(&mut self, at: usize, loads: Loads) -> Rc<Solved> {
        let Some(shared) = self.asked.shared else { return Rc::new(self.try_states(at, loads)) };
        let laws = self.laws_of(at);
        let ground = self.circuit.ground.map(|pin| self.metal(pin));
        let mut called: BTreeMap<u32, u64> = BTreeMap::new();
        let mut key = vec![loads as u64, self.pieces[at].laws.len() as u64, self.asked.most, self.asked.runs.into()];
        for law in &laws {
            key.push(u64::from(*law));
            for (end, metal) in self.ends(*law) {
                let name = *called.entry(metal).or_insert(u64::from(*law) << 8 | u64::from(end));
                let is_inside = self.pieces[at].metals.contains(&metal);
                key.extend([name, u64::from(self.is_held[metal as usize]) | u64::from(ground == Some(metal)) << 1 | u64::from(is_inside) << 2]);
            }
            let of = self.law(*law);
            // What a load takes may hang on other pieces. Where that is not known there is nothing to share.
            let takes = if of.sort == Sort::Load { self.takes(*law, loads) } else { Ok([0.0; 3]) };
            let Ok(takes) = takes else { return Rc::new(self.try_states(at, loads)) };
            let which = match of.form {
                Form::Resists(_) => 0,
                Form::Passes { .. } => 1,
                Form::Switches { is_closed } => 2 + u64::from(is_closed),
                Form::Feeds { .. } => 4,
                Form::Holds(_) => 5,
                Form::Converts { .. } => 6,
                Form::Takes(_) => 7,
                Form::Drives { .. } => 8,
                Form::Follows => 9,
                Form::Stores(_) => 10,
                Form::Coils(_) => 11,
            };
            key.extend([which, u64::from(of.part), u64::from(of.a), u64::from(of.b)]);
            let stances = self.stances(of);
            key.push(stances.iter().fold(1, |all, one| all * 8 + *one as u64));
            key.extend(numbers(of, takes).into_iter().flatten().map(f64::to_bits));
        }
        if let Some((solved, names)) = shared.borrow_mut().take(&key) {
            let metal: BTreeMap<u64, u32> = called.iter().map(|(metal, name)| (*name, *metal)).collect();
            let other = |one: &u32| names.get(one).and_then(|name| metal.get(name)).copied();
            return Rc::new(solved.with_metals(other));
        }
        let solved = Rc::new(self.try_states(at, loads));
        shared.borrow_mut().solved.insert(key, (solved.clone(), called));
        solved
    }

    fn laws_of(&self, at: usize) -> Vec<u32> {
        let piece = &self.pieces[at];
        piece.laws.iter().chain(&piece.chain).copied().collect()
    }

    fn try_states(&mut self, at: usize, loads: Loads) -> Solved {
        let laws = self.laws_of(at);
        let (mut why, mut given, mut ranges, mut ways) = (Vec::new(), BTreeMap::new(), Vec::new(), Vec::new());
        let pin = self.pin_of(at);
        let metals = self.pieces[at].metals.len();
        if self.pieces[at].island.is_some() && metals > MOST_METALS {
            add(&mut why, [Why::Large(pin, metals as u32)]);
        }
        for law in laws {
            let form = self.law(law);
            if matches!(form.form, Form::Follows) {
                add(&mut why, [Why::Transistor(form.part)]);
            }
            let takes = match form.sort {
                Sort::Load => self.takes(law, loads).unwrap_or_else(|more| {
                    add(&mut why, more);
                    [0.0; 3]
                }),
                _ => [0.0; 3],
            };
            let all = numbers(form, takes);
            ranges.extend((0..).zip(&all).filter(|(_, [least, _, most])| least < most).map(|(place, range)| ((law, place), *range)));
            let stances = self.stances(form);
            if stances.len() > 1 {
                ways.push((law, stances));
            }
            given.insert(law, all);
        }
        let counts: Vec<u32> = ways.iter().map(|(_, ways)| ways.len() as u32).collect();
        let is_whole = is_tried_whole(&counts, ranges.len(), self.asked.most);
        let mut solved = Solved { states: Vec::new(), ways, ranges, is_whole, why };
        if !solved.why.is_empty() {
            return solved;
        }
        if !is_whole {
            let usual = self.usual(&solved);
            solved.why = vec![Why::Many(pin, states(&counts, solved.ranges.len()))];
            match self.settled(at, &given, &usual, None) {
                Ok(values) => solved.states.push(Tried { choices: usual, values }),
                Err(more) => add(&mut solved.why, more),
            }
            return solved;
        }
        for state in 0..states(&counts, solved.ranges.len()) as u32 {
            let choices = choices(&solved, &counts, state);
            match self.settled(at, &given, &choices, None) {
                Ok(values) => solved.states.push(Tried { choices, values }),
                Err(more) => {
                    solved.states.clear();
                    add(&mut solved.why, more);
                    return solved;
                }
            }
        }
        solved
    }

    /// The state that a circuit is in as a rule: each number as it is stated, and a switch as it is drawn.
    fn usual(&self, solved: &Solved) -> Choices {
        let stance = |(law, all): &(u32, Vec<Stance>)| {
            let is_closed = matches!(self.law(*law).form, Form::Switches { is_closed: true });
            let wanted = if is_closed { Stance::On } else { all[0] };
            ((*law, STANCE), wanted as u8)
        };
        solved.ways.iter().map(stance).chain(solved.ranges.iter().map(|(factor, _)| (*factor, End::Value as u8))).collect()
    }

    /// Solves a piece in one state. `None` where nothing holds it. `instead` puts a current in the place of a law.
    fn settled(&self, at: usize, given: &BTreeMap<u32, Vec<[f64; 3]>>, choices: &Choices, instead: Option<(u32, f64)>) -> Result<Option<Values>, Vec<Why>> {
        let piece = &self.pieces[at];
        let chosen = |factor: Factor| choices.iter().find(|(one, _)| *one == factor).map(|(_, choice)| *choice);
        let stance = |law: u32| match (chosen((law, STANCE)), self.stances(self.law(law))) {
            (_, all) if all.len() == 1 => all[0],
            (Some(choice), all) => all.into_iter().find(|one| *one as u8 == choice).unwrap_or(Stance::Off),
            (None, _) => Stance::Off,
        };
        if let Some(island) = &piece.island {
            let place = |law: &Law| piece.laws.iter().copied().find(|at| std::ptr::eq(self.law(*at), law));
            let leads = |law: &Law| place(law).map_or(leads_ever(law), |at| self.leads(law, stance(at)));
            if !is_held_in(self.circuit, &self.found.sets, &self.found.laws, island, leads) {
                return Ok(None);
            }
        }
        // The ground, then the metals of the piece and of what holds it, then the insides of sources, then what counts charge.
        let mut metals: Vec<Option<u32>> = vec![self.circuit.ground.map(|pin| self.metal(pin))];
        let edge = piece.chain.iter().flat_map(|law| self.ends(*law)).map(|(_, metal)| metal);
        for metal in piece.metals.iter().copied().chain(edge) {
            if !metals.contains(&Some(metal)) {
                metals.push(Some(metal));
            }
        }
        let place = |metals: &[Option<u32>], pin: u32| metals.iter().position(|one| *one == Some(self.metal(pin))).map_or(GROUND, |at| at as u32);
        let mut amps: BTreeMap<u32, RBig> = BTreeMap::new();
        let mut standing: Vec<(u32, u32, u32, Stood)> = Vec::new();
        for (law, all) in given {
            let of = self.law(*law);
            let numbers: Vec<f64> = (0..)
                .zip(all)
                .map(|(number, [least, value, most])| match chosen((*law, number)) {
                    Some(choice) if choice == End::Least as u8 => *least,
                    Some(choice) if choice == End::Most as u8 => *most,
                    _ => *value,
                })
                .collect();
            let mut inside = None;
            let listed = match instead.filter(|(other, _)| other == law) {
                Some((_, amperes)) => vec![(Some(of.a), Some(of.b), Stood::Flows(amperes))],
                None => stood(of, stance(*law), &numbers),
            };
            for (a, b, what) in listed {
                let mut end = |pin: Option<u32>| match pin {
                    Some(pin) => place(&metals, pin),
                    None => *inside.get_or_insert_with(|| {
                        metals.push(None);
                        metals.len() as u32 - 1
                    }),
                };
                let (from, to) = (end(a), end(b));
                if let Stood::Flows(amperes) = what {
                    amps.insert(*law, exact(amperes));
                }
                // Between two pins of one metal nothing flows, but a source that is joined to itself has no answer.
                let is_free = from == to && (matches!(what, Stood::Ohms(_) | Stood::Flows(_)) || matches!(of.form, Form::Passes { .. }));
                if !is_free {
                    standing.push((*law, from, to, what));
                }
            }
            amps.entry(*law).or_insert(RBig::ZERO);
        }
        let (mut parts, mut of, mut own) = (vec![ground(0)], vec![None], metals.len() as u32);
        for (law, a, b, what) in &standing {
            let made = what.parts(parts.len() as u32, *a, *b, own);
            own += u32::from(matches!(what, Stood::Ohms(_)));
            of.extend(made.iter().map(|_| Some(*law)));
            parts.extend(made);
        }
        (self.asked.watch)(&Handed { parts: &parts, of: &of, metals: &metals, instead: instead.map(|(law, _)| law) });
        let settled = settle(&parts, own, metals.len() as u32).map_err(|error| match error {
            Unanswered::NotOne | Unanswered::NotTaken(_) => vec![Why::NotOne(self.pin_of(at))],
        })?;
        for (law, efforts) in of.iter().zip(&settled.efforts) {
            // The first part of a law carries its current as its first effort.
            if let Some(law) = law.filter(|law| !matches!(self.law(*law).sort, Sort::Load) && amps.get(law) == Some(&RBig::ZERO)) {
                amps.insert(law, efforts[0].clone());
            }
        }
        let volts = metals.iter().zip(settled.rates).filter_map(|(metal, volts)| Some(((*metal)?, volts))).collect();
        Ok(Some(Values { volts, amps }))
    }

    // ---- Asking the pieces

    fn piece_with(&self, of: Of) -> Option<usize> {
        match of {
            Of::Volts(metal) => self.of_metal.get(&metal).copied(),
            Of::Out(law, _) => self.pieces.iter().position(|piece| piece.laws.contains(&law)),
        }
    }

    fn value(&self, of: Of, tried: &Tried) -> RBig {
        let Some(values) = &tried.values else { return RBig::ZERO };
        match of {
            Of::Volts(metal) => values.volts.get(&metal).cloned().unwrap_or(RBig::ZERO),
            Of::Out(law, end) => {
                let amps = values.amps.get(&law).cloned().unwrap_or(RBig::ZERO);
                let is_low = tried.choices.contains(&((law, STANCE), Stance::Low as u8));
                match end {
                    0 => amps,
                    // Of a driven pin only the rail that it leads to carries its current.
                    1 if is_low => RBig::ZERO,
                    2 if !is_low => RBig::ZERO,
                    _ => -amps,
                }
            }
        }
    }

    fn total(&self, sum: &[(Of, i32)], tried: &Tried) -> RBig {
        sum.iter().fold(RBig::ZERO, |all, (of, times)| all + self.value(*of, tried) * RBig::from(*times))
    }

    /// Puts each term of a sum to a piece that can answer it. A metal without one is held by nothing.
    fn by_piece(&self, sum: &[(Of, i32)]) -> Result<BTreeMap<usize, Sum>, Why> {
        let mut all: BTreeMap<usize, Sum> = BTreeMap::new();
        for (of, times) in sum {
            match (self.piece_with(*of), of) {
                (Some(piece), _) => all.entry(piece).or_default().push((*of, *times)),
                (None, Of::Volts(metal)) => {
                    let pin = self.found.sets.metal.iter().position(|one| one == metal).unwrap_or(0);
                    return Err(Why::NothingHolds(pin as u32));
                }
                (None, Of::Out(..)) => {}
            }
        }
        Ok(all)
    }

    /// The least and the most of a sum over every state, or over those in which one law stands in one way. Both ends occur:
    /// the pieces are matched by the choices that they share.
    fn reckon(&mut self, sum: &[(Of, i32)], loads: Loads, only: Option<(u32, Stance)>) -> Reckoned {
        let mut got = Reckoned { range: None, met: None, pieces: Vec::new(), is_held: true, why: Vec::new(), tried: 1, of: 1 };
        let terms = match self.by_piece(sum) {
            Ok(terms) => terms,
            Err(why) => return Reckoned { is_held: false, why: vec![why], tried: 0, of: 0, ..got },
        };
        got.pieces = terms.keys().copied().collect();
        let solved: Vec<(usize, Rc<Solved>)> = got.pieces.clone().into_iter().map(|piece| (piece, self.solve(piece, loads))).collect();
        let is_asked = |tried: &Tried| only.is_none_or(|(law, stance)| tried.choices.iter().all(|((of, what), way)| (*of, *what) != (law, STANCE) || *way == stance as u8));
        // How many states they have together.
        let mut factors: BTreeSet<Factor> = BTreeSet::new();
        let mut ways: BTreeMap<u32, u32> = BTreeMap::new();
        for (piece, one) in &solved {
            add(&mut got.why, one.why.iter().copied());
            factors.extend(one.ranges.iter().map(|(factor, _)| *factor));
            ways.extend(one.ways.iter().map(|(law, all)| (*law, if only.is_some_and(|(only, _)| only == *law) { 1 } else { all.len() as u32 })));
            // What stands open carries nothing, whether something holds its ends or not.
            let is_open = |tried: &Tried| terms[piece].iter().all(|(of, _)| matches!(of, Of::Out(law, _) if tried.choices.contains(&((*law, STANCE), Stance::Off as u8))));
            if one.states.iter().any(|tried| is_asked(tried) && tried.values.is_none() && !is_open(tried)) {
                got.is_held = false;
                add(&mut got.why, [Why::NothingHolds(self.pin_of(*piece))]);
            }
        }
        got.of = states(&ways.values().copied().collect::<Vec<_>>(), factors.len());
        got.tried = match () {
            () if solved.iter().any(|(_, one)| one.states.is_empty()) => 0,
            () if solved.iter().all(|(_, one)| one.is_whole) => got.of,
            () => 1,
        };
        if !got.is_held || got.tried == 0 {
            return got;
        }
        let occurs: Vec<Vec<bool>> = solved.iter().map(|(piece, one)| self.occurring(*piece, one, loads)).collect();
        got.range = self.ends_of(&solved, &terms, |at, state| is_asked(&solved[at].1.states[state]));
        got.met = self.ends_of(&solved, &terms, |at, state| is_asked(&solved[at].1.states[state]) && occurs[at][state]);
        got
    }

    /// Which states of a piece surely occur. A load that a state has below its return takes nothing in truth, a diode with a
    /// current against its arrow blocks, and one without a current has no drop. Such a state only bounds what occurs.
    fn occurring(&mut self, piece: usize, solved: &Solved, loads: Loads) -> Vec<bool> {
        let mut others: BTreeMap<u32, Option<[RBig; 2]>> = BTreeMap::new();
        let drawn: Vec<(u32, u32, u32)> = self.pieces[piece]
            .laws
            .iter()
            .filter(|law| self.law(**law).sort == Sort::Load)
            .map(|law| (*law, self.metal(self.law(*law).a), self.metal(self.law(*law).b)))
            .collect();
        // Where the other end is in another piece, anywhere that it can be.
        for metal in drawn.iter().flat_map(|(_, upper, lower)| [*upper, *lower]) {
            let is_here = solved.states.iter().filter_map(|tried| tried.values.as_ref()).take(1).any(|values| values.volts.contains_key(&metal));
            if let Some(other) = self.of_metal.get(&metal).copied().filter(|_| !is_here && !others.contains_key(&metal)) {
                let mut range = None;
                for values in self.solve(other, loads).states.iter().filter_map(|tried| tried.values.as_ref()) {
                    let volts = values.volts.get(&metal).cloned().unwrap_or(RBig::ZERO);
                    widen(&mut range, [volts.clone(), volts]);
                }
                others.insert(metal, range);
            }
        }
        let diodes: Vec<(u32, RBig)> =
            self.pieces[piece].laws.iter().filter_map(|law| if let Form::Passes { amperes, .. } = self.law(*law).form { Some((*law, exact(amperes))) } else { None }).collect();
        let is_so = |tried: &Tried| {
            let Some(values) = &tried.values else { return true };
            let has_drop = |law: u32| !tried.choices.contains(&((law, 0), End::Least as u8));
            let is_right = |(law, most): &(u32, RBig)| values.amps.get(law).is_some_and(|amps| conducts_so(amps, most, has_drop(*law)));
            if !diodes.iter().all(is_right) {
                return false;
            }
            drawn.iter().all(|(law, upper, lower)| {
                let volts = |metal: &u32, end: usize| values.volts.get(metal).cloned().or_else(|| others.get(metal)?.as_ref().map(|range| range[end].clone()));
                let amps = values.amps.get(law).cloned().unwrap_or(RBig::ZERO);
                // Where nothing holds the other end the load takes nothing.
                volts(upper, 0).zip(volts(lower, 1)).map_or(amps == RBig::ZERO, |(upper, lower)| draws_so(&amps, &upper, &lower))
            })
        };
        solved.states.iter().map(is_so).collect()
    }

    /// The least and the most of a sum over the states that `is_kept` names, by the place of the piece and of the state.
    fn ends_of(&self, solved: &[(usize, Rc<Solved>)], terms: &BTreeMap<usize, Sum>, is_kept: impl Fn(usize, usize) -> bool) -> Option<[RBig; 2]> {
        // Every state of a piece makes the same choices.
        let has = |one: &Solved, factor: &Factor| one.states.first().is_some_and(|tried| tried.choices.iter().any(|(has, _)| has == factor));
        let mut all: Vec<(Choices, [RBig; 2])> = vec![(Vec::new(), [RBig::ZERO, RBig::ZERO])];
        for (at, (piece, one)) in solved.iter().enumerate() {
            let is_shared = |factor: &Factor| solved.iter().any(|(other, one)| other != piece && has(one, factor));
            let is_later = |factor: &Factor| solved[at + 1..].iter().any(|(_, one)| has(one, factor));
            let mut here: BTreeMap<Choices, Option<[RBig; 2]>> = BTreeMap::new();
            for (_, tried) in one.states.iter().enumerate().filter(|(state, _)| is_kept(at, *state)) {
                let key: Choices = tried.choices.iter().filter(|(factor, _)| is_shared(factor)).copied().collect();
                let total = self.total(&terms[piece], tried);
                widen(here.entry(key).or_default(), [total.clone(), total]);
            }
            let mut next: BTreeMap<Choices, Option<[RBig; 2]>> = BTreeMap::new();
            for (key, range) in &all {
                for (with, more) in here.iter().filter_map(|(with, more)| Some((with, more.as_ref()?))) {
                    let is_same = with.iter().all(|(factor, choice)| key.iter().all(|(other, chosen)| other != factor || chosen == choice));
                    if is_same {
                        let mut both: Choices = key.iter().chain(with).filter(|(factor, _)| is_later(factor)).copied().collect();
                        both.sort_unstable();
                        both.dedup();
                        widen(next.entry(both).or_default(), [&range[0] + &more[0], &range[1] + &more[1]]);
                    }
                }
            }
            all = next.into_iter().filter_map(|(key, range)| Some((key, range?))).collect();
        }
        all.into_iter().fold(None, |mut whole, (_, range)| {
            widen(&mut whole, range);
            whole
        })
    }

    /// The least and the most volts of a metal over the states that surely occur.
    pub fn volts(&mut self, metal: u32) -> Option<[RBig; 2]> {
        self.reckon(&[(Of::Volts(metal), 1)], Loads::Stated, None).met
    }

    /// The same for what leaves the metal of the first end of a law into its part.
    pub fn amperes(&mut self, law: u32) -> Option<[RBig; 2]> {
        self.piece_with(Of::Out(law, 0))?;
        self.reckon(&[(Of::Out(law, 0), 1)], Loads::Stated, None).met
    }

    /// Each state of the piece that has these metals, by the end of each range, with the sum in it. For a table.
    pub fn each_state(&mut self, sum: &[(Of, i32)], mut take: impl FnMut(&dyn Fn(u32, u8) -> Option<End>, &RBig)) {
        let Ok(terms) = self.by_piece(sum) else { return };
        let solved: Vec<(usize, Rc<Solved>)> = terms.keys().map(|piece| (*piece, self.solve(*piece, Loads::Stated))).collect();
        self.joint(&solved, &mut |states| {
            let total = states.iter().zip(&solved).fold(RBig::ZERO, |all, (tried, (piece, _))| all + self.total(&terms[piece], tried));
            let end = |law: u32, number: u8| {
                let (_, choice) = states.iter().flat_map(|tried| &tried.choices).find(|(factor, _)| *factor == (law, number))?;
                Some(if *choice == End::Least as u8 { End::Least } else { End::Most })
            };
            take(&end, &total);
        });
    }

    /// Hands out each choice of one state for each piece in which they agree.
    fn joint<'s>(&self, solved: &'s [(usize, Rc<Solved>)], take: &mut dyn FnMut(&[&'s Tried])) {
        fn go<'s>(solved: &'s [(usize, Rc<Solved>)], so_far: &mut Vec<&'s Tried>, take: &mut dyn FnMut(&[&'s Tried])) {
            let Some((_, one)) = solved.get(so_far.len()) else { return take(so_far) };
            for tried in &one.states {
                let agrees = |other: &&Tried| tried.choices.iter().all(|(factor, choice)| other.choices.iter().all(|(has, chosen)| has != factor || chosen == choice));
                if so_far.iter().all(agrees) {
                    so_far.push(tried);
                    go(solved, so_far, take);
                    so_far.pop();
                }
            }
        }
        go(solved, &mut Vec::with_capacity(solved.len()), take);
    }

    /// What a load sees from its two ends: the volts with nothing taken, and the ohms. `end` picks the numbers, and switches and
    /// driven pins are as they are as a rule. The servo's torque comes of these two (ELC-W7).
    pub fn seen(&mut self, law: u32, end: impl Fn(u32, u8) -> End) -> Option<[RBig; 2]> {
        // A metal that no law touches but this one is in no piece, and nothing holds it.
        if self.ends(law).iter().any(|(_, metal)| !self.of_metal.contains_key(metal)) {
            return None;
        }
        let mut all = [RBig::ZERO, RBig::ZERO];
        for piece in self.pieces_of(law) {
            let solved = self.solve(piece, Loads::Stated);
            if solved.states.is_empty() {
                return None;
            }
            let usual = self.usual(&solved);
            let choices = usual.into_iter().map(|((law, what), way)| ((law, what), if what == STANCE { way } else { end(law, what) as u8 })).collect();
            let [open, ohms] = self.seen_in(piece, law, &choices)?;
            all = [&all[0] + open, &all[1] + ohms];
        }
        Some(all)
    }

    /// [`Study::seen`] in the state that a trial is made at: each number as it is stated, and each load, for which nobody states
    /// one, at whichever of its ends leaves the fewest volts, with those that are at their most. What a load takes changes these
    /// volts in a line, whatever the others take, and never the ohms. So each is asked alone.
    pub fn seen_at_worst(&mut self, law: u32) -> Option<([RBig; 2], Vec<u32>)> {
        let mut loads: Vec<Factor> = Vec::new();
        for piece in self.pieces_of(law) {
            for (factor, _) in &self.solve(piece, Loads::Stated).ranges {
                if factor.0 != law && self.law(factor.0).sort == Sort::Load && !loads.contains(factor) {
                    loads.push(*factor);
                }
            }
        }
        let (mut least, mut most) = (Vec::new(), Vec::new());
        for load in loads {
            let at = |end: End| move |law: u32, number: u8| if (law, number) == load { end } else { End::Value };
            let ([low, _], [high, _]) = (self.seen(law, at(End::Least))?, self.seen(law, at(End::Most))?);
            if low < high { least.push(load) } else { most.push(load) }
        }
        let end = |law: u32, number: u8| match () {
            () if least.contains(&(law, number)) => End::Least,
            () if most.contains(&(law, number)) => End::Most,
            () => End::Value,
        };
        let seen = self.seen(law, end)?;
        Some((seen, most.into_iter().map(|(law, _)| law).collect()))
    }

    /// What a driven pin gives and takes at the most, by its law. Nothing where that is not surely worked out.
    pub(super) fn carried(&mut self, law: u32) -> Option<[Most; 2]> {
        self.carried_by(&[(Of::Out(law, 0), 1)])
    }

    fn carried_by(&mut self, sum: &[(Of, i32)]) -> Option<[Most; 2]> {
        let got = self.reckon(sum, Loads::Stated, None);
        let (went, _) = self.went(&got, None, &mut Vec::new());
        let range = got.range.filter(|_| stands(Stands::Passed, went) == Stands::Passed)?;
        // What leaves the metal into the pin is what the pin takes.
        let [gives, takes] = outward(&range);
        let met = got.met.map_or([0.0; 2], |[least, most]| [near(&least), near(&most)]);
        let most = |met: f64, above: f64| Most { met: met.max(0.0), above: Some(above.max(0.0)) };
        Some([most(-met[0], -gives), most(met[1], takes)])
    }

    /// The same of the driven pins of these laws together.
    pub(super) fn carried_together(&mut self, laws: &[u32]) -> Option<[Most; 2]> {
        let sum: Sum = laws.iter().map(|law| (Of::Out(*law, 0), 1)).collect();
        self.carried_by(&sum)
    }

    /// The fewest volts of one metal above another, where that is surely worked out.
    pub(super) fn stands_above(&mut self, upper: u32, lower: u32) -> Option<f64> {
        self.sure_of(&[(Of::Volts(upper), 1), (Of::Volts(lower), -1)], None).ok().map(|got| outward(&got.range)[0])
    }

    // ---- What a circuit that `inrush.rs` makes is asked

    fn sure_of(&mut self, sum: &[(Of, i32)], but: Option<u32>) -> Result<Surely, Vec<Why>> {
        let got = self.reckon(sum, Loads::Stated, None);
        let mut why = got.why.clone();
        let (went, _) = self.went(&got, but, &mut why);
        match (got.range, got.met) {
            (Some(range), Some(met)) if stands(Stands::Passed, went) == Stands::Passed => Ok(Surely { range, met, went }),
            _ => Err(why),
        }
    }

    /// What is got for a limit, where nothing is missing.
    pub(super) fn surely(&mut self, check: Check) -> Result<Surely, Vec<Why>> {
        let Put { sum, but, .. } = self.asks(check).ok_or_else(Vec::new)?;
        self.sure_of(&sum, but)
    }

    pub(super) fn surely_over(&mut self, upper: u32, lower: u32) -> Result<Surely, Vec<Why>> {
        self.sure_of(&self.over(upper, Some(lower)), None)
    }

    /// The numbers of the file behind it.
    pub(super) fn reads_for(&mut self, check: Check) -> BTreeSet<Read> {
        let Some(Put { sum, but, .. }) = self.asks(check) else { return BTreeSet::new() };
        let got = self.reckon(&sum, Loads::Stated, None);
        self.went(&got, but, &mut Vec::new()).1
    }

    /// What a load takes at the most, whatever the others do.
    pub(super) fn takes_most(&mut self, law: u32) -> Result<f64, Vec<Why>> {
        self.takes(law, Loads::Any).map(|[_, _, most]| most)
    }

    /// The metal whose volts a limit is about, and the one that they are counted from.
    pub(super) fn pair_of(&self, check: Check) -> Option<[u32; 2]> {
        match self.asks(check)?.sum[..] {
            [(Of::Volts(upper), 1), (Of::Volts(lower), -1)] => Some([upper, lower]),
            _ => None,
        }
    }

    /// The metals whose volts a limit is about.
    pub(super) fn metals_of(&self, check: Check) -> Vec<u32> {
        let sum = self.asks(check).map(|put| put.sum).unwrap_or_default();
        sum.into_iter().filter_map(|(of, _)| if let Of::Volts(metal) = of { Some(metal) } else { None }).collect()
    }

    /// Whether something holds the volts of a pin in every state.
    pub fn is_held_always(&mut self, pin: u32) -> bool {
        self.reckon(&[(Of::Volts(self.metal(pin)), 1)], Loads::Stated, None).is_held
    }

    /// Why the volts that a load gets are not surely worked out, but for a state in which nothing holds them, such as with a
    /// switch open.
    pub fn doubts(&mut self, law: u32) -> Vec<Why> {
        let of = self.law(law);
        let got = self.reckon(&self.over(of.a, Some(of.b)), Loads::Stated, None);
        let mut why = got.why.clone();
        let (went, _) = self.went(&got, None, &mut why);
        why.retain(|why| !matches!(why, Why::NothingHolds(_)));
        if why.is_empty() && !(went.is_covered && went.is_fed) {
            why.push(Why::NotOne(of.a));
        }
        why
    }

    fn pieces_of(&self, law: u32) -> Vec<usize> {
        (0..self.pieces.len()).filter(|piece| self.pieces[*piece].laws.contains(&law)).collect()
    }

    fn seen_in(&mut self, piece: usize, law: u32, choices: &Choices) -> Option<[RBig; 2]> {
        let mut given = BTreeMap::new();
        for other in self.laws_of(piece) {
            let of = self.law(other);
            let takes = if of.sort == Sort::Load { self.takes(other, Loads::Stated).ok()? } else { [0.0; 3] };
            given.insert(other, numbers(of, takes));
        }
        let is_first = self.pieces_of(law).first() == Some(&piece);
        let ends = [self.metal(self.law(law).a), self.metal(self.law(law).b)];
        let across = |amperes: f64| -> Option<RBig> {
            let values = self.settled(piece, &given, choices, Some((law, amperes))).ok()??;
            // A held end is in the pieces of both, and is counted once.
            let volts = |metal: u32| {
                let is_here = if self.is_held[metal as usize] { is_first } else { self.pieces[piece].metals.contains(&metal) };
                values.volts.get(&metal).filter(|_| is_here).cloned().unwrap_or(RBig::ZERO)
            };
            Some(volts(ends[0]) - volts(ends[1]))
        };
        let open = across(0.0)?;
        let ohms = &open - across(1.0)?;
        Some([open, ohms])
    }

    // ---- What a result stands on

    /// Why the ranges do not stand for all that the parts of a piece can do.
    fn uncovered(&mut self, piece: usize) -> Vec<Why> {
        let mut why = Vec::new();
        for law in self.pieces[piece].laws.clone() {
            let of = self.law(law);
            match of.form {
                Form::Passes { amperes, .. } => {
                    let got = self.reckon(&[(Of::Out(law, 0), 1)], Loads::Any, None);
                    let is_right = got.range.is_some_and(|[least, most]| least >= RBig::ZERO && most <= exact(amperes));
                    if !is_right {
                        add(&mut why, [Why::Diode(of.part)]);
                    }
                }
                Form::Takes(_) | Form::Converts { .. } if self.draws(law) => {
                    let across = [(Of::Volts(self.metal(of.a)), 1), (Of::Volts(self.metal(of.b)), -1)];
                    let got = self.reckon(&across, Loads::Any, None);
                    if !got.range.is_some_and(|[least, _]| least > RBig::ZERO) {
                        add(&mut why, [Why::Pulls(of.part)]);
                    }
                }
                _ => {}
            }
        }
        why
    }

    /// Whether a load takes something in each state, which it can only while its supply is above its return.
    fn draws(&mut self, law: u32) -> bool {
        self.takes(law, Loads::Stated).is_ok_and(|[least, ..]| least > 0.0)
    }

    /// All pieces and regulators that a result on these pieces stands on.
    fn stands_on(&mut self, pieces: &[usize]) -> (BTreeSet<usize>, BTreeSet<u32>) {
        let (mut all, mut regulators) = (BTreeSet::new(), BTreeSet::new());
        let mut left: Vec<usize> = pieces.to_vec();
        while let Some(piece) = left.pop() {
            if !all.insert(piece) {
                continue;
            }
            for law in self.laws_of(piece) {
                let of = self.law(law);
                if of.sort == Sort::Load && self.draws(law) {
                    left.extend(self.pieces_of(law));
                }
                if matches!(of.form, Form::Holds(_) | Form::Converts { .. }) && regulators.insert(of.part) {
                    for (sum, _) in self.needs(of.part).into_iter().flatten() {
                        left.extend(self.by_piece(&sum).into_iter().flat_map(BTreeMap::into_keys));
                    }
                }
            }
        }
        (all, regulators)
    }

    /// What a regulator needs: its input, what its input is above its output, and what it gives, each with its limits.
    fn needs(&self, part: u32) -> [Option<(Sum, [Option<f64>; 2])>; 3] {
        let Some(regulator) = self.circuit.parts[part as usize].regulator else { return [None, None, None] };
        let over = |upper: u32, lower: u32| vec![(Of::Volts(self.metal(upper)), 1), (Of::Volts(self.metal(lower)), -1)];
        [
            Some((over(regulator.input, regulator.back), [Some(regulator.input_least), regulator.input_most])),
            regulator.dropout.filter(|_| regulator.way == Way::Linear).map(|least| (over(regulator.input, regulator.output), [Some(least), None])),
            Some((self.given(part), [Some(0.0), regulator.current_most])),
        ]
    }

    /// Everything that checks of these limits can read, found without a solve: the pieces that hang on what is asked by a load,
    /// by what holds their edge or by a regulator, whether a state needs them or not.
    pub fn reads_of(&self, checks: &[Check]) -> Reads {
        let puts: Vec<(Check, Put)> = checks.iter().filter_map(|check| Some((*check, self.asks(*check)?))).collect();
        let ends = |law: u32| self.ends(law).into_iter().filter_map(|(_, metal)| self.of_metal.get(&metal).copied());
        let mut pieces = BTreeSet::new();
        let mut regulators = BTreeSet::new();
        let mut left: Vec<usize> = Vec::new();
        for (_, put) in &puts {
            left.extend(put.sum.iter().filter_map(|(of, _)| self.piece_with(*of)));
            regulators.extend(put.but);
            left.extend(put.but.into_iter().flat_map(|part| self.pieces_needed(part)));
        }
        while let Some(piece) = left.pop() {
            if !pieces.insert(piece) {
                continue;
            }
            for law in self.laws_of(piece) {
                left.extend(self.pieces_of(law));
                left.extend(ends(law));
                let of = self.law(law);
                if matches!(of.form, Form::Holds(_) | Form::Converts { .. }) && regulators.insert(of.part) {
                    left.extend(self.pieces_needed(of.part));
                }
            }
        }
        let mut laws: BTreeSet<u32> = pieces.iter().flat_map(|piece| self.laws_of(*piece)).collect();
        laws.extend(puts.iter().flat_map(|(_, put)| &put.sum).filter_map(|(of, _)| if let Of::Out(law, _) = of { Some(*law) } else { None }));
        let metals: BTreeSet<u32> = laws
            .iter()
            .flat_map(|law| self.ends(*law))
            .map(|(_, metal)| metal)
            .chain(puts.iter().flat_map(|(_, put)| &put.sum).filter_map(|(of, _)| if let Of::Volts(metal) = of { Some(*metal) } else { None }))
            .collect();
        let numbers: BTreeSet<Read> = laws
            .iter()
            .flat_map(|law| self.reads(*law))
            .chain(regulators.iter().flat_map(|part| NEEDS.map(|name| Read::Part(*part, name))))
            .chain(puts.iter().flat_map(|(_, put)| put.reads.iter().copied()))
            .collect();
        Reads {
            asked: puts.iter().map(|(check, put)| (*check, put.sum.clone(), put.only.map(|(_, stance)| stance as u8))).collect(),
            metals: metals
                .into_iter()
                .map(|metal| {
                    let piece = self.of_metal.get(&metal).map(|piece| &self.pieces[*piece]);
                    let ground = self.circuit.ground.is_some_and(|pin| self.metal(pin) == metal);
                    (metal, [ground, self.is_held[metal as usize], piece.is_some(), piece.is_some_and(|one| one.is_sure), piece.is_some_and(|one| one.is_ever)])
                })
                .collect(),
            named: pieces.iter().map(|piece| (self.pin_of(*piece), self.pieces[*piece].metals.len() as u32)).collect(),
            assumed: numbers.into_iter().filter(|read| (self.asked.is_assumed)(*read)).collect(),
            laws: laws.into_iter().collect(),
            regulators: regulators.into_iter().collect(),
            pieces,
        }
    }

    fn pieces_needed(&self, part: u32) -> Vec<usize> {
        self.needs(part).into_iter().flatten().flat_map(|(sum, _)| sum).filter_map(|(of, _)| self.piece_with(of)).collect()
    }

    /// Whether anything takes something from a regulator.
    pub fn gives_something(&self, part: u32) -> bool {
        self.needs(part)[2].as_ref().is_some_and(|(sum, _)| !sum.is_empty())
    }

    /// Whether nothing was worked out so far but what these reads name.
    pub fn kept_to(&self, reads: &Reads) -> bool {
        self.solved.keys().all(|(piece, _)| reads.pieces.contains(piece))
    }

    /// Whether a regulator has what it needs, by its numbers alone.
    fn has_its_needs(&mut self, part: u32) -> bool {
        let needs = self.needs(part);
        let is_said = needs[2].as_ref().is_some_and(|(sum, limits)| sum.is_empty() || limits[1].is_some());
        is_said && needs.into_iter().flatten().all(|(sum, limits)| self.own(&sum, limits, None).0 == Stands::Passed)
    }

    fn own(&mut self, sum: &[(Of, i32)], limits: [Option<f64>; 2], only: Option<(u32, Stance)>) -> (Stands, Reckoned) {
        let got = self.reckon(sum, Loads::Stated, only);
        let limits = limits.map(|limit| limit.map(exact));
        let stands = got.range.as_ref().map_or(Stands::NotKnown, |range| judge(got.met.as_ref(), range, [limits[0].as_ref(), limits[1].as_ref()]));
        (stands, got)
    }

    /// How the working out went for these pieces, but for what the regulator `but` needs itself.
    fn went(&mut self, got: &Reckoned, but: Option<u32>, why: &mut Vec<Why>) -> (Went, BTreeSet<Read>) {
        let (pieces, regulators) = self.stands_on(&got.pieces);
        let mut is_covered = true;
        for piece in &pieces {
            let solved = self.solve(*piece, Loads::Stated);
            let more = self.uncovered(*piece);
            is_covered &= solved.is_whole && solved.why.is_empty() && more.is_empty();
            add(why, solved.why.iter().copied().chain(more));
        }
        let mut is_fed = true;
        for part in regulators.iter().filter(|part| Some(**part) != but) {
            if !self.has_its_needs(*part) {
                is_fed = false;
                add(why, [Why::Regulator(*part)]);
            }
        }
        let went = Went { is_held: got.is_held, is_answered: got.range.is_some(), is_covered, is_fed, tried: got.tried, of: got.of };
        let laws: BTreeSet<u32> = pieces.iter().flat_map(|piece| self.laws_of(*piece)).collect();
        let mut reads: BTreeSet<Read> = laws.into_iter().flat_map(|law| self.reads(law)).collect();
        for part in regulators {
            reads.extend(NEEDS.map(|name| Read::Part(part, name)));
        }
        (went, reads)
    }

    /// The numbers of the file that a law is made of.
    fn reads(&self, law: u32) -> Vec<Read> {
        let of = self.law(law);
        let part = &self.circuit.parts[of.part as usize];
        let is_pull = |pin: u32| self.circuit.pins[pin as usize].pull_resistance.is_some();
        let names: &[&'static str] = match (of.form, part.kind) {
            (Form::Drives { .. }, _) => return vec![Read::Pin(of.a, names::OUT_RESISTANCE)],
            (Form::Takes(_), _) if part.actuator.is_some_and(|actuator| [actuator.supply, actuator.back] == [of.a, of.b]) => {
                &[names::ACTUATOR_IDLE, names::ACTUATOR_STALL]
            }
            (Form::Takes(_), _) if [part.supply, part.back] == [Some(of.a), Some(of.b)] => &[names::CURRENT_IDLE, names::CURRENT_MOST],
            // A leak is a number of the pin that is no rail.
            (Form::Takes(_), _) => return [of.a, of.b].into_iter().filter(|pin| self.circuit.pins[*pin as usize].leak.is_some()).map(|pin| Read::Pin(pin, names::LEAK)).collect(),
            (Form::Resists(_), Kind::Resistor | Kind::Fuse) => &[names::RESISTANCE, names::TOLERANCE],
            (Form::Resists(_), Kind::Potentiometer) => &[names::RESISTANCE, names::TOLERANCE, names::POSITION],
            (Form::Resists(_), Kind::Inductor) => &[names::SERIES_RESISTANCE],
            (Form::Resists(_), Kind::Wire) => &[names::WIRE_AREA, names::WIRE_LENGTH],
            (Form::Resists(_), _) if is_pull(of.a) => return vec![Read::Pin(of.a, names::PULL_RESISTANCE)],
            (Form::Passes { .. }, _) => &[names::FORWARD_VOLTAGE, names::FORWARD_CURRENT, names::TOLERANCE],
            // One that stands in the place of a capacitor (`inrush.rs`).
            (Form::Feeds { .. }, _) if part.capacitance.is_some() => &[names::CAPACITANCE, names::SERIES_RESISTANCE, names::TOLERANCE],
            (Form::Feeds { .. }, _) => &[names::SOURCE_VOLTAGE, names::SOURCE_VOLTAGE_LEAST, names::SOURCE_VOLTAGE_MOST, names::SOURCE_RESISTANCE],
            (Form::Holds(_), _) => &[names::REGULATOR_VOLTAGE, names::REGULATOR_VOLTAGE_LEAST, names::REGULATOR_VOLTAGE_MOST],
            (Form::Converts { .. }, _) => &[names::EFFICIENCY, names::INPUT_LEAST, names::REGULATOR_OWN],
            _ => &[],
        };
        names.iter().map(|name| Read::Part(of.part, name)).collect()
    }

    // ---- The limits

    fn judged(&mut self, check: Check, sum: &[(Of, i32)], limits: [Option<f64>; 2], only: Option<(u32, Stance)>, but: Option<u32>, limit_reads: &[Read]) -> Judged {
        let (mut own, got) = self.own(sum, limits, only);
        let mut why = got.why.clone();
        if limits == [None; 2] {
            own = Stands::NotKnown;
        }
        let (went, reads) = self.went(&got, but, &mut why);
        if own == Stands::NotKnown && why.is_empty() && limits != [None; 2] {
            add(&mut why, [Why::Between]);
        }
        let sure = got.met.as_ref().zip(got.range.as_ref()).map(|(met, range)| sides(met, range));
        self.say(check, own, got.met.as_ref(), sure, limits, went, reads, limit_reads, why)
    }

    fn say(&self, check: Check, own: Stands, range: Option<&[RBig; 2]>, sure: Option<[[RBig; 2]; 2]>, limits: [Option<f64>; 2], went: Went, reads: BTreeSet<Read>, more: &[Read], why: Vec<Why>) -> Judged {
        let reads: BTreeSet<Read> = reads.into_iter().chain(more.iter().copied()).collect();
        let assumed = reads.into_iter().filter(|read| (self.asked.is_assumed)(*read)).count() as u32;
        let got = range.map(|[least, most]| [near(least), near(most)]);
        // The numbers may be held against a limit only when this could pass at all.
        let sure = sure.filter(|_| stands(Stands::Passed, went) == Stands::Passed).map(|sides| sides.each_ref().map(outward));
        Judged { check, stands: stands(own, went), got, limits, sure, beside: beside(went, assumed), why }
    }

    fn over(&self, upper: u32, lower: Option<u32>) -> Sum {
        let mut sum = vec![(Of::Volts(self.metal(upper)), 1)];
        sum.extend(lower.map(|lower| (Of::Volts(self.metal(lower)), -1)));
        sum
    }

    /// Every limit that the parts of the circuit state, in the order of the parts and then of the pins.
    pub fn checks(&mut self) -> Vec<Judged> {
        let mut all: Vec<Check> = Vec::new();
        let pins = (0..self.circuit.pins.len() as u32).collect::<Vec<_>>();
        for part in 0..self.circuit.parts.len() as u32 {
            all.extend([Check::Input(part), Check::Dropout(part), Check::Gives(part), Check::Rated(part), Check::Power(part), Check::Warmth(part)]);
        }
        all.extend(pins.iter().flat_map(|pin| [Check::Survives(*pin), Check::Works(*pin)]));
        all.extend(self.levels().into_iter().flat_map(|[from, to]| [Check::High(from, to), Check::Low(from, to)]));
        all.into_iter().filter_map(|check| self.check(check)).collect()
    }

    /// One limit. Nothing where the circuit states none.
    pub fn check(&mut self, check: Check) -> Option<Judged> {
        if let Check::Power(_) | Check::Warmth(_) = check {
            return self.power(check).filter(|one| one.limits != [None; 2]);
        }
        let Put { sum, limits, only, but, reads } = self.put(check)?;
        let mut one = self.judged(check, &sum, limits, only, but, &reads);
        // Whether something else on a regulator's wire takes what is pushed back is not known.
        if but.is_some() && matches!(check, Check::Gives(_)) && one.stands == Stands::Failed && one.got.is_some_and(|[_, most]| limits[1].is_none_or(|limit| most <= limit)) {
            one.stands = Stands::NotKnown;
        }
        // The same without the limit.
        if but.is_some() && matches!(check, Check::Gives(_)) {
            one.sure = one.sure.filter(|[least, _]| least[0] >= 0.0);
        }
        if let (Check::High(_, to) | Check::Low(_, to), [None, None]) = (check, limits) {
            add(&mut one.why, [Why::Unstated(self.circuit.pins[to as usize].part)]);
        }
        Some(one)
    }

    /// What a limit would be held against, whether the circuit states one or not. Its verdict is worth nothing then, and its
    /// numbers are what they are.
    pub fn measure(&mut self, check: Check) -> Option<Judged> {
        let mut one = if let Check::Power(_) | Check::Warmth(_) = check {
            self.power(check)?
        } else {
            let Put { sum, limits, only, but, reads } = self.asks(check)?;
            self.judged(check, &sum, limits, only, but, &reads)
        };
        one.why.retain(|why| *why != Why::Between);
        Some(one)
    }

    /// What is asked for a limit. Nothing where there is none, or where nothing is there to ask.
    fn put(&self, check: Check) -> Option<Put> {
        let is_limited = |put: &Put| match check {
            Check::Gives(_) => put.limits[1].is_some(),
            // That a level is not stated is said of it.
            Check::High(..) | Check::Low(..) => true,
            _ => put.limits != [None; 2],
        };
        self.asks(check).filter(is_limited)
    }

    fn asks(&self, check: Check) -> Option<Put> {
        let part = |at: u32| &self.circuit.parts[at as usize];
        let plain = |sum, limits, reads| Put { sum, limits, only: None, but: None, reads };
        match check {
            Check::Inrush(at) => self.asks(Check::Gives(at)).filter(|_| part(at).source.is_some()),
            Check::Sags(at) => self.asks(Check::Rated(at)),
            Check::SagsAt(at) => self.asks(Check::Works(at)),
            Check::Gives(at) if part(at).regulator.is_none() => {
                let most = part(at).source.filter(|source| source.is_present)?.current_most;
                // With ohms of its own its law has the current, the other way round.
                let law = (0..).zip(&self.found.laws).find(|(_, law)| law.part == at && matches!(law.form, Form::Feeds { .. }));
                let sum = match law {
                    Some((law, of)) if of.sort != Sort::Hold => vec![(Of::Out(law, 0), -1)],
                    _ => self.given(at),
                };
                Some(plain(sum, [None, most], vec![Read::Part(at, names::SOURCE_CURRENT_MOST)]))
            }
            Check::Input(at) | Check::Dropout(at) | Check::Gives(at) => {
                let [input, dropout, gives] = self.needs(at);
                let need = match check {
                    Check::Input(_) => input,
                    Check::Dropout(_) => dropout,
                    _ => gives,
                };
                let (sum, limits) = need.filter(|(sum, _)| !sum.is_empty())?;
                Some(Put { but: Some(at), ..plain(sum, limits, vec![]) })
            }
            Check::Rated(at) => {
                let limits = [part(at).rating[0], part(at).rating[1]];
                if part(at).kind == Kind::Breadboard {
                    return None;
                }
                let ends = match (supply_of(part(at)), back_of(part(at))) {
                    (Some(supply), Some(back)) => [supply, back],
                    _ if part(at).pins == 2 => [part(at).first_pin, part(at).first_pin + 1],
                    _ => return None,
                };
                let is_there = ends.iter().any(|pin| self.of_metal.contains_key(&self.metal(*pin)));
                let reads = vec![Read::Part(at, names::RATED_VOLTAGE_LEAST), Read::Part(at, names::RATED_VOLTAGE_MOST)];
                is_there.then(|| plain(self.over(ends[0], Some(ends[1])), limits, reads))
            }
            Check::Survives(at) | Check::Works(at) => {
                let pin = &self.circuit.pins[at as usize];
                let (limits, reads) = match check {
                    Check::Survives(_) => (pin.survives, [names::VOLTAGE_LEAST, names::VOLTAGE_MOST]),
                    _ => (pin.works, [names::WORKS_LEAST, names::WORKS_MOST]),
                };
                let back = back_of(part(pin.part));
                // A pin that nothing is at has no volts to ask for, and one that is its own return has none.
                let is_asked = self.of_metal.contains_key(&self.metal(at)) && back.map(|back| self.metal(back)) != Some(self.metal(at));
                is_asked.then(|| plain(self.over(at, back), limits, reads.map(|name| Read::Pin(at, name)).into()))
            }
            Check::High(from, to) | Check::Low(from, to) => {
                let law = self.found.laws.iter().position(|law| law.a == from && matches!(law.form, Form::Drives { .. }))?;
                let reader = &self.circuit.pins[to as usize];
                let (stance, limits, name) = match check {
                    Check::High(..) => (Stance::On, [reader.reads_high, None], names::READS_HIGH),
                    _ => (Stance::Low, [None, reader.reads_low], names::READS_LOW),
                };
                let sum = self.over(to, back_of(part(reader.part)));
                Some(Put { only: Some((law as u32, stance)), ..plain(sum, limits, vec![Read::Pin(to, name)]) })
            }
            Check::Power(at) | Check::Warmth(at) => {
                let (limit, names): (_, &[_]) = match check {
                    Check::Power(_) => (part(at).rating[3], &[names::RATED_POWER_MOST]),
                    _ => (part(at).rating[5].map(|kelvin| kelvin - KELVIN), &[names::THERMAL_RESISTANCE, names::RATED_TEMPERATURE_MOST]),
                };
                let is_there = part(at).source.is_none() && (matches!(check, Check::Power(_)) || part(at).thermal_resistance.is_some());
                let sum: Sum = self.takes_up(at).into_iter().flatten().flatten().collect();
                (is_there && !sum.is_empty()).then(|| plain(sum, [None, limit], names.iter().map(|name| Read::Part(at, name)).collect()))
            }
        }
    }

    /// The volts over each law of a part with the amperes through it, whose products are what the part takes up.
    fn takes_up(&self, at: u32) -> Vec<[Sum; 2]> {
        let is_own = |law: &u32| self.law(*law).part == at && self.is_steady(*law) && !matches!(self.law(*law).form, Form::Drives { .. });
        let term = |law: u32| {
            let of = self.law(law);
            // What a regulator holds gives power away, and does not say how much by itself.
            let amps = if of.sort == Sort::Hold { self.given(at).into_iter().map(|(of, times)| (of, -times)).collect() } else { vec![(Of::Out(law, 0), 1)] };
            [self.over(of.a, Some(of.b)), amps]
        };
        (0..self.found.laws.len() as u32).filter(is_own).map(term).collect()
    }

    /// What a part takes up, held against its most, or how warm that makes it. A product can be greater between two corners than at
    /// each, so it is judged from ranges.
    fn power(&mut self, check: Check) -> Option<Judged> {
        let (Check::Power(at) | Check::Warmth(at)) = check else { return None };
        let Put { sum: whole, limits, reads: limit_reads, .. } = self.asks(check)?;
        let terms = self.takes_up(at);
        let mut got = self.reckon(&whole, Loads::Stated, None);
        let mut why = got.why.clone();
        let mut above = RBig::ZERO;
        for [volts, amps] in &terms {
            match (self.reckon(volts, Loads::Stated, None).range, self.reckon(amps, Loads::Stated, None).range) {
                (Some(volts), Some(amps)) => above += &product(&volts, &amps)[1],
                _ => got.range = None,
            }
        }
        // Whatever a load takes, it gets no more than the square of what stands open over four times the ohms behind it.
        let mut laws = (0..self.found.laws.len() as u32).filter(|law| self.law(*law).part == at && self.is_steady(*law) && !matches!(self.law(*law).form, Form::Drives { .. }));
        if let (Some(law), None) = (laws.next(), laws.next()) {
            if let Some(most) = self.most_to(law).filter(|most| *most < above) {
                above = most;
            }
        }
        let (mut met, mut least) = (self.most_met(&terms), RBig::ZERO);
        // How much warmer than the air a part gets, by its watts.
        if let (Check::Warmth(_), Some(per_watt)) = (check, self.circuit.parts[at as usize].thermal_resistance) {
            let warm = |watts: &RBig, air: f64| warmed(watts, &exact(per_watt), &exact(air));
            met = met.map(|met| warm(&met, AIR[0]));
            above = warm(&above, AIR[1]);
            least = exact(AIR[0]);
        }
        let own = limits[1].map_or(Stands::NotKnown, |limit| judge_power(met.as_ref().unwrap_or(&least), &above, &exact(limit)));
        let range = met.filter(|_| got.range.is_some()).map(|met| [met, above]);
        // No power is asked for its least.
        let sure = range.clone().map(|range| [range.clone(), range]);
        let (went, reads) = self.went(&got, None, &mut why);
        if own == Stands::NotKnown && why.is_empty() {
            add(&mut why, [Why::Between]);
        }
        Some(self.say(check, own, range.as_ref(), sure, limits, went, reads, &limit_reads, why))
    }

    /// The most power of the states that were tried, where they are few enough to match.
    fn most_met(&mut self, terms: &[[Sum; 2]]) -> Option<RBig> {
        let whole: Sum = terms.iter().flatten().flatten().copied().collect();
        let pieces: Vec<usize> = self.by_piece(&whole).ok()?.into_keys().collect();
        let solved: Vec<(usize, Rc<Solved>)> = pieces.iter().map(|piece| (*piece, self.solve(*piece, Loads::Stated))).collect();
        let count = solved.iter().fold(1u64, |all, (_, one)| all.saturating_mul(one.states.len() as u64));
        if count > MOST_STATES * 64 {
            return None;
        }
        let split: Vec<[BTreeMap<usize, Sum>; 2]> =
            terms.iter().map(|[volts, amps]| Some([self.by_piece(volts).ok()?, self.by_piece(amps).ok()?])).collect::<Option<_>>()?;
        let occurs: Vec<Vec<bool>> = solved.iter().map(|(piece, one)| self.occurring(*piece, one, Loads::Stated)).collect();
        let is_met = |tried: &[&Tried]| {
            let place = |one: &Solved, tried: &Tried| one.states.iter().position(|other| std::ptr::eq(other, tried));
            solved.iter().zip(&occurs).zip(tried).all(|(((_, one), occurs), tried)| place(one, tried).is_some_and(|state| occurs[state]))
        };
        let mut most: Option<RBig> = None;
        self.joint(&solved, &mut |tried| {
            if !is_met(tried) {
                return;
            }
            let total = |of: &BTreeMap<usize, Sum>| {
                pieces.iter().zip(tried).filter_map(|(piece, tried)| Some(self.total(of.get(piece)?, tried))).fold(RBig::ZERO, |all, one| all + one)
            };
            let power = split.iter().fold(RBig::ZERO, |all, [volts, amps]| all + total(volts) * total(amps));
            if most.as_ref().is_none_or(|most| power > *most) {
                most = Some(power);
            }
        });
        most
    }

    /// The most power that can reach what stands in the place of this law: `power_most` of `Corners.lean`, from the greatest volts
    /// that stand open and the least ohms over every state.
    fn most_to(&mut self, law: u32) -> Option<RBig> {
        if !matches!(self.law(law).form, Form::Resists(_) | Form::Takes(_)) {
            return None;
        }
        let (mut open, mut ohms): (Option<[RBig; 2]>, Option<RBig>) = (Some([RBig::ZERO, RBig::ZERO]), Some(RBig::ZERO));
        for piece in self.pieces_of(law) {
            let solved = self.solve(piece, Loads::Stated);
            let (mut volts, mut least): (Option<[RBig; 2]>, Option<RBig>) = (None, None);
            if !solved.is_whole {
                return None;
            }
            for tried in &solved.states {
                let [open, ohms] = self.seen_in(piece, law, &tried.choices)?;
                widen(&mut volts, [open.clone(), open]);
                if least.as_ref().is_none_or(|least| ohms < *least) {
                    least = Some(ohms);
                }
            }
            open = open.zip(volts).map(|([low, high], [least, most])| [low + least, high + most]);
            ohms = ohms.zip(least).map(|(all, one)| all + one);
        }
        let ([least, most], ohms) = (open?, ohms.filter(|ohms| *ohms > RBig::ZERO)?);
        let square = (&least * &least).max(&most * &most);
        Some(square / (ohms * RBig::from(4)))
    }

    /// Each driven pin with each pin that reads it.
    pub fn levels(&self) -> Vec<[u32; 2]> {
        let mut all = Vec::new();
        let touch = &self.found.sets.touch;
        let mut ends = vec![false; touch.iter().map(|set| *set as usize + 1).max().unwrap_or(0)];
        // A signal does not go on through a rail.
        for (at, pin) in self.circuit.pins.iter().enumerate() {
            use super::circuit::Role::{Ground, Power, PowerIn, PowerOut};
            ends[touch[at] as usize] |= matches!(pin.role, Ground | Power | PowerIn | PowerOut);
        }
        for from in (0..self.circuit.pins.len() as u32).filter(|pin| is_driven(self.circuit, *pin)) {
            let is_reached = reach(self.circuit, touch, touch[from as usize], Through::Signal, &ends);
            let reads = |to: &u32| *to != from && is_reached[touch[*to as usize] as usize] && is_reading(self.circuit, *to);
            all.extend((0..self.circuit.pins.len() as u32).filter(reads).map(|to| [from, to]));
        }
        all
    }

    /// How many pieces have something to solve.
    pub fn islands(&self) -> usize {
        self.pieces.iter().filter(|piece| piece.island.is_some()).count()
    }
}

/// What a state chooses, by its number.
fn choices(solved: &Solved, counts: &[u32], state: u32) -> Choices {
    let ranges = solved.ranges.len();
    let stance = |(which, (law, all)): (usize, &(u32, Vec<Stance>))| ((*law, STANCE), all[way(state, ranges, counts, which) as usize] as u8);
    let end = |(range, (factor, _)): (usize, &(Factor, [f64; 3]))| (*factor, if is_at_most(state, range) { End::Most } else { End::Least } as u8);
    solved.ways.iter().enumerate().map(stance).chain(solved.ranges.iter().enumerate().map(end)).collect()
}

// ---- What a person reads

/// A number with three places that count, and with its unit where it is said.
pub(crate) fn amount(number: f64, unit: &str) -> String {
    let places = if number == 0.0 { 0 } else { (2 - number.abs().log10().floor() as i32).clamp(0, 6) as usize };
    let text = format!("{number:.places$}");
    let text = if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.') } else { &text };
    format!("{} {unit}", if text == "-0" { "0" } else { text }).trim_end().to_owned()
}

/// What was found of one limit, for a person: what it gets and may, why nothing can be said where that is so, of how many
/// states it speaks, and always how many numbers were assumed.
pub fn said(one: &Judged, names: &Names) -> String {
    let (may, unit) = match one.check {
        Check::Gives(_) => ("may give", "A"),
        Check::Input(_) | Check::Dropout(_) => ("needs", "V"),
        Check::Rated(_) => ("is made for", "V"),
        Check::Power(_) => ("may take", "W"),
        Check::Warmth(_) => ("may get", "°C"),
        Check::Inrush(_) => ("may give", "A"),
        Check::Sags(_) | Check::SagsAt(_) => ("needs", "V"),
        Check::Survives(_) => ("survives", "V"),
        Check::Works(_) => ("works with", "V"),
        Check::High(..) => ("is read from", "V"),
        Check::Low(..) => ("is read up to", "V"),
    };
    let sign = match one.stands {
        Stands::Passed => "Passed",
        Stands::Failed => "Failed",
        Stands::NotKnown => "Not clear",
    };
    let got = got_of(one, names);
    let may = match (one.check, one.limits) {
        (_, [None, None]) => String::new(),
        (Check::High(..), [Some(limit), _]) | (Check::Low(..), [_, Some(limit)]) => format!(" and {may} {}", amount(limit, unit)),
        (Check::Gives(_), [_, Some(most)]) | (_, [None, Some(most)]) => format!(" and {may} at most {}", amount(most, unit)),
        (_, [Some(least), None]) => format!(" and {may} at least {}", amount(least, unit)),
        (_, [Some(least), Some(most)]) => format!(" and {may} {} to {}", amount(least, ""), amount(most, unit)),
    };
    let why = if one.stands == Stands::Passed { String::new() } else { whys(one, names) };
    format!("{sign}: {got}{may}.{why}{}", stood_on(one))
}

/// The same without its limit and without how it stands, for a result that is kept while its limit may change.
pub fn found(one: &Judged, names: &Names) -> String {
    // That nobody says what ohms a capacitor has belongs to the numbers, too: they are wider for it.
    let wider: Vec<String> = one.why.iter().filter(|why| one.sure.is_none() || matches!(why, Why::Series(_))).map(|why| format!(" {}", reason(*why, names))).collect();
    format!("{}.{}{}", got_of(one, names), wider.concat(), stood_on(one))
}

/// What a limit is on, what it gets, and how that is measured.
fn got_of(one: &Judged, names: &Names) -> String {
    let (part, pin) = (|part: u32| (names.part)(part), |pin: u32| (names.pin)(pin));
    let (what, does, unit) = match one.check {
        Check::Gives(at) => (part(at), "gives", "A"),
        Check::Input(at) => (format!("{}'s input", part(at)), "gets", "V"),
        Check::Dropout(at) => (format!("{}'s input", part(at)), "is above its output by", "V"),
        Check::Rated(at) => (part(at), "gets", "V"),
        Check::Power(at) => (part(at), "takes", "W"),
        Check::Warmth(at) => (part(at), "gets", "°C"),
        Check::Inrush(at) => (part(at), "gives", "A"),
        Check::Sags(at) => (part(at), "sinks to", "V"),
        Check::SagsAt(at) => (pin(at), "sinks to", "V"),
        Check::Survives(at) | Check::Works(at) => (pin(at), "gets", "V"),
        Check::High(from, to) => (format!("{} high at {}", pin(from), pin(to)), "is", "V"),
        Check::Low(from, to) => (format!("{} low at {}", pin(from), pin(to)), "is", "V"),
    };
    match one.got {
        // Each between what it gets in the coolest air with what the states reach, and what it gets in the warmest with what surely holds.
        Some([cool, warm]) if matches!(one.check, Check::Warmth(_)) => {
            format!("{what} gets as warm as {} to {} in air of {} to {}", amount(cool, ""), amount(warm, unit), amount(AIR[0], ""), amount(AIR[1], unit))
        }
        Some([met, above]) if matches!(one.check, Check::Inrush(_)) => {
            let more = if amount(met, unit) == amount(above, unit) { String::new() } else { format!(", or more but surely no more than {},", amount(above, unit)) };
            format!("{what} gives up to {}{more} in the moment that it is plugged in", amount(met, unit))
        }
        Some([met, _]) if matches!(one.check, Check::Sags(_) | Check::SagsAt(_)) => {
            let least = one.sure.map_or(met, |[[least, _], _]| least);
            let more = if amount(met, unit) == amount(least, unit) { String::new() } else { format!(", or lower but surely not below {},", amount(least, unit)) };
            format!("{what} {does} {}{more} when everything begins to take its most at once", amount(met, unit))
        }
        // The greatest power lies between what the states reach and what surely holds.
        Some([met, above]) if matches!(one.check, Check::Power(_)) && amount(met, unit) != amount(above, unit) => {
            format!("{what} {does} up to {}, or more but surely no more than {},", amount(met, unit), amount(above, unit))
        }
        Some([_, above]) if matches!(one.check, Check::Power(_)) => format!("{what} {does} up to {}", amount(above, unit)),
        Some([least, most]) if amount(least, unit) == amount(most, unit) => format!("{what} {does} {}", amount(most, unit)),
        Some([least, most]) => format!("{what} {does} {} to {}", amount(least, ""), amount(most, unit)),
        None => format!("{what} is not worked out"),
    }
}

fn whys(one: &Judged, names: &Names) -> String {
    one.why.iter().map(|why| format!(" {}", reason(*why, names))).collect()
}

/// Of how many states it speaks, and always how many numbers were assumed.
fn stood_on(one: &Judged) -> String {
    let states = match one.beside.speaks {
        Speaks::EveryState(1) => " In its one state".to_owned(),
        Speaks::EveryState(of) => format!(" In all {of} states"),
        Speaks::States { tried: 1, of: 1 } => " Tried in its one state".to_owned(),
        Speaks::States { tried, of } if tried == of => format!(" Tried in {of} states"),
        Speaks::States { tried, of } => format!(" Tried in {tried} of {of} states"),
        Speaks::OfNone => " In no state".to_owned(),
    };
    match one.beside.assumed {
        1 => format!("{states}, on 1 assumed number."),
        count => format!("{states}, on {count} assumed numbers."),
    }
}

pub(crate) fn reason(why: Why, names: &Names) -> String {
    // It begins a sentence, and a name may begin with a small letter.
    let begin = |name: String| {
        let mut letters = name.chars();
        letters.next().map_or(String::new(), |one| one.to_uppercase().chain(letters).collect())
    };
    let (part, pin) = (|part: u32| (names.part)(part), |pin: u32| (names.pin)(pin));
    match why {
        Why::NothingHolds(at) => format!("Nothing holds {}.", pin(at)),
        Why::Large(at, metals) => format!("Rev0 cannot yet work out a circuit of this size: {metals} metals hang together at {}.", pin(at)),
        Why::Many(at, of) => format!("What hangs together at {} has {of} states, which are too many to try.", pin(at)),
        Why::Transistor(at) => format!("Rev0 cannot yet work out a transistor: {}.", part(at)),
        Why::Diode(at) => format!("{} would block, or carry more than its sheet says.", begin(part(at))),
        Why::Pulls(at) => format!("{} would pull its supply below its return.", begin(part(at))),
        Why::NotOne(at) => format!("The parts at {} contradict each other, or leave its volts or its amperes open.", pin(at)),
        Why::ReturnMoves(at) => format!("{}'s ground comes by a wire, and Rev0 cannot yet work out what it takes then.", begin(part(at))),
        Why::Regulator(at) => format!("It stands on {}, which does not surely have what it needs.", part(at)),
        Why::Circle(at) => format!("{} would feed itself.", begin(part(at))),
        Why::Unstated(at) => format!("The library does not say all that is needed of {}.", part(at)),
        Why::Coil(at) => format!("Rev0 cannot yet say what {} does in such a moment.", part(at)),
        Why::Apart(one, other) => format!("{} and {} are not side by side, and Rev0 cannot yet say what they do together.", begin(part(one)), part(other)),
        Why::Inside(at) => format!("Nobody says what resistance {} has inside, so nothing says how much it can give at once.", part(at)),
        Why::Series(at) => format!("Nobody says what resistance {} has in series, so its help is not counted, and it fills as if it had none.", part(at)),
        Why::Between => "The limit lies between what the states reach and what surely holds.".to_owned(),
    }
}

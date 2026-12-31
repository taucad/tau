//! A circuit over time: resistors, capacitors, coils, lamps and diodes between points that are wired together.
//!
//! What goes into a point comes out of it, at every moment. Each step in time is a rule of the second order that damps
//! what is too fast to follow (TR-BDF2), as long as its error allows.

use super::{
    rules::{self, Then, Tried},
    terminals::eliminate,
};
use rev_zero_analysis::Refusal;

/// What a source gives over time.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Wave {
    Steady(f64),
    /// Between two values and back, each `every` seconds. `on` counts from the start of the way up, and `edge` is how long
    /// the way up and the way down take.
    Pulse { low: f64, high: f64, after: f64, on: f64, edge: f64, every: f64 },
    Sine { middle: f64, height: f64, hertz: f64 },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Is {
    /// Ohms.
    Resistor(f64),
    /// Farads, and the volts it starts with.
    Capacitor(f64, f64),
    /// Henries, and the amperes it starts with.
    Coil(f64, f64),
    /// Volts that the first end is above the second.
    Volts(Wave),
    /// Amperes that run through it from the first end to the second.
    Amps(Wave),
    /// Lets current through from the first end to the second. `leak` amperes set how it begins, and `softness` how
    /// sharply (1 to 2 for silicon, more for a lamp).
    Diode { leak: f64, softness: f64 },
    /// Joined with `closed` ohms from one moment on, and before that not.
    Switch { closes: f64, closed: f64 },
}

/// Something between two points.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Element {
    pub is: Is,
    pub ends: [usize; 2],
}

/// Point 0 is the one that all volts are counted from.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Circuit {
    pub points: usize,
    pub elements: Vec<Element>,
}

/// What happened, moment by moment.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Trace {
    pub seconds: Vec<f64>,
    /// For each moment, the volts of each point.
    pub volts: Vec<Vec<f64>>,
    /// For each moment, the amperes through each element from its first end to its second.
    pub amps: Vec<Vec<f64>>,
    /// Joules that went into each element.
    pub taken: Vec<f64>,
    /// The joules that nobody accounts for, as a share of all that moved. Exactly none in truth, so this is an error that
    /// shows (`specs/electric/Circuit.lean`).
    pub unpaid: f64,
    /// Steps that were thrown away because they were too long.
    pub redone: u32,
}

/// kT/q at 27 °C, in volts.
const WARM: f64 = 0.025_865;
/// A leak beside every diode, in siemens, so that no point hangs in the air.
const LEAK: f64 = 1e-12;
/// An open switch, in siemens.
const OPEN: f64 = 1e-12;
/// 2 - sqrt(2): where the first part of a step ends, so that both parts have the same matrix.
const PART: f64 = 0.585_786_437_626_904_9;

impl Wave {
    pub fn at(self, t: f64) -> f64 {
        match self {
            Self::Steady(v) => v,
            Self::Sine { middle, height, hertz } => middle + height * (std::f64::consts::TAU * hertz * t).sin(),
            Self::Pulse { low, high, after, on, edge, every } => {
                if t < after {
                    return low;
                }
                let t = (t - after) % every;
                low + (high - low) * (t / edge).min(1.0 + (on - t) / edge).clamp(0.0, 1.0)
            }
        }
    }

    /// The next moment after `t` at which it changes its course, if it does.
    fn corner(self, t: f64) -> f64 {
        let Self::Pulse { after, on, edge, every, .. } = self else { return f64::INFINITY };
        let turn = ((t - after) / every).floor().max(0.0);
        let corners = [0.0, edge, on, on + edge];
        let all = (0..2).flat_map(|n| corners.map(|c| after + (turn + f64::from(n)) * every + c));
        all.filter(|c| *c > t * (1.0 + 1e-12) + 1e-18).fold(f64::INFINITY, f64::min)
    }

    fn is_sound(self) -> bool {
        match self {
            Self::Steady(v) => v.is_finite(),
            Self::Sine { middle, height, hertz } => middle.is_finite() && height.is_finite() && hertz >= 0.0 && hertz.is_finite(),
            Self::Pulse { low, high, after, on, edge, every } => {
                low.is_finite() && high.is_finite() && after >= 0.0 && after.is_finite() && edge > 0.0 && on >= edge && every > on + edge && every.is_finite()
            }
        }
    }
}

/// Where everything stands at one moment: the volts of the points, then the amperes of what has a row of its own.
#[derive(Clone)]
struct State {
    x: Vec<f64>,
    /// How fast what each element stores changes: amperes into a capacitor, volts over a coil.
    rate: Vec<f64>,
}

/// A part of a step: how what is stored follows from its rate, `rate = take * stored - bring`, with `bring` for each element.
struct Rule {
    at: f64,
    take: f64,
    bring: Vec<f64>,
}

impl Circuit {
    fn check(&self) -> Result<(), Refusal> {
        if self.points < 2 || self.points > 500 || self.elements.is_empty() || self.elements.len() > 1000 {
            return Err(Refusal::Unusable("the size of the circuit"));
        }
        for e in &self.elements {
            if e.ends.iter().any(|p| *p >= self.points) {
                return Err(Refusal::Unusable("a point of the circuit"));
            }
            let positive = |v: f64| v > 0.0 && v.is_finite();
            let fine = match e.is {
                Is::Resistor(r) => positive(r),
                Is::Capacitor(c, v) => positive(c) && v.is_finite(),
                Is::Coil(l, i) => positive(l) && i.is_finite(),
                Is::Volts(w) | Is::Amps(w) => w.is_sound(),
                Is::Diode { leak, softness } => positive(leak) && positive(softness),
                Is::Switch { closes, closed } => closes >= 0.0 && positive(closed),
            };
            if !fine {
                return Err(Refusal::Unusable("an element of the circuit"));
            }
        }
        Ok(())
    }

    /// Follows the circuit for so many seconds. `good` is how far off a step may be, as a share: 1e-4 is plenty.
    pub fn run(&self, seconds: f64, good: f64) -> Result<Trace, Refusal> {
        self.check()?;
        if !(seconds > 0.0 && seconds.is_finite() && good > 0.0 && good < 1.0) {
            return Err(Refusal::Unusable("the time to follow"));
        }
        // Volts of a source and amperes of a coil are unknown too, each with a row.
        let mut rows = self.points - 1;
        let row: Vec<usize> = self
            .elements
            .iter()
            .map(|e| {
                if matches!(e.is, Is::Volts(_) | Is::Coil(..)) {
                    rows += 1;
                }
                rows - 1
            })
            .collect();
        let of = Solver { circuit: self, row, rows, good };
        let mut trace = Trace { taken: vec![0.0; self.elements.len()], ..Trace::default() };
        let first = State {
            x: vec![0.0; rows],
            rate: vec![0.0; self.elements.len()],
        };
        let start: Vec<f64> = self.elements.iter().map(|e| if let Is::Capacitor(c, v) = e.is { c * v } else if let Is::Coil(l, i) = e.is { l * i } else { 0.0 }).collect();
        // The least time that counts. Right after a corner everything that can jump has jumped, and nothing stored has moved.
        let least = 1e-9 * seconds;
        let mut t = 0.0;
        let mut now = of.settle(0.0, &first, &start, least * 1e-3)?;
        let mut stored = start;
        of.note(&mut trace, 0.0, &now);
        // A swing is seen at so many moments of each turn, however little hangs on it.
        let swings = self.elements.iter().filter_map(|e| if let Is::Volts(Wave::Sine { hertz, .. }) | Is::Amps(Wave::Sine { hertz, .. }) = e.is { Some(hertz) } else { None });
        let widest = swings.map(|hertz| 1.0 / (rules::TURN * hertz)).fold(seconds / 200.0, f64::min);
        let (mut long, mut moved, mut unpaid, mut halved) = (widest.min(1e-4 * seconds), 0.0, 0.0, 0);
        while t < seconds * (1.0 - 1e-12) {
            let corner = self.elements.iter().map(|e| e.is.corner(t)).fold(seconds, f64::min);
            // Not a sliver of time before a corner.
            let step = if t + 1.5 * long >= corner { (corner - t).min(long.max((corner - t) / 2.0)) } else { long };
            let tried = of.step(t, step, &now, &stored);
            let off = tried.as_ref().map_or(f64::NAN, |(_, _, off)| *off);
            match (rules::then(Tried { off, halved }), tried) {
                (keep @ (Then::Longer | Then::Same), Some((half, next, _))) => {
                    // Joules by Simpson's rule for steps of unlike length, as exact as the step itself.
                    let mut sum = 0.0;
                    for i in 0..self.elements.len() {
                        let power = |s: &State, at: f64| of.over(i, s) * of.through(i, s, at);
                        let (a, b, c) = (power(&now, t), power(&half, t + PART * step), power(&next, t + step));
                        let g = PART;
                        let joules = step * (a * (3.0 * g - 1.0) / (6.0 * g) + b / (6.0 * g * (1.0 - g)) + c * (2.0 - 3.0 * g) / (6.0 * (1.0 - g)));
                        trace.taken[i] += joules;
                        moved += joules.abs();
                        sum += joules;
                    }
                    unpaid += sum;
                    stored = of.stored(&next);
                    t = if t + step >= corner * (1.0 - 1e-13) { corner } else { t + step };
                    now = next;
                    halved = 0;
                    of.note(&mut trace, t, &now);
                    if keep == Then::Longer {
                        long = (2.0 * step).max(long.min(2.0 * step)).min(widest);
                    }
                    if t == corner && t < seconds {
                        now = of.settle(t + least * 1e-3, &now, &stored, least * 1e-3)?;
                        long = long.min(1e-4 * seconds).max(least);
                    }
                }
                (Then::Halve(many), _) => {
                    halved = many;
                    long = step / 2.0;
                    trace.redone += 1;
                }
                _ => return Err(Refusal::NotSettled(off)),
            }
            if trace.seconds.len() > 2_000_000 {
                return Err(Refusal::TooLarge);
            }
        }
        // Elements take in what others give, so all of it adds up to nothing.
        trace.unpaid = if moved > 0.0 { (unpaid / moved).abs() } else { 0.0 };
        Ok(trace)
    }
}

impl Is {
    fn corner(self, t: f64) -> f64 {
        match self {
            Self::Volts(w) | Self::Amps(w) => w.corner(t),
            Self::Switch { closes, .. } if closes > t => closes,
            _ => f64::INFINITY,
        }
    }
}

struct Solver<'a> {
    circuit: &'a Circuit,
    row: Vec<usize>,
    rows: usize,
    good: f64,
}

impl Solver<'_> {
    fn volt(&self, s: &[f64], point: usize) -> f64 {
        if point == 0 { 0.0 } else { s[point - 1] }
    }

    /// Volts over an element.
    fn over(&self, i: usize, s: &State) -> f64 {
        let [a, b] = self.circuit.elements[i].ends;
        self.volt(&s.x, a) - self.volt(&s.x, b)
    }

    /// Amperes through it.
    fn through(&self, i: usize, s: &State, t: f64) -> f64 {
        let v = self.over(i, s);
        match self.circuit.elements[i].is {
            Is::Resistor(r) => v / r,
            Is::Capacitor(..) => s.rate[i],
            Is::Coil(..) | Is::Volts(_) => s.x[self.row[i]],
            Is::Amps(w) => w.at(t),
            Is::Diode { leak, softness } => diode(leak, softness, v).0,
            Is::Switch { closes, closed } => v * joined(closes, closed, t),
        }
    }

    /// Coulombs, or volt seconds.
    fn stored(&self, s: &State) -> Vec<f64> {
        let of = |(i, e): (usize, &Element)| match e.is {
            Is::Capacitor(c, _) => c * self.over(i, s),
            Is::Coil(l, _) => l * s.x[self.row[i]],
            _ => 0.0,
        };
        self.circuit.elements.iter().enumerate().map(of).collect()
    }

    fn note(&self, trace: &mut Trace, t: f64, s: &State) {
        trace.seconds.push(t);
        trace.volts.push((0..self.circuit.points).map(|p| self.volt(&s.x, p)).collect());
        trace.amps.push((0..self.circuit.elements.len()).map(|i| self.through(i, s, t)).collect());
    }

    /// Lets everything jump that can, with what is stored left as it is.
    fn settle(&self, t: f64, from: &State, stored: &[f64], least: f64) -> Result<State, Refusal> {
        let rule = Rule { at: t, take: 1.0 / least, bring: stored.iter().map(|q| q / least).collect() };
        self.solve(&rule, &from.x).ok_or(Refusal::NotSettled(1.0))
    }

    /// One step, by way of a moment inside it, and how far off it is as a share of what is allowed.
    fn step(&self, t: f64, h: f64, now: &State, stored: &[f64]) -> Option<(State, State, f64)> {
        let g = PART;
        let take = 2.0 / (g * h);
        let bring = stored.iter().zip(&now.rate).map(|(q, r)| take * q + r).collect();
        let half = self.solve(&Rule { at: t + g * h, take, bring }, &now.x)?;
        let half_stored = self.stored(&half);
        let take = (2.0 - g) / ((1.0 - g) * h);
        let (new, old) = (1.0 / (g * (2.0 - g)), (1.0 - g).powi(2) / (g * (2.0 - g)));
        let bring = half_stored.iter().zip(stored).map(|(q, p)| take * (new * q - old * p)).collect();
        let next = self.solve(&Rule { at: t + h, take, bring }, &half.x)?;
        let next_stored = self.stored(&next);
        let k = (-3.0 * g * g + 4.0 * g - 2.0) / (12.0 * (2.0 - g));
        let mut off = 0.0f64;
        for i in 0..stored.len() {
            let error = 2.0 * k * h * (now.rate[i] / g - half.rate[i] / (g * (1.0 - g)) + next.rate[i] / (1.0 - g));
            let size = stored[i].abs().max(next_stored[i].abs());
            // What is stored is compared with itself, and a thousandth of a volt or an ampere is nothing.
            let nothing = match self.circuit.elements[i].is {
                Is::Capacitor(c, _) => 1e-3 * c,
                Is::Coil(l, _) => 1e-6 * l,
                _ => continue,
            };
            off = off.max(error.abs() / (self.good * (size + nothing)));
        }
        // Without anything stored, only a source changes.
        Some((half, next, off))
    }

    /// Newton's rounds for one moment. `None` when they do not settle.
    fn solve(&self, rule: &Rule, from: &[f64]) -> Option<State> {
        let mut x = from.to_vec();
        let elements = &self.circuit.elements;
        let mut bend: Vec<f64> = (0..elements.len()).map(|i| self.volt(&x, elements[i].ends[0]) - self.volt(&x, elements[i].ends[1])).collect();
        for _ in 0..100 {
            let mut m = vec![vec![0.0; self.rows + 1]; self.rows];
            for (i, e) in elements.iter().enumerate() {
                // `amps = g v + c`
                let mut leads = |g: f64, c: f64| {
                    for (p, sign) in [(e.ends[0], 1.0), (e.ends[1], -1.0)] {
                        if p > 0 {
                            for (q, other) in [(e.ends[0], 1.0), (e.ends[1], -1.0)] {
                                if q > 0 {
                                    m[p - 1][q - 1] += sign * other * g;
                                }
                            }
                            m[p - 1][self.rows] -= sign * c;
                        }
                    }
                };
                match e.is {
                    Is::Resistor(r) => leads(1.0 / r, 0.0),
                    Is::Capacitor(c, _) => leads(rule.take * c, -rule.bring[i]),
                    Is::Amps(w) => leads(0.0, w.at(rule.at)),
                    Is::Switch { closes, closed } => leads(joined(closes, closed, rule.at), 0.0),
                    Is::Diode { leak, softness } => {
                        let (amps, slope) = diode(leak, softness, bend[i]);
                        leads(slope, amps - slope * bend[i]);
                    }
                    Is::Volts(_) | Is::Coil(..) => {
                        let own = self.row[i];
                        for (p, sign) in [(e.ends[0], 1.0), (e.ends[1], -1.0)] {
                            if p > 0 {
                                m[p - 1][own] += sign;
                                m[own][p - 1] += sign;
                            }
                        }
                        match e.is {
                            Is::Volts(w) => m[own][self.rows] = w.at(rule.at),
                            Is::Coil(l, _) => {
                                m[own][own] -= rule.take * l;
                                m[own][self.rows] = -rule.bring[i];
                            }
                            _ => {}
                        }
                    }
                }
            }
            x = eliminate(&mut m)?;
            let mut far = 0.0f64;
            for (i, e) in elements.iter().enumerate() {
                if let Is::Diode { leak, softness } = e.is {
                    let v = self.volt(&x, e.ends[0]) - self.volt(&x, e.ends[1]);
                    let next = gently(v, bend[i], leak, softness);
                    far = far.max((v - bend[i]).abs() / (1e-9 + 1e-9 * v.abs()));
                    bend[i] = next;
                }
            }
            if far <= 1.0 {
                let mut state = State { x, rate: vec![0.0; elements.len()] };
                let stored = self.stored(&state);
                state.rate = stored.iter().zip(&rule.bring).map(|(q, b)| rule.take * q - b).collect();
                return Some(state);
            }
        }
        None
    }
}

fn joined(closes: f64, closed: f64, t: f64) -> f64 {
    if t > closes { 1.0 / closed } else { OPEN }
}

/// Amperes through a diode, and how fast they grow with the volts.
fn diode(leak: f64, softness: f64, v: f64) -> (f64, f64) {
    let warm = softness * WARM;
    // Beyond what any diode carries it goes on straight, so that nothing overflows.
    let most = 80.0;
    let u = v / warm;
    let (e, slope) = if u > most { (most.exp() * (1.0 + u - most), most.exp()) } else { (u.exp(), u.exp()) };
    (leak * (e - 1.0) + LEAK * v, leak * slope / warm + LEAK)
}

/// How far to believe a new voltage over a diode, whose current grows tenfold with each sixtieth of a volt.
fn gently(new: f64, old: f64, leak: f64, softness: f64) -> f64 {
    let warm = softness * WARM;
    let knee = warm * (warm / (std::f64::consts::SQRT_2 * leak)).ln();
    if new > knee && (new - old).abs() > 2.0 * warm {
        if old > 0.0 {
            let grown = 1.0 + (new - old) / warm;
            if grown > 0.0 { old + warm * grown.ln() } else { knee }
        } else {
            warm * (new / warm).ln()
        }
    } else {
        new
    }
}

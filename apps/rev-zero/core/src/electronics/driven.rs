//! What moves in a trial because a program says so: each servo of a circuit with the joint that it turns, the wave that it
//! follows, and the most that its supply lets it pull with.
//!
//! Nothing here decides: `driven/rules.rs` says whether a servo pulls and with how much, `study.rs` what its supply and its
//! signal are, and `core/link/src/table.rs` what the program does. This asks them for each servo, once, when a trial is built.

mod rules;

use dashu_ratio::RBig;
use rev_zero_link::table::{Out, Table, look_at, out};

use super::circuit::{Actuator, ChannelKind, Circuit, Form, Law, Number, Sort, Stands};
use super::joined::{part_name, pin_name};
use super::program::{Program, counted, reach};
use super::study::{Asked, Check, Judged, Study, amount, assumed, reason};
use super::usd::Written;
use super::wiring_rules::Names;
use super::{Found, find};
use rules::{Known, Share, Slack, Supply, aimed, follows, pulls};
pub use rules::{is_held_back, stretch};

/// A program that runs in a trial.
#[derive(Clone, Debug, PartialEq)]
pub struct Runs {
    pub table: Table,
    /// The name of each value of the table that a person moves.
    pub live: Vec<(usize, String)>,
}

/// What a servo does in a trial.
#[derive(Clone, Debug, PartialEq)]
pub struct Driven {
    /// What the file calls it.
    pub name: String,
    /// The path of its joint.
    pub joint: String,
    /// N·m, with its whole torque at a standstill.
    pub stall: f64,
    /// N·m·s to a radian: its line of torque, which takes the whole torque away at its greatest speed. It is there whether the
    /// servo pulls or not.
    pub line: f64,
    /// Or why it does not pull, in a sentence.
    pub pulls: Result<Pulls, String>,
}

/// How a servo pulls.
#[derive(Clone, Debug, PartialEq)]
pub struct Pulls {
    /// N·m: the most that its supply carries.
    pub most: f64,
    /// Volts between its two pins while it takes nothing, the ohms behind them, and the volts that it needs.
    pub open: f64,
    pub ohms: f64,
    pub least: f64,
    /// The state that this was worked out at: "Host at 5 V and Pico taking its most".
    pub state: String,
    /// The place of its program among those that run, and that of the channel in it.
    pub program: usize,
    pub channel: usize,
    /// Microseconds, and the radians at the two ends.
    pulse: [i64; 2],
    angle: [f64; 2],
}

impl Pulls {
    /// Where the wave sends it now, in radians.
    pub fn target(&self, high: u32) -> f64 {
        let Share { top, under } = aimed(i64::from(high), self.pulse);
        self.angle[0] + top as f64 / under as f64 * (self.angle[1] - self.angle[0])
    }

    /// What its supply gives it, what of its torque that carries, and what it was seen to need, in N·m.
    pub fn supplied(&self, of: &Driven, pushed: f64, is_held_back: bool) -> String {
        let Self { most, open, ohms, least, state, .. } = self;
        let [open, ohms, least] = [amount(*open, "V"), amount(*ohms, "ohms"), amount(*least, "V")];
        let held = if is_held_back { "The supply held it back" } else { "The supply did not hold it back" };
        format!(
            "{} has {open} behind {ohms} and needs {least}, which carries {:.3} of its {:.3} N m. It pushed with {pushed:.3} N m at most. {held}. Worked out with {state}.",
            of.name, most, of.stall
        )
    }

    /// That the supply kept it from pulling with all it has.
    pub fn held_back(&self, name: &str) -> String {
        let Self { open, ohms, least, state, .. } = self;
        let [open, ohms, least] = [amount(*open, "V"), amount(*ohms, "ohms"), amount(*least, "V")];
        format!("The supply held {name} back. It has {open} behind {ohms}, and needs {least}. Tried with {state}.")
    }
}

/// All that programs drive in a circuit.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Drives {
    pub programs: Vec<Runs>,
    pub servos: Vec<Driven>,
}

impl Drives {
    /// Those of another circuit of the same model.
    pub fn add(&mut self, mut other: Self) {
        let before = self.programs.len();
        other.servos.iter_mut().filter_map(|servo| servo.pulls.as_mut().ok()).for_each(|pulls| pulls.program += before);
        self.programs.append(&mut other.programs);
        self.servos.append(&mut other.servos);
    }
}

/// The width of the wave on a channel while its board may move things. A level has none.
pub fn width(table: &Table, channel: usize, now: &[i64; rev_zero_link::table::VALUES]) -> Option<u32> {
    match table.channel.get(channel).map(|channel| out(channel, now, true)) {
        Some(Out::Wave { high, .. }) => Some(high),
        _ => None,
    }
}

/// What the programs of a circuit drive. `has` says whether the trial can turn a joint.
pub fn driven(written: &Written, has: impl Fn(&str) -> bool) -> Drives {
    let circuit = &written.model.circuit;
    let root = written.path.as_str();
    let tables: Vec<Result<Runs, String>> = written.programs.iter().map(|program| runs(program, circuit)).collect();
    let mut drives = Drives { programs: tables.iter().flatten().cloned().collect(), servos: Vec::new() };
    let actuators = || (0..).zip(&circuit.parts).filter_map(|(at, part)| Some((at, part.actuator?)));
    if actuators().next().is_none() {
        return drives;
    }
    let found = find(circuit);
    for (at, actuator) in actuators() {
        let joint = written.joints[actuator.joint as usize].path.clone();
        let pulls = match &found {
            Ok(found) => One { written, found, tables: &tables, at, actuator }.asks(has(&joint)),
            Err(circle) => {
                let fed: Vec<&str> = circle.regulators.iter().map(|part| part_name(&written.model, root, *part)).collect();
                Err(format!("{} would feed itself through what it gives.", fed.join(" and ")))
            }
        };
        let name = part_name(&written.model, root, at).to_owned();
        let stall = actuator.torque_stall.value;
        let pulls = pulls.map_err(|why| format!("{name} does not pull. {why}"));
        drives.servos.push(Driven { name, joint, stall, line: stall / actuator.speed_most, pulls });
    }
    drives
}

fn runs(program: &Program, circuit: &Circuit) -> Result<Runs, String> {
    let (table, order) = program.table_in_order(circuit).map_err(|why| why.to_string())?;
    look_at(&table).map_err(|_| "it is no program that a board runs".to_owned())?;
    let live = order.iter().enumerate().filter(|(place, _)| table.value[*place].is_live);
    Ok(Runs { table, live: live.map(|(place, from)| (place, program.values[*from].name.clone())).collect() })
}

/// One servo, while it is asked about.
struct One<'a> {
    written: &'a Written,
    found: &'a Found,
    tables: &'a [Result<Runs, String>],
    at: u32,
    actuator: Actuator,
}

/// What comes to its signal pin.
struct Sent {
    /// The place among the programs that run, and that of the channel in its table.
    program: usize,
    channel: usize,
    period: u32,
    width: [i64; 2],
}

fn exact(number: f64) -> RBig {
    RBig::try_from(number).unwrap_or(RBig::ZERO)
}

/// So much of a number, and never more of it by rounding.
fn part_of(whole: f64, Share { top, under }: &Share<RBig>) -> f64 {
    let much = exact(whole) * top / under;
    let near = much.to_f64().value();
    if exact(near) > much { near.next_down() } else { near }
}

impl One<'_> {
    fn part(&self, part: u32) -> &str {
        part_name(&self.written.model, &self.written.path, part)
    }

    fn pin(&self, pin: u32) -> String {
        pin_name(&self.written.model, &self.written.path, pin)
    }

    /// How the servo pulls, or why it does not.
    fn asks(&self, is_there: bool) -> Result<Pulls, String> {
        let circuit = &self.written.model.circuit;
        let is_assumed = assumed(self.written);
        let mut study = Study::new(circuit, self.found, Asked { is_assumed: &is_assumed, ..Asked::default() });
        let Actuator { signal, supply, back, .. } = self.actuator;
        let is_its = |law: &Law| law.part == self.at && [law.a, law.b] == [supply, back] && matches!(law.form, Form::Takes(_));
        let own = (0..).zip(&self.found.laws).find(|(_, law)| is_its(law)).map(|(at, _)| at);
        let doubts = own.map_or_else(Vec::new, |own| study.doubts(own));
        // With a switch as it is drawn. Where nothing holds the two pins then, it is asked which of them.
        let seen = own.and_then(|own| study.seen_at_worst(own));
        let is_held = [supply, back].map(|pin| seen.is_some() || study.is_held_always(pin));
        let pairs: Vec<[u32; 2]> = study.levels().into_iter().filter(|[_, to]| *to == signal).collect();
        let levels: Vec<Judged> = pairs.into_iter().flat_map(|[from, to]| [Check::High(from, to), Check::Low(from, to)]).filter_map(|check| study.check(check)).collect();
        let mut senders: Vec<u32> = levels.iter().filter_map(|one| if let Check::High(from, _) = one.check { Some(from) } else { None }).collect();
        senders.dedup();
        let sent = senders.first().map(|pin| self.sent(*pin));
        let level = |is_it: fn(Check) -> bool| levels.iter().find(|one| is_it(one.check));
        let [high, low] = [level(|check| matches!(check, Check::High(..))), level(|check| matches!(check, Check::Low(..)))];
        let takes = self.counts(self.actuator.period);
        let known = Known {
            is_there,
            is_held,
            is_clear: own.is_some() && doubts.is_empty(),
            senders: senders.len() as u32,
            is_wave: matches!(sent, Some(Ok(_))),
            levels: [high, low].map(|one| one.map_or(Stands::NotKnown, |one| one.stands)),
            is_followed: matches!(&sent, Some(Ok(sent)) if follows(sent.period, sent.width, takes)),
        };
        // The reader refuses a servo without its least volts.
        let least = circuit.parts[self.at as usize].rating[0].unwrap_or(f64::MAX);
        let value = |number: Number| exact(number.value);
        let supplied = seen.as_ref().map(|([open, ohms], _)| Supply {
            open: open.clone(),
            ohms: ohms.clone(),
            least: exact(least),
            idle: value(self.actuator.current_idle),
            stall: value(self.actuator.current_stall),
        });
        let near = |number: &RBig| number.to_f64().value();
        let names = Names { pin: &|pin| self.pin(pin), part: &|part| self.part(part).to_owned() };
        match (pulls(&known, supplied.as_ref()), &supplied, sent) {
            (Ok(share), Some(supplied), Some(Ok(sent))) => Ok(Pulls {
                most: part_of(self.actuator.torque_stall.value, &share),
                open: near(&supplied.open),
                ohms: near(&supplied.ohms),
                least,
                state: self.state(seen.map(|(_, full)| full).unwrap_or_default()),
                program: sent.program,
                channel: sent.channel,
                pulse: self.counts(self.actuator.pulse),
                angle: self.actuator.angle,
            }),
            (Err(Slack::Weak), Some(supplied), _) => Err(format!(
                "The supply held it back: it gets {} while it takes nothing, and needs {}. Tried with {}.",
                amount(near(&supplied.open), "V"),
                amount(least, "V"),
                self.state(seen.map(|(_, full)| full).unwrap_or_default())
            )),
            (Err(slack), _, sent) => Err(match slack {
                Slack::NoJoint => "It turns no joint that a trial can move by itself.".to_owned(),
                Slack::NoSupply => format!("Nothing feeds {}.", self.pin(supply)),
                Slack::NoReturn => format!("Nothing joins {} to the ground.", self.pin(back)),
                Slack::NoSignal => format!("No program drives what is joined to {}.", self.pin(signal)),
                Slack::Several => format!("More than one pin drives {}.", self.pin(signal)),
                Slack::NoWave => match sent {
                    Some(Err(why)) => why,
                    _ => format!("No wave comes to {}.", self.pin(signal)),
                },
                Slack::High => self.untold(high, &names, "high"),
                Slack::Low => self.untold(low, &names, "low"),
                Slack::Strange => format!("The program can send {} a wave that it does not follow.", self.pin(signal)),
                Slack::Unclear | Slack::Weak => doubts.first().map_or_else(|| "Its supply cannot be worked out.".to_owned(), |why| reason(*why, &names)),
            }),
            (Ok(_), ..) => Err("Its supply cannot be worked out.".to_owned()),
        }
    }

    fn untold(&self, one: Option<&Judged>, names: &Names, level: &str) -> String {
        let said = one.map(|one| super::study::said(one, names)).unwrap_or_default();
        format!("The test of its signal's {level} level has not passed. {said}").trim_end().to_owned()
    }

    /// Two numbers of the servo in the table's own counts.
    fn counts(&self, ends: [f64; 2]) -> [i64; 2] {
        ends.map(|end| counted(end).unwrap_or(0))
    }

    /// What a pin sends, or why it sends no wave.
    fn sent(&self, pin: u32) -> Result<Sent, String> {
        let circuit = &self.written.model.circuit;
        let channel = circuit.channels.iter().position(|channel| channel.pin == pin).ok_or_else(|| format!("No program drives {}.", self.pin(pin)))?;
        let controller = circuit.channels[channel].controller;
        let program = self.written.programs.iter().position(|program| program.controller == controller);
        let program = program.ok_or_else(|| format!("{} runs no program.", self.part(controller)))?;
        let table = self.tables[program].as_ref().map_err(|why| format!("{} cannot run its program: {why}.", self.part(controller)))?;
        if circuit.channels[channel].kind != ChannelKind::Pwm {
            return Err(format!("{} sends a level and no wave.", self.pin(pin)));
        }
        // A table has the channels of its own board, in the circuit's order.
        let place = circuit.channels[..channel].iter().filter(|other| other.controller == controller).count();
        let own = &table.table.channel[place];
        let width = reach(&table.table)[own.value as usize];
        Ok(Sent { program: self.tables[..program].iter().flatten().count(), channel: place, period: own.period, width })
    }

    /// The state that a supply was worked out at, in words. `full` are the loads that take their most.
    fn state(&self, full: Vec<u32>) -> String {
        let circuit = &self.written.model.circuit;
        let sources = (0..).zip(&circuit.parts).filter_map(|(at, part)| Some((at, part.source.filter(|source| source.is_present)?)));
        let mut said: Vec<String> = sources.map(|(at, source)| format!("{} at {}", self.part(at), amount(source.volts.value, "V"))).collect();
        let mut takers: Vec<u32> = full.into_iter().map(|law| &self.found.laws[law as usize]).filter(|law| law.sort == Sort::Load && law.part != self.at).map(|law| law.part).collect();
        takers.sort_unstable();
        takers.dedup();
        said.extend(takers.into_iter().map(|part| format!("{} taking its most", self.part(part))));
        match said.pop() {
            Some(last) if said.is_empty() => last,
            Some(last) => format!("{} and {last}", said.join(", ")),
            None => "nothing".to_owned(),
        }
    }
}

//! The boards of a trial: each runs its program as the real one does, tick by tick, and tells its servos where to go.
//!
//! Nothing here decides: `electronics/driven.rs` has what each servo pulls with and why one does not, `core/link/src/table.rs`
//! what a tick does, and `electronics/driven/rules.rs` how long the solver goes on before the next. A board of a trial may move
//! things: nobody is in its way.

use rev_zero_link::table::{ONE, STEP_MILLIS, Step, Table, VALUES, begin, tick};

use crate::electronics::driven::{Driven, Drives, Pulls, is_held_back, stretch, width};
use crate::electronics::program::counted;
use crate::physics::{Frame, Simulation};
use crate::world::{Drive, Servo, World};

/// Microseconds from one tick to the next.
const TICK: u32 = STEP_MILLIS * 1000;

/// So many ticks at most are worked out ahead, which is longer than any trial goes on.
const TICKS: u32 = 10_000;

/// Which values of a table go by the one in this place, itself among them. A formula reads earlier values only.
fn follow(table: &Table, place: usize) -> [bool; VALUES] {
    let mut follows = [false; VALUES];
    for (at, value) in table.value.iter().enumerate().take(usize::from(table.values)) {
        let reads = value.formula.iter().take(usize::from(value.steps)).any(|step| matches!(step, Step::Value(from) if follows[usize::from(*from)]));
        follows[at] = at == place || reads;
    }
    follows
}

/// A program that runs.
struct Board {
    table: Table,
    live: Vec<(usize, String)>,
    now: [i64; VALUES],
    asked: [i64; VALUES],
}

struct Turned {
    of: Driven,
    /// The place of its board among all, of its drive among the world's servos, and of that among the solver's pulls.
    drive: Option<(usize, usize, usize)>,
    /// Its supply has kept it from pulling with more, at some moment.
    is_held_back: bool,
}

/// All boards of a trial and what they turn.
#[derive(Default)]
pub(super) struct Boards {
    boards: Vec<Board>,
    turned: Vec<Turned>,
    /// Microseconds until the next tick.
    until: u32,
    said: Option<String>,
}

/// How a servo stands in a trial.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TrialServo {
    /// What the file calls it.
    pub name: String,
    /// The most that it pulls with, in newton metres. Nought when it does not pull.
    pub most: f64,
    /// The same with a supply that carries all that it can take.
    pub stall: f64,
    /// Why it does not pull, or that its supply has held it back.
    pub says: Option<String>,
}

impl Boards {
    /// Puts what a circuit drives into the world of its item, before that is joined to the others: the servo's own drive in the
    /// place of the one in the file, which has no supply, and its line of torque. This is the one place where a trial gets a
    /// servo's target and its greatest torque.
    pub fn take(&mut self, drives: Drives, one: &mut World, before: usize) {
        let first = self.boards.len();
        for runs in drives.programs {
            let now = begin(&runs.table);
            // What is asked of a live value before anybody moves it is its start.
            self.boards.push(Board { table: runs.table, live: runs.live, now, asked: now });
        }
        for mut of in drives.servos {
            let joint = one.joints.iter().position(|joint| joint.name == of.joint);
            let mut drive = None;
            if let Some(joint) = joint {
                let line = Drive { stiffness: 0.0, damping: of.line, target: 0.0, speed: 0.0, most: None, yields: None };
                let own = one.joints[joint].drive.replace(line);
                if own.is_none() && of.pulls.is_ok() {
                    of.pulls = Err(format!("{} does not pull. Its joint has no drive in the file, so nothing says how stiff it is.", of.name));
                }
                if let (Ok(pulls), Some(Drive { stiffness, damping, .. })) = (&of.pulls, own) {
                    drive = Some((first + pulls.program, before + one.servos.len(), 0));
                    one.servos.push(Servo { name: of.joint.clone(), joint, stiffness, damping, most: pulls.most });
                }
            }
            self.turned.push(Turned { of, drive, is_held_back: false });
        }
    }

    /// Finds the servos in the solver, and tells each where to go at the start. `None` when one is not there.
    pub fn stand(&mut self, world: &World, simulation: &mut Simulation) -> Option<()> {
        self.until = TICK;
        for (_, servo, pull) in self.turned.iter_mut().filter_map(|turned| turned.drive.as_mut()) {
            let name = &world.servos.get(*servo)?.name;
            *pull = simulation.pulls().iter().position(|own| own == name)?;
        }
        self.tell(simulation);
        self.says();
        Some(())
    }

    pub fn is_empty(&self) -> bool {
        self.boards.is_empty()
    }

    fn tell(&self, simulation: &mut Simulation) {
        for (turned, (board, _, pull)) in self.turned.iter().filter_map(|turned| Some((turned, turned.drive?))) {
            let Ok(pulls) = &turned.of.pulls else { continue };
            let board = &self.boards[board];
            if let Some(high) = width(&board.table, pulls.channel, &board.now) {
                simulation.pull(pull, pulls.target(high));
            }
        }
    }

    /// The solver goes on for this long, in stretches between the ticks. Gives whether a program changed anything.
    pub fn go_on<E>(&mut self, mut left: u32, simulation: &mut Simulation, frame: &mut Frame, mut step: impl FnMut(&mut Simulation, f64) -> Result<(), E>) -> Result<bool, E> {
        let mut has_changed = false;
        while left > 0 {
            let [by, rest, until] = stretch(left, self.until);
            step(simulation, f64::from(by) * 1e-6)?;
            (left, self.until) = (rest, until);
            simulation.frame(frame);
            self.watch(frame);
            if until == 0 {
                self.until = TICK;
                for board in &mut self.boards {
                    let before = board.now;
                    tick(&board.table, &mut board.now, &board.asked);
                    has_changed |= board.now != before;
                }
                self.tell(simulation);
            }
        }
        Ok(has_changed)
    }

    fn watch(&mut self, frame: &Frame) {
        let mut is_new = false;
        for turned in &mut self.turned {
            let (Some((_, _, pull)), Ok(Pulls { most, .. }), false) = (turned.drive, &turned.of.pulls, turned.is_held_back) else { continue };
            let push = frame.pulls.get(pull).copied().unwrap_or(0.0);
            turned.is_held_back = is_held_back(push, *most, turned.of.stall);
            is_new |= turned.is_held_back;
        }
        if is_new {
            self.says();
        }
    }

    /// A person moves the slider of a value. It is told to every program that has one of this name. Gives whether one has.
    pub fn slide(&mut self, name: &str, to: f64) -> bool {
        let Ok(to) = counted(to) else { return false };
        let mut is_there = false;
        for board in &mut self.boards {
            for (place, _) in board.live.iter().filter(|(_, own)| own == name) {
                board.asked[*place] = to;
                is_there = true;
            }
        }
        is_there
    }

    /// The numbers between which a value goes, and the one that it is at. An error names those that there are.
    pub fn value(&self, name: &str) -> Result<([f64; 2], f64), String> {
        let found = self.boards.iter().find_map(|board| board.live.iter().find(|(_, own)| own == name).map(|(place, _)| (board, *place)));
        let Some((board, place)) = found else {
            let all: Vec<String> = self.boards.iter().flat_map(|board| &board.live).map(|(_, own)| format!("“{own}”")).collect();
            let there = if all.is_empty() { "No program in it has a value that a person moves".to_owned() } else { format!("There are: {}", all.join(", ")) };
            return Err(format!("No program has a value “{name}” that can be moved. {there}"));
        };
        let whole = |number: i64| number as f64 / ONE as f64;
        let value = &board.table.value[place];
        Ok(([whole(value.least), whole(value.most)], whole(board.now[place])))
    }

    /// The servos that a value turns, and where each stands in the end when this is asked of the value: its place among all, its
    /// place among the world's servos, and radians.
    pub fn sends(&self, name: &str, to: f64) -> Vec<(usize, usize, f64)> {
        let Ok(to) = counted(to) else { return Vec::new() };
        let send = |(at, turned): (usize, &Turned)| {
            let (Some((board, servo, _)), Ok(pulls)) = (turned.drive, &turned.of.pulls) else { return None };
            let board = &self.boards[board];
            let follows = follow(&board.table, board.live.iter().find(|(_, own)| own == name)?.0);
            if !follows[board.table.channel.get(pulls.channel)?.value as usize] {
                return None;
            }
            let (mut now, mut asked) = (board.now, board.asked);
            for (place, _) in board.live.iter().filter(|(_, own)| own == name) {
                asked[*place] = to;
            }
            for _ in 0..TICKS {
                let before = now;
                tick(&board.table, &mut now, &asked);
                if now == before {
                    break;
                }
            }
            Some((at, servo, pulls.target(width(&board.table, pulls.channel, &now)?)))
        };
        self.turned.iter().enumerate().filter_map(send).collect()
    }

    /// How hard a servo pushes now, in newton metres.
    pub fn push(&self, at: usize, frame: &Frame) -> f64 {
        self.turned[at].drive.and_then(|(_, _, pull)| frame.pulls.get(pull)).map_or(0.0, |push| push.abs())
    }

    /// What the supply of each servo gives, as far as the model knows it, or why the servo does not pull. `pushed` has the most
    /// that each was seen to push with.
    pub fn supplies(&self, pushed: &[f64]) -> Vec<String> {
        let said = |(turned, pushed): (&Turned, &f64)| match &turned.of.pulls {
            Ok(pulls) => pulls.supplied(&turned.of, *pushed, is_held_back(*pushed, pulls.most, turned.of.stall)),
            Err(why) => why.clone(),
        };
        self.turned.iter().zip(pushed).map(said).collect()
    }

    pub fn servos(&self) -> Vec<TrialServo> {
        let servo = |turned: &Turned| {
            let Driven { name, stall, pulls, .. } = &turned.of;
            let (most, says) = match pulls {
                Ok(pulls) => (pulls.most, turned.is_held_back.then(|| pulls.held_back(name))),
                Err(why) => (0.0, Some(why.clone())),
            };
            TrialServo { name: name.clone(), most, stall: *stall, says }
        };
        self.turned.iter().map(servo).collect()
    }

    fn says(&mut self) {
        let all: Vec<String> = self.servos().into_iter().filter_map(|servo| servo.says).collect();
        self.said = (!all.is_empty()).then(|| all.join("\n"));
    }

    /// What a person has to know of the servos: why one does not move, and that a supply held one back.
    pub fn said(&self) -> Option<&String> {
        self.said.as_ref()
    }
}

//! One thread's log on the computer: a command becomes a row once, in its device's order, and a row is sent once it is on
//! disk (LC-I1, LC-I2, LC-I3). A device names its last row, and a log that went backwards is noticed (LC-I36).
//!
//! In `LinkDelivery.tla` the events are `Take` of a command, `AddRow` for a row of the computer's own, `Flush`,
//! `ComputerCrash` and the cursor in `Open`. The model has no log that went backwards.
//!
//! **Numbers.** A command carries its key and its number: the first that a device issues in a thread is 1, and each one
//! after it is one higher. The state holds only the newest rows, so a key alone could not tell an old command from a new
//! one once its row has left them. The number can: a command below the device's next number has its row already.
//!
//! What the shell does with it: it computes the hash of a row over the row and the hash of the row before it, so that one
//! hash stands for the whole beginning of the log. It writes rows to disk in order, each together with its device's next
//! number, and then says [`Event::Flush`]. It writes [`Log::is_restored`], [`Log::next`] and [`Log::is_renewed`] to disk
//! before it does what the step says.

use crate::devices::DEVICES;
use crate::ids::{Device, Key, Row};

/// How many of the newest rows the state holds. The shell has the older ones on disk.
pub const ROWS: usize = 4;

pub type Hash = [u8; 32];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Command {
    pub device: Device,
    /// Its place among the commands that this device issued in this thread, from 1.
    pub number: u64,
    pub key: Key,
}

/// What became of a command.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Answer {
    Accepted,
    /// A refusal is a row too, or the device would send the command for ever.
    Refused,
    /// The person withdrew it, or a later Stop answers for it. It starts nothing.
    Ended,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum What {
    Command(Command, Answer),
    /// A row of the computer's own: what the agent said, a call, a claim, an outcome.
    Own,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Entry {
    pub what: What,
    pub hash: Hash,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Log {
    /// How many rows are older than those in `rows`. All of them are on disk.
    pub before: u64,
    /// The newest rows, the oldest first.
    pub rows: [Entry; ROWS],
    pub count: usize,
    /// How many of `rows` are on disk.
    pub kept: usize,
    /// The number of the next command of each device, by its place.
    pub next: [u64; DEVICES],
    /// The log went backwards once. A device's commands are taken again only after [`Event::Renew`].
    pub is_restored: bool,
    /// The devices that have said, since then, where their new commands begin.
    pub is_renewed: [bool; DEVICES],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Event {
    /// A command came. `answer` and `hash` are for the row that it gets if it has none. `devices.rs` served its device.
    Take {
        command: Command,
        answer: Answer,
        hash: Hash,
    },
    /// The computer adds a row of its own.
    Add { hash: Hash },
    /// The next row is on disk.
    Flush,
    /// The program starts again and has what is on disk.
    Crash,
    /// A device names its last row. Row 0: it has none. `on_disk` is the hash of that row, if the disk has it. It is
    /// asked for only when the row is older than `rows`.
    Name {
        row: Row,
        hash: Hash,
        on_disk: Option<Hash>,
    },
    /// After a log that went backwards: the device begins anew, with a number above every command that it ever issued
    /// here.
    Renew { device: Device, next: u64 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Say {
    Nothing,
    /// Send this row. It is on disk.
    Send(Row),
    /// Send every row after this one that is on disk.
    SendAfter(Row),
    /// The command has this row, or the computer's own row has it. It is sent when it is on disk.
    Later(Row),
    /// The command had its answer long ago. The shell finds the row on disk by device and number, and sends it. When the
    /// disk has none, the log went backwards, and the device shows the command as not confirmed.
    Older,
    /// Every row that is held waits for the disk. The same event comes again after a flush.
    Wait,
    /// The log went backwards. Nothing was added. The device sends no old command again by itself, and the shell drops
    /// every grant and turns the offers off.
    Restored,
    /// An honest device does not send this. Nothing was added, and the session ends.
    Wrong,
    /// There are no more numbers.
    Full,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Step {
    pub next: Log,
    pub say: Say,
}

impl Log {
    pub const START: Log = Log {
        before: 0,
        rows: [Entry {
            what: What::Own,
            hash: [0; 32],
        }; ROWS],
        count: 0,
        kept: 0,
        next: [1; DEVICES],
        is_restored: false,
        is_renewed: [false; DEVICES],
    };

    /// The last row that is on disk.
    pub fn last_kept(&self) -> Row {
        Row(self.before + self.kept as u64)
    }

    /// Whether the log takes new commands of the device in this place.
    fn is_ready(&self, place: usize) -> bool {
        !self.is_restored || self.is_renewed[place]
    }

    /// Whether the log on disk holds this row with this hash.
    fn has(&self, row: Row, hash: &Hash, on_disk: &Option<Hash>) -> bool {
        if row.0 == 0 {
            true
        } else if row.0 <= self.before {
            on_disk.is_some_and(|found| is_same(found, *hash))
        } else {
            let at = row.0 - self.before - 1;
            at < self.kept as u64 && is_same(self.rows[at as usize].hash, *hash)
        }
    }
}

/// Whether two hashes are the same. Each byte is compared, and the arrays are taken by value: Kani 0.69.0 can call two
/// equal arrays unequal when they are compared in place, inside a large state.
pub fn is_same(one: Hash, other: Hash) -> bool {
    let mut is_same = true;
    let mut at = 0;
    while at < one.len() {
        is_same &= one[at] == other[at];
        at += 1;
    }
    is_same
}

/// A key as one number, to compare.
fn number_of(key: Key) -> u128 {
    u128::from_ne_bytes(key.0)
}

pub fn step(state: Log, event: Event) -> Step {
    let mut next = state;
    let say = match event {
        Event::Take { command, answer, hash } => match next.judge(&command) {
            Ok(after) => {
                let say = next.add(Entry {
                    what: What::Command(command, answer),
                    hash,
                });
                if let Say::Later(_) = say {
                    next.next[command.device.0 as usize] = after;
                }
                say
            }
            Err(say) => say,
        },
        Event::Add { hash } => next.add(Entry { what: What::Own, hash }),
        Event::Flush if next.kept < next.count => {
            next.kept += 1;
            Say::Send(next.last_kept())
        }
        Event::Flush => Say::Nothing,
        Event::Crash => {
            next.forget();
            Say::Nothing
        }
        Event::Name { row, hash, on_disk } if next.has(row, &hash, &on_disk) => Say::SendAfter(row),
        Event::Name { .. } => {
            next.is_restored = true;
            next.is_renewed = [false; DEVICES];
            Say::Restored
        }
        Event::Renew { device, next: begins } => next.renew(device, begins),
    };
    Step { next, say }
}

impl Log {
    /// Whether the command is the next one of its device: then what the number after it is, and if not, what is said.
    fn judge(&self, command: &Command) -> Result<u64, Say> {
        let place = command.device.0 as usize;
        if place >= DEVICES || command.number == 0 {
            return Err(Say::Wrong);
        }
        let mut found = None;
        let mut at = ROWS;
        while at > 0 {
            at -= 1;
            if at < self.count
                && let What::Command(known, _) = self.rows[at].what
            {
                let is_same_key = number_of(known.key) == number_of(command.key);
                let is_same_place = known.device == command.device && known.number == command.number;
                if is_same_key || is_same_place {
                    found = Some((at, is_same_key && is_same_place));
                }
            }
        }
        let next = self.next[place];
        match found {
            Some((at, true)) => {
                let row = Row(self.before + at as u64 + 1);
                Err(if at < self.kept {
                    Say::Send(row)
                } else {
                    Say::Later(row)
                })
            }
            Some((_, false)) => Err(Say::Wrong),
            None if !self.is_ready(place) => Err(Say::Restored),
            None if command.number < next => Err(Say::Older),
            None if command.number > next => Err(Say::Wrong),
            None => next.checked_add(1).ok_or(Say::Full),
        }
    }

    /// Adds a row in memory. The oldest row makes room for it, if that one is on disk.
    fn add(&mut self, entry: Entry) -> Say {
        if self.before >= u64::MAX - ROWS as u64 {
            return Say::Full;
        }
        if self.count == ROWS {
            if self.kept == 0 {
                return Say::Wait;
            }
            let mut at = 1;
            while at < ROWS {
                self.rows[at - 1] = self.rows[at];
                at += 1;
            }
            self.before += 1;
            self.count -= 1;
            self.kept -= 1;
        }
        self.rows[self.count] = entry;
        self.count += 1;
        Say::Later(Row(self.before + self.count as u64))
    }

    /// Rows that were not on disk are gone, and their commands come again with the same keys and numbers.
    fn forget(&mut self) {
        let mut at = ROWS;
        while at > 0 {
            at -= 1;
            if self.kept <= at
                && at < self.count
                && let What::Command(command, _) = self.rows[at].what
                && let Some(number) = self.next.get_mut(command.device.0 as usize)
            {
                *number = command.number;
            }
        }
        self.count = self.kept;
    }

    fn renew(&mut self, device: Device, begins: u64) -> Say {
        let place = device.0 as usize;
        if place >= DEVICES || self.is_ready(place) || begins < self.next[place] {
            return Say::Wrong;
        }
        if self.kept < self.count {
            // A crash could still take back rows, and the device's next number with them.
            return Say::Wait;
        }
        self.next[place] = begins;
        self.is_renewed[place] = true;
        Say::Nothing
    }
}

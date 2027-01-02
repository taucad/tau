//! Proofs of `../log.rs` (LC-I1, LC-I2, LC-I3, LC-I36). Each is one step from any state that `valid` allows, so it covers
//! a run of any length. All 16 devices and the 4 rows that ship are covered.
//!
//! Rows that the state has let go of are followed from outside: one row, whichever it is. What must be true of every row,
//! device or byte is asserted of one, whichever it is. `valid` is about one device and one key in the same way, and
//! nothing is assumed of the others. A cover about a command is met in the proof over commands, and one about another
//! event in the proof over the others.

use crate::devices::DEVICES;
use crate::ids::{Key, Row};
use crate::log::{Answer, Command, Entry, Event, Hash, Log, ROWS, Say, Step, What, is_same, step};

/// One device, by its place, and one key.
#[derive(Clone, Copy, kani::Arbitrary)]
struct Watched {
    place: u16,
    key: Key,
}

impl Watched {
    fn of(command: Command) -> Watched {
        Watched {
            place: command.device.0,
            key: command.key,
        }
    }
}

/// The rows of the device rise and end below its next number. In a log that never went backwards none is left out. No
/// two rows have the key.
fn valid(log: &Log, watched: Watched) -> bool {
    let Some(&end) = log.next.get(watched.place as usize) else {
        return false;
    };
    let mut is_good = log.count <= ROWS && log.kept <= log.count && log.before <= u64::MAX - ROWS as u64 && end > 0;
    // The number of the device's next command after this row, in the log or to come.
    let mut later = end;
    let mut has_key = false;
    let mut at = ROWS;
    while at > 0 {
        at -= 1;
        if at < log.count
            && let What::Command(command, _) = log.rows[at].what
        {
            if command.device.0 == watched.place {
                is_good &= 0 < command.number && command.number < later;
                is_good &= log.is_restored || command.number.checked_add(1) == Some(later);
                later = command.number;
            }
            if number_of(command.key) == number_of(watched.key) {
                is_good &= !has_key;
                has_key = true;
            }
        }
    }
    is_good
}

/// Which event comes. The solver is much faster when each kind has a path of its own.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Take,
    Add,
    Flush,
    Crash,
    Name,
    Renew,
}

impl Kind {
    fn event(self) -> Event {
        match self {
            Kind::Take => Event::Take {
                command: kani::any(),
                answer: kani::any(),
                hash: kani::any(),
            },
            Kind::Add => Event::Add { hash: kani::any() },
            Kind::Flush => Event::Flush,
            Kind::Crash => Event::Crash,
            Kind::Name => Event::Name {
                row: kani::any(),
                hash: kani::any(),
                on_disk: kani::any(),
            },
            Kind::Renew => Event::Renew {
                device: kani::any(),
                next: kani::any(),
            },
        }
    }
}

/// Which logs a proof is over.
#[derive(Clone, Copy, PartialEq)]
enum Logs {
    /// Any log that holds fewer rows than it can.
    WithRoom,
    /// Any log that holds as many rows as it can.
    Filled,
    /// A log with all its rows and the last not on disk, which is enough to show a mistake.
    Example,
}

impl Logs {
    fn log(self, watched: Watched) -> Log {
        let mut log: Log = kani::any();
        match self {
            Logs::WithRoom => kani::assume(log.count < ROWS),
            Logs::Filled => log.count = ROWS,
            Logs::Example => {
                log.count = ROWS;
                log.kept = ROWS - 1;
            }
        }
        kani::assume(valid(&log, watched));
        log
    }
}

/// One proof over every event and every log, in parts that the solver takes one by one.
macro_rules! every_step {
    ($name:ident, $check:ident) => {
        mod $name {
            use super::*;

            #[kani::proof]
            #[kani::unwind(34)]
            fn a_command() {
                $check(Kind::Take, Logs::WithRoom, step);
                kani::cover!(true, "a command comes");
            }

            #[kani::proof]
            #[kani::unwind(34)]
            fn a_command_that_needs_room() {
                $check(Kind::Take, Logs::Filled, step);
                kani::cover!(true, "a command comes");
            }

            #[kani::proof]
            #[kani::unwind(34)]
            fn a_row_of_its_own() {
                $check(
                    Kind::Add,
                    if kani::any() { Logs::WithRoom } else { Logs::Filled },
                    step,
                );
                kani::cover!(true, "a row is added");
            }

            #[kani::proof]
            #[kani::unwind(34)]
            fn a_flush_or_a_crash() {
                let logs = if kani::any() { Logs::WithRoom } else { Logs::Filled };
                if kani::any() {
                    $check(Kind::Flush, logs, step);
                    kani::cover!(true, "a flush");
                } else {
                    $check(Kind::Crash, logs, step);
                    kani::cover!(true, "a crash");
                }
            }

            #[kani::proof]
            #[kani::unwind(34)]
            fn a_name_or_a_new_beginning() {
                let logs = if kani::any() { Logs::WithRoom } else { Logs::Filled };
                if kani::any() {
                    $check(Kind::Name, logs, step);
                    kani::cover!(true, "a device names its row");
                } else {
                    $check(Kind::Renew, logs, step);
                    kani::cover!(true, "a device begins anew");
                }
            }
        }
    };
}

fn number_of(key: Key) -> u128 {
    u128::from_ne_bytes(key.0)
}

fn is_same_command(one: Command, other: Command) -> bool {
    one.device == other.device && one.number == other.number && number_of(one.key) == number_of(other.key)
}

/// One row, compared at any one byte of its hash.
fn is_same_row(one: Entry, other: Entry) -> bool {
    let byte: usize = kani::any();
    kani::assume(byte < 32);
    let is_same_what = match (one.what, other.what) {
        (What::Command(one, said), What::Command(other, now)) => is_same_command(one, other) && said == now,
        (What::Own, What::Own) => true,
        _ => false,
    };
    is_same_what && one.hash[byte] == other.hash[byte]
}

fn rows(log: &Log) -> u64 {
    log.before + log.count as u64
}

/// The row with this number, if the state holds it.
fn held(log: &Log, row: u64) -> Option<Entry> {
    if row > log.before && row <= rows(log) {
        Some(log.rows[(row - log.before - 1) as usize])
    } else {
        None
    }
}

type Rule = fn(Log, Event) -> Step;

/// One row of a command, whenever it was added.
#[derive(Clone, Copy, kani::Arbitrary)]
struct Past {
    row: u64,
    command: Command,
}

impl Past {
    /// The row is in the log, and no other row has its command. Its device is past its number, and so are the device's
    /// later rows.
    fn holds(&self, log: &Log) -> bool {
        let place = self.command.device.0 as usize;
        place < DEVICES
            && 0 < self.row
            && self.row <= rows(log)
            && 0 < self.command.number
            && self.command.number < log.next[place]
            && self.is_alone(log)
            && held(log, self.row).is_none_or(
                |entry| matches!(entry.what, What::Command(command, _) if is_same_command(command, self.command)),
            )
    }

    fn is_alone(&self, log: &Log) -> bool {
        let mut is_alone = true;
        let mut at = 0;
        while at < ROWS {
            let row = log.before + at as u64 + 1;
            if at < log.count
                && row != self.row
                && let What::Command(command, _) = log.rows[at].what
            {
                is_alone &= number_of(command.key) != number_of(self.command.key);
                is_alone &= command.device != self.command.device
                    || (command.number > self.command.number) == (row > self.row)
                        && command.number != self.command.number;
            }
            at += 1;
        }
        is_alone
    }
}

/// LC-I1. A command that has a row gets that row and no other, however often it comes.
fn check_once(kind: Kind, logs: Logs, rule: Rule) {
    let past: Past = kani::any();
    let log = logs.log(Watched::of(past.command));
    kani::assume(past.holds(&log));
    let event = kind.event();
    if let Event::Take { command, .. } = event {
        // Whoever makes a key never makes it twice, so the same key is the same command.
        kani::assume(number_of(command.key) != number_of(past.command.key) || is_same_command(command, past.command));
    }
    let Step { next, say } = rule(log, event);

    let is_again = matches!(event, Event::Take { command, .. } if is_same_command(command, past.command));
    if is_again {
        assert!(rows(&next) == rows(&log));
        let is_held = past.row > log.before;
        let is_kept = past.row <= log.last_kept().0;
        match say {
            Say::Send(row) => assert!(row.0 == past.row && is_kept),
            Say::Later(row) => assert!(row.0 == past.row && !is_kept),
            Say::Older => assert!(!is_held),
            Say::Restored => assert!(!is_held && log.is_restored),
            _ => panic!("a command that has a row is answered"),
        }
    }
    // The row stays, unless it was not on disk and the program started again.
    let is_lost = matches!(event, Event::Crash) && past.row > log.last_kept().0;
    assert!(is_lost || past.holds(&next));

    kani::cover!(is_again && matches!(say, Say::Send(_)), "the same row again");
    kani::cover!(is_again && say == Say::Older, "its row has left the newest ones");
    kani::cover!(is_lost, "the row is lost");
    kani::cover!(past.row <= log.before, "the row is older than those that are held");
    kani::cover!(
        rows(&next) > rows(&log) && past.row == log.before + 1 && next.before > log.before,
        "it makes room"
    );
}

#[kani::proof]
#[kani::unwind(34)]
fn an_empty_log_is_valid() {
    let watched: Watched = kani::any();
    assert!(!(watched.place < DEVICES as u16) || valid(&Log::START, watched));
    let row: Row = kani::any();
    let named = step(
        Log::START,
        Event::Name {
            row,
            hash: kani::any(),
            on_disk: None,
        },
    );
    assert!((named.say == Say::Restored) == (row.0 > 0));
    kani::cover!(row.0 > 0);
}

every_step!(a_command_has_one_row, check_once);

/// Only the keys of the newest rows are looked at. In the model: `Keyed`.
#[kani::proof]
#[kani::unwind(34)]
#[kani::should_panic]
fn a_mistake_only_recent_keys_are_known() {
    check_once(Kind::Take, Logs::Example, |log, event| match event {
        Event::Take { command, answer, hash } => {
            let next = log.next.get(command.device.0 as usize);
            let is_held = log.rows.iter().any(
                |row| matches!(row.what, What::Command(known, _) if number_of(known.key) == number_of(command.key)),
            );
            let number = *next
                .filter(|next| !is_held && command.number < **next)
                .unwrap_or(&command.number);
            step(
                log,
                Event::Take {
                    command: Command { number, ..command },
                    answer,
                    hash,
                },
            )
        }
        _ => step(log, event),
    });
}

/// LC-I2. A device's commands enter in its order and none is left out.
fn check_order(kind: Kind, logs: Logs, rule: Rule) {
    let watched: Watched = kani::any();
    let log = logs.log(watched);
    let event = kind.event();
    let Step { next, say } = rule(log, event);
    assert!(valid(&next, watched));

    let place = watched.place as usize;
    match event {
        Event::Take { command, .. } if rows(&next) != rows(&log) => {
            let at = command.device.0 as usize;
            assert!(rows(&next) == rows(&log) + 1 && say == Say::Later(Row(rows(&next))));
            assert!(command.number == log.next[at]);
            assert!(next.next[place] == log.next[place] + (place == at) as u64);
            kani::cover!(next.before > log.before, "a command when the newest rows are many");
        }
        Event::Crash => assert!(next.next[place] <= log.next[place]),
        Event::Renew { .. } => assert!(rows(&next) == rows(&log) && next.next[place] >= log.next[place]),
        _ => assert!(next.next[place] == log.next[place]),
    }
    if let Event::Take { command, .. } = event {
        // Nothing but the next one adds a row, and the next one is never passed over in silence.
        if command.device.0 == watched.place && command.number > log.next[place] {
            assert!(rows(&next) == rows(&log) && matches!(say, Say::Wrong | Say::Restored));
            kani::cover!(say == Say::Wrong, "one was left out");
        }
        assert!(say != Say::Nothing);
    }
    kani::cover!(
        matches!(event, Event::Crash) && next.next[place] < log.next[place],
        "a command is lost and comes again"
    );
    kani::cover!(say == Say::Wait, "the disk is behind");
}

every_step!(commands_enter_in_order, check_order);

/// A command is taken although one before it has not come. In the model: `Strict`.
#[kani::proof]
#[kani::unwind(34)]
#[kani::should_panic]
fn a_mistake_a_gap_is_passed_over() {
    check_order(Kind::Take, Logs::Example, |log, event| {
        let mut ahead = log;
        if let Event::Take { command, .. } = event
            && let Some(next) = ahead.next.get_mut(command.device.0 as usize)
            && command.number > *next
        {
            *next = command.number;
        }
        step(ahead, event)
    });
}

/// A new row is of the command that came, and from then on it is a past row. The proof of LC-I1 begins here.
fn check_new_row(logs: Logs) {
    let (command, answer, hash): (Command, Answer, Hash) = kani::any();
    let log = logs.log(Watched::of(command));
    let Step { next, .. } = step(log, Event::Take { command, answer, hash });
    if rows(&next) != rows(&log) {
        let Some(row) = held(&next, rows(&next)) else {
            panic!("the new row is held")
        };
        assert!(is_same_row(
            row,
            Entry {
                what: What::Command(command, answer),
                hash
            }
        ));
        assert!(
            Past {
                row: rows(&next),
                command
            }
            .holds(&next)
        );
        kani::cover!(next.kept > 0, "a new row");
    }
}

#[kani::proof]
#[kani::unwind(34)]
fn a_new_row_is_of_its_command() {
    check_new_row(Logs::WithRoom);
}

#[kani::proof]
#[kani::unwind(34)]
fn a_new_row_that_needs_room_is_of_its_command() {
    check_new_row(Logs::Filled);
}

/// LC-I3. What is sent is on disk, and what is on disk never changes, so what a device holds is always the beginning of
/// the log on disk.
fn check_disk(kind: Kind, logs: Logs, rule: Rule) {
    let log = logs.log(kani::any());
    let event = kind.event();
    let Step { next, say } = rule(log, event);
    let last = next.last_kept().0;
    assert!(last >= log.last_kept().0);
    assert!(last <= rows(&next));
    match say {
        Say::Send(row) => assert!(0 < row.0 && row.0 <= last),
        Say::SendAfter(row) => assert!(row.0 <= last),
        Say::Later(row) => assert!(last < row.0 && row.0 <= rows(&next)),
        _ => {}
    }
    // Any row that is on disk: it is the same, or it is older than the newest ones, where nothing is written.
    let row: u64 = kani::any();
    if 0 < row && row <= log.last_kept().0 {
        match (held(&log, row), held(&next, row)) {
            (Some(before), Some(after)) => assert!(is_same_row(before, after)),
            (None, after) => assert!(after.is_none()),
            (Some(_), None) => assert!(row <= next.before),
        }
    }
    kani::cover!(
        matches!(event, Event::Flush) && matches!(say, Say::Send(_)),
        "a row reaches the disk and is sent"
    );
    kani::cover!(
        matches!(event, Event::Take { .. }) && matches!(say, Say::Send(_)),
        "a command is answered again"
    );
    kani::cover!(
        matches!(event, Event::Crash) && rows(&next) < rows(&log),
        "rows are lost"
    );
}

every_step!(what_is_sent_is_on_disk, check_disk);

/// A row is sent as soon as it is made. In the model: `DurableRow`.
#[kani::proof]
#[kani::unwind(34)]
#[kani::should_panic]
fn a_mistake_a_row_is_sent_before_the_disk() {
    check_disk(Kind::Take, Logs::Example, |log, event| match step(log, event) {
        Step {
            next,
            say: Say::Later(row),
        } => Step {
            next,
            say: Say::Send(row),
        },
        step => step,
    });
}

/// LC-I36, the check. A device goes on from its last row only if the log on disk has that row with that hash.
fn check_cursor(logs: Logs, rule: Rule) {
    let log = logs.log(kani::any());
    let (row, hash, on_disk): (Row, Hash, Option<Hash>) = kani::any();
    // The shell reads the disk truly: where the state holds the row, this is the same row.
    let real = if row.0 > log.last_kept().0 {
        None
    } else if let Some(entry) = held(&log, row.0) {
        Some(entry.hash)
    } else {
        on_disk
    };
    let Step { next, say } = rule(log, Event::Name { row, hash, on_disk });
    let (at, place): (usize, usize) = kani::any();
    kani::assume(at < ROWS && place < DEVICES);
    assert!(next.before == log.before && next.count == log.count && next.kept == log.kept);
    assert!(is_same_row(next.rows[at], log.rows[at]) && next.next[place] == log.next[place]);
    if row.0 == 0 || real.is_some_and(|real| is_same(real, hash)) {
        assert!(say == Say::SendAfter(row));
        assert!(next.is_restored == log.is_restored && next.is_renewed[place] == log.is_renewed[place]);
    } else {
        assert!(say == Say::Restored && next.is_restored);
        assert!(!next.is_renewed[place]);
    }
    kani::cover!(say == Say::SendAfter(row) && row.0 > log.before, "a row that is held");
    kani::cover!(
        say == Say::SendAfter(row) && 0 < row.0 && row.0 <= log.before,
        "an older row"
    );
    kani::cover!(
        say == Say::Restored && row.0 > log.last_kept().0,
        "a row that the disk does not have"
    );
    kani::cover!(
        say == Say::Restored && 0 < row.0 && row.0 <= log.before,
        "another row under the same number"
    );
}

#[kani::proof]
#[kani::unwind(34)]
fn a_log_that_went_backwards_is_noticed() {
    check_cursor(if kani::any() { Logs::WithRoom } else { Logs::Filled }, step);
}

/// A row ahead of the log is taken for its last one. In `SeamDelivery.tla`: `CheckCursor`.
#[kani::proof]
#[kani::unwind(34)]
#[kani::should_panic]
fn a_mistake_a_row_ahead_is_cut_back() {
    check_cursor(Logs::Example, |log, event| match event {
        Event::Name { row, .. } if row > log.last_kept() => Step {
            next: log,
            say: Say::SendAfter(log.last_kept()),
        },
        _ => step(log, event),
    });
}

/// Only the number of the row is looked at.
#[kani::proof]
#[kani::unwind(34)]
#[kani::should_panic]
fn a_mistake_the_hash_is_not_looked_at() {
    check_cursor(Logs::Example, |log, event| match event {
        Event::Name { row, .. } if row <= log.last_kept() => Step {
            next: log,
            say: Say::SendAfter(row),
        },
        _ => step(log, event),
    });
}

/// A command that a device issued before the log was found to have gone backwards, and that has no row.
#[derive(Clone, Copy, kani::Arbitrary)]
struct Old {
    command: Command,
}

impl Old {
    /// The device either has not begun anew, or did so above this command, and no crash can take that back.
    fn holds(&self, log: &Log) -> bool {
        let place = self.command.device.0 as usize;
        let mut is_above = place < DEVICES && log.next[place] > self.command.number;
        let mut at = 0;
        while at < ROWS {
            if log.kept <= at
                && at < log.count
                && let What::Command(command, _) = log.rows[at].what
            {
                is_above &= command.device != self.command.device || command.number > self.command.number;
            }
            at += 1;
        }
        place < DEVICES && log.is_restored && (!log.is_renewed[place] || is_above)
    }
}

/// LC-I36, what follows. In a log that went backwards no command from before gets a row, whatever comes and for ever.
fn check_restored(kind: Kind, logs: Logs, rule: Rule) {
    let old: Old = kani::any();
    let log = logs.log(Watched::of(old.command));
    kani::assume(old.holds(&log));
    let event = kind.event();
    if let Event::Renew { device, next } = event {
        // The device begins above every command that it ever issued here.
        kani::assume(device != old.command.device || next > old.command.number);
    }
    let Step { next, say } = rule(log, event);
    assert!(old.holds(&next));
    if matches!(event, Event::Take { command, .. } if is_same_command(command, old.command)) {
        assert!(rows(&next) == rows(&log));
        kani::cover!(say == Say::Restored, "an old command comes again");
        kani::cover!(say == Say::Older, "an old command comes after the device began anew");
    }
    kani::cover!(
        matches!(event, Event::Renew { .. }) && say == Say::Nothing,
        "the device begins anew"
    );
    kani::cover!(
        rows(&next) > rows(&log) && matches!(event, Event::Take { .. }),
        "a new command is taken"
    );
}

every_step!(nothing_old_is_taken_after_a_restore, check_restored);

/// The log says that it went backwards and goes on as before.
#[kani::proof]
#[kani::unwind(34)]
#[kani::should_panic]
fn a_mistake_a_restored_log_goes_on() {
    check_restored(Kind::Take, Logs::Example, |log, event| {
        let mut step = step(
            Log {
                is_restored: false,
                ..log
            },
            event,
        );
        step.next.is_restored = true;
        step
    });
}

/// The device begins anew while rows wait for the disk, and a crash takes its new beginning back.
#[kani::proof]
#[kani::unwind(34)]
#[kani::should_panic]
fn a_mistake_a_new_beginning_does_not_wait() {
    check_restored(Kind::Renew, Logs::Example, |log, event| match event {
        Event::Renew { .. } => {
            let step = step(Log { kept: log.count, ..log }, event);
            Step {
                next: Log {
                    kept: log.kept,
                    ..step.next
                },
                ..step
            }
        }
        _ => step(log, event),
    });
}

/// Two devices can hold the same key only by a fault, and then the second is refused.
#[kani::proof]
#[kani::unwind(34)]
fn a_key_of_another_command_is_refused() {
    let log: Log = kani::any();
    let at: usize = kani::any();
    kani::assume(log.count <= ROWS && at < log.count);
    let What::Command(known, _) = log.rows[at].what else {
        return;
    };
    kani::assume(valid(&log, Watched::of(known)));
    let command = Command {
        key: Key(known.key.0),
        ..kani::any()
    };
    kani::assume(!is_same_command(command, known));
    let Step { next, say } = step(
        log,
        Event::Take {
            command,
            answer: kani::any(),
            hash: kani::any(),
        },
    );
    assert!(rows(&next) == rows(&log) && say == Say::Wrong);
    kani::cover!(command.device != known.device, "the key of another device");
}

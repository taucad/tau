//! The computer manager's step for the one cloud computer of one person.
//!
//! The steps are the manager's actions of `../specs/lease/ComputerLease.tla`: `Wake`, `LearnStart`, `SendSuspend` and
//! `LearnSuspend` (here a stop, since a signed-in computer is never suspended), `GiveTurn`, `Renew`, `Push`, `Tick`,
//! `Remove`, `SecondCall`, `LearnRemoved`, and what may be asked to be copied (`Copy`, `Template`).
//!
//! The shell writes the new state to its disk, then makes the call that the state owes the supplier, and makes it again
//! with the same number until it is answered. It keeps one state for each person, under the person's id as a unique key.

use crate::ids::{Key, Time};

/// How long a lease lasts when nobody renews it, in seconds.
pub const LEASE: u64 = 120;
/// The longest turn, and the longest sign-in, in seconds.
pub const LONGEST_TURN: u64 = 4 * 60 * 60;
/// How long the supplier may leave a call without an answer before that is reported, in seconds.
pub const LATE: u64 = 300;
/// The last number that a start call may have. It leaves room for the stop and the two deletions after it.
const LAST_START: u64 = u64::MAX - 3;

/// A person, by the number of their account.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Person(pub u64);

/// A grant that the API signed. The shell checked the signature. The key is signed with the rest, and the API never
/// puts one key in two grants.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Grant {
    pub person: Person,
    pub key: Key,
    pub ends: Time,
}

/// What we know of the machine.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Record {
    /// It was never started.
    Absent,
    Starting,
    Awake,
    Stopping,
    Asleep,
    /// The removal is recorded, and the machine is being deleted.
    Deleting,
    /// The machine is gone, and its disk is being deleted.
    Wiping,
    /// Both are confirmed gone. Only now is the person told "removed".
    Deleted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Holder {
    Turn,
    SignIn,
}

/// What renews a lease: one turn, or the sign-in view. Its end is fixed when it begins.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Hold {
    pub holder: Holder,
    pub ends: Time,
}

/// The one live lease, under the number of the start call that opened it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Lease {
    pub number: u64,
    pub until: Time,
    pub hold: Option<Hold>,
}

/// The key of a wake that was used, kept until its grant ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Spent {
    pub key: Key,
    pub ends: Time,
}

/// Everything the manager knows of one person's computer. `K` is how many used keys it has room for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cloud<const K: usize> {
    pub person: Person,
    /// Which machine of this person's it is. A new one comes only after the one before it is confirmed gone.
    pub machine: u32,
    pub record: Record,
    /// The number of the newest call to the supplier, and when it was first made.
    pub sent: u64,
    pub since: Time,
    pub lease: Option<Lease>,
    /// The seconds that the person may be charged for, and those they were.
    pub cap: u32,
    pub charged: u32,
    /// The newest time this state has seen. It never goes back, and the seconds up to it are charged.
    pub clock: Time,
    pub spent: [Option<Spent>; K],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Event {
    /// Only time passed. The shell sends this when a lease is due to end.
    Tick,
    /// `Wake`. No grant means that none was there, or that its signature was wrong.
    Wake(Option<Grant>),
    /// The supplier answered the call with this number: it is done.
    Answered(u64),
    /// `GiveTurn`, and the same for the sign-in view.
    Give(Holder, Option<Grant>),
    /// `Renew`, by the turn or the view under the lease with this number.
    Renew(u64),
    /// The turn or the view under this lease ended, or so the machine says.
    Ended(u64),
    /// `Push`: a notification to the person's devices.
    Push(Option<Grant>),
    Remove,
    /// The person wants a new computer after the last one was removed.
    Anew(Option<Grant>),
}

/// A call to the supplier. There is none that suspends: saved memory would hold the sign-in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Call {
    Start,
    Stop,
    DeleteMachine,
    DeleteDisk,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Act {
    Nothing,
    Refused,
    /// The wake is accepted.
    Waking,
    /// The turn or the sign-in view is given to the machine, under this lease, to end by this time.
    Give {
        holder: Holder,
        number: u64,
        ends: Time,
    },
    Push,
    /// The person is told "removed".
    TellRemoved,
}

/// What a copy is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Copying {
    Template,
    Copy,
    Checkpoint,
}

/// What a copy would hold.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Parts {
    pub projects: bool,
    pub log: bool,
    /// The folder of the vendor's sign-in.
    pub sign_in: bool,
    /// The disk as a whole. The folder of the sign-in is on it.
    pub disk: bool,
    /// The machine's saved memory.
    pub memory: bool,
}

/// A guard that a proof takes away to see the proof fail. In the code that ships every guard stands.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Guard {
    Person,
    GrantEnds,
    KeyOnce,
    OneLease,
    /// A wake asks the supplier, whatever our record says.
    AskFirst,
    NewestAnswer,
    StopWaits,
    StopAfterLease,
    ClipToCap,
    TailIsOurs,
    CountOnce,
    RemovalEndsLease,
    RemovalIsFinal,
    MachineFirst,
    WholeDisk,
    LongestTurn,
    GoneBeforeNew,
}

#[cfg(not(kani))]
const fn without(_: Guard) -> bool {
    false
}

#[cfg(kani)]
pub(crate) static TAKEN: core::sync::atomic::AtomicU8 = core::sync::atomic::AtomicU8::new(u8::MAX);

#[cfg(kani)]
fn without(guard: Guard) -> bool {
    TAKEN.load(core::sync::atomic::Ordering::Relaxed) == guard as u8
}

fn after(now: Time, seconds: u64) -> Time {
    Time(now.0.saturating_add(seconds))
}

impl<const K: usize> Cloud<K> {
    pub const fn new(person: Person, cap: u32, now: Time) -> Self {
        Self {
            person,
            machine: 0,
            record: Record::Absent,
            sent: 0,
            since: now,
            lease: None,
            cap,
            charged: 0,
            clock: now,
            spent: [None; K],
        }
    }

    /// Whether a removal is recorded.
    pub fn is_removed(&self) -> bool {
        matches!(self.record, Record::Deleting | Record::Wiping | Record::Deleted)
    }

    /// The seconds that the live lease can still cost.
    pub fn left(&self) -> u64 {
        self.lease.map_or(0, |lease| lease.until.0.saturating_sub(self.clock.0))
    }

    /// What is true of every state that the steps lead to. The shell checks it when it reads a state from its disk.
    pub fn valid(&self) -> bool {
        let lease_is_sound = self.lease.is_none_or(|lease| {
            lease.number == self.sent
                && lease.until > self.clock
                && self.left() <= LEASE
                && lease.hold.is_none_or(|hold| lease.until <= hold.ends)
        });
        let last = match self.record {
            Record::Starting | Record::Awake => LAST_START,
            Record::Absent | Record::Stopping | Record::Asleep => LAST_START + 1,
            Record::Deleting => LAST_START + 2,
            Record::Wiping | Record::Deleted => LAST_START + 3,
        };
        (self.record == Record::Awake) == self.lease.is_some()
            && lease_is_sound
            && u64::from(self.charged) + self.left() <= u64::from(self.cap)
            && (self.record != Record::Starting || self.charged < self.cap)
            && self.sent <= last
    }

    /// The call that waits for the supplier's answer, with its number. The supplier must refuse one that is older than
    /// the newest it has done.
    pub fn owed(&self) -> Option<(Call, u64)> {
        let call = match self.record {
            Record::Starting => Call::Start,
            Record::Stopping => Call::Stop,
            Record::Deleting => Call::DeleteMachine,
            Record::Wiping => Call::DeleteDisk,
            Record::Absent | Record::Awake | Record::Asleep | Record::Deleted => return None,
        };
        Some((call, self.sent))
    }

    /// Whether to report that the supplier has not done what it was asked. So a machine that does not stop is seen.
    pub fn is_late(&self, now: Time) -> bool {
        self.owed().is_some() && now.0.saturating_sub(self.since.0) >= LATE
    }

    /// LC-I34. Whether we may ask for this copy of the person's computer. We cannot see whether somebody signed in, so it
    /// counts as signed in from the first start. A template is made only of a machine that is nobody's.
    pub fn may_copy(&self, what: Copying, parts: Parts) -> bool {
        let holds_sign_in = parts.sign_in || parts.memory || (parts.disk && !without(Guard::WholeDisk));
        self.record != Record::Absent && !self.is_removed() && what != Copying::Template && !holds_sign_in
    }

    pub fn step(mut self, event: Event, now: Time) -> (Self, Act) {
        self.pass(now);
        let now = self.clock;
        let act = match event {
            Event::Tick => Act::Nothing,
            Event::Wake(grant) => self.wake(grant, now),
            Event::Answered(number) => self.answered(number, now),
            Event::Give(holder, grant) => self.give(holder, grant, now),
            Event::Renew(number) => {
                self.renew(number, now);
                Act::Nothing
            }
            Event::Ended(number) => {
                if let Some(lease) = self.lease.as_mut().filter(|lease| lease.number == number) {
                    lease.hold = None;
                }
                Act::Nothing
            }
            Event::Push(grant) => match self.admits(grant, now) {
                Some(_) if !self.is_removed() => Act::Push,
                _ => Act::Refused,
            },
            Event::Remove => {
                self.remove(now);
                Act::Nothing
            }
            Event::Anew(grant) => self.anew(grant, now),
        };
        // `SendSuspend`. An ended lease is followed by a stop in the same step, unless a new wake already asked for a start.
        let ended = self.lease.is_none() && !without(Guard::StopAfterLease);
        if self.record == Record::Awake && (ended || without(Guard::StopWaits)) {
            self.call(Record::Stopping, now);
        }
        (self, act)
    }

    /// `Tick`. The seconds of the lease up to now are charged, once, and a lease whose time is over ends.
    fn pass(&mut self, now: Time) {
        let Some(lease) = self.lease else {
            self.clock = self.clock.max(now);
            return;
        };
        let now = self.clock.max(now);
        let charged_to = if without(Guard::TailIsOurs) {
            now
        } else {
            now.min(lease.until)
        };
        let seconds = charged_to.0.saturating_sub(self.clock.0);
        self.charged = self.charged.saturating_add(u32::try_from(seconds).unwrap_or(u32::MAX));
        if !without(Guard::CountOnce) {
            self.clock = now;
        }
        if lease.until <= now {
            self.lease = None;
        }
    }

    /// LC-I31. The grant, if it is for this person and has not ended.
    fn admits(&self, grant: Option<Grant>, now: Time) -> Option<Grant> {
        grant.filter(|grant| {
            (grant.person == self.person || without(Guard::Person)) && (now < grant.ends || without(Guard::GrantEnds))
        })
    }

    /// A new call to the supplier, with the next number.
    fn call(&mut self, record: Record, now: Time) {
        self.record = record;
        self.sent = self.sent.saturating_add(1);
        self.since = now;
    }

    /// A lease from now on: never longer than what is left below the cap, nor than what holds it.
    fn lease(&self, hold: Option<Hold>, now: Time) -> Option<Lease> {
        let below_cap = u64::from(self.cap.saturating_sub(self.charged));
        let seconds = if without(Guard::ClipToCap) {
            LEASE
        } else {
            LEASE.min(below_cap)
        };
        let until = match hold {
            Some(hold) if !without(Guard::LongestTurn) => after(now, seconds).min(hold.ends),
            _ => after(now, seconds),
        };
        (until > now).then_some(Lease {
            number: self.sent,
            until,
            hold,
        })
    }

    fn wake(&mut self, grant: Option<Grant>, now: Time) -> Act {
        let Some(grant) = self.admits(grant, now) else {
            return Act::Refused;
        };
        let used = self.spent.iter().flatten().any(|spent| spent.key == grant.key) && !without(Guard::KeyOnce);
        let busy = self.record == Record::Starting || (self.lease.is_some() && !without(Guard::OneLease));
        let gone = self.is_removed() && !without(Guard::RemovalIsFinal);
        if used || busy || gone || self.charged >= self.cap || self.sent >= LAST_START {
            return Act::Refused;
        }
        // The key of a grant that has ended needs no place: that grant is refused by its end.
        let place = self
            .spent
            .iter_mut()
            .find(|place| place.is_none_or(|spent| spent.ends <= now));
        let Some(place) = place else { return Act::Refused };
        *place = Some(Spent {
            key: grant.key,
            ends: grant.ends,
        });
        self.call(Record::Starting, now);
        if without(Guard::AskFirst) {
            self.record = Record::Awake;
            self.lease = self.lease(None, now);
        }
        Act::Waking
    }

    /// `LearnStart`, `LearnSuspend`, `SecondCall`, `LearnRemoved`. Only the answer to the newest call counts.
    fn answered(&mut self, number: u64, now: Time) -> Act {
        if number != self.sent && !without(Guard::NewestAnswer) {
            return Act::Nothing;
        }
        match self.record {
            Record::Starting => {
                self.record = Record::Awake;
                self.lease = self.lease(None, now);
            }
            Record::Stopping => self.record = Record::Asleep,
            Record::Deleting if without(Guard::MachineFirst) => {
                self.record = Record::Deleted;
                return Act::TellRemoved;
            }
            Record::Deleting => self.call(Record::Wiping, now),
            Record::Wiping => {
                self.record = Record::Deleted;
                return Act::TellRemoved;
            }
            Record::Absent | Record::Awake | Record::Asleep | Record::Deleted => {}
        }
        Act::Nothing
    }

    fn give(&mut self, holder: Holder, grant: Option<Grant>, now: Time) -> Act {
        if self.admits(grant, now).is_none() {
            return Act::Refused;
        }
        let Some(lease) = self.lease.as_mut().filter(|lease| lease.hold.is_none()) else {
            return Act::Refused;
        };
        let ends = after(now, LONGEST_TURN);
        lease.hold = Some(Hold { holder, ends });
        lease.until = lease.until.min(ends);
        Act::Give {
            holder,
            number: lease.number,
            ends,
        }
    }

    fn renew(&mut self, number: u64, now: Time) {
        let Some(old) = self
            .lease
            .filter(|lease| lease.number == number && lease.hold.is_some())
        else {
            return;
        };
        if let Some(new) = self.lease(old.hold, now).filter(|new| new.until > old.until) {
            self.lease = Some(new);
        }
    }

    /// The removal is recorded, and that ends the lease in the same write.
    fn remove(&mut self, now: Time) {
        if !self.is_removed() {
            if !without(Guard::RemovalEndsLease) {
                self.lease = None;
            }
            self.call(Record::Deleting, now);
        }
    }

    /// A new computer after the last one is confirmed gone. What was charged stays charged: the cap is the person's.
    fn anew(&mut self, grant: Option<Grant>, now: Time) -> Act {
        let gone = self.record == Record::Deleted || (self.is_removed() && without(Guard::GoneBeforeNew));
        let Some(machine) = self.machine.checked_add(1) else {
            return Act::Refused;
        };
        if self.admits(grant, now).is_none() || !gone || self.sent > LAST_START {
            return Act::Refused;
        }
        self.machine = machine;
        self.record = Record::Absent;
        Act::Nothing
    }
}

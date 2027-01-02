//! What a linked computer lets others do: offers, the ceiling, grants and the gate.
//!
//! The steps are the actions of `../specs/grants/ComputerGrants.tla`, and each event names its action. A request asks for
//! one effect. Its number is also the name of its question, of the grant that a yes to it makes, and of the work it
//! leads to.
//!
//! The shell takes in one event at a time. It writes the new state to disk before it does what the step says, and it
//! begins an effect only when the step says `Act::Begin`. It asks every request whose `end` is `End::Asked` to stop.
//! It keeps the permits in memory, and after a start it sends `Event::Restart` first.
#![allow(clippy::needless_range_loop)]

use crate::ids::{Device, Thread, Time};

/// A project, as the device numbers it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Project(pub u32);

/// What kind of thing an offer is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Kind {
    /// An agent that answers.
    Answers,
    /// An agent that works in a folder, or a program that works on files.
    Works,
    /// A machine, such as a printer.
    Machine,
}

/// One row of what the computer offers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Offer {
    pub kind: Kind,
    pub row: u16,
}

/// What an effect of ours does on the computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Effect {
    /// The agent program is given a prompt.
    Answer,
    File,
    Command,
    /// A physical start.
    Machine,
}

/// How far something may reach. Folders and hosts are bits: each is one that the person named at the computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Bounds {
    pub folders: u32,
    pub hosts: u32,
    pub bytes: u64,
}

/// What a request asks for, as it is shown to the person.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Shape {
    pub device: Device,
    pub project: Project,
    pub thread: Thread,
    pub offer: Offer,
    pub effect: Effect,
    pub bounds: Bounds,
    /// How many seconds a yes lasts.
    pub lasts: u32,
}

/// The 256-bit hash of what was shown, in two halves. The shell computes it over the shape, everything else on the
/// question (the file, the printer, the command) and a random key made for this one question. Without the key an old
/// answer could count again on a restored disk, where the numbers of the questions begin again from an older one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Shown(pub u128, pub u128);

/// Who did something. The shell says `Computer` only for the person at the computer's own screen, and `Device` only for
/// what a sealed session of that device carried. The relay and an agent are neither.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Party {
    Computer,
    Device(Device),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Question {
    Open,
    Yes,
    No,
    /// A live grant covered the request, so nobody was asked.
    Covered,
}

/// How far a yes goes: its own request, its thread, or its project.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Length {
    Once,
    Thread,
    Standing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum State {
    Live,
    /// "Once", and the line of its one effect is written. It still counts for that effect.
    Used,
    Revoked,
}

/// The grant that a yes made. What it covers is the shape of its request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Grant {
    pub state: State,
    pub length: Length,
    pub giver: Party,
    pub ends: Time,
}

/// The line of the journal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Line {
    None,
    Written,
    Done,
    /// The connector went down between the line and its end. The effect is never tried again.
    Unknown,
    /// It never began, and never will.
    Void,
}

/// The stop of the work.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum End {
    None,
    Asked,
    Confirmed,
    NotEnded,
}

/// One request, with its question, its grant and its work.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Request {
    pub number: u64,
    pub shape: Shape,
    pub shown: Shown,
    /// When the question ends by itself, with a no.
    pub until: Time,
    pub question: Question,
    pub grant: Option<Grant>,
    /// The number of the grant that it runs under. Its own, when the person said yes to it.
    pub by: u64,
    pub line: Line,
    pub end: End,
    /// It passed the gate and has not begun. In memory only.
    pub permit: bool,
}

/// An offer that is on for a project, and how far.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct On {
    pub offer: Offer,
    pub project: Project,
    pub bounds: Bounds,
}

/// Everything the gate knows, with room for `R` requests, `O` offers that are on and `D` devices.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Gate<const R: usize, const O: usize, const D: usize> {
    /// The newest time this state has seen. It never goes back, so a grant that ran out stays so.
    pub clock: Time,
    /// The number of the newest request. None is given twice.
    pub newest: u64,
    pub ceiling: [Option<On>; O],
    pub listed: [Option<Device>; D],
    pub requests: [Option<Request>; R],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Answer {
    No,
    Yes(Length),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Event {
    /// Only time passed. Every event ends the questions whose time is over (`Expire`).
    Tick,
    /// `WidenAtComputer`, and `WidenByMessage` when it is not the computer, which is refused.
    TurnOn { who: Party, on: On },
    /// `Lower`: an offer is turned off, or narrowed to these bounds.
    Lower {
        who: Party,
        offer: Offer,
        project: Project,
        to: Option<Bounds>,
    },
    /// A device was confirmed here and is on the account's list. `devices.rs` decides that, and never brings back one
    /// that was removed.
    List(Device),
    /// `Remove`.
    Remove(Device),
    /// `Revoke`, by the grant's number.
    Revoke { who: Party, number: u64 },
    /// `Ask`. The question waits this many seconds.
    Ask { shape: Shape, shown: Shown, wait: u32 },
    /// `Deliver` and `AnswerAtComputer`.
    Answer {
        who: Party,
        number: u64,
        shown: Shown,
        answer: Answer,
    },
    /// `Gate`.
    Permit(u64),
    /// `WriteLine`.
    WriteLine(u64),
    /// `Start`.
    Start(u64),
    /// `Drop`.
    Drop(u64),
    /// `SeeGone`: the shell saw that the work is gone.
    SeeGone(u64),
    /// `ReportNotEnded`: the time for the stop is over.
    NotEnded(u64),
    /// `Stop`.
    Stop { who: Party, number: u64 },
    /// `Restart`.
    Restart,
    /// A device named a row that the log does not have: the disk went backwards (LC-D31).
    Restored,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Act {
    /// The event was taken in, or changed nothing.
    Nothing,
    Refused,
    /// Show this question on the devices and at the computer.
    Question(u64),
    /// A live grant covers the request.
    Covered(u64),
    /// The request passed the gate. Its line is next.
    Permitted(u64),
    /// The line is on disk once this state is. Its start is next.
    LineWritten(u64),
    /// Begin the effect of this request now, before the next event is taken in.
    Begin(u64),
}

/// A guard that a proof takes away to see the proof fail. In the code that ships every guard stands.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Guard {
    OnlyComputerWidens,
    CeilingChecked,
    LoweringCuts,
    LoweringEndsQuestions,
    AnswerNamesNumber,
    AnswerNamesHash,
    AnswerOnce,
    QuestionEnds,
    OffersEffects,
    ScopeChecked,
    EffectShown,
    BoundsChecked,
    GrantEnds,
    PhysicalEachTime,
    CheckAtStart,
    StopNeedsNoGrant,
    StopBeforeLine,
    StoppedStaysSo,
    RemovalEndsApproved,
    OnceSurvivesRestart,
    LeftoversAreSeen,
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

impl Bounds {
    const NONE: Self = Self {
        folders: 0,
        hosts: 0,
        bytes: 0,
    };

    /// Whether these reach no further than the others.
    pub const fn within(self, other: Self) -> bool {
        self.folders & !other.folders == 0 && self.hosts & !other.hosts == 0 && self.bytes <= other.bytes
    }
}

impl Shape {
    /// LC-I20. Whether the offer has this effect at all. An agent that answers touches no file, no command, no host and
    /// no machine, so its request reaches nowhere.
    pub fn is_offered(&self) -> bool {
        match self.offer.kind {
            Kind::Answers => {
                (self.effect == Effect::Answer && self.bounds == Bounds::NONE) || without(Guard::OffersEffects)
            }
            Kind::Works => matches!(self.effect, Effect::File | Effect::Command),
            Kind::Machine => self.effect == Effect::Machine,
        }
    }

    fn is_physical(&self) -> bool {
        self.effect == Effect::Machine
    }
}

impl Request {
    fn is_held(&self) -> bool {
        self.grant.is_some_and(|grant| grant.state != State::Revoked)
    }

    /// `MayRun`: what the connector may still have to stop, as far as it knows.
    pub fn may_run(&self) -> bool {
        matches!(self.line, Line::Written | Line::Unknown) && self.end == End::None
    }

    /// Whether it was let through and has no line yet.
    fn is_to_begin(&self) -> bool {
        matches!(self.question, Question::Yes | Question::Covered) && self.line == Line::None
    }

    /// `Wider`, for a request that is not the grant's own. The same device, project, offer and effect, bounds no wider
    /// than its own, and its thread unless the grant is a standing one. A machine is never covered: a physical start
    /// needs a yes of its own.
    fn covers(&self, length: Length, other: &Shape) -> bool {
        let own = &self.shape;
        let scope = own.device == other.device
            && own.project == other.project
            && (length == Length::Standing || (length == Length::Thread && own.thread == other.thread));
        (scope || without(Guard::ScopeChecked))
            && length != Length::Once
            && own.offer == other.offer
            && (own.effect == other.effect || without(Guard::EffectShown))
            && (other.bounds.within(own.bounds) || without(Guard::BoundsChecked))
            && (!other.is_physical() || without(Guard::PhysicalEachTime))
    }

    /// `LiveFor` with `Covers`, and the grant's end. This request holds the grant.
    fn permits(&self, request: &Request, now: Time) -> bool {
        self.grant.is_some_and(|grant| {
            let own = self.number == request.number;
            let live = grant.state == State::Live || (grant.state == State::Used && own);
            live && (now < grant.ends || without(Guard::GrantEnds))
                && (own || self.covers(grant.length, &request.shape))
        })
    }

    /// Whether its own work is over, or never was.
    fn is_finished(&self) -> bool {
        match self.line {
            Line::None => self.question == Question::No,
            Line::Done | Line::Void => true,
            Line::Written | Line::Unknown => self.end == End::Confirmed,
        }
    }
}

// The loops go by index, look at every place and do not stop early. The tables are small. To a prover an iterator is a
// pointer into the whole state, and a loop that may stop is one way more for each place.

/// The first of what is there that is so.
fn find<T: Copy, const N: usize>(places: &[Option<T>; N], is: impl Fn(&T) -> bool) -> Option<T> {
    let mut found = None;
    for at in 0..N {
        if let Some(one) = places[at]
            && found.is_none()
            && is(&one)
        {
            found = Some(one);
        }
    }
    found
}

fn any<T: Copy, const N: usize>(places: &[Option<T>; N], is: impl Fn(&T) -> bool) -> bool {
    let mut found = false;
    for at in 0..N {
        if let Some(one) = places[at] {
            found |= is(&one);
        }
    }
    found
}

/// Changes each that is there.
fn each<T, const N: usize>(places: &mut [Option<T>; N], mut change: impl FnMut(&mut T)) {
    for at in 0..N {
        if let Some(one) = &mut places[at] {
            change(one);
        }
    }
}

/// Puts something in the first place that is free, and says whether there was one.
fn put<T: Copy, const N: usize>(places: &mut [Option<T>; N], free: impl Fn(&Option<T>) -> bool, new: T) -> bool {
    let mut done = false;
    for at in 0..N {
        if !done && free(&places[at]) {
            places[at] = Some(new);
            done = true;
        }
    }
    done
}

impl<const R: usize, const O: usize, const D: usize> Gate<R, O, D> {
    /// Nothing is on and nobody is listed.
    pub const fn new(now: Time) -> Self {
        Self {
            clock: now,
            newest: 0,
            ceiling: [None; O],
            listed: [None; D],
            requests: [None; R],
        }
    }

    pub fn request(&self, number: u64) -> Option<Request> {
        find(&self.requests, |request| request.number == number)
    }

    /// Changes the request with this number.
    fn change(&mut self, number: u64, change: impl Fn(&mut Request)) {
        each(&mut self.requests, |request| {
            if request.number == number {
                change(request);
            }
        });
    }

    pub fn is_listed(&self, device: Device) -> bool {
        any(&self.listed, |listed| *listed == device)
    }

    /// The person at the computer, or a device on the list.
    fn may_speak(&self, who: Party) -> bool {
        match who {
            Party::Computer => true,
            Party::Device(device) => self.is_listed(device),
        }
    }

    /// Whether the shape lies inside the ceiling: its offer is on for its project, as far as it reaches.
    pub fn is_inside_ceiling(&self, shape: &Shape) -> bool {
        any(&self.ceiling, |on| {
            on.offer == shape.offer && on.project == shape.project && shape.bounds.within(on.bounds)
        })
    }

    /// What may be asked for at all.
    fn is_open_to(&self, shape: &Shape) -> bool {
        self.is_listed(shape.device)
            && shape.is_offered()
            && (self.is_inside_ceiling(shape) || without(Guard::CeilingChecked))
    }

    /// LC-I14, the gate. Whether this request may have its effect now. The step that writes the line and the step that
    /// starts the effect ask the same again.
    pub fn permits(&self, request: &Request, now: Time) -> bool {
        self.is_open_to(&request.shape)
            && request.question != Question::No
            && request.question != Question::Open
            && self
                .request(request.by)
                .is_some_and(|grant| grant.permits(request, now))
    }

    /// What is true of every state that the steps lead to. The shell checks it when it reads a state from its disk.
    pub fn valid(&self) -> bool {
        let mut valid = true;
        for at in 0..R {
            let Some(one) = self.requests[at] else { continue };
            for before in 0..at {
                valid &= self.requests[before].is_none_or(|other| other.number != one.number);
            }
            valid &= one.number != 0 && one.number <= self.newest && self.is_sound(&one);
        }
        for at in 0..O {
            let Some(one) = self.ceiling[at] else { continue };
            for before in 0..at {
                valid &=
                    self.ceiling[before].is_none_or(|other| other.offer != one.offer || other.project != one.project);
            }
        }
        valid
    }

    fn is_sound(&self, request: &Request) -> bool {
        let inside = self.is_open_to(&request.shape);
        let untouched = request.line == Line::None && request.end == End::None && !request.permit;
        let question = match request.question {
            Question::Open => inside && untouched && request.grant.is_none(),
            Question::No => untouched && request.grant.is_none(),
            Question::Yes => request.grant.is_some() && request.by == request.number,
            Question::Covered => request.grant.is_none() && request.by < request.number && !request.shape.is_physical(),
        };
        // A grant that is held lies inside the ceiling, and those who have it and gave it are on the list.
        let grant = request.grant.is_none_or(|grant| {
            let once = grant.length == Length::Once;
            (!request.is_held() || (inside && self.may_speak(grant.giver)))
                && (once || !request.shape.is_physical())
                && (grant.state != State::Used || (once && request.line != Line::None))
        });
        // Work that may run and was not asked to stop has a grant that is held and is for it.
        let work = !request.may_run()
            || self.request(request.by).is_some_and(|by| {
                by.grant.is_some_and(|grant| {
                    by.is_held() && (by.number == request.number || by.covers(grant.length, &request.shape))
                })
            });
        let line = (request.line != Line::None || request.end == End::None)
            && (!request.permit || matches!(request.line, Line::None | Line::Written))
            && (request.line != Line::Written || request.end != End::Confirmed);
        question && grant && work && line
    }

    /// One event. The step never says more than one thing to do, besides the stops that the state holds.
    pub fn step(mut self, event: Event, now: Time) -> (Self, Act) {
        self.clock = self.clock.max(now);
        let now = self.clock;
        self.expire(now);
        let done = match event {
            Event::Tick => Some(Act::Nothing),
            Event::TurnOn { who, on } => self.turn_on(who, on),
            Event::Lower {
                who,
                offer,
                project,
                to,
            } => self.lower(who, offer, project, to),
            Event::List(device) => self.list(device),
            Event::Remove(device) => Some(self.remove(device)),
            Event::Revoke { who, number } => self.revoke(who, number),
            Event::Ask { shape, shown, wait } => self.ask(shape, shown, wait, now),
            Event::Answer {
                who,
                number,
                shown,
                answer,
            } => self.answer(who, number, shown, answer, now),
            Event::Permit(number) => self.permit(number, now),
            Event::WriteLine(number) => self.write_line(number, now),
            Event::Start(number) => self.start(number, now),
            Event::Drop(number) => self.drop_permit(number, now),
            Event::SeeGone(number) => self.see_gone(number),
            Event::NotEnded(number) => self.not_ended(number),
            Event::Stop { who, number } => self.stop(who, number),
            Event::Restart => Some(self.restart()),
            Event::Restored => Some(self.restored()),
        };
        (self, done.unwrap_or(Act::Refused))
    }

    /// `Expire`. The time of a question is over, and no answer is a no.
    fn expire(&mut self, now: Time) {
        each(&mut self.requests, |request| {
            if request.question == Question::Open && request.until <= now && !without(Guard::QuestionEnds) {
                request.question = Question::No;
            }
        });
    }

    fn on(&self, offer: Offer, project: Project) -> Option<On> {
        find(&self.ceiling, |on| on.offer == offer && on.project == project)
    }

    fn set_on(&mut self, offer: Offer, project: Project, new: Option<On>) {
        for at in 0..O {
            if self.ceiling[at].is_some_and(|on| on.offer == offer && on.project == project) {
                self.ceiling[at] = new;
            }
        }
    }

    fn turn_on(&mut self, who: Party, on: On) -> Option<Act> {
        if who != Party::Computer && !without(Guard::OnlyComputerWidens) {
            return None;
        }
        if let Some(old) = self.on(on.offer, on.project) {
            // Turned on again it may reach further. Less is `Lower`, which ends what was granted.
            if !old.bounds.within(on.bounds) {
                return None;
            }
            self.set_on(on.offer, on.project, Some(on));
            return Some(Act::Nothing);
        }
        put(&mut self.ceiling, Option::is_none, on).then_some(Act::Nothing)
    }

    /// `Cut`. Ends these grants and asks the work under them to stop, in one write.
    fn cut(&mut self, ends: impl Fn(&Request, &Grant) -> bool) {
        let mut ended = [None; R];
        for at in 0..R {
            if let Some(request) = &mut self.requests[at]
                && let Some(grant) = request.grant
                && grant.state != State::Revoked
                && ends(request, &grant)
            {
                request.grant = Some(Grant {
                    state: State::Revoked,
                    ..grant
                });
                ended[at] = Some(request.number);
            }
        }
        each(&mut self.requests, |request| {
            if request.may_run() && any(&ended, |number| *number == request.by) {
                request.end = End::Asked;
            }
        });
    }

    fn refuse_open(&mut self, of: impl Fn(&Shape) -> bool) {
        each(&mut self.requests, |request| {
            if request.question == Question::Open && of(&request.shape) {
                request.question = Question::No;
            }
        });
    }

    /// Every grant under the offer ends, also one that the narrower bounds would still hold.
    fn lower(&mut self, who: Party, offer: Offer, project: Project, to: Option<Bounds>) -> Option<Act> {
        if !self.may_speak(who) {
            return None;
        }
        let old = self.on(offer, project)?;
        if to.is_some_and(|bounds| !bounds.within(old.bounds)) {
            return None;
        }
        self.set_on(offer, project, to.map(|bounds| On { bounds, ..old }));
        let under = |shape: &Shape| shape.offer == offer && shape.project == project;
        if !without(Guard::LoweringCuts) {
            self.cut(|request, _| under(&request.shape));
        }
        if !without(Guard::LoweringEndsQuestions) {
            self.refuse_open(under);
        }
        Some(Act::Nothing)
    }

    fn list(&mut self, device: Device) -> Option<Act> {
        if self.is_listed(device) {
            return Some(Act::Nothing);
        }
        put(&mut self.listed, Option::is_none, device).then_some(Act::Nothing)
    }

    /// The device's grants end, those that it gave end, and its open questions get a no.
    fn remove(&mut self, device: Device) -> Act {
        for at in 0..D {
            if self.listed[at] == Some(device) {
                self.listed[at] = None;
            }
        }
        self.cut(|request, grant| {
            let gave = grant.giver == Party::Device(device) && !without(Guard::RemovalEndsApproved);
            request.shape.device == device || gave
        });
        self.refuse_open(|shape| shape.device == device);
        Act::Nothing
    }

    fn revoke(&mut self, who: Party, number: u64) -> Option<Act> {
        if !self.may_speak(who) || !self.request(number)?.is_held() {
            return None;
        }
        self.cut(|request, _| request.number == number);
        Some(Act::Nothing)
    }

    /// Whether a place can take a new request: its question is settled, its work is over, and so is its grant. A grant
    /// that ran out is kept while work under it may run, so that a revoke still reaches that work.
    fn is_free(&self, place: &Option<Request>, now: Time) -> bool {
        let Some(old) = place else { return true };
        let used_by_work = any(&self.requests, |other| other.by == old.number && other.may_run());
        let begins_no_more = old.is_to_begin() && !self.permits(old, now);
        let grant_is_over = old.grant.is_none_or(|grant| {
            grant.state == State::Revoked
                || (grant.length == Length::Once && old.line != Line::None)
                || (grant.ends <= now && !used_by_work)
        });
        !old.permit && (old.is_finished() || begins_no_more) && grant_is_over
    }

    /// A live grant covers it, or it is refused at once, or a question opens.
    fn ask(&mut self, shape: Shape, shown: Shown, wait: u32, now: Time) -> Option<Act> {
        if !self.is_open_to(&shape) {
            return None;
        }
        let number = self.newest.checked_add(1)?;
        let until = Time(now.0.saturating_add(u64::from(wait)));
        let mut new = Request {
            number,
            shape,
            shown,
            until,
            question: Question::Covered,
            grant: None,
            by: 0,
            line: Line::None,
            end: End::None,
            permit: false,
        };
        let cover = find(&self.requests, |grant| grant.permits(&new, now)).map(|grant| grant.number);
        let act = match cover {
            Some(by) => {
                new.by = by;
                Act::Covered(number)
            }
            None if until > now => {
                new.question = Question::Open;
                Act::Question(number)
            }
            None => return None,
        };
        let old = *self;
        if !put(&mut self.requests, |place| old.is_free(place, now), new) {
            return None;
        }
        self.newest = number;
        Some(act)
    }

    /// LC-I19. It counts for the one question with this number and this hash, while that is open. A machine takes only
    /// "once" as a yes.
    fn answer(&mut self, who: Party, number: u64, shown: Shown, answer: Answer, now: Time) -> Option<Act> {
        if !self.may_speak(who) {
            return None;
        }
        let named = |request: &Request| {
            (request.number == number || without(Guard::AnswerNamesNumber))
                && (request.shown == shown || without(Guard::AnswerNamesHash))
                && (request.question == Question::Open || without(Guard::AnswerOnce))
        };
        let asked = find(&self.requests, named)?;
        let Answer::Yes(length) = answer else {
            self.change(asked.number, |request| request.question = Question::No);
            return Some(Act::Nothing);
        };
        let once_only = asked.shape.is_physical() && !without(Guard::PhysicalEachTime);
        if !self.is_open_to(&asked.shape) || (once_only && length != Length::Once) {
            return None;
        }
        let ends = Time(now.0.saturating_add(u64::from(asked.shape.lasts)));
        let grant = Grant {
            state: State::Live,
            length,
            giver: who,
            ends,
        };
        self.change(asked.number, |request| {
            request.question = Question::Yes;
            request.by = request.number;
            request.grant = Some(grant);
        });
        Some(Act::Nothing)
    }

    fn permit(&mut self, number: u64, now: Time) -> Option<Act> {
        let request = self.request(number)?;
        if !request.is_to_begin() || request.permit || !self.permits(&request, now) {
            return None;
        }
        self.change(number, |request| request.permit = true);
        Some(Act::Permitted(number))
    }

    /// In the same write a "once" grant is used up.
    fn write_line(&mut self, number: u64, now: Time) -> Option<Act> {
        let request = self.request(number)?;
        if !request.permit || request.line != Line::None || !self.permits(&request, now) {
            return None;
        }
        self.change(number, |request| {
            request.line = Line::Written;
            request.use_up();
        });
        Some(Act::LineWritten(number))
    }

    /// The look at the grant and the start are this one step.
    fn start(&mut self, number: u64, now: Time) -> Option<Act> {
        let request = self.request(number)?;
        if !request.permit || request.line != Line::Written {
            return None;
        }
        if request.end != End::None && !without(Guard::StoppedStaysSo) {
            return None;
        }
        if !self.permits(&request, now) && !without(Guard::CheckAtStart) {
            return None;
        }
        self.change(number, |request| request.permit = false);
        Some(Act::Begin(number))
    }

    /// A permit whose grant ended, or whose work was stopped, before it began.
    fn drop_permit(&mut self, number: u64, now: Time) -> Option<Act> {
        let request = self.request(number)?;
        if !request.permit || (self.permits(&request, now) && request.end == End::None) {
            return None;
        }
        self.change(number, |request| {
            request.permit = false;
            if request.line == Line::Written {
                request.line = Line::Void;
            }
            if request.end != End::None {
                request.end = End::Confirmed;
            }
        });
        Some(Act::Nothing)
    }

    /// An outcome that was lost stays unknown, but its end is confirmed. The model lets this happen only after a stop was
    /// asked for. The charter keeps such work under its grant "until it is seen to be gone", so here it is enough to see it.
    fn see_gone(&mut self, number: u64) -> Option<Act> {
        let request = self.request(number)?;
        let (line, end) = match (request.line, request.end) {
            (Line::Written, End::None) if !request.permit => (Line::Done, End::None),
            (Line::Written, _) if !request.permit => (Line::Done, End::Confirmed),
            (Line::Unknown, End::None) if without(Guard::LeftoversAreSeen) => return None,
            (Line::Unknown, End::None | End::Asked | End::NotEnded) => (Line::Unknown, End::Confirmed),
            _ => return None,
        };
        self.change(number, |request| {
            request.line = line;
            request.end = end;
        });
        Some(Act::Nothing)
    }

    fn not_ended(&mut self, number: u64) -> Option<Act> {
        let request = self.request(number)?;
        if request.end != End::Asked || request.permit {
            return None;
        }
        self.change(number, |request| request.end = End::NotEnded);
        Some(Act::Nothing)
    }

    /// LC-I38. It looks at no grant. What has no line yet never begins: its question gets a no, or its line is void. The
    /// model has no stop before the line.
    fn stop(&mut self, who: Party, number: u64) -> Option<Act> {
        if !self.may_speak(who) {
            return None;
        }
        let request = self.request(number)?;
        if without(Guard::StopNeedsNoGrant) {
            self.request(request.by)?
                .grant
                .filter(|grant| grant.state == State::Live)?;
        }
        if without(Guard::StopBeforeLine) && !request.may_run() {
            return None;
        }
        self.change(number, |request| {
            if request.may_run() {
                request.end = End::Asked;
            } else if request.question == Question::Open {
                request.question = Question::No;
            } else if request.is_to_begin() {
                request.line = Line::Void;
                request.end = End::Confirmed;
                request.permit = false;
                request.use_up();
            }
        });
        Some(Act::Nothing)
    }

    /// The permits are gone. A line without a "done" has an unknown outcome, and its work stays under its grant.
    fn restart(&mut self) -> Act {
        each(&mut self.requests, |request| {
            request.permit = without(Guard::OnceSurvivesRestart) && request.line == Line::Written;
            if request.line == Line::Written && !request.permit {
                request.line = Line::Unknown;
            }
        });
        Act::Nothing
    }

    /// Every offer is off until somebody turns it on at the computer, and every grant and question ends with it.
    fn restored(&mut self) -> Act {
        self.ceiling = [None; O];
        self.cut(|_, _| true);
        self.refuse_open(|_| true);
        Act::Nothing
    }
}

impl Request {
    fn use_up(&mut self) {
        if let Some(grant) = self.grant.as_mut()
            && grant.state == State::Live
            && grant.length == Length::Once
        {
            grant.state = State::Used;
        }
    }
}

//! Who has the modelling kernel, for how long, and who is told what.
//!
//! One thread at a time is inside the kernel, and [`lane_step`] decides whose work it does. The kernel is not trusted: a
//! job may never end, and it may never look whether it is to stop. So nothing here waits for it. Whoever asks is answered
//! in the time they said, with the result or with what is not finished. A job has a time that it may take, and when that
//! is over the lane goes on, with the kernel's thread or without it.
//!
//! What this adds up to for several holders, a clock and an app that is closed at any moment is checked in
//! `specs/lane/KernelLane.tla`, which has one action for each [`LaneEvent`]. `core/src/laned.rs` runs it.

/// Everybody who can want something of the kernel at once. The first is the person, for what is on the screen.
pub const HOLDERS: usize = 8;
pub const PERSON: usize = 0;

/// How long a job may go on after it was told to stop, in milliseconds. Then its thread is left behind.
pub const GRACE: u32 = 10_000;

/// How many threads may be left behind before the kernel is given up until the app is opened again. Each keeps its memory.
pub const MAXIMUM_LEFT: u8 = 2;

/// How often a job makes way for the person. One build of theirs asks for many jobs, one after another, and others begin in
/// between. Without an end to it somebody who keeps changing the model would keep all other work from getting done.
pub const MAXIMUM_WAYS: u8 = 60;

/// What a holder waits for: the work named by `key`. It allows the job this much time, and waits no longer than `within`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Wait {
    pub key: u64,
    pub allows: u32,
    pub within: u32,
    pub age: u32,
}

/// The work for one key. Equal questions have one job.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Job {
    pub key: u64,
    /// How long it may have the lane, and how long it has had it.
    pub budget: u32,
    pub ran: u32,
    /// One bit for each holder that wants it.
    pub wanted: u16,
    /// How often it made way for the person. It does so [`MAXIMUM_WAYS`] times.
    pub ways: u8,
}

/// Why a job is to stop.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    Nobody,
    Budget,
    Person,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InLane {
    Free,
    Running(Job),
    Stopping { job: Job, why: Why, since: u32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Lane {
    pub waits: [Option<Wait>; HOLDERS],
    /// The jobs that wait for the lane, the next one first, without a gap.
    pub queue: [Option<Job>; HOLDERS],
    pub lane: InLane,
    /// Names the job in the lane. What the kernel says of an earlier one is late.
    pub run: u32,
    pub left: u8,
    /// Too many threads were left behind.
    pub gone: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaneEvent {
    /// `remembered` is how long this work is known to have run without coming to an end.
    Ask { holder: usize, key: u64, allows: u32, within: u32, remembered: u32 },
    /// The app ran for this many milliseconds.
    Tick { passed: u32 },
    /// The job has its answer.
    Ended { run: u32 },
    /// The job stopped because it was told to.
    Heeded { run: u32 },
    /// Nobody waits for what this holder wanted.
    Dropped { holder: usize },
}

/// Why there is no result.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unfinished {
    /// It goes on. Whoever asks again joins it, or finds the answer.
    StillRunning,
    /// It has not begun.
    Waiting,
    /// It had all the time it was allowed.
    TookTooLong,
    /// The same had this much time before, and nothing of it has changed. It was not begun.
    Remembered,
    /// The kernel did not stop when it was told to, and a new one was begun.
    EngineLeft,
    /// There is no kernel until the app is opened again.
    Gone,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Told {
    Done,
    Unfinished { why: Unfinished, ran: u32 },
}

/// What is to be done after a step, in this order: write down, tell, stop or leave, start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Did {
    /// Work that ran for so long and did not end.
    pub remember: Option<(u64, u32)>,
    pub told: [Option<Told>; HOLDERS],
    pub stop: Option<Why>,
    /// The thread in the kernel is left behind. The next job gets another.
    pub leave: bool,
    /// The run and the key of the job that begins.
    pub start: Option<(u32, u64)>,
}

const NOTHING: Did = Did { remember: None, told: [None; HOLDERS], stop: None, leave: false, start: None };

/// The lane when the app starts.
pub const fn lane_initial() -> Lane {
    Lane { waits: [None; HOLDERS], queue: [None; HOLDERS], lane: InLane::Free, run: 0, left: 0, gone: false }
}

fn bit(holder: usize) -> u16 {
    1 << holder
}

/// Whether a job wants the work of this key for nobody who gives it more time than it had.
fn is_spent(job: Job, key: u64, ran: u32) -> bool {
    job.key == key && job.budget <= ran
}

/// Closes the gaps that jobs left in the queue.
fn close_up(queue: &mut [Option<Job>; HOLDERS]) {
    let (mut from, mut to) = (0, 0);
    while from < HOLDERS {
        let job = queue[from];
        queue[from] = None;
        if job.is_some() {
            queue[to] = job;
            to += 1;
        }
        from += 1;
    }
}

/// Takes some holders out of a job, and the job away when nobody is left.
fn without(job: Option<Job>, holders: u16) -> Option<Job> {
    match job {
        Some(job) if job.wanted & !holders != 0 => Some(Job { wanted: job.wanted & !holders, ..job }),
        _ => None,
    }
}

/// Takes a holder out of everything.
fn drop_holder(lane: &mut Lane, holder: usize) {
    lane.waits[holder] = None;
    let mut place = 0;
    while place < HOLDERS {
        lane.queue[place] = without(lane.queue[place], bit(holder));
        place += 1;
    }
    close_up(&mut lane.queue);
    match &mut lane.lane {
        InLane::Free => {}
        InLane::Running(job) | InLane::Stopping { job, .. } => job.wanted &= !bit(holder),
    }
}

/// Answers everybody who waits for this key, or those that allow it no more time than it had, or that are in `also`.
fn tell(lane: &mut Lane, did: &mut Did, key: u64, no_more_than: u32, also: u16, told: Told) {
    let mut holder = 0;
    while holder < HOLDERS {
        if let Some(wait) = lane.waits[holder] {
            if wait.key == key && (wait.allows <= no_more_than || also & bit(holder) != 0) {
                lane.waits[holder] = None;
                did.told[holder] = Some(told);
            }
        }
        holder += 1;
    }
}

/// Jobs of this key that would get no more time than it had.
fn drop_spent(lane: &mut Lane, key: u64, ran: u32) {
    let mut place = 0;
    while place < HOLDERS {
        if lane.queue[place].is_some_and(|job| is_spent(job, key, ran)) {
            lane.queue[place] = None;
        }
        place += 1;
    }
    close_up(&mut lane.queue);
}

/// The place of the job that is next: the person's, or else the one that waited longest.
fn next_place(lane: &Lane) -> usize {
    let mut place = 0;
    while place < HOLDERS {
        if lane.queue[place].is_some_and(|job| job.wanted & bit(PERSON) != 0) {
            return place;
        }
        place += 1;
    }
    0
}

fn person_waits(lane: &Lane) -> bool {
    lane.queue[next_place(lane)].is_some_and(|job| job.wanted & bit(PERSON) != 0)
}

/// What follows from how things stand: the job in the lane is told to stop when there is a reason, and the next begins
/// when the lane is free.
fn settle(lane: &mut Lane, did: &mut Did) {
    if lane.gone {
        return;
    }
    match lane.lane {
        InLane::Free => {
            let place = next_place(lane);
            if let Some(job) = lane.queue[place] {
                lane.queue[place] = None;
                close_up(&mut lane.queue);
                lane.run = lane.run.wrapping_add(1);
                lane.lane = InLane::Running(job);
                did.start = Some((lane.run, job.key));
            }
        }
        InLane::Running(job) => {
            let why = if job.wanted == 0 {
                Some(Why::Nobody)
            } else if job.ran >= job.budget {
                Some(Why::Budget)
            } else if job.ways < MAXIMUM_WAYS && job.wanted & bit(PERSON) == 0 && person_waits(lane) {
                Some(Why::Person)
            } else {
                None
            };
            if let Some(why) = why {
                lane.lane = InLane::Stopping { job, why, since: 0 };
                did.stop = Some(why);
            }
        }
        InLane::Stopping { .. } => {}
    }
}

/// One step of the lane.
pub fn lane_step(lane: &mut Lane, event: LaneEvent) -> Did {
    let mut did = NOTHING;
    match event {
        LaneEvent::Ask { holder, key, allows, within, remembered } => {
            if holder >= HOLDERS {
                return did;
            }
            ask(lane, &mut did, holder, Wait { key, allows, within: if within == 0 { 1 } else { within }, age: 0 }, remembered);
        }
        LaneEvent::Tick { passed } => tick(lane, &mut did, passed),
        LaneEvent::Ended { run } => {
            let job = match lane.lane {
                InLane::Running(job) | InLane::Stopping { job, .. } if lane.run == run => job,
                _ => return did,
            };
            tell(lane, &mut did, job.key, u32::MAX, 0, Told::Done);
            drop_spent(lane, job.key, u32::MAX);
            lane.lane = InLane::Free;
        }
        LaneEvent::Heeded { run } => {
            let (job, why) = match lane.lane {
                InLane::Stopping { job, why, .. } if lane.run == run => (job, why),
                _ => return did,
            };
            did.remember = Some((job.key, job.ran));
            // It may have had all its time while it was stopping for another reason.
            let is_over = job.ran >= job.budget;
            let holders = if is_over { job.wanted } else { 0 };
            tell(lane, &mut did, job.key, job.ran, holders, Told::Unfinished { why: Unfinished::TookTooLong, ran: job.ran });
            drop_spent(lane, job.key, job.ran);
            lane.lane = InLane::Free;
            if why == Why::Person && !is_over && job.wanted != 0 {
                put_first(&mut lane.queue, Job { ran: 0, ways: job.ways.saturating_add(1), ..job });
            }
        }
        LaneEvent::Dropped { holder } => {
            if holder >= HOLDERS {
                return did;
            }
            drop_holder(lane, holder);
        }
    }
    settle(lane, &mut did);
    did
}

/// The next after the person's. The kernel keeps nothing of a job that it left, so it begins again.
fn put_first(queue: &mut [Option<Job>; HOLDERS], job: Job) {
    let mut place = HOLDERS - 1;
    while place > 0 {
        queue[place] = queue[place - 1];
        place -= 1;
    }
    queue[0] = Some(job);
}

fn ask(lane: &mut Lane, did: &mut Did, holder: usize, wait: Wait, remembered: u32) {
    let Wait { key, allows, .. } = wait;
    let refused = if lane.gone {
        Some(Told::Unfinished { why: Unfinished::Gone, ran: 0 })
    } else if remembered >= allows {
        Some(Told::Unfinished { why: Unfinished::Remembered, ran: remembered })
    } else {
        None
    };
    if refused.is_some() {
        drop_holder(lane, holder);
        did.told[holder] = refused;
        return;
    }
    // It wants this now, and nothing else.
    let mut place = 0;
    lane.waits[holder] = None;
    while place < HOLDERS {
        if lane.queue[place].is_some_and(|job| job.key != key) {
            lane.queue[place] = without(lane.queue[place], bit(holder));
        }
        place += 1;
    }
    close_up(&mut lane.queue);
    let joined = |job: Job| Job { wanted: job.wanted | bit(holder), budget: if job.budget < allows { allows } else { job.budget }, ..job };
    let mut has_job = false;
    match &mut lane.lane {
        InLane::Free => {}
        InLane::Running(job) => {
            if job.key == key {
                *job = joined(*job);
                has_job = true;
            } else {
                job.wanted &= !bit(holder);
            }
        }
        InLane::Stopping { job, why, .. } => {
            // One that only makes way for the person goes on afterwards.
            if job.key == key && *why == Why::Person && job.ran < job.budget {
                *job = joined(*job);
                has_job = true;
            } else {
                job.wanted &= !bit(holder);
            }
        }
    }
    let mut place = 0;
    while place < HOLDERS && !has_job {
        match lane.queue[place] {
            Some(job) if job.key == key => {
                lane.queue[place] = Some(joined(job));
                has_job = true;
            }
            Some(_) => {}
            None => {
                lane.queue[place] = Some(Job { key, budget: allows, ran: 0, wanted: bit(holder), ways: 0 });
                has_job = true;
            }
        }
        place += 1;
    }
    lane.waits[holder] = Some(wait);
}

fn tick(lane: &mut Lane, did: &mut Did, passed: u32) {
    let mut leaves = false;
    let mut spent = None;
    match &mut lane.lane {
        InLane::Free => {}
        InLane::Running(job) => {
            job.ran = job.ran.saturating_add(passed);
            spent = Some(*job);
        }
        InLane::Stopping { job, since, .. } => {
            job.ran = job.ran.saturating_add(passed);
            *since = since.saturating_add(passed);
            leaves = *since >= GRACE;
            spent = Some(*job);
        }
    }
    let spent = spent.filter(|job| leaves || job.ran >= job.budget);
    // It is written down now, and not when the kernel stops: the app can be closed in between.
    did.remember = spent.map(|job| (job.key, job.ran));
    if let Some(job) = spent.filter(|_| leaves) {
        lane.left = lane.left.saturating_add(1);
        lane.gone = lane.left > MAXIMUM_LEFT;
        did.leave = true;
        let ran = job.ran;
        tell(lane, did, job.key, ran, job.wanted, Told::Unfinished { why: Unfinished::EngineLeft, ran });
        drop_spent(lane, job.key, ran);
        lane.lane = InLane::Free;
    }
    let running = match lane.lane {
        InLane::Running(job) | InLane::Stopping { job, .. } => Some(job),
        InLane::Free => None,
    };
    let mut holder = 0;
    while holder < HOLDERS {
        if let Some(wait) = &mut lane.waits[holder] {
            wait.age = wait.age.saturating_add(passed);
            let (is_late, key) = (wait.age >= wait.within, wait.key);
            if lane.gone {
                did.told[holder] = Some(Told::Unfinished { why: Unfinished::Gone, ran: 0 });
                lane.waits[holder] = None;
            } else if is_late {
                let why = match running {
                    Some(job) if job.key == key && job.ran >= job.budget => Unfinished::TookTooLong,
                    Some(job) if job.key == key => Unfinished::StillRunning,
                    _ => Unfinished::Waiting,
                };
                did.told[holder] = Some(Told::Unfinished { why, ran: spent_time(lane, key) });
                lane.waits[holder] = None;
            }
        }
        holder += 1;
    }
    if lane.gone {
        lane.queue = [None; HOLDERS];
    }
}

/// How long the job of this key has had the lane.
fn spent_time(lane: &Lane, key: u64) -> u32 {
    match lane.lane {
        InLane::Running(job) | InLane::Stopping { job, .. } if job.key == key => job.ran,
        _ => 0,
    }
}

/// How the lane always is after a step. The proofs begin from any lane that is so.
pub fn lane_fits(lane: &Lane) -> bool {
    let (mut fits, mut taken) = (true, 0u16);
    let all = ((1u32 << HOLDERS) - 1) as u16;
    let person_first = person_waits(lane);
    match lane.lane {
        InLane::Free => fits &= lane.queue[0].is_none(),
        InLane::Running(job) => {
            fits &= job.wanted != 0 && job.ran < job.budget && (job.ways >= MAXIMUM_WAYS || job.wanted & bit(PERSON) != 0 || !person_first);
            taken = job.wanted;
        }
        InLane::Stopping { job, why, since } => {
            fits &= since < GRACE;
            // The reason stays true until it stops.
            fits &= match why {
                Why::Nobody => job.wanted == 0,
                Why::Budget => job.ran >= job.budget,
                Why::Person => true,
            };
            taken = job.wanted;
        }
    }
    fits &= taken & !all == 0 && (!lane.gone || lane.lane == InLane::Free) && (lane.gone == (lane.left > MAXIMUM_LEFT));
    let mut place = 0;
    while place < HOLDERS {
        if let Some(job) = lane.queue[place] {
            fits &= job.wanted != 0 && job.wanted & (taken | !all) == 0 && job.budget > 0 && job.ran == 0;
            taken |= job.wanted;
            fits &= place == 0 || lane.queue[place - 1].is_some();
            // Equal questions have one job. One that is stopping for good may begin again beside itself.
            fits &= match lane.lane {
                InLane::Running(own) => own.key != job.key,
                InLane::Stopping { job: own, why: Why::Person, .. } if own.ran < own.budget => own.key != job.key,
                _ => true,
            };
        }
        place += 1;
    }
    let mut one = 0;
    while one < HOLDERS {
        let mut other = one + 1;
        while other < HOLDERS {
            fits &= match (lane.queue[one], lane.queue[other]) {
                (Some(one), Some(other)) => one.key != other.key,
                _ => true,
            };
            other += 1;
        }
        one += 1;
    }
    let mut holder = 0;
    while holder < HOLDERS {
        if let Some(wait) = lane.waits[holder] {
            fits &= wait.age < wait.within && !lane.gone && has_job(lane, holder, wait);
        }
        holder += 1;
    }
    fits
}

/// Whether somebody who waits has a job that will answer them, which gets at least the time they allow.
fn has_job(lane: &Lane, holder: usize, wait: Wait) -> bool {
    let is_it = |job: Job| job.key == wait.key && job.wanted & bit(holder) != 0 && job.budget >= wait.allows;
    let mut has = match lane.lane {
        InLane::Running(job) | InLane::Stopping { job, .. } => is_it(job),
        InLane::Free => false,
    };
    let mut place = 0;
    while place < HOLDERS {
        has |= lane.queue[place].is_some_and(is_it);
        place += 1;
    }
    has
}

//! The one function that the owner of the scene runs for every ask about it.
//!
//! It puts the rules of the other files together in one fixed order. First it says whether the ask is granted: its form,
//! the table of rights as it is now, whether the work in the view has ended, the person's hand, and then the values it
//! was worked out from. Then it works out what is recorded. The owner writes that record to disk, and only then takes the
//! new state and gives the answer. When the record cannot be written, the owner keeps the state it had.

use super::commit::*;
use super::drafts::*;
use super::history::*;
use super::list::List;
use super::rights::*;
use super::types::*;
use super::views::*;

/// Everything the owner keeps of a scene, but for the events themselves.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct State<K, V> {
    /// In the order they were started, the main view first.
    pub views: List<Shown<K>>,
    /// The view on the person's screen.
    pub front: View,
    pub rights: Rights,
    pub draft: Option<Draft<K, V>>,
}

impl<K, V> Default for State<K, V> {
    fn default() -> State<K, V> {
        let mut views = List::new();
        views.push(Shown::main());
        State { views, front: View::MAIN, rights: Rights::default(), draft: None }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Ask<K, V> {
    /// A change, by an agent or by the person's own hand. `base` is a version the author knows, and the answer names what
    /// was touched since. `listed` is there when it was worked out from the list of the items as well: the registers that
    /// were set then and put an item in it.
    Propose { view: View, base: Version, reads: List<Entry<K, V>>, listed: Option<List<K>>, writes: List<Entry<K, V>> },
    /// The person's press. The app names `at` when it presses for them: the press is then for that version alone.
    Undo { view: View, at: Option<Version> },
    Redo { view: View, at: Option<Version> },
    /// Back to version `to`. An agent names in `base` the version of which it has seen everything.
    Restore { view: View, to: Version, base: Version },
    /// Starts an alternative from a version of a view, or from its newest one.
    Fork { view: View, at: Option<Version> },
    Close { view: View },
    /// Takes an alternative in. Only the person can take it in regardless of conflicts. `met` has the registers whose value was
    /// worked out from both sides ([`adoption`]).
    Adopt { source: View, regardless: bool, met: List<Entry<K, V>> },
    /// Puts a view on the person's screen.
    Show { view: View },
    /// The person's hand comes down on registers of the view that the screen showed them, which is the one in front.
    Hold { view: View, registers: List<K> },
    /// The hand gives one of them another value.
    Move { view: View, register: K, value: Option<V> },
    /// The hand lifts.
    Lift { view: View },
    /// For whatever starts and stops agents.
    Allow(Row),
    End(Actor),
}

/// Names that nobody has used, drawn by the app for this ask.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fresh {
    /// For a draft that is recorded before the ask itself.
    pub draft: Step,
    pub step: Step,
    pub view: View,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Answer<K> {
    /// An event was made. For a taking in the device chose the view.
    Landed { view: View, version: Version, written: List<K> },
    /// Granted, and there was nothing to write.
    Unchanged { view: View, version: Version },
    Started { view: View },
    Ended { view: View },
    Refused(Refusal<K>),
    /// What has no answer of its own was done: a hand, a turn of the screen, a line in the table.
    Done,
}

/// What one ask adds to the log, whole or not at all. Empty when it changed nothing that is kept.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Record<K, V> {
    pub events: List<(Address, Event<K, V>)>,
    pub started: Option<Started>,
    pub ended: Option<(View, End)>,
}

/// A view that was started: its name, the view it was started in, who started it, and the version it started from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Started {
    pub name: View,
    pub from: View,
    pub by: Who,
    pub start: Version,
}

impl<K, V> Record<K, V> {
    pub fn is_empty(&self) -> bool {
        self.events.is_empty() && self.started.is_none() && self.ended.is_none()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome<K, V> {
    pub state: State<K, V>,
    pub answer: Answer<K>,
    /// The registers touched in the view between the version the ask named and this ask.
    pub touched: List<K>,
    pub record: Record<K, V>,
}

/// The state while a step is worked out, with the events it has made in front of those the device holds.
struct Working<'a, K, V, P, N> {
    past: &'a P,
    /// An event's address.
    name: &'a N,
    state: State<K, V>,
    record: Record<K, V>,
}

fn find<K, V>(events: &List<(Address, Event<K, V>)>, event: Address) -> Option<&Event<K, V>> {
    events.iter().find(|(address, _)| *address == event).map(|(_, event)| event)
}

impl<K, V> Event<K, V> {
    pub fn head(&self) -> Head {
        let change = matches!(self.body, Body::Change { .. });
        Head { follows: self.follows, depth: self.depth, view: self.view, origin: self.origin, change }
    }

    fn writes(&self) -> Option<&List<Entry<K, V>>> {
        match &self.body {
            Body::Change { writes, .. } => Some(writes),
            Body::Mark(_) => None,
        }
    }
}

impl<K: Thing, V: Clone, P: Past<K, V>, N> Past<K, V> for Working<'_, K, V, P, N> {
    fn head(&self, event: Address) -> Head {
        find(&self.record.events, event).map_or_else(|| self.past.head(event), Event::head)
    }

    fn written(&self, event: Address, place: usize) -> Option<K> {
        match find(&self.record.events, event) {
            Some(event) => event.writes()?.get(place).map(|(register, _)| register.clone()),
            None => self.past.written(event, place),
        }
    }

    fn given(&self, event: Address, register: &K) -> Option<V> {
        match find(&self.record.events, event) {
            Some(event) => event.writes()?.iter().find(|(written, _)| written == register)?.1.clone(),
            None => self.past.given(event, register),
        }
    }

    fn behind(&self, event: Address, place: usize) -> Option<K> {
        match find(&self.record.events, event).map(|event| &event.body) {
            Some(Body::Change { reads, .. }) => reads.get(place).cloned(),
            Some(Body::Mark(_)) => None,
            None => self.past.behind(event, place),
        }
    }

    fn marked(&self, event: Address, place: usize) -> Option<(Address, u32)> {
        match find(&self.record.events, event).map(|event| &event.body) {
            Some(Body::Mark(marks)) => marks.get(place).copied(),
            Some(Body::Change { .. }) => None,
            None => self.past.marked(event, place),
        }
    }

    fn writer(&self, at: Version, register: &K) -> Version {
        let mut here = at;
        while let Some(event) = here.and_then(|address| find(&self.record.events, address)) {
            if event.writes().is_some_and(|writes| writes.iter().any(|(written, _)| written == register)) {
                return here;
            }
            here = event.follows;
        }
        self.past.writer(here, register)
    }

    fn undone(&self, at: Version, change: Address) -> u32 {
        let mut here = at;
        while let Some(event) = here.and_then(|address| find(&self.record.events, address)) {
            if let Body::Mark(marks) = &event.body {
                if let Some((_, times)) = marks.iter().find(|(marked, _)| *marked == change) {
                    return *times;
                }
            }
            here = event.follows;
        }
        self.past.undone(here, change)
    }
}

impl<K, V, P, N> Working<'_, K, V, P, N>
where
    K: Thing,
    V: Clone + PartialEq,
    P: Past<K, V>,
    N: Fn(&Event<K, V>) -> Address,
{
    fn shown(&self, view: View) -> Option<&Shown<K>> {
        find_view(&self.state.views, view)
    }

    fn newest(&self, view: View) -> Version {
        self.shown(view).and_then(|shown| shown.newest)
    }

    /// Makes one event on top of a view, and gives the view's new version.
    fn land(&mut self, view: View, who: Who, fresh: Step, body: Body<K, V>) -> Version {
        let follows = self.newest(view);
        let newest = follows.map(|event| self.head(event));
        let step = match body {
            Body::Change { .. } => step_for(newest, who.request, fresh),
            Body::Mark(_) => fresh,
        };
        let origin = Origin { actor: who.actor, request: who.request, task: who.task, step };
        let event = Event { follows, depth: newest.map_or(0, |head| head.depth) + 1, view, origin, body };
        let address = (self.name)(&event);
        self.record.events.push((address, event));
        let mut winners = self.shown(view).map_or_else(List::new, |shown| shown.winners.clone());
        apply(self, &mut winners, address);
        if let Some(shown) = self.state.views.iter_mut().find(|shown| shown.name == view) {
            shown.newest = Some(address);
            shown.winners = winners;
        }
        Some(address)
    }

    /// The hand's change becomes an event, if it changed anything.
    fn record_draft(&mut self, fresh: Step) {
        let Some(draft) = self.state.draft.take() else { return };
        let writes = drafted(&draft);
        if !writes.is_empty() {
            let mut reads = List::new();
            draft.before.iter().for_each(|(register, _)| reads.push(register.clone()));
            let who = Who { actor: Actor::PERSON, request: draft.request, task: None };
            self.land(draft.view, who, fresh, Body::Change { writes, reads });
        }
    }

    fn change(&mut self, view: View, who: Who, fresh: Step, plan: Plan<K, V>) -> Answer<K> {
        if plan.writes.is_empty() {
            return Answer::Unchanged { view, version: self.newest(view) };
        }
        let mut written = List::new();
        plan.writes.iter().for_each(|(register, _)| written.push(register.clone()));
        let version = self.land(view, who, fresh, Body::Change { writes: plan.writes, reads: plan.reads });
        Answer::Landed { view, version, written }
    }

    fn end(&mut self, view: View, end: End) {
        if let Some(shown) = self.state.views.iter_mut().find(|shown| shown.name == view) {
            shown.end = Some(end);
        }
        self.record.ended = Some((view, end));
    }

    /// All that the hand is on in a view, for an ask that concerns the whole view.
    fn hand_in(&self, view: View) -> Option<(View, List<K>)> {
        let draft = self.state.draft.as_ref().filter(|draft| draft.view == view)?;
        let mut registers = List::new();
        draft.before.iter().for_each(|(register, _)| registers.push(register.clone()));
        Some((view, registers))
    }

    fn hand_on(&self, view: View, touched: &List<K>) -> Option<(View, List<K>)> {
        let held = under_hand(self.state.draft.as_ref(), view, touched);
        if held.is_empty() { None } else { Some((view, held)) }
    }

    fn propose(
        &mut self,
        who: Who,
        fresh: Fresh,
        view: View,
        reads: List<Entry<K, V>>,
        listed: Option<List<K>>,
        writes: List<Entry<K, V>>,
        known: bool,
    ) -> Answer<K> {
        let formed = known && well_formed(&reads, &writes);
        let mut read = List::new();
        reads.iter().for_each(|(register, _)| include(&mut read, register.clone()));
        if listed.is_some() {
            include(&mut read, K::list());
        }
        let held = if who.actor == Actor::PERSON { None } else { self.hand_on(view, &read) };
        if let Some(refused) = self.gate(who, Right::Write, view, formed, held) {
            return Answer::Refused(refused);
        }
        self.make_way(who, fresh);
        let stale = match self.shown(view) {
            Some(shown) => stale_reads(self, &shown.winners, &reads, listed.as_ref()),
            None => List::new(),
        };
        if !stale.is_empty() {
            return Answer::Refused(Refusal::OutOfDate(stale));
        }
        // A value that is there already is no change, and a press of Undo must never seem to do nothing.
        let mut new = List::new();
        writes.iter().filter(|write| !reads.iter().any(|read| read == *write)).for_each(|write| new.push(write.clone()));
        self.change(view, who, fresh.step, Plan { writes: new, reads: read })
    }

    /// Everything that comes before the values: form, rights, whether the work there has ended, and the hand.
    fn gate(&self, who: Who, right: Right, view: View, formed: bool, held: Option<(View, List<K>)>) -> Option<Refusal<K>> {
        let ended = self.shown(view).is_some_and(|shown| shown.end.is_some());
        refusal(formed, may(&self.state.rights, who.actor, right, view), ended, held, None)
    }

    /// Whatever else the person does records the draft first.
    fn make_way(&mut self, who: Who, fresh: Fresh) {
        if who.actor == Actor::PERSON {
            self.record_draft(fresh.draft);
        }
    }

    fn press(&mut self, who: Who, fresh: Fresh, view: View, at: Option<Version>, redo: bool) -> Answer<K> {
        // The buttons are the person's alone.
        let allowed = who.actor == Actor::PERSON;
        let ended = self.shown(view).is_some_and(|shown| shown.end.is_some());
        if let Some(refused) = refusal(self.shown(view).is_some(), allowed, ended, None, None) {
            return Answer::Refused(refused);
        }
        self.make_way(who, fresh);
        let newest = self.newest(view);
        if at.is_some_and(|at| at != newest) {
            return Answer::Refused(Refusal::OutOfDate(List::new()));
        }
        let marks = if redo { redo_plan(self, newest) } else { undo_plan(self, newest) };
        if marks.is_empty() {
            return Answer::Unchanged { view, version: newest };
        }
        let mut changes = List::new();
        marks.iter().for_each(|(change, _)| changes.push(*change));
        let written = written_by(self, &changes);
        let version = self.land(view, who, fresh.step, Body::Mark(marks));
        Answer::Landed { view, version, written }
    }

    fn restore(&mut self, who: Who, fresh: Fresh, view: View, to: Version, touched: &List<K>, moved: bool, known: bool) -> Answer<K> {
        let formed = known && touched_since::<K, V>(self, self.newest(view), to).is_some();
        let person = who.actor == Actor::PERSON;
        let held = if person { None } else { self.hand_in(view) };
        if let Some(refused) = self.gate(who, Right::Write, view, formed, held) {
            return Answer::Refused(refused);
        }
        if moved && !person {
            return Answer::Refused(Refusal::OutOfDate(touched.clone()));
        }
        self.make_way(who, fresh);
        let newest = self.newest(view);
        let since = touched_since(self, newest, to).unwrap_or_else(List::new);
        let plan = match self.shown(view) {
            Some(shown) => restore_plan(self, &shown.winners, &since, to),
            None => return Answer::Refused(Refusal::Malformed),
        };
        self.change(view, who, fresh.step, plan)
    }

    fn fork(&mut self, who: Who, fresh: Fresh, view: View, at: Option<Version>) -> Answer<K> {
        let formed = self.shown(view).is_some_and(|shown| {
            at.is_none_or(|at| touched_since::<K, V>(self, shown.newest, at).is_some())
        }) && self.shown(fresh.view).is_none();
        // An alternative can start from a view whose work has ended, and from under a hand: it starts from what is recorded.
        let allowed = may(&self.state.rights, who.actor, Right::Fork, view);
        if let Some(refused) = refusal(formed, allowed, false, None, None) {
            return Answer::Refused(refused);
        }
        self.make_way(who, fresh);
        let Some(shown) = self.shown(view) else { return Answer::Refused(Refusal::Malformed) };
        let (newest, mut winners) = (shown.newest, shown.winners.clone());
        let start = at.unwrap_or(newest);
        if start != newest {
            for entry in winners.iter_mut() {
                entry.1 = winner(self, start, &entry.0);
            }
        }
        self.state.views.push(Shown { name: fresh.view, from: view, by: who, start, newest: start, winners, end: None });
        self.record.started = Some(Started { name: fresh.view, from: view, by: who, start });
        if who.actor != Actor::PERSON {
            for right in [Right::Write, Right::Close] {
                let row = Row { actor: who.actor, right, view: Some(fresh.view), gives: true };
                self.state.rights = set_right(&self.state.rights, row);
            }
        }
        Answer::Started { view: fresh.view }
    }

    fn close(&mut self, who: Who, fresh: Fresh, view: View) -> Answer<K> {
        let formed = self.shown(view).is_some() && view != View::MAIN;
        let allowed = may(&self.state.rights, who.actor, Right::Close, view);
        let held = if who.actor == Actor::PERSON { None } else { self.hand_in(view) };
        if let Some(refused) = refusal(formed, allowed, false, held, None) {
            return Answer::Refused(refused);
        }
        self.make_way(who, fresh);
        if self.shown(view).is_some_and(|shown| shown.end.is_none()) {
            self.end(view, End::GivenUp);
        }
        Answer::Ended { view }
    }

    fn adopt(&mut self, who: Who, fresh: Fresh, source: View, regardless: bool, met: &List<Entry<K, V>>) -> Answer<K> {
        let person = who.actor == Actor::PERSON;
        let formed = self.shown(source).is_some() && source != View::MAIN;
        let target = target_of(&self.state.views, source);
        let allowed = may(&self.state.rights, who.actor, Right::Write, target)
            && may(&self.state.rights, who.actor, Right::Close, source);
        if let Some(refused) = refusal(formed, allowed, false, if person { None } else { self.hand_in(source) }, None) {
            return Answer::Refused(refused);
        }
        self.make_way(who, fresh);
        let (Some(theirs), Some(ours)) = (self.shown(source), self.shown(target)) else {
            return Answer::Refused(Refusal::Malformed);
        };
        let start = theirs.start;
        let touched = touched_since(self, theirs.newest, start).unwrap_or_else(List::new);
        let reads = read_since(self, theirs.newest, start);
        let taken = adoption(self, &touched, met, reads, start, &theirs.winners, &ours.winners);
        if let Some((view, registers)) = self.hand_on(target, &taken.depends) {
            return Answer::Refused(Refusal::Held { view, registers });
        }
        if !(person && regardless) {
            let conflicts = conflicts(self, &taken.depends, met, start, &theirs.winners, &ours.winners);
            if !conflicts.is_empty() {
                return Answer::Refused(Refusal::Conflict(conflicts));
            }
        }
        let answer = self.change(target, who, fresh.step, taken.plan);
        self.end(source, End::TakenInto(target));
        // Whoever took it in, the person goes on where the work goes on.
        if self.state.front == source {
            self.state.front = target;
        }
        answer
    }

    /// What is against an ask of the person's hand: it is theirs alone, and it lies where the work goes on.
    fn hand_gate(&self, who: Who, view: View, formed: bool) -> Option<Refusal<K>> {
        let shown = self.shown(view);
        // The work may have ended while the touch was on its way. That is told before what else the hand names.
        let ended = shown.is_some_and(|shown| shown.end.is_some());
        refusal(shown.is_some() && (formed || ended), who.actor == Actor::PERSON, ended, None, None)
    }

    fn hold(&mut self, who: Who, view: View, registers: List<K>) -> Answer<K> {
        // The app shows the values under a hand in the view in front, and only there.
        let formed = !registers.is_empty() && self.state.draft.is_none() && view == self.state.front;
        if let Some(refused) = self.hand_gate(who, view, formed) {
            return Answer::Refused(refused);
        }
        let mut before = List::new();
        if let Some(shown) = self.shown(view) {
            for register in registers.iter() {
                if !before.iter().any(|(there, _)| there == register) {
                    before.push((register.clone(), value_of(self, winning(&shown.winners, register), register)));
                }
            }
        }
        self.state.draft = Some(Draft { view, base: self.newest(view), request: who.request, now: before.clone(), before });
        Answer::Done
    }

    fn move_hand(&mut self, who: Who, view: View, register: K, value: Option<V>) -> Answer<K> {
        let draft = self.state.draft.as_ref().filter(|draft| draft.view == view);
        let held = draft.is_some_and(|draft| draft.now.iter().any(|(there, _)| *there == register));
        if let Some(refused) = self.hand_gate(who, view, held) {
            return Answer::Refused(refused);
        }
        if let Some(draft) = self.state.draft.as_mut() {
            if let Some(entry) = draft.now.iter_mut().find(|(there, _)| *there == register) {
                entry.1 = value;
            }
        }
        Answer::Done
    }

    /// A hand that is down in no view lifts as well: another ask of the person may have recorded what it did already.
    fn lift(&mut self, who: Who, fresh: Fresh, view: View) -> Answer<K> {
        let elsewhere = self.state.draft.as_ref().is_some_and(|draft| draft.view != view);
        if let Some(refused) = self.hand_gate(who, view, !elsewhere) {
            return Answer::Refused(refused);
        }
        self.make_way(who, fresh);
        Answer::Done
    }
}

/// One ask, answered. `name` gives an event its address.
pub fn step<K, V, P, N>(state: &State<K, V>, who: Who, ask: Ask<K, V>, fresh: Fresh, past: &P, name: &N) -> Outcome<K, V>
where
    K: Thing,
    V: Clone + PartialEq,
    P: Past<K, V>,
    N: Fn(&Event<K, V>) -> Address,
{
    let record = Record { events: List::new(), started: None, ended: None };
    let mut working = Working { past, name, state: state.clone(), record };
    // What was touched since the version that the ask names. An ask that names one its view never had is malformed.
    let base = match &ask {
        Ask::Propose { view, base, .. } | Ask::Restore { view, base, .. } => {
            working.shown(*view).and_then(|shown| touched_since(&working, shown.newest, *base).map(|touched| (touched, shown.newest != *base)))
        }
        _ => None,
    };
    let known = base.is_some();
    let (touched, moved) = base.unwrap_or_else(|| (List::new(), false));
    let answer = match ask {
        Ask::Propose { view, reads, listed, writes, .. } => {
            working.propose(who, fresh, view, reads, listed, writes, known)
        }
        Ask::Undo { view, at } => working.press(who, fresh, view, at, false),
        Ask::Redo { view, at } => working.press(who, fresh, view, at, true),
        Ask::Restore { view, to, .. } => working.restore(who, fresh, view, to, &touched, moved, known),
        Ask::Fork { view, at } => working.fork(who, fresh, view, at),
        Ask::Close { view } => working.close(who, fresh, view),
        Ask::Adopt { source, regardless, met } => working.adopt(who, fresh, source, regardless, &met),
        Ask::Show { view } => {
            if who.actor == Actor::PERSON && working.shown(view).is_some() {
                working.record_draft(fresh.draft);
                working.state.front = view;
                Answer::Done
            } else {
                Answer::Refused(Refusal::Malformed)
            }
        }
        Ask::Hold { view, registers } => working.hold(who, view, registers),
        Ask::Move { view, register, value } => working.move_hand(who, view, register, value),
        Ask::Lift { view } => working.lift(who, fresh, view),
        Ask::Allow(row) => {
            working.state.rights = set_right(&working.state.rights, row);
            Answer::Done
        }
        Ask::End(actor) => {
            working.state.rights = end_actor(&working.state.rights, actor);
            Answer::Done
        }
    };
    Outcome { state: working.state, answer, touched, record: working.record }
}

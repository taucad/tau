//! Whether an ask is granted, and what taking an alternative in writes.

use super::history::*;
use super::list::List;
use super::types::*;

/// Why an ask was refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal<K> {
    /// It could never be right, whoever made it.
    Malformed,
    NotAllowed,
    /// The work in that view has ended.
    Closed,
    /// The person's hand is on these registers of this view. Ask again as before when it lifts.
    Held { view: View, registers: List<K> },
    /// These registers read differently now, or were touched since the version the ask names.
    OutOfDate(List<K>),
    /// The view it would go into has values of its own for these.
    Conflict(List<K>),
}

/// The one order in which every ask is answered. What neither the hand nor any value has a part in comes first, so nobody
/// waits for a hand only to hear one of those.
pub fn refusal<K>(
    formed: bool,
    allowed: bool,
    closed: bool,
    held: Option<(View, List<K>)>,
    values: Option<Refusal<K>>,
) -> Option<Refusal<K>> {
    if !formed {
        Some(Refusal::Malformed)
    } else if !allowed {
        Some(Refusal::NotAllowed)
    } else if closed {
        Some(Refusal::Closed)
    } else if let Some((view, registers)) = held {
        Some(Refusal::Held { view, registers })
    } else {
        values
    }
}

/// A proposal writes something, no register twice, and none without saying what its author saw there. The list of the items
/// is no register: nobody writes it, and what an author saw of it is said apart.
pub fn well_formed<K: Thing, V>(reads: &List<Entry<K, V>>, writes: &List<Entry<K, V>>) -> bool {
    let once = |register: &K| writes.iter().filter(|(written, _)| written == register).count() == 1;
    let seen = |register: &K| reads.iter().any(|(read, _)| read == register);
    let list = K::list();
    !seen(&list) && !writes.is_empty() && writes.iter().all(|(register, _)| once(register) && seen(register))
}

/// Of what an ask read, the registers that read differently now. When it read the list of the items, `listed` has the
/// registers that were set then and that put an item in it.
pub fn stale_reads<K: Thing, V: PartialEq>(
    past: &impl Past<K, V>,
    winners: &Winners<K>,
    reads: &List<Entry<K, V>>,
    listed: Option<&List<K>>,
) -> List<K> {
    let mut stale = List::new();
    for (register, seen) in reads.iter() {
        if value_of(past, winning(winners, register), register) != *seen {
            include(&mut stale, register.clone());
        }
    }
    if let Some(listed) = listed {
        // An item that was there then and came to be known by no change is not there now.
        for register in listed.iter() {
            if value_of(past, winning(winners, register), register).is_none() {
                include(&mut stale, register.clone());
            }
        }
        for (register, winner) in winners.iter() {
            let there = listed.iter().any(|listed| listed == register);
            if register.lists() && !there && value_of(past, *winner, register).is_some() {
                include(&mut stale, register.clone());
            }
        }
    }
    stale
}

/// What taking an alternative in comes to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Adoption<K, V> {
    /// The registers the alternative changed and the view does not read the same already, and what the alternative's
    /// values were worked out from, which the one event keeps.
    pub plan: Plan<K, V>,
    /// What the alternative changed or was worked out from.
    pub depends: List<K>,
}

/// The registers that the events after `start` were worked out from.
pub fn read_since<K: PartialEq, V>(past: &impl Past<K, V>, at: Version, start: Version) -> List<K> {
    let mut reads = List::new();
    let mut here = at;
    while here != start {
        let Some(event) = here else { break };
        include_behind(past, here, &mut reads);
        here = past.head(event).follows;
    }
    reads
}

/// Works out what taking an alternative in writes. `touched` are the registers touched in it since it started, `reads`
/// what its events were worked out from, `theirs` its winners and `ours` those of the view it goes into.
///
/// `met` has registers whose value follows from both sides together, each once: the copies of parts and their lock file
/// (docs/decisions/warehouse.md, D733). They get that value, whatever either side has.
pub fn adoption<K: Clone + PartialEq, V: Clone + PartialEq>(
    past: &impl Past<K, V>,
    touched: &List<K>,
    met: &List<Entry<K, V>>,
    reads: List<K>,
    start: Version,
    theirs: &Winners<K>,
    ours: &Winners<K>,
) -> Adoption<K, V> {
    let mut plan = Plan { writes: List::new(), reads };
    let mut depends = List::new();
    for register in touched.iter() {
        if is_met(met, register) {
            continue;
        }
        let winner = winning(theirs, register);
        let value = value_of(past, winner, register);
        if value == read(past, start, register) {
            continue;
        }
        depends.push(register.clone());
        // Undo or Redo can have brought a value back here that an older change worked out.
        include_behind(past, winner, &mut plan.reads);
        if value != value_of(past, winning(ours, register), register) {
            plan.writes.push((register.clone(), value));
        }
    }
    for (register, value) in met.iter() {
        if *value != value_of(past, winning(ours, register), register) {
            depends.push(register.clone());
            plan.writes.push((register.clone(), value.clone()));
        }
    }
    for register in plan.reads.iter() {
        include(&mut depends, register.clone());
    }
    Adoption { plan, depends }
}

fn is_met<K: PartialEq, V>(met: &List<Entry<K, V>>, register: &K) -> bool {
    met.iter().any(|(settled, _)| settled == register)
}

/// Of what an alternative depends on, the registers for which the view it goes into now has neither the value the
/// alternative started from nor the alternative's own. Care refuses a taking in while there is one. For the list of the
/// items they are the registers in which it differs from the one that the alternative started from. What `met` settles is in
/// no conflict: whoever worked it out has asked the person already.
pub fn conflicts<K: Thing, V: PartialEq>(
    past: &impl Past<K, V>,
    depends: &List<K>,
    met: &List<Entry<K, V>>,
    start: Version,
    theirs: &Winners<K>,
    ours: &Winners<K>,
) -> List<K> {
    let mut conflicts = List::new();
    let list = K::list();
    for register in depends.iter() {
        if *register == list || is_met(met, register) {
            continue;
        }
        let now = value_of(past, winning(ours, register), register);
        if now != read(past, start, register) && now != value_of(past, winning(theirs, register), register) {
            include(&mut conflicts, register.clone());
        }
    }
    if depends.iter().any(|register| *register == list) {
        let (mut moved, mut is_theirs) = (List::new(), true);
        for (register, _) in ours.iter().chain(theirs.iter()) {
            if register.lists() {
                let now = value_of(past, winning(ours, register), register).is_some();
                is_theirs &= now == value_of(past, winning(theirs, register), register).is_some();
                if now != read(past, start, register).is_some() {
                    include(&mut moved, register.clone());
                }
            }
        }
        if !is_theirs {
            moved.iter().for_each(|register| include(&mut conflicts, register.clone()));
        }
    }
    conflicts
}

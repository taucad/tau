use super::line::*;
use crate::protocol::scene::*;

fn has(list: &List<K>, register: usize) -> bool {
    list.iter().any(|there| *there == register as K)
}

fn given(entries: &List<Entry<K, V>>, register: usize) -> Option<Option<V>> {
    entries.iter().find(|(there, _)| *there == register as K).map(|(_, value)| *value)
}

fn any_entries(most: usize) -> List<Entry<K, V>> {
    let mut entries = List::new();
    for _ in 0..most {
        if kani::any() {
            entries.push((crate::any_below(REGISTERS) as K, kani::any()));
        }
    }
    entries
}

fn any_registers() -> List<K> {
    let mut registers = List::new();
    for register in 0..REGISTERS {
        if kani::any() {
            registers.push(register as K);
        }
    }
    registers
}

/// An ask is refused for the first reason there is, in one order, and granted when there is none (H29, H30, H43).
#[kani::proof]
fn an_ask_is_refused_for_the_first_reason() {
    let (formed, allowed, closed): (bool, bool, bool) = (kani::any(), kani::any(), kani::any());
    let view = View(kani::any());
    let held: bool = kani::any();
    let stale: bool = kani::any();
    let answer = refusal::<K>(
        formed,
        allowed,
        closed,
        if held { Some((view, List::new())) } else { None },
        if stale { Some(Refusal::OutOfDate(List::new())) } else { None },
    );
    match answer {
        Some(Refusal::Malformed) => assert!(!formed),
        Some(Refusal::NotAllowed) => assert!(formed && !allowed),
        Some(Refusal::Closed) => assert!(formed && allowed && closed),
        Some(Refusal::Held { view: named, .. }) => assert!(formed && allowed && !closed && held && named == view),
        Some(Refusal::OutOfDate(_)) => assert!(formed && allowed && !closed && !held && stale),
        Some(Refusal::Conflict(_)) => unreachable!(),
        None => assert!(formed && allowed && !closed && !held && !stale),
    }
}

/// A proposal is well formed exactly when it writes something, no register twice, and says of each register it writes
/// what its author saw (H42).
#[kani::proof]
#[kani::unwind(5)]
fn a_proposal_says_what_it_overwrites() {
    let (reads, writes) = (any_entries(3), any_entries(3));
    let mut formed = !writes.is_empty();
    for register in 0..REGISTERS {
        let times = writes.iter().filter(|(there, _)| *there == register as K).count();
        formed &= times == 0 || (times == 1 && given(&reads, register).is_some());
    }
    let mut listing = reads.clone();
    listing.push((LIST, None));
    // What was seen of the list is said apart, and nobody writes it.
    assert!(!well_formed(&listing, &writes));
    assert!(well_formed(&reads, &writes) == formed);
}

/// What an ask read is out of date exactly in the registers that read differently now (H28).
#[kani::proof]
#[kani::unwind(5)]
fn only_what_reads_differently_is_out_of_date() {
    let line = Line::any(3);
    let reads = any_entries(3);
    let stale = stale_reads(&line, &line.winners(line.count), &reads, None);
    let register = crate::any_below(REGISTERS);
    let differs = reads.iter().any(|(there, seen)| *there == register as K && *seen != line.read(line.count, register));
    assert!(has(&stale, register) == differs);
}

/// An ask that read the list of the items is out of date also in each register that puts an item in it and did not then,
/// or did then and does not now (H28 for the list).
#[kani::proof]
#[kani::unwind(5)]
fn an_ask_that_read_the_list_is_out_of_date_when_it_differs() {
    let line = Line::any(3);
    let mut listed = List::new();
    if kani::any() {
        listed.push(1);
    }
    let was = !listed.is_empty();
    let stale = stale_reads(&line, &line.winners(line.count), &List::new(), Some(&listed));
    let register = crate::any_below(REGISTERS);
    assert!(has(&stale, register) == (register == 1 && was != line.read(line.count, 1).is_some()));
}

/// An alternative on a line of its own, and any values at all in the view it goes into.
struct Beside {
    line: Line,
    ours: [Option<V>; REGISTERS],
}

const OURS: Address = Address(8, 0);

impl Beside {
    fn any() -> Beside {
        Beside { line: Line::any(3), ours: kani::any() }
    }

    fn winners(&self) -> Winners<K> {
        let mut winners = Winners::new();
        for register in 0..REGISTERS {
            winners.push((register as K, if self.ours[register].is_some() || kani::any() { Some(OURS) } else { None }));
        }
        winners
    }
}

impl Past<K, V> for Beside {
    fn head(&self, event: Address) -> Head {
        self.line.head(event)
    }
    fn written(&self, event: Address, at: usize) -> Option<K> {
        self.line.written(event, at)
    }
    fn given(&self, event: Address, register: &K) -> Option<V> {
        if event == OURS { self.ours[*register as usize] } else { self.line.given(event, register) }
    }
    fn behind(&self, event: Address, at: usize) -> Option<K> {
        self.line.behind(event, at)
    }
    fn marked(&self, event: Address, at: usize) -> Option<(Address, u32)> {
        self.line.marked(event, at)
    }
    fn writer(&self, at: Version, register: &K) -> Version {
        self.line.writer(at, register)
    }
    fn undone(&self, at: Version, change: Address) -> u32 {
        Past::undone(&self.line, at, change)
    }
}

/// Values that both sides came to together, for up to two registers.
fn any_met() -> List<Entry<K, V>> {
    let mut met = List::new();
    for register in 0..REGISTERS {
        if kani::any() {
            met.push((register as K, kani::any()));
        }
    }
    met
}

/// Taking an alternative in writes exactly what it changed and the view does not hold already, keeps what its values were
/// worked out from (H26, H31, H44). What was settled from both sides gets that value, whatever either has.
#[kani::proof]
#[kani::unwind(5)]
fn taking_in_writes_what_was_changed() {
    let beside = Beside::any();
    let line = &beside.line;
    let start = crate::any_below(4);
    kani::assume(start <= line.count);
    let mut touched = List::new();
    for register in 0..REGISTERS {
        if kani::any() {
            touched.push(register as K);
        } else {
            kani::assume(line.read(line.count, register) == line.read(start, register));
        }
    }
    let reads = any_registers();
    let met = any_met();
    let taken = adoption(&beside, &touched, &met, reads.clone(), version(start), &line.winners(line.count), &beside.winners());

    let changed = |register: usize| line.read(line.count, register) != line.read(start, register);
    let behind = |register: usize| {
        has(&reads, register)
            || (0..REGISTERS).any(|other| {
                changed(other) && given(&met, other).is_none() && line.winner(line.count, other).is_some_and(|change| line.reads[change][register])
            })
    };
    let register = crate::any_below(REGISTERS);
    let (theirs, now) = (line.read(line.count, register), beside.ours[register]);
    let (changes, wanted) = match given(&met, register) {
        Some(settled) => (settled != now, settled),
        None => (changed(register), theirs),
    };
    assert!(given(&taken.plan.writes, register) == if changes && now != wanted { Some(wanted) } else { None });
    assert!(has(&taken.plan.reads, register) == behind(register));
    assert!(has(&taken.depends, register) == (changes || behind(register)));
}

/// Care finds a conflict exactly where the view has neither the value the alternative started from nor the alternative's
/// own (H27), and never over what was settled from both sides.
#[kani::proof]
#[kani::unwind(5)]
fn care_finds_every_conflict_and_no_other() {
    let beside = Beside::any();
    let line = &beside.line;
    let start = crate::any_below(4);
    kani::assume(start <= line.count);
    let mut depends = any_registers();
    let read_list: bool = kani::any();
    if read_list {
        depends.push(LIST);
    }
    let met = any_met();
    let found = conflicts(&beside, &depends, &met, version(start), &line.winners(line.count), &beside.winners());
    let register = crate::any_below(REGISTERS);
    let now = beside.ours[register];
    let conflict = now != line.read(start, register) && now != line.read(line.count, register);
    // The one register that puts an item in the list.
    let (then, own, there) = (line.read(start, 1), line.read(line.count, 1), beside.ours[1]);
    let other_list = there.is_some() != then.is_some() && there.is_some() != own.is_some();
    let listed = read_list && register == 1 && other_list;
    assert!(has(&found, register) == ((has(&depends, register) && given(&met, register).is_none() && conflict) || listed));
}

/// What an alternative's own events were worked out from is all of it told.
#[kani::proof]
#[kani::unwind(5)]
fn what_the_events_of_an_alternative_read_is_told() {
    let line = Line::any(N);
    let start = crate::any_below(N + 1);
    kani::assume(start <= line.count);
    let reads = read_since(&line, version(line.count), version(start));
    let register = crate::any_below(REGISTERS);
    assert!(has(&reads, register) == (start..line.count).any(|event| line.reads[event][register]));
}

/// The hand holds exactly the registers it is on, in the view it is in. What it recorded is what it changed.
#[kani::proof]
#[kani::unwind(5)]
fn the_hand_holds_what_it_is_on_and_records_what_it_changed() {
    let mut draft = Draft { view: View(kani::any()), base: None, request: Request(1), before: List::new(), now: List::new() };
    let (on, before, now): ([bool; REGISTERS], [Option<V>; REGISTERS], [Option<V>; REGISTERS]) =
        ([kani::any(), kani::any()], kani::any(), kani::any());
    for register in 0..REGISTERS {
        if on[register] {
            draft.before.push((register as K, before[register]));
            draft.now.push((register as K, now[register]));
        }
    }
    let (view, mut touched, register) = (View(kani::any()), any_registers(), crate::any_below(REGISTERS));
    let read_list: bool = kani::any();
    if read_list {
        touched.push(LIST);
    }
    let held = under_hand(Some(&draft), view, &touched);
    assert!(has(&held, register) == (view == draft.view && on[register] && (has(&touched, register) || (read_list && register == 1))));
    assert!(under_hand::<K, V>(None, view, &touched).is_empty());
    let changed = on[register] && before[register] != now[register];
    assert!(given(&drafted(&draft), register) == if changed { Some(now[register]) } else { None });
}

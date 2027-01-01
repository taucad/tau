//! What touches, what is wired as meant, and which metals are worked out together (`protocol/wiring.rs`).
//!
//! Joining is proved one step at a time, from any sets that earlier steps can have left, so for any number of joins.
//! What goes round until nothing changes is held against every other answer that would do: it is right, and it is the
//! least. What is bounded is how many pins, metals, laws and islands there are at once, and each proof says how many.
use crate::protocol::circuit::*;
use crate::protocol::wiring::*;

// ---- What touches

/// Pins in the step of a join.
const PINS: usize = 6;

/// Any sets that joins can have left: each names one that is not after it.
fn any_group<const N: usize>() -> [u32; N] {
    let group: [u32; N] = kani::any();
    kani::assume((0..N).all(|at| group[at] as usize <= at));
    group
}

/// The first of a set, by going one step at a time. A second way to say what `root` finds.
fn top<const N: usize>(group: &[u32; N], mut at: u32) -> u32 {
    for _ in 0..N {
        at = group[at as usize];
    }
    at
}

/// One join makes one set of two and leaves every other as it was. So after any number of joins two pins are in one set
/// exactly when a chain of joins leads from one to the other (ELC-I3). For six pins, any sets, any join.
#[kani::proof]
#[kani::unwind(8)]
fn a_join_joins_two_sets_and_no_other() {
    let before = any_group::<PINS>();
    let (a, b) = (crate::any_below(PINS) as u32, crate::any_below(PINS) as u32);
    let mut after = before;
    unite(&mut after, a, b);
    assert!((0..PINS).all(|at| after[at] as usize <= at));
    let (p, q) = (crate::any_below(PINS) as u32, crate::any_below(PINS) as u32);
    let were = |one: u32, other: u32| top(&before, one) == top(&before, other);
    let are = top(&after, p) == top(&after, q);
    assert!(are == (were(p, q) || (were(p, a) && were(q, b)) || (were(p, b) && were(q, a))));
    kani::cover!(are && !were(p, q));
}

/// The numbers say the same sets, and there are as many as sets. For six pins.
#[kani::proof]
#[kani::unwind(8)]
fn a_number_is_a_set() {
    let before = any_group::<PINS>();
    let mut numbers = before;
    let count = number(&mut numbers);
    let (p, q) = (crate::any_below(PINS), crate::any_below(PINS));
    assert!((numbers[p] == numbers[q]) == (top(&before, p as u32) == top(&before, q as u32)));
    assert!(numbers[p] < count);
    let some = kani::any();
    kani::assume(some < count);
    assert!(numbers.contains(&some));
}

const NOTHING: Pin = Pin {
    part: 0,
    number: None,
    gpio: None,
    role: Role::Passive,
    functions: Functions(0),
    domain: None,
    is_logic_supply: false,
    survives: [None; 2],
    works: [None; 2],
    current_most: None,
    reads_high: None,
    reads_low: None,
    gives_high: None,
    gives_low: None,
    out_resistance: None,
    leak: None,
    capacitance: None,
    pull: Pull::None,
    pull_resistance: None,
};

const NO_PART: Part = Part {
    kind: Kind::Module,
    inside: None,
    first_pin: 0,
    pins: 0,
    resistance: None,
    capacitance: None,
    inductance: None,
    series_resistance: None,
    is_polarised: false,
    forward: None,
    softness: 1.0,
    is_closed: false,
    position: 0.5,
    contact_resistance: None,
    supply: None,
    back: None,
    draw: None,
    pins_current_most: None,
    thermal_resistance: None,
    seated_in: None,
    wire: None,
    source: None,
    regulator: None,
    actuator: None,
    rating: [None; 6],
};

fn empty() -> Circuit {
    Circuit { schema: 1, parts: vec![], pins: vec![], joins: vec![], nets: vec![], channels: vec![], ground: None }
}

/// Four pins: two of a part that is a wire or not, and two of a module.
fn four_pins(is_wire: bool) -> Circuit {
    let kind = if is_wire { Kind::Wire } else { Kind::Resistor };
    Circuit {
        parts: vec![Part { kind, pins: 2, ..NO_PART }, Part { first_pin: 2, pins: 2, ..NO_PART }],
        pins: vec![NOTHING, NOTHING, Pin { part: 1, ..NOTHING }, Pin { part: 1, ..NOTHING }],
        ..empty()
    }
}

/// Three pins: two of a part that is a wire or not, and one of a module.
fn three_pins(is_wire: bool) -> Circuit {
    let mut circuit = four_pins(is_wire);
    circuit.pins.truncate(3);
    circuit.parts[1].pins = 1;
    circuit
}

fn any_by() -> By {
    if kani::any() { By::Seat } else { By::Inside }
}

/// Seats and joins make a metal, and what touches is that with the wires: no more than that, since any numbers that
/// agree with every join and wire agree with these too. For three pins and two joins.
#[kani::proof]
#[kani::unwind(5)]
fn a_wire_touches_and_is_no_metal() {
    let is_wire: bool = kani::any();
    let mut circuit = three_pins(is_wire);
    let joins: [[u32; 2]; 2] = std::array::from_fn(|_| [crate::any_below(3) as u32, crate::any_below(3) as u32]);
    circuit.joins = vec![Join { a: joins[0][0], b: joins[0][1], by: any_by() }, Join { a: joins[1][0], b: joins[1][1], by: any_by() }];
    let sets = sets(&circuit);
    let agrees = |numbers: &[u32]| joins.iter().all(|[a, b]| numbers[*a as usize] == numbers[*b as usize]);
    assert!(sets.metal.len() == 3 && sets.touch.len() == 3);
    assert!(agrees(&sets.metal) && agrees(&sets.touch) && (!is_wire || sets.touch[0] == sets.touch[1]));
    let other: [u32; 3] = kani::any();
    let (p, q) = (crate::any_below(3), crate::any_below(3));
    if agrees(&other) {
        assert!(sets.metal[p] != sets.metal[q] || other[p] == other[q]);
        if !is_wire || other[0] == other[1] {
            assert!(sets.touch[p] != sets.touch[q] || other[p] == other[q]);
        }
    }
    kani::cover!(sets.touch[0] == sets.touch[1] && sets.metal[0] != sets.metal[1]);
}

// ---- Wired as meant

/// Nothing is named exactly when no set of the one is broken by the other, and what is named is two pins of one set that
/// the other has apart. Each piece of a set is named once, but that of the set's first pin, which is not named. Twice this,
/// both ways round, is "wired as meant" (ELC-I4). For five pins of which any are looked at.
#[kani::proof]
#[kani::unwind(7)]
fn nothing_apart_is_not_named() {
    const COUNT: usize = 5;
    let (whole, pieces): ([u32; COUNT], [u32; COUNT]) = (kani::any(), kani::any());
    let looked_at = crate::any_below(COUNT + 1);
    let pins: [u32; COUNT] = std::array::from_fn(|at| at as u32);
    let pins = &pins[..looked_at];
    let (mut named, mut of_piece) = (0, 0);
    let one = crate::any_below(COUNT);
    apart(pins, &whole, &pieces, |[a, b]| {
        assert!(a < b && whole[a as usize] == whole[b as usize] && pieces[a as usize] != pieces[b as usize]);
        named += 1;
        of_piece += u32::from(whole[b as usize] == whole[one] && pieces[b as usize] == pieces[one]);
    });
    let first = (0..COUNT).find(|at| whole[*at] == whole[one]).unwrap_or(one);
    assert!(one >= looked_at || of_piece == u32::from(pieces[first] != pieces[one]));
    let is_apart = |a: usize, b: usize| whole[a] == whole[b] && pieces[a] != pieces[b];
    let (a, b) = (crate::any_below(COUNT), crate::any_below(COUNT));
    assert!(!(a < looked_at && b < looked_at && is_apart(a, b)) || named > 0);
    kani::cover!(named == 0 && looked_at == COUNT);
    kani::cover!(named > 1);
}

/// Two pins are meant to be one when a net has both, or a real part joins them inside. A seat is never what is meant, nor
/// what a wire joins. Longer chains are the joining above. For a wire or a resistor, one more pin, one net and one join.
#[kani::proof]
#[kani::unwind(5)]
fn what_is_meant_is_nets_and_insides() {
    let is_wire: bool = kani::any();
    let mut circuit = three_pins(is_wire);
    let place = || crate::any_below(3) as u32;
    let (join, net) = (Join { a: place(), b: place(), by: any_by() }, [place(), place()]);
    circuit.joins = vec![join];
    circuit.nets = vec![Net { pins: vec![net[0], net[1]], role: NetRole::Signal, volts: None }];
    let want = wanted(&circuit);
    let is_real = |pin: u32| pin == 2 || !is_wire;
    let is_inside = join.by == By::Inside && is_real(join.a) && is_real(join.b);
    let is_pair = |[a, b]: [u32; 2], p: u32, q: u32| (a == p && b == q) || (a == q && b == p);
    let is_direct = |p: u32, q: u32| p == q || is_pair(net, p, q) || (is_inside && is_pair([join.a, join.b], p, q));
    let (p, q) = (place(), place());
    kani::assume(p != q);
    let by = 3 - p - q;
    assert!((want[p as usize] == want[q as usize]) == (is_direct(p, q) || (is_direct(p, by) && is_direct(by, q))));
}

fn any_role() -> Role {
    use Role::*;
    let all = [Passive, PowerIn, PowerOut, Power, Ground, Input, Output, Bidirectional, OpenDrain, Analog, NoConnect];
    all[crate::any_below(all.len())]
}

/// A net's role follows from which pins it has, in whatever order they are written. For three pins.
#[kani::proof]
#[kani::unwind(5)]
fn a_role_is_from_the_pins() {
    let pins = [any_role(), any_role(), any_role()];
    let is_supply = |role: &Role| matches!(role, Role::PowerIn | Role::PowerOut | Role::Power);
    let role = role_of(pins.iter().copied());
    assert!((role == NetRole::Ground) == pins.contains(&Role::Ground));
    assert!((role == NetRole::Power) == (!pins.contains(&Role::Ground) && pins.iter().any(is_supply)));
}

// ---- Islands

const METALS: usize = 4;
const LAWS: usize = 2;

fn any_sort() -> Sort {
    if kani::any() { Sort::Edge } else if kani::any() { Sort::Load } else { Sort::Hold }
}

fn any_ties() -> [Tie; LAWS] {
    std::array::from_fn(|_| Tie { ends: std::array::from_fn(|_| crate::any_below(METALS) as u32), sort: any_sort() })
}

/// The ground is held, and what a hold ties to a held metal is, and nothing else: whatever else does as much holds all
/// that is held here. For four metals and two laws.
#[kani::proof]
#[kani::unwind(6)]
fn only_holds_hold() {
    let ties = any_ties();
    let ground = if kani::any() { Some(crate::any_below(METALS) as u32) } else { None };
    let does = |held: &[bool]| {
        ground.is_none_or(|at| held[at as usize])
            && ties.iter().all(|tie| tie.sort != Sort::Hold || !held[tie.ends[1] as usize] || held[tie.ends[0] as usize])
    };
    let held = held(METALS, ground, &ties);
    assert!(held.len() == METALS && does(&held));
    let other: [bool; METALS] = kani::any();
    let one = crate::any_below(METALS);
    assert!(!does(&other) || !held[one] || other[one]);
}

/// The premise of `specs/electronics/Islands.lean`: the ends of a law that are not held are in one island, unless it is a
/// load. And islands are no larger than that makes them. For four metals of which any are held, and two laws.
#[kani::proof]
#[kani::unwind(6)]
fn an_edge_has_its_ends_in_one_island() {
    let ties = any_ties();
    let held: [bool; METALS] = kani::any();
    let does = |group: &[u32]| {
        ties.iter().filter(|tie| tie.sort != Sort::Load).all(|tie| {
            let [a, b, c] = tie.ends.map(|end| end as usize);
            let is_one = |a: usize, b: usize| held[a] || held[b] || group[a] == group[b];
            is_one(a, b) && is_one(b, c) && is_one(a, c)
        })
    };
    let group = together(&held, &ties);
    assert!(group.len() == METALS && does(&group));
    let other: [u32; METALS] = kani::any();
    let (p, q) = (crate::any_below(METALS), crate::any_below(METALS));
    assert!(!does(&other) || group[p] != group[q] || other[p] == other[q]);
    // So a metal that is held is alone, and joins nothing.
    assert!(!held[p] || p == q || group[p] != group[q]);
}

fn any_leads() -> Leads {
    let all = [Leads::Nowhere, Leads::Second, Leads::Third, Leads::OneOf, Leads::Any];
    all[crate::any_below(all.len())]
}

/// Whether a law that leads as `less` leads nowhere that one that leads as `more` does not.
fn is_no_further(less: Leads, more: Leads) -> bool {
    match (less, more) {
        (Leads::Nowhere, _) | (_, Leads::Any) => true,
        (Leads::OneOf, Leads::Second | Leads::Third) => true,
        _ => less == more,
    }
}

/// What reaches a held metal in one state does in every state in which each law leads as far. So an island that is held
/// with every switch open and every channel unarmed is held in every state, and one that is not held when all lead as far
/// as they can is held in none. For three metals and two laws.
#[kani::proof]
#[kani::unwind(6)]
fn more_ways_hold_more() {
    const COUNT: usize = 3;
    let ties: [Tie; 2] = std::array::from_fn(|_| Tie { ends: std::array::from_fn(|_| crate::any_below(COUNT) as u32), sort: Sort::Edge });
    let held: [bool; COUNT] = kani::any();
    let (less, more) = ([any_leads(), any_leads()], [any_leads(), any_leads()]);
    kani::assume((0..2).all(|at| is_no_further(less[at], more[at])));
    let (fewer, all) = (reached(&held, &ties, &less), reached(&held, &ties, &more));
    let one = crate::any_below(COUNT);
    assert!(!held[one] || fewer[one]);
    assert!(!fewer[one] || all[one]);
    kani::cover!(!fewer[one] && all[one]);
}

/// A metal is reached only along laws: whatever holds the held ones and goes along every law has it too. For three metals
/// and two laws.
#[kani::proof]
#[kani::unwind(6)]
fn nothing_is_reached_without_a_way() {
    const COUNT: usize = 3;
    let ties: [Tie; 2] = std::array::from_fn(|_| Tie { ends: std::array::from_fn(|_| crate::any_below(COUNT) as u32), sort: Sort::Edge });
    let held: [bool; COUNT] = kani::any();
    let leads = [any_leads(), any_leads()];
    let does = |at: &[bool]| {
        (0..COUNT).all(|metal| !held[metal] || at[metal])
            && ties.iter().zip(leads).all(|(tie, leads)| {
                let [a, b, c] = tie.ends.map(|end| at[end as usize]);
                match leads {
                    Leads::Nowhere => true,
                    Leads::Second => a == b,
                    Leads::Third => a == c,
                    Leads::OneOf => a || !(b && c),
                    Leads::Any => a == b && b == c,
                }
            })
    };
    let at = reached(&held, &ties, &leads);
    assert!(does(&at));
    let other: [bool; COUNT] = kani::any();
    let one = crate::any_below(COUNT);
    assert!(!does(&other) || !at[one] || other[one]);
}

const VOLTS: Number = Number { least: 1.0, value: 2.0, most: 3.0, is_assumed: false };

fn any_form() -> Form {
    let all = [
        Form::Resists(VOLTS),
        Form::Stores(VOLTS),
        Form::Coils(VOLTS),
        Form::Passes { volts: VOLTS, amperes: 1.0, softness: 1.0 },
        Form::Switches { is_closed: kani::any() },
        Form::Follows,
        Form::Feeds { volts: VOLTS, ohms: VOLTS },
        Form::Holds(VOLTS),
        Form::Takes([0.0, 1.0]),
        Form::Converts { way: Way::Linear, efficiency_least: None, own: VOLTS },
        Form::Drives { ohms: VOLTS, low: 2 },
    ];
    all[crate::any_below(all.len())]
}

/// The state that `is_held` is asked of is the least of all that the circuit declares: in any other a switch may be
/// closed, and a driven pin leads to one of its rails unless its channel lets it go. The other bound is the greatest.
#[kani::proof]
#[kani::unwind(3)]
fn unarmed_leads_least() {
    let when = if kani::any() { When::Always } else if kani::any() { When::OverTime } else { When::Steady };
    let law = Law { part: 0, a: 0, b: 1, form: any_form(), sort: Sort::Edge, when };
    let unarmed = if kani::any() { Unarmed::Low } else if kani::any() { Unarmed::High } else { Unarmed::Open };
    let mut circuit = empty();
    circuit.channels = vec![Channel { controller: 0, pin: crate::any_below(2) as u32, kind: ChannelKind::Level, period: None, unarmed }];
    let (least, most) = (leads_unarmed(&circuit, &law), leads_ever(&law));
    let is_named = circuit.channels[0].pin == 0;
    // Any state: which way each law stands there.
    let state = match law.form {
        Form::Switches { .. } if when != When::OverTime => if kani::any() { Leads::Second } else { Leads::Nowhere },
        Form::Drives { .. } if is_named && unarmed == Unarmed::Open && kani::any() => Leads::Nowhere,
        Form::Drives { .. } if when != When::OverTime => if kani::any() { Leads::Second } else { Leads::Third },
        _ => most,
    };
    assert!(when == When::OverTime || is_no_further(least, state));
    assert!(when == When::OverTime || is_no_further(state, most));
}

/// What a module's own pins take from its regulator is in the draw that it states, and is not counted twice. All else that
/// is not the regulator's own is counted. For a regulator in a module or alone, and any part's law.
#[kani::proof]
#[kani::unwind(3)]
fn a_stated_draw_is_not_counted_twice() {
    let (is_inside, is_stated, is_beside): (bool, bool, bool) = (kani::any(), kani::any(), kani::any());
    let module = Part { draw: if is_stated { Some([0.0, 1.0]) } else { None }, ..NO_PART };
    let regulator = Part { kind: Kind::Regulator, inside: if is_inside { Some(0) } else { None }, ..NO_PART };
    let other = Part { inside: if is_beside { Some(0) } else { None }, ..NO_PART };
    let circuit = Circuit { parts: vec![module, regulator, other], ..empty() };
    let part = crate::any_below(3) as u32;
    let law = Law { part, a: 0, b: 1, form: Form::Takes([0.0, 1.0]), sort: Sort::Load, when: When::Always };
    let is_covered = is_inside && is_stated && (part == 0 || is_beside);
    assert!(takes_from(&circuit, 1, &law) == (part != 1 && !is_covered));
}

const ISLANDS: usize = 3;
const READINGS: usize = 3;

/// Each island comes once and after all that it reads, or the regulators of a true circle are named: the first reads what
/// the second is at the input of, and so on round (ELC-I17). For three islands and three readings, any of them.
#[kani::proof]
#[kani::unwind(5)]
fn what_is_read_comes_first_or_is_a_circle() {
    let readings: [Reading; READINGS] = std::array::from_fn(|at| Reading {
        reader: crate::any_below(ISLANDS) as u32,
        read: crate::any_below(ISLANDS) as u32,
        regulator: at as u32,
    });
    match order(ISLANDS, &readings) {
        Ok(order) => {
            assert!(order.len() == ISLANDS);
            let at = |island: u32| order.iter().position(|one| *one == island);
            let one = crate::any_below(ISLANDS) as u32;
            assert!(at(one).is_some());
            let reading = readings[crate::any_below(READINGS)];
            assert!(at(reading.read) < at(reading.reader));
        }
        Err(circle) => {
            assert!(!circle.is_empty() && circle.len() <= ISLANDS);
            for (at, regulator) in circle.iter().enumerate() {
                let next = circle[if at + 1 < circle.len() { at + 1 } else { 0 }];
                assert!(readings[*regulator as usize].read == readings[next as usize].reader);
            }
            kani::cover!(circle.len() == ISLANDS);
        }
    }
}

/// The islands that are handed out are what `specs/electronics/Islands.lean` begins from: every metal that is not held and
/// has a law is in one, two metals are in the same one exactly when they are worked out together, and none is without a
/// law. The laws of an island are then those with an end in it. For four metals of which any are held, any sets of them,
/// and two laws.
#[kani::proof]
#[kani::unwind(8)]
fn every_metal_with_a_law_has_an_island() {
    let ties = any_ties();
    let (held, group): ([bool; METALS], [u32; METALS]) = (kani::any(), std::array::from_fn(|_| crate::any_below(METALS) as u32));
    let homes = homes(&held, &group, &ties);
    assert!(homes.len() == METALS);
    let (p, q) = (crate::any_below(METALS), crate::any_below(METALS));
    let has_law = (0..METALS).any(|other| !held[other] && group[other] == group[p] && ties.iter().any(|tie| tie.ends.contains(&(other as u32))));
    assert!(homes[p].is_some() == (!held[p] && has_law));
    assert!(homes[p].is_none() || homes[q].is_none() || (homes[p] == homes[q]) == (group[p] == group[q]));
    // They are numbered from nought without a gap.
    if let Some(home) = homes[p] {
        assert!(home == 0 || (0..METALS).any(|other| homes[other] == Some(home - 1)));
    }
}

/// A name is made after those that it reads and is handed every one of them (ELC-I17). For three islands in order.
#[kani::proof]
#[kani::unwind(5)]
fn a_name_is_handed_what_it_reads() {
    let reads: [[bool; ISLANDS]; ISLANDS] = kani::any();
    let island = |at: usize| {
        let mut one = Island { metals: vec![], laws: vec![], held: vec![], reads: vec![], is_held: true };
        for read in 0..at {
            if reads[at][read] {
                one.reads.push(read as u32);
            }
        }
        one
    };
    let islands = [island(0), island(1), island(2)];
    let given: [u8; ISLANDS] = kani::any();
    let names = name_in_order(&islands, |at, _, read: &[u8]| {
        let mut next = 0;
        for other in 0..at {
            if reads[at][other] {
                assert!(read[next] == given[other]);
                next += 1;
            }
        }
        assert!(read.len() == next);
        given[at]
    });
    assert!(names.len() == ISLANDS && names[..] == given[..]);
}

// ---- Names

const ROWS: usize = 3;
const ENDS: usize = 4;

/// A line as `settle` has them: what it says, and an end that follows from that, so that lines that say the same are the
/// same.
fn any_lines() -> [(u8, u8); ROWS] {
    let lines: [(u8, u8); ROWS] = kani::any();
    kani::assume((0..ROWS).all(|one| (0..one).all(|other| lines[one].0 != lines[other].0 || lines[one].1 == lines[other].1)));
    lines
}

/// The order of the lines that a name is made from does not depend on the order of the file (ELC-I2). For three lines in
/// any two orders.
#[kani::proof]
#[kani::unwind(5)]
fn a_name_does_not_know_the_order() {
    let lines = any_lines();
    let from: [usize; ROWS] = std::array::from_fn(|_| crate::any_below(ROWS));
    kani::assume(from[0] != from[1] && from[1] != from[2] && from[0] != from[2]);
    let mut first = lines;
    let mut second: [(u8, u8); ROWS] = std::array::from_fn(|at| lines[from[at]]);
    arrange(&mut first, |line| &line.0);
    arrange(&mut second, |line| &line.0);
    assert!(first == second);
    // No line is lost and none is added.
    let one = lines[crate::any_below(ROWS)];
    let count = |lines: &[(u8, u8); ROWS]| lines.iter().filter(|line| **line == one).count();
    assert!(count(&lines) == count(&first));
}

/// Nor on how the sets are numbered, and which ends are in one set is kept. So with the order of the lines, two lists come
/// out alike exactly when they say the same. For four ends.
#[kani::proof]
#[kani::unwind(6)]
fn a_name_keeps_what_is_tied() {
    let ends: [u32; ENDS] = kani::any();
    let others: [u32; ENDS] = kani::any();
    let (mut first, mut second) = (ends, others);
    renumber(first.iter_mut());
    renumber(second.iter_mut());
    let (p, q) = (crate::any_below(ENDS), crate::any_below(ENDS));
    assert!((first[p] == first[q]) == (ends[p] == ends[q]));
    let is_same = (0..ENDS).all(|one| (0..one).all(|other| (ends[one] == ends[other]) == (others[one] == others[other])));
    assert!(!is_same || first[p] == second[p]);
}

/// Two pins of one part are never called the same, as long as their own names differ, and a pin that has a number is called
/// by it whatever the others have (ELC-D7). For a part of three pins.
#[kani::proof]
#[kani::unwind(5)]
fn no_two_pins_are_called_the_same() {
    let number = || if kani::any() { Some(kani::any()) } else { None };
    let mut circuit = empty();
    circuit.parts = vec![Part { pins: 3, ..NO_PART }];
    circuit.pins = vec![Pin { number: number(), ..NOTHING }, Pin { number: number(), ..NOTHING }, Pin { number: number(), ..NOTHING }];
    let (one, other) = (crate::any_below(3) as u32, crate::any_below(3) as u32);
    if one != other && called(&circuit, one) == called(&circuit, other) {
        // Then the name is said too.
        assert!(!matches!(called(&circuit, one), Called::Number(_)));
    }
    assert!((called(&circuit, one) == Called::Name) == circuit.pins[one as usize].number.is_none());
}

// ---- Placing

/// A part that is put by one pin has that pin in the hole, rounding and all. Each axis is worked out by itself, and this is
/// any of them, for two places within ten metres. The height has the least room, half a millimetre.
#[kani::proof]
fn a_part_goes_where_its_pin_is_in_the_hole() {
    let (pin, hole): (f64, f64) = (kani::any(), kani::any());
    kani::assume(pin.abs() <= 10_000.0 && hole.abs() <= 10_000.0);
    let by = shift([pin, 0.0, 0.0], [hole, 0.0, 0.0])[0];
    assert!(is_within(pin + by, hole, 0.5, 0.5));
}

/// Halves of a millimetre along one row of holes.
fn any_place() -> [f64; 3] {
    let whole = f64::from(kani::any::<i8>());
    [if kani::any() { whole } else { whole + 0.5 }, 0.0, 0.0]
}

/// A pin is handed out once, in a hole that it stands over, or alone when it stands over none. For two holes in a row, and
/// any one pin: none is asked about another.
#[kani::proof]
#[kani::unwind(4)]
fn a_pin_is_in_the_hole_that_it_stands_over() {
    let at = any_place();
    let holes = [(2, any_place()), (3, any_place())];
    let mut count = 0;
    seat(&[(1, at)], &holes, |pin, hole| {
        assert!(pin == 1);
        match hole {
            Some(hole) => assert!(is_over(at, holes[hole as usize - 2].1)),
            None => assert!(!is_over(at, holes[0].1) && !is_over(at, holes[1].1)),
        }
        count += 1;
    });
    assert!(count == 1);
}

/// Four pins, two of a wire and two of a part that is a breadboard or none, with one join and any metals that agree with it.
fn any_placing() -> (Circuit, [u32; 4]) {
    let mut circuit = four_pins(kani::any());
    circuit.parts[1].kind = if kani::any() { Kind::Breadboard } else { Kind::Module };
    let join = Join { a: crate::any_below(4) as u32, b: crate::any_below(4) as u32, by: any_by() };
    circuit.joins = vec![join];
    let metal: [u32; 4] = kani::any();
    kani::assume(metal[join.a as usize] == metal[join.b as usize]);
    (circuit, metal)
}

/// A wire's end goes to the metal of the pin that is meant, into a place where nothing is and that no part lies over. It is a
/// hole, or the pin itself when that is loose: when it touches no hole. A hole that is named is that one. No place that would do
/// is nearer. And it is refused exactly when there is none, for the reason that is true. For four pins of two parts.
#[kani::proof]
#[kani::unwind(6)]
fn an_end_goes_where_it_is_meant_and_nothing_is() {
    let (circuit, metal) = any_placing();
    let covered: [bool; 4] = kani::any();
    let far: [i8; 4] = kani::any();
    let to = crate::any_below(4) as u32;
    let used: Option<u32> = if kani::any() { Some(crate::any_below(4) as u32) } else { None };
    let found = end_for(&circuit, &metal, to, used, |pin| covered[pin as usize], |pin| f64::from(far[pin as usize]));

    let join = circuit.joins[0];
    let is_hole = |pin: u32| circuit.parts[circuit.pins[pin as usize].part as usize].kind == Kind::Breadboard;
    let is_full = |pin: u32| used == Some(pin) || (join.by == By::Seat && (join.a == pin || join.b == pin));
    let is_loose = !(0..4).any(|pin| is_hole(pin) && metal[pin as usize] == metal[to as usize]);
    // What the rule says in other words: a place on the metal, which is the pin itself where that is a hole or loose.
    let would_do = |pin: u32| {
        let is_right = if is_hole(to) || is_loose { pin == to } else { is_hole(pin) && metal[pin as usize] == metal[to as usize] };
        is_right && !is_full(pin) && !covered[pin as usize]
    };
    match found {
        Ok(pin) => {
            assert!(metal[pin as usize] == metal[to as usize]);
            assert!(!is_full(pin) && !covered[pin as usize]);
            assert!(is_hole(pin) || (pin == to && is_loose));
            assert!(would_do(pin) && (0..4).all(|other| !would_do(other) || far[pin as usize] <= far[other as usize]));
        }
        Err(why) => {
            assert!(!(0..4).any(would_do));
            let is_alone = is_hole(to) || is_loose;
            assert!(is_alone || why == NoEnd::Full);
            assert!((why == NoEnd::Taken) == (is_alone && is_full(to)));
            assert!(why != NoEnd::Covered || covered[to as usize]);
        }
    }
    kani::cover!(found == Err(NoEnd::Full));
    kani::cover!(found == Err(NoEnd::Covered));
    kani::cover!(found.is_ok_and(|pin| pin != to));
}

/// A wire is taken for one between two pins exactly when its one end is on the metal of the one and its other end on that of the
/// other. For four pins.
#[kani::proof]
#[kani::unwind(6)]
fn a_wire_is_between_two_metals() {
    let is_wire: bool = kani::any();
    let circuit = four_pins(is_wire);
    let metal: [u32; 4] = kani::any();
    let (a, b) = (crate::any_below(4), crate::any_below(4));
    let ways = [[a, b], [b, a]];
    let is_so = ways.iter().any(|[one, other]| metal[0] == metal[*one] && metal[1] == metal[*other]);
    assert!(is_between(&circuit, &metal, 0, a as u32, b as u32) == (is_wire && is_so));
    assert!(!is_between(&circuit, &metal, 1, a as u32, b as u32));
}

/// A name means a pin only when no other metal fits as well, and never one that fits worse. For three that fit.
#[kani::proof]
#[kani::unwind(5)]
fn a_name_is_never_guessed() {
    let all: [(u8, u32); 3] = kani::any();
    let fits = &all[..crate::any_below(4)];
    let is_best = |(well, _): &(u8, u32)| fits.iter().all(|(other, _)| other <= well);
    let is_clear = fits.iter().filter(|one| is_best(one)).all(|one| fits.iter().filter(|one| is_best(one)).all(|other| one.1 == other.1));
    match the_one(fits) {
        Some(at) => assert!(is_best(&fits[at]) && is_clear),
        None => assert!(fits.is_empty() || !is_clear),
    }
}

// ---- What is plugged where

/// One more seat is counted in one line, that of its two parts, and no other line changes. So however many there are, each
/// is counted once. The line shows its first and its last by number. For any two lines so far.
#[kani::proof]
#[kani::unwind(10)]
fn every_seat_is_on_the_list() {
    let any_line = || Plug { part: kani::any(), into: kani::any(), first: kani::any(), last: kani::any(), count: kani::any() };
    let before = [any_line(), any_line()];
    kani::assume(before.iter().all(|line| line.count < u32::MAX));
    kani::assume(before[0].part != before[1].part || before[0].into != before[1].into);
    let pair = [kani::any(), kani::any()];
    let one = Plug { part: kani::any(), into: kani::any(), first: pair, last: pair, count: 1 };
    let mut lines = Vec::with_capacity(3);
    lines.extend_from_slice(&before);
    plug(&mut lines, one, Some);
    let is_its = |line: &Plug| line.part == one.part && line.into == one.into;
    assert!(lines.iter().filter(|line| is_its(line)).count() == 1);
    for at in 0..2 {
        if is_its(&before[at]) {
            assert!(lines.len() == 2 && lines[at].count == before[at].count + 1);
            assert!(lines[at].first[0] == before[at].first[0].min(pair[0]) && lines[at].last[0] == before[at].last[0].max(pair[0]));
        } else {
            assert!(lines[at] == before[at]);
        }
    }
    assert!(lines.len() == 2 || lines[2] == one);
}

/// A seat is said with what is put in first: never a breadboard in a part, nor a part in a wire. For any two kinds of part.
#[kani::proof]
#[kani::unwind(10)]
fn a_wire_goes_into_a_part_and_a_part_into_a_board() {
    let kinds = [Kind::Wire, Kind::Breadboard, Kind::Module];
    let mut circuit = three_pins(false);
    (circuit.parts[0].kind, circuit.parts[1].kind) = (kinds[crate::any_below(3)], kinds[crate::any_below(3)]);
    let join = if kani::any() { Join { a: 0, b: 2, by: By::Seat } } else { Join { a: 2, b: 0, by: By::Seat } };
    let pair = put_in(&circuit, &join);
    assert!(pair == [join.a, join.b] || pair == [join.b, join.a]);
    let [one, into] = pair.map(|pin| circuit.parts[circuit.pins[pin as usize].part as usize].kind);
    assert!(one != Kind::Breadboard || into == Kind::Breadboard);
    assert!(into != Kind::Wire || one == Kind::Wire);
}

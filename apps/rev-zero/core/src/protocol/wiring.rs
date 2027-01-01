//! What touches what in a circuit, whether it is wired as meant, and which metals are worked out together.
//!
//! Over the plain types of `circuit.rs`. A metal is held when it is the ground, or when a law of sort `Hold` ties it to a
//! held one. An island is the metals that are not held and that laws of sort `Edge` lie between, whatever a switch's state.
//! Beside these: the one order in which a thing's content is written before it is named, which hole a pin or a wire takes,
//! and the list of what is plugged where. Proved in `proofs/src/wiring.rs`. That each island may be solved alone is
//! `specs/electronics/Islands.lean`.
//!
//! Every function takes for given what the reader holds: a pin, a part or a law that is named is in its list.

use super::circuit::{By, Circle, Circuit, Form, Island, Join, Kind, Law, Meant, NetRole, Role, Sets, Sort, Unarmed, When, each_law};

// ---- Sets of things that are joined. Each has an entry that names another of its set that is not after it, or itself.

/// The first of the set that `at` is in. The way there gets shorter for the next one who asks.
pub(crate) fn root(group: &mut [u32], mut at: u32) -> u32 {
    while group[at as usize] != at {
        let further = group[group[at as usize] as usize];
        group[at as usize] = further;
        at = further;
    }
    at
}

/// Makes one set of the two that `a` and `b` are in.
pub(crate) fn unite(group: &mut [u32], a: u32, b: u32) {
    let (a, b) = (root(group, a), root(group, b));
    group[a.max(b) as usize] = a.min(b);
}

/// Numbers the sets from nought, in the order of their first members.
pub(crate) fn number(group: &mut [u32]) -> u32 {
    let mut count = 0;
    for at in 0..group.len() {
        if group[at] as usize == at {
            group[at] = count;
            count += 1;
        } else {
            // The one that it names is before it, so that one has its number already.
            group[at] = group[group[at] as usize];
        }
    }
    count
}

fn alone(count: usize) -> Vec<u32> {
    (0..count as u32).collect()
}

/// The sets that these pairs make of so many things, numbered.
pub fn unite_all(count: usize, pairs: impl Iterator<Item = [u32; 2]>) -> Vec<u32> {
    let mut group = alone(count);
    pairs.for_each(|[a, b]| unite(&mut group, a, b));
    number(&mut group);
    group
}

/// What touches: a chain of seats, joins inside parts and wires. And what is one metal: the same without the wires.
pub fn sets(circuit: &Circuit) -> Sets {
    let mut metal = alone(circuit.pins.len());
    for join in &circuit.joins {
        unite(&mut metal, join.a, join.b);
    }
    let mut touch = metal.clone();
    for part in &circuit.parts {
        if part.kind == Kind::Wire && part.pins > 1 {
            unite(&mut touch, part.first_pin, part.first_pin + 1);
        }
    }
    number(&mut metal);
    number(&mut touch);
    Sets { touch, metal }
}

// ---- Wired as meant

/// Whether what is meant speaks of this kind of part. A wire and a breadboard are how it is built.
pub fn is_real(kind: Kind) -> bool {
    !matches!(kind, Kind::Wire | Kind::Breadboard)
}

/// Whether the circuit says both what is meant and what is built, so that the one can be held against the other.
pub fn says_both(circuit: &Circuit) -> bool {
    !circuit.nets.is_empty() && circuit.joins.iter().any(|join| join.by == By::Seat)
}

fn pairs(circuit: &Circuit) -> impl Iterator<Item = [u32; 2]> + '_ {
    circuit.nets.iter().flat_map(|net| net.pins.windows(2).map(|pair| [pair[0], pair[1]]))
}

/// The set of nets that share pins, as a number for each pin. A net that goes on inside another circuit is written with a
/// pin of the net there, and is one with it: its name has to hold every pin that it reaches (ELC-D7).
pub fn net_sets(circuit: &Circuit) -> Vec<u32> {
    unite_all(circuit.pins.len(), pairs(circuit))
}

/// Which pins are meant to be one, as a number for each pin: those of nets that share pins, and what a real part joins
/// inside.
pub fn wanted(circuit: &Circuit) -> Vec<u32> {
    let is_real = |pin: u32| is_real(circuit.parts[circuit.pins[pin as usize].part as usize].kind);
    let inside = circuit.joins.iter().filter(|join| join.by == By::Inside && is_real(join.a) && is_real(join.b));
    unite_all(circuit.pins.len(), pairs(circuit).chain(inside.map(|join| [join.a, join.b])))
}

/// Names what `whole` has in one set and `pieces` does not. For each piece of a set but its first, the first pin of the
/// set and the first of the piece.
pub(crate) fn apart(pins: &[u32], whole: &[u32], pieces: &[u32], mut say: impl FnMut([u32; 2])) {
    for (place, pin) in pins.iter().enumerate() {
        let in_whole = |other: &&u32| whole[**other as usize] == whole[*pin as usize];
        let Some(first) = pins[..place].iter().find(in_whole) else { continue };
        if !pins[..place].iter().filter(in_whole).any(|other| pieces[*other as usize] == pieces[*pin as usize]) {
            say([*first, *pin]);
        }
    }
}

/// What is built against what is meant, on the pins of real parts. Both lists are empty exactly when the two agree. A pin
/// that no net names is meant to touch nothing.
pub fn meant(circuit: &Circuit, sets: &Sets) -> Meant {
    let real: Vec<u32> =
        (0..circuit.pins.len() as u32).filter(|pin| is_real(circuit.parts[circuit.pins[*pin as usize].part as usize].kind)).collect();
    let want = wanted(circuit);
    let mut found = Meant::default();
    apart(&real, &want, &sets.touch, |pair| found.open.push(pair));
    apart(&real, &sets.touch, &want, |pair| found.bridged.push(pair));
    found
}

/// What a net is for, where its file does not say: from its pins, and never from the word that it is called by.
pub fn role_of(pins: impl Iterator<Item = Role>) -> NetRole {
    pins.fold(NetRole::Signal, |so_far, role| match (so_far, role) {
        (NetRole::Ground, _) | (_, Role::Ground) => NetRole::Ground,
        (NetRole::Power, _) | (_, Role::PowerIn | Role::PowerOut | Role::Power) => NetRole::Power,
        _ => NetRole::Signal,
    })
}

// ---- Islands

/// The laws of every part, in the order of the parts.
pub fn all_laws(circuit: &Circuit) -> Vec<Law> {
    let mut all = Vec::new();
    for part in 0..circuit.parts.len() as u32 {
        each_law(circuit, part, |law| all.push(law));
    }
    all
}

/// The pins that a law has an end at. One with two ends has its second twice.
pub fn ends(law: &Law) -> [u32; 3] {
    match law.form {
        Form::Drives { low, .. } => [law.a, law.b, low],
        _ => [law.a, law.b, law.b],
    }
}

/// A law as far as islands go: the metals at its ends, and its sort.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Tie {
    pub ends: [u32; 3],
    pub sort: Sort,
}

/// Which metals have volts that are given: the ground, and what holds tie to it.
pub(crate) fn held(metals: usize, ground: Option<u32>, ties: &[Tie]) -> Vec<bool> {
    let mut held = vec![false; metals];
    if let Some(ground) = ground {
        held[ground as usize] = true;
    }
    let mut is_more = true;
    while is_more {
        is_more = false;
        for tie in ties {
            if tie.sort == Sort::Hold && held[tie.ends[1] as usize] && !held[tie.ends[0] as usize] {
                held[tie.ends[0] as usize] = true;
                is_more = true;
            }
        }
    }
    held
}

/// Which metals that are not held are worked out together: those that an edge or a hold lies between. The two rails of a
/// driven pin are one island also when the pin itself is held, since which of them it leads to is one choice.
pub(crate) fn together(held: &[bool], ties: &[Tie]) -> Vec<u32> {
    let mut group = alone(held.len());
    for tie in ties {
        if tie.sort == Sort::Load {
            continue;
        }
        for (one, other) in [(0, 1), (1, 2), (0, 2)] {
            let (one, other) = (tie.ends[one], tie.ends[other]);
            if !held[one as usize] && !held[other as usize] {
                unite(&mut group, one, other);
            }
        }
    }
    number(&mut group);
    group
}

/// Where a law carries a steady current to, in one state of the circuit or in many.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Leads {
    Nowhere,
    /// Between its first end and its second.
    Second,
    /// Between its first end and its third.
    Third,
    /// From its first end to its second or to its third, and which is not said. It is held only when both are.
    OneOf,
    /// Between any of its ends, in some state.
    Any,
}

/// Which metals a held one is reached from.
pub(crate) fn reached(held: &[bool], ties: &[Tie], leads: &[Leads]) -> Vec<bool> {
    let mut at = held.to_vec();
    let mut is_more = true;
    while is_more {
        is_more = false;
        for (tie, leads) in ties.iter().zip(leads) {
            let [a, b, c] = tie.ends.map(|end| end as usize);
            let next = match leads {
                Leads::Nowhere => continue,
                Leads::Second => [at[a] || at[b], at[a] || at[b], at[c]],
                Leads::Third => [at[a] || at[c], at[b], at[a] || at[c]],
                Leads::OneOf => [at[a] || (at[b] && at[c]), at[b], at[c]],
                Leads::Any => [at[a] || at[b] || at[c]; 3],
            };
            for (end, is_reached) in [a, b, c].into_iter().zip(next) {
                if is_reached && !at[end] {
                    at[end] = true;
                    is_more = true;
                }
            }
        }
    }
    at
}

/// How a law stands in the state with every switch open and every channel as it is while unarmed. In any other state it
/// leads at least as far, so what is held here is held always.
pub fn leads_unarmed(circuit: &Circuit, law: &Law) -> Leads {
    match law.form {
        // A driven pin leads to one of its rails, unless its channel lets it go while unarmed.
        Form::Drives { .. } => {
            let is_open = circuit.channels.iter().any(|channel| channel.pin == law.a && channel.unarmed == Unarmed::Open);
            if is_open { Leads::Nowhere } else { Leads::OneOf }
        }
        Form::Switches { .. } => Leads::Nowhere,
        _ => leads_ever(law),
    }
}

/// The furthest that a law leads in any state.
pub fn leads_ever(law: &Law) -> Leads {
    match law.form {
        _ if law.when == When::OverTime => Leads::Nowhere,
        Form::Resists(_) | Form::Passes { .. } | Form::Feeds { .. } | Form::Holds(_) | Form::Switches { .. } => Leads::Second,
        Form::Drives { .. } => Leads::Any,
        Form::Stores(_) | Form::Coils(_) | Form::Follows | Form::Takes(_) | Form::Converts { .. } => Leads::Nowhere,
    }
}

/// In which of the states that the model declares something holds an island. While nothing does it is not solved, and what
/// parts take from it or give to it is nought, in every island.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Holding {
    Always,
    /// It depends on a switch or a channel. An island that shares a load with it must reckon with the load and without.
    Sometimes,
    Never,
}

/// One island needs the answer of another before its own: a regulator takes at its input what its output gave.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Reading {
    pub reader: u32,
    pub read: u32,
    pub regulator: u32,
}

/// An order in which each comes after what it reads. Or the regulators of a circle of readings.
pub(crate) fn order(count: usize, readings: &[Reading]) -> Result<Vec<u32>, Vec<u32>> {
    let mut is_done = vec![false; count];
    let mut order = Vec::with_capacity(count);
    while order.len() < count {
        let is_ready = |at: &usize| !is_done[*at] && readings.iter().all(|one| one.reader as usize != *at || is_done[one.read as usize]);
        match (0..count).find(is_ready) {
            Some(next) => {
                is_done[next] = true;
                order.push(next as u32);
            }
            None => return Err(circle(&is_done, readings)),
        }
    }
    Ok(order)
}

/// Every one that is left reads another that is left. Whoever goes on from one to the next for as many steps as there are
/// is on a circle.
fn circle(is_done: &[bool], readings: &[Reading]) -> Vec<u32> {
    let next = |at: usize| readings.iter().find(|one| one.reader as usize == at && !is_done[one.read as usize]);
    let mut at = is_done.iter().position(|is_done| !is_done).unwrap_or(0);
    for _ in 0..is_done.len() {
        at = next(at).map_or(at, |one| one.read as usize);
    }
    let start = at;
    let mut circle = Vec::with_capacity(is_done.len());
    for _ in 0..is_done.len() {
        let Some(one) = next(at) else { break };
        circle.push(one.regulator);
        at = one.read as usize;
        if at == start {
            break;
        }
    }
    circle
}

/// What islands are found from.
struct Ground {
    ties: Vec<Tie>,
    held: Vec<bool>,
}

fn ground(circuit: &Circuit, sets: &Sets, laws: &[Law]) -> Ground {
    let metals = sets.metal.iter().map(|metal| *metal as usize + 1).max().unwrap_or(0);
    let ties: Vec<Tie> = laws.iter().map(|law| Tie { ends: ends(law).map(|pin| sets.metal[pin as usize]), sort: law.sort }).collect();
    let held = held(metals, circuit.ground.map(|pin| sets.metal[pin as usize]), &ties);
    Ground { ties, held }
}

fn add(list: &mut Vec<u32>, one: u32) {
    if let Err(place) = list.binary_search(&one) {
        list.insert(place, one);
    }
}

/// The island of each metal, numbered in the order of their first laws. A metal that is held is in none, and neither is a
/// set that no law touches: an empty strip of a breadboard. `group` is from `together`.
pub(crate) fn homes(held: &[bool], group: &[u32], ties: &[Tie]) -> Vec<Option<u32>> {
    let mut of_group: Vec<Option<u32>> = vec![None; held.len()];
    let mut count = 0;
    for end in ties.iter().flat_map(|tie| tie.ends) {
        let place = &mut of_group[group[end as usize] as usize];
        if !held[end as usize] && place.is_none() {
            *place = Some(count);
            count += 1;
        }
    }
    let mut homes = vec![None; held.len()];
    for metal in 0..held.len() {
        if !held[metal] {
            homes[metal] = of_group[group[metal] as usize];
        }
    }
    homes
}

/// Whether what a law takes at the metal of a regulator's output counts as given by the regulator. The regulator's own laws
/// do not, and neither do those of the module that it is inside when that states its draw, or of what else is inside: the
/// draw is taken at the module's supply and covers its chip and its pins, so what a pin gives a signal does not come back
/// there a second time.
pub fn takes_from(circuit: &Circuit, regulator: u32, law: &Law) -> bool {
    let is_stated = |outer: &u32| circuit.parts[*outer as usize].draw.is_some();
    let is_covered = |outer: u32| outer == law.part || circuit.parts[law.part as usize].inside == Some(outer);
    law.part != regulator && !circuit.parts[regulator as usize].inside.filter(is_stated).is_some_and(is_covered)
}

/// Whether a solve of what settles has anything to do in an island. An unused pad has its own capacitance and nothing
/// else: such an island has no volts to ask for, and that nothing holds it is no fault.
pub fn settles(laws: &[Law], island: &Island) -> bool {
    island.laws.iter().any(|law| laws[*law as usize].when != When::OverTime)
}

/// The islands of a circuit over every state that it declares, each after those that it reads.
///
/// An island reads those that take something from a regulator whose input is in it. A regulator whose return is not held
/// has its return and its output in one island. That is no reading: the regulator is then a law inside that island.
pub fn islands(circuit: &Circuit, sets: &Sets, laws: &[Law]) -> Result<Vec<Island>, Circle> {
    let Ground { ties, held } = ground(circuit, sets, laws);
    let homes = homes(&held, &together(&held, &ties), &ties);
    let count = homes.iter().flatten().max().map_or(0, |last| *last as usize + 1);
    let none = Island { metals: Vec::new(), laws: Vec::new(), held: Vec::new(), reads: Vec::new(), is_held: false };
    let mut found = vec![none; count];
    for (metal, home) in homes.iter().enumerate() {
        if let Some(home) = home {
            found[*home as usize].metals.push(metal as u32);
        }
    }
    for (at, tie) in ties.iter().enumerate() {
        for home in tie.ends.iter().filter_map(|end| homes[*end as usize]) {
            let island = &mut found[home as usize];
            add(&mut island.laws, at as u32);
            tie.ends.iter().filter(|end| held[**end as usize]).for_each(|end| add(&mut island.held, *end));
        }
    }
    let leads: Vec<Leads> = laws.iter().map(|law| leads_unarmed(circuit, law)).collect();
    let is_reached = reached(&held, &ties, &leads);
    for island in &mut found {
        island.is_held = island.metals.iter().all(|metal| is_reached[*metal as usize]);
    }

    let mut readings = Vec::new();
    for (at, law) in laws.iter().enumerate().filter(|(_, law)| matches!(law.form, Form::Converts { .. })) {
        let is_output = |other: &Law| other.part == law.part && matches!(other.form, Form::Holds(_));
        for (gives, _) in ties.iter().zip(laws).filter(|(_, other)| is_output(other)) {
            let [output, ..] = gives.ends;
            let [input, back, _] = ties[at].ends;
            for (end, is_input) in [(input, true), (back, false)] {
                let Some(reader) = homes[end as usize] else { continue };
                for (read, island) in found.iter().enumerate() {
                    let is_at = |place: &u32| ties[*place as usize].ends.contains(&output) && takes_from(circuit, law.part, &laws[*place as usize]);
                    if island.laws.iter().any(is_at) && (is_input || read as u32 != reader) {
                        readings.push(Reading { reader, read: read as u32, regulator: law.part });
                    }
                }
            }
        }
    }
    let order = order(found.len(), &readings).map_err(|regulators| Circle { regulators })?;
    let mut place = vec![0; found.len()];
    for (to, from) in order.iter().enumerate() {
        place[*from as usize] = to as u32;
    }
    for one in &readings {
        add(&mut found[one.reader as usize].reads, place[one.read as usize]);
    }
    Ok(order.iter().map(|from| found[*from as usize].clone()).collect())
}

/// Which metals have volts that are given, one for each metal.
pub fn held_metals(circuit: &Circuit, sets: &Sets, laws: &[Law]) -> Vec<bool> {
    ground(circuit, sets, laws).held
}

/// Whether something holds an island in one state: each of its metals reaches a held one. `leads` says how each law stands
/// in that state. A solve asks this first.
pub fn is_held_in(circuit: &Circuit, sets: &Sets, laws: &[Law], island: &Island, leads: impl Fn(&Law) -> Leads) -> bool {
    let Ground { ties, held } = ground(circuit, sets, laws);
    let leads: Vec<Leads> = laws.iter().map(leads).collect();
    let is_reached = reached(&held, &ties, &leads);
    island.metals.iter().all(|metal| is_reached[*metal as usize])
}

/// For each island, in which states something holds it.
pub fn holdings(circuit: &Circuit, sets: &Sets, laws: &[Law], islands: &[Island]) -> Vec<Holding> {
    let Ground { ties, held } = ground(circuit, sets, laws);
    let leads: Vec<Leads> = laws.iter().map(leads_ever).collect();
    let is_reached = reached(&held, &ties, &leads);
    islands
        .iter()
        .map(|island| match island.metals.iter().all(|metal| is_reached[*metal as usize]) {
            _ if island.is_held => Holding::Always,
            true => Holding::Sometimes,
            false => Holding::Never,
        })
        .collect()
}

// ---- What a name is made from

/// One line of what a name is made from: what it says, and which sets its ends are in. A set's number means nothing but
/// that two ends with the same one are in the same set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Row<K> {
    pub key: K,
    pub ends: [u32; 3],
}

/// Puts the lines into the one order that does not depend on the file, and numbers the sets as they come. Two lists of
/// lines come out alike exactly when they have the same lines and tie the same ends. Lines that say the same must have the
/// same ends.
pub(crate) fn settle<K: Ord>(rows: &mut [Row<K>]) {
    arrange(rows, |row| &row.key);
    renumber(rows.iter_mut().flat_map(|row| row.ends.iter_mut()));
}

/// Puts things in the order of what they say.
pub(crate) fn arrange<T, K: Ord>(rows: &mut [T], key: impl Fn(&T) -> &K) {
    rows.sort_by(|one, other| key(one).cmp(key(other)));
}

/// Numbers sets from nought in the order in which they first come.
pub(crate) fn renumber<'a>(ends: impl Iterator<Item = &'a mut u32>) {
    let mut seen: Vec<u32> = Vec::new();
    for end in ends {
        let place = seen.iter().position(|one| one == end).unwrap_or(seen.len());
        if place == seen.len() {
            seen.push(*end);
        }
        *end = place as u32;
    }
}

/// How a pin is called in a name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Called {
    Number(u32),
    /// Another pin of the part has this number too, so its own name is said beside it.
    NumberAndName(u32),
    Name,
}

/// A pin is its number when it has one, whatever the other pins of its part have (ELC-D7).
pub fn called(circuit: &Circuit, pin: u32) -> Called {
    let one = &circuit.pins[pin as usize];
    let part = &circuit.parts[one.part as usize];
    match one.number {
        None => Called::Name,
        Some(number) => {
            let mut others = (part.first_pin..part.first_pin + part.pins).filter(|other| *other != pin);
            let is_shared = others.any(|other| circuit.pins[other as usize].number == Some(number));
            if is_shared { Called::NumberAndName(number) } else { Called::Number(number) }
        }
    }
}

/// Names the islands in their order. Each is handed the names of those that it reads.
pub fn name_in_order<N: Copy>(islands: &[Island], mut name: impl FnMut(usize, &Island, &[N]) -> N) -> Vec<N> {
    let mut names: Vec<N> = Vec::with_capacity(islands.len());
    for (at, island) in islands.iter().enumerate() {
        let read: Vec<N> = island.reads.iter().map(|read| names[*read as usize]).collect();
        names.push(name(at, island, &read));
    }
    names
}

// ---- Placing. Places are millimetres in the frame of the board, whose holes open towards Z.

/// How far a pin may stand from the middle of its hole, across, and below and above its top.
const ACROSS: f64 = 0.6;
const BELOW: f64 = 0.5;
const ABOVE: f64 = 4.0;

/// Whether a pin stands over a hole, so that it is in it.
pub fn is_over(pin: [f64; 3], hole: [f64; 3]) -> bool {
    is_within(pin[0], hole[0], ACROSS, ACROSS) && is_within(pin[1], hole[1], ACROSS, ACROSS) && is_within(pin[2], hole[2], BELOW, ABOVE)
}

pub(crate) fn is_within(at: f64, of: f64, below: f64, above: f64) -> bool {
    at - of >= -below && at - of <= above
}

/// Where a part goes, when one of its pins is to be in a hole: by so much from where it is. It is not turned.
pub fn shift(pin: [f64; 3], hole: [f64; 3]) -> [f64; 3] {
    [hole[0] - pin[0], hole[1] - pin[1], hole[2] - pin[2]]
}

/// Which hole each pin of a part is in, from where they stand. One that stands over none is handed out alone.
pub fn seat(pins: &[(u32, [f64; 3])], holes: &[(u32, [f64; 3])], mut take: impl FnMut(u32, Option<u32>)) {
    for (pin, at) in pins {
        take(*pin, holes.iter().find(|(_, hole)| is_over(*at, *hole)).map(|(hole, _)| *hole));
    }
}

/// Whether a part lies over the hole: between the outermost of its own pins, so that no wire gets there.
pub fn is_covered(hole: [f64; 3], pins: &[[f64; 3]]) -> bool {
    let is_between = |axis: usize| {
        pins.iter().any(|pin| pin[axis] <= hole[axis] + ACROSS) && pins.iter().any(|pin| pin[axis] >= hole[axis] - ACROSS)
    };
    is_between(0) && is_between(1)
}

fn kind_at(circuit: &Circuit, pin: u32) -> Kind {
    circuit.parts[circuit.pins[pin as usize].part as usize].kind
}

/// Whether something is in this pin, or it is in something.
pub fn is_taken(circuit: &Circuit, pin: u32) -> bool {
    circuit.joins.iter().any(|join| join.by == By::Seat && (join.a == pin || join.b == pin))
}

/// Whether a wire's end in `pin` joins what `to` is on. A hole that is named is that hole and no other. A pin of a part that
/// touches holes is reached by any of those. One that touches none is loose, and takes the end itself.
pub fn is_place(circuit: &Circuit, metal: &[u32], to: u32, pin: u32) -> bool {
    let is_hole = |pin: u32| kind_at(circuit, pin) == Kind::Breadboard;
    let is_with = |pin: u32| metal[pin as usize] == metal[to as usize];
    if pin == to {
        return is_hole(to) || !(0..circuit.pins.len() as u32).any(|other| is_with(other) && is_hole(other));
    }
    !is_hole(to) && is_hole(pin) && is_with(pin)
}

/// Why an end of a wire has no place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoEnd {
    /// Only the pin or the hole itself could take it, and something is in it.
    Taken,
    /// Only the hole itself could take it, and a part lies over it.
    Covered,
    /// It touches holes, and each is taken or lies under a part.
    Full,
}

/// Where a wire's end goes to join `to`: of the places that are free and that no part lies over, the one that is least `far`, and
/// the first of those as far. `used` is where the wire's other end is.
pub fn end_for(
    circuit: &Circuit,
    metal: &[u32],
    to: u32,
    used: Option<u32>,
    is_covered: impl Fn(u32) -> bool,
    far: impl Fn(u32) -> f64,
) -> Result<u32, NoEnd> {
    let is_full = |pin: u32| used == Some(pin) || is_taken(circuit, pin);
    let mut best: Option<(u32, f64)> = None;
    let mut has_others = false;
    for pin in 0..circuit.pins.len() as u32 {
        if !is_place(circuit, metal, to, pin) {
            continue;
        }
        has_others |= pin != to;
        if is_full(pin) || is_covered(pin) {
            continue;
        }
        let far = far(pin);
        if best.is_none_or(|(_, so_far)| far < so_far) {
            best = Some((pin, far));
        }
    }
    best.map(|(pin, _)| pin).ok_or(match (has_others, is_full(to)) {
        (true, _) => NoEnd::Full,
        (false, true) => NoEnd::Taken,
        (false, false) => NoEnd::Covered,
    })
}

/// What a wire between two metals is for, by the pins that are on either.
pub fn role_between(circuit: &Circuit, metal: &[u32], a: u32, b: u32) -> NetRole {
    let ends = [metal[a as usize], metal[b as usize]];
    role_of(circuit.pins.iter().zip(metal).filter(|(_, metal)| ends.contains(metal)).map(|(pin, _)| pin.role))
}

/// Whether a part is a wire that goes from the metal of the one pin to that of the other, whichever way round.
pub fn is_between(circuit: &Circuit, metal: &[u32], part: u32, a: u32, b: u32) -> bool {
    let wire = &circuit.parts[part as usize];
    if wire.kind != Kind::Wire || wire.pins < 2 {
        return false;
    }
    let [one, other] = [wire.first_pin, wire.first_pin + 1].map(|pin| metal[pin as usize]);
    let (a, b) = (metal[a as usize], metal[b as usize]);
    (one == a && other == b) || (one == b && other == a)
}

/// Which pin a person means, of those that their words fit. Each comes with how well they fit and its metal. It is the first
/// of the best, and none when the best are not one metal: nobody guesses between two places in a circuit.
pub fn the_one(fits: &[(u8, u32)]) -> Option<usize> {
    let mut best: Option<usize> = None;
    let mut is_clear = true;
    for (at, (well, metal)) in fits.iter().enumerate() {
        match best.map(|best| fits[best]) {
            Some((so_far, _)) if *well < so_far => {}
            Some((so_far, one)) if *well == so_far => is_clear &= one == *metal,
            _ => (best, is_clear) = (Some(at), true),
        }
    }
    best.filter(|_| is_clear)
}

// ---- What is plugged where

/// What one part has in another.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Plug {
    pub part: u32,
    pub into: u32,
    /// The part's first pin that is in the other, by its number, and the one that it is in.
    pub first: [u32; 2],
    /// The last one. Where a part sits and which way round follows from the two.
    pub last: [u32; 2],
    /// How many there are.
    pub count: u32,
}

/// The two ends of a seat, first what is put in. A wire goes into anything, and anything into a breadboard.
pub fn put_in(circuit: &Circuit, join: &Join) -> [u32; 2] {
    let rank = |pin: u32| match circuit.parts[circuit.pins[pin as usize].part as usize].kind {
        Kind::Wire => 0,
        Kind::Breadboard => 2,
        _ => 1,
    };
    if rank(join.a) <= rank(join.b) { [join.a, join.b] } else { [join.b, join.a] }
}

/// Counts one more seat, `one`, in the line of its two parts. `number` is a pin's place among those of its part.
pub(crate) fn plug(lines: &mut Vec<Plug>, one: Plug, number: impl Fn(u32) -> Option<u32>) {
    let place = |[pin, _]: [u32; 2]| (number(pin), pin);
    match lines.iter_mut().find(|line| line.part == one.part && line.into == one.into) {
        Some(line) => {
            line.count += one.count;
            if place(one.first) < place(line.first) {
                line.first = one.first;
            }
            if place(one.last) >= place(line.last) {
                line.last = one.last;
            }
        }
        None => lines.push(one),
    }
}

/// The list that a person holds against the bench: parts first and wires after them, each as the file's seats come. Every
/// seat of the circuit is counted in exactly one line.
pub fn plugged(circuit: &Circuit) -> Vec<Plug> {
    let part = |pin: u32| circuit.pins[pin as usize].part;
    let mut lines: Vec<Plug> = Vec::new();
    for is_wire in [false, true] {
        for join in circuit.joins.iter().filter(|join| join.by == By::Seat) {
            let pair = put_in(circuit, join);
            let one = Plug { part: part(pair[0]), into: part(pair[1]), first: pair, last: pair, count: 1 };
            if (circuit.parts[one.part as usize].kind == Kind::Wire) == is_wire {
                plug(&mut lines, one, |pin| circuit.pins[pin as usize].number);
            }
        }
    }
    lines
}

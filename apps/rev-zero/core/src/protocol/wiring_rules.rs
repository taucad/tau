//! The rules of wiring, each a function of the plain circuit, of what touches in it and of its laws.
//!
//! `rule` answers for one rule, `safety` for the four that decide whether a board may move something, and `sentence` says
//! to a person what was found. `bounds` says how many volts each metal can have, without a solve.
//!
//! **A rule of safety never passes what it does not know.** What it cannot say is `Stands::NotKnown`, which does not arm.
//!
//! Every function takes for given what the reader holds: a pin or a part that is named is in its list. The sets come from
//! `wiring.rs`. Nothing here loops until something happens: each loop is over a list, or over a count that was fixed before
//! it, so each function ends for every circuit. Proved in `proofs/src/wiring_rules.rs`: that none reaches outside a list, what
//! a rule of safety has seen when it passes, and that `logic-supply` finds exactly what a way leads to. The theorems of any
//! size, of the bound and of ways, are in `specs/wiring/Bound.lean`.
//!
//! # The bound
//!
//! It is meant to hold in every declared state at once (every switch either way, every channel unarmed, low or high, every range
//! anywhere), and it errs only to the careful side: what it cannot say is `None`, and `None` does not arm a board.
//!
//! Everything in a circuit but a source and a regulator only takes up power: through a resistor, a diode, a switch, a
//! driven pin's resistance and whatever a part uses up, current goes from the higher end to the lower. A part that uses
//! current up (a `Takes` whose least is not below nought) takes it only while its first end is above its second. So the metals
//! above any level `c`, where `c` is at or above every held metal that they reach, lose through the laws at their rim
//! exactly what is put into them from elsewhere, and no single law at the rim carries more than that. Along a way of
//! resistors from a held metal to `x` the volts therefore rise by at most `put in` x `ohms`:
//!
//! ```text
//! least held - taken out x ohms(x)  <=  volts of x  <=  greatest held + put in x ohms(x)
//! ```
//!
//! It is worked out twice, and both are true, so the nearer one counts.
//!
//! - **By islands.** Metals that edges join. What a part uses up counts as put into the island at its `b` end and
//!   taken out at its `a` end, at its most.
//! - **By groups.** Islands that are also joined by what parts use up. Such a law is then one more thing that only takes
//!   up power, and only a current that is given back (a `Takes` whose least is below nought) is put in or taken out.
//!
//! What is not bounded, on the side that needs it:
//!
//! - a side on which something is put in or taken out, without a way of resistors alone;
//! - a side on which nothing is given, and nothing keeps the metal there in every state: a way of resistors, a diode
//!   towards a held metal in the direction that holds that side, or by groups a part that always takes some current.
//!   Nothing holds such a metal when a switch is open, and the model does not say where it then stands;
//! - an island with a coil, a transistor, a motor, a capacitor between two metals of which neither is held by the ground
//!   or a source, a source whose minus is on a regulator's output, or a regulator whose return is there or is not held;
//! - an island with a source of its own that has another way beside it (below);
//! - a `Converts` law by islands, since what a regulator takes is a kept answer. By groups it is only used up.
//!
//! A way never leads through a switch, which may be open, nor through a driven pin whose channel is `Open` while unarmed
//! or whose two rails are not both held. A potentiometer's half counts as the whole, since a hand turns it without an
//! edit. A capacitor from a metal to the ground or to a source puts that held metal at the island's rim: when the
//! source comes on, the metal starts there. So the bound is of what settles and of such capacitors.
//!
//! **A source whose minus is not held**, as that of a servo with a supply of its own, whose minus a jumper joins to the
//! ground. Take away the source, and what hangs on its plus and what hangs on its minus fall apart, or the island is not
//! known. Count the volts on the plus side from the source's volts up: then every law has the same volts across it as before,
//! and the source is a join, which carries what it likes and lifts nothing. So the bound holds there, with each held metal at
//! its volts as seen from that side. It is worked out by islands alone, because what a part takes from the plus to the minus
//! is a given current there and no law between the two sides. A capacitor right across the source can start empty, and
//! then the source gives anything from nought up.
//!
//! A metal that a regulator holds can be lifted: a regulator gives current and takes none. Its most is the greatest of
//! its own most and of every other held metal at the rim of an island that it stands at, or that an edge ties to it. That
//! is right as long as what those islands can put in is less than what hangs on the rail, which the model has only as
//! the least draw of the module that the regulator is inside, brought to the rail ([`takes_at_rail`]). It hangs there only
//! where the module is fed in every declared state ([`is_fed`]). Otherwise the rail's most is not known. Its least is its
//! return's.
//!
//! **The controller is taken to run and to hold its program.** A channel that is `low` or `high` while unarmed counts as
//! driven. A board that has just started, that waits for its firmware, or that holds no program drives nothing, and the bound
//! says nothing of a pin that only its driver holds then. Its pads pull down until they are driven, which the model
//! does not have yet.

use super::circuit::{
    Bound, By, Circuit, Finding, Form, Kind, Law, Part, Pin, Pull, Regulator, Role, Rule, Sets, Sort, Source, Stands, Unarmed, Way, back_of, is_driven, is_reading,
};

/// What a law is to the bound.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Tie {
    /// So many ohms at their most. A way.
    Ohms(f64),
    /// A diode from `a` to `b`. It carries some current whenever `a` is above `b`, and none the other way: so it keeps
    /// `a` from standing above `b` and `b` from standing below `a`, and no more. It is no way of resistors.
    Passes,
    /// It takes up power and may not conduct: a switch, a driven pin that may be open.
    Loose,
    /// Nothing is known of an island that has it.
    Beyond,
}

pub(crate) struct Edge {
    pub(crate) a: usize,
    pub(crate) b: usize,
    pub(crate) tie: Tie,
}

/// A current that is given: at most `most` out of `a` and into `b`, and at most `back` the other way.
pub(crate) struct Given {
    pub(crate) a: usize,
    pub(crate) b: usize,
    pub(crate) most: f64,
    pub(crate) back: f64,
    /// It takes some current whenever `a` is above `b`: its least is above nought.
    pub(crate) is_sure: bool,
}

pub(crate) struct Graph {
    /// For each node its volts when it is held. Nodes are the metals, and after them the inside of each source that has
    /// ohms.
    pub(crate) held: Vec<Option<[f64; 2]>>,
    /// Held by a regulator: the law, and its own range.
    pub(crate) lifted: Vec<Option<(usize, [f64; 2])>>,
    pub(crate) edges: Vec<Edge>,
    pub(crate) given: Vec<Given>,
    /// A capacitor to the ground or to a source: the metal, and the held node that is then at its rim.
    pub(crate) starts: Vec<(usize, usize)>,
    /// Sources whose minus is not held. None of their ends is held.
    pub(crate) lifts: Vec<Lift>,
}

/// A source whose minus is not held: `top` is its inside and stands by `volts` over `minus`, whatever current flows.
pub(crate) struct Lift {
    pub(crate) top: usize,
    pub(crate) minus: usize,
    pub(crate) volts: [f64; 2],
}

/// Makes one class of two. A class is the label that its members share.
pub(crate) fn unite(class: &mut [usize], a: usize, b: usize) {
    let (from, to) = (class[a], class[b]);
    for label in class.iter_mut() {
        if *label == from {
            *label = to;
        }
    }
}

/// Metals that are not held, and edges between them: by islands. With what parts use up as well: by groups.
pub(crate) fn classes(graph: &Graph, is_grouped: bool) -> Vec<usize> {
    let mut class: Vec<usize> = (0..graph.held.len()).collect();
    let is_free = |node: usize| graph.held[node].is_none();
    for edge in &graph.edges {
        if is_free(edge.a) && is_free(edge.b) {
            unite(&mut class, edge.a, edge.b);
        }
    }
    if is_grouped {
        for given in &graph.given {
            if is_free(given.a) && is_free(given.b) {
                unite(&mut class, given.a, given.b);
            }
        }
    }
    class
}

pub(crate) fn wider(old: Option<[f64; 2]>, new: [f64; 2]) -> [f64; 2] {
    match old {
        Some(old) => [old[0].min(new[0]), old[1].max(new[1])],
        None => new,
    }
}

/// What the module of a regulator takes at least from the regulator's rail while the module is fed, when its supply is on the
/// regulator's input: the module's least draw without the regulator's own, brought to the rail by the regulator's way. A
/// switching one gives its rail no less than the power of its least input, by its least efficiency.
pub fn takes_at_rail(circuit: &Circuit, metal: &[u32], law: &Law) -> f64 {
    let part = &circuit.parts[law.part as usize];
    let (Some(outer), Some(regulator)) = (part.inside, part.regulator) else { return 0.0 };
    let outer = &circuit.parts[outer as usize];
    let (Some(supply), Some(draw)) = (outer.supply, outer.draw) else { return 0.0 };
    if metal[supply as usize] != metal[regulator.input as usize] {
        return 0.0;
    }
    let through = (draw[0] - regulator.own.most).max(0.0);
    match (regulator.way, regulator.efficiency_least) {
        (Way::Linear, _) => through,
        (Way::Switching, Some(efficiency)) => through * regulator.input_least * efficiency / regulator.volts.most,
        (Way::Switching, None) => 0.0,
    }
}

/// Marks every metal that one of these ties leads to from a marked one, either way. None goes on from a metal of `ends`.
fn spread(ties: &[(usize, usize, bool)], is_in: &mut [bool], ends: &[bool]) {
    for _ in 0..is_in.len() {
        let mut is_more = false;
        for (a, b, is_tie) in ties {
            if *is_tie && is_in[*a] != is_in[*b] && !(ends[*a] && is_in[*a]) && !(ends[*b] && is_in[*b]) {
                (is_in[*a], is_in[*b], is_more) = (true, true, true);
            }
        }
        if !is_more {
            break;
        }
    }
}

/// Whether a supply always comes through a law from its first end to its second, and from its second to its first. Never
/// through what may be open or what a program drives, and not through a knob, which a hand turns.
pub(crate) fn always_leads(form: &Form, kind: Kind) -> [bool; 2] {
    match form {
        Form::Resists(_) => [kind != Kind::Potentiometer; 2],
        Form::Passes { .. } => [true, false],
        _ => [false; 2],
    }
}

/// Whether a regulator's input has at least what the regulator needs in every declared state.
///
/// Resistors, and diodes in their forward direction, lead to it from the one source on the ground that it can get anything
/// from, with no switch and no driven pin between. And enough is left there when all that anything takes comes through
/// each resistance of that way: every part at its most, and every resistor to the ground at the source's most volts, as if
/// each diode, switch and knob between it and either were a join.
pub(crate) fn is_fed(circuit: &Circuit, metal: &[u32], laws: &[Law], regulator: &Regulator) -> bool {
    let of = |pin: u32| metal[pin as usize] as usize;
    let Some(ground) = circuit.ground.map(of) else { return false };
    let input = of(regulator.input);
    if of(regulator.back) != ground || input == ground {
        return false;
    }
    let is_knob = |law: &Law| circuit.parts[law.part as usize].kind == Kind::Potentiometer;
    let joins = |law: &Law| matches!(law.form, Form::Passes { .. } | Form::Switches { .. } | Form::Coils(_) | Form::Follows) || is_knob(law);
    let none = vec![false; metal.len()];
    let (mut is_low, mut is_near) = (none.clone(), none.clone());
    (is_low[ground], is_near[input]) = (true, true);
    let ties: Vec<_> = laws.iter().map(|law| (of(law.a), of(law.b), joins(law))).collect();
    spread(&ties, &mut is_low, &none);
    if is_low[input] {
        return false;
    }
    let ties: Vec<_> = laws.iter().map(|law| (of(law.a), of(law.b), joins(law) || matches!(law.form, Form::Resists(_) | Form::Drives { .. }))).collect();
    spread(&ties, &mut is_near, &is_low);
    // The one source.
    let (mut sources, mut most) = (0, 0.0);
    for law in laws {
        if let Form::Feeds { volts, .. } = law.form {
            if is_near[of(law.a)] || (is_near[of(law.b)] && !is_low[of(law.b)]) {
                (sources, most) = (sources + 1, volts.most);
            }
        }
    }
    if sources != 1 {
        return false;
    }
    let mut amperes = 0.0;
    for law in laws {
        let does_end = |other: u32| (is_near[of(law.a)] && !is_low[of(law.a)] && is_low[of(other)]) || (is_low[of(law.a)] && is_near[of(other)] && !is_low[of(other)]);
        amperes += match law.form {
            Form::Takes([_, most]) => most.max(0.0),
            Form::Converts { way, efficiency_least, own } => {
                let most = circuit.parts[law.part as usize].regulator.and_then(|one| Some((one, one.current_most?)));
                match (way, most, efficiency_least) {
                    (Way::Linear, Some((_, most)), _) => most + own.most,
                    (Way::Switching, Some((one, most)), Some(efficiency)) => most * one.volts.most / (one.input_least * efficiency) + own.most,
                    _ => f64::INFINITY,
                }
            }
            Form::Resists(ohms) if does_end(law.b) => most / ohms.least,
            Form::Drives { ohms, low } if does_end(low) => most / ohms.least,
            _ => 0.0,
        };
    }
    // For each metal the least that it has, where that is known. Each round takes the way one metal further.
    let mut has: Vec<Option<f64>> = vec![None; metal.len()];
    for _ in 0..=metal.len() {
        let mut is_more = false;
        for law in laws {
            let (a, b) = (of(law.a), of(law.b));
            let drop = match law.form {
                Form::Resists(ohms) => ohms.most * amperes,
                Form::Passes { volts, .. } => volts.most,
                _ => 0.0,
            };
            let [on, back] = always_leads(&law.form, circuit.parts[law.part as usize].kind);
            let from_source = match law.form {
                Form::Feeds { volts, ohms } if b == ground => Some((a, volts.least - ohms.most * amperes)),
                _ => None,
            };
            let steps = [from_source, has[a].filter(|_| on).map(|volts| (b, volts - drop)), has[b].filter(|_| back).map(|volts| (a, volts - drop))];
            for (to, volts) in steps.into_iter().flatten() {
                // A number that is none is not enough.
                if !is_low[to] && volts >= regulator.input_least && has[to].is_none_or(|known| volts > known) {
                    (has[to], is_more) = (Some(volts), true);
                }
            }
        }
        if !is_more {
            break;
        }
    }
    has[input].is_some()
}

/// What always hangs on the rail of a regulator: nought unless it is fed in every declared state.
pub fn hangs_on(circuit: &Circuit, metal: &[u32], laws: &[Law], law: &Law) -> f64 {
    let least = takes_at_rail(circuit, metal, law);
    let is_fed = least > 0.0 && circuit.parts[law.part as usize].regulator.is_some_and(|regulator| is_fed(circuit, metal, laws, &regulator));
    if is_fed { least } else { 0.0 }
}

/// What the laws hold.
pub(crate) struct Held {
    /// The metals and nothing else yet, with what is held and what a regulator holds, as in [`Graph`].
    pub(crate) graph: Graph,
    /// For each metal, whether a regulator holds it. It can be lifted, so nothing stands on it: a source or a regulator whose
    /// minus or return is there holds nothing that this bound knows.
    pub(crate) is_rail: Vec<bool>,
    /// For each law, whether it is a hold that found what is under it.
    pub(crate) is_done: Vec<bool>,
}

/// What is held, from the ground outward. A hold on a metal that is held already makes its range wider.
pub(crate) fn held(circuit: &Circuit, metals: usize, metal: &[u32], laws: &[Law]) -> Held {
    let of = |pin: u32| metal[pin as usize] as usize;
    let mut held: Vec<Option<[f64; 2]>> = vec![None; metals];
    let mut lifted = vec![None; metals];
    if let Some(ground) = circuit.ground {
        held[of(ground)] = Some([0.0, 0.0]);
    }
    let mut is_rail = vec![false; metals];
    for law in laws {
        if let Form::Holds(_) = law.form {
            is_rail[of(law.a)] = true;
        }
    }
    // Each round but the last does one law more. A law that no round reached holds nothing, which is not known in `add`.
    let mut is_done = vec![false; laws.len()];
    for _ in 0..laws.len() {
        let mut is_more = false;
        for (at, law) in laws.iter().enumerate() {
            if law.sort != Sort::Hold || is_done[at] || is_rail[of(law.b)] {
                continue;
            }
            let Some(under) = held[of(law.b)] else { continue };
            let range = match law.form {
                Form::Feeds { volts, .. } => [under[0] + volts.least, under[1] + volts.most],
                Form::Holds(volts) => {
                    lifted[of(law.a)] = Some((at, [under[0], under[1] + volts.most]));
                    [under[0], under[1] + volts.most]
                }
                _ => continue,
            };
            held[of(law.a)] = Some(wider(held[of(law.a)], range));
            (is_done[at], is_more) = (true, true);
        }
        if !is_more {
            break;
        }
    }
    let graph = Graph { held, lifted, edges: Vec::new(), given: Vec::new(), starts: Vec::new(), lifts: Vec::new() };
    Held { graph, is_rail, is_done }
}

/// Puts one law into the graph. `is_done`: it is a hold that found what is under it.
pub(crate) fn add(graph: &mut Graph, circuit: &Circuit, metal: &[u32], laws: &[Law], law: &Law, is_rail: &[bool], is_done: bool) {
    let of = |pin: u32| metal[pin as usize] as usize;
    let (a, b) = (of(law.a), of(law.b));
    let part = &circuit.parts[law.part as usize];
    // Another law from this one's metal to its other.
    let is_beside = |other: &Law| (of(other.a) == a && of(other.b) == b) || (of(other.a) == b && of(other.b) == a);
    let edge = |a, b, tie| Edge { a, b, tie };
    match law.form {
        Form::Resists(ohms) => {
            let whole = if part.kind == Kind::Potentiometer { part.resistance.map_or(ohms.most, |all| all.most) } else { ohms.most };
            graph.edges.push(edge(a, b, Tie::Ohms(whole)));
        }
        Form::Passes { .. } => graph.edges.push(edge(a, b, Tie::Passes)),
        Form::Switches { .. } => graph.edges.push(edge(a, b, Tie::Loose)),
        Form::Coils(_) | Form::Follows => graph.edges.push(edge(a, b, Tie::Beyond)),
        Form::Stores(_) => {
            let is_firm = |node: usize| graph.held[node].is_some() && graph.lifted[node].is_none();
            match (is_firm(a), is_firm(b)) {
                (true, true) => {}
                (true, false) if graph.held[b].is_none() => graph.starts.push((b, a)),
                (false, true) if graph.held[a].is_none() => graph.starts.push((a, b)),
                // From a rail to what is held: it starts there, and carries nothing once it has settled.
                (true, false) if graph.lifted[b].is_some() => graph.edges.push(edge(a, b, Tie::Loose)),
                (false, true) if graph.lifted[a].is_some() => graph.edges.push(edge(a, b, Tie::Loose)),
                // Right across a source of its own: the source counts from nought up, below.
                _ if laws.iter().any(|one| matches!(one.form, Form::Feeds { .. }) && is_beside(one)) => {}
                _ => graph.edges.push(edge(a, b, Tie::Beyond)),
            }
        }
        Form::Feeds { .. } | Form::Holds(_) if law.sort == Sort::Hold && is_done => {}
        Form::Holds(_) => graph.edges.push(edge(a, b, Tie::Beyond)),
        // Its minus stands on what can be lifted.
        Form::Feeds { .. } if is_rail[b] => graph.edges.push(edge(a, b, Tie::Beyond)),
        Form::Feeds { volts, ohms } => {
            // Its inside is one node more, held where its minus is.
            let top = graph.held.len();
            let own = [volts.least, volts.most];
            let under = graph.held[b];
            graph.held.push(under.map(|under| [under[0] + own[0], under[1] + own[1]]));
            graph.lifted.push(None);
            graph.edges.push(edge(a, top, Tie::Ohms(ohms.most)));
            if under.is_none() {
                let has_store = laws.iter().any(|one| matches!(one.form, Form::Stores(_)) && is_beside(one));
                graph.lifts.push(Lift { top, minus: b, volts: if has_store { wider(Some([0.0; 2]), own) } else { own } });
            }
        }
        Form::Drives { ohms, low } => {
            let low = of(low);
            let unarmed = circuit.channels.iter().find(|channel| channel.pin == law.a).map(|channel| channel.unarmed);
            let is_way = matches!(unarmed, Some(Unarmed::Low | Unarmed::High)) && graph.held[b].is_some() && graph.held[low].is_some();
            let tie = if is_way { Tie::Ohms(ohms.most) } else { Tie::Loose };
            graph.edges.push(edge(a, b, tie));
            graph.edges.push(edge(a, low, tie));
        }
        Form::Takes([least, most]) => {
            if part.kind == Kind::Motor {
                graph.edges.push(edge(a, b, Tie::Beyond));
            }
            graph.given.push(Given { a, b, most: most.max(0.0), back: (-least).max(0.0), is_sure: least > 0.0 && part.kind != Kind::Motor });
        }
        Form::Converts { .. } => graph.given.push(Given { a, b, most: f64::INFINITY, back: 0.0, is_sure: false }),
    }
}

/// How far a metal can stand beyond the held metals at its rim, on one side. Along resistors the volts move by what is
/// given times the ohms of the way. Without such a way (`ohms` is then without end) a side is known only where nothing is
/// given and something keeps the metal on that side.
pub(crate) fn side(given: f64, ohms: f64, is_kept: bool) -> Option<f64> {
    if ohms.is_finite() && (given == 0.0 || (given * ohms).is_finite()) {
        Some(given * ohms)
    } else if given == 0.0 && is_kept {
        Some(0.0)
    } else {
        None
    }
}

/// Whether one limit of a pin holds against the most or the least that the pin can get. What is not known is no pass.
pub(crate) fn holds_limit(limit: f64, got: Option<f64>, is_most: bool) -> Stands {
    match got {
        Some(got) if (is_most && got <= limit) || (!is_most && got >= limit) => Stands::Passed,
        Some(_) => Stands::Failed,
        None => Stands::NotKnown,
    }
}

/// One way of working the bound out: with what parts use up as given currents (`is_grouped` false, by islands), or as
/// laws that only take up power (`is_grouped` true, by groups).
pub(crate) fn by(graph: &Graph, is_grouped: bool) -> Vec<Bound> {
    let nodes = graph.held.len();
    let is_free = |node: usize| graph.held[node].is_none();
    // Metals on one side of every source of its own, and then the sides together. A source whose ends are together already
    // has another way beside it, and nothing is known there. By groups nothing is known of what a source of its own feeds.
    let side_of = classes(graph, is_grouped);
    let mut class = side_of.clone();
    // Nodes that are beyond the bound, and so is what is in their class.
    let mut beyond = vec![false; nodes];
    for lift in &graph.lifts {
        if is_grouped || class[lift.top] == class[lift.minus] {
            (beyond[lift.top], beyond[lift.minus]) = (true, true);
        } else {
            unite(&mut class, lift.top, lift.minus);
        }
    }
    // For each class what is put in and taken out. And each held metal at a rim, with the metal that it is beside. A
    // neighbour that is not held is in this list with no range, so that the prover knows how long it is.
    let mut rim: Vec<(usize, Option<[f64; 2]>)> = Vec::new();
    let mut at_rim = |one: usize, other: usize| rim.push((one, if is_free(one) { graph.held[other] } else { None }));
    for edge in &graph.edges {
        for (one, other) in [(edge.a, edge.b), (edge.b, edge.a)] {
            beyond[one] |= edge.tie == Tie::Beyond;
            at_rim(one, other);
        }
    }
    for (free, held) in &graph.starts {
        at_rim(*free, *held);
    }
    let mut put_in = vec![0.0f64; nodes];
    let mut taken = vec![0.0f64; nodes];
    for given in &graph.given {
        let (most, back) = if is_grouped { (0.0, given.back) } else { (given.most, given.back) };
        for (one, other) in [(given.a, given.b), (given.b, given.a)] {
            if is_grouped {
                at_rim(one, other);
            }
        }
        if is_free(given.a) {
            taken[class[given.a]] += most;
            put_in[class[given.a]] += back;
        }
        if is_free(given.b) {
            put_in[class[given.b]] += most;
            taken[class[given.b]] += back;
        }
    }
    let mut is_beyond = vec![false; nodes];
    for node in 0..nodes {
        is_beyond[class[node]] |= beyond[node];
    }
    let (ohms, is_kept) = ways(graph, is_grouped);
    (0..nodes)
        .map(|node| {
            if let Some(range) = graph.held[node] {
                return Bound { least: Some(range[0]), most: Some(range[1]) };
            }
            if is_beyond[class[node]] {
                return Bound { least: None, most: None };
            }
            // The greatest and least of the held metals, as seen from this side of the sources of its class.
            let over = over(graph, &side_of, side_of[node]);
            let mut seen = None;
            for (free, range) in &rim {
                if let (Some(range), Some(over)) = (range, over[side_of[*free]]) {
                    seen = Some(wider(seen, [range[0] - over[1], range[1] - over[0]]));
                }
            }
            let Some(range) = seen else { return Bound { least: None, most: None } };
            Bound {
                least: side(taken[class[node]], ohms[node], is_kept[node][1]).map(|drop| range[0] - drop),
                most: side(put_in[class[node]], ohms[node], is_kept[node][0]).map(|rise| range[1] + rise),
            }
        })
        .collect()
}

/// By how much the volts of each side stand over those of the side `from`, through sources of their own. A side that no
/// chain of them leads to has none.
pub(crate) fn over(graph: &Graph, side_of: &[usize], from: usize) -> Vec<Option<[f64; 2]>> {
    let mut over = vec![None; side_of.len()];
    over[from] = Some([0.0; 2]);
    // The chain to a side goes through each source at most once.
    for _ in 0..graph.lifts.len() {
        for lift in &graph.lifts {
            let (top, minus) = (side_of[lift.top], side_of[lift.minus]);
            match (over[top], over[minus]) {
                (Some(known), None) => over[minus] = Some([known[0] - lift.volts[1], known[1] - lift.volts[0]]),
                (None, Some(known)) => over[top] = Some([known[0] + lift.volts[0], known[1] + lift.volts[1]]),
                _ => {}
            }
        }
    }
    over
}

/// The ohms from each metal to a held one, along resistors alone. And what keeps it, in every state, from standing above
/// every held metal at the rim (the first) and from standing below them all (the second): a way of resistors, a diode in the
/// right direction, and by groups a part that always takes some current. A source of its own is on the way as a join is.
///
/// A way that no round reached is one that is not known, so the bound errs to the careful side whatever the count.
pub(crate) fn ways(graph: &Graph, is_grouped: bool) -> (Vec<f64>, Vec<[bool; 2]>) {
    let nodes = graph.held.len();
    let is_free = |node: usize| graph.held[node].is_none();
    // A way ends at the first held metal: its ohms stay nought, so none goes on through one.
    let mut ohms: Vec<f64> = (0..nodes).map(|node| if is_free(node) { f64::INFINITY } else { 0.0 }).collect();
    let mut is_kept: Vec<[bool; 2]> = (0..nodes).map(|node| [!is_free(node); 2]).collect();
    // Each tie from its first end to its second: its ohms, and which side of the first the second keeps.
    let mut ties: Vec<(usize, usize, f64, [bool; 2])> = Vec::new();
    let mut tie = |a, b, through, is_kept: [bool; 2]| {
        ties.push((a, b, through, is_kept));
        ties.push((b, a, through, [is_kept[1], is_kept[0]]));
    };
    for edge in &graph.edges {
        match edge.tie {
            Tie::Ohms(through) => tie(edge.a, edge.b, through, [true; 2]),
            Tie::Passes => tie(edge.a, edge.b, f64::INFINITY, [true, false]),
            Tie::Loose | Tie::Beyond => tie(edge.a, edge.b, f64::INFINITY, [false; 2]),
        }
    }
    for lift in &graph.lifts {
        tie(lift.top, lift.minus, 0.0, [true; 2]);
    }
    for given in &graph.given {
        tie(given.a, given.b, f64::INFINITY, [is_grouped && given.is_sure, false]);
    }
    for _ in 0..nodes {
        let mut is_more = false;
        for (one, other, through, keeps) in &ties {
            if !is_free(*one) {
                continue;
            }
            for side in 0..2 {
                if keeps[side] && is_kept[*other][side] && !is_kept[*one][side] {
                    (is_kept[*one][side], is_more) = (true, true);
                }
            }
            if ohms[*other] + through < ohms[*one] {
                (ohms[*one], is_more) = (ohms[*other] + through, true);
            }
        }
        if !is_more {
            break;
        }
    }
    (ohms, is_kept)
}

/// The volts that each metal can have, in every declared state, counted from the ground. `metal` is [`Sets::metal`], and
/// the answer has one entry for each metal by its number. `laws` are all laws of the circuit.
///
/// [`Sets::metal`]: super::circuit::Sets
pub fn bounds(circuit: &Circuit, metal: &[u32], laws: &[Law]) -> Vec<Bound> {
    bounds_of(circuit, metal.iter().map(|at| *at as usize + 1).max().unwrap_or(0), metal, laws)
}

/// The same for so many metals. The prover asks this one, because it has to know the lengths of lists.
pub(crate) fn bounds_of(circuit: &Circuit, metals: usize, metal: &[u32], laws: &[Law]) -> Vec<Bound> {
    let Held { mut graph, is_rail, is_done } = held(circuit, metals, metal, laws);
    for (law, is_done) in laws.iter().zip(is_done) {
        add(&mut graph, circuit, metal, laws, law, &is_rail, is_done);
    }
    let class = classes(&graph, false);
    // A metal that a regulator holds is lifted by what stands beside it, which may itself be lifted. Each round takes a
    // lift one metal further, so after as many rounds as there are metals nothing changes. Were it otherwise, the rail
    // that still changes would not be known.
    for round in 0..=metals {
        let mut is_changed = false;
        for node in 0..metals {
            let Some(most) = lifted(circuit, metal, laws, &graph, &class, node) else { continue };
            let Some(now) = graph.held[node] else { continue };
            if most > now[1] {
                graph.held[node] = Some([now[0], if round < metals { most } else { f64::INFINITY }]);
                is_changed = true;
            }
        }
        if !is_changed {
            break;
        }
    }
    let (islands, groups) = (by(&graph, false), by(&graph, true));
    (0..metals)
        .map(|node| {
            let nearer = |a: Option<f64>, b: Option<f64>, is_most: bool| match (a, b) {
                (Some(a), Some(b)) => Some(if is_most { a.min(b) } else { a.max(b) }),
                (one, other) => one.or(other),
            };
            // A bound without end is none.
            Bound {
                least: nearer(islands[node].least, groups[node].least, false).filter(|least| least.is_finite()),
                most: nearer(islands[node].most, groups[node].most, true).filter(|most| most.is_finite()),
            }
        })
        .collect()
}

/// The most that a metal can be which a regulator holds: its own, or that of the greatest other held metal at the rim of an
/// island that it stands at or that an edge ties to it. Without end where that is not known.
pub(crate) fn lifted(circuit: &Circuit, metal: &[u32], laws: &[Law], graph: &Graph, class: &[usize], node: usize) -> Option<f64> {
    let (law, own) = graph.lifted[node]?;
    let is_free = |node: usize| graph.held[node].is_none();
    // The islands that it stands at.
    let mut is_beside = vec![false; graph.held.len()];
    for edge in &graph.edges {
        for (one, other) in [(edge.a, edge.b), (edge.b, edge.a)] {
            if one == node && is_free(other) {
                is_beside[class[other]] = true;
            }
        }
    }
    let is_there = |end: usize| is_free(end) && is_beside[class[end]];
    let mut most = own[1];
    let mut put_in = 0.0;
    // A source of its own in such an island could stand anywhere over the rail.
    let mut is_known = !graph.lifts.iter().any(|lift| is_there(lift.top) || is_there(lift.minus));
    for edge in &graph.edges {
        let ends = [edge.a, edge.b];
        if ends.contains(&node) || ends.iter().any(|end| is_there(*end)) {
            is_known &= edge.tie != Tie::Beyond;
            for end in ends.iter().filter(|end| **end != node) {
                most = graph.held[*end].map_or(most, |range| most.max(range[1]));
            }
        }
    }
    for (free, held) in &graph.starts {
        if is_there(*free) && *held != node {
            most = graph.held[*held].map_or(most, |range| most.max(range[1]));
        }
    }
    for given in &graph.given {
        for (end, much) in [(given.a, given.back), (given.b, given.most)] {
            if end == node || is_there(end) {
                put_in += much;
            }
        }
    }
    is_known &= put_in == 0.0 || put_in < hangs_on(circuit, metal, laws, &laws[law]);
    Some(if is_known { most } else { f64::INFINITY })
}

/// The rule of safety `survives`: no pin can be beyond the volts that it survives, in any declared state.
///
/// A pin's limits are counted from its part's return ([`back_of`]) where the part has one, and from the ground otherwise.
/// A pin whose metal is reached by no law of another part is passed by: nothing of the circuit gets to it.
pub fn survives(circuit: &Circuit, metal: &[u32], laws: &[Law]) -> (Stands, Vec<Finding>) {
    let all = bounds(circuit, metal, laws);
    let of = |pin: u32| metal[pin as usize] as usize;
    let mut found = Vec::new();
    let mut stands = Stands::Passed;
    for (place, pin) in circuit.pins.iter().enumerate() {
        let place = place as u32;
        if pin.survives == [None, None] {
            continue;
        }
        let is_reached = laws.iter().any(|law| {
            let low = if let Form::Drives { low, .. } = law.form { low } else { law.a };
            law.part != pin.part && [law.a, law.b, low].iter().any(|end| of(*end) == of(place))
        });
        if !is_reached {
            continue;
        }
        let back = back_of(&circuit.parts[pin.part as usize]).filter(|back| of(*back) != of(place));
        let own = all[of(place)];
        let under = back.map_or(Bound { least: Some(0.0), most: Some(0.0) }, |back| all[of(back)]);
        let is_same = back.is_none() && circuit.ground.is_some_and(|ground| of(ground) == of(place));
        let (least, most) = if is_same {
            (Some(0.0), Some(0.0))
        } else {
            (own.least.zip(under.most).map(|(own, under)| own - under), own.most.zip(under.least).map(|(own, under)| own - under))
        };
        for (limit, got, is_most) in [(pin.survives[0], least, false), (pin.survives[1], most, true)] {
            let Some(limit) = limit else { continue };
            match holds_limit(limit, got, is_most) {
                Stands::Passed => {}
                Stands::Failed => {
                    stands = Stands::Failed;
                    found.push(Finding { rule: Rule::Survives, pin: place, other: back, numbers: got.map(|got| [got, limit]) });
                }
                _ => {
                    if stands == Stands::Passed {
                        stands = Stands::NotKnown;
                    }
                    found.push(Finding { rule: Rule::Survives, pin: place, other: back, numbers: None });
                }
            }
        }
    }
    (stands, found)
}

// ---- The other rules

/// All rules. [`rule`] answers for each but `pin-current`, which needs the amperes of a solve: `pin_current.rs`, and
/// `electronics/pins.rs` which asks for all of them.
pub const RULES: [Rule; 13] = [
    Rule::OneDriver,
    Rule::Fed,
    Rule::Driven,
    Rule::LeftAlone,
    Rule::RightWay,
    Rule::LevelsKnown,
    Rule::Seated,
    Rule::UnarmedHeld,
    Rule::PinCurrent,
    Rule::LogicSupply,
    Rule::OneGround,
    Rule::Survives,
    Rule::LowVoltage,
];

/// The most volts that Rev0 works with (ELC-D21).
pub const MOST_VOLTS: f64 = 24.0;

/// How one rule stands for a circuit, and each place where it is broken or cannot be said. `laws` are all laws of it.
pub fn rule(rule: Rule, circuit: &Circuit, sets: &Sets, laws: &[Law]) -> (Stands, Vec<Finding>) {
    let mut found: Vec<Finding> = Vec::new();
    let mut stands = Stands::Passed;
    let mut take = |here: Stands, pin: u32, other: Option<u32>, numbers: Option<[f64; 2]>| {
        stands = worse(stands, here);
        let finding = Finding { rule, pin, other, numbers };
        if !found.contains(&finding) {
            found.push(finding);
        }
    };
    if rule == Rule::Survives {
        // What is meant and not built is not there to be judged.
        if !is_built(circuit) && !circuit.nets.is_empty() {
            if let Some(pin) = circuit.pins.iter().position(|pin| pin.survives != [None, None]) {
                take(Stands::NotKnown, pin as u32, None, None);
            }
        }
        for one in survives(circuit, &sets.metal, laws).1 {
            take(if one.numbers.is_some() { Stands::Failed } else { Stands::NotKnown }, one.pin, one.other, one.numbers);
        }
    } else if rule == Rule::LowVoltage {
        low_voltage(circuit, &sets.metal, &bounds(circuit, &sets.metal, laws), &mut take);
    } else {
        each_place(rule, circuit, &sets.touch, &mut take);
    }
    // The amperes of a pin are not worked out here.
    (if rule == Rule::PinCurrent { Stands::NotKnown } else { stands }, found)
}

/// Each place where a rule that reads only what touches is broken or cannot be said. The prover reads this one: it cannot
/// follow a list that grows.
pub(crate) fn each_place(rule: Rule, circuit: &Circuit, touch: &[u32], take: &mut impl Take) {
    match rule {
        Rule::OneDriver => one_driver(circuit, touch, take),
        Rule::Fed => fed(circuit, touch, take),
        Rule::Driven => driven(circuit, touch, take),
        Rule::LeftAlone => left_alone(circuit, touch, take),
        Rule::RightWay => right_way(circuit, touch, take),
        Rule::LevelsKnown => levels_known(circuit, touch, take),
        Rule::Seated => seated(circuit, take),
        Rule::UnarmedHeld => unarmed_held(circuit, touch, take),
        Rule::LogicSupply => logic_supply(circuit, touch, take),
        Rule::OneGround => one_ground(circuit, touch, take),
        Rule::PinCurrent | Rule::Survives | Rule::LowVoltage => {}
    }
}

/// The four rules of safety, in the order of `Bench::safety`.
pub fn safety(circuit: &Circuit, sets: &Sets, laws: &[Law]) -> [Stands; 4] {
    [Rule::LogicSupply, Rule::OneGround, Rule::Survives, Rule::LowVoltage].map(|one| rule(one, circuit, sets, laws).0)
}

/// Two answers together: broken counts before not known, and not known before passed.
pub(crate) fn worse(one: Stands, other: Stands) -> Stands {
    match (one, other) {
        (Stands::Failed, _) | (_, Stands::Failed) => Stands::Failed,
        (Stands::NotKnown, _) | (_, Stands::NotKnown) => Stands::NotKnown,
        _ => Stands::Passed,
    }
}

/// What a rule hands out for each place: how the rule stands there, the pin, another pin, and what it gets and may get.
pub(crate) trait Take: FnMut(Stands, u32, Option<u32>, Option<[f64; 2]>) {}
impl<T: FnMut(Stands, u32, Option<u32>, Option<[f64; 2]>)> Take for T {}

/// Whether anything is plugged or wired. A circuit of which only the meaning is written has nothing that could touch.
fn is_built(circuit: &Circuit) -> bool {
    circuit.joins.iter().any(|join| join.by == By::Seat) || circuit.parts.iter().any(|part| part.kind == Kind::Wire)
}

fn all_pins(circuit: &Circuit) -> impl Iterator<Item = (u32, &Pin)> + '_ {
    circuit.pins.iter().enumerate().map(|(place, pin)| (place as u32, pin))
}

/// A pin that gives a supply or that a program or its part drives.
fn drives(circuit: &Circuit, pin: u32) -> bool {
    circuit.pins[pin as usize].role == Role::PowerOut || is_driven(circuit, pin)
}

/// For each set, whether something in it feeds what touches it.
fn feeding(circuit: &Circuit, touch: &[u32]) -> Vec<bool> {
    let mut with = sets_with(circuit, touch, |_, pin| matches!(pin.role, Role::PowerOut | Role::Power));
    for part in &circuit.parts {
        if let Some(source) = part.source.as_ref().filter(|source| source.is_present) {
            with[touch[source.plus as usize] as usize] = true;
        }
    }
    with
}

/// The sets whose volts something holds: a supply, or a ground. A signal goes no further than these.
fn rails(circuit: &Circuit, touch: &[u32]) -> Vec<bool> {
    let mut with = feeding(circuit, touch);
    for (set, pin) in touch.iter().zip(&circuit.pins) {
        with[*set as usize] |= pin.role == Role::Ground;
    }
    for part in &circuit.parts {
        if let Some(source) = &part.source {
            with[touch[source.minus as usize] as usize] = true;
        }
    }
    with
}

/// The rails, and the sets with a pin that pulls. A signal that comes to one of these does not float.
fn holding(circuit: &Circuit, touch: &[u32], rails: &[bool]) -> Vec<bool> {
    let mut with = rails.to_vec();
    for (set, pin) in touch.iter().zip(&circuit.pins) {
        with[*set as usize] |= pin.pull != Pull::None;
    }
    with
}

/// For each set, whether a pin in it is so. There are no more sets than pins, since each has one, and a list of this length
/// is one whose length the prover knows.
fn sets_with(circuit: &Circuit, touch: &[u32], is_so: impl Fn(u32, &Pin) -> bool) -> Vec<bool> {
    let mut with = vec![false; touch.len()];
    for (place, set) in touch.iter().enumerate() {
        with[*set as usize] |= is_so(place as u32, &circuit.pins[place]);
    }
    with
}

/// Whether a reached set is one of these.
fn meets(is_reached: &[bool], these: &[bool]) -> bool {
    is_reached.iter().zip(these).any(|(is_reached, is_one)| *is_reached && *is_one)
}

/// What a way goes on through, besides what touches.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Through {
    /// From a pin that takes a supply to what feeds it, as the circuit stands: a switch only when it is closed, and a diode
    /// only against its arrow.
    Feeding,
    /// Whatever could carry a supply in any state, whatever the ohms: a switch open or closed, a diode either way.
    Any,
    /// The same without what holds a current back.
    Stiff,
    /// The same as `Any`, and through a transistor, which may or may not carry it.
    Perhaps,
    /// What passes a signal on: resistors.
    Signal,
}

/// Hands out the ways through one part, each from a pin to a pin. What a part joins inside is no way: it touches.
///
/// A way of a supply never leads through a module or a chip, nor through a part inside one: the Pico's own diode and
/// regulator join its 5 V to its 3.3 V, and a servo on the 5 V is as it should be.
pub(crate) fn each_way(part: &Part, through: Through, mut take: impl FnMut(u32, u32)) {
    use Through::*;
    let is_supply = matches!(through, Any | Stiff | Perhaps);
    if is_supply && part.inside.is_some() {
        return;
    }
    let goes = match part.kind {
        Kind::Resistor => through != Stiff,
        Kind::Potentiometer | Kind::Led => matches!(through, Any | Perhaps) || (through == Signal && part.kind == Kind::Potentiometer),
        Kind::Fuse | Kind::Inductor => true,
        Kind::Switch | Kind::Button => is_supply || (through == Feeding && part.is_closed),
        Kind::Diode => is_supply,
        Kind::Transistor => through == Perhaps,
        _ => false,
    };
    // Between neighbours: of a knob and a transistor the first and the third with the second. None of these kinds has more.
    let first = part.first_pin;
    if goes && part.pins > 1 {
        take(first, first + 1);
        take(first + 1, first);
    }
    if goes && part.pins > 2 {
        take(first + 1, first + 2);
        take(first + 2, first + 1);
    }
    if through == Feeding && part.kind == Kind::Diode && part.pins > 1 {
        take(first + 1, first);
    }
    if is_supply {
        if let Some(source) = part.source.as_ref().filter(|source| source.is_present) {
            take(source.plus, source.minus);
            take(source.minus, source.plus);
        }
        if let (Kind::Servo | Kind::Motor, Some(actuator), true) = (part.kind, &part.actuator, through == Perhaps) {
            take(actuator.supply, actuator.back);
            take(actuator.back, actuator.supply);
        }
        if let Some(regulator) = &part.regulator {
            take(regulator.output, regulator.input);
        }
    }
}

/// The sets that a way leads to from the set `from`, itself among them. No way goes on from a set of `ends`.
pub(crate) fn reach(circuit: &Circuit, touch: &[u32], from: u32, through: Through, ends: &[bool]) -> Vec<bool> {
    let sets = ends.len();
    let mut is_reached = vec![false; sets];
    is_reached[from as usize] = true;
    // Each round but the last reaches one set more, so as many rounds as there are sets reach all.
    for _ in 0..sets {
        let mut is_more = false;
        for part in &circuit.parts {
            each_way(part, through, |a, b| {
                let (a, b) = (touch[a as usize] as usize, touch[b as usize] as usize);
                if is_reached[a] && !ends[a] && !is_reached[b] {
                    (is_reached[b], is_more) = (true, true);
                }
            });
        }
        if !is_more {
            break;
        }
    }
    is_reached
}

/// The first pin of a reached set that is so.
fn first(touch: &[u32], is_reached: &[bool], is_so: impl Fn(u32) -> bool) -> Option<u32> {
    let mut found = None;
    for (pin, set) in touch.iter().enumerate() {
        if found.is_none() && is_reached[*set as usize] && is_so(pin as u32) {
            found = Some(pin as u32);
        }
    }
    found
}

fn one_driver(circuit: &Circuit, touch: &[u32], take: &mut impl Take) {
    let mut driver: Vec<Option<u32>> = vec![None; touch.len()];
    for (place, set) in touch.iter().enumerate() {
        if drives(circuit, place as u32) {
            match driver[*set as usize] {
                Some(one) => take(Stands::Failed, one, Some(place as u32), None),
                None => driver[*set as usize] = Some(place as u32),
            }
        }
    }
}

fn fed(circuit: &Circuit, touch: &[u32], take: &mut impl Take) {
    let feeding = feeding(circuit, touch);
    let no_ends = vec![false; feeding.len()];
    for (place, set) in touch.iter().enumerate() {
        if circuit.pins[place].role == Role::PowerIn && !meets(&reach(circuit, touch, *set, Through::Feeding, &no_ends), &feeding) {
            take(Stands::Failed, place as u32, None, None);
        }
    }
}

/// An input comes, also through resistors, to a pin that drives, to a pull or to a rail.
fn driven(circuit: &Circuit, touch: &[u32], take: &mut impl Take) {
    let rails = rails(circuit, touch);
    let mut known = holding(circuit, touch, &rails);
    for (place, set) in touch.iter().enumerate() {
        known[*set as usize] |= drives(circuit, place as u32);
    }
    for (place, set) in touch.iter().enumerate() {
        if circuit.pins[place].role == Role::Input && !meets(&reach(circuit, touch, *set, Through::Signal, &rails), &known) {
            take(Stands::Failed, place as u32, None, None);
        }
    }
}

fn left_alone(circuit: &Circuit, touch: &[u32], take: &mut impl Take) {
    for (place, pin) in all_pins(circuit) {
        if pin.role != Role::NoConnect {
            continue;
        }
        // The hole that it sits in, and the strip behind that, are its seat.
        let is_seat = |part: u32| circuit.parts[pin.part as usize].seated_in == Some(part) || circuit.parts[part as usize].kind == Kind::Breadboard;
        let other = all_pins(circuit).find(|(at, other)| touch[*at as usize] == touch[place as usize] && other.part != pin.part && !is_seat(other.part));
        if let Some((other, _)) = other {
            take(Stands::Failed, place, Some(other), None);
        }
    }
}

fn right_way(circuit: &Circuit, touch: &[u32], take: &mut impl Take) {
    for part in &circuit.parts {
        if !part.is_polarised || part.pins < 2 || part.source.is_some() {
            continue;
        }
        let (plus, minus) = (part.first_pin, part.first_pin + 1);
        let set = |pin: u32| touch[pin as usize];
        if let Some(ground) = circuit.ground.filter(|ground| set(*ground) == set(plus) && set(plus) != set(minus)) {
            take(Stands::Failed, plus, Some(ground), None);
            continue;
        }
        let is_on = |source: &Source| source.is_present && set(source.plus) == set(minus) && set(plus) != set(minus);
        if let Some(source) = circuit.parts.iter().filter_map(|part| part.source.as_ref()).find(|source| is_on(source)) {
            take(Stands::Failed, minus, Some(source.plus), None);
        }
    }
}

fn levels_known(circuit: &Circuit, touch: &[u32], take: &mut impl Take) {
    let domain = |pin: u32| circuit.pins[pin as usize].domain.map(|domain| touch[domain as usize]);
    for (one, giver) in all_pins(circuit) {
        if !is_driven(circuit, one) {
            continue;
        }
        for (other, reader) in all_pins(circuit) {
            let is_apart = domain(one).is_none() || domain(one) != domain(other);
            if touch[one as usize] != touch[other as usize] || !matches!(reader.role, Role::Input | Role::Bidirectional) || !is_reading(circuit, other) || !is_apart {
                continue;
            }
            if giver.gives_high.is_none() || giver.gives_low.is_none() {
                take(Stands::Failed, one, Some(other), None);
            }
            if reader.reads_high.is_none() || reader.reads_low.is_none() {
                take(Stands::Failed, other, Some(one), None);
            }
        }
    }
}

fn seated(circuit: &Circuit, take: &mut impl Take) {
    for (place, pin) in all_pins(circuit) {
        let is_over = circuit.joins.iter().any(|join| join.by == By::Seat && (join.a == place || join.b == place));
        if circuit.parts[pin.part as usize].seated_in.is_some() && pin.number.is_some() && !is_over {
            take(Stands::Failed, place, None, None);
        }
    }
}

fn unarmed_held(circuit: &Circuit, touch: &[u32], take: &mut impl Take) {
    let rails = rails(circuit, touch);
    let holding = holding(circuit, touch, &rails);
    for part in &circuit.parts {
        let Some(actuator) = &part.actuator else { continue };
        let is_reached = reach(circuit, touch, touch[actuator.signal as usize], Through::Signal, &rails);
        let is_held = meets(&is_reached, &holding);
        for channel in &circuit.channels {
            if channel.unarmed == Unarmed::Open && is_reached[touch[channel.pin as usize] as usize] && !is_held {
                take(Stands::Failed, actuator.signal, Some(channel.pin), None);
            }
        }
    }
}

/// Whether this part moves something, or should by its kind.
fn moves(part: &Part) -> bool {
    part.actuator.is_some() || matches!(part.kind, Kind::Servo | Kind::Motor)
}

/// No actuator is fed from the supply of a chip, nor from a pin that gives a signal and from nothing else.
///
/// The way ends at the ground: a supply does not come through it. Otherwise an indicator lamp on each of two supplies would
/// join them for this rule.
fn logic_supply(circuit: &Circuit, touch: &[u32], take: &mut impl Take) {
    let is_built = is_built(circuit);
    let ground = sets_with(circuit, touch, |place, _| circuit.ground == Some(place));
    let feeding = feeding(circuit, touch);
    for part in &circuit.parts {
        if !moves(part) {
            continue;
        }
        let Some(actuator) = part.actuator.as_ref().filter(|_| is_built) else {
            take(Stands::NotKnown, part.actuator.as_ref().map_or(part.first_pin, |actuator| actuator.supply), None, None);
            continue;
        };
        let from = touch[actuator.supply as usize];
        let is_logic = |pin: u32| circuit.pins[pin as usize].is_logic_supply;
        let mut found = first(touch, &reach(circuit, touch, from, Through::Any, &ground), is_logic);
        let near = reach(circuit, touch, from, Through::Stiff, &ground);
        if found.is_none() && !meets(&near, &feeding) {
            found = first(touch, &near, |pin| is_driven(circuit, pin));
        }
        if found.is_some() {
            take(Stands::Failed, actuator.supply, found, None);
        } else if first(touch, &reach(circuit, touch, from, Through::Perhaps, &ground), is_logic).is_some() {
            take(Stands::NotKnown, actuator.supply, None, None);
        }
    }
}

/// The return of each actuator touches a ground pin of each controller that signals to it, or the ground of the circuit
/// where no program does.
fn one_ground(circuit: &Circuit, touch: &[u32], take: &mut impl Take) {
    let is_built = is_built(circuit);
    let rails = rails(circuit, touch);
    for part in &circuit.parts {
        if !moves(part) {
            continue;
        }
        let Some(actuator) = part.actuator.as_ref().filter(|_| is_built) else {
            take(Stands::NotKnown, part.actuator.as_ref().map_or(part.first_pin, |actuator| actuator.back), None, None);
            continue;
        };
        let is_reached = reach(circuit, touch, touch[actuator.signal as usize], Through::Signal, &rails);
        let does_touch = |pin: u32| touch[pin as usize] == touch[actuator.back as usize];
        let mut is_signalled = false;
        for channel in &circuit.channels {
            if !is_reached[touch[channel.pin as usize] as usize] {
                continue;
            }
            is_signalled = true;
            let (mut ground, mut is_joined) = (None, false);
            for (place, pin) in all_pins(circuit) {
                if pin.part == channel.controller && pin.role == Role::Ground {
                    ground = ground.or(Some(place));
                    is_joined |= does_touch(place);
                }
            }
            if !is_joined {
                take(if ground.is_some() { Stands::Failed } else { Stands::NotKnown }, actuator.back, ground, None);
            }
        }
        match circuit.ground {
            _ if is_signalled => {}
            Some(ground) if does_touch(ground) => {}
            Some(ground) => take(Stands::Failed, actuator.back, Some(ground), None),
            None => take(Stands::NotKnown, actuator.back, None, None),
        }
    }
}

/// Whether so many volts are few enough. A number that is none is not.
pub(crate) fn is_low(volts: f64) -> bool {
    volts <= MOST_VOLTS
}

/// No source or regulator gives more than [`MOST_VOLTS`], and no two of them stand further apart by the bound.
pub(crate) fn low_voltage(circuit: &Circuit, metal: &[u32], bounds: &[Bound], take: &mut impl Take) {
    // Each supply: its upper pin and its lower one, and its most. One entry for each part, so that the prover knows how many.
    let supplies: Vec<Option<([u32; 2], f64)>> = circuit
        .parts
        .iter()
        .map(|part| match (&part.source, &part.regulator) {
            (Some(source), _) if source.is_present => Some(([source.plus, source.minus], source.volts.most)),
            (_, Some(regulator)) => Some(([regulator.output, regulator.back], regulator.volts.most)),
            _ => None,
        })
        .collect();
    let mut count = 0;
    for (part, supply) in circuit.parts.iter().zip(&supplies) {
        let is_said = match part.kind {
            Kind::Source | Kind::Battery => part.source.is_some(),
            Kind::Regulator => part.regulator.is_some(),
            _ => true,
        };
        if !is_said {
            take(Stands::NotKnown, part.first_pin, None, None);
        }
        if let Some((ends, volts)) = supply {
            count += 1;
            if !is_low(*volts) {
                take(Stands::Failed, ends[0], None, Some([*volts, MOST_VOLTS]));
            }
        }
    }
    if count < 2 {
        return;
    }
    // The uppers before the lowers, and each first one wins, so that a sentence names a plus and a minus where it can.
    let (mut high, mut low): (Option<(u32, f64)>, Option<(u32, f64)>) = (None, None);
    for place in 0..2 {
        for (ends, _) in supplies.iter().flatten() {
            let bound = |pin: u32| bounds[metal[pin as usize] as usize];
            let (upper, lower) = (ends[place], ends[1 - place]);
            match bound(upper).most {
                Some(most) if high.is_none_or(|(_, volts)| most > volts) => high = Some((upper, most)),
                Some(_) => {}
                None => take(Stands::NotKnown, ends[0], None, None),
            }
            match bound(lower).least {
                Some(least) if low.is_none_or(|(_, volts)| least < volts) => low = Some((lower, least)),
                Some(_) => {}
                None => take(Stands::NotKnown, ends[0], None, None),
            }
        }
    }
    if let (Some((plus, most)), Some((minus, least))) = (high, low) {
        if !is_low(most - least) {
            take(Stands::Failed, plus, Some(minus), Some([most - least, MOST_VOLTS]));
        }
    }
}

// ---- What a person reads

/// What a person calls a pin and a part: "the servo's red wire", "C1".
pub struct Names<'a> {
    pub pin: &'a dyn Fn(u32) -> String,
    pub part: &'a dyn Fn(u32) -> String,
}

/// Volts for a person: two places, or as many as it takes to tell the number from what it is held against.
fn volts(number: f64, other: f64) -> String {
    let short = |places: usize| {
        let text = format!("{number:.places$}");
        let text = text.trim_end_matches('0').trim_end_matches('.');
        if text == "-0" { "0".to_string() } else { text.to_string() }
    };
    let places = (2..6).find(|places| (format!("{number:.places$}") == format!("{other:.places$}")) == (number == other)).unwrap_or(6);
    short(places)
}

/// What was found, for a person: which pins, and what to do where the rule knows it.
pub fn sentence(circuit: &Circuit, finding: &Finding, names: &Names) -> String {
    let pin = (names.pin)(finding.pin);
    let other = finding.other.map(|other| (names.pin)(other)).unwrap_or_default();
    let of = &circuit.pins[finding.pin as usize];
    let text = match (finding.rule, finding.other, finding.numbers) {
        (Rule::OneDriver, ..) => format!("Two pins drive the same wire: {pin} and {other}."),
        (Rule::Fed, ..) => format!("Nothing feeds {pin}."),
        (Rule::Driven, ..) => format!("Nothing drives {pin}."),
        (Rule::LeftAlone, ..) => format!("{pin} must stay unconnected, and {other} touches it."),
        (Rule::RightWay, ..) => {
            let part = (names.part)(of.part);
            let end = if finding.pin == circuit.parts[of.part as usize].first_pin { "plus" } else { "minus" };
            format!("{part} is the wrong way round. Its {end} is on {other}.")
        }
        (Rule::LevelsKnown, ..) => {
            let does = if is_driven(circuit, finding.pin) { "gives" } else { "reads" };
            let is_high = if does == "gives" { of.gives_high.is_none() } else { of.reads_high.is_none() };
            format!("Rev0 does not know what {pin} {does} as {}.", if is_high { "high" } else { "low" })
        }
        (Rule::Seated, ..) => format!("{pin} is over no hole."),
        (Rule::UnarmedHeld, ..) => format!("{pin} would float until the board may move, because {other} is left open."),
        (Rule::PinCurrent, None, Some([got, limit])) => {
            format!("{pin} could carry {} mA and may carry {} mA.", volts(got * 1e3, limit * 1e3), volts(limit * 1e3, got * 1e3))
        }
        (Rule::PinCurrent, Some(_), Some([got, limit])) => {
            let part = (names.part)(of.part);
            format!("The pins of {part} could carry {} mA together and may carry {} mA.", volts(got * 1e3, limit * 1e3), volts(limit * 1e3, got * 1e3))
        }
        (Rule::PinCurrent, None, None) => format!("Rev0 cannot say how much current {pin} carries, or how much it may."),
        (Rule::PinCurrent, Some(_), None) => format!("Rev0 cannot say how much current the pins of {} carry together, or how much they may.", (names.part)(of.part)),
        (Rule::LogicSupply, Some(from), _) if circuit.pins[from as usize].is_logic_supply => {
            format!("{pin} gets its power from {other}, which is for chips. It needs the 5 V pin or a supply of its own.")
        }
        (Rule::LogicSupply, Some(_), _) => {
            format!("{pin} gets its power from {other}, which only gives a signal. It needs the 5 V pin or a supply of its own.")
        }
        (Rule::LogicSupply, None, _) => format!("Rev0 cannot say what {pin} gets its power from."),
        (Rule::OneGround, Some(_), _) => format!("{pin} and {other} are not joined."),
        (Rule::OneGround, None, _) => format!("Rev0 cannot say whether {pin} is joined to the ground of its board."),
        (Rule::Survives, _, Some([got, limit])) if got < limit => {
            format!("{pin} could get {} V and survives no less than {} V.", volts(got, limit), volts(limit, got))
        }
        (Rule::Survives, _, Some([got, limit])) => format!("{pin} could get {} V and survives {} V.", volts(got, limit), volts(limit, got)),
        (Rule::Survives, _, None) => format!("Rev0 cannot say what {pin} gets."),
        (Rule::LowVoltage, None, Some([got, limit])) => {
            format!("{pin} gives up to {} V. Rev0 works with {} V or less.", volts(got, limit), volts(limit, got))
        }
        (Rule::LowVoltage, Some(_), Some([got, limit])) => {
            format!("{pin} could be {} V above {other}. Rev0 works with {} V or less.", volts(got, limit), volts(limit, got))
        }
        (Rule::LowVoltage, _, None) => format!("Rev0 cannot say how high {pin} can be."),
    };
    let mut letters = text.chars();
    letters.next().map_or(String::new(), |one| one.to_uppercase().chain(letters).collect())
}

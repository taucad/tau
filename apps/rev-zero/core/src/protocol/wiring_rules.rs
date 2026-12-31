//! The rules of wiring, each a function of the plain circuit, its sets, its laws and its islands.
//!
//! Here so far: `bounds`, the volts that each metal can have without a solve, and `survives`, the rule of safety that
//! reads them. The other rules are package ELC-W4's, as `rule`. The bound's theorem is `specs/wiring/Bound.lean`.
//! Proved in `proofs/src/wiring_rules.rs`: a side of the bound is known only along a way of resistors or where nothing is
//! given and something keeps the metal there, and no limit passes on a bound that is not known or beyond it. That
//! `bounds` has an answer for every circuit is not proved yet, and is ELC-W4's.
//!
//! # The bound
//!
//! It holds in every declared state at once (every switch either way, every channel unarmed, low or high, every range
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
//!   or a source, a source whose minus is not held or is on a regulator's output, or a regulator whose return is;
//! - a `Converts` law by islands, since what a regulator takes is a kept answer. By groups it is only used up.
//!
//! A way never leads through a switch, which may be open, nor through a driven pin whose channel is `Open` while unarmed
//! or whose two rails are not both held. A potentiometer's half counts as the whole, since a hand turns it without an
//! edit. A capacitor from a metal to the ground or to a source puts that held metal at the island's rim: when the
//! source comes on, the metal starts there. So the bound is of what settles and of such capacitors.
//!
//! A metal that a regulator holds can be lifted: a regulator gives current and takes none. Its most is the greatest of
//! its own most and of every other held metal at the rim of an island that it stands at, or that an edge ties to it. That
//! is right as long as what those islands can put in is less than what hangs on the rail, which the model has only as
//! the least draw of the module that the regulator is inside; otherwise its most is not known. Its least is its return's.

use super::circuit::{Bound, Circuit, Finding, Form, Kind, Law, Rule, Sort, Stands, Unarmed, back_of};

/// What a law is to the bound.
#[derive(Clone, Copy, PartialEq)]
enum Tie {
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

struct Edge {
    a: usize,
    b: usize,
    tie: Tie,
}

/// A current that is given: at most `most` out of `a` and into `b`, and at most `back` the other way.
struct Given {
    a: usize,
    b: usize,
    most: f64,
    back: f64,
    /// It takes some current whenever `a` is above `b`: its least is above nought.
    is_sure: bool,
}

struct Graph {
    /// For each node its volts when it is held. Nodes are the metals, and after them the inside of each source that has
    /// ohms.
    held: Vec<Option<[f64; 2]>>,
    /// Held by a regulator: the law, and its own range.
    lifted: Vec<Option<(usize, [f64; 2])>>,
    edges: Vec<Edge>,
    given: Vec<Given>,
    /// A capacitor to the ground or to a source: the metal, and the held node that is then at its rim.
    starts: Vec<(usize, usize)>,
}

fn find(group: &mut [usize], mut at: usize) -> usize {
    while group[at] != at {
        group[at] = group[group[at]];
        at = group[at];
    }
    at
}

fn join(group: &mut [usize], a: usize, b: usize) {
    let (a, b) = (find(group, a), find(group, b));
    group[a] = b;
}

pub(crate) fn wider(old: Option<[f64; 2]>, new: [f64; 2]) -> [f64; 2] {
    match old {
        Some(old) => [old[0].min(new[0]), old[1].max(new[1])],
        None => new,
    }
}

/// The module's least draw, when the regulator is inside one whose supply is on the regulator's input.
pub(crate) fn hangs_on(circuit: &Circuit, metal: &[u32], law: &Law) -> f64 {
    let part = &circuit.parts[law.part as usize];
    let (Some(outer), Some(regulator)) = (part.inside, part.regulator) else { return 0.0 };
    let outer = &circuit.parts[outer as usize];
    match (outer.supply, outer.draw) {
        (Some(supply), Some(draw)) if metal[supply as usize] == metal[regulator.input as usize] => draw[0].max(0.0),
        _ => 0.0,
    }
}

fn graph(circuit: &Circuit, metal: &[u32], laws: &[Law]) -> Graph {
    let metals = metal.iter().map(|at| *at as usize + 1).max().unwrap_or(0);
    let of = |pin: u32| metal[pin as usize] as usize;
    let mut held: Vec<Option<[f64; 2]>> = vec![None; metals];
    let mut lifted = vec![None; metals];
    if let Some(ground) = circuit.ground {
        held[of(ground)] = Some([0.0, 0.0]);
    }
    // The metals that a regulator holds. Such a metal can be lifted, so nothing stands on it: a source or a regulator
    // whose minus or return is there holds nothing that this bound knows.
    let mut is_rail = vec![false; metals];
    for law in laws {
        if let Form::Holds(_) = law.form {
            is_rail[of(law.a)] = true;
        }
    }
    // What is held, from the ground outward. A hold on a metal that is held already makes its range wider.
    let mut is_done = vec![false; laws.len()];
    let mut is_more = true;
    while is_more {
        is_more = false;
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
    }
    let mut graph = Graph { held, lifted, edges: Vec::new(), given: Vec::new(), starts: Vec::new() };
    for (at, law) in laws.iter().enumerate() {
        let (a, b) = (of(law.a), of(law.b));
        let part = &circuit.parts[law.part as usize];
        let mut edge = |a, b, tie| graph.edges.push(Edge { a, b, tie });
        match law.form {
            Form::Resists(ohms) => {
                let whole = if part.kind == Kind::Potentiometer { part.resistance.map_or(ohms.most, |all| all.most) } else { ohms.most };
                edge(a, b, Tie::Ohms(whole));
            }
            Form::Passes { .. } => edge(a, b, Tie::Passes),
            Form::Switches { .. } => edge(a, b, Tie::Loose),
            Form::Coils(_) | Form::Follows => edge(a, b, Tie::Beyond),
            Form::Stores(_) => {
                let is_firm = |node: usize| graph.held[node].is_some() && graph.lifted[node].is_none();
                match (is_firm(a), is_firm(b)) {
                    (true, true) => {}
                    (true, false) if graph.held[b].is_none() => graph.starts.push((b, a)),
                    (false, true) if graph.held[a].is_none() => graph.starts.push((a, b)),
                    _ => graph.edges.push(Edge { a, b, tie: Tie::Beyond }),
                }
            }
            Form::Feeds { volts, ohms } => {
                if law.sort == Sort::Hold {
                    if !is_done[at] {
                        edge(a, b, Tie::Beyond);
                    }
                } else if let (Some(under), false) = (graph.held[b], is_rail[b]) {
                    let inside = graph.held.len();
                    graph.held.push(Some([under[0] + volts.least, under[1] + volts.most]));
                    graph.lifted.push(None);
                    graph.edges.push(Edge { a, b: inside, tie: Tie::Ohms(ohms.most) });
                } else {
                    edge(a, b, Tie::Beyond);
                }
            }
            Form::Holds(_) => {
                if !is_done[at] {
                    edge(a, b, Tie::Beyond);
                }
            }
            Form::Drives { ohms, low } => {
                let low = of(low);
                let unarmed = circuit.channels.iter().find(|channel| channel.pin == law.a).map(|channel| channel.unarmed);
                let is_way = matches!(unarmed, Some(Unarmed::Low | Unarmed::High)) && graph.held[b].is_some() && graph.held[low].is_some();
                let tie = if is_way { Tie::Ohms(ohms.most) } else { Tie::Loose };
                edge(a, b, tie);
                edge(a, low, tie);
            }
            Form::Takes([least, most]) => {
                if part.kind == Kind::Motor {
                    edge(a, b, Tie::Beyond);
                }
                graph.given.push(Given { a, b, most: most.max(0.0), back: (-least).max(0.0), is_sure: least > 0.0 && part.kind != Kind::Motor });
            }
            Form::Converts { .. } => graph.given.push(Given { a, b, most: f64::INFINITY, back: 0.0, is_sure: false }),
        }
    }
    graph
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
fn by(graph: &Graph, is_grouped: bool) -> Vec<Bound> {
    let nodes = graph.held.len();
    let is_free = |node: usize| graph.held[node].is_none();
    let mut group: Vec<usize> = (0..nodes).collect();
    for edge in &graph.edges {
        if is_free(edge.a) && is_free(edge.b) {
            join(&mut group, edge.a, edge.b);
        }
    }
    if is_grouped {
        for given in &graph.given {
            if is_free(given.a) && is_free(given.b) {
                join(&mut group, given.a, given.b);
            }
        }
    }
    // For each class: the greatest and least of the held metals at its rim, what is put in and taken out, and whether
    // anything in it is beyond the bound.
    let mut rim: Vec<Option<[f64; 2]>> = vec![None; nodes];
    let mut is_beyond = vec![false; nodes];
    let mut put_in = vec![0.0f64; nodes];
    let mut taken = vec![0.0f64; nodes];
    let mut at_rim = |group: &mut [usize], free: usize, held: usize| {
        let class = find(group, free);
        if let Some(range) = graph.held[held] {
            rim[class] = Some(wider(rim[class], range));
        }
    };
    for edge in &graph.edges {
        for (one, other) in [(edge.a, edge.b), (edge.b, edge.a)] {
            if is_free(one) {
                if edge.tie == Tie::Beyond {
                    is_beyond[find(&mut group, one)] = true;
                }
                if !is_free(other) {
                    at_rim(&mut group, one, other);
                }
            }
        }
    }
    for (free, held) in &graph.starts {
        at_rim(&mut group, *free, *held);
    }
    for given in &graph.given {
        let (most, back) = if is_grouped { (0.0, given.back) } else { (given.most, given.back) };
        if is_grouped {
            for (one, other) in [(given.a, given.b), (given.b, given.a)] {
                if is_free(one) && !is_free(other) {
                    at_rim(&mut group, one, other);
                }
            }
        }
        if is_free(given.a) {
            let class = find(&mut group, given.a);
            taken[class] += most;
            put_in[class] += back;
        }
        if is_free(given.b) {
            let class = find(&mut group, given.b);
            put_in[class] += most;
            taken[class] += back;
        }
    }
    // The ohms from each metal to a held one, along resistors alone. And what keeps it, in every state, from standing
    // above every held metal at the rim (`is_kept[0]`) and from standing below them all (`is_kept[1]`): a way of
    // resistors, a diode in the right direction, and by groups a part that always takes some current.
    let mut ohms = vec![f64::INFINITY; nodes];
    let mut is_kept = vec![[false; 2]; nodes];
    for node in 0..nodes {
        if !is_free(node) {
            (ohms[node], is_kept[node]) = (0.0, [true; 2]);
        }
    }
    let mut one_way: Vec<(usize, usize)> = graph.edges.iter().filter(|edge| edge.tie == Tie::Passes).map(|edge| (edge.a, edge.b)).collect();
    if is_grouped {
        one_way.extend(graph.given.iter().filter(|given| given.is_sure).map(|given| (given.a, given.b)));
    }
    let mut is_more = true;
    while is_more {
        is_more = false;
        for edge in &graph.edges {
            let Tie::Ohms(through) = edge.tie else { continue };
            for (one, other) in [(edge.a, edge.b), (edge.b, edge.a)] {
                if !is_free(one) {
                    continue;
                }
                for side in 0..2 {
                    if is_kept[other][side] && !is_kept[one][side] {
                        (is_kept[one][side], is_more) = (true, true);
                    }
                }
                // A way ends at the first held metal: it does not go on through one.
                let far = if is_free(other) { ohms[other] } else { 0.0 };
                if far + through < ohms[one] {
                    (ohms[one], is_more) = (far + through, true);
                }
            }
        }
        for (a, b) in &one_way {
            if is_free(*a) && is_kept[*b][0] && !is_kept[*a][0] {
                (is_kept[*a][0], is_more) = (true, true);
            }
            if is_free(*b) && is_kept[*a][1] && !is_kept[*b][1] {
                (is_kept[*b][1], is_more) = (true, true);
            }
        }
    }
    (0..nodes)
        .map(|node| {
            if let Some(range) = graph.held[node] {
                return Bound { least: Some(range[0]), most: Some(range[1]) };
            }
            let class = find(&mut group, node);
            let (Some(range), false) = (rim[class], is_beyond[class]) else { return Bound { least: None, most: None } };
            Bound {
                least: side(taken[class], ohms[node], is_kept[node][1]).map(|drop| range[0] - drop),
                most: side(put_in[class], ohms[node], is_kept[node][0]).map(|rise| range[1] + rise),
            }
        })
        .collect()
}

/// The volts that each metal can have, in every declared state, counted from the ground. `metal` is [`Sets::metal`], and
/// the answer has one entry for each metal by its number. `laws` are all laws of the circuit.
///
/// [`Sets::metal`]: super::circuit::Sets
pub fn bounds(circuit: &Circuit, metal: &[u32], laws: &[Law]) -> Vec<Bound> {
    let metals = metal.iter().map(|at| *at as usize + 1).max().unwrap_or(0);
    let mut graph = graph(circuit, metal, laws);
    // A metal that a regulator holds is lifted by what stands beside it, which may itself be lifted: round and round
    // until nothing changes. Each round only raises a most, to one of the finitely many that there are.
    let mut round = 0;
    loop {
        let islands = by(&graph, false);
        let nodes = graph.held.len();
        let mut group: Vec<usize> = (0..nodes).collect();
        for edge in &graph.edges {
            if graph.held[edge.a].is_none() && graph.held[edge.b].is_none() {
                join(&mut group, edge.a, edge.b);
            }
        }
        let mut is_changed = false;
        for node in 0..metals {
            let Some((law, own)) = graph.lifted[node] else { continue };
            let Some(now) = graph.held[node] else { continue };
            // The islands that it stands at, and what else is at their rims or tied to it.
            let mut beside: Vec<usize> = Vec::new();
            for edge in &graph.edges {
                for (one, other) in [(edge.a, edge.b), (edge.b, edge.a)] {
                    if one == node && graph.held[other].is_none() {
                        beside.push(find(&mut group, other));
                    }
                }
            }
            // The greatest of the other held metals there.
            let mut other_most = f64::NEG_INFINITY;
            let mut put_in = 0.0;
            let mut is_known = true;
            for edge in &graph.edges {
                let is_at = edge.a == node || edge.b == node;
                let is_beside = [edge.a, edge.b].iter().any(|end| graph.held[*end].is_none() && beside.contains(&find(&mut group, *end)));
                if !is_at && !is_beside {
                    continue;
                }
                is_known &= edge.tie != Tie::Beyond;
                for end in [edge.a, edge.b] {
                    if let (Some(range), true) = (graph.held[end], end != node) {
                        other_most = other_most.max(range[1]);
                    }
                }
            }
            for (free, held) in &graph.starts {
                if beside.contains(&find(&mut group, *free)) && *held != node {
                    other_most = other_most.max(graph.held[*held].map_or(other_most, |range| range[1]));
                }
            }
            for given in &graph.given {
                for (end, much) in [(given.a, given.back), (given.b, given.most)] {
                    let is_here = end == node || (graph.held[end].is_none() && beside.contains(&find(&mut group, end)));
                    if is_here {
                        put_in += much;
                    }
                }
            }
            is_known &= put_in == 0.0 || put_in < hangs_on(circuit, metal, &laws[law]);
            let most = if is_known { own[1].max(other_most) } else { f64::INFINITY };
            if most > now[1] {
                graph.held[node] = Some([now[0], most]);
                is_changed = true;
            }
        }
        round += 1;
        if !is_changed || round > metals {
            let groups = by(&graph, true);
            return (0..metals)
                .map(|node| {
                    if let Some(range) = graph.held[node] {
                        return Bound { least: Some(range[0]), most: Some(range[1]).filter(|most| most.is_finite()) };
                    }
                    let nearer = |a: Option<f64>, b: Option<f64>, is_most: bool| match (a, b) {
                        (Some(a), Some(b)) => Some(if is_most { a.min(b) } else { a.max(b) }),
                        (one, other) => one.or(other),
                    };
                    Bound {
                        least: nearer(islands[node].least, groups[node].least, false),
                        most: nearer(islands[node].most, groups[node].most, true),
                    }
                })
                .collect();
        }
    }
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

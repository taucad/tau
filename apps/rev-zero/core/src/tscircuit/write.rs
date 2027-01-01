//! What a script says, as a layer of USD, so that one reader makes the model of every circuit (`electronics/usd`).
//!
//! A part is a prim with its pins below it, a circuit inside another is a prim with its parts, and each net names its pins. The
//! names of prims are the script's own. What a part has to have and the script cannot say, such as the volts of a lamp, is
//! assumed here and marked so. What cannot be worked out at all is refused by name.
//!
//! A `<board>` is also what is built: it has a pad for each pin that is in a net, copper joins the pads of one net, and every pin
//! sits in its pad. A `<group>` says only what is meant, and the assembly that uses it says how it is built.
//!
//! Nothing here decides: which pads there are, what copper joins, what a button closes and where volts are counted from is in
//! `protocol/circuit_script.rs`. Whether the circuit works is for the one reader and its rules.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

use super::land::{self, Land, Lie};
use super::said::{At, Board, Circuit, Group, Kind, Part, Pin, Place};
use super::words::{Bought, Made, Refusal, Why};
use crate::electronics::names;
use crate::electronics::prim_name;
use crate::protocol::circuit_script::{Low, MeantFor, copper, ground_net, meant_for, pads, two_sides};
use crate::protocol::wiring::unite_all;

/// A text in quotes, as USD takes it.
fn quoted(text: &str) -> String {
    let mut out = String::from("\"");
    for letter in text.chars() {
        match letter {
            '"' | '\\' => out.extend(['\\', letter]),
            '\n' => out.push_str("\\n"),
            letter if letter.is_control() => out.push(' '),
            letter => out.push(letter),
        }
    }
    out.push('"');
    out
}

/// A prim as it is written.
#[derive(Default)]
struct Prim {
    /// `def Xform`, `def Scope`, `over`.
    way: &'static str,
    name: String,
    /// What stands in round brackets behind its name.
    about: Vec<String>,
    says: Vec<String>,
    below: Vec<Prim>,
}

impl Prim {
    fn new(way: &'static str, name: impl Into<String>, schemas: &[&str]) -> Self {
        let mut made = Self { way, name: name.into(), ..Self::default() };
        if !schemas.is_empty() {
            let all: Vec<String> = schemas.iter().map(|schema| format!("\"{schema}\"")).collect();
            made.about.push(format!("prepend apiSchemas = [{}]", all.join(", ")));
        }
        made
    }

    fn write(&self, deep: usize, out: &mut String) {
        let edge = "    ".repeat(deep);
        // Writing to a string cannot fail.
        let _ = write!(out, "{edge}{} \"{}\"", self.way, self.name);
        if !self.about.is_empty() {
            out.push_str(" (\n");
            for line in &self.about {
                let _ = writeln!(out, "{edge}    {line}");
            }
            let _ = write!(out, "{edge})");
        }
        let _ = writeln!(out, "\n{edge}{{");
        for line in &self.says {
            let _ = writeln!(out, "{edge}    {line}");
        }
        for (at, prim) in self.below.iter().enumerate() {
            if at > 0 || !self.says.is_empty() {
                out.push('\n');
            }
            prim.write(deep + 1, out);
        }
        let _ = writeln!(out, "{edge}}}");
    }

    /// The prim at a path below this one, which is made where it is not there.
    fn at(&mut self, path: &str) -> &mut Self {
        let (first, rest) = path.split_once('/').map_or((path, None), |(first, rest)| (first, Some(rest)));
        let at = self.below.iter().position(|prim| prim.name == first).unwrap_or_else(|| {
            self.below.push(Self::new("over", first, &[]));
            self.below.len() - 1
        });
        let prim = &mut self.below[at];
        match rest {
            Some(rest) => prim.at(rest),
            None => prim,
        }
    }

    fn move_to(&mut self, [x, y, z]: [f64; 3]) {
        self.says.push(format!("double3 xformOp:translate = ({}, {}, {})", plain(x), plain(y), plain(z)));
        self.says.push("uniform token[] xformOpOrder = [\"xformOp:translate\"]".to_owned());
    }
}

/// A millionth of a millimetre is nothing, and a sum that should be nought is not written as less.
fn plain(number: f64) -> f64 {
    (number * 1e6).round() / 1e6 + 0.0
}

fn stated(name: &str, value: f64) -> String {
    format!("double {name} = {value}")
}

fn assumed(name: &str, value: f64, why: &str) -> String {
    format!("double {name} = {value} (customData = {{ dictionary tau = {{ bool assumed = 1\n string source = {} }} }})", quoted(why)).replace('\n', "; ")
}

fn source(from: &str) -> String {
    format!("customData = {{ dictionary tau = {{ string source = {} }} }}", quoted(from))
}

/// A box or a slab from its edge, seen from above, and its two heights.
fn slab(name: &str, edge: &[[f64; 2]], [low, high]: [f64; 2], color: [f64; 3]) -> Prim {
    let count = edge.len();
    let point = |z: f64| edge.iter().map(move |[x, y]| format!("({}, {}, {})", plain(*x), plain(*y), plain(z)));
    let points: Vec<String> = point(low).chain(point(high)).collect();
    let mut faces: Vec<[usize; 3]> = Vec::new();
    for [a, b, c] in triangles(edge) {
        faces.extend([[a + count, b + count, c + count], [a, c, b]]);
    }
    for at in 0..count {
        let next = (at + 1) % count;
        faces.extend([[at, next, next + count], [at, next + count, at + count]]);
    }
    let corners: Vec<String> = faces.iter().flatten().map(usize::to_string).collect();
    let mut made = Prim::new("def Mesh", name, &[]);
    made.says = vec![
        format!("point3f[] points = [{}]", points.join(", ")),
        format!("int[] faceVertexCounts = [{}]", vec!["3"; faces.len()].join(", ")),
        format!("int[] faceVertexIndices = [{}]", corners.join(", ")),
        "uniform token subdivisionScheme = \"none\"".to_owned(),
        format!("color3f[] primvars:displayColor = [({}, {}, {})]", color[0], color[1], color[2]),
    ];
    made
}

/// The area of an edge, below nought when it goes round with the clock.
fn area(edge: &[[f64; 2]]) -> f64 {
    (0..edge.len()).map(|at| (edge[at], edge[(at + 1) % edge.len()])).map(|(a, b)| a[0] * b[1] - b[0] * a[1]).sum::<f64>() / 2.0
}

/// An edge that goes round against the clock, in triangles: an ear is cut off until none is left.
fn triangles(edge: &[[f64; 2]]) -> Vec<[usize; 3]> {
    let side = |a: usize, b: usize, p: usize| {
        let [a, b, p] = [edge[a], edge[b], edge[p]];
        (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
    };
    let mut left: Vec<usize> = (0..edge.len()).collect();
    let mut found = Vec::new();
    while left.len() > 3 {
        let count = left.len();
        let corner = |at: usize| [left[(at + count - 1) % count], left[at], left[(at + 1) % count]];
        let is_ear = |at: &usize| {
            let [a, b, c] = corner(*at);
            let is_in = |p: &&usize| ![a, b, c].contains(p) && side(a, b, **p) >= 0.0 && side(b, c, **p) >= 0.0 && side(c, a, **p) >= 0.0;
            side(a, b, c) > 0.0 && !left.iter().any(|p| is_in(&p))
        };
        // An edge that crosses itself has none, and is shown as far as it goes.
        let Some(ear) = (0..count).find(is_ear) else { break };
        found.push(corner(ear));
        left.remove(ear);
    }
    if let [a, b, c] = left[..] {
        found.push([a, b, c]);
    }
    found
}

/// A move of a part, from its own middle to where it is.
#[derive(Clone, Copy)]
struct Moved {
    place: Place,
    /// The height of what it stands on.
    z: f64,
}

impl Moved {
    fn apply(self, [x, y]: [f64; 2]) -> [f64; 3] {
        let x = if self.place.is_below { -x } else { x };
        let (sin, cos) = self.place.turn.to_radians().sin_cos();
        [self.place.x + cos * x - sin * y, self.place.y + sin * x + cos * y, self.z]
    }

    /// `middle` is where the part's own middle is from where its prim is.
    fn write(self, middle: [f64; 2], prim: &mut Prim) {
        let [x, y, z] = self.apply([-middle[0], -middle[1]]);
        prim.says.push(format!("double3 xformOp:translate = ({}, {}, {})", plain(x), plain(y), plain(z)));
        let mut order = vec!["\"xformOp:translate\""];
        if self.place.turn.rem_euclid(360.0) != 0.0 {
            prim.says.push(format!("double xformOp:rotateZ = {}", plain(self.place.turn)));
            order.push("\"xformOp:rotateZ\"");
        }
        if self.place.is_below {
            prim.says.push("double xformOp:rotateY = 180".to_owned());
            order.push("\"xformOp:rotateY\"");
        }
        prim.says.push(format!("uniform token[] xformOpOrder = [{}]", order.join(", ")));
    }
}

/// A layer, and what its reader should be told.
pub(super) struct Layer {
    pub text: String,
    pub told: Vec<String>,
}

/// What the script stands on besides what it says.
pub(super) struct Given<'a> {
    /// The script, from the project's folder.
    pub file: &'a str,
    /// The parts that the library has, when the script uses one.
    pub library: &'a [Bought],
    /// The path in the project of a file that the script names, as seen from a place in it.
    pub resolve: &'a dyn Fn(&str, At) -> Option<String>,
}

fn refused<T>(at: At, why: impl Into<String>) -> Made<T> {
    Err(Refusal { at, why: Why::Cannot(why.into()) })
}

struct Writer<'a> {
    of: &'a Circuit,
    given: &'a Given<'a>,
    root: String,
    told: Vec<String>,
    /// For each part its prim's name.
    names: Vec<String>,
    /// For each part the order in which its pins are written: a law goes from the first to the second.
    orders: Vec<Vec<usize>>,
    moves: Vec<Moved>,
    groups: Vec<Group>,
}

/// The circuit as a layer that stands alone.
pub(super) fn layer<'a>(of: &'a Circuit, given: &'a Given<'a>) -> Made<Layer> {
    let stem = given.file.rsplit('/').next().unwrap_or(given.file);
    let root = prim_name(stem.split('.').next().unwrap_or(stem));
    let mut writer = Writer { of, given, root, told: Vec::new(), names: Vec::new(), orders: Vec::new(), moves: Vec::new(), groups: of.groups() };
    writer.groups.retain(|group| !group.pins.is_empty());
    for net in of.nets.iter().enumerate().filter(|(at, _)| !writer.groups.iter().any(|group| group.words.contains(at))).map(|(_, net)| net) {
        writer.told.push(format!("No pin is on the net {}", net.name));
    }
    writer.name()?;
    writer.stand();
    writer.write()
}

impl Writer<'_> {
    /// Names each prim and puts the pins of each part in order.
    fn name(&mut self) -> Made<()> {
        let mut taken: BTreeSet<(usize, String)> = BTreeSet::new();
        for (at, scope) in self.of.scopes.iter().enumerate().skip(1) {
            let name = prim_name(&scope.name);
            if !taken.insert((scope.parent.unwrap_or_default(), name)) {
                return refused(None, format!("Two circuits are called {} in one. Give circuit {at} another name", scope.name));
            }
        }
        for part in &self.of.parts {
            let name = prim_name(&part.name);
            if !taken.insert((part.scope, name.clone())) {
                return refused(part.at, format!("{} would have the name {name}, which another thing has. Give it another name", part.name));
            }
            self.names.push(name);
            self.orders.push(order(part)?);
        }
        Ok(())
    }

    /// Where each part stands. One with no place stands beside the others, and that is told.
    fn stand(&mut self) {
        let under = self.of.board.as_ref().map_or(0.0, |board| -board.thick);
        let edge = self.of.board.as_ref().and_then(|board| board.edge.as_ref());
        let placed = self.of.parts.iter().filter_map(|part| Some(part.place?.x + reach(part)[0]));
        let mut beside = edge.into_iter().flatten().map(|point| point[0]).chain(placed).fold(0.0, f64::max) + 5.0;
        let mut without = Vec::new();
        for part in &self.of.parts {
            let place = part.place.unwrap_or_else(|| {
                without.push(part.name.as_str());
                let half = reach(part)[0];
                let x = beside + half;
                beside = x + half + 3.0;
                Place { x, y: 0.0, turn: 0.0, is_below: false }
            });
            self.moves.push(Moved { place, z: if place.is_below { under } else { 0.0 } });
        }
        if self.of.board.is_some() && !without.is_empty() {
            self.told.push(format!("The board is not placed: {} stand beside it. Give each a pcbX and a pcbY", without.join(", ")));
        }
    }

    fn scope_path(&self, scope: usize) -> String {
        let within: String = self.of.within(scope).iter().map(|name| format!("/{}", prim_name(name))).collect();
        format!("/{}{within}", self.root)
    }

    fn pin_path(&self, (part, pin): (usize, usize)) -> String {
        let of = &self.of.parts[part];
        format!("{}/{}/{}", self.scope_path(of.scope), self.names[part], below(of, pin))
    }

    /// The circuit that a net is written in: the innermost that has all of its pins.
    fn home(&self, group: &Group) -> usize {
        let ways = |mut scope: usize| {
            let mut way = vec![scope];
            while let Some(parent) = self.of.scopes[scope].parent {
                way.push(parent);
                scope = parent;
            }
            way.reverse();
            way
        };
        let of_words = group.words.iter().map(|net| self.of.nets[*net].scope);
        let mut all = group.pins.iter().map(|(part, _)| self.of.parts[*part].scope).chain(of_words).map(ways);
        let first = all.next().unwrap_or_default();
        let shared = all.fold(first, |shared, way| shared.into_iter().zip(way).take_while(|(a, b)| a == b).map(|(a, _)| a).collect());
        shared.last().copied().unwrap_or_default()
    }

    /// What a net is called: by its word where it is written, or the nearest word inside, or else by the first of its pins.
    fn called(&self, group: &Group) -> String {
        let depth = |net: &&usize| self.of.within(self.of.nets[**net].scope).len();
        match group.words.iter().min_by_key(depth) {
            Some(net) => prim_name(&self.of.nets[*net].name),
            None => {
                let first = group.pins.iter().next().map(|(part, pin)| {
                    let of = &self.of.parts[*part];
                    format!("{}_{}", self.names[*part], of.pins[*pin].number.map_or_else(|| prim_name(of.pins[*pin].names.first().map_or("", String::as_str)), |number| number.to_string()))
                });
                format!("N_{}", first.unwrap_or_default())
            }
        }
    }

    fn write(mut self) -> Made<Layer> {
        let mut homes: Vec<(usize, String)> = Vec::new();
        for group in &self.groups {
            let (home, called) = (self.home(group), self.called(group));
            let mut name = called.clone();
            let mut count = 1;
            while homes.contains(&(home, name.clone())) {
                count += 1;
                name = format!("{called}_{count}");
            }
            homes.push((home, name));
        }
        let free = |scope: usize, wanted: &str| {
            let mut name = wanted.to_owned();
            let is_taken = |name: &String| {
                (0..self.of.parts.len()).any(|part| self.of.parts[part].scope == scope && self.names[part] == *name)
                    || self.of.scopes.iter().any(|inner| inner.parent == Some(scope) && prim_name(&inner.name) == *name)
            };
            while is_taken(&name) {
                name.push('_');
            }
            name
        };
        let nets_names: Vec<String> = (0..self.of.scopes.len()).map(|scope| free(scope, "Nets")).collect();
        let board_name = free(0, "Board");
        let net_path = |net: usize| {
            let (home, name) = &homes[net];
            format!("{}/{}/{name}", self.scope_path(*home), nets_names[*home])
        };

        // Every circuit with its parts.
        let mut scopes: Vec<Prim> = (0..self.of.scopes.len())
            .map(|scope| {
                let name = if scope == 0 { self.root.clone() } else { prim_name(&self.of.scopes[scope].name) };
                let mut prim = Prim::new("def Xform", name, &[names::CIRCUIT]);
                prim.about.insert(0, "kind = \"assembly\"".to_owned());
                prim.says.push(format!("uniform int {} = {}", names::SCHEMA, names::VERSION));
                prim
            })
            .collect();
        let mut lows = Vec::new();
        for group in &self.groups {
            lows.push(Low { has_minus: group.pins.iter().any(|pin| self.is_minus(*pin)), is_ground: self.role(group)? == Some(MeantFor::Ground) || group.pins.iter().any(|pin| self.is_ground(*pin)) });
        }
        if let Some(net) = ground_net(&lows) {
            scopes[0].says.push(format!("rel {} = <{}>", names::GROUND, net_path(net)));
        }

        // The board's copper: a pad for each pin that is in a net.
        let pins: Vec<(usize, usize)> = self.of.parts.iter().enumerate().flat_map(|(part, of)| (0..of.pins.len()).map(move |pin| (part, pin))).collect();
        let mut net_of: Vec<Option<u32>> = vec![None; pins.len()];
        for (net, group) in (0..).zip(&self.groups) {
            for (at, _) in pins.iter().enumerate().filter(|(_, pin)| group.pins.contains(pin)) {
                net_of[at] = Some(net);
            }
        }
        let mut seats: BTreeMap<(usize, usize), String> = BTreeMap::new();
        let mut slab = None;
        if let Some(board) = &self.of.board {
            let pads = pads(&net_of);
            let mut counts = vec![0; self.groups.len()];
            let called: Vec<String> = pads
                .iter()
                .map(|(_, net)| {
                    counts[*net as usize] += 1;
                    format!("{}_{}", net_path(*net as usize).trim_start_matches(&format!("/{}/", self.root)).replace("/Nets/", "_").replace("Nets/", "").replace('/', "_"), counts[*net as usize])
                })
                .collect();
            for ((pin, _), name) in pads.iter().zip(&called) {
                seats.insert(pins[*pin as usize], format!("/{}/{board_name}/Pins/{name}", self.root));
            }
            slab = Some(self.board(board, &board_name, &pads, &called, &pins));
        }

        for (part, of) in self.of.parts.iter().enumerate() {
            let prim = self.part(part, &seats)?;
            scopes[of.scope].below.push(prim);
        }
        let mut holders: Vec<Prim> = nets_names.iter().map(|name| Prim::new("def Scope", name.clone(), &[])).collect();
        for (net, group) in self.groups.iter().enumerate() {
            let (home, name) = &homes[net];
            let mut prim = Prim::new("def Scope", name.clone(), &[names::NET]);
            if let Some(role) = self.role(group)? {
                prim.says.push(format!("uniform token {} = \"{}\"", names::NET_ROLE, if role == MeantFor::Ground { "ground" } else { "power" }));
            }
            let all: Vec<String> = group.pins.iter().map(|pin| format!("<{}>", self.pin_path(*pin))).collect();
            prim.says.push(format!("rel {} = [{}]", names::NET_PINS, all.join(", ")));
            holders[*home].below.push(prim);
        }
        if let Some(slab) = slab {
            scopes[0].below.insert(0, slab);
        }
        // A circuit comes after the one that it is in, so the last is put into its own first, and before those that were. Nets come
        // last, as the writer of circuits has them (`electronics/usd/write.rs`).
        let own: Vec<usize> = scopes.iter().map(|scope| scope.below.len()).collect();
        while scopes.len() > 1 {
            let (Some(mut inner), Some(nets), Some(parent)) = (scopes.pop(), holders.pop(), self.of.scopes[scopes.len()].parent) else { break };
            inner.below.extend(Some(nets).filter(|nets| !nets.below.is_empty()));
            scopes[parent].below.insert(own[parent], inner);
        }
        scopes[0].below.extend(holders.pop().filter(|nets| !nets.below.is_empty()));
        self.tell_unused();
        let mut text = format!("#usda 1.0\n(\n    defaultPrim = \"{}\"\n    metersPerUnit = 0.001\n    kilogramsPerUnit = 1\n    upAxis = \"Z\"\n)\n\n", self.root);
        scopes[0].write(0, &mut text);
        Ok(Layer { text, told: self.told })
    }

    fn tell_unused(&mut self) {
        if self.of.unused.is_empty() {
            return;
        }
        let one = |(word, properties): (&String, &BTreeSet<String>)| {
            if properties.is_empty() { format!("<{word}>") } else { format!("{} of <{word}>", properties.iter().map(String::as_str).collect::<Vec<_>>().join(", ")) }
        };
        let all: Vec<String> = self.of.unused.iter().map(one).collect();
        self.told.push(format!("Read, and without effect here: {}", all.join("; ")));
    }

    fn role(&self, group: &Group) -> Made<Option<MeantFor>> {
        let said: Vec<Option<MeantFor>> = group
            .words
            .iter()
            .map(|net| match self.of.nets[*net].role {
                Some("ground") => Some(MeantFor::Ground),
                Some(_) => Some(MeantFor::Power),
                None => None,
            })
            .collect();
        let names = || group.words.iter().map(|net| self.of.nets[*net].name.as_str()).collect::<Vec<_>>().join(", ");
        meant_for(&said).or_else(|()| refused(None, format!("One net is said to be ground and power: {}", names())))
    }

    fn bought(&self, part: usize) -> Option<&Bought> {
        let file = self.of.parts[part].library.as_ref()?;
        self.given.library.iter().find(|one| one.file == *file)
    }

    fn is_minus(&self, (part, pin): (usize, usize)) -> bool {
        match self.of.parts[part].kind {
            Kind::Battery | Kind::Source => self.orders[part].get(1) == Some(&pin),
            _ => self.bought(part).is_some_and(|bought| bought.minus == Some(pin)),
        }
    }

    fn is_ground(&self, (part, pin): (usize, usize)) -> bool {
        self.of.parts[part].pins[pin].role == Some("ground") || self.bought(part).is_some_and(|bought| bought.pins[pin].is_ground)
    }

    /// The board: what it looks like, its pads and the copper between them.
    fn board(&self, board: &Board, name: &str, pads: &[(u32, u32)], called: &[String], pins: &[(usize, usize)]) -> Prim {
        let mut prim = Prim::new("def Xform", name, &[names::PART]);
        prim.about.insert(0, "kind = \"component\"".to_owned());
        prim.says.push(format!("uniform token {} = \"breadboard\"", names::KIND));
        prim.says.push(format!("uniform string {} = \"Circuit board\"", names::MODEL));
        prim.says.push("custom string tau:part:made = \"bought\"".to_owned());
        let around = || {
            let all = self.of.parts.iter().zip(&self.moves).filter(|(part, _)| part.place.is_some());
            let mut ends = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
            for (part, moved) in all {
                let far = reach(part).into_iter().fold(0.0, f64::max) + 2.0;
                let [x, y] = [moved.place.x, moved.place.y];
                ends = [ends[0].min(x - far), ends[1].min(y - far), ends[2].max(x + far), ends[3].max(y + far)];
            }
            let [x0, y0, x1, y1] = if ends[0] < ends[2] { ends } else { [-10.0, -10.0, 10.0, 10.0] };
            vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
        };
        let mut edge = board.edge.clone().unwrap_or_else(around);
        if area(&edge) < 0.0 {
            edge.reverse();
        }
        prim.below.push(slab("Slab", &edge, [-board.thick, 0.0], [0.02, 0.22, 0.1]));
        let mut holder = Prim::new("def Scope", "Pins", &[]);
        for ((pin, _), name) in pads.iter().zip(called) {
            let (part, pin) = pins[*pin as usize];
            let mut pad = Prim::new("def Xform", name.clone(), &[names::PIN]);
            pad.move_to(self.moves[part].apply(place(&self.of.parts[part], pin)));
            holder.below.push(pad);
        }
        prim.below.push(holder);
        let joins = copper(pads);
        let sets = unite_all(pads.len(), joins.iter().copied());
        let mut strips = Prim::new("def Scope", "Copper", &[]);
        for set in joins.iter().map(|[a, _]| sets[*a as usize]).collect::<BTreeSet<_>>() {
            let all: Vec<String> = (0..pads.len()).filter(|pad| sets[*pad] == set).map(|pad| format!("<{}/{name}/Pins/{}>", self.scope_path(0), called[pad])).collect();
            let mut strip = Prim::new("def Scope", format!("C{set}"), &[names::NET]);
            strip.says.push(format!("rel {} = [{}]", names::NET_PINS, all.join(", ")));
            strips.below.push(strip);
        }
        if !strips.below.is_empty() {
            prim.below.push(strips);
        }
        prim
    }

    fn part(&self, at: usize, seats: &BTreeMap<(usize, usize), String>) -> Made<Prim> {
        let of = &self.of.parts[at];
        let moved = self.moves[at];
        let seat = |pin: usize| seats.get(&(at, pin)).map(|pad| format!("rel {} = <{pad}>", names::SEAT));
        if let Some(file) = &of.library {
            let mut prim = Prim::new("def Xform", self.names[at].clone(), &[]);
            prim.about.push(format!("prepend references = @/{file}@"));
            moved.write(middle(of), &mut prim);
            for (pin, said) in of.pins.iter().enumerate() {
                let role = said.role.map(|role| format!("uniform token {} = \"{role}\"", names::ROLE));
                let says: Vec<String> = role.into_iter().chain(seat(pin)).collect();
                if !says.is_empty() {
                    prim.at(below(of, pin).as_str()).says.extend(says);
                }
            }
            return Ok(prim);
        }
        let (kind, says) = values(of)?;
        let schemas: &[&str] = if kind == "source" || kind == "battery" { &[names::PART, names::SOURCE] } else { &[names::PART] };
        let mut prim = Prim::new("def Xform", self.names[at].clone(), schemas);
        prim.about.insert(0, "kind = \"component\"".to_owned());
        prim.about.push(source(&format!("The circuit {}", self.given.file)));
        prim.says.push(format!("uniform token {} = \"{kind}\"", names::KIND));
        prim.says.push(format!("uniform string {} = {}", names::MODEL, quoted(&model(of))));
        prim.says.push("custom string tau:part:made = \"bought\"".to_owned());
        prim.says.extend(says);
        if let Kind::Battery | Kind::Source = of.kind {
            for (name, pin) in [names::SOURCE_PLUS, names::SOURCE_MINUS].into_iter().zip(&self.orders[at]) {
                prim.says.push(format!("rel {name} = <{}>", self.pin_path((at, *pin))));
            }
        }
        moved.write([0.0; 2], &mut prim);
        prim.below.push(self.body(of)?);
        let mut pins = Prim::new("def Scope", "Pins", &[]);
        for pin in &self.orders[at] {
            let said = &of.pins[*pin];
            let path = below(of, *pin);
            let mut one = Prim::new("def Xform", path.trim_start_matches("Pins/"), &[names::PIN]);
            let [x, y] = place(of, *pin);
            one.move_to([x, y, 0.0]);
            if let Some(number) = said.number {
                one.says.push(format!("uniform int {} = {number}", names::NUMBER));
            }
            if let Some(name) = printed(of, said) {
                one.says.push(format!("uniform string {} = {}", names::PIN_NAME, quoted(name)));
            }
            if let Some(role) = said.role {
                one.says.push(format!("uniform token {} = \"{role}\"", names::ROLE));
            }
            one.says.extend(seat(*pin));
            pins.below.push(one);
        }
        prim.below.push(pins);
        let inside: Vec<&BTreeSet<usize>> = of.inside.iter().filter(|set| set.len() > 1).collect();
        if !inside.is_empty() {
            let mut joined = Prim::new("def Scope", "Joined", &[]);
            for (count, set) in inside.iter().enumerate() {
                let all: Vec<String> = set.iter().map(|pin| format!("<{}>", self.pin_path((at, *pin)))).collect();
                let mut one = Prim::new("def Scope", format!("J{}", count + 1), &[names::NET]);
                one.says.push(format!("rel {} = [{}]", names::NET_PINS, all.join(", ")));
                joined.below.push(one);
            }
            prim.below.push(joined);
        }
        Ok(prim)
    }

    /// What the part looks like: a model of the project, or a plain box over its pins.
    fn body(&self, of: &Part) -> Made<Prim> {
        if let Some(shape) = &of.shape {
            let Some(path) = (self.given.resolve)(shape, of.at) else {
                return refused(of.at, format!("{}: there is no file for “{shape}”", of.name));
            };
            let mut body = Prim::new("def Xform", "Body", &[]);
            body.about.push(format!("prepend payload = @/{path}@"));
            return Ok(body);
        }
        let [x, y] = reach(of);
        let (high, color) = match of.kind {
            Kind::Chip => (1.5, [0.05, 0.05, 0.06]),
            Kind::Header | Kind::Connector => (8.5, [0.08, 0.08, 0.08]),
            Kind::Led => (0.8, [0.9, 0.85, 0.6]),
            Kind::Capacitor => (0.9, [0.55, 0.4, 0.25]),
            Kind::Button | Kind::Switch | Kind::Potentiometer => (4.0, [0.15, 0.15, 0.16]),
            Kind::Battery | Kind::Source => (5.0, [0.2, 0.25, 0.3]),
            Kind::TestPoint | Kind::Jumper => (0.2, [0.75, 0.6, 0.25]),
            Kind::Resistor | Kind::Inductor | Kind::Diode | Kind::Transistor | Kind::Mosfet | Kind::Crystal | Kind::Fuse => (0.6, [0.1, 0.1, 0.11]),
        };
        Ok(slab("Body", &[[-x, -y], [x, -y], [x, y], [-x, y]], [0.0, high], color))
    }
}

/// Where a pin is below its part.
fn below(of: &Part, pin: usize) -> String {
    let pin = &of.pins[pin];
    match (&pin.path, pin.number) {
        (Some(path), _) => path.clone(),
        (None, Some(number)) => format!("Pins/pin{number}"),
        (None, None) => format!("Pins/{}", prim_name(pin.names.first().map_or("", String::as_str))),
    }
}

/// What a person reads on the pin. The kind's own names say something only where its pins differ.
fn printed<'a>(of: &Part, pin: &'a Pin) -> Option<&'a str> {
    let differ = match of.kind {
        Kind::Diode | Kind::Led | Kind::Transistor | Kind::Mosfet => true,
        Kind::Capacitor => of.words.contains_key("polarized"),
        _ => false,
    };
    let is_plus = pin.names.iter().any(|name| name == "pos" || name == "terminal1");
    match of.kind {
        _ if pin.is_named => pin.names.first().map(String::as_str),
        Kind::Battery | Kind::Source => Some(if is_plus { "plus" } else { "minus" }),
        Kind::Capacitor if differ => Some(if is_plus { "plus" } else { "minus" }),
        _ if differ => pin.names.first().map(String::as_str),
        _ => None,
    }
}

/// The middle of a part of the library from where its prim is: that of its counted pins.
fn middle(of: &Part) -> [f64; 2] {
    let counted = of.pins.iter().filter(|pin| pin.number.is_some()).filter_map(|pin| pin.place);
    let ends = counted.fold(None, |ends: Option<[f64; 4]>, [x, y]| {
        let [x0, y0, x1, y1] = ends.unwrap_or([x, y, x, y]);
        Some([x0.min(x), y0.min(y), x1.max(x), y1.max(y)])
    });
    ends.map_or([0.0; 2], |[x0, y0, x1, y1]| [(x0 + x1) / 2.0, (y0 + y1) / 2.0])
}

/// Where a pin is from the middle of its part.
fn place(of: &Part, pin: usize) -> [f64; 2] {
    let middle = if of.library.is_some() { middle(of) } else { [0.0; 2] };
    match of.pins[pin].place {
        Some([x, y]) => [x - middle[0], y - middle[1]],
        // No footprint says it, so they stand in two rows.
        None => land::place(Land { pads: of.pins.len() as u32, lie: Lie::Rows { pitch: 1.27, across: 5.4 } }, pin as u32 + 1),
    }
}

/// How far a part goes from its middle, across and up.
fn reach(of: &Part) -> [f64; 2] {
    let all = (0..of.pins.len()).map(|pin| place(of, pin));
    let [x, y] = all.fold([0.0_f64; 2], |far, [x, y]| [far[0].max(x.abs()), far[1].max(y.abs())]);
    [x.max(0.5) + 0.3, y.max(0.3) + 0.3]
}

/// The order of a part's pins. A law goes from the first to the second, so the plus of a part with poles is the first, and a
/// button has one leg of each of its sides in front.
fn order(part: &Part) -> Made<Vec<usize>> {
    let all = (0..part.pins.len()).collect::<Vec<_>>();
    let front = |first: usize, second: usize| {
        let rest = all.iter().copied().filter(|pin| *pin != first && *pin != second);
        [first, second].into_iter().chain(rest).collect::<Vec<_>>()
    };
    let called = |names: &[&str]| part.pins.iter().position(|pin| pin.names.iter().any(|name| names.iter().any(|one| name.eq_ignore_ascii_case(one))));
    let needs = |count: usize| {
        if part.pins.len() == count { Ok(()) } else { refused(part.at, format!("{} has {} pins, and a {} is worked out with {count}", part.name, part.pins.len(), part.kind.word())) }
    };
    match part.kind {
        _ if part.library.is_some() => Ok(all),
        Kind::Resistor | Kind::Inductor | Kind::Fuse => needs(2).map(|()| all),
        Kind::Diode | Kind::Led | Kind::Capacitor | Kind::Battery | Kind::Source => {
            needs(2)?;
            let plus = called(&["anode", "pos", "terminal1"]).or_else(|| called(&["cathode", "neg", "terminal2"]).map(|minus| 1 - minus));
            Ok(if plus == Some(1) { vec![1, 0] } else { all })
        }
        Kind::Potentiometer => {
            if part.pins.len() == 2 {
                return refused(part.at, format!("{} has two pins, so nothing says where it stands. Give it pinVariant=\"three_pin\": pin 2 is the one that slides", part.name));
            }
            needs(3).map(|()| all)
        }
        Kind::Transistor | Kind::Mosfet => needs(3).map(|()| all),
        Kind::Button | Kind::Switch => {
            let pairs = part.inside.iter().flat_map(|set| set.iter().zip(set.iter().skip(1)).map(|(a, b)| [*a as u32, *b as u32]));
            if let Some(kind) = part.words.get("type").filter(|kind| *kind != "spst") {
                return refused(part.at, format!("{} is a switch of the kind {kind}, and Rev0 can work out spst alone", part.name));
            }
            match two_sides(&unite_all(part.pins.len(), pairs)) {
                Some([first, second]) => Ok(front(first, second)),
                None => refused(part.at, format!("{} has {} legs. Say which are one in internallyConnectedPins, so that two sides are left", part.name, part.pins.len())),
            }
        }
        Kind::Crystal | Kind::Chip | Kind::Header | Kind::Jumper | Kind::Connector | Kind::TestPoint => Ok(all),
    }
}

/// What a shop calls it, or else what it is in words.
fn model(of: &Part) -> String {
    if !of.model.is_empty() {
        return of.model.clone();
    }
    let word = |name: &str| of.words.get(name).map_or("", String::as_str);
    let is = |name: &'static str| of.words.contains_key(name).then_some(name);
    match of.kind {
        Kind::Transistor => format!("{} transistor", word("type")).trim().to_owned(),
        Kind::Mosfet => format!("{}-channel {} mosfet", word("channelType"), word("mosfetMode")).replace("  ", " ").trim_start_matches('-').to_owned(),
        Kind::Diode => {
            let kind = ["schottky", "zener", "avalanche", "photo", "tvs"].into_iter().find_map(is).unwrap_or(word("variant"));
            format!("{kind} diode").trim().to_owned()
        }
        Kind::Led => format!("{} led", word("color")).trim().to_owned(),
        _ => String::new(),
    }
}

/// The volts of a lamp at 20 mA, by its colour.
fn lamp(color: &str) -> Option<f64> {
    Some(match color.to_ascii_lowercase().as_str() {
        "red" | "" => 2.0,
        "orange" | "yellow" | "amber" => 2.1,
        "green" => 2.2,
        "blue" | "white" | "pink" | "purple" => 3.2,
        "infrared" | "ir" => 1.3,
        _ => return None,
    })
}

/// The kind of a part in the words of circuits, and its numbers.
fn values(of: &Part) -> Made<(&'static str, Vec<String>)> {
    let number = |name: &str| of.numbers.get(name).copied();
    let mut says = Vec::new();
    let value = |name: &'static str, attribute: &str, says: &mut Vec<String>| match number(name) {
        Some(value) if value > 0.0 => {
            says.push(stated(attribute, value));
            says.extend(of.tolerance.map(|share| stated(names::TOLERANCE, share)));
            Ok(())
        }
        Some(value) => refused(of.at, format!("{} has a {name} of {value}. Rev0 works out only more than nothing", of.name)),
        None => refused(of.at, format!("{} needs a {name}", of.name)),
    };
    let kind = match of.kind {
        Kind::Resistor => {
            value("resistance", names::RESISTANCE, &mut says)?;
            "resistor"
        }
        Kind::Capacitor => {
            value("capacitance", names::CAPACITANCE, &mut says)?;
            if of.words.contains_key("polarized") {
                says.push(format!("uniform bool {} = true", names::POLARISED));
            }
            says.extend(number("maxVoltageRating").map(|volts| stated(names::RATED_VOLTAGE_MOST, volts)));
            "capacitor"
        }
        Kind::Inductor => {
            value("inductance", names::INDUCTANCE, &mut says)?;
            says.push(assumed(names::SERIES_RESISTANCE, 0.1, "The circuit does not say what its wire resists. An order of size for a coil of a power supply"));
            says.extend(number("maxCurrentRating").map(|amperes| stated(names::RATED_CURRENT_MOST, amperes)));
            "inductor"
        }
        Kind::Diode => {
            // A zener is used the other way round, and no law here has that.
            if let Some(kind) = ["zener", "avalanche", "photo", "tvs"].into_iter().find(|kind| of.words.contains_key(kind) || of.words.get("variant").is_some_and(|word| word == kind)) {
                return refused(of.at, format!("{} is a diode of the kind {kind}, and Rev0 can work out only one that lets current through one way", of.name));
            }
            let is_schottky = of.words.contains_key("schottky") || of.words.get("variant").is_some_and(|word| word == "schottky");
            let (volts, what) = if is_schottky { (0.35, "a small Schottky diode") } else { (0.7, "a small silicon diode") };
            let why = format!("The circuit does not say it. An order of size for {what} at 10 mA");
            says.extend([assumed(names::FORWARD_VOLTAGE, volts, &why), assumed(names::FORWARD_CURRENT, 0.01, &why), assumed(names::SOFTNESS, 1.8, &why)]);
            "diode"
        }
        Kind::Led => {
            let color = of.words.get("color").map_or("", String::as_str);
            let Some(volts) = lamp(color) else { return refused(of.at, format!("{}: Rev0 does not know how many volts a lamp of the colour “{color}” takes", of.name)) };
            let why = "The circuit does not say it. An order of size for a lamp of its colour at 20 mA";
            says.extend([assumed(names::FORWARD_VOLTAGE, volts, why), assumed(names::FORWARD_CURRENT, 0.02, why), assumed(names::SOFTNESS, 2.0, why)]);
            "led"
        }
        Kind::Button => "button",
        Kind::Switch => {
            if of.words.contains_key("isNormallyClosed") {
                says.push(format!("bool {} = true", names::CLOSED));
            }
            "switch"
        }
        Kind::Potentiometer => {
            value("maxResistance", names::RESISTANCE, &mut says)?;
            "potentiometer"
        }
        Kind::Fuse => {
            let Some(amperes) = number("currentRating").filter(|amperes| *amperes > 0.0) else { return refused(of.at, format!("{} needs a currentRating above nothing", of.name)) };
            // A tenth of a volt at its rating.
            says.push(assumed(names::RESISTANCE, 0.1 / amperes, "The circuit does not say it. An order of size: a tenth of a volt at the current that it is made for"));
            says.push(stated(names::RATED_CURRENT_MOST, amperes));
            says.extend(number("voltageRating").map(|volts| stated(names::RATED_VOLTAGE_MOST, volts)));
            "fuse"
        }
        Kind::Battery | Kind::Source => {
            let wave = of.words.get("waveShape").filter(|wave| *wave != "dc").map(String::as_str);
            if wave.is_some() || number("frequency").is_some() || number("peakToPeakVoltage").is_some() {
                return refused(of.at, format!("{} gives a wave, and Rev0 can work out only a source of steady volts", of.name));
            }
            let Some(volts) = number("voltage") else { return refused(of.at, format!("{} needs a voltage", of.name)) };
            says.push(stated(names::SOURCE_VOLTAGE, volts));
            if of.kind == Kind::Battery { "battery" } else { "source" }
        }
        Kind::Transistor | Kind::Mosfet => "transistor",
        Kind::Crystal => "crystal",
        Kind::Chip => "chip",
        Kind::Header | Kind::Jumper | Kind::Connector | Kind::TestPoint => "connector",
    };
    Ok((kind, says))
}

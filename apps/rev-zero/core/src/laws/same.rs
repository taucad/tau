//! Whether two models say the same. The numbers of frames, points and the like are only names, so each part is written out as
//! what it speaks of: where the frames are, what the path runs past, and so on. Then every part of the one has to be a part
//! of the other. What finds a solver's words in a model is held against the model by this, so it need not be trusted.

use super::curve::Curve;
use std::sync::Arc;

use super::model::{Live, Model, Over, STILL, Step};
use super::part::{Measure, Part, Prim, Shape, Signal};
use super::region::Region;

/// How far apart two numbers may be that are the same but for rounding: a share of them, and for what should be nought.
const ROUNDING: f64 = 1e-9;
const NOUGHT: f64 = 1e-12;

/// What a part says: the words, and the numbers in the order of the words.
#[derive(Clone, Debug, Default, PartialEq)]
struct Sentence {
    words: String,
    numbers: Vec<f64>,
}

impl Sentence {
    fn word(&mut self, word: &str) {
        self.words.push_str(word);
        self.words.push(' ');
    }

    fn count(&mut self, number: impl std::fmt::Display) {
        self.word(&number.to_string());
    }

    fn says(&self, other: &Self) -> bool {
        let near = |(one, other): (&f64, &f64)| one == other || (one - other).abs() <= (ROUNDING * one.abs()).max(NOUGHT);
        self.words == other.words && self.numbers.len() == other.numbers.len() && self.numbers.iter().zip(&other.numbers).all(near)
    }
}

/// Gives every one of the first `count` things another of its own that is like it. The first that has none, if there is one.
pub fn unmatched(count: usize, others: usize, is_like: impl Fn(usize, usize) -> bool) -> Option<usize> {
    let mut is_taken = vec![false; others];
    (0..count).find(|one| {
        // They are nearly always in the same order.
        let all = (*one..others).chain(0..(*one).min(others));
        let own = all.into_iter().find(|other| !is_taken[*other] && is_like(*one, *other));
        own.is_none_or(|own| std::mem::replace(&mut is_taken[own], true))
    })
}

/// What `one` says and `other` does not, by the number of a part of it where it is a part.
pub fn differs(one: &Model, other: &Model) -> Option<Option<u32>> {
    let (ours, theirs) = (one.sentences(), other.sentences());
    let missing = unmatched(ours.len(), theirs.len(), |i, j| ours[i].1.says(&theirs[j].1));
    match missing {
        Some(at) => Some(ours[at].0),
        None if theirs.len() > ours.len() => Some(None),
        None => None,
    }
}

type Vector = [f64; 3];

fn turned([w, x, y, z]: [f64; 4], v: Vector) -> Vector {
    let cross = |a: Vector, b: Vector| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let q = [x, y, z];
    let t = cross(q, v).map(|c| 2.0 * c);
    let more = cross(q, t);
    std::array::from_fn(|i| v[i] + w * t[i] + more[i])
}

/// What some points of one frame carry, or what is given to them: how much, about where, and how far out. Points with the
/// same of these are the same to every motion of the frame (`points_carry` of the proofs).
#[derive(Clone, Copy, Default)]
struct Spread {
    much: f64,
    first: Vector,
    second: [Vector; 3],
}

impl Spread {
    fn add(&mut self, much: f64, at: Vector) {
        self.much += much;
        for i in 0..3 {
            self.first[i] += much * at[i];
            (0..3).for_each(|j| self.second[i][j] += much * at[i] * at[j]);
        }
    }

    /// The middle, and how far out it is, so that small things are told apart as well as large ones.
    fn tell(&self, to: &mut Sentence) {
        let middle = self.first.map(|sum| sum / self.much);
        let about = |i: usize, j: usize| self.second[i][j] / self.much - middle[i] * middle[j];
        let far = (about(0, 0) + about(1, 1) + about(2, 2)).max(0.0);
        to.numbers.push(self.much);
        to.numbers.extend(middle);
        to.numbers.push(far.sqrt());
        // Shares of that. They are at most one, so what may be off is a share of one, also where they should be nought.
        let share = |(i, j)| if far > 1e-18 { about(i, j) / far * (NOUGHT / ROUNDING) } else { 0.0 };
        to.numbers.extend([(0, 0), (1, 1), (0, 1), (0, 2), (1, 2)].map(share));
    }
}

impl Model {
    /// The point whose three places in the still frame a part speaks of.
    fn carried(&self, part: &Part) -> Option<u32> {
        let way = |measure: &Measure| match measure.as_prim() {
            Some(Prim::Place { frame: STILL, point, way }) => Some((point, way)),
            _ => None,
        };
        match &part.measures[..] {
            [x, y, z] => match [way(x)?, way(y)?, way(z)?] {
                [(one, 0), (two, 1), (three, 2)] if one == two && two == three => Some(one),
                _ => None,
            },
            _ => None,
        }
    }

    fn sentences(&self) -> Vec<(Option<u32>, Sentence)> {
        // For each frame what is carried, and what is given along each of the three ways.
        let mut spreads: Vec<(u32, u32, [Spread; 4])> = Vec::new();
        let mut all = Vec::new();
        for part in &self.parts {
            let is_plain = part.most.is_none() && part.begins.is_none() && part.ends.is_none();
            let numbers = match &part.shape {
                Shape::Carries(much) => Some([*much, 0.0, 0.0, 0.0]),
                Shape::Gives(given) => match given[..] {
                    [Signal::Steady(x), Signal::Steady(y), Signal::Steady(z)] => Some([0.0, x, y, z]),
                    _ => None,
                },
                _ => None,
            };
            let (Some(point), Some(numbers), true) = (self.carried(part), numbers, is_plain) else {
                all.push((Some(part.id), self.sentence(part)));
                continue;
            };
            let point = self.points[point as usize];
            let (frame, at, _) = self.seen(point.frame, point.at, [[0.0; 3]; 2]);
            let known = spreads.iter().position(|(own, ..)| *own == frame).unwrap_or(spreads.len());
            if known == spreads.len() {
                spreads.push((frame, part.id, [Spread::default(); 4]));
            }
            spreads[known].2.iter_mut().zip(numbers).filter(|(_, much)| *much != 0.0).for_each(|(sum, much)| sum.add(much, at));
        }
        for (frame, part, sums) in spreads {
            let mut to = Sentence::default();
            to.word("matter");
            to.count(frame);
            for (way, sum) in sums.iter().enumerate().filter(|(_, sum)| sum.much != 0.0) {
                to.count(way);
                sum.tell(&mut to);
            }
            all.push((Some(part), to));
        }
        for frame in self.frames.iter().filter(|frame| frame.is_loose) {
            let mut to = Sentence::default();
            to.word("loose");
            to.count(frame.within);
            to.numbers.extend(frame.at);
            to.numbers.extend(turned(frame.turn, [1.0, 0.0, 0.0]));
            to.numbers.extend(turned(frame.turn, [0.0, 0.0, 1.0]));
            all.push((None, to));
        }
        for every in &self.every {
            for part in &every.parts {
                let mut to = self.sentence(part);
                to.word(if every.over == Over::Cells { "each-cell" } else { "each-node" });
                to.count(every.field);
                all.push((Some(part.id), to));
            }
        }
        for skin in &self.skins {
            let mut to = Sentence::default();
            to.word("skin");
            self.region(&mut to, skin.region);
            match skin.feel {
                None => to.word("as-it-touches"),
                Some(feel) => {
                    to.numbers.extend([feel.grip, feel.back, feel.sticks]);
                    [feel.spin, feel.roll].into_iter().for_each(|number| say_maybe(&mut to, number));
                }
            }
            all.push((None, to));
        }
        for [one, other] in &self.apart {
            let mut to = Sentence::default();
            to.word("apart-from");
            to.count(one.min(other));
            to.count(one.max(other));
            all.push((None, to));
        }
        // Fields are long, and nothing makes new ones: the same field is the very same numbers.
        for field in &self.fields {
            let mut to = Sentence::default();
            to.word("field");
            to.numbers.extend(field.at.into_iter().chain(turned(field.turn, [1.0, 0.0, 0.0])).chain(turned(field.turn, [0.0, 0.0, 1.0])));
            to.count(digest(&field.nodes, &field.cells));
            all.push((None, to));
        }
        all
    }

    fn region(&self, to: &mut Sentence, region: u32) {
        let placed = &self.regions[region as usize];
        let ways = [[1.0, 0.0, 0.0], [0.0, 0.0, 1.0]].map(|way| turned(placed.turn, way));
        self.put(to, placed.frame, placed.at, &ways);
        self.say_region(to, &placed.region);
    }

    /// The loose frame that something stands still in, and where a point of it is there and how a direction of it points.
    fn seen(&self, mut frame: u32, mut at: Vector, mut ways: [Vector; 2]) -> (u32, Vector, [Vector; 2]) {
        loop {
            let own = &self.frames[frame as usize];
            if own.is_loose || frame == STILL {
                return (frame, at, ways);
            }
            let moved = turned(own.turn, at);
            at = std::array::from_fn(|i| moved[i] + own.at[i]);
            ways = ways.map(|way| turned(own.turn, way));
            frame = own.within;
        }
    }

    fn put(&self, to: &mut Sentence, frame: u32, at: Vector, ways: &[Vector]) {
        let mut both = [[0.0; 3]; 2];
        both[..ways.len()].copy_from_slice(ways);
        let (frame, at, seen) = self.seen(frame, at, both);
        to.count(frame);
        to.numbers.extend(at);
        seen[..ways.len()].iter().for_each(|way| to.numbers.extend(way));
    }

    fn point(&self, to: &mut Sentence, point: u32) {
        let point = &self.points[point as usize];
        self.put(to, point.frame, point.at, &[]);
    }

    fn path(&self, to: &mut Sentence, path: u32) {
        for step in &self.paths[path as usize] {
            match step {
                Step::Through { point, grip } => {
                    to.word("through");
                    self.point(to, *point);
                    to.numbers.push(*grip);
                }
                Step::Round { region, side, grip } => {
                    to.word("round");
                    self.region(to, *region);
                    if let Some(side) = side {
                        to.word("beside");
                        self.point(to, *side);
                    }
                    to.numbers.push(*grip);
                }
            }
        }
    }

    fn prim(&self, to: &mut Sentence, prim: Prim, is_named: bool) {
        match prim {
            // A number that is kept is known by what it is kept beside.
            Prim::Own(own) => {
                to.word("own");
                let is_beside = |measure: &&Measure| measure.0.len() > 1 && measure.0.iter().any(|term| term.of == prim);
                let beside = self.all_parts().flat_map(|part| &part.measures).find(is_beside);
                match beside {
                    Some(beside) if !is_named => beside.0.iter().for_each(|term| {
                        to.numbers.push(term.times);
                        self.prim(to, term.of, true);
                        if let Prim::Own(other) = term.of {
                            to.word(if other == own { "itself" } else { "another" });
                        }
                    }),
                    _ => to.word(&format!("{:?}", self.owns.get(own as usize))),
                }
            }
            // What is alike when both turn about X together is said without that turn.
            Prim::Apart { a, b, way } => {
                to.word("apart");
                to.count(way);
                [a, b].into_iter().for_each(|frame| self.put(to, frame, [0.0; 3], &[[1.0, 0.0, 0.0]]));
            }
            Prim::Lean { a, b } => {
                to.word("lean");
                [a, b].into_iter().for_each(|frame| self.put(to, frame, [0.0; 3], &[[1.0, 0.0, 0.0]]));
            }
            Prim::Place { frame, point, way } => {
                to.word("place");
                to.count(way);
                self.put(to, frame, [0.0; 3], &[[1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]);
                self.point(to, point);
            }
            Prim::Distance { p, q } => {
                to.word("distance");
                [p, q].into_iter().for_each(|point| self.point(to, point));
            }
            Prim::Along(path) => {
                to.word("along");
                self.path(to, path);
            }
            Prim::Wraps { path, region } => {
                to.word("wraps");
                to.count(region);
                self.path(to, path);
            }
            Prim::Gap { .. } | Prim::Slip { .. } | Prim::Slope { .. } | Prim::Level { .. } => to.word(&format!("{prim:?}")),
        }
    }

    fn measure(&self, to: &mut Sentence, measure: &Measure) {
        to.word("measure");
        for term in &measure.0 {
            to.word(&format!("{:?}", term.counts));
            to.numbers.push(term.times);
            self.prim(to, term.of, false);
        }
        // Where a turn starts from is told, because it may have gone round before.
        if let Some((_, start)) = self.first.values.iter().find(|(of, _)| of == measure) {
            to.word("from");
            to.numbers.push(*start);
        }
    }

    fn signal(&self, to: &mut Sentence, signal: &Signal) {
        match signal {
            Signal::Steady(number) => {
                to.word("steady");
                to.numbers.push(*number);
            }
            Signal::Clock(curve) => {
                to.word("clock");
                say_curve(to, curve);
            }
            Signal::Live(live) => match &self.lives[*live as usize] {
                Live::Given => {
                    to.word("given");
                    to.count(live);
                }
                Live::AtRest(measure) => {
                    to.word("at-rest");
                    self.measure(to, measure);
                }
            },
            Signal::Value(measure) => {
                to.word("value");
                self.measure(to, measure);
            }
            Signal::Rate(measure) => {
                to.word("rate");
                self.measure(to, measure);
            }
            Signal::Effort { part, component } => {
                to.word("effort");
                to.count(component);
                if let Some(part) = self.parts.iter().find(|other| other.id == *part) {
                    part.measures.iter().for_each(|measure| self.measure(to, measure));
                }
            }
            Signal::Plus(two) | Signal::Times(two) => {
                to.word(if matches!(signal, Signal::Plus(_)) { "plus" } else { "times" });
                two.iter().for_each(|one| self.signal(to, one));
            }
            Signal::Curve(curve, of) => {
                to.word("curve");
                say_curve(to, curve);
                self.signal(to, of);
            }
        }
    }

    fn sentence(&self, part: &Part) -> Sentence {
        let mut to = Sentence::default();
        part.measures.iter().for_each(|measure| self.measure(&mut to, measure));
        to.word("so");
        match &part.shape {
            Shape::Responds { by, rest, resist, within } => {
                to.word("responds");
                self.signal(&mut to, by);
                say_curve(&mut to, rest);
                say_curve(&mut to, resist);
                say_maybe(&mut to, *within);
            }
            Shape::Carries(much) => {
                to.word("carries");
                to.numbers.push(*much);
            }
            Shape::Rubs(most) => {
                to.word("rubs");
                self.signal(&mut to, most);
            }
            Shape::Bounds { lo, hi } => {
                to.word("bounds");
                say_maybe(&mut to, *lo);
                say_maybe(&mut to, *hi);
            }
            Shape::Passes(all) => {
                to.word("passes");
                all.iter().for_each(|one| self.signal(&mut to, one));
            }
            Shape::Gives(all) => {
                to.word("gives");
                all.iter().for_each(|one| self.signal(&mut to, one));
            }
            Shape::Sets(all) => {
                to.word("sets");
                all.iter().flatten().for_each(|one| self.signal(&mut to, one));
            }
        }
        [part.most, part.back, part.begins, part.ends].into_iter().for_each(|number| say_maybe(&mut to, number));
        // Those that let go together: how many, and how they bear.
        if let Some(group) = part.group {
            to.word("with");
            let bears = self.parts.iter().filter(|other| other.group == Some(group)).map(|other| other.most.unwrap_or(f64::INFINITY));
            let mut bears: Vec<f64> = bears.collect();
            bears.sort_by(f64::total_cmp);
            to.count(bears.len());
            to.numbers.extend(bears);
        }
        to
    }
}

fn say_curve(to: &mut Sentence, curve: &Curve) {
    match curve {
        Curve::Pieces { start, value, slope, knots } => {
            to.word("pieces");
            to.count(knots.len());
            to.numbers.extend([*start, *value, *slope]);
            knots.iter().for_each(|knot| to.numbers.extend([knot.at, knot.value].iter().chain(&knot.more).copied()));
        }
        Curve::Grows { size, over } => {
            to.word("grows");
            to.numbers.extend([*size, *over]);
        }
        Curve::Levels { size, over } => {
            to.word("levels");
            to.numbers.extend([*size, *over]);
        }
        Curve::Shares { size, from, slope } => {
            to.word("shares");
            to.numbers.extend([*size, *from, *slope]);
        }
        Curve::Waves { size, turn, from } => {
            to.word("waves");
            to.numbers.extend([*size, *turn, *from]);
        }
        Curve::Again { every, climbs, of } => {
            to.word("again");
            to.numbers.extend([*every, *climbs]);
            say_curve(to, of);
        }
    }
}

fn say_maybe(to: &mut Sentence, number: Option<f64>) {
    match number {
        Some(number) => to.numbers.push(number),
        None => to.word("open"),
    }
}

/// A number that two lists share only if they are the same, but for a chance that never comes.
fn digest(nodes: &[Vector], cells: &super::model::Cells) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    nodes.as_flattened().iter().for_each(|c| c.to_bits().hash(&mut hasher));
    cells.told(&mut hasher);
    hasher.finish()
}

impl super::model::Cells {
    fn told(&self, hasher: &mut impl std::hash::Hasher) {
        use std::hash::Hash;
        std::mem::discriminant(self).hash(hasher);
        match self {
            Self::Line => {}
            Self::Triangles(all) => all.hash(hasher),
            Self::Tetrahedra(all) => all.hash(hasher),
            Self::Blocks { counts, points, tetrahedra } => {
                counts.hash(hasher);
                points.as_flattened().iter().for_each(|c| c.to_bits().hash(hasher));
                tetrahedra.hash(hasher);
            }
        }
    }
}

impl Model {
    fn say_region(&self, to: &mut Sentence, region: &Region) {
        match region {
            Region::Point => to.word("point"),
            Region::Half => to.word("half"),
            Region::Cells { dim, store } => {
                to.word("cells");
                to.count(dim);
                to.count(store);
            }
            Region::Bounded(store) => {
                to.word("bounded");
                // It is kept once, and who speaks of it holds the same.
                to.count(self.stores.get(*store as usize).map_or(0, |store| Arc::as_ptr(store) as usize));
            }
            Region::Stretch { way, half, of } => {
                to.word("stretch");
                to.count(way);
                to.numbers.push(*half);
                self.say_region(to, of);
            }
            Region::Round { flat, radius, of } => {
                to.word(if *flat { "flat" } else { "round" });
                to.numbers.push(*radius);
                self.say_region(to, of);
            }
            Region::Image { by, of } => {
                to.word("image");
                to.numbers.extend(by);
                self.say_region(to, of);
            }
        }
    }
}

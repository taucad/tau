//! Which tests a model needs as it is now, and the name of what each reads.
//!
//! Nothing here decides: which pairs of parts can clash is in `protocol/verify.rs`, and that a new neighbour shows as a test
//! that has not run is `new_neighbour` in `specs/verify/Checklist.lean`. This finds the parts and their neighbours and gives
//! each question its name.
//!
//! A part is named by its shape and never by where it stands. Two parts are named by both shapes and how the second lies to the
//! first, in whole steps ([`in_steps`]), so a machine that was carried across the room reads the same.

use std::collections::HashMap;

use super::{NeededLimit, NeededTest, TestAsks};
use crate::matrix::Matrix;
use crate::mesh::PartMesh;
use crate::names::name_words;
use crate::protocol::{LimitSide, PartWay, TestBox, TestCost, in_steps, may_clash, way_together};
use crate::study::{Namer, Study, StudyBound, StudyKind, question_name, study_title};
use crate::ways::Ways;

/// A mesh by its content, and the box around it in its own space. Worked out once for each mesh.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct NamedMesh {
    pub name: Vec<u8>,
    pub low: Vec<f64>,
    pub high: Vec<f64>,
}

/// A placed piece of the drawing. Only those of the project's own model: what stands beside it is not tested.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TestPiece {
    /// The part it is of, as in [`crate::Instance`].
    pub part: Option<String>,
    /// What its own file calls it, as in [`crate::Instance`].
    pub within: Option<String>,
    pub mesh: NamedMesh,
    /// These are as in [`crate::Instance`].
    pub transform: Vec<f32>,
    pub material: Option<String>,
    pub made: Option<PartWay>,
}

/// A study of the project.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct AskedStudy {
    /// From the project's root, such as `studies/shelf.json`.
    pub file: String,
    pub study: Study,
    /// Stands for all that the study reads of the model. `None` when the app cannot answer it yet.
    pub reads: Option<Vec<u8>>,
}

#[uniffi::export]
pub fn mesh_name(mesh: PartMesh) -> NamedMesh {
    named(&mesh)
}

/// The name of a mesh, from all that a test gets of it.
pub(super) fn named(mesh: &PartMesh) -> NamedMesh {
    let mut around: Option<Around> = None;
    points(mesh).for_each(|p| grow(&mut around, p));
    let Around { low, high } = around.unwrap_or_default();
    NamedMesh { name: Namer::new("mesh").bytes(&mesh.vertices).bytes(&mesh.indices).done().to_vec(), low: low.to_vec(), high: high.to_vec() }
}

pub(super) fn points(mesh: &PartMesh) -> impl Iterator<Item = [f64; 3]> + '_ {
    let number = |bytes: &[u8]| bytes.try_into().map_or(0.0, |bytes| f64::from(f32::from_le_bytes(bytes)));
    mesh.vertices.chunks_exact(24).map(move |v| [number(&v[0..4]), number(&v[4..8]), number(&v[8..12])])
}

/// A box in millimetres.
#[derive(Clone, Copy, Default)]
pub(super) struct Around {
    pub low: [f64; 3],
    pub high: [f64; 3],
}

impl Around {
    /// As the rules take it.
    pub fn steps(&self) -> TestBox {
        let steps = |p: [f64; 3]| p.map(|at| in_steps(at, 1e2));
        TestBox { low: steps(self.low), high: steps(self.high) }
    }
}

pub(super) fn grow(around: &mut Option<Around>, p: [f64; 3]) {
    let Around { low, high } = around.get_or_insert(Around { low: p, high: p });
    for axis in 0..3 {
        low[axis] = low[axis].min(p[axis]);
        high[axis] = high[axis].max(p[axis]);
    }
}

/// A part with all of its pieces.
pub(super) struct Whole<'a> {
    pub name: Option<&'a str>,
    /// Each by its place in what was given, and where it lies in the part's own space.
    pub pieces: Vec<(usize, Place)>,
    /// From the part's own space into the model.
    pub stand: Matrix,
    /// Stands for its shape alone.
    pub shape: Vec<u8>,
    /// Which of its pieces the model leaves to be sawn: the netting of a frame says itself that it is bought. All of them when
    /// it leaves none.
    pub sawn: Vec<bool>,
    around: Around,
}

impl Whole<'_> {
    /// How it is made, and `None` when nobody can say or its pieces are made in several ways.
    fn way(&self, pieces: &[TestPiece], ways: &Ways) -> Option<PartWay> {
        let own = self.pieces.iter().map(|(index, _)| &pieces[*index]);
        let of = |piece: &TestPiece| ways.of(self.name, piece.within.as_deref(), piece.made, piece.material.as_deref());
        // A frame with its netting on it is still made of timber.
        let is_timber = || self.pieces.iter().zip(&self.sawn).filter(|(_, sawn)| **sawn).all(|((index, _), _)| of(&pieces[*index]) == Some(PartWay::Woodworking));
        way_together(own.map(of)).ok().flatten().or_else(|| is_timber().then_some(PartWay::Woodworking))
    }
}

/// The parts in the order the model has them. The pieces of one need not stand next to each other.
pub(super) fn wholes(pieces: &[TestPiece]) -> Vec<Whole<'_>> {
    let mut places: HashMap<Option<&str>, usize> = HashMap::new();
    let mut groups: Vec<(Option<&str>, Vec<usize>)> = Vec::new();
    for (index, piece) in pieces.iter().enumerate() {
        let name = piece.part.as_deref();
        let place = *places.entry(name).or_insert(groups.len());
        match groups.get_mut(place) {
            Some((_, own)) => own.push(index),
            None => groups.push((name, vec![index])),
        }
    }
    groups.into_iter().map(|(name, own)| whole(name, &own, pieces)).collect()
}

fn whole<'a>(name: Option<&'a str>, own: &[usize], pieces: &[TestPiece]) -> Whole<'a> {
    let placed = |index: usize| matrix(&pieces[index].transform);
    let first = own.first().map_or(Matrix::IDENTITY, |index| placed(*index));
    // A mirror or another size makes another shape, so it stays in the part.
    let stand = if first.is_move() { first } else { Matrix::translate(std::array::from_fn(|axis| first.0[axis][3])) };
    let back = stand.inverse().unwrap_or(Matrix::IDENTITY);
    let mut namer = Namer::new("part").count(own.len());
    let mut around = None;
    let mut inside = Vec::with_capacity(own.len());
    for index in own {
        let NamedMesh { name, low, high } = &pieces[*index].mesh;
        let place = Place::of(&if own.len() == 1 && first.is_move() { Matrix::IDENTITY } else { back.then_inside(&placed(*index)) });
        namer = place.name(namer.bytes(name));
        let at = placed(*index);
        for corner in 0..8 {
            let p = std::array::from_fn(|axis| [low, high][corner >> axis & 1].get(axis).copied().unwrap_or(0.0));
            grow(&mut around, at.apply(p));
        }
        inside.push((*index, place));
    }
    let around = around.unwrap_or_default();
    let mut sawn: Vec<bool> = own.iter().map(|index| matches!(pieces[*index].made, None | Some(PartWay::Woodworking))).collect();
    if !sawn.contains(&true) {
        sawn.fill(true);
    }
    Whole { name, pieces: inside, stand, shape: namer.done().to_vec(), sawn, around }
}

fn matrix(columns: &[f32]) -> Matrix {
    if columns.len() != 16 {
        return Matrix::IDENTITY;
    }
    Matrix(std::array::from_fn(|row| std::array::from_fn(|column| f64::from(columns[column * 4 + row]))))
}

/// Where one thing lies in the space of another, in whole steps: a hundredth of a millimetre for a shift, and as much for each
/// 100 mm of a part in how it is turned. It is all that a test gets of a place, and all of it is in the test's name, so no
/// test can read more of a place than its name says.
///
/// Places are single precision, so a part far from the origin is off by some hundred-thousandths. Now and then that crosses a
/// border all the same, and then a quick test runs once more than it had to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Place([[i64; 4]; 3]);

impl Place {
    /// How many steps there are in one.
    fn fine(column: usize) -> f64 {
        if column == 3 { 1e2 } else { 1e4 }
    }

    fn of(place: &Matrix) -> Self {
        Self(std::array::from_fn(|row| std::array::from_fn(|column| in_steps(place.0[row][column], Self::fine(column)))))
    }

    pub fn matrix(&self) -> Matrix {
        let mut place = Matrix::IDENTITY;
        for (row, steps) in self.0.iter().enumerate() {
            for (column, step) in steps.iter().enumerate() {
                place.0[row][column] = *step as f64 / Self::fine(column);
            }
        }
        place
    }

    fn name(&self, namer: Namer) -> Namer {
        self.0.iter().flatten().fold(namer, |namer, step| namer.whole(*step))
    }
}

/// Two parts and how one lies to the other, the same whichever is asked about.
pub(super) struct Pair<'a, 'b> {
    pub first: &'a Whole<'b>,
    pub second: &'a Whole<'b>,
    /// The second in the space of the first.
    pub to: Place,
    pub name: Vec<u8>,
    /// What the other part is called, for the words of the answer.
    pub called: &'b str,
}

fn pair<'a, 'b>(one: &'a Whole<'b>, other: &'a Whole<'b>) -> Pair<'a, 'b> {
    let to = |a: &Whole<'_>, b: &Whole<'_>| Place::of(&a.stand.inverse().unwrap_or(Matrix::IDENTITY).then_inside(&b.stand));
    let (there, back) = (to(one, other), to(other, one));
    // Of two copies nothing says which is first, so the smaller place does.
    let (first, second, to) = if (&one.shape, there) <= (&other.shape, back) { (one, other, there) } else { (other, one, back) };
    let name = to.name(Namer::new("pair").bytes(&first.shape).bytes(&second.shape)).done().to_vec();
    let called = other.name.map_or("another part", |name| name.rsplit('/').next().unwrap_or(name));
    Pair { first, second, to, name, called }
}

/// A part with each of those that can clash with it. The order in the model is not read, so it is not theirs.
pub(super) fn pairs<'a, 'b>(wholes: &'a [Whole<'b>], near: &[Vec<usize>], at: usize) -> Vec<Pair<'a, 'b>> {
    let mut pairs: Vec<Pair<'a, 'b>> = near[at].iter().map(|other| pair(&wholes[at], &wholes[*other])).collect();
    pairs.sort_unstable_by(|a, b| (&a.name, a.called).cmp(&(&b.name, b.called)));
    pairs
}

/// Stands for all that a test of the app itself reads: what [`TestRecord::run_rule`](super::TestRecord::run_rule) hands to it
/// and nothing else. It is worked out when the list is made, and once more from what a run was given.
pub(super) fn rule_name(rule: &str, part: &Whole<'_>, pairs: &[Pair<'_, '_>]) -> Option<Vec<u8>> {
    let namer = match rule {
        CLOSED | ONE_PIECE | PRINTS | RESIN | CUT => Namer::new(rule).bytes(&part.shape),
        WOOD => part.sawn.iter().fold(Namer::new(WOOD).bytes(&part.shape), |namer, sawn| namer.count(usize::from(*sawn))),
        CLEAR => pairs.iter().fold(Namer::new(CLEAR).count(pairs.len()), |namer, pair| namer.bytes(&pair.name).text(pair.called)),
        _ => return None,
    };
    Some(namer.done().to_vec())
}

/// `Top/Cap` as “Cap (Top)”, in the words that a part has everywhere in the app.
pub(super) fn called(end: &str) -> String {
    let mut names: Vec<String> = end.split('/').map(name_words).collect();
    let name = names.pop().unwrap_or_default();
    if names.is_empty() { name } else { format!("{name} ({})", names.join(", ")) }
}

/// The shortest end of a part's name that none of its copies has. `None` when it has no copies.
fn told_apart<'a>(wholes: &[Whole<'a>], at: usize) -> Option<&'a str> {
    let name = wholes[at].name?;
    let copies: Vec<&str> = wholes.iter().filter(|one| one.shape == wholes[at].shape).filter_map(|one| one.name).filter(|one| *one != name).collect();
    if copies.is_empty() {
        return None;
    }
    let ends = name.rmatch_indices('/').map(|(slash, _)| &name[slash + 1..]).filter(|end| !end.is_empty());
    Some(ends.into_iter().find(|end| !copies.iter().any(|copy| copy.strip_suffix(*end).is_some_and(|rest| rest.is_empty() || rest.ends_with('/')))).unwrap_or(name))
}

/// For each part, the places of those that can clash with it.
pub(super) fn neighbours(wholes: &[Whole<'_>]) -> Vec<Vec<usize>> {
    let mut order: Vec<usize> = (0..wholes.len()).collect();
    order.sort_by(|a, b| wholes[*a].around.low[0].total_cmp(&wholes[*b].around.low[0]));
    let boxes: Vec<TestBox> = wholes.iter().map(|whole| whole.around.steps()).collect();
    let mut near = vec![Vec::new(); wholes.len()];
    for (at, one) in order.iter().enumerate() {
        let high = wholes[*one].around.high[0];
        for other in order[at + 1..].iter().take_while(|other| wholes[**other].around.low[0] <= high) {
            if may_clash(&boxes[*one], &boxes[*other]) {
                near[*one].push(*other);
                near[*other].push(*one);
            }
        }
    }
    near.iter_mut().for_each(|near| near.sort_unstable());
    near
}

pub(super) const CLOSED: &str = "closed";
pub(super) const ONE_PIECE: &str = "one-piece";
pub(super) const CLEAR: &str = "clear";
pub(super) const PRINTS: &str = "prints";
pub(super) const RESIN: &str = "resin";
pub(super) const CUT: &str = "cut";
const FLAT: &str = "flat";
pub(super) const WOOD: &str = "wood";
const LONGEST_ID: usize = 200;

/// `closed/Machine/Bolt`.
pub(super) fn id(rule: &str, part: Option<&str>) -> String {
    let id = part.map_or_else(|| rule.to_owned(), |part| format!("{rule}/{}", part.trim_start_matches('/')));
    if id.len() <= LONGEST_ID {
        return id;
    }
    let name: String = Namer::new("id").text(&id).done().iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{rule}/{name}")
}

/// The rule that a test of the app itself is of.
pub(super) fn rule_of(id: &str) -> &str {
    id.split_once('/').map_or(id, |(rule, _)| rule)
}

/// `/Machine/Bolt` goes by `Bolt` and by `Machine` too, as in a study.
fn goes_by(own: Option<&str>, name: &str) -> bool {
    own.is_some_and(|own| own == name || own.split('/').any(|piece| piece == name))
}

/// Every test that the model needs now. Copies of a part have the same ones. `is_assembly` says that the parts are things of
/// their own beside each other, as in USD. In a script that joins them into one thing they are in each other on purpose.
/// `circuits` are those of the drawing ([`crate::Build::circuits`]).
#[uniffi::export]
pub fn needed_tests(pieces: &[TestPiece], is_assembly: bool, ways: &Ways, studies: &[AskedStudy], circuits: &[String]) -> Vec<NeededTest> {
    let wholes = wholes(pieces);
    let near = if is_assembly { neighbours(&wholes) } else { vec![vec![]; wholes.len()] };
    let mut tests = Vec::new();
    // The first part of each shape gives its copies the id.
    let mut leaders: HashMap<&[u8], Option<&str>> = HashMap::new();
    for (at, part) in wholes.iter().enumerate() {
        let leader = *leaders.entry(&part.shape).or_insert(part.name);
        let mut rule = |rule: &str, of: Option<&str>, title: &str, now: Option<Vec<u8>>| {
            tests.push(NeededTest {
                id: id(rule, of),
                title: title.to_owned(),
                part: part.name.map(str::to_owned),
                asks: TestAsks::Rule,
                limits: vec![],
                asked: None,
                now,
                cost: TestCost::Quick,
            });
        };
        let pairs = pairs(&wholes, &near, at);
        let named = |rule: &str| rule_name(rule, part, &pairs);
        rule(CLOSED, leader, "Its surface is closed", named(CLOSED));
        rule(ONE_PIECE, leader, "It is in one piece", named(ONE_PIECE));
        // Each way asks another question, which has a name of its own (`rule_name`), so no answer for one way counts for another.
        match part.way(pieces, ways) {
            // Nobody here makes what is bought.
            None | Some(PartWay::Bought) => {}
            Some(PartWay::Printing) => rule(PRINTS, leader, "It prints without supports", named(PRINTS)),
            Some(PartWay::Resin) => rule(RESIN, leader, "It can be printed in resin", named(RESIN)),
            Some(PartWay::Machining) => rule(CUT, leader, "It can be cut from a block", named(CUT)),
            Some(PartWay::SheetMetal) => rule(FLAT, leader, "It can be cut from one flat sheet", None),
            Some(PartWay::Woodworking) => rule(WOOD, leader, "It can be cut from timber that is sold", named(WOOD)),
        }
        if !pairs.is_empty() {
            // Copies stand in one group, so each says which one it is.
            let title = told_apart(&wholes, at).map_or("It is not inside another part".to_owned(), |name| format!("{} is not inside another part", called(name)));
            rule(CLEAR, part.name, &title, named(CLEAR));
        }
    }
    let names: Vec<&str> = wholes.iter().filter_map(|part| part.name).collect();
    tests.extend(circuits.iter().flat_map(|text| super::circuit::needed(text, &names)));
    for asked in studies {
        let study = &asked.study;
        let test = asked_test(asked);
        let found: Vec<&str> = match study.of.as_deref() {
            None => vec![],
            Some(of) => wholes.iter().filter_map(|part| part.name).filter(|name| goes_by(Some(name), of)).collect(),
        };
        if found.is_empty() {
            // Of the whole, or of a part that is gone. It stays in the list then and cannot run. A component of a circuit is no
            // part, and without it on a board there is no name of what is read.
            let now = test.now.clone().filter(|_| study.of.is_none() || study.kind == StudyKind::Circuit);
            tests.push(NeededTest { now, ..test });
        } else {
            tests.extend(found.into_iter().map(|name| NeededTest { part: Some(name.to_owned()), ..test.clone() }));
        }
    }
    tests
}

/// The test that a study is, of no part yet.
pub(super) fn asked_test(AskedStudy { file, study, reads }: &AskedStudy) -> NeededTest {
    let stem = file.rsplit('/').next().and_then(|name| name.split('.').next()).unwrap_or(file);
    NeededTest {
        id: file.clone(),
        title: if study.name.is_empty() { stem.to_owned() } else { study.name.clone() },
        part: None,
        asks: TestAsks::Study { file: file.clone() },
        limits: study.expect.iter().map(limit).collect(),
        asked: Some(question_name(study)),
        now: reads.clone(),
        cost: TestCost::Heavy,
    }
}

fn limit(limit: &crate::study::StudyLimit) -> NeededLimit {
    let side = match limit.bound {
        StudyBound::Above => LimitSide::Above,
        StudyBound::Below => LimitSide::Below,
    };
    NeededLimit { what: study_title(&limit.what, limit.place()), side, value: limit.value }
}

/// The parts whose pieces a test of the app itself looks at, so that nobody hands over more meshes than that.
#[uniffi::export]
pub fn tested_parts(test: &NeededTest, pieces: &[TestPiece]) -> Vec<Option<String>> {
    let wholes = wholes(pieces);
    let Some(at) = wholes.iter().position(|whole| whole.name == test.part.as_deref()) else { return vec![] };
    let near = if rule_of(&test.id) == CLEAR { neighbours(&wholes).swap_remove(at) } else { vec![] };
    std::iter::once(at).chain(near).map(|at| wholes[at].name.map(str::to_owned)).collect()
}

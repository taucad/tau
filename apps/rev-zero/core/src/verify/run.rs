//! Runs the tests that the app asks by itself, and says what an analysis found as a result that is kept.
//!
//! Nothing here decides: when a part is in one piece and when two are in each other is in `protocol/verify.rs`, and what prints is
//! in `protocol/design.rs`. This measures meshes and hands the rules the numbers.

use std::time::Instant;

use openrscad_geom::{Kernel as _, Mesh};

use super::list::{Around, CLEAR, CLOSED, CUT, ONE_PIECE, PRINTS, RESIN, Place, WOOD, Whole, grow, named, neighbours, pairs, points, rule_name, rule_of, wholes};
use super::circuit::{self, is_of_circuit};
use super::{NeededTest, TestAsks, TestNumber, TestPiece, TestRecord, TestResult};
use crate::contact::are_apart;
use crate::engine::EngineError;
use crate::inspect::{CONTACT, NO_CUTTER, RESIN_STAYS, Surface, open_edges, pieces as bodies, sealed};
use crate::kernel::Stop;
use crate::machining;
use crate::matrix::Matrix;
use crate::memo::Memo;
use crate::mesh::PartMesh;
use crate::printing::troubles;
use crate::protocol::{LimitSide, StudyMet, TestAgainst, TestBox, in_steps, does_clash, in_one_piece, judged, may_clash, study_heard};
use crate::study::{StudyOutcome, study_title};
use crate::wood::sold;

/// A piece of the drawing with its mesh.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct DrawnPiece {
    pub piece: TestPiece,
    pub mesh: PartMesh,
}

/// Triangles of two parts that are compared on a phone.
const COMPARED: usize = 200_000;
/// Pieces of one part that are united to see whether they are joined.
const MOST_PIECES: usize = 64;

struct Found(StudyMet, String);

#[uniffi::export]
impl TestRecord {
    /// Runs a test that the app asks by itself and keeps the result. `drawn` has the pieces of at least the parts that
    /// [`super::tested_parts`] names, `circuits` those of the drawing, and `when` is in seconds since 1970. It can take a second, so
    /// never on the main thread.
    pub fn run_rule(&self, test: &NeededTest, drawn: &[DrawnPiece], circuits: &[String], when: u64) -> Result<TestResult, EngineError> {
        let start = Instant::now();
        let fault = |reason: &str| EngineError::Internal { reason: reason.to_owned() };
        let read = test.now.clone().ok_or_else(|| fault("the app has no way to test this"))?;
        if is_of_circuit(&test.id) {
            let found = circuit::run(&test.id, &read, circuits).map_err(fault)?;
            let result = TestResult { numbers: found.numbers, assumed: found.assumed, ..result(found.met, found.words, when, start) };
            self.keep(&test.id, read, result.clone())?;
            return Ok(result);
        }
        let pieces: Vec<TestPiece> = drawn.iter().map(|one| one.piece.clone()).collect();
        let parts = wholes(&pieces);
        let at = parts.iter().position(|part| part.name == test.part.as_deref()).ok_or_else(|| fault("the part to test is gone"))?;
        let rule = rule_of(&test.id);
        let pairs = if rule == CLEAR { pairs(&parts, &neighbours(&parts), at) } else { vec![] };
        // The result is kept under the name of what this run was given. When that is not what the list was made of, such as
        // after a change in between, there is no result.
        if drawn.iter().any(|one| named(&one.mesh) != one.piece.mesh) || rule_name(rule, &parts[at], &pairs).as_ref() != Some(&read) {
            return Err(fault("the model is another one than the test was made for"));
        }
        let solid = |part: &Whole<'_>, to: Option<&Place>| solid(&part.pieces, drawn, to);
        let Found(met, words) = match rule {
            CLOSED => closed(&solid(&parts[at], None)),
            ONE_PIECE => one_piece(&solid(&parts[at], None)),
            PRINTS => prints(&solid(&parts[at], None)),
            RESIN => sheds_resin(&solid(&parts[at], None)),
            CUT => cuts(&solid(&parts[at], None)),
            WOOD => wood(&parts[at], drawn),
            CLEAR => {
                let mut worst = Found(StudyMet::Yes, "It takes the space of no other part.".to_owned());
                for pair in &pairs {
                    // The other part asks the same of this one.
                    let met = match self.found(&pair.name) {
                        Some(known) => known.met,
                        None => {
                            let started = Instant::now();
                            let met = clash(solid(pair.first, None), solid(pair.second, Some(&pair.to)));
                            self.keep_found(&pair.name, &result(met, String::new(), when, started))?;
                            met
                        }
                    };
                    let called = pair.called;
                    if met == StudyMet::No && worst.0 != StudyMet::No {
                        worst = Found(met, format!("It is partly inside {called}."));
                    } else if met == StudyMet::TooClose && worst.0 == StudyMet::Yes {
                        worst = Found(met, format!("Rev0 cannot tell whether it is inside {called}."));
                    }
                }
                worst
            }
            _ => return Err(fault("this is no test of the app itself")),
        };
        let result = result(met, words, when, start);
        self.keep(&test.id, read, result.clone())?;
        Ok(result)
    }
}

fn result(met: StudyMet, words: String, when: u64, start: Instant) -> TestResult {
    TestResult { met, words, numbers: vec![], when, took_milliseconds: u32::try_from(start.elapsed().as_millis()).unwrap_or(u32::MAX), found: vec![], assumed: vec![] }
}

/// The pieces of a part as one welded surface, in its own space or in the one that `to` brings it into.
fn solid(pieces: &[(usize, Place)], drawn: &[DrawnPiece], to: Option<&Place>) -> Mesh {
    let mut all = Mesh::new();
    let to = to.map_or(Matrix::IDENTITY, Place::matrix);
    for (index, place) in pieces {
        let mesh = &drawn[*index].mesh;
        let at = to.then_inside(&place.matrix());
        let start = all.verts.len() as u32;
        all.verts.extend(points(mesh).map(|p| at.apply(p)));
        let corners = mesh.indices.chunks_exact(4).map(|v| v.try_into().map_or(0, u32::from_le_bytes) + start);
        let corners: Vec<u32> = corners.collect();
        let turned = at.determinant() < 0.0;
        all.tris.extend(corners.chunks_exact(3).map(|t| if turned { [t[0], t[2], t[1]] } else { [t[0], t[1], t[2]] }));
    }
    let mut all = all.welded(CONTACT);
    all.tris.retain(|t| t[0] != t[1] && t[1] != t[2] && t[2] != t[0]);
    all
}

/// Each of its boards by itself, since a frame can be one part. The worst of them speaks for it.
fn wood(part: &Whole<'_>, drawn: &[DrawnPiece]) -> Found {
    let mut worst = Found(StudyMet::Yes, "There is nothing of it.".to_owned());
    let sawn: Vec<&(usize, Place)> = part.pieces.iter().zip(&part.sawn).filter(|(_, sawn)| **sawn).map(|(piece, _)| piece).collect();
    for (count, piece) in sawn.iter().enumerate() {
        let (met, words) = sold(&solid(std::slice::from_ref(*piece), drawn, None));
        let is_worse = match met {
            StudyMet::Yes => count == 0,
            StudyMet::TooClose => worst.0 == StudyMet::Yes,
            _ => worst.0 != StudyMet::No,
        };
        if is_worse {
            worst = Found(met, words);
        }
    }
    if sawn.len() > 1 && worst.0 == StudyMet::Yes { Found(StudyMet::Yes, format!("Each of its {} pieces is cut from timber that is sold.", sawn.len())) } else { worst }
}

fn surface(mesh: &Mesh) -> Surface {
    Surface { verts: mesh.verts.clone(), tris: mesh.tris.clone() }
}

fn closed(mesh: &Mesh) -> Found {
    if mesh.tris.is_empty() {
        return Found(StudyMet::No, "There is nothing of it.".to_owned());
    }
    match open_edges(&surface(mesh)) {
        Some((count, low, high)) => {
            let at: Vec<String> = low.iter().zip(high).map(|(low, high)| format!("{:.1}", (low + high) / 2.0 + 0.0)).collect();
            Found(StudyMet::No, format!("{count} edges do not close, around ({}).", at.join(", ")))
        }
        None if mesh.signed_volume() < 0.0 => Found(StudyMet::No, "It is inside out.".to_owned()),
        None => Found(StudyMet::Yes, "Its surface closes.".to_owned()),
    }
}

/// The box, the volume and the area of each connected surface.
fn apart(mesh: &Mesh) -> Vec<(Around, f64, f64)> {
    let (found, owner) = bodies(&surface(mesh));
    let mut around: Vec<Option<Around>> = vec![None; found.len()];
    let mut area = vec![0.0; found.len()];
    for t in &mesh.tris {
        let own = owner[t[0] as usize];
        let [a, b, c] = t.map(|v| mesh.verts[v as usize]);
        [a, b, c].into_iter().for_each(|p| grow(&mut around[own], p));
        let [u, v]: [[f64; 3]; 2] = [b, c].map(|p| std::array::from_fn(|axis| p[axis] - a[axis]));
        let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        area[own] += (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt() / 2.0;
    }
    let sized = found.iter().zip(area).map(|(body, area)| (body.volume, area));
    around.into_iter().zip(sized).filter_map(|(around, (volume, area))| Some((around?, volume, area))).collect()
}

fn one_piece(mesh: &Mesh) -> Found {
    // A hollow in a part is a surface that encloses less than nothing.
    let mut boxes: Vec<TestBox> = apart(mesh).into_iter().filter(|(_, volume, _)| *volume > 0.0).map(|(around, ..)| around.steps()).collect();
    let pieces = boxes.len();
    // Boxes that meet, also through others, are one group.
    let mut groups: Vec<Vec<TestBox>> = Vec::new();
    while let Some(next) = boxes.pop() {
        let grown = |one: &TestBox| TestBox { low: one.low.map(|low| low.saturating_sub(10)), high: one.high.map(|high| high.saturating_add(10)) };
        let (meets, rest): (Vec<_>, Vec<_>) = groups.into_iter().partition(|group| group.iter().any(|one| may_clash(&grown(one), &grown(&next))));
        groups = rest;
        groups.push(meets.into_iter().flatten().chain([next]).collect());
    }
    // What one box holds may be joined, such as the head and the shaft of a bolt. United they are one then.
    let joined = (pieces > 1 && groups.len() == 1).then(|| united(mesh)).flatten();
    let pieces = joined.map_or(pieces, |joined| apart(&joined).iter().filter(|(_, volume, _)| *volume > 0.0).count());
    let met = in_one_piece(pieces, groups.len());
    let words = match met {
        StudyMet::Yes => "It is in one piece.".to_owned(),
        StudyMet::No => format!("It would come apart into {} pieces.", groups.len()),
        StudyMet::TooClose if pieces == 0 => "It encloses nothing, so it has no pieces.".to_owned(),
        StudyMet::TooClose => format!("It is drawn as {pieces} pieces close together. Rev0 cannot tell whether they are joined."),
    };
    Found(met, words)
}

/// Its surfaces as one solid. `None` when that takes too long or cannot be done.
fn united(mesh: &Mesh) -> Option<Mesh> {
    let whole = surface(mesh);
    if mesh.tris.len() > COMPARED || open_edges(&whole).is_some() {
        return None;
    }
    let (found, owner) = bodies(&whole);
    let of = |body: usize| {
        let own = mesh.tris.iter().filter(|t| owner[t[0] as usize] == body);
        let verts: Vec<[f64; 3]> = own.flatten().map(|v| mesh.verts[*v as usize]).collect();
        let tris = (0..verts.len() as u32 / 3).map(|t| [3 * t, 3 * t + 1, 3 * t + 2]).collect();
        Mesh { verts, tris }.welded(CONTACT)
    };
    // A hollow is no solid that something can be joined to.
    if found.len() > MOST_PIECES || found.iter().any(|body| body.volume <= 0.0) {
        return None;
    }
    let solids = (0..found.len()).map(of).collect();
    Memo::default().until(&Stop::default()).union(solids).ok().map(|joined| joined.welded(CONTACT))
}

/// The six ways to lay it on a flat side of its box.
fn prints(mesh: &Mesh) -> Found {
    if open_edges(&surface(mesh)).is_some() {
        return Found(StudyMet::TooClose, "Its surface does not close, so nobody can say how it prints.".to_owned());
    }
    let ways = [
        ([0.0, 0.0, 0.0], "as it is drawn"),
        ([180.0, 0.0, 0.0], "upside down"),
        ([90.0, 0.0, 0.0], "on its back"),
        ([-90.0, 0.0, 0.0], "on its front"),
        ([0.0, 90.0, 0.0], "on its right side"),
        ([0.0, -90.0, 0.0], "on its left side"),
    ];
    let mut first = None;
    for (turn, words) in ways {
        let turn = Matrix::rotate(turn);
        let laid = Surface { verts: mesh.verts.iter().map(|p| turn.apply(*p)).collect(), tris: mesh.tris.clone() };
        let (bodies, owner) = bodies(&laid);
        match troubles(&laid, &owner, &bodies, |_| true).into_iter().next() {
            None => return Found(StudyMet::Yes, format!("It prints without supports when it lies {words}.")),
            Some((_, text)) => first = first.or(Some(text)),
        }
    }
    // Supports are a way to print, so this is no failure.
    Found(StudyMet::TooClose, format!("It needs supports however it is laid. As it is drawn, it {}", first.unwrap_or_default()))
}

fn sheds_resin(mesh: &Mesh) -> Found {
    let laid = surface(mesh);
    if open_edges(&laid).is_some() {
        return Found(StudyMet::TooClose, "Its surface does not close, so nobody can say how it prints.".to_owned());
    }
    match sealed(&bodies(&laid).0, RESIN_STAYS, |_| true).into_iter().next() {
        Some((_, text)) => Found(StudyMet::No, format!("It {text}")),
        None => Found(StudyMet::Yes, "No resin stays inside.".to_owned()),
    }
}

fn cuts(mesh: &Mesh) -> Found {
    let block = surface(mesh);
    if open_edges(&block).is_some() {
        return Found(StudyMet::TooClose, "Its surface does not close, so nobody can say how it is cut.".to_owned());
    }
    let (bodies, owner) = bodies(&block);
    if let Some((_, text)) = sealed(&bodies, NO_CUTTER, |_| true).into_iter().next() {
        return Found(StudyMet::No, format!("It {text}"));
    }
    match machining::troubles(&block, &owner, &bodies, |_| true).into_iter().next() {
        // On a lathe or with a cutter for slots it may be cut all the same, so this is no failure.
        Some((_, text)) => Found(StudyMet::TooClose, format!("It {text}")),
        None => Found(StudyMet::Yes, "A straight cutter comes to all of it. How far it has to reach is not looked at.".to_owned()),
    }
}

fn clash(one: Mesh, other: Mesh) -> StudyMet {
    let is_open = [&one, &other].iter().any(|mesh| open_edges(&surface(mesh)).is_some());
    if is_open || one.tris.len() + other.tris.len() > COMPARED {
        return StudyMet::TooClose;
    }
    if are_apart(&one, &other, &Stop::default()) {
        return StudyMet::Yes;
    }
    let memo = Memo::default();
    let Ok(shared) = memo.until(&Stop::default()).intersection(vec![one, other]) else { return StudyMet::TooClose };
    let shared = shared.welded(CONTACT);
    let is_inside = apart(&shared).iter().any(|(around, volume, area)| does_clash(&around.steps(), in_steps(2.0 * volume.abs() / area.max(1e-9), 1e2)));
    if is_inside { StudyMet::No } else { StudyMet::Yes }
}

/// What an analysis found, to keep. Its limits are not in it: they are put beside the numbers whenever the list is made.
#[uniffi::export]
pub fn study_result(outcome: &StudyOutcome, when: u64, took_milliseconds: u32) -> TestResult {
    let numbers: Vec<TestNumber> = outcome
        .findings
        .iter()
        .map(|found| {
            let (least, most) = found.sure.map(|sure| (sure.lowest, sure.highest)).unzip();
            TestNumber { name: study_title(&found.name, found.mix.clone()), value: found.value, unit: found.unit.sign().to_owned(), least, most, limit: None }
        })
        .collect();
    // With two limits on one number an answer says it twice, and limits are not read.
    let mut once: Vec<TestNumber> = Vec::with_capacity(numbers.len());
    numbers.into_iter().for_each(|number| if once.iter().all(|one| one.name != number.name) { once.push(number) });
    let numbers = once;
    let said: Vec<String> = numbers.iter().take(3).map(|number| format!("{} {} {}", number.name, short(number.value), number.unit).trim_end().to_owned()).collect();
    // An answer alone is no pass. With limits this is judged anew each time.
    TestResult { met: StudyMet::TooClose, words: said.join(", "), numbers, when, took_milliseconds, found: outcome.found.clone(), assumed: outcome.assumed.clone() }
}

/// Three digits that count.
fn short(value: f64) -> String {
    let before = if value == 0.0 { 0 } else { value.abs().log10().floor() as i32 };
    format!("{value:.*}", (2 - before).clamp(0, 6) as usize)
}

/// What has to hold of every study with a limit, also when nobody asks for it: the part does not give way under its load. A
/// study without any limit is a question, and has nothing to pass.
const OWN_LIMIT: (&str, f64) = ("Safety", crate::study::GIVES_WAY);

/// Whether a number is the one that a limit is on. A mix of loads comes after a comma, and a limit holds for each of them.
fn is_of(what: &str, name: &str) -> bool {
    name.strip_prefix(what).is_some_and(|rest| rest.is_empty() || rest.starts_with(", "))
}

/// Puts the limits that are asked now beside kept numbers.
pub(super) fn judge(test: &NeededTest, result: &mut TestResult) {
    if test.limits.is_empty() {
        return;
    }
    let mut against = Vec::new();
    for limit in &test.limits {
        let mut is_said = false;
        for number in result.numbers.iter_mut().filter(|number| is_of(&limit.what, &number.name)) {
            is_said = true;
            let one = Some(TestAgainst { reach: number.least.zip(number.most), side: limit.side, limit: limit.value });
            // Of two limits on one number, the one that is not kept is shown.
            if number.limit.is_none() || judged(&[one]) != StudyMet::Yes {
                number.limit = Some(super::TestLimit { side: limit.side, value: limit.value });
            }
            against.push(one);
        }
        if !is_said {
            against.push(None);
        }
    }
    // A shelf that breaks does not pass for bending little.
    let (what, value) = OWN_LIMIT;
    if matches!(test.asks, TestAsks::Study { .. }) && !test.limits.iter().any(|limit| limit.what == what) {
        for number in result.numbers.iter_mut().filter(|number| is_of(what, &number.name)) {
            let one = Some(TestAgainst { reach: number.least.zip(number.most), side: LimitSide::Above, limit: value });
            if judged(&[one]) != StudyMet::Yes {
                number.limit = Some(super::TestLimit { side: LimitSide::Above, value });
            }
            against.push(one);
        }
    }
    let own = (test.asks == TestAsks::Rule).then_some(result.met);
    result.met = study_heard(judged(&against), own);
}

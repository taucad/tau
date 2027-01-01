//! A study is worked out where its part stands at the origin, so that a part that was only moved is the same question.
//!
//! Nothing here decides: it adds and takes off one shift. How far a thing is from the part is put into whole steps by
//! `in_steps` in `protocol/verify.rs`. That parts which move together read the same is `moved_together` in `specs/verify/Checklist.lean`.
//!
//! A part that was turned is another question. Its loads point another way then, and its grid lies another way in it.

use super::keep::Namer;
use super::model::is_called;
use super::{Study, StudyBody, StudyKind, StudyLimit, StudyName, StudyOutcome, StudyPlace, StudyPlacedPart, StudyStates};
use crate::protocol::in_steps;

/// Where in the model the first part that the study looks at has its own origin, in millimetres.
pub(super) struct Stand([f64; 3]);

/// The shift in a transform.
const SHIFT: usize = 12;

/// Where something is along an axis, seen from `there`, in whole thousandths of a millimetre. Places in the model are single
/// precision, so the same distance comes out a little different far from the origin. A step is far less than what counts as
/// touching.
fn from_there(at: f64, there: f64) -> f64 {
    in_steps(at - there, 1e3) as f64 / 1e3
}

impl Stand {
    /// Takes the shift out of the parts and of the study.
    pub fn off(study: &mut Study, parts: &mut [StudyPlacedPart]) -> Self {
        let is_looked = |part: &&StudyPlacedPart| study.of.as_deref().is_none_or(|of| is_called(part.name.as_deref(), of));
        let shift = |part: &StudyPlacedPart| std::array::from_fn(|x| part.transform.get(SHIFT + x).map_or(0.0, |at| f64::from(*at)));
        let at: [f64; 3] = parts.iter().find(is_looked).map_or([0.0; 3], shift);
        for part in parts {
            // Without one it stands where its mesh says.
            if part.transform.len() != 16 {
                part.transform = (0..16).map(|i| if i % 5 == 0 { 1.0 } else { 0.0 }).collect();
            }
            for (own, at) in part.transform[SHIFT..].iter_mut().zip(at) {
                *own = from_there(f64::from(*own), at) as f32;
            }
        }
        let places = study.held.iter_mut().map(|held| &mut held.on).chain(study.loads.iter_mut().map(|load| &mut load.on));
        for place in places {
            if let StudyPlace::Near { x, y, z, within: _ } = place {
                [x, y, z].into_iter().zip(at).for_each(|(own, at)| *own = from_there(*own, at));
            }
        }
        Self(at)
    }

    /// Puts what was found back where the part stands in the model.
    pub fn back(&self, outcome: &mut StudyOutcome) {
        let insides = outcome.fields.iter_mut().filter_map(|field| field.inside.as_mut()).map(|inside| &mut inside.origin);
        for spot in outcome.findings.iter_mut().filter_map(|finding| finding.at.as_mut()).chain(insides) {
            [&mut spot.x, &mut spot.y, &mut spot.z].into_iter().zip(self.0).for_each(|(own, at)| *own += at);
        }
    }
}

/// What is asked, whatever the answer has to keep and however it is shown. In a circuit at rest the limits also say where is
/// looked, so that stays. With one thing wrong at a time the answer says which faults break a limit, so its number stays, too.
fn question(study: &Study) -> Study {
    let is_counted = study.states == Some(StudyStates::SingleFaults);
    let place = |limit: &StudyLimit| StudyLimit { value: if is_counted { limit.value } else { 0.0 }, ..limit.clone() };
    let expect = if study.states.is_some() { study.expect.iter().map(place).collect() } else { vec![] };
    Study { name: String::new(), expect, pictures: vec![], ..study.clone() }
}

/// Stands for a question without the model that it is asked about.
pub(crate) fn question_name(study: &Study) -> Vec<u8> {
    Namer::new("question").text(&format!("{:?}", question(study))).done().to_vec()
}

/// The parts that the study looks at and those that it names, as they are. Any other keeps its place in the order and is
/// nothing, so no solver can see what is not in the name.
pub(super) fn seen(study: &Study, bodies: Vec<StudyBody>) -> Vec<StudyBody> {
    let named: Vec<&str> = named(study).collect();
    let is_seen = |body: &StudyBody| {
        let is_called = |name: &str| is_called(body.name.as_deref(), name);
        // A circuit is one thing, and every component of it is coloured.
        study.kind == StudyKind::Circuit || study.of.as_deref().is_none_or(is_called) || named.iter().any(|name| is_called(name))
    };
    bodies.into_iter().map(|body| if is_seen(&body) { body } else { StudyBody::nothing() }).collect()
}

/// The parts that its places name.
fn named(study: &Study) -> impl Iterator<Item = &str> {
    let places = study.held.iter().map(|held| &held.on).chain(study.loads.iter().map(|load| &load.on));
    places.filter_map(|place| match place {
        StudyPlace::Named { name } => Some(name.as_str()),
        _ => None,
    })
}

/// Stands for everything that working the study out reads of the model, once the shift is off: what the study asks and the
/// bodies that [`seen`] leaves, with where each stands beside the first and the values of what they are made of. The build of
/// the app is in every name, so it trusts the numbers of no other version.
///
/// What the numbers are compared with, the study's title and its pictures are not in it.
pub(super) fn name_of(study: &Study, seen: &[StudyBody], circuits: &[String]) -> StudyName {
    let named: Vec<&str> = named(study).collect();
    // The text of a value has all of its fields, so a new one is in the name without anybody thinking of it.
    let start = Namer::new("read").text(&format!("{:?}", question(study)));
    let start = circuits.iter().fold(start, |namer, circuit| namer.text(circuit));
    // What is nothing is left out: a part more that nobody looks at is no other question.
    seen.iter().filter(|body| !body.is_nothing()).fold(start, |namer, body| {
        let is_looked = study.of.as_deref().is_none_or(|of| is_called(body.name.as_deref(), of));
        let by: Vec<bool> = named.iter().map(|name| is_called(body.name.as_deref(), name)).collect();
        namer.text(&format!("{is_looked} {by:?} {:?} {:?}", body.material, body.fluid)).name(&body.key)
    }).done()
}

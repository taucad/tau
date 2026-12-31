//! Bodies that their file moves by keyframes.
//!
//! Nothing here decides: `course.rs` says how one goes from key to key.

use openusd::usd::TimeCode;

use super::*;
use crate::world::course::{Course, OFTEN};

/// Two keys are no nearer to each other than this, in seconds.
const NEAREST: f64 = 1e-5;
/// An hour. What moves for longer than that is not followed to its end.
const LONGEST: f64 = 3600.0;
/// How far a body may be drawn from where its movement begins, in metres and as a share of a turn.
const DRAWN: f64 = 1e-4;

impl Reader<'_> {
    /// Whether a body moves by itself, stands or goes where keyframes put it.
    pub(super) fn kind(&mut self, prim: &Prim, place: &Pose, is_set: bool, starts: f64) -> Result<Kind, EngineError> {
        let keys = self.keys(prim)?;
        if keys.len() < 2 {
            return Ok(if is_set { Kind::Fixed } else { Kind::Free });
        }
        if !is_set {
            self.warn(prim.path(), format!("it falls and is pushed, so its keyframes do nothing; with {} they move it", names::KINEMATIC));
            return Ok(Kind::Free);
        }
        let repeats = self.file.flag(prim, names::REPEATS, false)?;
        let rate = self.stage.time_codes_per_second();
        let mut places = Vec::new();
        for (from, to) in keys.iter().zip(keys.iter().skip(1).map(Some).chain([None])) {
            let Some(to) = to else {
                places.push(*from);
                continue;
            };
            let steps = ((to - from) / rate / OFTEN).ceil().max(1.0);
            places.extend((0..steps as u32).map(|step| from + (to - from) * f64::from(step) / steps));
        }
        let back = place.inverse();
        let mut all = Vec::with_capacity(places.len());
        for time in places {
            let mut cache = XformCache::new(TimeCode::from(time));
            let own = cache.local_to_world_transform(prim).map_err(failed)?;
            let (now, _) = Pose::of(&self.to_ours.then_inside(&usd::matrix(own)));
            all.push(((time - starts) / rate, back.after(&now)));
        }
        if let Some((_, first)) = all.first()
            && (length(first.at) > DRAWN || length([first.turn[1], first.turn[2], first.turn[3]]) > DRAWN)
        {
            self.warn(prim.path(), "it is drawn elsewhere than its first keyframe puts it, and jumps there when it starts");
        }
        if repeats
            && let (Some((_, first)), Some((_, last))) = (all.first(), all.last())
            && length(less(first.at, last.at)) > DRAWN
        {
            self.warn(prim.path(), "it repeats, and its last keyframe is not where its first one is, so it goes further each time");
        }
        Ok(Course::through(&all, repeats).map_or(Kind::Fixed, |course| Kind::Moved(Arc::new(course))))
    }

    /// The first moment at which the file places any of these bodies. It is when a trial begins.
    pub(super) fn starts(&self, bodies: &BTreeSet<Path>) -> Result<f64, EngineError> {
        let mut first = f64::INFINITY;
        for path in bodies {
            first = self.keys(&self.stage.prim(path.clone()).map_err(failed)?)?.into_iter().take(1).fold(first, f64::min);
        }
        Ok(first)
    }

    /// The moments at which the file places a body, or what it is in, in the file's own count of time.
    fn keys(&self, prim: &Prim) -> Result<Vec<f64>, EngineError> {
        let mut keys = Vec::new();
        for path in prim.path().ancestors() {
            let prim = self.stage.prim(path).map_err(failed)?;
            let (attributes, _) = prim.authored_properties().map_err(failed)?;
            for attribute in attributes.iter().filter(|attribute| attribute.name().starts_with(names::PLACES)) {
                keys.extend(attribute.time_sample_times().map_err(failed)?);
            }
        }
        let rate = self.stage.time_codes_per_second();
        keys.sort_by(f64::total_cmp);
        keys.dedup_by(|next, before| (*next - *before) / rate < NEAREST);
        if let Some(first) = keys.first().copied() {
            keys.retain(|time| (time - first) / rate <= LONGEST);
        }
        Ok(keys)
    }
}

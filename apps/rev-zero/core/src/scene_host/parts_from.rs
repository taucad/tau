//! Parts from another project of the person's or from a link, taken into the scene like those of the app's library.
//!
//! Nothing here decides: `warehouse/remote.rs` says what the other project has, and `warehouse/store.rs` which files change, both by
//! the rules in `protocol/`.

use super::parts::PartsAnswer;
use super::*;
use crate::warehouse::remote::{self, PartsTheirs, PartsSource};
use crate::warehouse::store::{Lock, PartsRefusal, PartsWhy, PartsWish};

impl Owner {
    fn plan_from(&self, version: &str, source: &PartsSource, parts: &[String], with: &SceneChange) -> Option<Result<SceneChange, PartsRefusal>> {
        let here = match Lock::of(&self.laid_over(version, with.clone())?) {
            Ok(here) => here,
            Err(name) => return Some(Err(PartsRefusal::new(PartsWhy::Unreadable, &name, None))),
        };
        let library = match source.library(&here, self.app_library(), parts) {
            Ok(library) => library,
            Err(refusal) => return Some(Err(refusal)),
        };
        let take = |parts: &[String]| self.plan_parts(version, &PartsWish::Take { parts: parts.to_vec() }, with.clone(), Some(&library));
        let try_out = |parts: &[String]| take(parts).map(|planned| planned.map(drop));
        Some(take(parts)?.map_err(|refusal| remote::clash(refusal, &here, &library, parts, &try_out)))
    }
}

#[uniffi::export]
impl SceneHost {
    /// The parts that another project offers, by the names that they have or would get in this one.
    pub fn parts_in(&self, source: Arc<PartsSource>) -> Vec<PartsTheirs> {
        let page = Arc::clone(&self.owner().page);
        source.offers(&Lock::of(&*page).unwrap_or_default())
    }

    /// Adds parts of another project for the person, or updates them, with all that they need and together with `with`, which can
    /// place them. All of it is one step of Undo.
    pub fn bring_parts(&self, view: String, source: Arc<PartsSource>, parts: Vec<String>, with: SceneChange) -> Result<PartsAnswer, SceneFault> {
        self.owner().change_parts(&view, |owner, version| owner.plan_from(version, &source, &parts, &with))
    }

    /// The same for an agent, who has to propose it: see [`SceneHost::parts_change_at`].
    pub fn bring_change_at(&self, version: String, source: Arc<PartsSource>, parts: Vec<String>, with: SceneChange) -> Option<PartsPlanned> {
        self.owner().plan_from(&version, &source, &parts, &with).map(PartsPlanned::of)
    }
}

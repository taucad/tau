//! Parts from another project of the person's or from a link, taken into the scene like those of the app's library.
//!
//! Nothing here decides: `warehouse/remote.rs` says what the other project has, and `warehouse/store.rs` which files change, both by
//! the rules in `protocol/`.

use super::parts::{PartsAnswer, nothing};
use super::*;
use crate::protocol::{part_goods, part_tap};
use crate::warehouse::page::{PartsClash, PartsGood, PartsGoods, brought_words, good, no_goods, way as way_said};
use crate::warehouse::remote::{self, PartsSource, PartsTheirs};
use crate::warehouse::store::{LOCK, Lock, PartsRefusal, PartsRemedy, PartsWhy, PartsWish, package_of, prims_of};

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

    /// The same by one of the ways out of a clash. What has to change here first goes into the same change, so one Undo takes back
    /// all of it. `None` as well for a way that leads through the other project.
    fn plan_by(&self, version: &str, source: &PartsSource, parts: &[String], way: Option<&PartsRemedy>, with: SceneChange) -> Option<Result<SceneChange, PartsRefusal>> {
        let wish = |wish: PartsWish, with| self.plan_parts(version, &wish, with, self.library());
        let first = match way {
            None => Ok(nothing()),
            Some(PartsRemedy::TakeTogether { parts }) => return self.plan_from(version, source, parts, &with),
            Some(PartsRemedy::UpdateThere { .. }) => return None,
            Some(PartsRemedy::UpdateHere { part }) => {
                let page = self.laid_over(version, nothing())?;
                match self.updates_of(&page).into_iter().find(|group| group.contains(part)) {
                    Some(parts) => wish(PartsWish::Take { parts }, nothing())?,
                    None => Err(PartsRefusal::new(PartsWhy::NotThere, part, None)),
                }
            }
            Some(PartsRemedy::MakeYours { part }) => {
                let page = self.laid_over(version, nothing())?;
                let is_of = |item: &Item| {
                    let file = if *item == Item::FIRST { Register::Start } else { Register::Property { item: *item, property: Property::Model } };
                    matches!(page.value(&file), Some(Value::Text(file)) if package_of(&file).is_some_and(|(place, _)| place == part))
                };
                let things = items(&page.registers()).into_iter().filter(is_of).map(item_text).collect();
                let own = PartsWish::MakeYours { part: part.clone(), things, prims: prims_of(&page, part) };
                match wish(own, nothing())? {
                    Ok(own) => wish(PartsWish::Drop { part: part.clone() }, own)?,
                    Err(refusal) => Err(refusal),
                }
            }
        };
        let mut change = match first {
            Ok(change) => change,
            Err(refusal) => return Some(Err(refusal)),
        };
        change.files.extend(with.files);
        change.start = with.start.or(change.start);
        change.values.extend(with.values);
        change.items.extend(with.items);
        self.plan_from(version, source, parts, &change)
    }

    /// Whether taking a part again would change its files or those of what it needs, or why it cannot be taken.
    fn differs(&self, version: &str, source: &PartsSource, part: &str) -> Result<bool, PartsRefusal> {
        let planned = self.plan_from(version, source, &[part.to_owned()], &nothing());
        planned.unwrap_or_else(|| Ok(nothing())).map(|change| change.files.iter().any(|file| file.path != LOCK))
    }
}

#[uniffi::export]
impl SceneHost {
    /// The parts that another project offers, by the names that they have or would get in this one.
    pub fn parts_in(&self, source: Arc<PartsSource>) -> Vec<PartsTheirs> {
        let page = Arc::clone(&self.owner().page);
        source.offers(&Lock::of(&*page).unwrap_or_default())
    }

    /// The same for the person, in words, in the order of their names. What another project has on this device or in Tau is looked at
    /// whole, so what cannot be taken says so before anybody asks. Of one on GitHub that shows when it is taken.
    pub fn parts_goods(&self, version: String, source: Arc<PartsSource>) -> PartsGoods {
        let mut owner = self.owner();
        owner.search_project();
        let held = owner.laid_over(&version, nothing()).and_then(|page| Lock::of(&page).ok()).unwrap_or_default();
        let (all, from) = (source.offers(&held), source.label());
        let named = |part: &str| owner.named_from(&all, part);
        let of = |theirs: &PartsTheirs| -> PartsGood {
            let tried = owner.differs(&version, &source, &theirs.part);
            let unfit = tried.as_ref().err().filter(|refusal| match refusal.why {
                PartsWhy::Unsound | PartsWhy::Circle | PartsWhy::TooMany | PartsWhy::Damaged | PartsWhy::Unreadable => true,
                PartsWhy::NotThere => source.is_whole(),
                _ => false,
            });
            let differs = tried.as_ref().map_or_else(|refusal| matches!(refusal.why, PartsWhy::Open | PartsWhy::Moves), |differs| *differs);
            let goods = part_goods(theirs.told.is_none() && unfit.is_none(), theirs.is_held, differs);
            good(theirs, goods, unfit.map(|refusal| brought_words(refusal, from, &named)), from)
        };
        let mut parts: Vec<PartsGood> = all.iter().map(of).collect();
        parts.sort_by_key(|one| one.tile.title.to_lowercase());
        PartsGoods { empty: parts.is_empty().then(|| no_goods(from)), parts }
    }

    /// What stands in the way of adding these, for the person, or nothing. `way` is what they chose about it before, and `is_near`
    /// says that the other project is on this device and can be opened. A way out that has a button was tried.
    pub fn parts_clash(&self, version: String, source: Arc<PartsSource>, parts: Vec<String>, way: Option<PartsRemedy>, is_near: bool) -> Option<PartsClash> {
        let mut owner = self.owner();
        owner.search_project();
        let refusal = owner.plan_by(&version, &source, &parts, way.as_ref(), nothing())?.err()?;
        let held = owner.laid_over(&version, nothing()).map(|page| Lock::of(&page));
        let from = source.label();
        let Some(Ok(held)) = held else {
            return Some(PartsClash { words: owner.said(&refusal), ways: Vec::new() });
        };
        let all = source.offers(&held);
        let named = |part: &str| owner.named_from(&all, part);
        let part = named(parts.first().map(String::as_str).unwrap_or_default());
        let ways = refusal.remedies.iter().filter_map(|remedy| {
            let goes = matches!(owner.plan_by(&version, &source, &parts, Some(remedy), nothing()), Some(Ok(_)));
            let (is_there, is_own) = (matches!(remedy, PartsRemedy::UpdateThere { .. }), matches!(remedy, PartsRemedy::MakeYours { .. }));
            Some(way_said(remedy.clone(), part_tap(is_there, is_own, goes, is_near)?, &part, from, &named))
        });
        Some(PartsClash { ways: ways.collect(), words: brought_words(&refusal, from, &named) })
    }

    /// The change that adds these by the way that the person chose, or by none. See [`SceneHost::parts_change_at`].
    pub fn bring_change_by(&self, version: String, source: Arc<PartsSource>, parts: Vec<String>, way: Option<PartsRemedy>, with: SceneChange) -> Option<PartsPlanned> {
        self.owner().plan_by(&version, &source, &parts, way.as_ref(), with).map(PartsPlanned::of)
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

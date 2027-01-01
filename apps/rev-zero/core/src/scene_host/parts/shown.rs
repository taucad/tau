//! What the person sees of the parts of the warehouse in their project: which are not built and why, which could be newer, and what
//! two lines of work ask about them. All of it in words without the name of a file or of a value (D738).
//!
//! Nothing here decides: what is wrong is in `warehouse/datasheet.rs` and `warehouse/store.rs`, and what can be done about it in
//! `protocol/part_page.rs`.

use super::*;
use crate::name_words;
use crate::protocol::{PART_REMEDIES, PartRemedy, PartStop, part_remedy_helps};
use crate::warehouse::datasheet::Trouble as OfPart;
use crate::warehouse::page::{refusal_words, sentence, user};
use crate::warehouse::remote::PartsTheirs;
use crate::warehouse::store::{PartsPrim, PartsWrong, prims_of};

/// A part in the project that is not built.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct PartsTrouble {
    /// What the person calls it.
    pub name: String,
    pub part: String,
    /// The things of the scene that are made of it, and the prims of the project's files.
    pub things: Vec<String>,
    pub prims: Vec<PartsPrim>,
    /// Why it is not there, a sentence for each reason.
    pub words: Vec<String>,
    pub remedies: Vec<PartRemedy>,
    /// What [`PartRemedy::Take`] takes together.
    pub takes: Vec<String>,
}

/// A part that the app's library has a newer state of.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct PartsOffer {
    /// Those that go together, as a wish has them.
    pub parts: Vec<String>,
    pub title: String,
    /// What comes along.
    pub detail: Option<String>,
}

/// What the person is asked about parts that two lines of work changed.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct PartsAsked {
    pub parts: Vec<String>,
    pub title: String,
    /// What is left without its part when this side is taken.
    pub mine: Option<String>,
    pub theirs: Option<String>,
}

fn listed(names: impl IntoIterator<Item = String>) -> Option<String> {
    let mut names: Vec<String> = names.into_iter().collect();
    names.dedup();
    let last = names.pop()?;
    Some(if names.is_empty() { last } else { format!("{} and {last}", names.join(", ")) })
}

impl Shelf {
    /// What a part is called.
    fn named(&self, part: &str) -> String {
        let known = part.split_once('/').and_then(|(library, id)| {
            let of_app = self.library.as_ref().map(|library| &library.index).filter(|index| index.library == library);
            of_app.or_else(|| self.of_project.get(library))?.parts.get(id)
        });
        known.map_or_else(|| "A part".to_owned(), |part| part.name.clone())
    }

    fn offers(&self, part: &str) -> bool {
        let id = part.strip_prefix(APP_LIBRARY).and_then(|id| id.strip_prefix('/'));
        id.zip(self.library.as_ref()).is_some_and(|(id, library)| library.index.parts.contains_key(id))
    }
}

fn stop_of(kind: OfPart) -> PartStop {
    match kind {
        OfPart::Value(_) | OfPart::Unfit => PartStop::Values,
        OfPart::Sealed => PartStop::Sealed,
        OfPart::Missing => PartStop::Missing,
        OfPart::Unreadable => PartStop::Unreadable,
    }
}

impl Shelf {
    /// `takes` are the other parts that have to come with it.
    fn trouble(&self, stop: PartStop, name: String, part: &str, words: Vec<String>, things: Vec<String>, prims: Vec<PartsPrim>, takes: Vec<String>) -> PartsTrouble {
        let (is_own, is_thing) = (part.starts_with("own/"), things.len() == 1 && prims.is_empty());
        let takes: Vec<String> = [part.to_owned()].into_iter().chain(takes).collect();
        let is_offered = takes.iter().all(|part| self.offers(part));
        let remedies = PART_REMEDIES.into_iter().filter(|remedy| part_remedy_helps(stop, *remedy, is_own, is_thing, is_offered));
        PartsTrouble { name, part: part.to_owned(), things, prims, words, remedies: remedies.collect(), takes }
    }
}

impl Owner {
    /// Why nothing was changed, for the person. The search has to know the project.
    pub(in crate::scene_host) fn said(&self, refusal: &PartsRefusal) -> String {
        refusal_words(refusal, &|part| self.shelf.named(part))
    }

    /// What a part is called that another project has, or this one.
    pub(in crate::scene_host) fn named_from(&self, theirs: &[PartsTheirs], part: &str) -> String {
        let there = theirs.iter().find(|one| one.part == part && !one.name.is_empty());
        there.map_or_else(|| self.shelf.named(part), |one| one.name.clone())
    }
}

#[uniffi::export]
impl SceneHost {
    /// The parts that a surface leaves out because something is wrong with them, and those of the project that cannot be used. The
    /// app asks when a project opens and after each build.
    pub fn part_troubles(&self, name: u32) -> Vec<PartsTrouble> {
        let mut owner = self.owner();
        owner.search_project();
        let Some(page) = owner.page_on(name).map(Arc::clone) else { return Vec::new() };
        let all = items(&page.registers());
        let part_of = |item: Item| {
            let register = if item == Item::FIRST { Register::Start } else { Register::Property { item, property: Property::Model } };
            match page.value(&register) {
                Some(Value::Text(file)) => package_of(&file).map(|(part, _)| part.to_owned()),
                _ => None,
            }
        };
        let things = |part: &str| all.iter().filter(|item| part_of(**item).as_deref() == Some(part)).map(|item| item_text(*item)).collect::<Vec<_>>();
        let shelf = &owner.shelf;
        let mut found = Vec::new();
        let held = store::faults(&*page, &uses(&owner.title, &page));
        for fault in &held {
            let named = format!("“{}”", shelf.named(&fault.part));
            let (stop, words, takes) = match fault.wrong {
                PartsWrong::Changed => (PartStop::Changed, format!("{named} was changed outside the app. Put it back, or make it yours."), Vec::new()),
                PartsWrong::Open => {
                    let other = fault.other.clone().unwrap_or_default();
                    let words = format!("{named} needs “{}” as it was when it was added. Update them together.", shelf.named(&other));
                    (PartStop::Open, words, vec![other])
                }
                PartsWrong::Missing => {
                    let by = listed(fault.by.iter().map(|by| user(by))).unwrap_or(named);
                    (PartStop::Missing, format!("This project no longer has the part of {by}. Add it again, or take away what is made of it."), Vec::new())
                }
                PartsWrong::Unreadable => {
                    let words = "What this project says of its parts cannot be read. Go back to an earlier version of it.".to_owned();
                    found.push(shelf.trouble(PartStop::Unreadable, "Parts".to_owned(), "", vec![words], Vec::new(), Vec::new(), Vec::new()));
                    continue;
                }
            };
            let prims = prims_of(&*page, &fault.part);
            found.push(shelf.trouble(stop, shelf.named(&fault.part), &fault.part, vec![words], things(&fault.part), prims, takes));
        }
        for drawing in owner.view.drawings(name) {
            let Some(model) = drawing.draws.as_ref().and_then(|looked| looked.look.model.as_ref().ok()) else { continue };
            for used in model.used.iter().filter(|used| !used.faults.is_empty()) {
                let is_told = held.iter().any(|fault| fault.part == used.part && fault.wrong != PartsWrong::Unreadable);
                if is_told && used.faults.iter().all(|fault| matches!(fault.kind, OfPart::Missing | OfPart::Unreadable)) {
                    continue;
                }
                let is_whole = part_of(drawing.item).as_deref() == Some(&used.part) && used.name.trim_start_matches('/').split('/').count() == 1;
                let name = if is_whole { owner.called(&page, drawing.item) } else { name_words(used.name.rsplit('/').next().unwrap_or_default()) };
                let words = used.faults.iter().map(|fault| sentence(&fault.said)).collect();
                let stop = used.faults.first().map_or(PartStop::Unreadable, |fault| stop_of(fault.kind));
                let (things, prims) = if is_whole { (vec![item_text(drawing.item)], Vec::new()) } else { (Vec::new(), prims_of(&*page, &used.part)) };
                // Those of the same name that nothing is wrong with stay as they are.
                let prims = prims.into_iter().filter(|prim| used.name.ends_with(&format!("/{}", prim.prim))).collect();
                found.push(shelf.trouble(stop, name, &used.part, words, things, prims, Vec::new()));
            }
        }
        found
    }

    /// [`Self::part_updates`] in words.
    pub fn part_offers(&self) -> Vec<PartsOffer> {
        let groups = self.part_updates();
        let owner = self.owner();
        let offer = |parts: Vec<String>| {
            let mut names = parts.iter().map(|part| owner.shelf.named(part));
            let title = names.next().unwrap_or_default();
            PartsOffer { detail: listed(names).map(|others| format!("Together with {others}")), title, parts }
        };
        groups.into_iter().map(offer).collect()
    }

    /// Questions about parts in words, those of an idea or of another device.
    pub fn part_questions_asked(&self, questions: Vec<PartsQuestion>) -> Vec<PartsAsked> {
        let mut owner = self.owner();
        owner.search_project();
        let left = |uses: &[PartUse]| {
            let names: BTreeSet<String> = uses.iter().map(|one| user(&one.by)).collect();
            let what = if names.len() == 1 { "its part" } else { "their parts" };
            listed(names).map(|names| sentence(&format!("{names} would lose {what}")))
        };
        let ask = |question: PartsQuestion| PartsAsked {
            title: listed(question.parts.iter().map(|part| owner.shelf.named(part))).unwrap_or_default(),
            mine: left(&question.without_mine),
            theirs: left(&question.without_theirs),
            parts: question.parts,
        };
        questions.into_iter().map(ask).collect()
    }

    /// Why nothing was changed, for the person.
    pub fn part_refusal_said(&self, refusal: PartsRefusal) -> String {
        let mut owner = self.owner();
        owner.search_project();
        owner.said(&refusal)
    }

    /// Whether something would lose the shape that it has with this change, which `tested` has built. The answer is why, for the
    /// person, whose own changes land without it.
    pub fn part_change_breaks(&self, view: String, change: SceneChange, tested: SceneTest) -> Option<String> {
        let owner = self.owner();
        let (writes, _) = writes(change)?;
        match self.withheld(&owner, view_of(&view)?, &writes, tested)? {
            SceneAnswer::Worse { item, .. } => {
                let name = item_of(&item).map(|item| owner.called(&owner.page, item)).unwrap_or_default();
                Some(format!("“{name}” could not be built with it. Nothing was changed."))
            }
            _ => Some("Something else changed meanwhile. Try again.".to_owned()),
        }
    }
}

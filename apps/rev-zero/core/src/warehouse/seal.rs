//! Asks a composed stage, for every opinion on a part from a library, which layer wrote it and where.
//!
//! Nothing here decides: what a project may say there is in `protocol/part_seal.rs`. This finds the parts of a stage, gathers
//! what is said at and beneath each, and has the words.

use std::collections::BTreeSet;

use openusd::sdf::{LayerHandle, Specifier};
use openusd::usd::{Prim, PrimPredicate, SpecSite, Stage};
use openusd::vt::Value;

use super::datasheet::{DATASHEET, failed, field};
use crate::protocol::{PartField, PartOpinion, PartSaid, part_opinion_ok, part_place_ok, part_prim_field, part_property_says, part_sealed};
use crate::reads::{folder, resolve};

/// Where the packages lie in a project.
pub const IN_PROJECT: &str = "parts/";
const PARAMETERS: &str = "tau:part:params:";
/// The schema with which a trial takes a part for one that moves.
const BODY: &str = "PhysicsRigidBodyAPI";

/// The file of the project that a layer is. A model has a layer that stands for it, whose name goes on after a `#`.
fn file_of(layer: &LayerHandle) -> String {
    let name = layer.identifier().to_string();
    name.split('#').next().unwrap_or_default().trim_start_matches('/').to_owned()
}

/// The package, as `<library>/<part>`, and the name of the file in it. `root` is where the packages lie.
fn in_package<'a>(root: &str, file: &'a str) -> Option<(&'a str, &'a str)> {
    let (part, name) = file.strip_prefix(root)?.rsplit_once('/')?;
    part_place_ok(part.as_bytes()).then_some((part, name))
}

/// Where a use of a part is brought in: a reference to its datasheet.
pub struct Brought {
    /// `<library>/<part>`.
    pub part: String,
    /// The sites of the prim from the strongest one to the one that has the reference. Only there is it spoken of directly.
    outer: Vec<SpecSite>,
}

/// The assets that a prim refers to at a site, and whether each is a whole file.
fn referred(site: &SpecSite) -> Vec<(String, bool)> {
    let mut all = Vec::new();
    if let Some(Value::ReferenceListOp(op)) = field(site, "references") {
        all.extend(op.iter().map(|one| (one.asset_path.clone(), one.prim_path.is_empty())));
    }
    all
}

/// The part whose datasheet this is.
fn part_of(root: &str, site: &SpecSite, asset: &str) -> Option<String> {
    if asset.is_empty() {
        return None;
    }
    let file = file_of(&site.layer);
    let to = resolve(asset, if asset.starts_with('/') { "" } else { folder(&file) })?;
    in_package(root, &to).filter(|(_, name)| *name == DATASHEET).map(|(part, _)| part.to_owned())
}

/// The part that a prim is a use of. `None` for a prim that is none.
pub fn brought(prim: &Prim, root: &str) -> Result<Option<Brought>, String> {
    let sites = prim.prim_stack().map_err(failed)?;
    for (at, site) in sites.iter().enumerate() {
        let mut assets: Vec<String> = referred(site).into_iter().map(|(asset, _)| asset).collect();
        // A payload is no way to bring one in, but then it has to be told.
        if let Some(Value::PayloadListOp(op)) = field(site, "payload") {
            assets.extend(op.iter().map(|one| one.asset_path.clone()));
        }
        if let Some(part) = assets.iter().find_map(|asset| part_of(root, site, asset)) {
            return Ok(Some(Brought { part, outer: sites[..=at].to_vec() }));
        }
    }
    Ok(None)
}

/// The part whose own datasheet this prim stands in, with nothing that brought it in. That is how a thing of the scene has one.
pub fn itself(prim: &Prim, root: &str) -> Result<Option<String>, String> {
    let sites = prim.prim_stack().map_err(failed)?;
    Ok(sites.iter().find_map(|site| {
        let file = file_of(&site.layer);
        in_package(root, &file).filter(|(_, name)| *name == DATASHEET).map(|(part, _)| part.to_owned())
    }))
}

/// The files that move prims from one place to another, which no file outside a package may do where parts are.
pub fn moving(stage: &Stage, root: &str) -> Vec<String> {
    let layers = stage.layer_identifiers().into_iter().filter_map(|name| stage.layer(&name).ok().flatten());
    let moving = layers.filter(|layer| !layer.borrow().relocates().is_empty()).map(|layer| file_of(&layer));
    // The project's own parts are written by hand like its other files.
    moving.filter(|file| in_package(root, file).is_none_or(|(part, _)| part.starts_with("own/"))).collect()
}

/// Something that is said and may not be.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Breach {
    /// The prim inside the part and what it is about: `Radio tau:part:mpn`.
    pub what: String,
    /// The file that says it.
    pub file: String,
}

struct Seen {
    opinion: PartOpinion<Vec<u8>>,
    breach: Breach,
}

/// Goes through what is said of one part.
struct Look<'a> {
    root: &'a str,
    brought: &'a Brought,
    /// The packages of the part and of all it needs.
    own: &'a BTreeSet<String>,
    declares: &'a dyn Fn(&str) -> bool,
    seen: Vec<Seen>,
}

/// Whether a layer is a file of one of these packages.
pub fn is_inside(root: &str, own: &BTreeSet<String>, layer: &LayerHandle) -> bool {
    in_package(root, &file_of(layer)).is_some_and(|(part, _)| own.contains(part))
}

impl Look<'_> {
    fn is_inside(&self, site: &SpecSite) -> bool {
        is_inside(self.root, self.own, &site.layer)
    }

    /// Whether the site is where the project places the part, or the place of `rest` beneath that.
    fn is_direct(&self, site: &SpecSite, path: &str, rest: &str) -> bool {
        self.brought.outer.iter().any(|outer| {
            outer.layer == site.layer && path.strip_prefix(&*outer.path.to_string()).is_some_and(|left| left == rest)
        })
    }

    fn say(&mut self, site: &SpecSite, (rest, direct): (&str, bool), field: PartField<Vec<u8>>, said: PartSaid, what: &str) {
        let declared = match &field {
            PartField::Property(name) => {
                let name = std::str::from_utf8(name).ok().and_then(|name| name.strip_prefix(PARAMETERS));
                rest.is_empty() && name.is_some_and(self.declares)
            }
            _ => false,
        };
        let what = [rest.trim_start_matches('/'), what].into_iter().filter(|text| !text.is_empty()).collect::<Vec<_>>().join(" ");
        // The prim itself, as a file has it that says nothing else.
        let what = if what.is_empty() { "prim".to_owned() } else { what };
        self.seen.push(Seen {
            opinion: PartOpinion { inside: false, direct, beneath: !rest.is_empty(), declared, field, said },
            breach: Breach { what, file: file_of(&site.layer) },
        });
    }

    /// `rest` is where the prim is inside the part, and empty for the part itself.
    fn prim(&mut self, prim: &Prim, rest: &str) -> Result<(), String> {
        let sites = prim.prim_stack().map_err(failed)?;
        let inside: Vec<bool> = sites.iter().map(|site| self.is_inside(site)).collect();
        for (at, site) in sites.iter().enumerate().filter(|(at, _)| !inside[*at]) {
            let direct = self.is_direct(site, &site.path.to_string(), rest) && !inside[..at].contains(&true);
            let place = (rest, direct);
            if !direct || !inside.contains(&true) {
                // A prim that the part does not have, or one that is spoken of from elsewhere.
                self.say(site, (rest, false), PartField::Defines, PartSaid::Value, "");
            }
            for name in fields(site) {
                let Some(field) = part_prim_field(name.as_bytes()) else { continue };
                let field = owned(field);
                match field {
                    PartField::Reference => self.references(site, place),
                    PartField::Schemas => self.schemas(site, place),
                    PartField::Defines if name == "specifier" && !rest.is_empty() => {
                        // To speak of a prim is not to make one.
                        if !matches!(super::datasheet::field(site, &name), Some(Value::Specifier(Specifier::Over))) {
                            self.say(site, place, field, PartSaid::Value, &name);
                        }
                    }
                    _ => self.say(site, place, field, PartSaid::Value, &name),
                }
            }
        }
        let (attributes, relationships) = prim.authored_properties().map_err(failed)?;
        for one in attributes {
            self.property(one.name(), &one.property_stack().map_err(failed)?, rest, true);
        }
        for one in relationships {
            self.property(one.name(), &one.property_stack().map_err(failed)?, rest, false);
        }
        Ok(())
    }

    fn references(&mut self, site: &SpecSite, place: (&str, bool)) {
        for (asset, is_whole) in referred(site) {
            let is_part = is_whole && part_of(self.root, site, &asset).is_some();
            self.say(site, place, PartField::Reference, if is_part { PartSaid::Datasheet } else { PartSaid::Other }, "references");
        }
        if let Some(Value::ReferenceListOp(op)) = field(site, "references")
            && !(op.deleted_items().is_empty() && op.ordered_items().is_empty())
        {
            self.say(site, place, PartField::Reference, PartSaid::Other, "references");
        }
    }

    fn schemas(&mut self, site: &SpecSite, place: (&str, bool)) {
        let is_body = match field(site, "apiSchemas") {
            Some(Value::TokenListOp(op)) => {
                let added = || op.prepended_items().iter().chain(op.appended_items());
                let is_only_added = !op.is_explicit() && [op.deleted_items(), op.ordered_items(), op.added_items()].iter().all(|all| all.is_empty());
                is_only_added && added().all(|name| name.as_str() == BODY)
            }
            _ => false,
        };
        self.say(site, place, PartField::Schemas, if is_body { PartSaid::RigidBody } else { PartSaid::Other }, "apiSchemas");
    }

    fn property(&mut self, name: &str, sites: &[SpecSite], rest: &str, is_attribute: bool) {
        let inside: Vec<bool> = sites.iter().map(|site| self.is_inside(site)).collect();
        for (at, site) in sites.iter().enumerate().filter(|(at, _)| !inside[*at]) {
            let holder = site.path.parent().map(|path| path.to_string()).unwrap_or_default();
            let place = (rest, self.is_direct(site, &holder, rest) && !inside[..at].contains(&true));
            let about = || PartField::Property(name.as_bytes().to_vec());
            self.say(site, place, about(), if is_attribute { PartSaid::Value } else { PartSaid::Other }, name);
            for key in fields(site) {
                let said = match (key.as_str(), field(site, &key)) {
                    ("default", Some(Value::ValueBlock)) => PartSaid::Block,
                    ("customData", Some(value)) if is_formula(&value) => PartSaid::Formula,
                    _ => part_property_says(key.as_bytes()),
                };
                if said != PartSaid::Value {
                    self.say(site, place, about(), said, name);
                }
            }
        }
    }
}

/// Whether the data beside a value is a formula and nothing more.
fn is_formula(data: &Value) -> bool {
    let Value::Dictionary(all) = data else { return false };
    let Some(Value::Dictionary(tau)) = all.get("tau") else { return false };
    all.len() == 1 && tau.len() == 1 && matches!(tau.get("is"), Some(Value::String(_)))
}

fn owned(field: PartField<&[u8]>) -> PartField<Vec<u8>> {
    match field {
        PartField::Property(name) => PartField::Property(name.to_vec()),
        PartField::Metadata(name) => PartField::Metadata(name.to_vec()),
        PartField::Selection => PartField::Selection,
        PartField::Active => PartField::Active,
        PartField::Reference => PartField::Reference,
        PartField::OtherArcs => PartField::OtherArcs,
        PartField::Schemas => PartField::Schemas,
        PartField::Defines => PartField::Defines,
        PartField::Moved => PartField::Moved,
    }
}

/// The fields that a layer writes at a site.
fn fields(site: &SpecSite) -> Vec<String> {
    let all = site.layer.borrow().data().list_fields(&site.path).unwrap_or_default();
    all.into_iter().map(|name| name.as_str().to_owned()).collect()
}

/// Everything that is said of a part from outside and may not be, each once. `own` are the packages of the part and of all it
/// needs, `declares` says whether it has a parameter of a name, and `moving` are the files of [`moving`].
pub fn breaches(prim: &Prim, root: &str, brought: &Brought, own: &BTreeSet<String>, declares: &dyn Fn(&str) -> bool, moving: &[String]) -> Result<Vec<Breach>, String> {
    let mut look = Look { root, brought, own, declares, seen: Vec::new() };
    let here = prim.path().to_string();
    for one in prim.filtered_subtree(PrimPredicate::ALL).map_err(failed)? {
        let one = one.map_err(failed)?;
        look.prim(&one, one.path().to_string().strip_prefix(&here).unwrap_or_default())?;
    }
    for file in moving {
        look.seen.push(Seen {
            opinion: PartOpinion { inside: false, direct: true, beneath: false, declared: false, field: PartField::Moved, said: PartSaid::Value },
            breach: Breach { what: "relocates".to_owned(), file: file.clone() },
        });
    }
    let (opinions, told): (Vec<_>, Vec<_>) = look.seen.into_iter().map(|seen| (seen.opinion, seen.breach)).unzip();
    if part_sealed(&opinions) {
        return Ok(Vec::new());
    }
    let wrong = |one: &PartOpinion<Vec<u8>>| !part_opinion_ok(one);
    let mut found: BTreeSet<Breach> = opinions.iter().zip(&told).filter(|(one, _)| wrong(one)).map(|(_, told)| told.clone()).collect();
    // Each reference by itself is one that is allowed.
    if found.is_empty() {
        found.extend(opinions.iter().zip(told).filter(|(one, _)| one.field == PartField::Reference).map(|(_, told)| told));
    }
    Ok(found.into_iter().collect())
}

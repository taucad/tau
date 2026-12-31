//! The parts of the warehouse that an assembly uses: which prims are one, what each is given, and what is wrong with it.
//!
//! Nothing here decides: what fits a part is in `protocol/part_datasheet.rs` and what a project may say of one in
//! `protocol/part_seal.rs`. `warehouse/datasheet.rs` and `warehouse/seal.rs` read a single one; this finds them on a stage and
//! gives each its turn (docs/decisions/warehouse.md, D714 and D716).

use std::collections::HashMap;
use std::sync::Arc;

use openusd::sdf::Path;
use openusd::usd::{Prim, PrimPredicate, Stage};

use super::controls::top;
use super::driven::Came;
use super::mapper::{self, PARAMETERS, SOURCE};
use super::{failed, source_of};
use crate::engine::EngineError;
use crate::kernel::Input;
use crate::reads::{Files as _, Recorder};
use crate::source::ParameterOverride;
use crate::warehouse::datasheet::{self, DATASHEET, Fault, Notes, Opened, Sheet, Supply, Trouble, Used, used_at};
use crate::warehouse::seal::{self, Brought, IN_PROJECT};

/// A use of a part on a stage.
pub(super) struct Found {
    pub prim: Path,
    /// `<library>/<part>`.
    pub part: String,
    /// `None` where the project does not hold the part.
    opened: Option<Result<Opened, String>>,
    /// `None` for a thing of the scene, whose file is the datasheet itself.
    brought: Option<Brought>,
    /// What a thing of the scene is given.
    values: Vec<(String, String)>,
    /// What is said of it from outside and may not be.
    sealed: Vec<Fault>,
}

impl Found {
    pub fn sheet(&self) -> Option<&Sheet> {
        self.opened.as_ref()?.as_ref().ok().map(|opened| &*opened.sheet)
    }

    pub fn is_thing(&self) -> bool {
        self.brought.is_none()
    }

    /// What it is given. `came` says of a parameter with a formula whether that came to a value.
    pub fn supply(&self, prim: &Prim, came: &dyn Fn(&str) -> bool) -> Result<(Supply, Notes), EngineError> {
        let Some(Ok(opened)) = &self.opened else { return Ok(Default::default()) };
        if self.is_thing() {
            return Ok(datasheet::supply_of_values(&opened.sheet, &self.values));
        }
        datasheet::supply_of_prim(prim, IN_PROJECT, &opened.own, &opened.sheet, came).map_err(failed)
    }
}

/// The thing of the scene that this stage is, with the values it has there by the names of the parameters. The stage takes them
/// by the names of controls, and a choice by its variant, which is the second answer.
pub(super) fn thing(stage: &Stage, files: &Recorder, given: &[ParameterOverride]) -> Result<Option<(Found, Vec<ParameterOverride>)>, EngineError> {
    let Some(top) = top(stage) else { return Ok(None) };
    let prim = stage.prim(top.clone()).map_err(failed)?;
    // Most assemblies are done here.
    if !prim.prim_stack().map_err(failed)?.iter().any(|site| site.layer.identifier().to_string().ends_with(DATASHEET)) {
        return Ok(None);
    }
    if seal::brought(&prim, IN_PROJECT).map_err(failed)?.is_some() {
        return Ok(None);
    }
    let Some(part) = seal::itself(&prim, IN_PROJECT).map_err(failed)? else { return Ok(None) };
    let own = top.name().unwrap_or_default();
    let bare = |name: &str| name.strip_prefix(own).and_then(|rest| rest.strip_prefix('.')).unwrap_or(name).to_owned();
    let values: Vec<_> = given.iter().map(|one| (bare(&one.name), one.literal.clone())).collect();
    let opened = datasheet::of_project(&part, files);
    let mut written = Vec::new();
    if let Some(Ok(opened)) = &opened {
        let (supply, _) = datasheet::supply_of_values(&opened.sheet, &values);
        let labels: HashMap<_, _> = opened.sheet.sets().into_iter().map(|(set, _)| (set.name, set.labels)).collect();
        for (set, label) in supply.picks.iter().filter(|(set, label)| labels.get(set).is_some_and(|labels| labels.contains(label))) {
            written.push(ParameterOverride { name: format!("{own}.{set}"), literal: format!("\"{}\"", datasheet::label_name(label)) });
        }
        let declared = values.iter().filter(|(name, _)| opened.sheet.declares(name) && !labels.contains_key(name));
        written.extend(declared.map(|(name, literal)| ParameterOverride { name: format!("{own}.{name}"), literal: literal.clone() }));
    }
    Ok(Some((Found { prim: top, part, opened, brought: None, values, sealed: Vec::new() }, written)))
}

/// Every use of a part, those inside other parts too. `everywhere` also looks into what is there many times by one prototype.
pub(super) fn find(stage: &Stage, files: &Recorder, thing: Option<Found>, everywhere: bool) -> Result<Vec<Found>, EngineError> {
    let all = || stage.prim("/").map_err(failed)?.filtered_descendants(PrimPredicate::DEFAULT.with_instance_proxies(everywhere)).map_err(failed);
    // To go through a stage is to put it together, and that asks for every file it names. Most name no part.
    for prim in all()? {
        prim.map_err(failed)?;
    }
    let is_datasheet = |path: &str| path.starts_with(IN_PROJECT) && path.ends_with(DATASHEET);
    if !files.reads().paths().any(is_datasheet) {
        return Ok(Vec::new());
    }
    let mut found: Vec<Found> = thing.into_iter().collect();
    for prim in all()? {
        let prim = prim.map_err(failed)?;
        let Some(brought) = seal::brought(&prim, IN_PROJECT).map_err(failed)? else { continue };
        let (part, opened) = (brought.part.clone(), datasheet::of_project(&brought.part, files));
        found.push(Found { prim: prim.path().clone(), part, opened, brought: Some(brought), values: Vec::new(), sealed: Vec::new() });
    }
    Ok(found)
}

/// Looks at who said what of each part. This has to come before formulas are worked out, because their results are written on
/// the stage as well.
pub(super) fn look(stage: &Stage, found: &mut [Found]) -> Result<(), EngineError> {
    if found.is_empty() {
        return Ok(());
    }
    let moving = seal::moving(stage, IN_PROJECT);
    // The project's own parts are not from a library: what it says of them where it places them is its own affair.
    for one in found.iter_mut().filter(|one| !one.part.starts_with("own/")) {
        let (Some(Ok(opened)), Some(brought)) = (&one.opened, &one.brought) else { continue };
        let prim = stage.prim(one.prim.clone()).map_err(failed)?;
        one.sealed = datasheet::sealed_faults(&prim, IN_PROJECT, brought, &opened.own, &opened.sheet, &moving).map_err(failed)?;
    }
    Ok(())
}

/// Checks each, once every formula is worked out.
pub(super) fn check(stage: &Stage, found: Vec<Found>, came: &Came) -> Result<Vec<Arc<Used>>, EngineError> {
    let mut all = Vec::with_capacity(found.len());
    for mut one in found {
        let name = one.prim.as_str().to_owned();
        let prim = stage.prim(one.prim.clone()).map_err(failed)?;
        let is_there = |parameter: &str| came.is_worked_out(&name, parameter);
        let (supply, mut notes) = one.supply(&prim, &is_there)?;
        for (parameter, _) in &supply.follows {
            notes.extend(came.why(&name, parameter).map(|why| (parameter.clone(), why.to_owned())));
        }
        let lost = |kind, told: String, said: &str| {
            let fault = Fault { kind, about: String::new(), told, said: said.to_owned() };
            Used { name: name.clone(), part: one.part.clone(), faults: vec![fault], ..Used::default() }
        };
        all.push(Arc::new(match &one.opened {
            None => lost(Trouble::Missing, format!("missing {}", one.part), "this project no longer has this part. Add it again, or remove what uses it"),
            Some(Err(reason)) => lost(Trouble::Unreadable, format!("unreadable {}: {reason}", one.part), "this part cannot be read"),
            Some(Ok(opened)) => datasheet::used(name.clone(), one.part.clone(), &opened.sheet, supply, &notes, std::mem::take(&mut one.sealed)),
        }));
    }
    Ok(all)
}

/// The rules of the models of each part, from their text and before anything is built (D712). A part that breaks one is not built.
pub(super) fn rules(stage: &Stage, used: &mut [Arc<Used>], input: &Input<'_>) -> Result<(), EngineError> {
    for at in 0..used.len() {
        let one = Arc::clone(&used[at]);
        if !one.faults.is_empty() {
            continue;
        }
        let prim = stage.prim(one.name.as_str()).map_err(failed)?;
        let mut broken = Vec::new();
        for prim in prim.filtered_subtree(PrimPredicate::DEFAULT.with_instance_proxies(true)).map_err(failed)? {
            let prim = prim.map_err(failed)?;
            let Some(source) = source_of(&prim.attribute(SOURCE)) else { continue };
            if used_at(used, prim.path().as_str()).is_none_or(|inner| inner.name != one.name) {
                continue;
            }
            let (Some(kernel), Some(bytes)) = (input.planner.kernels.reading(&source), input.files.read(&source)) else { continue };
            let Ok(text) = std::str::from_utf8(&bytes) else { continue };
            let (overrides, _) = mapper::given(&kernel.parameters(text), &one, &own_values(&prim, &one)?);
            let input = Input { path: &source, files: input.files, overrides: &overrides, planner: input.planner };
            let rules = kernel.rules(&input)?;
            broken.extend(rules.into_iter().filter(|rule| !rule.holds).map(|rule| rule.name));
        }
        if broken.is_empty() {
            continue;
        }
        let mut one = Arc::unwrap_or_clone(one);
        one.resolved.clear();
        one.faults = broken.into_iter().map(|rule| Fault { kind: Trouble::Unfit, about: String::new(), told: format!("unfit: {rule}"), said: format!("this has to hold: {rule}") }).collect();
        used[at] = Arc::new(one);
    }
    Ok(())
}

/// The values that a part writes for one of several models inside it, where these are not the part's own of the same name.
pub(super) fn own_values(prim: &Prim, used: &Used) -> Result<Vec<(String, openusd::vt::Value)>, EngineError> {
    let mut values = Vec::new();
    if prim.path().as_str() == used.name {
        return Ok(values);
    }
    for attribute in prim.authored_attributes().map_err(failed)? {
        let Some(name) = attribute.name().strip_prefix(PARAMETERS) else { continue };
        // What only the layer that stands for the model says is its first value.
        let stack = attribute.property_stack().map_err(failed)?;
        let is_written = stack.first().is_some_and(|site| !mapper::is_mapped(site.layer.identifier()));
        if is_written && let Some(value) = attribute.get().map_err(failed)? {
            values.push((name.to_owned(), value));
        }
    }
    Ok(values)
}

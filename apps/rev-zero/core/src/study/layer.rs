//! A study as a USD layer of its own. The model's file is never touched for one.
//!
//! ```usda
//! def "Study"
//! {
//!     custom string tau:study:name = "Holds a full shelf"
//!     custom token tau:study:kind = "strength"
//!     custom rel tau:study:of = </Shelf/Bracket>
//!     def "Load_1"
//!     {
//!         custom string tau:study:name = "books"
//!         custom token tau:study:what = "push"
//!         custom token tau:study:on:side = "top"
//!         custom double[] tau:study:amount = [0, 0, -300]
//!     }
//! }
//! ```
//!
//! A part or face is a relationship when its name is a path, so that another USD program can follow it.

use openusd::gf::vec3d;
use openusd::sdf::{ChildrenKey, Data, ListOp, Path, SpecType, Specifier, Variability};
use openusd::tf::Token;
use openusd::usda;
use openusd::vt::Value;

use super::names as is;
use super::{
    CAUSES, HOLDS, KINDS, SIDES, STATES, Study, StudyBound, StudyFault, StudyHeld, StudyLimit, StudyLoad, StudyMix, StudyOwn,
    StudyPlace, StudyPortion, StudyUnit, cause_row, checked, hold_row, kind_row, settled,
};

/// The study as the text of a USD layer. Reading it gives the same study.
#[uniffi::export]
pub fn study_to_usd(study: Study) -> Result<String, StudyFault> {
    let study = checked(study)?;
    let text = usda::TextWriter::write_to_string(&written(&study)?).map_err(StudyFault::one)?;
    same(&study, study_from_usd(text.clone()))?;
    Ok(text)
}

/// The study in the text of a USD layer. What else the layer holds is passed over, as USD programs do.
#[uniffi::export]
pub fn study_from_usd(text: String) -> Result<Study, StudyFault> {
    let data = usda::parse(&text).map_err(|error| StudyFault::one(format!("This is not a USD layer: {error}.")))?;
    let root = Path::abs_root().append_child(is::STUDY).map_err(StudyFault::one)?;
    checked(Reader { data: &data }.study(&root)?)
}

/// That a study came back as it was. Nothing leaves here that would be read as another study, whatever a library below
/// does with a text or a number.
pub(super) fn same(study: &Study, read: Result<Study, StudyFault>) -> Result<(), StudyFault> {
    if read.is_ok_and(|read| settled(read) == *study) {
        Ok(())
    } else {
        Err(StudyFault::one("This study would change by being written down. Use plainer names in it."))
    }
}

pub(crate) fn token(text: &str) -> Value {
    Value::Token(Token::from(text))
}

pub(crate) struct Writer {
    pub(crate) data: Data,
}

impl Writer {
    pub(crate) fn list(&mut self, owner: &Path, field: &str, name: &str) {
        let Some(spec) = self.data.spec_mut(owner) else { return };
        let mut names = match spec.get(field) {
            Some(Value::TokenVec(names)) => names.clone(),
            _ => Vec::new(),
        };
        names.push(name.into());
        spec.add(field, Value::TokenVec(names));
    }

    pub(crate) fn prim(&mut self, parent: &Path, name: &str) -> Result<Path, StudyFault> {
        let path = parent.append_child(name).map_err(StudyFault::one)?;
        self.data.create_spec(path.clone(), SpecType::Prim).add("specifier", Value::Specifier(Specifier::Def));
        self.list(parent, ChildrenKey::PrimChildren.as_ref(), name);
        Ok(path)
    }

    pub(crate) fn put(&mut self, prim: &Path, name: &str, kind: &str, value: Value) -> Result<(), StudyFault> {
        let path = prim.append_property(name).map_err(StudyFault::one)?;
        let spec = self.data.create_spec(path, SpecType::Attribute);
        spec.add("custom", Value::Bool(true));
        spec.add("typeName", token(kind));
        // A study does not change over time.
        spec.add("variability", Value::Variability(Variability::Uniform));
        spec.add("default", value);
        self.list(prim, ChildrenKey::PropertyChildren.as_ref(), name);
        Ok(())
    }

    /// Something the model has: a relationship if its name is a path, and otherwise the name.
    pub(crate) fn refer(&mut self, prim: &Path, link: &str, text: &str, name: &str) -> Result<(), StudyFault> {
        let Some(target) = target(name) else { return self.put(prim, text, "string", Value::String(name.into())) };
        self.link(prim, link, vec![target])
    }

    pub(crate) fn link(&mut self, prim: &Path, name: &str, targets: Vec<Path>) -> Result<(), StudyFault> {
        let path = prim.append_property(name).map_err(StudyFault::one)?;
        let spec = self.data.create_spec(path, SpecType::Relationship);
        spec.add("custom", Value::Bool(true));
        spec.add("variability", Value::Variability(Variability::Uniform));
        spec.add("targetPaths", Value::PathListOp(ListOp::explicit(targets)));
        self.list(prim, ChildrenKey::PropertyChildren.as_ref(), name);
        Ok(())
    }

    fn place(&mut self, prim: &Path, place: &StudyPlace) -> Result<(), StudyFault> {
        match place {
            StudyPlace::All => Ok(()),
            StudyPlace::Named { name } => self.refer(prim, is::ON, is::ON_NAME, name),
            StudyPlace::Near { x, y, z, within } => {
                self.put(prim, is::NEAR, "point3d", Value::Vec3d(vec3d(*x, *y, *z)))?;
                self.put(prim, is::WITHIN, "double", Value::Double(*within))
            }
            StudyPlace::Side { side } => match SIDES.iter().find(|(known, _)| known == side) {
                Some((_, word)) => self.put(prim, is::SIDE, "token", token(word)),
                None => Ok(()),
            },
        }
    }

    fn amount(&mut self, prim: &Path, amount: &[f64]) -> Result<(), StudyFault> {
        if amount.is_empty() { Ok(()) } else { self.put(prim, is::AMOUNT, "double[]", Value::DoubleVec(amount.to_vec())) }
    }
}

/// A prim by its whole path, written the way USD writes it.
pub(crate) fn target(name: &str) -> Option<Path> {
    let path = Path::new(name).ok()?;
    (path.is_abs() && path.is_prim() && !path.has_variant_selection() && path.as_str() == name).then_some(path)
}

fn written(study: &Study) -> Result<Data, StudyFault> {
    // Every field is named, so that a new one cannot be forgotten here.
    let Study { name, of, kind, material, law, held, loads, mixes, own, expect, accuracy, grid, seconds, pictures, states } = study;
    let mut out = Writer { data: Data::rooted() };
    if let Some(root) = out.data.spec_mut(&Path::abs_root()) {
        root.add("defaultPrim", token(is::STUDY));
        root.add("metersPerUnit", Value::Double(0.001));
        root.add("upAxis", token("Z"));
    }
    let text = |text: &str| Value::String(text.to_owned());
    let top = out.prim(&Path::abs_root(), is::STUDY)?;
    out.put(&top, is::NAME, "string", text(name))?;
    out.put(&top, is::KIND, "token", token(kind_row(*kind).word))?;
    if let Some(of) = of {
        out.refer(&top, is::OF, is::OF_NAME, of)?;
    }
    if let Some(material) = material {
        out.put(&top, is::MATERIAL, "string", text(material))?;
    }
    if !law.is_empty() {
        out.put(&top, is::LAW, "double[]", Value::DoubleVec(law.clone()))?;
    }
    out.put(&top, is::ACCURACY, "double", Value::Double(*accuracy))?;
    for (name, value) in [(is::GRID, grid), (is::SECONDS, seconds)] {
        if let Some(value) = value {
            out.put(&top, name, "double", Value::Double(*value))?;
        }
    }
    if !pictures.is_empty() {
        out.put(&top, is::PICTURES, "string[]", Value::StringVec(pictures.clone()))?;
    }
    if let Some((_, word)) = states.and_then(|states| STATES.iter().find(|(is, _)| *is == states)) {
        out.put(&top, is::STATES, "token", token(word))?;
    }
    for (index, held) in (1..).zip(held) {
        let prim = out.prim(&top, &format!("{}{index}", is::HELD))?;
        out.put(&prim, is::WHAT, "token", token(hold_row(held.how).word))?;
        out.place(&prim, &held.on)?;
        out.amount(&prim, &held.amount)?;
    }
    for (index, load) in (1..).zip(loads) {
        let prim = out.prim(&top, &format!("{}{index}", is::LOAD))?;
        out.put(&prim, is::NAME, "string", text(&load.name))?;
        out.put(&prim, is::WHAT, "token", token(cause_row(load.what).word))?;
        out.place(&prim, &load.on)?;
        out.amount(&prim, &load.amount)?;
    }
    for (index, mix) in (1..).zip(mixes) {
        let prim = out.prim(&top, &format!("{}{index}", is::MIX))?;
        out.put(&prim, is::NAME, "string", text(&mix.name))?;
        let (names, times) = mix.of.iter().map(|portion| (portion.load.clone(), portion.times)).unzip();
        out.put(&prim, is::LOADS, "string[]", Value::StringVec(names))?;
        out.put(&prim, is::TIMES, "double[]", Value::DoubleVec(times))?;
    }
    for (index, own) in (1..).zip(own) {
        let prim = out.prim(&top, &format!("{}{index}", is::OWN))?;
        out.put(&prim, is::NAME, "string", text(&own.name))?;
        out.put(&prim, is::UNIT, "string", text(own.unit.sign()))?;
        out.put(&prim, is::FROM, "string", text(&own.from))?;
    }
    for (index, limit) in (1..).zip(expect) {
        let prim = out.prim(&top, &format!("{}{index}", is::LIMIT))?;
        out.put(&prim, is::WHAT, "token", token(&limit.what))?;
        if let Some(on) = &limit.on {
            out.refer(&prim, is::ON, is::ON_NAME, on)?;
        }
        let bound = if limit.bound == StudyBound::Above { is::ABOVE } else { is::BELOW };
        out.put(&prim, bound, "double", Value::Double(limit.value))?;
    }
    Ok(out.data)
}

pub(crate) struct Reader<'a> {
    pub(crate) data: &'a Data,
}

fn wrong(prim: &Path, name: &str, form: &str) -> StudyFault {
    StudyFault::one(format!("{prim}: {name} has to be {form}."))
}

impl Reader<'_> {
    pub(crate) fn value(&self, prim: &Path, name: &str) -> Option<&Value> {
        self.data.spec(&prim.append_property(name).ok()?)?.get("default")
    }

    pub(crate) fn text(&self, prim: &Path, name: &str) -> Result<Option<String>, StudyFault> {
        match self.value(prim, name) {
            None => Ok(None),
            Some(Value::String(text)) => Ok(Some(text.clone())),
            Some(Value::Token(text)) => Ok(Some(text.to_string())),
            Some(_) => Err(wrong(prim, name, "text")),
        }
    }

    pub(crate) fn number(&self, prim: &Path, name: &str) -> Result<Option<f64>, StudyFault> {
        Ok(match self.value(prim, name) {
            None => None,
            // There is one zero, or two names for the same load.
            Some(Value::Double(value)) => Some(*value + 0.0),
            Some(Value::Float(value)) => Some(f64::from(*value) + 0.0),
            Some(Value::Int(value)) => Some(f64::from(*value)),
            Some(_) => return Err(wrong(prim, name, "a number")),
        })
    }

    fn numbers(&self, prim: &Path, name: &str) -> Result<Vec<f64>, StudyFault> {
        match self.value(prim, name) {
            None => Ok(Vec::new()),
            Some(Value::DoubleVec(values)) => Ok(values.iter().map(|value| value + 0.0).collect()),
            Some(_) => Err(wrong(prim, name, "a list of numbers")),
        }
    }

    pub(crate) fn texts(&self, prim: &Path, name: &str) -> Result<Vec<String>, StudyFault> {
        match self.value(prim, name) {
            None => Ok(Vec::new()),
            Some(Value::StringVec(values)) => Ok(values.clone()),
            Some(_) => Err(wrong(prim, name, "a list of texts")),
        }
    }

    fn word<T: Copy>(
        &self,
        prim: &Path,
        name: &str,
        mut words: impl Iterator<Item = (T, &'static str)>,
    ) -> Result<T, StudyFault> {
        let text = self.text(prim, name)?.ok_or_else(|| StudyFault::one(format!("{prim} needs {name}.")))?;
        let found = words.find(|(_, word)| *word == text);
        found.map(|(is, _)| is).ok_or_else(|| StudyFault::one(format!("{prim}: this app does not know “{text}”.")))
    }

    pub(crate) fn referred(&self, prim: &Path, link: &str, text: &str) -> Result<Option<String>, StudyFault> {
        match self.links(prim, link).as_deref() {
            Some([one]) => Ok(Some(one.as_str().to_owned())),
            Some(_) => Err(StudyFault::one(format!("{prim}: it has to name one part."))),
            None => self.text(prim, text),
        }
    }

    /// What a relationship leads to. `None` when there is no such relationship.
    pub(crate) fn links(&self, prim: &Path, name: &str) -> Option<Vec<Path>> {
        match self.data.spec(&prim.append_property(name).ok()?)?.get("targetPaths")? {
            Value::PathListOp(paths) => Some(paths.iter().cloned().collect()),
            _ => None,
        }
    }

    fn place(&self, prim: &Path) -> Result<StudyPlace, StudyFault> {
        if let Some(name) = self.referred(prim, is::ON, is::ON_NAME)? {
            return Ok(StudyPlace::Named { name });
        }
        if self.value(prim, is::SIDE).is_some() {
            return Ok(StudyPlace::Side { side: self.word(prim, is::SIDE, SIDES.iter().copied())? });
        }
        match self.value(prim, is::NEAR) {
            None => Ok(StudyPlace::All),
            Some(Value::Vec3d(point)) => {
                let [x, y, z] = <[f64; 3]>::from(*point).map(|value| value + 0.0);
                let within = self.number(prim, is::WITHIN)?;
                let within = within.ok_or_else(|| StudyFault::one(format!("{prim} needs {}.", is::WITHIN)))?;
                Ok(StudyPlace::Near { x, y, z, within })
            }
            Some(_) => Err(wrong(prim, is::NEAR, "a point3d")),
        }
    }

    /// The prims below the study with this beginning of a name, in the order the layer has them.
    pub(crate) fn below(&self, top: &Path, start: &str) -> Vec<Path> {
        let names = self.data.spec(top).and_then(|spec| spec.get(ChildrenKey::PrimChildren.as_ref()));
        let Some(Value::TokenVec(names)) = names else { return Vec::new() };
        let names = names.iter().map(|name| name.as_str()).filter(|name| name.starts_with(start));
        names.filter_map(|name| top.append_child(name).ok()).collect()
    }

    fn name(&self, prim: &Path) -> Result<String, StudyFault> {
        self.text(prim, is::NAME)?.ok_or_else(|| StudyFault::one(format!("{prim} needs {}.", is::NAME)))
    }

    fn study(&self, top: &Path) -> Result<Study, StudyFault> {
        if self.data.spec(top).is_none() {
            return Err(StudyFault::one(format!("There is no study in this layer. It would be the prim {top}.")));
        }
        let mut study = Study {
            name: self.name(top)?,
            of: self.referred(top, is::OF, is::OF_NAME)?,
            kind: self.word(top, is::KIND, KINDS.iter().map(|row| (row.kind, row.word)))?,
            material: self.text(top, is::MATERIAL)?,
            law: self.numbers(top, is::LAW)?,
            held: Vec::new(),
            loads: Vec::new(),
            mixes: Vec::new(),
            own: Vec::new(),
            expect: Vec::new(),
            accuracy: self.number(top, is::ACCURACY)?.unwrap_or(super::USUAL_ACCURACY),
            grid: self.number(top, is::GRID)?,
            seconds: self.number(top, is::SECONDS)?,
            pictures: self.texts(top, is::PICTURES)?,
            states: match self.value(top, is::STATES) {
                None => None,
                Some(_) => Some(self.word(top, is::STATES, STATES.iter().copied())?),
            },
        };
        for prim in self.below(top, is::HELD) {
            let how = self.word(&prim, is::WHAT, HOLDS.iter().map(|row| (row.is, row.word)))?;
            study.held.push(StudyHeld { how, on: self.place(&prim)?, amount: self.numbers(&prim, is::AMOUNT)? });
        }
        for prim in self.below(top, is::LOAD) {
            let what = self.word(&prim, is::WHAT, CAUSES.iter().map(|row| (row.is, row.word)))?;
            let amount = self.numbers(&prim, is::AMOUNT)?;
            study.loads.push(StudyLoad { name: self.name(&prim)?, what, on: self.place(&prim)?, amount });
        }
        for prim in self.below(top, is::MIX) {
            let (loads, times) = (self.texts(&prim, is::LOADS)?, self.numbers(&prim, is::TIMES)?);
            if loads.len() != times.len() {
                return Err(StudyFault::one(format!("{prim} needs one number for each of its loads.")));
            }
            let of = loads.into_iter().zip(times).map(|(load, times)| StudyPortion { load, times }).collect();
            study.mixes.push(StudyMix { name: self.name(&prim)?, of });
        }
        for prim in self.below(top, is::OWN) {
            let from = self.text(&prim, is::FROM)?.ok_or_else(|| StudyFault::one(format!("{prim} needs {}.", is::FROM)))?;
            study.own.push(StudyOwn { name: self.name(&prim)?, unit: self.word(&prim, is::UNIT, StudyUnit::signs())?, from });
        }
        for prim in self.below(top, is::LIMIT) {
            let what = self.text(&prim, is::WHAT)?;
            let what = what.ok_or_else(|| StudyFault::one(format!("{prim} needs {}.", is::WHAT)))?;
            let on = self.referred(&prim, is::ON, is::ON_NAME)?;
            for (bound, name) in [(StudyBound::Above, is::ABOVE), (StudyBound::Below, is::BELOW)] {
                if let Some(value) = self.number(&prim, name)? {
                    study.expect.push(StudyLimit { what: what.clone(), bound, value, on: on.clone() });
                }
            }
        }
        Ok(study)
    }
}

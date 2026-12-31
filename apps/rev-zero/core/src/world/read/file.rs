//! What the reader asks a file for, and what the file says that nobody asked for.
//!
//! The reader gets every value through [`File`], which keeps what it was asked. So the list of what has no effect is made
//! from what was really read, and cannot fall behind when the reader learns something new.
//!
//! Nothing here decides: it compares the names that a file states with those that were asked for.

use std::cell::RefCell;

use super::*;

#[derive(Default)]
pub(super) struct File {
    asked: RefCell<HashMap<Path, BTreeSet<String>>>,
    /// Prims that are left out with a reason to tell, or that the author switched off. What they say is no news.
    left: RefCell<BTreeSet<Path>>,
}

impl File {
    pub(super) fn ask(&self, prim: &Prim, name: &str) {
        self.asked.borrow_mut().entry(prim.path().clone()).or_default().insert(name.to_owned());
    }

    pub(super) fn leave(&self, prim: &Path) {
        self.left.borrow_mut().insert(prim.clone());
    }

    /// A value that only says again what another one says has been heard with that.
    pub(super) fn repeats(&self, prim: &Prim, name: &str, said: &[f64]) -> Result<(), EngineError> {
        let own = Self::default().numbers(prim, name)?;
        if own.len() >= said.len() && own.iter().zip(said).all(|(own, said)| own == said) {
            self.ask(prim, name);
        }
        Ok(())
    }

    pub(super) fn value(&self, prim: &Prim, name: &str) -> Result<Option<Value>, EngineError> {
        self.ask(prim, name);
        prim.attribute(name).get::<Value>().map_err(failed)
    }

    /// A number that is written in the file. USD writes “no limit” as infinity, which counts as not written.
    pub(super) fn number(&self, prim: &Prim, name: &str) -> Result<Option<f64>, EngineError> {
        Ok(match self.value(prim, name)? {
            Some(Value::Float(value)) => Some(f64::from(value)),
            Some(Value::Double(value)) => Some(value),
            Some(Value::Int(value)) => Some(f64::from(value)),
            _ => None,
        }
        .filter(|value| value.is_finite()))
    }

    pub(super) fn positive(&self, prim: &Prim, name: &str) -> Result<Option<f64>, EngineError> {
        Ok(self.number(prim, name)?.filter(|value| *value > 0.0))
    }

    pub(super) fn vector(&self, prim: &Prim, name: &str) -> Result<Option<Vector>, EngineError> {
        Ok(match self.value(prim, name)? {
            Some(Value::Vec3f(value)) => Some(<[f32; 3]>::from(value).map(f64::from)),
            Some(Value::Vec3d(value)) => Some(value.into()),
            _ => None,
        }
        .filter(|value: &Vector| value.iter().all(|c| c.is_finite())))
    }

    pub(super) fn quaternion(&self, prim: &Prim, name: &str) -> Result<Option<Quatd>, EngineError> {
        Ok(match self.value(prim, name)? {
            Some(Value::Quatf(value)) => Some(Quatd::from(value)),
            Some(Value::Quatd(value)) => Some(value),
            _ => None,
        }
        .filter(|value| value.length().is_normal())
        .map(Quatd::normalize))
    }

    pub(super) fn flag(&self, prim: &Prim, name: &str, otherwise: bool) -> Result<bool, EngineError> {
        Ok(if let Some(Value::Bool(value)) = self.value(prim, name)? { value } else { otherwise })
    }

    pub(super) fn targets(&self, prim: &Prim, name: &str) -> Result<Vec<Path>, EngineError> {
        self.ask(prim, name);
        prim.relationship(name).targets().map_err(failed)
    }

    /// X, Y or Z. A joint lies along X unless it says otherwise, and a cylinder along Z.
    pub(super) fn axis(&self, prim: &Prim, name: &str, otherwise: usize) -> Result<usize, EngineError> {
        Ok(match self.value(prim, name)? {
            Some(Value::Token(axis)) => match axis.as_str() {
                "X" => 0,
                "Y" => 1,
                "Z" => 2,
                _ => otherwise,
            },
            _ => otherwise,
        })
    }

    /// A list of numbers, or one of them on its own.
    pub(super) fn numbers(&self, prim: &Prim, name: &str) -> Result<Vec<f64>, EngineError> {
        Ok(match self.value(prim, name)? {
            Some(Value::DoubleVec(values)) => values.to_vec(),
            Some(Value::FloatVec(values)) => values.iter().map(|value| f64::from(*value)).collect(),
            _ => self.number(prim, name)?.into_iter().collect(),
        })
    }

    /// `None` when nothing is written. A negative number is none of a list.
    pub(super) fn indices(&self, prim: &Prim, name: &str) -> Result<Option<Vec<Option<usize>>>, EngineError> {
        Ok(match self.value(prim, name)? {
            Some(Value::IntVec(values)) if !values.is_empty() => {
                Some(values.iter().map(|value| usize::try_from(*value).ok()).collect())
            }
            _ => None,
        })
    }

    pub(super) fn word(&self, prim: &Prim, name: &str) -> Result<Option<String>, EngineError> {
        Ok(match self.value(prim, name)? {
            Some(Value::Token(word)) => Some(word.as_str().to_owned()),
            _ => None,
        })
    }

    /// A range that is written and that nothing switches off.
    pub(super) fn range(&self, prim: &Prim, switch: Option<&str>, names: [&str; 2]) -> Result<Option<[f64; 2]>, EngineError> {
        let [least, most] = [self.number(prim, names[0])?, self.number(prim, names[1])?];
        if let Some(switch) = switch
            && self.word(prim, switch)?.is_some_and(|word| word == "false")
        {
            return Ok(None);
        }
        Ok(Some([least.unwrap_or(0.0), most.unwrap_or(0.0)]).filter(|[least, most]| least < most))
    }

    /// Every value about physics that the file states and that changes nothing, in one sentence for each name.
    pub(super) fn unused(&self, prims: &[Prim]) -> Result<Vec<String>, EngineError> {
        let (asked, left) = (self.asked.borrow(), self.left.borrow());
        let mut unused: BTreeMap<String, Vec<&Path>> = BTreeMap::new();
        let mut moving: BTreeMap<String, Vec<&Path>> = BTreeMap::new();
        for prim in prims {
            let path = prim.path();
            let asked = asked.get(path);
            let is_asked = |name: &str| asked.is_some_and(|asked| asked.contains(name));
            // A material that nothing solid is made of says nothing about what is there.
            if left.contains(path) || (!is_asked(names::MATERIAL) && prim.is_a("Material").map_err(failed)?) {
                continue;
            }
            let (attributes, relationships) = prim.authored_properties().map_err(failed)?;
            for attribute in attributes {
                let name = attribute.name();
                if !names::is_physics(name) {
                    continue;
                }
                if attribute.num_time_samples().map_err(failed)? > 1 {
                    moving.entry(name.to_owned()).or_default().push(path);
                } else if !is_asked(name) && attribute.get::<Value>().map_err(failed)?.is_some_and(|value| says_something(&value)) {
                    unused.entry(name.to_owned()).or_default().push(path);
                }
            }
            for relationship in relationships {
                let name = relationship.name();
                if names::is_physics(name) && !is_asked(name) && !relationship.targets().map_err(failed)?.is_empty() {
                    unused.entry(name.to_owned()).or_default().push(path);
                }
            }
        }
        let mut told = Vec::new();
        for (found, what) in [(unused, "has no effect here"), (moving, "changes over time, and that is not followed")] {
            for (name, paths) in found {
                let more = if paths.len() > 1 { format!(" and {} more", paths.len() - 1) } else { String::new() };
                told.push(format!("{}{more}: {name} {what}", paths[0]));
            }
        }
        Ok(told)
    }
}

/// Programs write out what they leave as it is. Nothing, no and without end are how USD says that.
fn says_something(value: &Value) -> bool {
    let is_set = |number: f64| number != 0.0 && !number.is_infinite();
    match value {
        Value::None => false,
        Value::Bool(value) => *value,
        Value::Int(value) => *value != 0,
        Value::Float(value) => is_set(f64::from(*value)),
        Value::Double(value) => is_set(*value),
        Value::Vec3f(value) => <[f32; 3]>::from(*value).into_iter().any(|value| is_set(f64::from(value))),
        Value::Vec3d(value) => <[f64; 3]>::from(*value).into_iter().any(is_set),
        Value::FloatVec(values) => !values.is_empty(),
        Value::DoubleVec(values) => !values.is_empty(),
        Value::IntVec(values) => !values.is_empty(),
        Value::Token(word) => !matches!(word.as_str(), "" | "none" | "auto"),
        _ => true,
    }
}

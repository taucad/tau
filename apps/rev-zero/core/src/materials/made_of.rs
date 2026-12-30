//! What a part says it is made of.

use std::sync::Arc;

use super::Material;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct MadeOf {
    /// The row of the table. `None` for a material that only the project knows.
    pub id: Option<&'static str>,
    /// As a person reads it. `None` when nobody named it.
    pub name: Option<Arc<str>>,
    /// kg/m³. What the project states wins over the row.
    pub density: f64,
}

impl From<&'static Material> for MadeOf {
    fn from(row: &'static Material) -> Self {
        Self { id: Some(row.id), name: Some(row.name.into()), density: row.density }
    }
}

impl MadeOf {
    /// `None` when neither says what it weighs.
    pub fn new(row: Option<&'static Material>, name: Option<&str>, stated: Option<f64>) -> Option<Self> {
        let stated = stated.filter(|density| *density > 0.0 && density.is_finite());
        Some(Self {
            id: row.map(|row| row.id),
            name: row.map(|row| row.name).or(name).map(Arc::from),
            density: stated.or(row.map(|row| row.density))?,
        })
    }
}

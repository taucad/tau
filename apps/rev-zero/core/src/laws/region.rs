//! Which points of space a thing has. Nothing here decides: `specs/physics/Everyday.lean` says which points each form has
//! (`Enc.has`), and that the everyday shapes are these.

/// How a region is stored. Three ways: it is 0 along X, 1 along Y and 2 along Z.
#[derive(Clone, Debug, PartialEq)]
pub enum Region {
    /// The origin.
    Point,
    /// The cells of a stored complex: lines, triangles or tetrahedra, which `dim` says.
    Cells { dim: u8, store: u32 },
    /// What a stored closed surface has inside it.
    Bounded(u32),
    /// Another, moved to and fro along one way by up to `half`.
    Stretch { way: u8, half: f64, of: Box<Region> },
    /// All within a distance of another. A flat one goes only along X and Y.
    Round { flat: bool, radius: f64, of: Box<Region> },
    /// Another, so many times as large along each way.
    Image { by: [f64; 3], of: Box<Region> },
    /// Everything with a Z that is not above nought.
    Half,
}

impl Region {
    pub fn stretch(self, way: u8, half: f64) -> Self {
        Self::Stretch { way, half, of: Box::new(self) }
    }

    pub fn round(self, flat: bool, radius: f64) -> Self {
        Self::Round { flat, radius, of: Box::new(self) }
    }

    pub fn image(self, by: [f64; 3]) -> Self {
        Self::Image { by, of: Box::new(self) }
    }
}

/// Triangles in metres.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Surface {
    pub points: Vec<[f64; 3]>,
    pub triangles: Vec<[u32; 3]>,
}

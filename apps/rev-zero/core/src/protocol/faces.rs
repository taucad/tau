//! How far the triangles of a whole model are from its exact faces, put together from what is known of each triangle.
//! `faces/near.rs` checks one triangle, as `specs/geometry/Faces.lean` proves it.

/// What was found for one triangle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FaceMet {
    /// Shown to be within so many ticks of its face.
    Within(u32),
    /// Its face is free-form, and no check knows those yet.
    FreeForm,
    /// Nothing was found that shows it, or it is on no face.
    Open,
}

/// All that has been met so far.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FacesMet {
    most: u32,
    is_free: bool,
    is_open: bool,
}

/// How far the triangles are from the exact faces.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FaceStray {
    /// No point of any triangle is further than so many ticks from its face.
    Within(u32),
    /// Not known, because the model has free-form faces.
    FreeForm,
    /// Not known.
    Open,
}

impl FaceMet {
    /// What is known of a side of a triangle that is met so many times this way and that way on its face. One that two triangles
    /// share lies within the face. Any other has to follow an edge of it.
    pub fn of_side(this: u32, back: u32, edge: Option<Self>) -> Self {
        match (this, back, edge) {
            (1, 1, _) => Self::Within(0),
            (1, 0, Some(edge)) => edge,
            _ => Self::Open,
        }
    }
}

impl FaceStray {
    /// On a face that turns by a radius of `tight`, a distance says where the face is only if it is small beside that. From
    /// further off the other side of a pipe might be meant.
    #[must_use]
    pub fn where_round(self, tight: Option<u32>) -> Self {
        match (self, tight) {
            (Self::Within(most), Some(tight)) if tight / 2 < most => Self::Open,
            _ => self,
        }
    }
}

impl FacesMet {
    #[must_use]
    pub fn meet(self, met: FaceMet) -> Self {
        match met {
            FaceMet::Within(ticks) => Self { most: self.most.max(ticks), ..self },
            FaceMet::FreeForm => Self { is_free: true, ..self },
            FaceMet::Open => Self { is_open: true, ..self },
        }
    }

    /// Of two halves of a model.
    #[must_use]
    pub fn and(self, other: Self) -> Self {
        Self { most: self.most.max(other.most), is_free: self.is_free || other.is_free, is_open: self.is_open || other.is_open }
    }

    /// What was not found is said before what cannot be known yet.
    pub fn answer(self) -> FaceStray {
        match self {
            Self { is_open: true, .. } => FaceStray::Open,
            Self { is_free: true, .. } => FaceStray::FreeForm,
            Self { most, .. } => FaceStray::Within(most),
        }
    }
}

//! What an agent's change does to the shapes that are there. It is built where nobody sees it before it may land, and lands
//! only when no thing in the scene is the worse for it.

/// How much of a thing there is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wholeness {
    /// It does not build.
    Fails,
    /// It builds, and nothing of it is solid. So does a thing that is not there.
    Nothing,
    Solid,
}

/// What becomes of a change, as far as one thing goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChangeFate {
    Lands,
    /// It takes a shape away that was there, or breaks what was whole.
    Worse,
    /// Whether it is worse depends on how the thing stands without it, and nobody has looked.
    Untested,
}

pub fn wholeness(fails: bool, is_solid: bool) -> Wholeness {
    if fails {
        Wholeness::Fails
    } else if is_solid {
        Wholeness::Solid
    } else {
        Wholeness::Nothing
    }
}

/// `before` is the thing as it is, `None` when nobody has looked, and `after` is the same with the change.
pub fn change_fate(before: Option<Wholeness>, after: Wholeness) -> ChangeFate {
    match (before, after) {
        (_, Wholeness::Solid) => ChangeFate::Lands,
        (None, _) => ChangeFate::Untested,
        (Some(Wholeness::Solid), _) | (Some(Wholeness::Nothing), Wholeness::Fails) => ChangeFate::Worse,
        (Some(_), _) => ChangeFate::Lands,
    }
}

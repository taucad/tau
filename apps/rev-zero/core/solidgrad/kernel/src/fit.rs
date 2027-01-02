// Changed for Rev0, as README.md beside `src` says.
//! How closely the parts of a solid have to fit together.
//!
//! Everything is compared to the size of the solid. Exact parts fit to about
//! `FINEST`. Drawings from other programs are rounded, so a line that should end on
//! an arc can miss it by a little, and two faces that should be one can lie side by
//! side. Such parts need a looser fit, up to `LOOSEST`. Below it, two things are
//! taken to be the same.
//!
//! The fit in force belongs to the operation that runs. Without being asked, nothing
//! fits looser than `FINEST`, and what would need it is refused. `with_fit` allows
//! more. What is only a little further apart than the fit is refused as well, since
//! it may have been meant to touch. `with_fit` can take that as drawn. Every solid records the fit it was made with, and later operations on it
//! start from there.

use crate::solid::Solid;
use std::cell::Cell;

pub(crate) const FINEST: f64 = 1e-9;
pub(crate) const LOOSEST: f64 = 5e-6;

/// The fit in force and the loosest one allowed.
#[derive(Clone, Copy)]
struct Fit {
    now: f64,
    limit: f64,
    /// Whether what is just further apart than the fit counts as apart.
    apart: bool,
    /// Whether near misses were taken as drawn so far.
    missed: bool,
}

const STRICT: Fit = Fit {
    now: FINEST,
    limit: FINEST,
    apart: false,
    missed: false,
};

thread_local!(static FIT: Cell<Fit> = const { Cell::new(STRICT) });

/// The fit in force.
pub(crate) fn now() -> f64 {
    FIT.get().now
}

/// Whether near misses were taken as drawn so far, for a solid made here.
pub(crate) fn missed() -> bool {
    FIT.get().missed
}

/// The fit that `with_fit` tries at the moment, as a share of the size.
///
/// A sketch that `align` heals only this far stays closer to what was drawn. That can
/// help where a part made from fully healed sketches is refused.
pub fn fit_now() -> f64 {
    now()
}

/// How far apart things have to be to count as apart, as a share of the size.
pub(crate) fn clear() -> f64 {
    let Fit { now, apart, .. } = FIT.get();
    if apart {
        1.01 * now
    } else {
        (3.0 * now).max(1e-7_f64.min(100.0 * now))
    }
}

/// How far the cosine of the angle between two faces may be from one for them to count
/// as one face.
pub(crate) fn turned() -> f64 {
    (3e2 * now()).powi(2).max(1e-12)
}

/// Restores the fit from before when it goes.
pub(crate) struct Scope(Fit);

impl Drop for Scope {
    fn drop(&mut self) {
        FIT.set(self.0);
    }
}

/// Use a fit that is no finer than this until the scope ends.
pub(crate) fn at_least(fit: f64) -> Scope {
    let before = FIT.get();
    let now = before.now.max(fit).min(LOOSEST);
    FIT.set(Fit { now, ..before });
    Scope(before)
}

/// The fit in force, for another thread that works on the same operation.
#[derive(Clone, Copy)]
pub(crate) struct InForce(Fit);

pub(crate) fn in_force() -> InForce {
    InForce(FIT.get())
}

impl InForce {
    /// Use it on this thread until the scope ends.
    pub(crate) fn enter(self) -> Scope {
        Scope(FIT.replace(self.0))
    }
}

/// `at_least` as loose as these solids were made, to go on from them.
pub(crate) fn from(solids: &[&Solid]) -> Scope {
    let scope = at_least(solids.iter().fold(0.0, |f, s| s.fit.max(f)));
    let missed = missed() || solids.iter().any(|s| s.near_misses);
    FIT.set(Fit {
        missed,
        ..FIT.get()
    });
    scope
}

/// Take what is further apart than the fit as apart until the scope ends.
pub(crate) fn as_drawn() -> Scope {
    let before = FIT.get();
    FIT.set(Fit {
        apart: true,
        ..before
    });
    Scope(before)
}

/// `as_drawn`, if nobody asked for a looser fit that might explain a near miss, and
/// near misses are still refused.
pub(crate) fn settled() -> Option<Scope> {
    let Fit { limit, apart, .. } = FIT.get();
    (limit <= FINEST && !apart).then(|| {
        let scope = as_drawn();
        FIT.set(Fit {
            missed: true,
            ..FIT.get()
        });
        scope
    })
}

/// Loosen the fit within the current scope, if that is allowed.
pub(crate) fn loosen(fit: f64) -> bool {
    let before = FIT.get();
    let now = before.now.max(fit);
    let allowed = now <= before.limit.max(before.now);
    if allowed {
        FIT.set(Fit { now, ..before });
    }
    allowed
}

/// Whether parts may fit this loosely.
pub(crate) fn allows(fit: f64) -> bool {
    let Fit { now, limit, .. } = FIT.get();
    fit <= limit.max(now)
}

/// The fits to try, from the one in force to the loosest one allowed.
pub(crate) fn steps() -> impl Iterator<Item = f64> {
    let Fit { now, limit, .. } = FIT.get();
    let coarser = [1e-8, 1e-7, 1e-6, LOOSEST].into_iter();
    std::iter::once(now).chain(coarser.filter(move |s| *s > now && *s <= limit))
}

/// Run `make` where parts may fit as loosely as `limit`, as a share of the size of
/// each solid. At most 5e-6 is used.
///
/// An operation loosens the fit only where it fails otherwise. If a part still
/// fails because its steps disagree, `make` runs again with a looser fit for all of
/// them. After that, near misses are taken as drawn: what is further apart than the
/// fit counts as apart, however little. The error is that of the finest fit.
///
/// What is closer than the fit counts as the same, so values and derivatives are off
/// by about that much. `Solid::fit` tells what a part has used.
pub fn with_fit<T, E>(limit: f64, make: impl Fn() -> Result<T, E>) -> Result<T, E> {
    let _before = Scope(FIT.get());
    let limit = limit.clamp(now(), LOOSEST);
    let mut first = None;
    for apart in [false, true] {
        FIT.set(Fit {
            limit,
            apart: apart || FIT.get().apart,
            missed: apart || FIT.get().missed,
            ..FIT.get()
        });
        for step in steps() {
            let _at = at_least(step);
            match make() {
                Ok(made) => return Ok(made),
                Err(e) => first = first.or(Some(e)),
            }
        }
        if limit <= FINEST {
            break;
        }
    }
    Err(first.expect("there is always a step"))
}

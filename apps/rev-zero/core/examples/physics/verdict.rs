//! When an example passes. `core/proofs` includes this file.

/// Whether a value was measured, and lies no further from what is expected than its band. What is no number, or has no
/// end, is outside every band.
pub fn is_inside(found: f64, expected: f64, band: f64) -> bool {
    found.is_finite() && expected.is_finite() && band.is_finite() && (found - expected).abs() <= band
}

/// Whether the energy of a run came from somewhere: what is unpaid is within the band, and nothing that can only lose has
/// given out more than that.
pub fn is_paid(unpaid: f64, lost: f64, band: f64) -> bool {
    is_inside(unpaid, 0.0, band) && lost.is_finite() && lost >= -band
}

/// What has come of an example so far.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Tally {
    pub inside: bool,
    pub outside: bool,
    /// The run came to nothing: the file could not be read, the solver gave up, or something was not there to be measured.
    pub broke: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Event {
    Measured { is_inside: bool },
    Broke,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Passes,
    /// It is outside its band, and the list of examples says so and why. It is told each time and counts as failed, but does
    /// not stop the check.
    FailsAsListed,
    Fails,
}

impl Tally {
    pub fn after(self, event: Event) -> Self {
        match event {
            Event::Measured { is_inside: true } => Self { inside: true, ..self },
            Event::Measured { is_inside: false } => Self { outside: true, ..self },
            Event::Broke => Self { broke: true, ..self },
        }
    }

    /// `is_listed` says that the example is known to be outside its band. When it no longer is, the entry has to go, so that
    /// it cannot hide a later failure.
    pub fn verdict(self, is_listed: bool) -> Verdict {
        match self {
            Self { broke: true, .. } | Self { inside: false, outside: false, .. } => Verdict::Fails,
            Self { outside: true, .. } if is_listed => Verdict::FailsAsListed,
            Self { outside: false, .. } if !is_listed => Verdict::Passes,
            _ => Verdict::Fails,
        }
    }
}

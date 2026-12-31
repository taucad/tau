//! What a study of flow asks, and how much of the space round a part its picture shows.

/// Which way a stream goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlowWay {
    /// Round the part, from far away.
    Round,
    /// Into the part at one opening and out at another.
    Through,
    /// Shut in, and set whirling at the start.
    Within,
}

/// What can be measured of a flow.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlowMeasure {
    Drag,
    Lift,
    PressureLoss,
    Fastest,
    Left,
}

impl FlowWay {
    /// A stream goes through a part as soon as the study says where it can leave. What is shut in has no stream, and only turns.
    /// `None` when the study says both.
    pub fn of(openings: usize, streams: usize, spins: usize) -> Option<Self> {
        match (openings, streams, spins) {
            (0, _, 0) => Some(Self::Round),
            (_, _, 0) => Some(Self::Through),
            (0, 0, _) => Some(Self::Within),
            _ => None,
        }
    }

    /// Only what slows down needs a time after which it is looked at. A stream goes on evenly.
    pub fn is_over_time(self) -> bool {
        self == Self::Within
    }

    /// A stream through a part needs a place where it goes in. One from far away has none, and neither has what whirls as a whole.
    pub fn takes(self, is_placed: bool) -> bool {
        is_placed == (self == Self::Through)
    }

    /// The most telling first.
    pub const fn measures(self) -> &'static [FlowMeasure] {
        match self {
            Self::Round => &[FlowMeasure::Drag, FlowMeasure::Lift, FlowMeasure::Fastest],
            Self::Through => &[FlowMeasure::PressureLoss, FlowMeasure::Fastest],
            Self::Within => &[FlowMeasure::Left, FlowMeasure::Fastest],
        }
    }
}

impl FlowMeasure {
    /// As a study writes it.
    pub const fn word(self) -> &'static str {
        match self {
            Self::Drag => "drag",
            Self::Lift => "lift",
            Self::PressureLoss => "pressure_loss",
            Self::Fastest => "fastest",
            Self::Left => "left",
        }
    }
}

/// Which of so many cubes along an axis a picture shows: those from `first` to `last`, where the part is, and some before
/// and behind it. The first one, and how many.
pub fn flow_seen(cells: usize, [first, last]: [usize; 2], [before, behind]: [usize; 2]) -> [usize; 2] {
    let from = first.saturating_sub(before).min(cells);
    let to = last.saturating_add(1).saturating_add(behind).min(cells);
    [from, to.saturating_sub(from)]
}

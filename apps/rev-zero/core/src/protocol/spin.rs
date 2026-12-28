//! Which model on a page of pictures turns, and when.
//!
//! One surface draws one model. Every other tile is a still picture, and so is that one once it has turned back.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SpinStage {
    /// Nothing is drawn.
    Still,
    /// It turns, because it is touched.
    Turning,
    /// It goes back to the side that its still picture shows.
    Returning,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Spin {
    pub stage: SpinStage,
    /// The tile that the surface stands for, or stood for last.
    pub shown: u32,
    /// The tile that is touched while the surface does not turn it: its model is being read.
    pub wanted: Option<u32>,
    /// That model is read, and waits for the one before it to turn back.
    pub is_ready: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SpinEvent {
    Touched { tile: u32 },
    LetGo { tile: u32 },
    /// Its model has been read.
    Ready { tile: u32 },
    /// The surface shows the side of the still picture again.
    Returned,
    /// It is out of sight, or cannot be drawn.
    Gone { tile: u32 },
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn spin_initial() -> Spin {
    Spin { stage: SpinStage::Still, shown: 0, wanted: None, is_ready: false }
}

/// The model of `wanted` is to be read whenever that becomes another tile, and no other is.
#[cfg_attr(not(kani), uniffi::export)]
pub fn spin_step(spin: Spin, event: SpinEvent) -> Spin {
    let is_shown = |tile| spin.stage != SpinStage::Still && spin.shown == tile;
    let nobody = Spin { wanted: None, is_ready: false, ..spin };
    match event {
        SpinEvent::Touched { tile } if is_shown(tile) => Spin { stage: SpinStage::Turning, ..nobody },
        SpinEvent::Touched { tile } if spin.wanted == Some(tile) => spin,
        SpinEvent::Touched { tile } => Spin { wanted: Some(tile), is_ready: false, ..turn_back(spin) },
        SpinEvent::LetGo { tile } if spin.wanted == Some(tile) => nobody,
        SpinEvent::LetGo { tile } if is_shown(tile) => turn_back(spin),
        SpinEvent::Ready { tile } if spin.wanted == Some(tile) => {
            let ready = Spin { is_ready: true, ..spin };
            if spin.stage == SpinStage::Still { next(ready) } else { ready }
        }
        SpinEvent::Returned if spin.stage == SpinStage::Returning => next(spin),
        SpinEvent::Gone { tile } if is_shown(tile) => next(spin),
        SpinEvent::Gone { tile } if spin.wanted == Some(tile) => nobody,
        SpinEvent::LetGo { .. } | SpinEvent::Ready { .. } | SpinEvent::Returned | SpinEvent::Gone { .. } => spin,
    }
}

fn turn_back(spin: Spin) -> Spin {
    if spin.stage == SpinStage::Turning { Spin { stage: SpinStage::Returning, ..spin } } else { spin }
}

/// The surface is free.
fn next(spin: Spin) -> Spin {
    match spin.wanted {
        Some(tile) if spin.is_ready => Spin { stage: SpinStage::Turning, shown: tile, wanted: None, is_ready: false },
        _ => Spin { stage: SpinStage::Still, ..spin },
    }
}

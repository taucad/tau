//! What a mouse or a trackpad does to the view of a model. A finger has its own gestures; a pointer has buttons, a wheel
//! and keys held beside it, and every CAD program a person knows uses them in the same few ways.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum PointerButton {
    Main,
    /// The right one, or a click with two fingers.
    Second,
    /// The wheel, pressed.
    Middle,
}

/// Keys held beside it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct PointerKeys {
    pub shift: bool,
    /// ⌘, or Ctrl where there is no ⌘.
    pub command: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PointerAct {
    /// Turn the view round the model.
    Orbit,
    /// Move the view across.
    Pan,
    /// Come nearer or go back.
    Zoom,
}

/// A drag. Whether the main button took hold of a part instead is the rule of every finger (`touch.rs`).
#[cfg_attr(not(kani), uniffi::export)]
pub fn pointer_drag(button: PointerButton, keys: PointerKeys) -> PointerAct {
    match button {
        PointerButton::Main if keys.shift => PointerAct::Pan,
        PointerButton::Main if keys.command => PointerAct::Zoom,
        PointerButton::Main => PointerAct::Orbit,
        PointerButton::Second | PointerButton::Middle => PointerAct::Pan,
    }
}

/// Whether a press takes the way of a finger (`touch.rs`), which may take hold of a part. With a key or another button it
/// only looks round.
#[cfg_attr(not(kani), uniffi::export)]
pub fn pointer_touches(button: PointerButton, keys: PointerKeys) -> bool {
    button == PointerButton::Main && !keys.shift && !keys.command
}

/// A scroll. `is_smooth` tells the fingers on a trackpad from a wheel with steps.
#[cfg_attr(not(kani), uniffi::export)]
pub fn pointer_scroll(is_smooth: bool, keys: PointerKeys) -> PointerAct {
    match (is_smooth, keys.command, keys.shift) {
        (_, true, _) => PointerAct::Zoom,
        (true, _, true) => PointerAct::Orbit,
        (true, _, _) => PointerAct::Pan,
        (false, _, true) => PointerAct::Pan,
        (false, _, _) => PointerAct::Zoom,
    }
}

/// How much nearer one scroll brings the view: `distance` in points for a trackpad and in steps for a wheel, as a factor.
/// Never so much at once that the model is lost.
#[cfg_attr(not(kani), uniffi::export)]
pub fn pointer_zoom(distance: f32, is_smooth: bool) -> f32 {
    if !distance.is_finite() {
        return 1.0;
    }
    let share = (distance * if is_smooth { 0.01 } else { 0.1 }).clamp(-0.5, 0.5);
    if share >= 0.0 { 1.0 + share } else { 1.0 / (1.0 - share) }
}

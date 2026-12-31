use crate::protocol::*;

const PLAIN: PointerKeys = PointerKeys { shift: false, command: false };

/// Each way to look round has a door on a trackpad with nothing but a drag, a scroll and one key, and on a mouse too.
#[kani::proof]
fn every_way_to_look_is_within_reach() {
    let command = PointerKeys { command: true, ..PLAIN };
    assert!(pointer_drag(PointerButton::Main, PLAIN) == PointerAct::Orbit);
    for is_smooth in [true, false] {
        assert!(pointer_scroll(is_smooth, command) == PointerAct::Zoom);
    }
    assert!(pointer_scroll(true, PLAIN) == PointerAct::Pan);
    assert!(pointer_scroll(false, PLAIN) == PointerAct::Zoom);
    assert!(pointer_drag(PointerButton::Middle, PLAIN) == PointerAct::Pan);
}

/// Only the main button without a key can take hold of a part, by the rule of a finger, and where it does not it turns the
/// view as a finger does. Looking round in any other way never changes the model.
#[kani::proof]
fn looking_never_changes_the_model() {
    let (button, keys): (PointerButton, PointerKeys) = (kani::any(), kani::any());
    assert!(pointer_touches(button, keys) == (button == PointerButton::Main && keys == PLAIN));
    assert!(pointer_touches(button, keys) == (pointer_drag(button, keys) == PointerAct::Orbit));
}

/// One scroll at most halves or grows the view by half, whatever a mouse reports, and up is always nearer.
#[kani::proof]
fn a_scroll_never_loses_the_model() {
    let (distance, is_smooth): (f32, bool) = (kani::any(), kani::any());
    let by = pointer_zoom(distance, is_smooth);
    assert!((0.5..=1.5).contains(&by));
    if distance.is_finite() {
        assert!(if distance >= 0.0 { by >= 1.0 } else { by <= 1.0 });
    }
}

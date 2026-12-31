//! In what steps a part grows on the printer, and what is there by then. `core/proofs/src/printed_proofs.rs` proves them.

/// How high the part is after the next step: some layers more, but it stops where it comes off the bed, and at its top.
pub fn next_height(now: u32, at_once: u32, lets_go: u32, top: u32) -> u32 {
    let next = now.saturating_add(at_once).min(top);
    if now < lets_go { next.min(lets_go) } else { next }
}

/// Whether what begins at a height is there when the print is that high. It is the rule for every part that begins later
/// (`is_here` in `core/src/laws/rules.rs`).
pub fn is_laid(begins: u32, height: u32) -> bool {
    begins <= height
}

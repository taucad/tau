//! Which kernel builds a model of exact shapes.

use crate::protocol::maker::*;

const LETTERS: usize = 24;

fn any_maker() -> Maker {
    if kani::any() { Maker::Replicad } else { Maker::SolidGrad }
}

/// The line that is written before a model names its kernel, whatever the model says after it.
#[kani::proof]
#[kani::unwind(26)]
fn a_model_is_built_by_the_kernel_it_was_given() {
    let maker = any_maker();
    let first = line(maker).as_bytes();
    let rest: [u8; 4] = kani::any();
    let mut text = [0; LETTERS + 4];
    text[..first.len()].copy_from_slice(first);
    text[first.len()..first.len() + 4].copy_from_slice(&rest);
    assert!(named(&text[..first.len() + 4]) == Ok(maker));
}

/// A model that names no kernel is Replicad's, so models from before are built as they were. And one is refused only when
/// it names something else.
#[kani::proof]
#[kani::unwind(26)]
fn a_model_without_a_name_is_replicads() {
    let text: [u8; LETTERS] = kani::any();
    let text = &text[..kani::any_where(|length| *length <= LETTERS)];
    let kernel = named(text);
    assert!(is_named(text) || kernel == Ok(Maker::Replicad));
    if kernel == Ok(Maker::SolidGrad) {
        assert!(text.starts_with(b"// @kernel solidgrad"));
    }
}

/// The settings decide for a new model only: one that is written again keeps its kernel, whatever they say now.
#[kani::proof]
#[kani::unwind(26)]
fn the_settings_never_change_a_model() {
    let usual = any_maker();
    assert!(unnamed(None, usual) == usual);
    let had = any_maker();
    assert!(unnamed(Some(line(had).as_bytes()), usual) == had);
}

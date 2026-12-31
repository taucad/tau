//! Which kernel builds a model of exact shapes.
//!
//! The first line of the model says it: `// @kernel solidgrad`. Without such a line Replicad builds it, whatever the settings
//! say, so that a model is the same on every device and after every change of a setting. The setting only decides which
//! line a new model gets.

/// A kernel for exact shapes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Maker {
    Replicad,
    SolidGrad,
}

const MARK: &[u8] = b"// @kernel ";

/// The line that a new model begins with. Replicad needs none.
#[must_use]
pub const fn line(maker: Maker) -> &'static str {
    match maker {
        Maker::Replicad => "",
        Maker::SolidGrad => "// @kernel solidgrad\n",
    }
}

/// Whether a model's text says which kernel builds it.
#[must_use]
pub fn is_named(text: &[u8]) -> bool {
    starts(text, MARK)
}

/// The kernel of a text that names none: the one of the model that it replaces, or else what the settings say. `before` is
/// that model's text.
#[must_use]
pub fn unnamed(before: Option<&[u8]>, usual: Maker) -> Maker {
    match before.map(named) {
        Some(Ok(maker)) => maker,
        None | Some(Err(())) => usual,
    }
}

/// The kernel that builds a model. An error if its text names one that there is not.
pub fn named(text: &[u8]) -> Result<Maker, ()> {
    if !starts(text, MARK) {
        return Ok(Maker::Replicad);
    }
    let word = &text[MARK.len()..];
    if is_word(word, b"solidgrad") {
        Ok(Maker::SolidGrad)
    } else if is_word(word, b"replicad") {
        Ok(Maker::Replicad)
    } else {
        Err(())
    }
}

/// A text for a model of exact shapes, as it is kept: with the line that names its kernel, where it needs one.
#[cfg(not(kani))]
#[uniffi::export]
#[must_use]
pub fn exact_text(text: String, before: Option<String>, usual: Maker) -> String {
    if is_named(text.as_bytes()) {
        return text;
    }
    line(unnamed(before.as_deref().map(str::as_bytes), usual)).to_owned() + &text
}

/// The kernel that builds the model with this text, if there is such a kernel.
#[cfg(not(kani))]
#[uniffi::export]
#[must_use]
pub fn maker_of(text: &str) -> Option<Maker> {
    named(text.as_bytes()).ok()
}

/// Whether the text says it itself.
#[cfg(not(kani))]
#[uniffi::export]
#[must_use]
pub fn names_maker(text: &str) -> bool {
    is_named(text.as_bytes())
}

fn starts(text: &[u8], with: &[u8]) -> bool {
    if text.len() < with.len() {
        return false;
    }
    let mut at = 0;
    while at < with.len() {
        if text[at] != with[at] {
            return false;
        }
        at += 1;
    }
    true
}

/// `word`, and then the end of the line.
fn is_word(text: &[u8], word: &[u8]) -> bool {
    starts(text, word) && matches!(text.get(word.len()), None | Some(b'\n' | b'\r' | b' '))
}

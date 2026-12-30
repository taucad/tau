//! What a person reads of why a step did not work.

/// The most of a reason that is shown, in bytes.
const MOST: usize = 280;

/// The first line with something in it, from and to, without the spaces round it. `most` is where it is cut at the latest,
/// between two letters. Nothing of it is empty unless all of the text is.
pub fn first_line(text: &[u8], most: usize) -> (usize, usize) {
    let mut from = 0;
    while from < text.len() && is_space(text[from]) {
        from += 1;
    }
    let mut to = from;
    let mut end = from;
    while to < text.len() && text[to] != b'\n' && text[to] != b'\r' {
        to += 1;
        if !is_space(text[to - 1]) {
            end = to;
        }
    }
    if end - from > most {
        end = from + most;
        // The later bytes of a letter begin with the bits 10.
        while end > from && text[end] & 0b1100_0000 == 0b1000_0000 {
            end -= 1;
        }
    }
    (from, end)
}

fn is_space(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\n' | b'\r')
}

/// Why a step did not work, for the person. There are always words, because a failure without a reason helps nobody.
#[cfg(not(kani))]
#[uniffi::export]
pub fn step_reason(text: String) -> String {
    let (from, to) = first_line(text.as_bytes(), MOST);
    match text.get(from..to) {
        Some("") | None => "It did not say why.".to_owned(),
        Some(line) if to < text.len() && to - from + 4 > MOST => format!("{line}…"),
        Some(line) => line.to_owned(),
    }
}

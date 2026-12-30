//! Which block of an answer begins a bubble of its own, and what is seen of an answer that is still being given.

/// What stands before an item of a list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ItemSign {
    Number,
    Dot,
    Ring,
    Square,
}

/// `dots` is how many lists without numbers it stands in, its own among them.
pub fn item_sign(is_numbered: bool, dots: usize) -> ItemSign {
    match dots {
        _ if is_numbered => ItemSign::Number,
        0 | 1 => ItemSign::Dot,
        2 => ItemSign::Ring,
        _ => ItemSign::Square,
    }
}

/// Whether a line of words is a heading, and so begins a bubble. `is_top`: it stands in no list and no quote. Most models
/// write a heading as a line of nothing but bold words.
pub fn begins_bubble(is_top: bool, is_heading: bool, is_bold_line: bool) -> bool {
    is_top && (is_heading || is_bold_line)
}

/// What is left of a bubble's blocks without the lines across at its edges, because the bubbles are apart already.
pub fn within_rules(is_rule: &[bool]) -> core::ops::Range<usize> {
    let start = is_rule.iter().position(|rule| !rule).unwrap_or(is_rule.len());
    let end = is_rule.iter().rposition(|rule| !rule).map_or(start, |last| last + 1);
    start..end
}

/// What to do with bold words or code at the end of an answer that is still being given, whose sign may have no partner yet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OpenSign {
    Leave,
    /// Nothing stands after it, so it would be seen.
    Drop,
    /// Words stand after it.
    Close,
}

/// `signs` is how many of one kind are in the line. `is_code`: the line belongs to code, where a sign is only a sign.
pub fn open_sign(signs: usize, is_last: bool, is_code: bool) -> OpenSign {
    match signs % 2 {
        1 if !is_code => {
            if is_last {
                OpenSign::Drop
            } else {
                OpenSign::Close
            }
        }
        _ => OpenSign::Leave,
    }
}

/// How long an address is that stands in words without a sign of its own. `letters` go up to the next space or `<`. A mark that
/// ends the sentence is no part of it, and neither is a bracket that was opened before it.
pub fn address_length(letters: &[u8]) -> usize {
    let mut end = letters.len();
    while end > 0 {
        let is_part = match letters[end - 1] {
            b'?' | b'!' | b'.' | b',' | b':' | b'*' | b'_' | b'~' | b'\'' | b'"' | b';' => false,
            b')' => {
                let count = |sign: u8| letters[..end].iter().filter(|letter| **letter == sign).count();
                count(b')') <= count(b'(')
            }
            _ => true,
        };
        if is_part {
            break;
        }
        end -= 1;
    }
    end
}

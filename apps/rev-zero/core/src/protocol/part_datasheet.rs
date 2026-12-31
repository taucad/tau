//! What a part takes, as its datasheet `part.usda` declares it, and what is wrong with what it is given.
//!
//! So far this has how a label becomes the name of a variant. The check of a part comes with the words that a datasheet
//! uses for its parameters (docs/decisions/warehouse.md).
#![allow(dead_code)] // Until the first rule that uses it.

/// What stands in a variant's name for a character of its label: `M2.5` is the variant `M2_5`, because OpenUSD takes no dot.
pub fn part_variant_letter(letter: char) -> char {
    if letter.is_ascii_alphanumeric() || matches!(letter, '_' | '-') { letter } else { '_' }
}

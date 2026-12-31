use crate::protocol::part_variant_letter;

/// OpenUSD takes every name that is made so, and a label that is such a name already stays as it is. For every character.
#[kani::proof]
fn a_variant_name_is_one_openusd_takes() {
    let letter: char = kani::any();
    let named = part_variant_letter(letter);
    assert!(matches!(named, 'a'..='z' | 'A'..='Z' | '0'..='9' | '_' | '-'));
    assert!(part_variant_letter(named) == named);
    if matches!(letter, 'a'..='z' | 'A'..='Z' | '0'..='9' | '-') {
        assert!(named == letter);
    } else {
        assert!(named == '_');
    }
}

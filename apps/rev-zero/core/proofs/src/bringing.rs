use crate::protocol::*;

/// Nothing is written under somebody's hand, into a project that was closed, or beside a save. What is neither saved nor
/// kept by the store holds it up as well.
#[kani::proof]
fn nothing_comes_in_over_what_is_being_done() {
    let (now, keeps_unsaved): (BringFacts, bool) = kani::any();
    if may_bring(now, keeps_unsaved) {
        assert!(!now.is_closed && !now.is_busy && now.saves == 0);
        assert!(now.is_saved || keeps_unsaved);
    }
    // It does come in once nothing is in the way.
    assert!(may_bring(BringFacts { is_closed: false, is_busy: false, saves: 0, is_saved: true }, keeps_unsaved));
}

/// No address is ever the name on a version, whichever way it is written. For names of up to six letters; each more repeats
/// the same step.
#[kani::proof]
#[kani::unwind(8)]
fn an_address_is_never_shown() {
    let (name, address): ([u8; 6], [u8; 6]) = kani::any();
    let (length, other): (usize, usize) = kani::any();
    kani::assume(length <= 6 && other <= 6);
    let (name, address) = (&name[..length], &address[..other]);
    if is_name_to_show(name, address) {
        assert!(!name.is_empty() && name != address);
        for letter in name {
            assert!(*letter != b'@');
        }
    }
}

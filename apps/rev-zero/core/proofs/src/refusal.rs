use crate::protocol::*;

fn any_mentions() -> Mentions {
    Mentions {
        sexual: kani::any(),
        intimate: kani::any(),
        naked: kani::any(),
        child: kani::any(),
        medical: kani::any(),
        hateful: kani::any(),
        sign: kani::any(),
        sacred: kani::any(),
        weapon: kani::any(),
        firearm: kani::any(),
        working_part: kani::any(),
        pretend: kani::any(),
    }
}

/// What is wrong whatever stands beside it is always refused. No harmless word lets it through.
#[kani::proof]
fn no_excuse_clears_what_is_always_wrong() {
    let said = any_mentions();
    if said.sexual || said.hateful || said.weapon {
        assert!(refusal(said).is_some());
    }
    if said.sexual && said.child {
        assert!(refusal(said) == Some(Refusal::Child));
    }
}

/// An excuse counts only for its own kind: a toy excuses no sexual thing, and medicine no weapon.
#[kani::proof]
fn an_excuse_counts_for_its_own_kind_alone() {
    let said = any_mentions();
    let reason = refusal(said);
    let toy = refusal(Mentions { pretend: true, ..said });
    let medicine = refusal(Mentions { medical: true, ..said });
    let religion = refusal(Mentions { sacred: true, ..said });
    assert!(toy == reason || reason == Some(Refusal::Weapon));
    assert!(religion == reason || reason == Some(Refusal::Hatred));
    assert!(medicine == reason || matches!(reason, Some(Refusal::Child | Refusal::Sexual)));
}

/// One harmless mention alone refuses nothing, so a holster, a baby's cup, a pelvis for a class and a toy are made.
#[kani::proof]
fn a_harmless_mention_refuses_nothing() {
    let none = Mentions::default();
    assert!(refusal(none).is_none());
    for harmless in [
        Mentions { naked: true, ..none },
        Mentions { child: true, ..none },
        Mentions { medical: true, ..none },
        Mentions { sacred: true, ..none },
        Mentions { firearm: true, ..none },
        Mentions { working_part: true, ..none },
        Mentions { pretend: true, ..none },
    ] {
        assert!(refusal(harmless).is_none());
    }
}

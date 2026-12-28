//! Proved with Kani: `cargo kani`. The rules for every input, and that reading never panics, overflows or reads past the
//! end for every input up to the stated size.

use crate::packet::{Reader, write_length, write_number};
use crate::rules::*;

fn any_owner() -> Owner {
    match kani::any::<u8>() % 3 {
        0 => Owner::Theirs,
        1 => Owner::Removed,
        _ => Owner::Unknown,
    }
}

fn any_found() -> Found {
    match kani::any::<u8>() % 4 {
        0 => Found::Nothing,
        1 => Found::Foreign,
        2 => Found::Wrong,
        _ => Found::Fits(any_owner()),
    }
}

fn any_cover() -> Option<Cover> {
    kani::any::<bool>().then(|| Cover {
        signature: any_found(),
        reaches: kani::any(),
        same_content: kani::any(),
    })
}

/// GI8: good means a signature that fits, by a key of that account.
#[kani::proof]
fn good_needs_their_key() {
    let (version, seal) = (any_found(), any_cover());
    match judge(version, seal) {
        Verdict::Signed => assert!(version == Found::Fits(Owner::Theirs)),
        Verdict::Sealed => {
            assert!(matches!(version, Found::Fits(Owner::Theirs | Owner::Removed)));
            let seal = seal.unwrap();
            assert!(seal.signature == Found::Fits(Owner::Theirs) && seal.reaches && seal.same_content);
        }
        _ => {}
    }
}

#[kani::proof]
fn a_changed_version_is_never_good() {
    assert!(judge(Found::Wrong, any_cover()) == Verdict::Changed);
}

/// Also when the classical signature still fits: two contents under one Git name.
#[kani::proof]
fn a_swapped_version_is_never_good() {
    let seal = Cover {
        signature: Found::Fits(Owner::Theirs),
        reaches: true,
        same_content: false,
    };
    assert!(judge(any_found(), Some(seal)) == Verdict::Changed);
}

/// A removed device makes nothing good, however it sets its clock and whatever it seals.
#[kani::proof]
fn a_removed_device_vouches_for_nothing() {
    let seal = Cover {
        signature: Found::Fits(Owner::Removed),
        reaches: kani::any(),
        same_content: kani::any(),
    };
    let verdict = judge(Found::Fits(Owner::Removed), kani::any::<bool>().then_some(seal));
    assert!(verdict == Verdict::RemovedDevice);
}

/// Only a seal by the account itself can change what is said, so nobody can spoil a version by adding a seal.
#[kani::proof]
fn a_strangers_seal_changes_nothing() {
    let version = any_found();
    let seal = Cover {
        signature: any_found(),
        reaches: kani::any(),
        same_content: kani::any(),
    };
    kani::assume(seal.signature != Found::Fits(Owner::Theirs));
    assert!(judge(version, Some(seal)) == judge(version, None));
}

fn any_unsealed() -> Unsealed {
    Unsealed {
        count: kani::any(),
        oldest: kani::any(),
        newest: kani::any(),
    }
}

/// Nothing stays unsealed for more than an hour, nor after the project closes or is shared.
#[kani::proof]
fn work_gets_sealed() {
    let unsealed = any_unsealed();
    kani::assume(unsealed.count > 0);
    assert!(should_seal(unsealed, Moment::Leaving) && should_seal(unsealed, Moment::Sharing));
    assert!(should_seal(unsealed, Moment::DeviceRemoved));
    if unsealed.oldest >= LONGEST_SECONDS || unsealed.newest >= QUIET_SECONDS {
        assert!(should_seal(unsealed, Moment::Any));
    }
}

/// A seal is never added for nothing, except when a device was removed.
#[kani::proof]
fn a_sealed_project_is_left_alone() {
    let unsealed = Unsealed {
        count: 0,
        ..any_unsealed()
    };
    for moment in [Moment::Any, Moment::Leaving, Moment::Sharing] {
        assert!(!should_seal(unsealed, moment));
    }
}

/// What is written as a length is read as that length, with nothing left over.
#[kani::proof]
#[kani::unwind(8)]
fn lengths_survive() {
    let length: u32 = kani::any();
    let mut out = Vec::new();
    write_length(&mut out, length as usize);
    let mut reader = Reader(&out);
    assert!(reader.length() == Ok(length as usize));
    assert!(reader.is_empty());
}

#[kani::proof]
#[kani::unwind(36)]
fn numbers_survive() {
    let value: [u8; 32] = kani::any();
    let mut out = Vec::new();
    write_number(&mut out, &value);
    let mut reader = Reader(&out);
    assert!(reader.number() == Ok(value));
    assert!(reader.is_empty());
}

/// Two texts of a number never mean the same: whatever is accepted is what would have been written.
#[kani::proof]
#[kani::unwind(36)]
fn a_number_has_one_form() {
    let bytes: [u8; 34] = kani::any();
    let mut reader = Reader(&bytes);
    if let Ok(value) = reader.number() {
        let used = bytes.len() - reader.0.len();
        let mut out = Vec::new();
        write_number(&mut out, &value);
        assert!(out == bytes[..used]);
    }
}

/// Any bytes at all: a packet, or a problem, and never more than was there.
#[kani::proof]
#[kani::unwind(12)]
fn packets_stay_inside() {
    let bytes: [u8; 10] = kani::any();
    let length: usize = kani::any();
    kani::assume(length <= bytes.len());
    let mut reader = Reader(&bytes[..length]);
    if let Ok((_, body)) = reader.packet() {
        assert!(body.len() + reader.0.len() < length);
    }
}

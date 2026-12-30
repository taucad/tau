//! Whether two kernels made the same thing.

use crate::protocol::agree::*;

fn any_agreement() -> Agreement {
    match kani::any::<u8>() % 3 {
        0 => Agreement::Same,
        1 => Agreement::Different,
        _ => Agreement::NotKnown,
    }
}

/// It does not matter which kernel is asked first, a volume agrees with itself, and "the same" means no more than one part
/// in `FINE` apart.
#[kani::proof]
fn volumes_agree_only_when_they_are_close() {
    let (first, second) = (kani::any::<Option<u64>>(), kani::any::<Option<u64>>());
    let found = compare(first, second);
    assert!(found == compare(second, first));
    assert!(first.is_none() || compare(first, first) == Agreement::Same);
    match (first, second) {
        (Some(first), Some(second)) => {
            let apart = u128::from(first.max(second) - first.min(second));
            let is_close = apart * FINE <= u128::from(first.max(second));
            assert!(found == if is_close { Agreement::Same } else { Agreement::Different });
        }
        _ => assert!(found == Agreement::NotKnown),
    }
}

/// A volume that no thing can have is never taken for one, whatever the kernel hands over.
#[kani::proof]
fn what_is_no_volume_agrees_with_nothing() {
    let volume: f64 = kani::any();
    let is_real = volume.is_finite() && volume > 0.0 && volume <= 1e12;
    match steps(volume) {
        None => assert!(!is_real || volume < 2e-6),
        Some(steps) => assert!(is_real && steps > 0 && steps <= 1_000_000_000_000_000_000),
    }
}

/// A model is the same only when every part is, and it differs exactly when some part does.
#[kani::proof]
#[kani::unwind(6)]
fn one_part_that_differs_is_enough() {
    let parts: [Agreement; 5] = core::array::from_fn(|_| any_agreement());
    let parts = &parts[..kani::any_where(|count| *count <= 5)];
    let whole = together(parts);
    let has = |wanted| parts.iter().any(|part| *part == wanted);
    assert!((whole == Agreement::Different) == has(Agreement::Different));
    assert!((whole == Agreement::Same) == (!parts.is_empty() && !has(Agreement::Different) && !has(Agreement::NotKnown)));
}

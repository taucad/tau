//! Proofs of `../notice.rs` (LC-I13, LC-I21). Every value and every run of bytes of the fixed length is covered.
//!
//! That no field can hold a text is said by the types, and here in numbers: a value is as small as its bytes, each value
//! has one form in bytes, and the first byte of a notification and both bytes of an offer come from closed lists. What is
//! left free is 6 bytes of numbers in a notification, and nothing in an offer.

use crate::notice::{NOTICE, Notice, OFFER, Offer, Readiness};

fn check_notice(read: fn(&[u8; NOTICE]) -> Option<Notice>) {
    let notice: Notice = kani::any();
    assert!(read(&notice.write()) == Some(notice));

    let bytes: [u8; NOTICE] = kani::any();
    let result = read(&bytes);
    if let Some(notice) = result {
        assert!(notice.write() == bytes);
    }
    assert!(result.is_some() == (1..=5).contains(&bytes[0]));
    kani::cover!(result.is_some(), "a notification");
    kani::cover!(result.is_none(), "a refusal");
}

#[kani::proof]
#[kani::unwind(9)]
fn a_notification_is_a_kind_and_numbers() {
    // Seven bytes of meaning, and one that only fills.
    assert!(size_of::<Notice>() == NOTICE + 1);
    check_notice(Notice::read);
}

/// An unknown kind is shown as the first one, so that the byte can carry something.
#[kani::proof]
#[kani::unwind(9)]
#[kani::should_panic]
fn a_mistake_an_unknown_notification_is_taken() {
    check_notice(|bytes| {
        let mut bytes = *bytes;
        bytes[0] = if (1..=5).contains(&bytes[0]) { bytes[0] } else { 1 };
        Notice::read(&bytes)
    });
}

fn check_offer(read: fn(&[u8; OFFER]) -> Option<Offer>) {
    let offer: Offer = kani::any();
    assert!(read(&offer.write()) == Some(offer));

    let bytes: [u8; OFFER] = kani::any();
    let result = read(&bytes);
    if let Some(offer) = result {
        assert!(offer.write() == bytes);
        assert!((offer.readiness == Readiness::Ready) == (bytes[1] == 0));
    }
    assert!(result.is_some() == ((1..=6).contains(&bytes[0]) && bytes[1] <= 8));
    kani::cover!(
        matches!(result, Some(offer) if offer.readiness == Readiness::Ready),
        "ready"
    );
    kani::cover!(
        matches!(result, Some(offer) if offer.readiness != Readiness::Ready),
        "not ready"
    );
    kani::cover!(result.is_none(), "a refusal");
}

#[kani::proof]
#[kani::unwind(4)]
fn an_offer_is_a_thing_and_a_reason() {
    assert!(size_of::<Offer>() == OFFER);
    check_offer(Offer::read);
}

/// An unknown reason is read as "ready".
#[kani::proof]
#[kani::unwind(4)]
#[kani::should_panic]
fn a_mistake_an_unknown_reason_is_ready() {
    check_offer(|bytes| match Offer::read(bytes) {
        None => Offer::read(&[bytes[0], 0]),
        offer => offer,
    });
}

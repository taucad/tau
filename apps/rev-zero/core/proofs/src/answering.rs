use crate::protocol::*;

/// Of any id, however it goes on after its first letters.
fn any_id(letters: &[u8; 14]) -> &[u8] {
    let length: usize = kani::any();
    kani::assume(length <= letters.len());
    &letters[..length]
}

/// Tau is asked for a model exactly when its id does not say that it is on the device.
#[kani::proof]
#[kani::unwind(16)]
fn answering_keeps_a_device_model_on_the_device() {
    let letters: [u8; 14] = kani::any();
    let id = any_id(&letters);
    let is_on_device = id.len() >= 7 && id[..7] == *b"device-";
    assert!((answerer(id) == Answerer::Tau) != is_on_device);
    assert!((answerer(id) == Answerer::Apple) == (id == b"device-apple"));
    kani::cover!(answerer(id) == Answerer::Apple);
    kani::cover!(answerer(id) == Answerer::Downloaded);
}

/// However often Tau says that a sign-in has ended, a request is sent twice at most. Nothing else sends it again.
#[kani::proof]
#[kani::unwind(5)]
fn answering_renews_once() {
    let mut sent = 0;
    for attempt in 0..4 {
        let status: u32 = kani::any();
        sent += 1;
        if !renews_sign_in(status, attempt) {
            break;
        }
        assert!(status == 401 || status == 4401);
    }
    assert!(sent <= 2);
    kani::cover!(sent == 2);
}

/// One that has ended is never used, and none that serves is worse than one that does not.
#[kani::proof]
fn an_ended_token_never_serves() {
    let (seconds, longer): (i64, i64) = (kani::any(), kani::any());
    assert!(!lease_serves(seconds) || seconds > 0);
    assert!(!lease_serves(seconds) || longer < seconds || lease_serves(longer));
}

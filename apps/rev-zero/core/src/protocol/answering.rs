//! Who answers for a model, and when an ended sign-in is renewed.
//!
//! The id of a model alone says where it runs. One on the device begins with `device-`, and what is said to it never leaves
//! the device: nothing but a model of Tau's has a way out.

/// Who is asked for an answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Answerer {
    /// The model that Apple builds into the device.
    Apple,
    /// A model that was downloaded to the device.
    Downloaded,
    /// Tau's gateway, over the network.
    Tau,
}

const DEVICE: &[u8] = b"device-";
const APPLE: &[u8] = b"device-apple";

pub fn answerer(id: &[u8]) -> Answerer {
    if id == APPLE {
        Answerer::Apple
    } else if id.starts_with(DEVICE) {
        Answerer::Downloaded
    } else {
        Answerer::Tau
    }
}

/// Whether a refused request is sent once more with a new token. The first may have ended early. A second refusal is an
/// answer. 4401 is what Tau closes a conversation by voice with.
#[cfg_attr(not(kani), uniffi::export)]
pub fn renews_sign_in(status: u32, attempt: u32) -> bool {
    attempt == 0 && matches!(status, 401 | 4401)
}

/// Whether a token that ends in `seconds` still serves. It has to outlast a long transfer, so one near its end does not.
#[cfg_attr(not(kani), uniffi::export)]
pub fn lease_serves(seconds: i64) -> bool {
    seconds > 300
}

//! When anything of the person's may go to an outside AI.
//!
//! They say so for each company by name, before the first request that goes to it, and can take it back (D173). A model on
//! the device sends nothing, so none of this holds for one.

/// What becomes of a request that would leave the device.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Going {
    Goes,
    /// Nothing is sent. The person is asked first.
    Asks,
    /// Nothing is sent, and there is no name to ask with.
    Unnamed,
}

/// `is_named`: it is known which company runs the model. `is_allowed`: the person allowed that company.
#[cfg_attr(not(kani), uniffi::export)]
pub fn request_goes(is_named: bool, is_allowed: bool) -> Going {
    match (is_named, is_allowed) {
        (false, _) => Going::Unnamed,
        (true, false) => Going::Asks,
        (true, true) => Going::Goes,
    }
}

/// Whether Auto, or an agent that names a model, may take this one. Auto passes over a company that was not allowed. While
/// none is (`allows_any`), it takes one all the same, and the request asks.
#[cfg_attr(not(kani), uniffi::export)]
pub fn auto_takes(is_on_device: bool, is_named: bool, is_allowed: bool, allows_any: bool) -> bool {
    is_on_device
        || match request_goes(is_named, is_allowed) {
            Going::Goes => true,
            Going::Asks => !allows_any,
            Going::Unnamed => false,
        }
}

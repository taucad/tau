//! Which model answers a request.

/// How much a request asks of the model that answers it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Demand {
    /// A question, a command, or one value to change.
    Quick,
    /// One ordinary object to make or reshape.
    Standard,
    /// Many parts, precision, or a fault that is hard to find.
    Demanding,
}

/// Turn likelihoods, in thousandths, into one answer. Too strong a model costs a little and too
/// weak a one costs the person their result, so `Quick` has to be nearly certain.
#[cfg_attr(not(kani), uniffi::export)]
pub fn demand(quick: u32, demanding: u32) -> Demand {
    if demanding >= 500 {
        Demand::Demanding
    } else if quick >= 700 {
        Demand::Quick
    } else {
        Demand::Standard
    }
}

/// A model that could answer. Their order is the order of preference.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ModelOffer {
    /// The heaviest work it is meant for.
    pub suits: Demand,
    /// It is on offer, not paused, and did not fail a moment ago.
    pub can_answer: bool,
}

/// The model to ask, as its place in the list: the first one meant for this work, else the
/// first of the next stronger kind, else of the next weaker. `None` only when none can answer.
pub fn pick_model(offers: &[ModelOffer], demand: Demand) -> Option<usize> {
    let order = match demand {
        Demand::Quick => [Demand::Quick, Demand::Standard, Demand::Demanding],
        Demand::Standard => [Demand::Standard, Demand::Demanding, Demand::Quick],
        Demand::Demanding => [Demand::Demanding, Demand::Standard, Demand::Quick],
    };
    order.iter().find_map(|kind| offers.iter().position(|offer| offer.can_answer && offer.suits == *kind))
}

#[cfg(not(kani))]
#[uniffi::export(name = "pick_model")]
fn pick_model_exported(offers: Vec<ModelOffer>, demand: Demand) -> Option<u32> {
    pick_model(&offers, demand).and_then(|place| u32::try_from(place).ok())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Route {
    Device,
    Tau,
    /// Nothing is sent, and the person is told why.
    Nowhere,
}

/// Where a request goes. `chosen`: the person picked a model on this device. `named`: Auto would
/// use one. `ready`: it can answer now.
///
/// A person who chose a model on the device was told that nothing leaves it, so a hosted model
/// never stands in for it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn route(chosen: bool, named: bool, ready: bool) -> Route {
    match (chosen, named, ready) {
        (true, _, true) | (false, true, true) => Route::Device,
        (true, _, false) => Route::Nowhere,
        (false, _, _) => Route::Tau,
    }
}

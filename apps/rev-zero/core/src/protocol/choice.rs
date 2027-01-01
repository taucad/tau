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

/// Whether Auto works on this with a team. One ordinary object is made fastest by one assistant with all the tools: somebody
/// else would have to be told of it first, and would report back.
#[cfg_attr(not(kani), uniffi::export)]
pub fn wants_team(demand: Demand) -> bool {
    demand == Demand::Demanding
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

/// What was chosen in one place, in a project or in the settings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum MadeChoice {
    Nothing,
    /// Auto, for this place alone.
    Auto,
    Model { is_on_device: bool },
}

/// Whose choice of a model holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum WhoseChoice {
    Project,
    Settings,
    Auto,
}

/// Which choice is the project's model (`usual` in `switching.rs`): the project's own, then the one in the settings, then
/// Auto. A model that the person chose holds whether or not it can answer now (D803, `app_may_pick`): nothing gives way
/// behind their back. Work on a model that cannot answer ends as failed, and the card asks them for another. Only a place
/// where nothing was chosen passes the choice on.
#[cfg_attr(not(kani), uniffi::export)]
pub fn whose_choice(project: MadeChoice, settings: MadeChoice) -> WhoseChoice {
    match (project, settings) {
        (MadeChoice::Model { .. }, _) => WhoseChoice::Project,
        (MadeChoice::Nothing, MadeChoice::Model { .. }) => WhoseChoice::Settings,
        (MadeChoice::Auto, _) | (MadeChoice::Nothing, _) => WhoseChoice::Auto,
    }
}

/// Whether an agent may have the model that another one named for it. `is_private`: the person chose a model on this device.
/// `is_allowed`: its company may get requests.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_be_named(is_private: bool, is_on_device: bool, is_allowed: bool, can_answer: bool) -> bool {
    !is_private && !is_on_device && is_allowed && can_answer
}

/// How hard a project asks its model to think.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SaidEffort {
    Nothing,
    /// As the work needs, whatever the settings say.
    Usual,
    Level { step: u8 },
}

/// How hard a model is to think, in steps above the least. The person comes first, then the kind of work, then what is
/// `usual`.
#[cfg_attr(not(kani), uniffi::export)]
pub fn wanted_effort(project: SaidEffort, settings: Option<u8>, route: Option<u8>, usual: u8) -> u8 {
    let picked = match project {
        SaidEffort::Level { step } => Some(step),
        SaidEffort::Usual => None,
        SaidEffort::Nothing => settings,
    };
    picked.or(route).unwrap_or(usual)
}

/// The most that a model takes and that is not above what is wanted, or else its least. While nobody knows what it takes,
/// it gets no more than the usual, which every model takes.
pub fn accepted_effort(wanted: u8, takes: &[u8], usual: u8) -> u8 {
    let below = takes.iter().copied().filter(|step| *step <= wanted).max();
    below.or_else(|| takes.iter().copied().min()).unwrap_or(wanted.min(usual))
}

#[cfg(not(kani))]
#[uniffi::export(name = "accepted_effort")]
fn accepted_effort_exported(wanted: u8, takes: Vec<u8>, usual: u8) -> u8 {
    accepted_effort(wanted, &takes, usual)
}

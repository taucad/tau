//! Buying credit: when a purchase goes to Tau, and when Apple may forget it.

/// Where one purchase stands on its way from Apple to Tau.
///
/// Apple keeps a purchase open, and offers it again, until the app finishes it. Tau adds a purchase
/// once however often it arrives, so sending again is safe. Finishing before Tau has added it is not:
/// Apple would forget a purchase that was paid for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PurchaseState {
    /// Open at Apple, and not on its way.
    Open,
    /// Sent to Tau, which has not answered.
    Sending,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PurchaseEvent {
    /// Apple handed it over: just bought, or bought before and still open.
    Offered,
    /// Tau answered, or could not be reached. `added` only when Tau said that its credit is in.
    Answered { added: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PurchaseEffect {
    None,
    Send,
    /// Tell Apple that it was delivered.
    Finish,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct PurchaseStep {
    pub next: PurchaseState,
    pub effect: PurchaseEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn purchase_step(state: PurchaseState, event: PurchaseEvent) -> PurchaseStep {
    let (next, effect) = match (state, event) {
        (PurchaseState::Open, PurchaseEvent::Offered) => (PurchaseState::Sending, PurchaseEffect::Send),
        (PurchaseState::Sending, PurchaseEvent::Answered { added: true }) => (PurchaseState::Open, PurchaseEffect::Finish),
        // Apple still has it and offers it again later.
        (PurchaseState::Sending, PurchaseEvent::Answered { added: false }) => (PurchaseState::Open, PurchaseEffect::None),
        (PurchaseState::Sending, PurchaseEvent::Offered) | (PurchaseState::Open, PurchaseEvent::Answered { .. }) => {
            (state, PurchaseEffect::None)
        }
    };
    PurchaseStep { next, effect }
}

/// What is known of the account since a request was refused for want of credit. In atoms.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct CreditNews {
    /// What Tau would have set aside for the request. `None` when Tau did not say.
    pub needs: Option<i64>,
    /// What can be spent, read after the refusal. `None` until Tau has said. It is nothing while something is owed.
    pub left: Option<i64>,
    /// Tau has added a purchase since.
    pub was_added: bool,
    /// Apple has taken a payment that Tau has not added yet.
    pub is_paid: bool,
    /// Somebody else has to approve the purchase first.
    pub is_asked: bool,
}

/// How far the person is with adding credit after a request was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TopUp {
    /// Nothing has come.
    Missing,
    /// It waits for approval, which may never come.
    Asked,
    /// It is paid for, and Tau is adding it or has not yet said how much there is now.
    Coming,
    /// Some has come, and it is not enough.
    Short,
    /// There is enough to go on, wherever it was bought.
    Enough,
}

/// Tau's own number decides, and not that something was bought: credit can come from the web, and a purchase can be too
/// small. Until Tau has said how much there is, nothing is called enough.
#[cfg_attr(not(kani), uniffi::export)]
pub fn top_up(news: CreditNews) -> TopUp {
    let is_enough = match (news.left, news.needs) {
        (Some(left), Some(needs)) => left > 0 && left >= needs,
        (Some(left), None) => left > 0 && news.was_added,
        (None, _) => false,
    };
    if is_enough {
        TopUp::Enough
    } else if news.is_paid || news.was_added && news.left.is_none() {
        TopUp::Coming
    } else if news.was_added {
        TopUp::Short
    } else if news.is_asked {
        TopUp::Asked
    } else {
        TopUp::Missing
    }
}

const LOOKS: u32 = 40;
const SLOWEST: u32 = 60;

/// Seconds until Tau is asked again whether there is enough, after so many looks. `None` when it is time to stop. Coming
/// back to the app, and every purchase, begins anew.
#[cfg_attr(not(kani), uniffi::export)]
pub fn next_credit_look(looks: u32, is_coming: bool) -> Option<u32> {
    let first: u32 = if is_coming { 2 } else { 5 };
    if looks >= LOOKS { None } else { Some((first << looks.min(5)).min(SLOWEST)) }
}

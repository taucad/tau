//! Credit: when a purchase goes to Tau and when Apple may forget it, and what happens to a request that Tau has no credit
//! for.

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

/// The requests of this app that Tau is paid for, of every project.
///
/// Tau sets the highest price of a request aside until it has ended, so requests that go out together can need more than
/// there is although each of them could be paid. A refusal is therefore no news about the account while another request is
/// out: what that one does not use comes back. The refused one waits in line, and nobody else is disturbed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct CreditLine {
    /// Sent to Tau and not over. The one that is about to be sent again counts.
    pub out: u32,
    /// Refused, or not sent because others wait already.
    pub waiting: u32,
    /// How often one was sent again for credit that is still set aside, since the last request ended.
    pub tries: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum LineEvent {
    /// A request wants to go out.
    Asks,
    /// Tau has too little credit left for one that was sent.
    Refused,
    /// The account was read after a refusal with nothing else out. `returns` is whether credit that is still set aside is
    /// enough for it (`credit_returns`).
    Judged { returns: bool },
    /// One that was sent is over: answered, failed or stopped.
    Ended,
    /// One that waited is not wanted any more.
    Left,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum LineEffect {
    None,
    /// Send it, or send it again.
    Go,
    /// It waits. One that was refused goes to the front.
    Wait,
    /// Nothing else is out, so read the account and say what it holds.
    Judge,
    /// Send so many of those that wait, from the front.
    LetGo { count: u32 },
    /// There is too little credit. It ends, and all that wait end with it.
    Stop,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct LineStep {
    pub next: CreditLine,
    pub effect: LineEffect,
}

/// How many try when one has ended. With one, no more than now would ever be out again after credit came in.
const TRIES_AT_AN_END: u32 = 2;

#[cfg_attr(not(kani), uniffi::export)]
pub fn credit_line_step(line: CreditLine, event: LineEvent) -> LineStep {
    let CreditLine { out, waiting, tries } = line;
    let waits = LineStep { next: CreditLine { out: out.saturating_sub(1), waiting: waiting.saturating_add(1), tries }, effect: LineEffect::Wait };
    let (next, effect) = match event {
        LineEvent::Asks if waiting == 0 => (CreditLine { out: out.saturating_add(1), ..line }, LineEffect::Go),
        LineEvent::Asks => (CreditLine { waiting: waiting.saturating_add(1), ..line }, LineEffect::Wait),
        // Another one is out, and brings back what it does not use.
        LineEvent::Refused | LineEvent::Judged { .. } if out > 1 => return waits,
        LineEvent::Refused => (line, LineEffect::Judge),
        LineEvent::Judged { returns: true } => (CreditLine { tries: tries.saturating_add(1), ..line }, LineEffect::Go),
        LineEvent::Judged { returns: false } => (CreditLine { out: 0, waiting: 0, tries: 0 }, LineEffect::Stop),
        LineEvent::Ended => {
            let count = waiting.min(TRIES_AT_AN_END);
            let next = CreditLine { out: out.saturating_sub(1).saturating_add(count), waiting: waiting - count, tries: 0 };
            (next, if count == 0 { LineEffect::None } else { LineEffect::LetGo { count } })
        }
        LineEvent::Left => (CreditLine { waiting: waiting.saturating_sub(1), ..line }, LineEffect::None),
    };
    LineStep { next, effect }
}

const RETURN_LOOKS: u32 = 6;

/// Seconds until a request that was refused with nothing else out is sent again, because credit that is still set aside
/// is enough for it: Tau gives it back a moment after a request has ended, and another device may be at work. `None` when
/// there is too little even with that, when Tau did not say, or after a minute in which no request ended.
/// `tries` is the line's.
#[cfg_attr(not(kani), uniffi::export)]
pub fn credit_returns(needs: Option<i64>, left: Option<i64>, held: Option<i64>, tries: u32) -> Option<u32> {
    let (needs, left) = (needs?, left?);
    let all = left.saturating_add(held.unwrap_or(0).max(0));
    if tries >= RETURN_LOOKS || left < 0 || all < needs { None } else { Some(1 << tries) }
}

//! When the person is told, outside the app, how the work in a project stands.
//!
//! Each project has at most one notice at a time. It is shown only while the app is off the screen, it goes when the person
//! comes back or the work goes on, and a question is never covered by news that needs nobody.

/// What a notice says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Notice {
    /// Everybody is done.
    Done,
    /// It stands still and does not go on by itself.
    Stopped,
    /// Somebody waits for an answer.
    Asks,
}

/// One project's notice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct NoticeState {
    pub is_away: bool,
    pub shown: Option<Notice>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum NoticeEvent {
    Left,
    Returned,
    /// Somebody is at work again.
    GoesOn,
    News { notice: Notice },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum NoticeEffect {
    Nothing,
    /// In place of the one before, if there is one.
    Show { notice: Notice },
    TakeBack,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct NoticeStep {
    pub next: NoticeState,
    pub effect: NoticeEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn notice_initial(is_away: bool) -> NoticeState {
    NoticeState { is_away, shown: None }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn notice_step(state: NoticeState, event: NoticeEvent) -> NoticeStep {
    let taken_back = if state.shown.is_some() { NoticeEffect::TakeBack } else { NoticeEffect::Nothing };
    match event {
        NoticeEvent::Left => NoticeStep { next: NoticeState { is_away: true, ..state }, effect: NoticeEffect::Nothing },
        NoticeEvent::Returned => NoticeStep { next: notice_initial(false), effect: taken_back },
        // A question still waits while others work.
        NoticeEvent::GoesOn if state.shown != Some(Notice::Asks) => {
            NoticeStep { next: notice_initial(state.is_away), effect: taken_back }
        }
        // The same is said once, but a second question is another one.
        NoticeEvent::News { notice }
            if state.is_away && (notice == Notice::Asks || state.shown != Some(Notice::Asks) && state.shown != Some(notice)) =>
        {
            NoticeStep { next: NoticeState { shown: Some(notice), ..state }, effect: NoticeEffect::Show { notice } }
        }
        NoticeEvent::GoesOn | NoticeEvent::News { .. } => NoticeStep { next: state, effect: NoticeEffect::Nothing },
    }
}

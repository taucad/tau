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
    /// The number of the thread that the notice is about. Zero: the project's own conversation, or the project.
    pub about: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum NoticeEvent {
    Left,
    Returned,
    /// This one is at work again. Each thread fails and goes on by itself, so only its own going on takes back what
    /// was said about it. A question is taken back by nothing but its answer or the person's return.
    GoesOn { about: u32 },
    /// News of this one.
    News { notice: Notice, about: u32 },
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
    NoticeState { is_away, shown: None, about: 0 }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn notice_step(state: NoticeState, event: NoticeEvent) -> NoticeStep {
    let taken_back = if state.shown.is_some() { NoticeEffect::TakeBack } else { NoticeEffect::Nothing };
    match event {
        NoticeEvent::Left => NoticeStep { next: NoticeState { is_away: true, ..state }, effect: NoticeEffect::Nothing },
        NoticeEvent::Returned => NoticeStep { next: notice_initial(false), effect: taken_back },
        // A question still waits while others work, and what was said of one thread stays while another works. That
        // everybody is done is taken back by anybody's work.
        NoticeEvent::GoesOn { about } if state.shown.is_some() && state.shown != Some(Notice::Asks) && (state.about == about || state.shown == Some(Notice::Done)) => {
            NoticeStep { next: notice_initial(state.is_away), effect: taken_back }
        }
        // The same is said once of one thread, but a second question is another one, and so is another thread's failure.
        NoticeEvent::News { notice, about }
            if state.is_away && (notice == Notice::Asks || state.shown != Some(Notice::Asks) && (state.shown != Some(notice) || state.about != about)) =>
        {
            NoticeStep { next: NoticeState { shown: Some(notice), about, ..state }, effect: NoticeEffect::Show { notice } }
        }
        NoticeEvent::GoesOn { .. } | NoticeEvent::News { .. } => NoticeStep { next: state, effect: NoticeEffect::Nothing },
    }
}

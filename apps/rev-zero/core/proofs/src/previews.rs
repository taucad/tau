use crate::protocol::*;

fn kept_holds(kept: PreviewKept) -> bool {
    // Something was sent only if the cloud has it.
    kept.sent <= kept.drawn && (kept.sent == 0 || kept.is_there)
}

/// Whatever is drawn, sent or refused, what is known of a picture stays true, and no sending is forgotten.
#[kani::proof]
fn previews_kept_stays_true() {
    assert!(kept_holds(PreviewKept::default()));
    let kept: PreviewKept = kani::any();
    kani::assume(kept_holds(kept));
    let (drawn, now): (u64, u64) = (kani::any(), kani::any());
    let next = if kani::any() { preview_drawn(kept) } else { preview_after_sending(kept, drawn, kani::any(), now) };
    assert!(kept_holds(next));
    assert!(next.sent >= kept.sent && next.drawn >= kept.drawn && (next.is_there || !kept.is_there));
}

/// A picture takes the place of another only if this device drew it since it last sent one. One from before is sent only
/// where there is none.
#[kani::proof]
fn previews_old_picture_replaces_nothing() {
    let (kept, now): (PreviewKept, u64) = (kani::any(), kani::any());
    kani::assume(kept_holds(kept));
    match preview_sending(kept, now) {
        PreviewSending::InPlace => assert!(kept.drawn > kept.sent),
        PreviewSending::IfNone => assert!(!kept.is_there && kept.drawn == 0),
        PreviewSending::Nothing => {}
    }
}

/// One that was drawn while another was on its way is sent after it, and one that was taken is not sent twice.
#[kani::proof]
fn previews_newest_is_sent() {
    let (kept, now): (PreviewKept, u64) = (kani::any(), kani::any());
    kani::assume(kept_holds(kept) && kept.drawn < u64::MAX);
    kani::assume(preview_sending(kept, now) != PreviewSending::Nothing);
    let taken = preview_after_sending(kept, kept.drawn, PreviewSent::Taken, now);
    assert!(preview_sending(taken, kani::any()) == PreviewSending::Nothing);
    let end: PreviewSent = kani::any();
    let meanwhile = preview_after_sending(preview_drawn(kept), kept.drawn, end, now);
    assert!(preview_sending(meanwhile, kani::any()) == PreviewSending::InPlace);
}

/// One that was refused rests, and is sent again after that.
#[kani::proof]
fn previews_refused_is_sent_again() {
    let (kept, at, now): (PreviewKept, u64, u64) = (kani::any(), kani::any(), kani::any());
    kani::assume(kept_holds(kept) && now >= at);
    let before = preview_sending(PreviewKept { refused: None, ..kept }, at);
    let refused = preview_after_sending(kept, kept.drawn, PreviewSent::Refused, at);
    let after = preview_sending(refused, now);
    assert!(after == if now - at >= PREVIEW_PAUSE { before } else { PreviewSending::Nothing });
}

/// A project that was never asked for is due, and so is a change after an answer. Nothing else is asked for without a pause.
#[kani::proof]
fn previews_change_is_asked_for() {
    let (last, changed, now): (PreviewAsked, u64, u64) = (kani::any(), kani::any(), kani::any());
    assert!(preview_is_due(None, changed, now));
    if last.was_there && changed != last.changed {
        assert!(preview_is_due(Some(last), changed, now));
    } else if now >= last.at && now - last.at < PREVIEW_PAUSE {
        assert!(!preview_is_due(Some(last), changed, now));
    }
}

/// A picture that comes after the change, at any time, is found: where there is none after one pause, and where there is an
/// older one before the change is more than twice as old as when it was last asked for, or after one pause.
#[kani::proof]
fn previews_late_picture_is_found() {
    let (last, changed, now): (PreviewAsked, u64, u64) = (kani::any(), kani::any(), kani::any());
    kani::assume(last.changed <= last.at && last.at <= now);
    if !last.was_there {
        assert!(now - last.at < PREVIEW_PAUSE || preview_is_due(Some(last), changed, now));
    } else {
        let (old, age) = (u128::from(last.at - last.changed), u128::from(now - last.changed));
        assert!(age < 2 * old || now - last.at < PREVIEW_PAUSE || preview_is_due(Some(last), last.changed, now));
    }
}

/// The pauses double, so that a list that nobody changes comes to rest.
#[kani::proof]
fn previews_are_asked_for_less_and_less() {
    let (last, now): (PreviewAsked, u64) = (kani::any(), kani::any());
    kani::assume(last.was_there && last.changed <= last.at && last.at <= now);
    kani::assume(preview_is_due(Some(last), last.changed, now));
    let next = PreviewAsked { at: now, ..last };
    assert!(u128::from(preview_pause(next)) >= 2 * u128::from(last.at - last.changed));
    assert!(preview_pause(next) >= preview_pause(last));
}

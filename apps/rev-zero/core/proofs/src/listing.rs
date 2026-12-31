use crate::protocol::*;

/// One project, with its versions as numbers that only grow.
#[derive(Clone, Copy)]
struct Listed {
    now: u64,
    /// What the list shows, and what the disk has.
    shown: u8,
    disk: u8,
    change: Option<ListedChange>,
    /// A save under way: what it writes, and the count when that was changed.
    save: Option<(u8, u64)>,
    /// A reading under way: the count when it began, and the oldest it may have seen.
    reading: Option<(u64, u8)>,
}

fn listed_holds(s: &Listed) -> bool {
    let is_written = s.change.is_none_or(|change| change.is_written);
    s.disk <= s.shown
        && (!is_written || s.disk == s.shown)
        && s.change.is_none_or(|change| change.at <= s.now)
        // What is saved is on the list, or older than what is.
        && s.save.is_none_or(|(version, at)| {
            s.disk <= version && version <= s.shown && at <= s.now && s.change.is_some_and(|change| !change.is_written && at <= change.at && (at < change.at || version == s.shown))
        })
        && s.reading.is_none_or(|(began, seen)| began <= s.now && seen <= s.disk && (!reading_is_newest(s.change, began) || seen == s.shown))
}

/// Whatever comes in between, a reading never puts an older project on the list than the one that is there, and one that is
/// taken is the newest.
#[kani::proof]
fn listing_never_goes_back() {
    let start = Listed { now: 0, shown: 0, disk: 0, change: None, save: None, reading: None };
    assert!(listed_holds(&start));
    let change = kani::any::<bool>().then(|| ListedChange { at: kani::any(), is_written: kani::any() });
    let mut s = Listed {
        now: kani::any(), shown: kani::any(), disk: kani::any(), change,
        save: kani::any::<bool>().then(kani::any), reading: kani::any::<bool>().then(kani::any),
    };
    kani::assume(listed_holds(&s) && s.now < u64::MAX && s.shown < u8::MAX);
    let before = s;
    s.now += 1;
    match kani::any::<u8>() {
        // The app changes it, and saves that after whatever is being saved.
        0 => {
            s.shown += 1;
            s.change = Some(ListedChange { at: s.now, is_written: false });
        }
        1 => {
            let Some(change) = s.change else { return };
            kani::assume(s.save.is_none() && !change.is_written);
            s.save = Some((s.shown, change.at));
        }
        2 => {
            let (Some((version, saved)), Some(change)) = (s.save, s.change) else { return };
            s.disk = version;
            s.save = None;
            s.change = Some(listed_after_save(change, saved, s.now));
        }
        3 => s.reading = Some((s.now, s.disk)),
        _ => {
            let Some((began, oldest)) = s.reading else { return };
            // It may have been read at any moment since.
            let seen: u8 = kani::any();
            kani::assume(oldest <= seen && seen <= s.disk);
            if reading_is_newest(s.change, began) {
                assert!(seen == s.shown);
                s.shown = seen;
            }
            s.reading = None;
        }
    }
    assert!(s.shown >= before.shown);
    assert!(listed_holds(&s));
}

/// Once everything is written, the next reading counts, so the list is never cut off from the disk.
#[kani::proof]
fn listing_believes_the_disk_again() {
    let (saved, now, began): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
    kani::assume(began > now);
    let change = ListedChange { at: saved, is_written: false };
    assert!(!reading_is_newest(Some(change), began));
    assert!(reading_is_newest(Some(listed_after_save(change, saved, now)), began));
    assert!(reading_is_newest(None, began));
}

/// A project that was deleted here does not come back from the cloud, and none is on the list twice.
#[kani::proof]
fn the_cloud_adds_only_what_is_missing() {
    let (is_open, is_here, is_gone): (bool, bool, bool) = (kani::any(), kani::any(), kani::any());
    let waits = waits_in_cloud(is_open, is_here, is_gone);
    assert!(!(waits && is_here) && !(waits && is_gone));
    // And what is missing is always shown.
    assert!(waits || is_here || is_gone || !is_open);
}

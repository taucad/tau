//! Every hash there is, and every text of up to one byte more than a hash or a pin has. A lock file has three lines, and each states
//! at most two files. Where it is written and read, two of its lines need two others each, and where a build asks it, three needs are
//! shared out among the lines in any way. A name and a pin are a byte there: whether a text is a name or a pin is asked apart from
//! the form of the file.

use crate::any_below;
use crate::part_plan::{any_names, some};
use crate::protocol::{
    PartAdded, PartEntry, PartFile, PartHash, PartLine, PartLock, PartName, PartNeed, PartPin, PartText, PartUnfit,
    part_hash_read, part_hash_text, part_libraries_joined, part_lock_parse, part_lock_print, part_pin_read, part_pin_text, part_resolve,
};

/// What is written is read as what it was.
#[kani::proof]
#[kani::unwind(73)]
fn a_pin_comes_back() {
    let hash = PartHash(kani::any());
    assert!(part_hash_read(&part_hash_text(hash)) == Some(hash));
    assert!(part_pin_read(&part_pin_text(PartPin(hash))) == Some(PartPin(hash)));
}

/// A hash can be written in one way only, so two texts that differ never name one content.
#[kani::proof]
#[kani::unwind(66)]
fn only_its_own_text_is_a_hash() {
    let bytes: [u8; 65] = kani::any();
    let text = &bytes[..any_below(66)];
    if let Some(hash) = part_hash_read(text) {
        assert!(text.len() == 64);
        let at = any_below(64);
        assert!(part_hash_text(hash)[at] == text[at]);
    }
}

#[kani::proof]
#[kani::unwind(73)]
fn only_its_own_text_is_a_pin() {
    let bytes: [u8; 72] = kani::any();
    let text = &bytes[..any_below(73)];
    if let Some(pin) = part_pin_read(text) {
        assert!(text.len() == 71);
        let at = any_below(71);
        assert!(part_pin_text(pin)[at] == text[at]);
    }
}

type Listed = PartFile<u8, u8>;
type Line = PartLine<u8, u8, Vec<Listed>>;

/// Up to two files whose names differ.
fn any_files() -> Vec<Listed> {
    let names: [u8; 2] = any_names();
    let mut files = Vec::from(names.map(|name| PartFile { name, hash: kani::any() }));
    files.truncate(any_below(3));
    files
}

fn hash_of(files: &[Listed], name: u8) -> Option<u8> {
    let (mut hash, mut at) = (None, 0);
    while at < files.len() {
        hash = if files[at].name == name { Some(files[at].hash) } else { hash };
        at += 1;
    }
    hash
}

/// What a build takes is what the lock file names, with the listing of its pin, the files of that listing and no others, and
/// every need held at its pin. If it takes nothing, the reason is true. The hash of a listing is any at all.
#[kani::proof]
#[kani::unwind(5)]
fn a_build_takes_only_what_was_pinned() {
    let lines: [Line; 3] = any_names::<3>().map(|name| {
        let added = PartAdded { pin: kani::any(), number: kani::any(), files: any_files() };
        PartLine { name, added: if kani::any() { Some(added) } else { None } }
    });
    let needs: [PartNeed<u8, u8>; 3] = kani::any::<[(u8, u8, Option<u8>); 3]>().map(|(by, name, pin)| PartNeed { by, name, pin });
    let (found, name, hashed) = (any_files(), kani::any(), kani::any::<Option<u8>>());
    let lock = PartLock { lines: &lines, needs: &needs };
    let resolved = part_resolve(lock, &name, &found, |line| {
        assert!(line.name == name);
        hashed
    });
    let met =
        |need: &PartNeed<u8, u8>| some(&lines, |line| line.name == need.name && (need.pin.is_none() || line.pin() == need.pin));
    let is = |like: &dyn Fn(&Line) -> bool| some(&lines, |line| line.name == name && like(line));
    let (file, hash): (u8, u8) = (kani::any(), kani::any());
    let has = |files: &[Listed]| some(files, |one| one.name == file && one.hash == hash);
    match resolved {
        Ok(line) => {
            assert!(line.name == name && is(&|one| core::ptr::eq(one, line)));
            if let Some(added) = &line.added {
                assert!(hashed == Some(added.pin) && has(&added.files) == has(&found));
            }
            let need = &needs[any_below(3)];
            assert!(need.by != name || met(need));
        }
        Err(PartUnfit::Missing) => assert!(!is(&|_| true)),
        Err(PartUnfit::Relisted) => assert!(is(&|line| line.pin().is_some() && line.pin() != hashed)),
        Err(PartUnfit::Changed(changed)) => {
            let is_same = |line: &Line| hash_of(&line.added.as_ref().unwrap().files, changed) == hash_of(&found, changed);
            assert!(is(&|line| !is_same(line)));
        }
        Err(PartUnfit::Open(open)) => assert!(some(&needs, |need| need.by == name && need.name == open && !met(need))),
    }
}

/// Names from `OWN` on are of the project's own parts, and `NOTHING` is no name at all.
const OWN: u8 = 128;
const NOTHING: u8 = 255;

impl PartName for u8 {
    fn is_place(&self) -> bool {
        *self != NOTHING
    }

    fn is_own(&self) -> bool {
        *self >= OWN
    }

    fn is_file(&self) -> bool {
        *self != NOTHING
    }
}

/// What was written, which reads as what it was. `a_pin_comes_back` proves that of the true texts.
#[derive(PartialEq)]
struct Written(u8);

impl PartText<u8> for Written {
    fn write(value: u8) -> Self {
        Self(value)
    }

    fn read(&self) -> Option<u8> {
        Some(self.0)
    }
}

/// What somebody wrote, and whether it can be read. `only_its_own_text_is_a_pin` has the true texts.
impl PartText<u8> for (u8, bool) {
    fn write(value: u8) -> Self {
        (value, true)
    }

    fn read(&self) -> Option<u8> {
        if self.1 { Some(self.0) } else { None }
    }
}

type Entry = PartEntry<u8, (u8, bool)>;
type Read = Result<(Vec<Line>, Vec<PartNeed<u8, u8>>), u8>;

/// Three lines of a lock file, one of them an own part's, with two needs of it and two of an added part, and two files of each
/// added one.
struct Held {
    lines: [Line; 3],
    needs: [PartNeed<u8, u8>; 4],
}

/// The places of the lines, in the order of their names.
const SORTED: [usize; 3] = [2, 0, 1];

/// The names stand in the wrong order and are not any, for `the_order_of_reading_does_not_matter` proves the sorting. Everything
/// else is any.
fn any_held() -> Held {
    let files = || Vec::from([PartFile { name: 2, hash: kani::any() }, PartFile { name: 1, hash: kani::any() }]);
    let added = || Some(PartAdded { pin: kani::any(), number: kani::any(), files: files() });
    Held {
        lines: [PartLine { name: 7, added: added() }, PartLine { name: OWN, added: None }, PartLine { name: 3, added: added() }],
        needs: [
            PartNeed { by: OWN, name: 7, pin: None },
            PartNeed { by: 7, name: 9, pin: Some(kani::any()) },
            PartNeed { by: OWN, name: 3, pin: None },
            PartNeed { by: 7, name: 3, pin: Some(kani::any()) },
        ],
    }
}

/// The file of these: its lines, and the files and the needs of each, in the order of their names.
fn file_of(held: &Held) -> [PartEntry<u8, Written>; 3] {
    SORTED.map(|at| {
        let line = &held.lines[at];
        let need = |need: usize| (held.needs[need].name, held.needs[need].pin.map(Written));
        let file = |file: &Listed| (file.name, Written(file.hash));
        PartEntry {
            name: line.name,
            pin: line.pin().map(Written),
            number: line.added.as_ref().map(|added| added.number),
            files: line.added.as_ref().map(|added| Vec::from([file(&added.files[1]), file(&added.files[0])])),
            needs: match at {
                0 => Vec::from([need(3), need(1)]),
                1 => Vec::from([need(2), need(0)]),
                _ => Vec::new(),
            },
        }
    })
}

/// What a project holds is written in one order, whatever the order it is held in.
#[kani::proof]
#[kani::unwind(5)]
fn a_lock_file_is_written_in_order() {
    let held = any_held();
    let (entries, file): (Vec<PartEntry<u8, Written>>, _) =
        (part_lock_print(PartLock { lines: &held.lines, needs: &held.needs }), file_of(&held));
    assert!(entries.len() == 3);
    let at = any_below(3);
    assert!(entries[at] == file[at]);
    core::mem::forget((held, entries, file));
}

/// And that file is read as what the project held. So nothing is lost by writing and reading it.
#[kani::proof]
#[kani::unwind(5)]
fn a_lock_file_comes_back() {
    let held = any_held();
    let file = file_of(&held);
    let read: Read = part_lock_parse(&file);
    assert!(read.is_ok());
    if let Ok((lines, needs)) = &read {
        assert!(lines.len() == 3 && needs.len() == 4);
        let at = any_below(3);
        let (new, old) = (&lines[at], &held.lines[SORTED[at]]);
        assert!(new.name == old.name && new.pin() == old.pin() && new.added.is_some() == old.added.is_some());
        if let (Some(new), Some(old)) = (&new.added, &old.added) {
            assert!(new.number == old.number && new.files.len() == 2);
            assert!(new.files[0] == old.files[1] && new.files[1] == old.files[0]);
        }
        let need = &held.needs[any_below(4)];
        assert!(some(needs, |read| read.by == need.by && read.name == need.name && read.pin == need.pin));
    }
    core::mem::forget((held, file, read));
}

/// A file is refused exactly if a name is there twice, is no name, or a line has not what its kind has: an added part a pin, a
/// number, files and a pin for each need, and an own part none of them. The refusal names the line.
#[kani::proof]
#[kani::unwind(5)]
fn a_lock_file_is_read_whole_or_refused() {
    let text = || if kani::any() { Some(kani::any::<(u8, bool)>()) } else { None };
    let entry = || Entry {
        name: kani::any(),
        pin: text(),
        number: kani::any(),
        files: if kani::any() { Some(Vec::from(kani::any::<[(u8, (u8, bool)); 2]>())) } else { None },
        needs: Vec::from([(kani::any(), text()), (kani::any(), text())]),
    };
    let entries = [entry(), entry(), entry()];
    let read: Read = part_lock_parse(&entries);
    let fits = |at: usize| {
        let (entry, own) = (&entries[at], entries[at].name >= OWN);
        let is_right = |text: &Option<(u8, bool)>| if own { text.is_none() } else { text.is_some_and(|text| text.1) };
        let files = match &entry.files {
            Some(files) => {
                !own && files[0].0 != files[1].0 && files[0].0 != NOTHING && files[1].0 != NOTHING && files[0].1.1 && files[1].1.1
            }
            None => own,
        };
        let needs = &entry.needs;
        let twice = (at > 0 && entries[0].name == entry.name) || (at > 1 && entries[1].name == entry.name);
        !twice
            && entry.name != NOTHING
            && files
            && is_right(&entry.pin)
            && entry.number.is_some() != own
            && needs[0].0 != needs[1].0
            && needs[0].0 != NOTHING
            && needs[1].0 != NOTHING
            && is_right(&needs[0].1)
            && is_right(&needs[1].1)
    };
    match &read {
        Ok((lines, needs)) => {
            assert!(fits(0) && fits(1) && fits(2));
            assert!(lines.len() == 3 && needs.len() == 6);
        }
        Err(name) => {
            let first = if !fits(0) {
                0
            } else if !fits(1) {
                1
            } else {
                2
            };
            assert!(!fits(first) && entries[first].name == *name);
        }
    }
    core::mem::forget((entries, read));
}

/// Two lock files with up to two libraries each: none is lost, none is there twice, and none is made up.
#[kani::proof]
#[kani::unwind(6)]
fn libraries_keep_their_names() {
    let (first, other) = (any_names::<2>().map(|name| (name, kani::any::<u8>())), any_names::<2>().map(|name| (name, kani::any::<u8>())));
    let name: u8 = kani::any();
    // One count after the other, so that each list has a length that is known.
    joined(&first, &other[..0], name);
    joined(&first[..0], &other, name);
    joined(&first[..1], &other, name);
    joined(&first, &other[..1], name);
    joined(&first, &other, name);
}

fn joined(first: &[(u8, u8)], other: &[(u8, u8)], name: u8) {
    let joined = part_libraries_joined(first, other);
    let from = |list: &[(u8, u8)]| {
        let (mut from, mut count, mut at) = (None, 0, 0);
        while at < list.len() {
            if list[at].0 == name {
                from = Some(list[at].1);
                count += 1;
            }
            at += 1;
        }
        (from, count)
    };
    let (known, count) = from(&joined);
    assert!(known == from(first).0.or(from(other).0) && count < 2);
    core::mem::forget(joined);
}

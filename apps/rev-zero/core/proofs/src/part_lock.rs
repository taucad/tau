//! Every hash there is, and every text of up to one byte more than a hash or a pin has. A lock file has three lines, and what needs
//! what is shared out among them in any way.

use crate::any_below;
use crate::part_pin::{any_hash, any_text};
use crate::part_plan::{any_names, some};
use crate::protocol::{
    PartAdded, PartEntry, PartFile, PartHash, PartLine, PartLock, PartNeed, PartPin, PartUnfit, part_file_ok, part_hash_read,
    part_hash_text, part_lock_parse, part_lock_print, part_own_name, part_pin_read, part_pin_text, part_place_ok, part_resolve,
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
    let met = |need: &PartNeed<u8, u8>| {
        some(&lines, |line| line.name == need.name && (need.pin.is_none() || line.pin() == need.pin))
    };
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

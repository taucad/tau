//! Proofs of `../frame.rs` (LC-I8). Records of every length up to one byte more than the longest frame are covered, at
//! the size that ships. A body is never copied: that the body of a frame is the record from its fifth byte on is shown by
//! where it begins and how long it is.

use crate::frame::{BODY, Frame, HEAD, Kind, LONGEST, Older, Refusal, Versions, agree, head, read};

/// Room enough to show a mistake.
const SMALL: usize = 300;

type Reader = for<'a> fn(&'a [u8], Versions) -> Result<Frame<'a>, Refusal>;

/// Any bytes are a frame or a named refusal. A frame is all of the record, and of a version and a kind that are known.
fn check_read<const ROOM: usize>(reader: Reader) {
    let head: [u8; HEAD] = kani::any();
    let mut bytes: [u8; ROOM] = kani::any();
    [bytes[0], bytes[1], bytes[2], bytes[3]] = head;
    let length: usize = kani::any();
    kani::assume(length <= bytes.len());
    let spoken: Versions = kani::any();
    let result = reader(&bytes[..length], spoken);
    match result {
        Ok(frame) => {
            assert!(length <= LONGEST && frame.body.len() == length - HEAD);
            assert!(frame.version == head[0] && frame.kind as u8 == head[1]);
            assert!(frame.version != 0 && spoken.least <= frame.version && frame.version <= spoken.most);
            assert!(frame.body.len() == head[2] as usize * 256 + head[3] as usize);
            assert!(core::ptr::eq(frame.body, &bytes[HEAD..length]));
        }
        Err(Refusal::Short) => assert!(length < HEAD),
        Err(Refusal::Version(version)) => {
            assert!(version == head[0] && (!spoken.is_range() || version < spoken.least || version > spoken.most));
        }
        Err(Refusal::Kind(kind)) => assert!(kind == head[1] && !(1..=3).contains(&kind)),
        Err(Refusal::Long) => assert!(head[2] == 255),
        Err(Refusal::Length) => assert!(length - HEAD != head[2] as usize * 256 + head[3] as usize),
    }
    // Kani writes out every byte for a cover that is met, so the longest room has only one.
    if ROOM > LONGEST {
        kani::cover!(
            matches!(result, Ok(frame) if frame.body.len() == BODY),
            "the longest frame"
        );
        return;
    }
    kani::cover!(matches!(result, Ok(frame) if frame.body.len() == 1), "a short frame");
    kani::cover!(matches!(result, Err(Refusal::Version(_))), "an unknown version");
    kani::cover!(matches!(result, Err(Refusal::Kind(_))), "an unknown kind");
    kani::cover!(matches!(result, Err(Refusal::Long)), "too long");
    kani::cover!(matches!(result, Err(Refusal::Length)), "cut short");
}

#[kani::proof]
fn any_bytes_are_a_frame_or_a_refusal() {
    check_read::<{ LONGEST + 1 }>(read);
}

/// The same for short records, where each way to go on is met.
#[kani::proof]
fn short_bytes_are_a_frame_or_a_refusal() {
    check_read::<SMALL>(read);
}

/// A kind that is not known is taken for a record.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_an_unknown_kind_is_a_record() {
    check_read::<SMALL>(|bytes, spoken| match read(bytes, spoken) {
        Err(Refusal::Kind(_)) => Ok(Frame {
            version: bytes[0],
            kind: Kind::Record,
            body: &bytes[HEAD..],
        }),
        result => result,
    });
}

/// A version that is not spoken is read all the same.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_any_version_is_read() {
    check_read::<SMALL>(|bytes, _| {
        read(
            bytes,
            Versions {
                least: 1,
                most: u8::MAX,
            },
        )
    });
}

/// The length in the header is believed, and the body's own is not looked at.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_the_length_is_believed() {
    check_read::<SMALL>(|bytes, spoken| match read(bytes, spoken) {
        Err(Refusal::Length) => {
            let length = u16::from_be_bytes([bytes[2], bytes[3]]) as usize;
            Ok(Frame {
                version: bytes[0],
                kind: Kind::Record,
                body: &bytes[HEAD..HEAD + length],
            })
        }
        result => result,
    });
}

/// A header and any body after it are read back as the same frame.
fn check_written<const ROOM: usize>(rule: fn(u8, Kind, usize) -> Result<[u8; HEAD], Refusal>) {
    let mut record: [u8; ROOM] = kani::any();
    let (version, kind, length): (u8, Kind, usize) = kani::any();
    // A longer body is refused, which the longest room shows.
    kani::assume(length <= ROOM - HEAD || ROOM > LONGEST);
    match rule(version, kind, length) {
        Ok(written) => {
            assert!(version > 0 && length <= BODY);
            [record[0], record[1], record[2], record[3]] = written;
            let spoken: Versions = kani::any();
            kani::assume(spoken.least <= version && version <= spoken.most && spoken.least > 0);
            let Ok(back) = read(&record[..HEAD + length], spoken) else {
                panic!("what is written is a frame")
            };
            assert!(back.version == version && back.kind == kind);
            assert!(core::ptr::eq(back.body, &record[HEAD..HEAD + length]));
            kani::cover!(length == BODY, "the longest frame");
        }
        Err(_) => {
            assert!(version == 0 || length > BODY);
        }
    }
}

#[kani::proof]
fn a_written_frame_is_read_back_the_same() {
    check_written::<{ LONGEST + 1 }>(head);
}

/// The two bytes of the length change places.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_the_length_is_turned_round() {
    check_written::<SMALL>(|version, kind, length| {
        let [version, kind, high, low] = head(version, kind, length)?;
        Ok([version, kind, low, high])
    });
}

/// Both sides agree on the highest version that both speak, or both name the same side as the older.
fn check_agree(rule: fn(Versions, Versions) -> Result<u8, Older>) {
    let (mine, theirs): (Versions, Versions) = (kani::any(), kani::any());
    let any: u8 = kani::any();
    let speaks = |side: Versions, version: u8| side.is_range() && side.least <= version && version <= side.most;
    let here = rule(mine, theirs);
    match here {
        Ok(version) => {
            assert!(speaks(mine, version) && speaks(theirs, version));
            assert!(!(any > version && speaks(mine, any) && speaks(theirs, any)));
            assert!(rule(theirs, mine) == here);
        }
        Err(older) => {
            assert!(!(speaks(mine, any) && speaks(theirs, any)));
            if mine.is_range() && theirs.is_range() {
                let (low, high) = if older == Older::Mine {
                    (mine, theirs)
                } else {
                    (theirs, mine)
                };
                assert!(low.most < high.least);
                assert!(
                    rule(theirs, mine)
                        == Err(if older == Older::Mine {
                            Older::Theirs
                        } else {
                            Older::Mine
                        })
                );
            }
        }
    }
    kani::cover!(here.is_ok() && mine != theirs, "two ranges that meet");
    kani::cover!(here == Err(Older::Mine) && mine.is_range(), "this side is older");
    kani::cover!(
        here == Err(Older::Theirs) && theirs.is_range(),
        "the other side is older"
    );
}

#[kani::proof]
fn both_sides_agree_on_one_version() {
    check_agree(agree);
}

/// The versions have to be equal, as the older link of Tau wants it.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_versions_match_exactly() {
    check_agree(|mine, theirs| {
        if mine.most == theirs.most {
            Ok(mine.most)
        } else {
            Err(Older::Mine)
        }
    });
}

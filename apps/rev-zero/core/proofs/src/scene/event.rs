use super::line::{K, V};
use crate::protocol::scene::*;

/// Bytes that are written one after the other and then read from the front.
struct Tape {
    bytes: [u8; Tape::ROOM],
    written: usize,
    read: usize,
}

impl Tape {
    const ROOM: usize = 128;
}

impl Iterator for Tape {
    type Item = u8;

    fn next(&mut self) -> Option<u8> {
        if self.read == self.written {
            return None;
        }
        self.read += 1;
        Some(self.bytes[self.read - 1])
    }
}

/// What is written is read back as it was, to its last byte and no further. So no two things have the same bytes, also not
/// when more follows, and an address stands for one event.
fn comes_back<T: Bytes + PartialEq>(thing: T) {
    let mut tape = Tape { bytes: [0; Tape::ROOM], written: 0, read: 0 };
    thing.write(&mut |byte| {
        tape.bytes[tape.written] = byte;
        tape.written += 1;
    });
    let end = tape.written;
    // Whatever follows.
    tape.written += 1;
    assert!(T::read(&mut tape) == Some(thing));
    assert!(tape.read == end);
}

fn any_number() -> Number {
    let number = Number::new(f64::from_bits(kani::any()));
    kani::assume(number.is_some());
    number.unwrap()
}

fn any_address() -> Address {
    Address(kani::any(), kani::any())
}

fn any_version() -> Version {
    if kani::any() { Some(any_address()) } else { None }
}

fn any_origin() -> Origin {
    Origin {
        actor: Actor(kani::any()),
        request: Request(kani::any()),
        task: if kani::any() { Some(Task(kani::any())) } else { None },
        step: Step(kani::any()),
    }
}

/// A text is written as a list of bytes with its length in front, as every list is. Reading one goes through the standard
/// library's check of UTF-8, which is left out here.
#[kani::proof]
#[kani::unwind(6)]
fn a_list_comes_back_from_its_bytes() {
    let mut list = List::<u8>::new();
    for _ in 0..4 {
        if kani::any() {
            list.push(kani::any());
        }
    }
    comes_back(list);
}

/// A number has one form, and two numbers are the same value exactly when they are equal.
#[kani::proof]
fn a_number_has_one_form() {
    let (one, other): (f64, f64) = (f64::from_bits(kani::any()), f64::from_bits(kani::any()));
    if let (Some(a), Some(b)) = (Number::new(one), Number::new(other)) {
        assert!((a == b) == (one == other));
        assert!(a.get() == one);
    }
}

#[kani::proof]
#[kani::unwind(9)]
fn a_change_comes_back_from_its_bytes() {
    let (mut writes, mut reads) = (List::<Entry<K, V>>::new(), List::<K>::new());
    for _ in 0..2 {
        if kani::any() {
            writes.push((kani::any(), kani::any()));
        }
        if kani::any() {
            reads.push(kani::any());
        }
    }
    let body = Body::Change { writes, reads };
    comes_back(Event { follows: any_version(), depth: kani::any(), view: View(kani::any()), origin: any_origin(), body });
}

#[kani::proof]
#[kani::unwind(9)]
fn a_mark_comes_back_from_its_bytes() {
    let mut marks = List::new();
    for _ in 0..2 {
        if kani::any() {
            marks.push((any_address(), kani::any()));
        }
    }
    let body = Body::<K, V>::Mark(marks);
    comes_back(Event { follows: any_version(), depth: kani::any(), view: View(kani::any()), origin: any_origin(), body });
}

#[kani::proof]
#[kani::unwind(6)]
fn a_record_without_events_comes_back_from_its_bytes() {
    let Origin { actor, request, task, .. } = any_origin();
    let by = Who { actor, request, task };
    let started = Started { name: View(kani::any()), from: View(kani::any()), by, start: any_version() };
    let end = if kani::any() { End::GivenUp } else { End::TakenInto(View(kani::any())) };
    comes_back(Record::<K, V> {
        events: List::new(),
        started: if kani::any() { Some(started) } else { None },
        ended: if kani::any() { Some((View(kani::any()), end)) } else { None },
    });
}

#[kani::proof]
#[kani::unwind(8)]
fn a_register_comes_back_from_its_bytes() {
    let item = Item(kani::any());
    match kani::any::<u8>() % 2 {
        0 => comes_back(Register::Start),
        _ => {
            let property = match kani::any::<u8>() % 5 {
                0 => Property::Place,
                1 => Property::Model,
                2 => Property::Material,
                3 => Property::Name,
                _ => Property::There,
            };
            comes_back(Register::Property { item, property });
        }
    }
}

#[kani::proof]
#[kani::unwind(14)]
fn a_value_comes_back_from_its_bytes() {
    match kani::any::<u8>() % 2 {
        0 => comes_back(Value::Content(any_address())),
        _ => comes_back(Value::There),
    }
}

/// Every number, so the harnesses below may use a few.
#[kani::proof]
#[kani::unwind(9)]
fn a_number_comes_back_from_its_bytes() {
    comes_back(any_number());
}

/// One of 256 numbers, so that no two parts of a thing can be exchanged unseen.
fn one_of_many() -> Number {
    Number::new(f64::from_bits(1.0f64.to_bits() | u64::from(kani::any::<u8>()))).unwrap()
}

/// The three rows of a place. That a value says it is one is the next harness, because both together are too much.
#[kani::proof]
#[kani::unwind(14)]
fn a_place_comes_back_from_its_bytes() {
    comes_back::<[Number; 12]>(std::array::from_fn(|_| one_of_many()));
}

#[kani::proof]
#[kani::unwind(14)]
fn a_value_says_that_it_is_a_place() {
    let place = Value::Place([Number::default(); 12]);
    let (mut first, mut count) = (None, 0);
    place.write(&mut |byte| {
        first = first.or(Some(byte));
        count += 1;
    });
    assert!(first == Some(2) && count == 1 + 12 * 8);
    let mut bytes = first.into_iter().chain(std::iter::repeat_n(0, 12 * 8));
    assert!(matches!(Value::read(&mut bytes), Some(Value::Place(_))));
}

#[kani::proof]
#[kani::unwind(9)]
fn a_finish_comes_back_from_its_bytes() {
    let picture = Picture { content: any_address(), scale: one_of_many(), turn: one_of_many() };
    comes_back(Value::Finish(Finish {
        colour: [one_of_many(), one_of_many(), one_of_many()],
        metalness: one_of_many(),
        roughness: one_of_many(),
        picture: if kani::any() { Some(picture) } else { None },
    }));
}

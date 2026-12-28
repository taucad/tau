//! The bytes of a record. One record has one form, in every build and on every device, because an event's address is
//! worked out from its bytes.

use super::list::List;
use super::step::*;
use super::types::*;
use super::views::*;

/// In front of every event and every record. A build that does not know a number does not read what follows it.
pub const FORMAT: u8 = 1;

/// Something with exactly one form in bytes, which can be read back.
pub trait Bytes: Sized {
    fn write(&self, out: &mut impl FnMut(u8));
    /// Reads one from the front of `bytes`. `None` when they are not the form of anything.
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Self>;
}

fn take<const SIZE: usize>(bytes: &mut impl Iterator<Item = u8>) -> Option<[u8; SIZE]> {
    let mut front = [0; SIZE];
    for byte in &mut front {
        *byte = bytes.next()?;
    }
    Some(front)
}

macro_rules! number {
    ($($kind:ty),*) => {$(
        impl Bytes for $kind {
            fn write(&self, out: &mut impl FnMut(u8)) {
                self.to_be_bytes().into_iter().for_each(out);
            }
            fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<$kind> {
                take(bytes).map(<$kind>::from_be_bytes)
            }
        }
    )*};
}
number!(u8, u32, u64, u128);

macro_rules! name {
    ($($kind:ident),*) => {$(
        impl Bytes for $kind {
            fn write(&self, out: &mut impl FnMut(u8)) {
                self.0.write(out);
            }
            fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<$kind> {
                Bytes::read(bytes).map($kind)
            }
        }
    )*};
}
name!(View, Actor, Request, Task, Step, Item);

impl Bytes for Address {
    fn write(&self, out: &mut impl FnMut(u8)) {
        self.0.write(out);
        self.1.write(out);
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Address> {
        Some(Address(Bytes::read(bytes)?, Bytes::read(bytes)?))
    }
}

impl Bytes for Number {
    fn write(&self, out: &mut impl FnMut(u8)) {
        self.get().to_bits().write(out);
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Number> {
        let bits = u64::read(bytes)?;
        // Only the form that `write` gives, or two forms would have two addresses for one event.
        Number::new(f64::from_bits(bits)).filter(|number| number.get().to_bits() == bits)
    }
}

impl<T: Bytes> Bytes for Option<T> {
    fn write(&self, out: &mut impl FnMut(u8)) {
        match self {
            None => out(0),
            Some(there) => {
                out(1);
                there.write(out);
            }
        }
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Option<T>> {
        match u8::read(bytes)? {
            0 => Some(None),
            1 => T::read(bytes).map(Some),
            _ => None,
        }
    }
}

impl<A: Bytes, B: Bytes> Bytes for (A, B) {
    fn write(&self, out: &mut impl FnMut(u8)) {
        self.0.write(out);
        self.1.write(out);
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<(A, B)> {
        Some((A::read(bytes)?, B::read(bytes)?))
    }
}

impl<T: Bytes> Bytes for List<T> {
    fn write(&self, out: &mut impl FnMut(u8)) {
        (self.len() as u32).write(out);
        self.iter().for_each(|item| item.write(out));
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<List<T>> {
        // Grows with what is really there, so a damaged count asks for no memory.
        let mut list = List::new();
        for _ in 0..u32::read(bytes)? {
            list.push(T::read(bytes)?);
        }
        Some(list)
    }
}

impl<T: Bytes + Copy + Default, const SIZE: usize> Bytes for [T; SIZE] {
    fn write(&self, out: &mut impl FnMut(u8)) {
        self.iter().for_each(|item| item.write(out));
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<[T; SIZE]> {
        let mut list = [T::default(); SIZE];
        for item in &mut list {
            *item = T::read(bytes)?;
        }
        Some(list)
    }
}

impl Bytes for String {
    fn write(&self, out: &mut impl FnMut(u8)) {
        (self.len() as u32).write(out);
        self.bytes().for_each(out);
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<String> {
        let mut text = Vec::new();
        for _ in 0..u32::read(bytes)? {
            text.push(bytes.next()?);
        }
        String::from_utf8(text).ok()
    }
}

impl Bytes for Property {
    fn write(&self, out: &mut impl FnMut(u8)) {
        out(match self {
            Property::Place => 0,
            Property::Model => 1,
            Property::Material => 2,
            Property::Name => 3,
            Property::There => 4,
        });
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Property> {
        Some(match u8::read(bytes)? {
            0 => Property::Place,
            1 => Property::Model,
            2 => Property::Material,
            3 => Property::Name,
            4 => Property::There,
            _ => return None,
        })
    }
}

impl Bytes for Register {
    fn write(&self, out: &mut impl FnMut(u8)) {
        match self {
            Register::File(path) => {
                out(0);
                path.write(out);
            }
            Register::Start => out(1),
            Register::Parameter { item, name } => {
                out(2);
                item.write(out);
                name.write(out);
            }
            Register::Property { item, property } => {
                out(3);
                item.write(out);
                property.write(out);
            }
            Register::Items => out(4),
        }
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Register> {
        Some(match u8::read(bytes)? {
            0 => Register::File(Bytes::read(bytes)?),
            1 => Register::Start,
            2 => Register::Parameter { item: Bytes::read(bytes)?, name: Bytes::read(bytes)? },
            3 => Register::Property { item: Bytes::read(bytes)?, property: Bytes::read(bytes)? },
            4 => Register::Items,
            _ => return None,
        })
    }
}

impl Bytes for Finish {
    fn write(&self, out: &mut impl FnMut(u8)) {
        self.colour.write(out);
        self.metalness.write(out);
        self.roughness.write(out);
        self.picture.map(|picture| (picture.content, (picture.scale, picture.turn))).write(out);
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Finish> {
        let (colour, metalness, roughness) = (Bytes::read(bytes)?, Bytes::read(bytes)?, Bytes::read(bytes)?);
        let picture: Option<(Address, (Number, Number))> = Bytes::read(bytes)?;
        let picture = picture.map(|(content, (scale, turn))| Picture { content, scale, turn });
        Some(Finish { colour, metalness, roughness, picture })
    }
}

impl Bytes for Value {
    fn write(&self, out: &mut impl FnMut(u8)) {
        match self {
            Value::Content(address) => {
                out(0);
                address.write(out);
            }
            Value::Text(text) => {
                out(1);
                text.write(out);
            }
            Value::Place(place) => {
                out(2);
                place.write(out);
            }
            Value::Finish(finish) => {
                out(3);
                finish.write(out);
            }
            Value::There => out(4),
        }
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Value> {
        Some(match u8::read(bytes)? {
            0 => Value::Content(Bytes::read(bytes)?),
            1 => Value::Text(Bytes::read(bytes)?),
            2 => Value::Place(Bytes::read(bytes)?),
            3 => Value::Finish(Bytes::read(bytes)?),
            4 => Value::There,
            _ => return None,
        })
    }
}

impl Bytes for Who {
    fn write(&self, out: &mut impl FnMut(u8)) {
        self.actor.write(out);
        self.request.write(out);
        self.task.write(out);
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Who> {
        Some(Who { actor: Bytes::read(bytes)?, request: Bytes::read(bytes)?, task: Bytes::read(bytes)? })
    }
}

impl Bytes for Origin {
    fn write(&self, out: &mut impl FnMut(u8)) {
        self.actor.write(out);
        self.request.write(out);
        self.task.write(out);
        self.step.write(out);
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Origin> {
        Some(Origin {
            actor: Bytes::read(bytes)?,
            request: Bytes::read(bytes)?,
            task: Bytes::read(bytes)?,
            step: Bytes::read(bytes)?,
        })
    }
}

impl<K: Bytes, V: Bytes> Bytes for Event<K, V> {
    fn write(&self, out: &mut impl FnMut(u8)) {
        out(FORMAT);
        self.follows.write(out);
        self.depth.write(out);
        self.view.write(out);
        self.origin.write(out);
        match &self.body {
            Body::Change { writes, reads } => {
                out(0);
                writes.write(out);
                reads.write(out);
            }
            Body::Mark(marks) => {
                out(1);
                marks.write(out);
            }
        }
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Event<K, V>> {
        if u8::read(bytes)? != FORMAT {
            return None;
        }
        Some(Event {
            follows: Bytes::read(bytes)?,
            depth: Bytes::read(bytes)?,
            view: Bytes::read(bytes)?,
            origin: Bytes::read(bytes)?,
            body: match u8::read(bytes)? {
                0 => Body::Change { writes: Bytes::read(bytes)?, reads: Bytes::read(bytes)? },
                1 => Body::Mark(Bytes::read(bytes)?),
                _ => return None,
            },
        })
    }
}

impl Bytes for End {
    fn write(&self, out: &mut impl FnMut(u8)) {
        match self {
            End::GivenUp => out(0),
            End::TakenInto(view) => {
                out(1);
                view.write(out);
            }
        }
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<End> {
        match u8::read(bytes)? {
            0 => Some(End::GivenUp),
            1 => Bytes::read(bytes).map(End::TakenInto),
            _ => None,
        }
    }
}

impl Bytes for Started {
    fn write(&self, out: &mut impl FnMut(u8)) {
        self.name.write(out);
        self.from.write(out);
        self.by.write(out);
        self.start.write(out);
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Started> {
        let (name, from) = (Bytes::read(bytes)?, Bytes::read(bytes)?);
        Some(Started { name, from, by: Bytes::read(bytes)?, start: Bytes::read(bytes)? })
    }
}

impl<K: Bytes, V: Bytes> Bytes for Record<K, V> {
    fn write(&self, out: &mut impl FnMut(u8)) {
        out(FORMAT);
        self.events.write(out);
        self.started.write(out);
        self.ended.write(out);
    }
    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Record<K, V>> {
        if u8::read(bytes)? != FORMAT {
            return None;
        }
        Some(Record { events: Bytes::read(bytes)?, started: Bytes::read(bytes)?, ended: Bytes::read(bytes)? })
    }
}

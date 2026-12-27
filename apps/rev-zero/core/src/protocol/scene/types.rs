//! What events are made of.

use super::list::List;

/// Half an address, or a name. The rules only ask whether two are the same, so the proofs take a byte.
#[cfg(not(kani))]
pub type Word = u128;
#[cfg(kani)]
pub type Word = u8;

/// The SHA-256 of an event's or a file's bytes, as two big-endian halves.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Address(pub Word, pub Word);

/// A version of a view, named by its newest event. `None` is the empty scene before the change that opens a project.
/// Two versions are only ever compared for being the same.
pub type Version = Option<Address>;

/// A view: a name for a version that moves on as events land in it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct View(pub Word);

/// One sitting of an agent on this device, or the person. A name is never used again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Actor(pub Word);

/// One message of the person with everything agents do for it, or one thing the person did by hand.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Request(pub Word);

/// The piece of work an ask is part of.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Task(pub Word);

/// What one press of Undo takes back.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Step(pub Word);

/// One thing in the scene.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Item(pub Word);

impl View {
    /// The main view. Every other view has a random name.
    pub const MAIN: View = View(0);
}

impl Actor {
    /// The person at the device.
    pub const PERSON: Actor = Actor(0);
}

impl Item {
    /// The item that shows the file the project starts in. Every other item has a random name.
    pub const FIRST: Item = Item(0);
}

/// One thing that can be given a value. Changes to different registers never collide.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Register {
    /// The text of a file, by its path in the project.
    File(String),
    /// The file the project starts in.
    Start,
    /// A control of an item, by the name its kernel gives it, such as `width` or `Core.cell`.
    Parameter { item: Item, name: String },
    Property { item: Item, property: Property },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Property {
    /// Where the item stands.
    Place,
    /// The model file it shows.
    Model,
    Material,
    Name,
    /// Whether it is in the scene.
    There,
}

/// A number as a value: two are the same exactly when their bits are.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Number(u64);

impl Number {
    /// `None` for what is no number. Zero has one form, so that a thing moved and put back reads as before.
    pub fn new(value: f64) -> Option<Number> {
        if !value.is_finite() {
            return None;
        }
        Some(Number(if value == 0.0 { 0 } else { value.to_bits() }))
    }

    pub fn get(self) -> f64 {
        f64::from_bits(self.0)
    }
}

/// What a register can hold. A register that nobody wrote, or that was set back, reads as unset, which is `None`.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Value {
    /// A file's content, by its address.
    Content(Address),
    /// A path, a name, or the literal of a parameter.
    Text(String),
    /// The first three rows of a transform in millimetres with Z up.
    Place([Number; 12]),
    Finish(Finish),
    /// The item is there.
    There,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Finish {
    /// Red, green and blue.
    pub colour: [Number; 3],
    pub metalness: Number,
    pub roughness: Number,
    pub picture: Option<Picture>,
}

/// A picture on a finish: its content, how large it lies and how far it is turned.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Picture {
    pub content: Address,
    pub scale: Number,
    pub turn: Number,
}

/// Who made an event, and what it belongs to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Origin {
    pub actor: Actor,
    pub request: Request,
    pub task: Option<Task>,
    pub step: Step,
}

/// A register with a value, or with `None` for unset.
pub type Entry<K, V> = (K, Option<V>);

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Body<K, V> {
    /// Gives registers values, all at once, each register at most once. `reads` are the registers it was worked out from.
    Change { writes: List<Entry<K, V>>, reads: List<K> },
    /// Says for changes how often each has now been undone or redone. A change counts while that number is even.
    Mark(List<(Address, u32)>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Event<K, V> {
    /// The newest event its author had on screen.
    pub follows: Version,
    /// Its place in the line: 1 for the first event.
    pub depth: u64,
    /// The view it landed in.
    pub view: View,
    pub origin: Origin,
    pub body: Body<K, V>,
}

impl<K: PartialEq, V> Event<K, V> {
    /// What the event gives a register, if it writes it: a value or unset.
    pub fn write(&self, register: &K) -> Option<&Option<V>> {
        match &self.body {
            Body::Change { writes, .. } => writes.iter().find(|(written, _)| written == register).map(|(_, value)| value),
            Body::Mark(_) => None,
        }
    }

    /// The number a mark gives a change, if it names it.
    pub fn mark(&self, change: Address) -> Option<u32> {
        match &self.body {
            Body::Change { .. } => None,
            Body::Mark(marks) => marks.iter().find(|(named, _)| *named == change).map(|(_, times)| *times),
        }
    }
}

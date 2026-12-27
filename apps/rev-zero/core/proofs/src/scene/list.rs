//! The list that the proofs give the scene's rules in place of `Vec`: a fixed number of places and no heap. It has what
//! the rules use of a `Vec`. A list that outgrows it fails the proof.

use std::iter::Flatten;
use std::slice::{Iter, IterMut};

pub const ROOM: usize = 4;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct List<T> {
    places: [Option<T>; ROOM],
    count: usize,
}

impl<T> List<T> {
    pub fn new() -> List<T> {
        List { places: [const { None }; ROOM], count: 0 }
    }

    pub fn push(&mut self, item: T) {
        assert!(self.count < ROOM);
        self.places[self.count] = Some(item);
        self.count += 1;
    }

    pub fn len(&self) -> usize {
        self.count
    }

    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    pub fn iter(&self) -> Flatten<Iter<'_, Option<T>>> {
        self.places.iter().flatten()
    }

    pub fn iter_mut(&mut self) -> Flatten<IterMut<'_, Option<T>>> {
        self.places.iter_mut().flatten()
    }
}

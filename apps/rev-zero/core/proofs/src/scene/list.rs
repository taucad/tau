//! The list that the proofs give the scene's rules in place of `Vec`: a fixed number of places and no heap. It has what
//! the rules use of a `Vec`. A list that outgrows it fails the proof.

pub const ROOM: usize = 4;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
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

    pub fn insert(&mut self, place: usize, item: T) {
        assert!(place <= self.count && self.count < ROOM);
        self.places[self.count] = Some(item);
        for later in (place..self.count).rev() {
            self.places.swap(later, later + 1);
        }
        self.count += 1;
    }

    pub fn len(&self) -> usize {
        self.count
    }

    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    pub fn get(&self, place: usize) -> Option<&T> {
        if place < ROOM { self.places[place].as_ref() } else { None }
    }

    pub fn iter(&self) -> Iter<'_, T> {
        Iter(self.places.iter())
    }

    pub fn iter_mut(&mut self) -> IterMut<'_, T> {
        IterMut(self.places.iter_mut())
    }
}

/// The items are at the front, so the first empty place ends the list.
pub struct Iter<'a, T>(std::slice::Iter<'a, Option<T>>);

impl<'a, T> Iterator for Iter<'a, T> {
    type Item = &'a T;

    fn next(&mut self) -> Option<&'a T> {
        self.0.next().and_then(Option::as_ref)
    }
}

pub struct IterMut<'a, T>(std::slice::IterMut<'a, Option<T>>);

impl<'a, T> Iterator for IterMut<'a, T> {
    type Item = &'a mut T;

    fn next(&mut self) -> Option<&'a mut T> {
        self.0.next().and_then(Option::as_mut)
    }
}

impl<T> IntoIterator for List<T> {
    type Item = T;
    type IntoIter = std::iter::Flatten<std::array::IntoIter<Option<T>, ROOM>>;

    fn into_iter(self) -> Self::IntoIter {
        self.places.into_iter().flatten()
    }
}

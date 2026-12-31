//! The lists that the proofs give the rules of the parts warehouse in place of a `Vec`: a fixed number of places and no heap, as the
//! scene's rules have it (`scene/list.rs`). They have what the rules use of a `Vec`, and one that outgrows them fails the proof.

/// Two lock files of four packages each.
const ROOM: usize = 8;

#[derive(Clone, Copy, Debug)]
pub struct Fixed<T> {
    places: [T; ROOM],
    count: usize,
}

pub type PartMarks = Fixed<bool>;
pub type PartPlaces = Fixed<usize>;

impl<T: Copy + Default> Fixed<T> {
    pub fn new() -> Self {
        Self { places: [T::default(); ROOM], count: 0 }
    }

    pub fn push(&mut self, item: T) {
        self.places[self.count] = item;
        self.count += 1;
    }

    pub fn len(&self) -> usize {
        self.count
    }
}

impl<T> std::ops::Index<usize> for Fixed<T> {
    type Output = T;

    fn index(&self, at: usize) -> &T {
        assert!(at < self.count);
        &self.places[at]
    }
}

impl<T> std::ops::IndexMut<usize> for Fixed<T> {
    fn index_mut(&mut self, at: usize) -> &mut T {
        assert!(at < self.count);
        &mut self.places[at]
    }
}

use crate::{Error, Kind, ObjectId, Result, Sha1};
use std::collections::HashMap;

/// An object's kind and content.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Object {
    pub kind: Kind,
    pub data: Vec<u8>,
}

impl Object {
    pub(crate) fn checked(self, id: &ObjectId, how: Sha1) -> Result<Self> {
        if ObjectId::compute(self.kind, &self.data, how)? == *id { Ok(self) } else { Err(Error::WrongHash) }
    }
}

/// Somewhere objects can be read from. What `read` returns has the hash it was asked for.
pub trait Objects: Sync {
    fn read(&self, id: &ObjectId) -> Result<Option<Object>>;

    fn contains(&self, id: &ObjectId) -> Result<bool> {
        Ok(self.read(id)?.is_some())
    }

    fn need(&self, id: &ObjectId) -> Result<Object> {
        self.read(id)?.ok_or(Error::Missing(*id))
    }

    /// Reads an object that must be of one kind.
    fn need_kind(&self, id: &ObjectId, kind: Kind) -> Result<Vec<u8>> {
        let object = self.need(id)?;
        if object.kind == kind { Ok(object.data) } else { Err(Error::Malformed("object kind")) }
    }
}

/// Objects in memory, such as those of a save that is not packed yet.
#[derive(Default)]
pub struct MemoryObjects(HashMap<ObjectId, Object>);

impl MemoryObjects {
    pub fn insert(&mut self, kind: Kind, data: Vec<u8>) -> ObjectId {
        let id = ObjectId::of(kind, &data);
        self.0.entry(id).or_insert(Object { kind, data });
        id
    }

    pub fn iter(&self) -> impl Iterator<Item = (&ObjectId, &Object)> {
        self.0.iter()
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl Objects for MemoryObjects {
    fn read(&self, id: &ObjectId) -> Result<Option<Object>> {
        Ok(self.0.get(id).cloned())
    }

    fn contains(&self, id: &ObjectId) -> Result<bool> {
        Ok(self.0.contains_key(id))
    }
}

/// Looks in the first, then in the second.
pub struct Overlay<'a>(pub &'a dyn Objects, pub &'a dyn Objects);

impl Objects for Overlay<'_> {
    fn read(&self, id: &ObjectId) -> Result<Option<Object>> {
        match self.0.read(id)? {
            Some(object) => Ok(Some(object)),
            None => self.1.read(id),
        }
    }

    fn contains(&self, id: &ObjectId) -> Result<bool> {
        Ok(self.0.contains(id)? || self.1.contains(id)?)
    }
}

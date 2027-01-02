//! What a project may say about a part that it did not make. Everything else is the part's own (D716).
//!
//! OpenUSD lets any file say anything about any prim. So each thing that a file says at or beneath a part is one opinion here,
//! and there is a list of those that are allowed. The same as `sealed` in `specs/warehouse-lean/Compose.lean`, where it is proved
//! that everything the list leaves out is then what the part says alone. Who said what is worked out in `warehouse/seal.rs`.

/// What an opinion is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartField<N> {
    Property(N),
    /// Which variant of a set is chosen.
    Selection,
    Active,
    Reference,
    /// A payload, an inherit or a specialise.
    OtherArcs,
    /// The schemas that are applied.
    Schemas,
    /// That the prim is there, and as what.
    Defines,
    /// Where it was moved from.
    Moved,
    Metadata(N),
}

/// What it says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartSaid {
    Value,
    /// One reference to a whole datasheet in `parts/`.
    Datasheet,
    /// The schema of a rigid body, added to those there are.
    RigidBody,
    /// A formula that a value follows.
    Formula,
    /// What only a datasheet says of a parameter, such as its ends or its unit.
    Declares,
    /// That there is no value.
    Block,
    /// Values over time.
    Samples,
    /// Anything else: a connection, a relationship, a reference to something that is no datasheet, another schema.
    Other,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartOpinion<N> {
    /// The package of the part said it, or one that this needs.
    pub inside: bool,
    /// It stands where the project's own files place the part, and is stronger than all that the package says.
    pub direct: bool,
    /// About a prim inside the part, and not the part itself.
    pub beneath: bool,
    /// The property is a parameter that the part declares.
    pub declared: bool,
    pub field: PartField<N>,
    pub said: PartSaid,
}

/// Whether a project may write this attribute on a prim inside a part from a library: its look, notes, and how far one of the
/// part's joints has gone. Which pieces the joint holds, about what line and between which ends stays the part's own.
pub fn part_inside_is_open(attribute: &[u8]) -> bool {
    is_look(attribute) || attribute == b"tau:joint:position"
}

fn is_look(attribute: &[u8]) -> bool {
    matches!(attribute, b"primvars:displayColor" | b"primvars:displayOpacity") || is_under(attribute, b"tau:note:")
}

/// Whether a project may write this property on the part itself, where `declared` says that it is one of its parameters: also
/// where it stands, whether it is seen, how it is made, where to buy it and how a trial holds it.
pub fn part_root_is_open(property: &[u8], declared: bool) -> bool {
    declared
        || is_look(property)
        || is_place(property)
        || matches!(property, b"xformOpOrder" | b"visibility" | b"tau:part:made")
        || matches!(property, b"physics:kinematicEnabled" | b"physics:rigidBodyEnabled" | b"physics:velocity" | b"physics:angularVelocity")
        || is_under(property, b"tau:supply:")
}

fn is_under(name: &[u8], space: &[u8]) -> bool {
    name.len() > space.len() && name.starts_with(space)
}

/// A step of the way to where the part stands.
fn is_place(property: &[u8]) -> bool {
    is_under(property, b"xformOp:")
}

/// What a field of a prim is about, by the name that OpenUSD has for it. `None` for one that only lists what lies below.
pub fn part_prim_field(name: &[u8]) -> Option<PartField<&[u8]>> {
    Some(match name {
        b"primChildren" | b"propertyChildren" | b"variantSetChildren" | b"variantChildren" => return None,
        b"specifier" | b"typeName" => PartField::Defines,
        b"variantSelection" => PartField::Selection,
        b"active" => PartField::Active,
        b"references" => PartField::Reference,
        b"payload" | b"inheritPaths" | b"specializes" => PartField::OtherArcs,
        b"apiSchemas" => PartField::Schemas,
        b"relocates" => PartField::Moved,
        other => PartField::Metadata(other),
    })
}

/// What a field of an attribute says beside that the attribute is there. A value and `customData` have to be looked into, so
/// what they say comes from the caller, and here it is `Value` and `Declares`.
pub fn part_property_says(name: &[u8]) -> PartSaid {
    match name {
        b"typeName" | b"custom" | b"variability" | b"default" => PartSaid::Value,
        b"timeSamples" | b"spline" => PartSaid::Samples,
        b"connectionPaths" | b"targetPaths" => PartSaid::Other,
        _ => PartSaid::Declares,
    }
}

/// Whether the list has a field at all.
fn is_open(one: &PartOpinion<impl AsRef<[u8]>>) -> bool {
    match (&one.field, one.beneath) {
        (PartField::Property(name), true) => part_inside_is_open(name.as_ref()),
        (_, true) => false,
        (PartField::Property(name), false) => part_root_is_open(name.as_ref(), one.declared),
        (PartField::Metadata(name), false) => matches!(name.as_ref(), b"displayName" | b"documentation"),
        (PartField::OtherArcs | PartField::Moved, false) => false,
        (PartField::Selection | PartField::Active | PartField::Reference | PartField::Schemas | PartField::Defines, false) => true,
    }
}

/// Whether an open field may say this.
fn may_say(one: &PartOpinion<impl AsRef<[u8]>>) -> bool {
    match (&one.field, one.said) {
        (PartField::Reference, said) => said == PartSaid::Datasheet,
        (PartField::Schemas, said) => said == PartSaid::RigidBody,
        (_, PartSaid::Value) => true,
        (PartField::Property(name), PartSaid::Formula) => !one.beneath && (one.declared || is_place(name.as_ref())),
        _ => false,
    }
}

/// Whether one opinion is allowed, whatever the others are.
pub fn part_opinion_ok(one: &PartOpinion<impl AsRef<[u8]>>) -> bool {
    one.inside || (one.direct && is_open(one) && may_say(one))
}

/// Whether a part is as its package has it but for what a project may say, by all that is said at and beneath it.
pub fn part_sealed<N: AsRef<[u8]>>(all: &[PartOpinion<N>]) -> bool {
    let (mut is_ok, mut references) = (true, 0);
    for one in all {
        is_ok &= part_opinion_ok(one);
        references += usize::from(!one.inside && matches!(one.field, PartField::Reference));
    }
    is_ok && references <= 1
}

//! Attributes of up to 26 bytes, which is more than the longest name in the rule, and up to four opinions.
//!
//! What the rule buys for any number of them is in `specs/warehouse-lean/Compose.lean` (`sealed_means_alone`).

use crate::any_below;
use crate::protocol::{
    PartField, PartOpinion, PartSaid, part_inside_is_open, part_opinion_ok, part_prim_field, part_property_says, part_root_is_open, part_sealed,
};
use PartField::{Active, Defines, Metadata, Moved, OtherArcs, Property, Reference, Schemas, Selection};

/// Nothing that says what a part is, what it weighs, where it is bought, where it stands, what fits on it or what its joints hold
/// is open.
#[kani::proof]
#[kani::unwind(28)]
fn a_project_changes_nothing_inside_a_part() {
    let bytes: [u8; 26] = kani::any();
    let name = &bytes[..any_below(27)];
    let closed: [&[u8]; 9] =
        [b"tau:part:", b"tau:supply:", b"tau:mate:", b"tau:material:", b"tau:joint:", b"physics:", b"xformOp", b"visibility", b"material:"];
    let which = any_below(closed.len());
    kani::assume(name.starts_with(closed[which]));
    assert!(part_inside_is_open(name) == (name == b"tau:joint:position"));
}

/// How far a joint has gone is said where the joint is, which is inside the part, and as a plain number.
#[kani::proof]
#[kani::unwind(28)]
fn a_joint_of_a_part_can_be_moved() {
    const POSITION: &[u8] = b"tau:joint:position";
    let said = any_said();
    assert!(part_opinion_ok(&theirs(true, Property(POSITION), said)) == (said == PartSaid::Value));
    assert!(!part_root_is_open(POSITION, false));
}

/// The colour, how clear it is and a note with a name are open, and a note without one is not.
#[kani::proof]
#[kani::unwind(28)]
fn the_look_and_notes_are_open() {
    assert!(part_inside_is_open(b"primvars:displayColor"));
    assert!(part_inside_is_open(b"primvars:displayOpacity"));
    let mut note = *b"tau:note:????";
    let length = any_below(5);
    for at in 0..length {
        note[9 + at] = kani::any();
    }
    assert!(part_inside_is_open(&note[..9 + length]) == (length > 0));
}

/// What a part is, what it weighs and what fits on it are its own on the part itself too: of `tau:part:` a project writes the
/// parameters that are declared and how it is made, and of physics only how a trial holds it.
#[kani::proof]
#[kani::unwind(28)]
fn a_project_says_nothing_of_what_a_part_is() {
    let bytes: [u8; 26] = kani::any();
    let name = &bytes[..any_below(27)];
    let closed: [&[u8]; 7] = [b"tau:part:", b"tau:mate:", b"tau:material:", b"tau:joint:", b"physics:", b"material:", b"inputs:"];
    let which = any_below(closed.len());
    kani::assume(name.starts_with(closed[which]));
    let held = name == b"tau:part:made"
        || name == b"physics:kinematicEnabled"
        || name == b"physics:rigidBodyEnabled"
        || name == b"physics:velocity"
        || name == b"physics:angularVelocity";
    assert!(part_root_is_open(name, false) == held);
    assert!(part_root_is_open(name, true));
}

/// Names that stand for every way through the rule.
const NAMES: [&[u8]; 8] = [
    b"tau:part:params:length",
    b"xformOp:translate",
    b"primvars:displayColor",
    b"tau:supply:shop:sku",
    b"tau:part:mpn",
    b"displayName",
    b"documentation",
    b"kind",
];
const LENGTH: &[u8] = NAMES[0];
const PLACE: &[u8] = NAMES[1];
const COLOUR: &[u8] = NAMES[2];
const SUPPLY: &[u8] = NAMES[3];
const NUMBER: &[u8] = NAMES[4];

fn any_said() -> PartSaid {
    use PartSaid::*;
    [Value, Datasheet, RigidBody, Formula, Declares, Block, Samples, Other][any_below(8)]
}

fn any_opinion() -> PartOpinion<&'static [u8]> {
    let name = NAMES[any_below(NAMES.len())];
    let field = match any_below(9) {
        0 => Property(name),
        1 => Selection,
        2 => Active,
        3 => Reference,
        4 => OtherArcs,
        5 => Schemas,
        6 => Defines,
        7 => Moved,
        _ => Metadata(name),
    };
    // The caller asks the datasheet, which declares only what is a parameter by its name.
    let declared = name == LENGTH && kani::any();
    PartOpinion { inside: kani::any(), direct: kani::any(), beneath: kani::any(), declared, field, said: any_said() }
}

/// The list of the decision, said again as a table.
fn allowed(one: &PartOpinion<&'static [u8]>) -> bool {
    if one.inside {
        return true;
    }
    if !one.direct {
        return false;
    }
    let plain = one.said == PartSaid::Value;
    let formula = one.said == PartSaid::Formula;
    match (one.beneath, one.field) {
        (true, Property(name)) => name == COLOUR && plain,
        (true, _) => false,
        (false, Property(name)) if name == LENGTH => one.declared && (plain || formula),
        (false, Property(name)) if name == PLACE => plain || formula,
        (false, Property(name)) => (name == COLOUR || name == SUPPLY) && plain,
        (false, Metadata(name)) => (name == NAMES[5] || name == NAMES[6]) && plain,
        (false, Selection | Active | Defines) => plain,
        (false, Reference) => one.said == PartSaid::Datasheet,
        (false, Schemas) => one.said == PartSaid::RigidBody,
        (false, OtherArcs | Moved) => false,
    }
}

/// An opinion from outside is allowed exactly when it is direct, about a field of the list, and says what that may hold.
#[kani::proof]
#[kani::unwind(28)]
fn an_opinion_is_held_to_the_list() {
    let one = any_opinion();
    assert!(part_opinion_ok(&one) == allowed(&one));
}

/// A part is sealed exactly when every opinion is allowed and at most one from outside is a reference. The names were looked at
/// above, so here they are one letter long, and `declared` alone opens a property.
#[kani::proof]
#[kani::unwind(28)]
fn sealed_is_the_list_and_one_reference() {
    let any = || {
        let field = [Reference, Active, OtherArcs, Property([b'a'])][any_below(4)];
        PartOpinion { inside: kani::any(), direct: kani::any(), beneath: kani::any(), declared: kani::any(), field, said: any_said() }
    };
    let all = [any(), any(), any(), any()];
    let all = &all[..any_below(5)];
    let (mut expected, mut references) = (true, 0);
    for one in all {
        expected &= part_opinion_ok(one);
        references += u8::from(!one.inside && one.field == Reference);
    }
    assert!(part_sealed(all) == (expected && references < 2));
}

const fn theirs(beneath: bool, field: PartField<&'static [u8]>, said: PartSaid) -> PartOpinion<&'static [u8]> {
    PartOpinion { inside: false, direct: true, beneath, declared: false, field, said }
}

const fn length(said: PartSaid) -> PartOpinion<&'static [u8]> {
    PartOpinion { declared: true, ..theirs(false, Property(LENGTH), said) }
}

/// The rows of `Compose.lean`.
#[kani::proof]
#[kani::unwind(28)]
fn every_way_in_that_was_tried() {
    use PartSaid::*;
    let refused = [
        theirs(false, Property(NUMBER), Value),
        theirs(true, Property(NUMBER), Value),
        theirs(true, Selection, Value),
        theirs(true, Active, Value),
        theirs(true, Defines, Value),
        theirs(true, Reference, Datasheet),
        theirs(false, Reference, Value),
        theirs(false, OtherArcs, Value),
        theirs(false, Schemas, Other),
        theirs(false, Property(SUPPLY), Formula),
        theirs(true, Property(COLOUR), Formula),
        length(Declares),
        theirs(false, Moved, Value),
        theirs(true, Moved, Value),
        theirs(true, Metadata(b"kind"), Value),
        length(Block),
        theirs(false, Property(PLACE), Samples),
        PartOpinion { direct: false, ..length(Value) },
    ];
    for one in refused {
        assert!(!part_opinion_ok(&one) && !part_sealed(&[one]));
    }
    assert!(!part_sealed(&[theirs(false, Reference, Datasheet), theirs(false, Reference, Datasheet)]));
    let mine = PartOpinion { inside: true, direct: false, ..theirs(true, Property(NUMBER), Value) };
    let good = [
        theirs(false, Defines, Value),
        theirs(false, Reference, Datasheet),
        theirs(false, Schemas, RigidBody),
        theirs(false, Selection, Value),
        length(Value),
        length(Formula),
        theirs(false, Property(PLACE), Formula),
        theirs(false, Property(SUPPLY), Value),
        theirs(false, Metadata(b"displayName"), Value),
        theirs(true, Property(COLOUR), Value),
        mine,
    ];
    assert!(part_sealed(&good));
}

/// Of the fields that a prim has in a file, only those that name what lies below say nothing, and every one that the rule does not
/// know is refused. No field of an attribute but its value and its type is a plain value.
#[kani::proof]
#[kani::unwind(28)]
fn a_field_that_nobody_knows_is_refused() {
    let bytes: [u8; 18] = kani::any();
    let name = &bytes[..any_below(19)];
    match part_prim_field(name) {
        None => assert!(name.ends_with(b"Children")),
        Some(Metadata(same)) => {
            assert!(same == name);
            let one = theirs_of(same);
            assert!(part_opinion_ok(&one) == (name == b"displayName" || name == b"documentation"));
        }
        Some(_) => {}
    }
    let plain = name == b"typeName" || name == b"custom" || name == b"variability" || name == b"default";
    assert!((part_property_says(name) == PartSaid::Value) == plain);
    assert!(part_property_says(name) != PartSaid::Formula);
}

fn theirs_of(name: &[u8]) -> PartOpinion<&[u8]> {
    PartOpinion { inside: false, direct: true, beneath: false, declared: false, field: Metadata(name), said: PartSaid::Value }
}

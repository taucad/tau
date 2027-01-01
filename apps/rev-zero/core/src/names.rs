//! Plain words for what a model's text calls things, and the few literals that a control reads and writes. Nobody should
//! have to read OpenSCAD.
//!
//! Nothing here decides: `protocol/literals.rs` says where a name is cut and what a text's marks mean. This holds the words
//! for OpenSCAD's own names, and writes numbers with four decimals.

use std::collections::HashSet;

use crate::protocol::{NameLetter, free_number, counts_places, name_letters, read_letters, write_letters};

/// The name, with a number when others have it, whatever their capitals: “Lid”, then “Lid 2”.
#[uniffi::export]
pub fn free_name(name: &str, taken: Vec<String>) -> String {
    let (wanted, taken): (String, HashSet<String>) = (name.to_lowercase(), taken.iter().map(|one| one.to_lowercase()).collect());
    let has = |number: u32| taken.contains(&if number == 1 { wanted.clone() } else { format!("{wanted} {number}") });
    let numbers: Vec<u32> = (1..=taken.len() as u32).filter(|number| has(*number)).collect();
    match free_number(&numbers) {
        1 => name.into(),
        number => format!("{name} {number}"),
    }
}

/// `hole_diameter` and `holeDiameter` both read “Hole diameter”.
#[uniffi::export]
pub fn name_words(name: &str) -> String {
    // A name with a space was written for people.
    if name.contains(' ') {
        return capital(name);
    }
    let mut words = String::with_capacity(name.len() + 4);
    let kind = |letter: char| match letter {
        '_' => NameLetter::Break,
        _ if letter.is_uppercase() => NameLetter::Capital,
        _ if letter.is_lowercase() => NameLetter::Small,
        _ => NameLetter::Other,
    };
    name_letters(name.trim_start_matches(['$', '_']).chars(), kind, |letter| match letter {
        Some(letter) => words.extend(letter.to_lowercase()),
        None => words.push(' '),
    });
    capital(&words)
}

fn capital(words: &str) -> String {
    let mut letters = words.chars();
    letters.next().map_or_else(String::new, |first| first.to_uppercase().chain(letters).collect())
}

/// In an assembly a value is named after its part, as in `Core.cell`. The group already says which part.
#[uniffi::export]
pub fn parameter_title(name: &str) -> String {
    name_words(name.split('.').rfind(|part| !part.is_empty()).unwrap_or(name))
}

/// What an assembly's part is called, and where it sits.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PartPlace {
    /// `None` for the whole assembly.
    pub title: Option<String>,
    pub place: String,
}

/// From a name such as `Arm/Wrist/Grip`. The first name is the whole assembly, which the title of the screen already says.
#[uniffi::export]
pub fn part_place(name: &str) -> PartPlace {
    let mut names: Vec<String> = name.split('/').filter(|part| !part.is_empty()).skip(1).map(name_words).collect();
    PartPlace { title: names.pop(), place: names.join(", ") }
}

/// What tells a part from all others where nothing else is said about it: "Link · Forearm" when the upper arm has a link
/// too, and only "Turret" when there is one. `None` for the whole assembly.
#[uniffi::export]
pub fn part_label(name: &str, all: Vec<String>) -> Option<String> {
    let own = part_place(name);
    let title = own.title?;
    let is_shared = all.iter().any(|other| other != name && part_place(other).title.as_ref() == Some(&title));
    Some(if is_shared && !own.place.is_empty() { format!("{title} · {}", own.place) } else { title })
}

/// Where the copies of a part sit. Many places are only counted.
#[uniffi::export]
pub fn part_places(names: Vec<String>) -> String {
    let mut seen = HashSet::new();
    let places = names.iter().map(|name| part_place(name).place);
    let places: Vec<String> = places.filter(|place| !place.is_empty() && seen.insert(place.clone())).collect();
    if counts_places(places.len()) { format!("{} places", places.len()) } else { places.join(" · ") }
}

/// What a step of a model does, as people say it.
#[uniffi::export]
pub fn operation_title(name: &str) -> String {
    match name {
        "cube" => "Box",
        "sphere" => "Ball",
        "cylinder" => "Cylinder",
        "polyhedron" => "Solid",
        "square" => "Rectangle",
        "circle" => "Circle",
        "polygon" => "Outline",
        "text" => "Text",
        "union" => "Join",
        "difference" => "Cut",
        "intersection" => "Overlap",
        "translate" => "Move",
        "rotate" => "Turn",
        "scale" | "resize" => "Resize",
        "mirror" => "Mirror",
        "color" => "Colour",
        "linear_extrude" => "Extrude",
        "rotate_extrude" => "Revolve",
        "hull" => "Wrap",
        "minkowski" | "offset" => "Round over",
        "for" | "intersection_for" => "Repeat",
        "if" | "else" => "Only when",
        _ => return name_words(name),
    }
    .into()
}

#[uniffi::export]
pub fn argument_title(name: &str) -> String {
    match name {
        "" => "When",
        "h" | "height" => "Height",
        "r" => "Radius",
        "r1" => "Bottom radius",
        "r2" => "Top radius",
        "d" => "Diameter",
        "d1" => "Bottom diameter",
        "d2" => "Top diameter",
        "v" => "By",
        "a" => "Angle",
        "c" => "Colour",
        "center" => "Centred",
        "$fn" => "Smoothness",
        "$fa" => "Smoothest angle",
        "$fs" => "Smallest detail",
        _ => return name_words(name),
    }
    .into()
}

// Literals.

#[uniffi::export]
pub fn literal_number(literal: &str) -> Option<f64> {
    literal.trim().parse().ok().filter(|number: &f64| number.is_finite())
}

/// The numbers of `[1, 2, 3]`. `None` when something else is in it, or nothing.
#[uniffi::export]
pub fn literal_numbers(literal: &str) -> Option<Vec<f64>> {
    let items = literal.trim().strip_prefix('[')?.strip_suffix(']')?;
    let numbers: Vec<f64> = items.split(',').filter(|item| !item.is_empty()).map(literal_number).collect::<Option<_>>()?;
    (!numbers.is_empty()).then_some(numbers)
}

#[uniffi::export]
pub fn literal_text(literal: &str) -> Option<String> {
    let text = literal.strip_prefix('"')?.strip_suffix('"')?;
    let mut read = String::with_capacity(text.len());
    read_letters(text.chars(), |letter| read.push(letter));
    Some(read)
}

#[uniffi::export]
pub fn written_text(text: &str) -> String {
    let mut written = "\"".to_owned();
    write_letters(text.chars(), |letter| written.push(letter));
    written + "\""
}

/// At most four decimals and never an exponent, which OpenSCAD accepts but people do not expect.
#[uniffi::export]
pub fn written_number(number: f64) -> String {
    let written = format!("{:.4}", (number * 10_000.0).round() / 10_000.0);
    match written.trim_end_matches('0').trim_end_matches('.') {
        "-0" => "0".into(),
        short => short.into(),
    }
}

#[uniffi::export]
pub fn written_numbers(numbers: Vec<f64>) -> String {
    format!("[{}]", numbers.into_iter().map(written_number).collect::<Vec<_>>().join(", "))
}

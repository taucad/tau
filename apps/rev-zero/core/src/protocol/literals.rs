//! How words stand in a text that has marks of its own: between quotes in a model, and as a link in an answer.

/// Words as they are written between quotes. A line cannot break there.
pub fn write_letters(letters: impl Iterator<Item = char>, mut put: impl FnMut(char)) {
    for letter in letters {
        if matches!(letter, '\\' | '"') {
            put('\\');
        }
        put(if letter == '\n' { ' ' } else { letter });
    }
}

/// The words that stand between quotes. Only the marks that `write_letters` writes are taken away, and any other is the
/// model's own.
pub fn read_letters(letters: impl Iterator<Item = char>, mut put: impl FnMut(char)) {
    let mut marked = false;
    for letter in letters {
        if marked && !matches!(letter, '\\' | '"') {
            put('\\');
        }
        marked = letter == '\\' && !marked;
        if !marked {
            put(letter);
        }
    }
    if marked {
        put('\\');
    }
}

/// The number that a link to a session ends with, and how long that end is. `rest` begins after `](#`. A number too large
/// for a session is still a link, which leads nowhere.
pub fn link_end(rest: &[u8]) -> Option<(Option<u32>, usize)> {
    let (mut number, mut length) = (Some(0_u32), 0);
    while length < rest.len() && rest[length].is_ascii_digit() {
        let digit = u32::from(rest[length] - b'0');
        number = number.and_then(|number| number.checked_mul(10)).and_then(|number| number.checked_add(digit));
        length += 1;
    }
    (length > 0 && length < rest.len() && rest[length] == b')').then_some((number, length + 1))
}

/// What a letter of a name is, as far as its words go.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum NameLetter {
    /// It stands between two words, and is not said.
    Break,
    Small,
    Capital,
    /// A digit, a mark, or a letter of a script without capitals.
    Other,
}

/// Cuts a name such as `hole_diameter` or `holeDiameter` into its words: `put` gets each letter in its order, and `None`
/// for a space. Each capital right after a letter with a case begins a word.
pub fn name_letters<Letter: Copy>(
    letters: impl Iterator<Item = Letter>,
    kind: impl Fn(Letter) -> NameLetter,
    mut put: impl FnMut(Option<Letter>),
) {
    let mut before = NameLetter::Break;
    for letter in letters {
        let this = kind(letter);
        if this == NameLetter::Break || (this == NameLetter::Capital && matches!(before, NameLetter::Small | NameLetter::Capital)) {
            put(None);
        }
        if this != NameLetter::Break {
            put(Some(letter));
        }
        before = this;
    }
}

/// Whether the places of a part's copies are only counted. Two of them can still be read.
pub fn counts_places(places: usize) -> bool {
    places > 2
}

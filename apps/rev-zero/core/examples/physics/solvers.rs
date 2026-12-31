//! The page that says what each solver takes, made from the rows that a model is handed over by.

use std::error::Error;
use std::fmt::Debug;
use std::path::Path;

use rev_zero_core::laws::{Also, By, Does, Row, Sees};
use rev_zero_core::world::TAKES;

const EVERY: [Does; 8] =
    [Does::Carries, Does::Answers, Does::AnswersBent, Does::Rubs, Does::Bounds, Does::Passes, Does::Gives, Does::Sets];

fn does(does: Does) -> &'static str {
    match does {
        Does::Carries => "`carries`",
        Does::Answers => "`responds`, by lines",
        Does::AnswersBent => "`responds`, by any curve",
        Does::Rubs => "`rubs`",
        Does::Bounds => "`bounds`",
        Does::Passes => "`passes`",
        Does::Gives => "`gives`",
        Does::Sets => "`sets`",
    }
}

fn sees(sees: Sees) -> &'static str {
    match sees {
        Sees::Own => "a number that the model keeps",
        Sees::Apart => "a way of a frame in another",
        Sees::Place => "a place of a point",
        Sees::Distance => "a distance",
        Sees::Along => "a length along a path",
        Sees::Wraps => "an angle round a region",
        Sees::Lean => "an angle between two axes",
        Sees::Gap => "a gap",
        Sees::Slip => "a slip",
        Sees::Slope => "a slope of a field",
        Sees::Level => "a value of a field",
    }
}

fn by(by: By) -> &'static str {
    match by {
        By::Steady => "steady",
        By::Clock => "by the time",
        By::Live => "from a person",
        By::Reads => "read from the model",
    }
}

fn also(also: Also) -> &'static str {
    match also {
        Also::Several => "several at once",
        Also::Sums => "sums",
        Also::LetsGo => "lets go",
        Also::Comes => "begins later",
    }
}

fn list<T: Copy + Debug>(all: &[T], word: fn(T) -> &'static str) -> String {
    all.iter().map(|one| word(*one)).collect::<Vec<_>>().join(", ")
}

fn rows(rows: &[Row]) -> String {
    let mut lines = vec![["Law", "On what", "Its numbers", "Also"].map(str::to_owned), ["", "", "", ""].map(str::to_owned)];
    for law in EVERY {
        let mut own = rows.iter().filter(|row| row.does == law).peekable();
        if own.peek().is_none() {
            lines.push([does(law).to_owned(), "not taken".to_owned(), String::new(), String::new()]);
        }
        lines.extend(own.map(|row| [does(law).to_owned(), list(row.sees, sees), list(row.by, by), list(row.also, also)]));
    }
    let wide: [usize; 4] = std::array::from_fn(|column| lines.iter().map(|line| line[column].chars().count()).max().unwrap_or(0));
    let text = |(index, line): (usize, &[String; 4])| {
        let cell = |column: usize| {
            let (fill, width) = (if index == 1 { "-" } else { " " }, wide[column]);
            format!("{}{}", line[column], fill.repeat(width - line[column].chars().count()))
        };
        format!("| {} |\n", [0, 1, 2, 3].map(cell).join(" | "))
    };
    lines.iter().enumerate().map(text).collect()
}

fn page() -> String {
    format!(
        "# What each solver takes\n\nMade by `cargo run --features physics --example physics -- solvers`. Do not edit it. The check of the examples fails when it is not what the program has.\n\nA model is handed to a solver whole or not at all, and what is not taken is named (`core/src/laws/takes.rs`, proved in `specs/physics/Solver.lean` and by Kani). A part in no row has no word in that solver. One in a row still has to stand with others as the solver's own things do, and the writer refuses it by name where it does not.\n\n## MuJoCo\n\n{}",
        rows(&TAKES)
    )
}

/// Whether the page is what the program has, or writes it.
pub fn solvers(is_told: bool) -> Result<bool, Box<dyn Error>> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/physics-solvers.md");
    if is_told {
        std::fs::write(&path, page())?;
    }
    Ok(std::fs::read_to_string(&path).is_ok_and(|text| text == page()))
}

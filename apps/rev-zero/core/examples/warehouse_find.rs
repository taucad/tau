//! Measures the search of the parts warehouse: how often the part that a question means comes first, and how often it is among
//! five (docs/decisions/warehouse.md, D722).
//!
//! `cargo run --release --example warehouse_find -- examples/warehouse-find/library.json <questions.json>… [--all]`
//!
//! The library is an index (`src/warehouse/index.rs`). The one beside this file is written from the list of the first hundred
//! parts: its pins are nought, so it is good for searching and for nothing else. A file of questions has groups by name, each a
//! list of `{ "q": "M3 hex nut", "want": ["iso-4032"] }`, where any one of `want` is right. `--all` also prints every answer.
//!
//! Last it measures the time of one search, over the library and over twenty copies of it under other ids.

use std::hint::black_box;
use std::time::Instant;

use rev_zero_core::warehouse::index::Index;
use rev_zero_core::warehouse::search::{Asked, Search};
use serde_json::Value;

const COPIES: usize = 20;

fn main() -> Result<(), String> {
    let (flags, files): (Vec<_>, Vec<_>) = std::env::args().skip(1).partition(|one| one.starts_with("--"));
    let [library, questions @ ..] = files.as_slice() else {
        return Err("Say which library.json, and which files of questions.".to_owned());
    };
    let index = Index::read(&read(library)?)?;
    let mut search = Search::default();
    search.put(&index);

    let mut asked = Vec::new();
    for file in questions {
        println!("{file}");
        let groups: Value = serde_json::from_str(&read(file)?).map_err(|error| format!("{file}: {error}"))?;
        let groups = groups.as_object().ok_or_else(|| format!("{file} has no groups."))?;
        for (group, questions) in groups.iter().filter_map(|(group, of)| Some((group, of.as_array()?))) {
            let (mut first, mut five, mut missed) = (0, 0, Vec::new());
            for one in questions {
                let query = one["q"].as_str().ok_or_else(|| format!("{file}: a question in {group} has no q."))?;
                let want: Vec<_> = one["want"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                let found = find(&search, query);
                let right = |part: &String| want.contains(&part.as_str());
                first += usize::from(found.first().is_some_and(right));
                if found.iter().any(right) {
                    five += 1;
                } else {
                    missed.push(format!("    missed: \"{query}\" wanted {want:?}, got {found:?}"));
                }
                if flags.iter().any(|flag| flag == "--all") {
                    println!("    {query}: {}", found.join(" "));
                }
                asked.push(query.to_owned());
            }
            let count = questions.len();
            println!("  {group}: first answer right {first} of {count}, right among five {five} of {count}");
            missed.iter().for_each(|line| println!("{line}"));
        }
    }

    time(&search, index.parts.len(), &asked);
    let mut large = Index { parts: Default::default(), ..index.clone() };
    for copy in 0..COPIES {
        large.parts.extend(index.parts.iter().map(|(id, part)| (format!("{id}-{copy}"), part.clone())));
    }
    let started = Instant::now();
    search.put(&large);
    println!("the words of {} parts are taken in within {:.1} ms", large.parts.len(), started.elapsed().as_secs_f64() * 1e3);
    time(&search, large.parts.len(), &asked);
    Ok(())
}

fn read(file: &str) -> Result<String, String> {
    std::fs::read_to_string(file).map_err(|error| format!("{file}: {error}"))
}

fn find(search: &Search, query: &str) -> Vec<String> {
    search.find(&Asked { query, limit: Some(5), ..Asked::default() }).into_iter().map(|found| found.part).collect()
}

/// The mean and the longest over all questions, each asked twenty times.
fn time(search: &Search, parts: usize, asked: &[String]) {
    const TIMES: u32 = 20;
    let each: Vec<f64> = asked.iter().map(|query| {
        let started = Instant::now();
        (0..TIMES).for_each(|_| drop(black_box(find(search, black_box(query)))));
        started.elapsed().as_secs_f64() * 1e6 / f64::from(TIMES)
    }).collect();
    if !each.is_empty() {
        let mean = each.iter().sum::<f64>() / each.len() as f64;
        println!("one search over {parts} parts: {mean:.0} µs on average, {:.0} µs at most", each.iter().copied().fold(0.0, f64::max));
    }
}

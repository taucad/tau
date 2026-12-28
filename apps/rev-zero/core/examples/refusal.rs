//! Reads requests the way the app does and says which it refuses, one a line: `Weapon<tab>words`, or `-` for none.
//!
//! `--digest WORD` prints how a word is written in the list of insults.

use std::io::BufRead;

use rev_zero_core::{refusal_digest, refusal_of_request};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if let [flag, word] = arguments.as_slice()
        && flag == "--digest"
    {
        println!("{:#018x}", refusal_digest(word));
        return Ok(());
    }
    for line in std::io::stdin().lock().lines() {
        let words = line?;
        println!("{}\t{words}", refusal_of_request(words.clone()).map_or("-".into(), |r| format!("{r:?}")));
    }
    Ok(())
}

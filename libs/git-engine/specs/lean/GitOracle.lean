import GitPrograms

/-!
Prints what a corpus file asks for: `rules` is the Rust, `trial` a Rust test that runs every rule, and `answers`
what the model answers to the same questions. The crate reads the `.expected` files where they are, so
`formal check --tier lean` fails when the Rust is not what these rules give.
-/
open GitRules

def rulesHeading : String :=
  "//! The rules of the Git server and of a device that saves to it.\n//!\n//! Generated from `GitRules.lean`, where they are explained and proved. Do not edit: change the Lean file and run\n//! `node libs/git-engine/scripts/generate.ts`.\n\n#![allow(clippy::all, clippy::pedantic, clippy::nursery, unused_parens)]\n\n"

def trialHeading : String :=
  "//! Runs every rule on the inputs the model was run on. Generated, as `rules.expected` is.\n\n#![allow(clippy::all, clippy::pedantic, clippy::nursery)]\n\nuse tau_git_rules::*;\n\nfn mix(sum: u64, value: u64) -> u64 {\n    (sum * 1000003 + value + 1) % 2147483647\n}\n\n#[test]\nfn the_rust_answers_as_the_model_does() {\n    let mut answers = String::new();\n"

def main (arguments : List String) : IO UInt32 := do
  let request ← IO.FS.readFile (arguments.headD "")
  match request.trimAscii.toString with
  | "rules" => IO.print (rulesHeading ++ rustTypes ++ "\n" ++ String.intercalate "\n" (allRules.map Rule.rust))
  | "trial" =>
    IO.print (trialHeading ++ String.join (allRules.map Rule.trial) ++ "    assert_eq!(answers, include_str!(\"answers.expected\"));\n}\n")
  | "answers" => IO.print (String.join (allRules.map Rule.answer))
  | other => IO.eprintln s!"no such request: {other}"; return 1
  return 0

//! When an earlier answer may stand in for running a program again.
//!
//! A plan depends on its files only through what it asked of them. So a plan is reused exactly
//! when every question it asked would get the same answer now, "there is no such file" included:
//! creating a file that was missing must run the plan again. The app runs these functions and
//! `proofs/` checks the same source. The module has no dependencies so the prover can read it.

/// Write down what a program was told when it asked about `path`. One build reads from one frozen
/// set of files, so a second question about the same path has the same answer and is not kept.
pub(crate) fn note<P: PartialEq, S>(asked: &mut Vec<(P, S)>, path: P, answer: S) {
    if !asked.iter().any(|(earlier, _)| *earlier == path) {
        asked.push((path, answer));
    }
}

/// Whether every question would get the same answer now.
pub(crate) fn unchanged<P, S: PartialEq>(asked: &[(P, S)], now: impl Fn(&P) -> S) -> bool {
    asked.iter().all(|(path, then)| now(path) == *then)
}

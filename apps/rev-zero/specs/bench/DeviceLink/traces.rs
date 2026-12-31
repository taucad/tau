// Written by traces.py, with TLC. Never by hand.
// Of the model 6cb1f1b431f80d5a83b2f0ce8c820f716a335c606da40582209814a2fab89cb3.

use super::*;

const SUM_P: Sum = [1; 16];
const SUM_Q: Sum = [2; 16];

pub const STOPS_BY_ITSELF: &[Moment] = &[
        // Connect
        Moment { did: Did::Connect, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: None, armed_for: SUM_P, air: &[] },
        // Allow
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: None, armed_for: SUM_P, air: &[] },
        // TakeProgram
        Moment { did: Did::Program, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // Tick
        Moment { did: Did::Tick, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // Hear
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // AskToMove
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, true)] },
        // Heart
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, true), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // TakeArm
        Moment { did: Did::Take(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }), mode: Mode::Armed, session: 2, tick: 1, lease: 3, last: 1, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, true)] },
        // TakeBeat
        Moment { did: Did::Take(Frame { session: 2, counter: 2, answers: 1, what: What::Beat }), mode: Mode::Armed, session: 2, tick: 1, lease: 3, last: 2, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // Tick
        Moment { did: Did::Tick, mode: Mode::Armed, session: 2, tick: 2, lease: 2, last: 2, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // Tick
        Moment { did: Did::Tick, mode: Mode::Armed, session: 2, tick: 3, lease: 1, last: 2, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // Tick
        Moment { did: Did::Tick, mode: Mode::Armed, session: 2, tick: 4, lease: 0, last: 2, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // Tick
        Moment { did: Did::Tick, mode: Mode::Safe, session: 2, tick: 5, lease: 0, last: 2, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
];

pub const SECOND_ARM: &[Moment] = &[
        // Connect
        Moment { did: Did::Connect, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: None, armed_for: SUM_P, air: &[] },
        // Allow
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: None, armed_for: SUM_P, air: &[] },
        // TakeProgram
        Moment { did: Did::Program, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // Tick
        Moment { did: Did::Tick, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // Hear
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // AskToMove
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, true)] },
        // Heart
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, true), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // TakeBack
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, true), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false), (Frame { session: 2, counter: 3, answers: 0, what: What::Stop }, true)] },
        // Allow
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, true), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false), (Frame { session: 2, counter: 3, answers: 0, what: What::Stop }, true)] },
        // AskToMove
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, true), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false), (Frame { session: 2, counter: 3, answers: 0, what: What::Stop }, true), (Frame { session: 2, counter: 4, answers: 1, what: What::Arm(SUM_P) }, true)] },
        // TakeArm
        Moment { did: Did::Take(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }), mode: Mode::Armed, session: 2, tick: 1, lease: 3, last: 1, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, true), (Frame { session: 2, counter: 3, answers: 0, what: What::Stop }, true), (Frame { session: 2, counter: 4, answers: 1, what: What::Arm(SUM_P) }, false)] },
        // TakeStop
        Moment { did: Did::Take(Frame { session: 2, counter: 3, answers: 0, what: What::Stop }), mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 3, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false), (Frame { session: 2, counter: 3, answers: 0, what: What::Stop }, true), (Frame { session: 2, counter: 4, answers: 1, what: What::Arm(SUM_P) }, true)] },
        // TakeArm
        Moment { did: Did::Take(Frame { session: 2, counter: 4, answers: 1, what: What::Arm(SUM_P) }), mode: Mode::Armed, session: 2, tick: 1, lease: 3, last: 4, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false), (Frame { session: 2, counter: 3, answers: 0, what: What::Stop }, true), (Frame { session: 2, counter: 4, answers: 1, what: What::Arm(SUM_P) }, false)] },
];

pub const NEW_LINK: &[Moment] = &[
        // Connect
        Moment { did: Did::Connect, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: None, armed_for: SUM_P, air: &[] },
        // Allow
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: None, armed_for: SUM_P, air: &[] },
        // TakeProgram
        Moment { did: Did::Program, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // Tick
        Moment { did: Did::Tick, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // Hear
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // AskToMove
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, true)] },
        // Heart
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, true), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // TakeArm
        Moment { did: Did::Take(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }), mode: Mode::Armed, session: 2, tick: 1, lease: 3, last: 1, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, true)] },
        // Connect
        Moment { did: Did::Connect, mode: Mode::Idle, session: 3, tick: 0, lease: 0, last: 0, holds: None, armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // Allow
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 3, tick: 0, lease: 0, last: 0, holds: None, armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // TakeProgram
        Moment { did: Did::Program, mode: Mode::Idle, session: 3, tick: 0, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // Tick
        Moment { did: Did::Tick, mode: Mode::Idle, session: 3, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // Hear
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 3, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false)] },
        // AskToMove
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 3, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false), (Frame { session: 3, counter: 1, answers: 1, what: What::Arm(SUM_P) }, true)] },
        // TakeArm
        Moment { did: Did::Take(Frame { session: 3, counter: 1, answers: 1, what: What::Arm(SUM_P) }), mode: Mode::Armed, session: 3, tick: 1, lease: 3, last: 1, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 1, what: What::Beat }, false), (Frame { session: 3, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false)] },
];

pub const ANOTHER_PROGRAM: &[Moment] = &[
        // Connect
        Moment { did: Did::Connect, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: None, armed_for: SUM_P, air: &[] },
        // Allow
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: None, armed_for: SUM_P, air: &[] },
        // TakeProgram
        Moment { did: Did::Program, mode: Mode::Idle, session: 2, tick: 0, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // Tick
        Moment { did: Did::Tick, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // Hear
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[] },
        // AskToMove
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 0, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, true)] },
        // TakeArm
        Moment { did: Did::Take(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }), mode: Mode::Armed, session: 2, tick: 1, lease: 3, last: 1, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false)] },
        // Edit
        Moment { did: Did::Nothing, mode: Mode::Armed, session: 2, tick: 1, lease: 3, last: 1, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 0, what: What::Stop }, true)] },
        // Allow
        Moment { did: Did::Nothing, mode: Mode::Armed, session: 2, tick: 1, lease: 3, last: 1, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 0, what: What::Stop }, true)] },
        // TakeStop
        Moment { did: Did::Take(Frame { session: 2, counter: 2, answers: 0, what: What::Stop }), mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 2, holds: Some(SUM_P), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 0, what: What::Stop }, true)] },
        // TakeProgram
        Moment { did: Did::Program, mode: Mode::Idle, session: 2, tick: 1, lease: 0, last: 2, holds: Some(SUM_Q), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 0, what: What::Stop }, true)] },
        // Tick
        Moment { did: Did::Tick, mode: Mode::Idle, session: 2, tick: 2, lease: 0, last: 2, holds: Some(SUM_Q), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 0, what: What::Stop }, true)] },
        // Hear
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 2, lease: 0, last: 2, holds: Some(SUM_Q), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 0, what: What::Stop }, true)] },
        // AskToMove
        Moment { did: Did::Nothing, mode: Mode::Idle, session: 2, tick: 2, lease: 0, last: 2, holds: Some(SUM_Q), armed_for: SUM_P, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 0, what: What::Stop }, true), (Frame { session: 2, counter: 3, answers: 2, what: What::Arm(SUM_Q) }, true)] },
        // TakeArm
        Moment { did: Did::Take(Frame { session: 2, counter: 3, answers: 2, what: What::Arm(SUM_Q) }), mode: Mode::Armed, session: 2, tick: 2, lease: 3, last: 3, holds: Some(SUM_Q), armed_for: SUM_Q, air: &[(Frame { session: 2, counter: 1, answers: 1, what: What::Arm(SUM_P) }, false), (Frame { session: 2, counter: 2, answers: 0, what: What::Stop }, true), (Frame { session: 2, counter: 3, answers: 2, what: What::Arm(SUM_Q) }, false)] },
];

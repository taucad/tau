//! Puts several things into one world, for a scene that is tried or shared as a whole. Nothing here decides: it counts bodies,
//! joints and tendons on from those that are there, and moves places to where the thing stands.

use super::{GuideKind, Hold, Pair, Pose, PullOn, Route, World};

/// Puts one world into another, where its item stands.
pub fn join(all: &mut World, mut one: World, place: &Pose, prefix: &str) {
    let (bodies, joints) = (all.bodies.len(), all.joints.len());
    let slashed = format!("{prefix}/");
    // A path begins with a slash, and the name of a file does not.
    let named = |name: &mut String| name.insert_str(0, if prefix.is_empty() || name.starts_with('/') { prefix } else { &slashed });
    let moved = |pair: &mut Pair| pair.iter_mut().flatten().for_each(|body| *body += bodies);
    if bodies == 0 && all.softs.is_empty() {
        (all.step, all.gravity) = (one.step, one.gravity);
    }
    all.step = all.step.min(one.step);
    for body in &mut one.bodies {
        named(&mut body.name);
        body.place = place.after(&body.place);
    }
    for joint in &mut one.joints {
        named(&mut joint.name);
        joint.carrier = joint.carrier.map(|body| body + bodies);
        joint.body += bodies;
        joint.after = joint.after.map(|joint| joint + joints);
        (joint.at, joint.axis) = (place.apply(joint.at), place.turned(joint.axis));
    }
    for tie in &mut one.ties {
        named(&mut tie.name);
        match &mut tie.hold {
            Hold::Follow { joint, leader, .. } => {
                *joint += joints;
                *leader += joints;
            }
            Hold::Meet { bodies, at } | Hold::Weld { bodies, at } => {
                moved(bodies);
                *at = place.apply(*at);
            }
            Hold::Hinge { bodies, at, axis } => {
                moved(bodies);
                (*at, *axis) = (place.apply(*at), place.turned(*axis));
            }
            Hold::Reach { bodies, points, .. } => {
                moved(bodies);
                *points = points.map(|point| place.apply(point));
            }
        }
    }
    for soft in &mut one.softs {
        named(&mut soft.name);
        soft.place = place.after(&soft.place);
        soft.held.iter_mut().for_each(|held| held.body += bodies);
    }
    all.softs.append(&mut one.softs);
    let shifted = |body: &mut Option<usize>| *body = body.map(|body| body + bodies);
    for tendon in &mut one.tendons {
        named(&mut tendon.name);
        match &mut tendon.route {
            Route::Winds(on) => on.iter_mut().for_each(|(joint, _)| *joint += joints),
            Route::Through(strands) => {
                for guide in strands.iter_mut().flat_map(|strand| &mut strand.guides) {
                    shifted(&mut guide.body);
                    match &mut guide.kind {
                        GuideKind::Point(at) => *at = place.apply(*at),
                        GuideKind::Round { place: stands, side, .. } => {
                            *stands = place.after(stands);
                            if let Some(side) = side {
                                shifted(&mut side.body);
                                side.at = place.apply(side.at);
                            }
                        }
                    }
                }
            }
        }
    }
    for pull in &mut one.pulls {
        named(&mut pull.name);
        match &mut pull.on {
            PullOn::Tendon(on) => *on += all.tendons.len(),
            PullOn::Joint(on) => *on += joints,
        }
    }
    for servo in &mut one.servos {
        named(&mut servo.name);
        servo.joint += joints;
    }
    all.servos.append(&mut one.servos);
    all.tendons.append(&mut one.tendons);
    all.pulls.append(&mut one.pulls);
    all.bodies.append(&mut one.bodies);
    all.joints.append(&mut one.joints);
    all.ties.append(&mut one.ties);
    all.apart.extend(one.apart.iter().map(|pair| pair.map(|body| body + bodies)));
}

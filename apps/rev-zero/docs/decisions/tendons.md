# Decisions: tendons and muscles

A hand that is moved by its tendons and an elbow that is moved by its muscles, both in `content/examples`. `scripts/limbs.py` writes their assemblies, and names the source of each size.

## D342: Where a tendon runs is worked out from its measured lever arm

Papers give how far a tendon runs from the middle of a joint, and not where its pulleys are. A lever arm decides everything about how a finger moves, so the script starts from it and finds the pulleys, or the thickness of the roller, that give it. They are moved apart until they do not pass each other when the joint is fully bent. A finger's tendon crosses up to three joints, and its path is one line from the forearm to the last bone.

Measured with MuJoCo 4.2, one joint at a time over the range that the source gives. A tendon has to run by its lever arm times the angle, within 10%:

| What                                                        | Result                              |
| ----------------------------------------------------------- | ----------------------------------- |
| How far each tendon runs at each joint                      | 91 of 91 within 10%, the worst 9.9% |
| Which joints move, and which way, when one tendon is pulled | as anatomy says for 36 of 36        |

Sources: bones from Buryanov and Kotiuk 2010; the index finger's lever arms from Lee and others 2014, after An 1983, and the other fingers scaled from it, as Mirakhorlo and others 2018 found the same curves in all four; the wrist from Garland and others 2018; forces from Holzbaur and others 2005; the stiffness of tendon, 660 MPa, from Weber and others 2015.

Chosen, because no open source was found: most lever arms of the thumb, the forces and sizes of the small muscles in the hand, most cross-sections of tendons, and the springs that bring a loose finger back. The hand has no hood over the backs of its fingers: the extensor is one cord, and the small muscles end on their own.

## D343: A muscle is MuJoCo's own, and pulls hardest at the length of its fibres

Each of the seven muscles of the elbow has its force, the length of its fibres and its lever arm from Holzbaur and others 2005. MuJoCo's muscle needs the whole path to be tendon and fibre together, so the tendon has the length that is left when the fibres are at their best. The angle at which that is so is chosen: 50° to 60° for those that bend the arm, 90° for the triceps. A stretched muscle pulls back at most 0.4 of its force, where MuJoCo's usual value is 1.3, because otherwise the triceps holds a loose arm straight.

Measured: each muscle's greatest active force and the length at which it has it are within 10% of the source, and so is each mean lever arm. Together they bend the arm with at most 81 N m, at 64°, and straighten it with 43 N m, at 90°.

## D344: The core draws a tendon from its path, and it keeps its volume

USD has no shape for a tendon, only its path (`mjc:path`). `core/src/usd/tendons.rs` makes a cord along it, wherever the joints have put its points: straight between two, soft where it bends, and round on a roller. `tau:tendon:area` is its cross-section, in the file's unit of length. A tendon without one is not drawn, and the model says so. `tau:muscle:volume` and `tau:muscle:tendonLength` make its beginning a muscle, which swells as it shortens.

Which points its triangles join is decided in `core/src/usd/skin.rs` and proved in `core/proofs`: each corner is a point of the cord. In the solver a tendon weighs nothing and touches nothing, so the reader passes its shape by.

A USDZ keeps the path of a tendon, a rope or a spring, and other programs show nothing for it. So the export puts the shape that the core draws beside it, as `GeneratedTendon_` and its name, with its material. It is beside the tendon and not in it, because a program that does not know the type may pass over all that is in it. Elsewhere the shape stays as it is when a joint moves. The core passes it by when it reads such a file, and draws the tendon from its path. In all nine examples that have one, the corners are where the app has them, also with two in a scene and one of them turned.

A cord has as many points in every pose, closest where it bends most. So while something is tried, `Drawn::follow` puts the same points where the bodies have carried its path, with the code that draws it under a slider. The solver's own path would not do: it has only the two points where a cord touches and leaves a roller, and a line between them runs through it.

A pull is a force, and the whole of it reaches the bone. The stretch of the tendon, which is force times length over stiffness times cross-section, changes how it looks and not where the finger ends up. At the greatest pull of a finger's flexor it is about 1%. A tendon as a spring of its own would need far smaller steps in time for the same end.

Bones are touched as their hulls, and the post of the elbow is not touched at all: its hull would hold the arm.

Muscles lie on the bone, as soft things do, and their simple shape runs a little into it. The assistant's check of parts that run into each other names these places as doubtful.

## A finger pulls a tendon

While gravity is on, a finger takes hold of a tendon or a muscle as it does of a part, and its joints move. A tendon can only pull, so the way the finger goes does not matter, only how far: three tenths of the tendon's length pull with all that the tendon can take, and half as far with a quarter of it. A few newtons bend a finger. Many more bend the wrist too, because these tendons pass it and nothing else holds it. `trial_tendon_pull` decides it, and is proved never to pull harder, or the other way. The number at the finger is the pull on the bone. A cord that nothing in the file pulls, such as a rope between two parts, cannot be taken hold of.

Measured with the real solver: each of the 36 tendons of the hand moves the joints anatomy says, and the muscles of the elbow bend or stretch it. At 20 mm the deep flexor of the index finger pulls with 5 N and bends it all the way, and the wrist by 9°.

# Decisions: the library of exact models

Exact models are scripts over Replicad, which is a library over OpenCascade. What those two do cannot be proved from here. So what they are known to do wrong is mended in one place, and `core/replicad/examples/mends.rs` compares what they answer with what they answer when asked another way.

## D605: Drawings are joined by OpenCascade, and what a shape was made from stays as it is

Replicad joins, cuts and crosses two flat drawings by walking along their outlines. Of 1,200 random pairs it got about 40 wrong, mostly without a word: a stroke that shares an edge with another, a drawing with a hole, and now and then two that only cross. The walk is asked only where no outline meets another. Everything else is done with thin plates, which takes about 12 ms for a pair and not 1.

Merging the faces of a result wrote helper curves into the round faces of the shapes it came from. The next result made from one of those was wrong: a cylinder that was used twice had two thirds more volume. OpenCascade calls the mode safe in which it does so. Now it gets edges of its own for round faces (`core/replicad/cpp/simplify.hpp`).

The same held for a compound that got more pieces, and for a face that got more holes. The engine goes on from the smaller one that it remembers, and OpenCascade writes the next piece into that very shape. A compound inside another refused it, and one that had only been moved had five pieces where it was made with two, without a word. Now a shape that something else was made from stays with it, and the larger one is built from its pieces again (`take` in `core/replicad/cpp/bind.hpp`). Wires and solids were never wrong, because asking their builder for the result already moves it on.

A rounded corner may take all of an edge. That failed with a message about JavaScript.

A hole that lies beside all others is put beside them. It was compared with each of them, and each of those with every other, so 200 holes cut one by one took 24 s. They take about 1 s.

The mends of Replicad are a patch over the package (`core/replicad/js/replicad.patch`), as those of OpenCascade are, until a release of the library has them. The name of the kernel says that it is mended, so nothing made before is shown for something made now.

## D606: A name that does not exist says so, and a mistake inside the library is not passed on as it is

A script that imports what a module does not have got `undefined`, and failed later at another place with “fuseAll is not a function”. Now the use of such a name says which module lacks it and, for a method, what it is a method of. A type may be imported like a value, so the import alone is no mistake. A script that asks a whole module whether it has something still gets an answer.

When the library fails over its own variables, their names tell nobody anything. The message says that the call failed and what is mostly the reason. A mistake in the script's own text keeps its words, because they name what is written there.

## D1013: A cut or a join that loses faces which nothing reached has failed

A cut or a join changes only what the other shapes reach. OpenCascade breaks that where faces lie almost on each other, and says that all went well. The heads of twelve screws lay across the line where the flat side of a pylon goes over into a curved one. Cutting them away took 272,455 of its 272,588 cm³ and left 1,755 walls inside that bound nothing. The next step, making triangles for a measurement, filled such a wall again for each piece of its rim. It took 1.5 s for each of 1,436 pieces, up to eleven times over, and heard no request to stop. So one measurement held up every thread of a project for good.

After each cut and join, every face that lies outside the boxes of all other shapes has to be in the result, as itself or as what became of it (`lost` in `core/replicad/cpp/simplify.hpp`). If one is missing, the step fails with its line and what to do. This never refuses a right result, because no right result loses such a face. It does not find every wrong one: a cut that changes nothing passes, and so does a mistake close to the tool. For the 18 examples and parts that build without the app's libraries, all shapes and triangles are the same as before, and the time is within what it varies by.

A shape can still hold walls inside, from a file or from a step that is no cut or join. They get no triangles, because they bound nothing.

That a job ends is not promised by this. A limit on every job does that, and is a piece of its own.

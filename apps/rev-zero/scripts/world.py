#!/usr/bin/env python3
"""Reads each file of core/examples/world, runs it in MuJoCo and compares what it does with a formula.

Also looks at what is shared: the one file for MuJoCo has to be the same model, and in the USDZ both sides of every joint
have to be at one place, as OpenUSD's own reader sees them.

    pip install mujoco==4.2.0 usd-core
    scripts/world.py            every file
    scripts/world.py hinge      one of them
"""
import math
import pathlib
import subprocess
import sys
import tempfile
import warnings

import mujoco
import numpy
from pxr import Gf, Usd, UsdGeom, UsdPhysics

core = pathlib.Path(__file__).resolve().parent.parent / "core"
folder = core / "examples/world"
G = 9.81


# What the reader has to say about a file, and says about no other.
TOLD = {
    "pinned": ["it is drawn into /World/Block and has no joint"],
    "unheard": [
        "/World/Ball: physics:velocity has no effect here",
        "/World/Steel: physics:staticFriction has no effect here",
        "/World/Neck and 1 more: drive:angular:physics:stiffness has no effect here",
        "/World/Lid: drive:angular:physics:targetPosition changes over time, and that is not followed",
    ],
}
# What is not written at all, and every piece of the reason that has to be told.
REFUSED = {
    "stubborn": ["/World/Servo", "a greatest force of 2 N·m.", "/World/Slides", "a greatest force of 3 N and a speed of 50 mm/s"]
}


class Run:
    def __init__(self, name, out):
        self.model = mujoco.MjModel.from_xml_path(str(out / "model.xml"))
        self.data = mujoco.MjData(self.model)
        mujoco.mj_forward(self.model, self.data)

    def go(self, seconds, watch=None):
        end = self.data.time + seconds
        while self.data.time < end - 1e-9:
            mujoco.mj_step(self.model, self.data)
            if watch:
                watch()
        return self

    def at(self, body):
        return self.data.body(f"/World/{body}").xpos * 1e3

    def joint(self, name):
        return self.data.joint(f"/World/{name}")

    def degrees(self, name):
        return math.degrees(self.joint(name).qpos[0])


def fall(run):
    speeds = [0]
    block = run.data.body("/World/Block")
    run.go(0.1105, lambda: speeds.append(-block.cvel[5]))
    yield "speed as it lands, m/s", max(speeds), math.sqrt(2 * G * 0.06), 0.02
    # How high it gets depends on where in a step it lands, so this is the mean over a few drops.
    heights = []
    for more in numpy.linspace(0, 0.003, 24):
        mujoco.mj_resetData(run.model, run.data)
        run.data.qpos[2] += more
        run.go(0.1155)
        top = [0]
        run.go(0.12, lambda: top.append(run.at("Block")[2] - 10))
        heights.append(max(top) / (1 + more / 0.06))
    yield "height of the bounce, mm", numpy.mean(heights), 60 * 0.5**2, 2
    run.go(1)
    yield "height at rest, mm", run.at("Block")[2], 10, 0.05
    yield "weight, g", run.model.body("/World/Block").mass[0] * 1e3, 188.4, 0.01


def hinge(run):
    fastest = [0]
    run.go(1, lambda: fastest.append(abs(run.joint("Hinge").qvel[0])))
    # The bar is 10 mm thick, which adds a little to what a thin rod has.
    yield "greatest speed, rad/s", max(fastest), math.sqrt(G * 0.2 / ((0.2**2 + 0.01**2) / 12 + 0.01)), 0.02


def hung(run):
    fastest = [0]
    run.go(1, lambda: fastest.append(abs(run.joint("Hinge/Turn").qvel[0])))
    arm, bar = 0.1025, 0.195
    yield "greatest speed, rad/s", max(fastest), math.sqrt(2 * G * arm / ((bar**2 + 0.01**2) / 12 + arm**2)), 0.02


def stop(run):
    run.go(3)
    yield "angle at rest, degrees", run.degrees("Hinge"), 30, 0.1


def ways(run):
    # A plate that is free to slide along X and Y and to turn about Z, with a spring for each, and with its two sides apart and
    # turned at the start. Springs of 20 and 40 N/m, and a pull of 9.81 m/s2
    # along X and Y at once, as the file says. The turn has nothing that drives it but its target, 40 degrees.
    run.go(6)
    mass = 0.2
    side = 9.81 / math.sqrt(2)
    ground = [mass * side / k * 1e3 for k in (20, 40)]
    here, other = run.at("Plate"), run.at("Other")
    turn = lambda name: math.degrees(2 * math.atan2(*run.data.body(f"/World/{name}").xquat[[3, 0]]))
    return [
        ("way along X, mm", here[0], ground[0], 0.1),
        ("way along Y, mm", here[1], ground[1], 0.1),
        ("way up, mm", here[2], 50, 0.01),
        ("turn about Z, degrees", turn("Plate"), 40, 0.1),
        ("way of the other along X, mm", other[0] - 500, mass * side / 30 * 1e3, 0.1),
        ("way of the other along Y, mm", other[1], mass * side / 30 * 1e3, 0.1),
        ("turn of the other, degrees", turn("Other"), -40, 0.1),
    ]


def spring(run):
    run.go(6)
    mass = 0.05**3 * 7850
    yield "travel, mm", run.joint("Spring").qpos[0] * 1e3, -mass * G / 1000 * 1e3, 0.02


def motor(run):
    run.go(2)
    yield "speed, degrees/s", math.degrees(run.joint("Turns").qvel[0]), 90, 0.5
    yield "angle of the weak one, degrees", run.degrees("Lifts"), 45, 0.1


def ball(run):
    run.joint("Ball").qvel[0] = 0.5
    run.go(4)
    up = run.data.body("/World/Bar").xmat.reshape(3, 3)[2, 2]
    yield "lean, degrees", math.degrees(math.acos(up)), 40, 0.5


def fixed(run):
    apart = lambda: run.data.body("/World/Near").xmat.reshape(3, 3).T @ (run.at("Far") - run.at("Near"))
    before = apart()
    run.go(2)
    yield "drop of the far block, mm", 30 - run.at("Far")[2], 0, 0.1
    yield "shift between the two, mm", numpy.linalg.norm(apart() - before), 0, 0.001


def pinned(run):
    before = run.at("Pin") - run.at("Block")
    yield "ways the pin can move against the block", run.model.body("/World/Pin").dofnum[0], 0, 0
    yield "ways the rider can move", run.model.body("/World/Rider").dofnum[0], 6, 0
    run.go(2)
    yield "drop, mm", -run.at("Block")[2], 30, 1
    turned = run.data.body("/World/Block").xmat.reshape(3, 3) @ before
    yield "shift of the pin, mm", numpy.linalg.norm(run.at("Pin") - run.at("Block") - turned), 0, 0.001


def rests(run):
    yield "weight, g", run.model.body("/World/Block").mass[0] * 1e3, 374.4, 0.01
    run.go(6)
    fastest = [0]
    run.go(2, lambda: fastest.append(abs(run.data.qvel).max()))
    yield "height at rest, mm", run.at("Block")[2], -30, 0.1
    yield "greatest speed at rest", max(fastest), 0, 1e-4


def cup(run):
    start = run.at("Box")[2]
    run.go(3)
    yield "height of the cube, mm", run.at("Cube")[2], 8, 0.1
    yield "drop of the box, mm", start - run.at("Box")[2], 0, 0.1


def distance(run):
    run.go(3)
    yield "depth, mm", -numpy.linalg.norm(run.at("Block")), -100, 0.2


def gears(run):
    run.go(2)
    crank, output = run.joint("Crank").qpos[0], run.joint("Output").qpos[0]
    yield "turned by the small one, degrees", math.degrees(crank), 360, 4
    yield "ratio", output / crank, -0.5, 0.0005


def loop(run):
    run.go(2)
    # Where the spring and the weight of the bars are even: two of them at half the height, and the top one at all of it.
    lean = math.radians(30)
    for _ in range(50):
        lean = math.radians(30) + 2 * 0.0785 * G * 0.1 * math.sin(lean) / (0.1 * math.degrees(1))
    yield "lean of the first, degrees", run.degrees("A"), math.degrees(lean), 0.2
    top = run.data.body("/World/Top").xmat.reshape(3, 3)
    yield "slope of the top, degrees", math.degrees(math.asin(top[2, 0])), 0, 0.1
    yield "length of the closing hinge, mm", numpy.linalg.norm(run.at("Right") - run.at("Left")), 100, 0.1


def pins(run):
    run.go(2)
    yield "lean of the first, degrees", run.degrees("A"), 0, 0.1
    # The hinge is held in two points of its axis.
    force = run.data.efc_force[:3] + run.data.efc_force[3:6]
    yield "force in the closing hinge, N", numpy.linalg.norm(force), 1.5 * 0.0785 * G, 0.01


def breaks(run):
    run.go(1)
    yield "constraints that hold it", run.model.neq, 1, 0
    yield "force in the clip, N", numpy.linalg.norm(run.data.efc_force[:3]), 0.05**3 * 7850 * G, 0.05


def slope(run):
    start = {name: run.at(f"Tilted/{name}").copy() for name in ("Slides", "Stays", "Passes")}
    gone = lambda name: numpy.linalg.norm(run.at(f"Tilted/{name}") - start[name])
    run.go(0.5)
    lean = math.radians(20)
    # Its own friction and that of the slope count alike.
    pull = math.sin(lean) - math.sqrt(0.3 * 0.4) * math.cos(lean)
    yield "way of the slippery one, mm", gone("Slides"), 0.5 * G * pull * 0.25 * 1e3, 1
    yield "way of the other, mm", gone("Stays"), 0, 0.1
    run.go(9.5)
    yield "way of the other in 10 s, mm", gone("Stays"), 0, 1
    yield "the third is through", float(run.at("Tilted/Passes")[2] < run.at("Tilted/Stays")[2] - 10), 1, 0


def mass(run):
    body = run.model.body("/World/Body")
    yield "weight, g", body.mass[0] * 1e3, 250, 0.001
    yield "centre, mm", run.data.body("/World/Body").xipos[2] * 1e3, 10, 0.001
    turned = numpy.zeros(9)
    mujoco.mju_quat2Mat(turned, body.iquat)
    whole = turned.reshape(3, 3) @ numpy.diag(body.inertia) @ turned.reshape(3, 3).T * 1e6
    for axis, value in zip("xyz", (200, 100, 250)):
        yield f"inertia about {axis}, kg mm²", whole["xyz".index(axis)]["xyz".index(axis)], value, 0.001


def units(run):
    run.go(3)
    yield "weight of the bar, g", run.model.body("/World/Bar").mass[0] * 1e3, 157, 0.01
    lean = 0
    for _ in range(50):
        lean = 0.157 * G * 0.1 * math.cos(lean)
    # The wall turns against the bar as far as the bar does against the wall, the other way.
    yield "angle of the hinge, degrees", run.degrees("Hinge"), math.degrees(lean), 0.1
    yield "height of the bar's middle, mm", run.at("Bar")[2], -100 * math.sin(lean), 0.1
    yield "speed of the block, m/s", run.data.body("/World/Block").cvel[5], -0.05**3 * 7850 * G / 20, 0.001


def pulled(run, name, amount, seconds=1.0):
    """Pulls slowly up to an amount and stays there."""
    start, before = run.data.time, run.data.actuator(f"/World/{name}").ctrl[0]

    def more():
        share = min(1, (run.data.time - start) / seconds)
        run.data.actuator(f"/World/{name}").ctrl[0] = before + (amount - before) * share

    run.go(1.5 * seconds, more)


def tackle(run):
    run.data.actuator("/World/Hand").ctrl[0] = 1.2 * G / 2
    run.go(0.1)
    yield "speed of the load, m/s", run.joint("Lifts").qvel[0], 0.2 * G * 0.1, 0.002
    yield "speed of the one, m/s", run.joint("OneFalls").qvel[0], -0.4 * G * 0.1, 0.005
    yield "speed of the two, m/s", run.joint("TwoFalls").qvel[0], 0.2 * G * 0.1, 0.005


def bollard(run):
    run.go(0.3)
    more = math.exp(0.3 * math.pi)
    yield "way of the 2 kg, mm", run.joint("HoldsHeavyFalls").qpos[0] * 1e3, 0, 0.2
    yield "speed of the 3 kg, m/s", run.joint("SlipsHeavyFalls").qvel[0], -G * (3 - more) / (3 + more) * 0.3, 0.01


def bent(run):
    for name, amount in (("Block", 6), ("Flap", 0.3), ("Weight", -8)):
        pulled(run, f"Pulls{name}", amount, 0.2)
        pulled(run, f"Pulls{name}", 0, 0.2)
    run.go(1)
    yield "what stays of 12 mm, with 4 to give, mm", run.joint("Slides").qpos[0] * 1e3, 8, 0.1
    yield "what stays of 30°, with 10 to give, degrees", run.degrees("Turns"), 20, 0.5
    yield "what stays of 12 mm of string, with 5 to give and a weight on it, mm", run.joint("Falls").qpos[0] * 1e3, -7 - 0.1 * G, 0.1


def winds(run):
    pulled(run, "Hand", 2)
    yield "angle of the drum, degrees", run.degrees("Turns"), 2 * 0.015 / 0.002, 0.02
    yield "way of the slider, mm", run.joint("Slides").qpos[0] * 1e3, -2, 0.01


def muscle(run):
    yield "pull at rest, N", -run.data.actuator_force[0], 0, 0.1
    pulled(run, "Biceps", 1)
    yield "pull, N", -run.data.actuator_force[0], 50, 0.2


def sticks(run):
    run.go(0.3)
    yield "way of the light one, mm", run.at("Light")[2] + 9.99, 0, 0.1
    yield "the heavy one is gone", float(run.at("Heavy")[2] < -100), 1, 0
    # Then a slowly growing pull, on top of its weight.
    pull = 0
    ball = run.model.body("/World/Light").id
    while run.at("Light")[2] > -11 and pull < 10:
        pull += 0.02
        run.data.xfrc_applied[ball][2] = -pull
        run.go(0.01)
    yield "force that pulls the light one off, N", pull + 0.2 * G, 5, 0.5


def soft(run, name):
    """The points of a soft part, in metres, and which of them can move."""
    index = mujoco.mj_name2id(run.model, mujoco.mjtObj.mjOBJ_FLEX, f"/World/{name}")
    first = run.model.flex_vertadr[index]
    span = slice(first, first + run.model.flex_vertnum[index])
    return run.data.flexvert_xpos[span], run.model.flex_vertbodyid[span]


def tip(points, bodies, start, model):
    """How much higher the free end is than at the start, in metres, and how far it is from the last point that is held."""
    end = start[:, 0] > start[:, 0].max() - 1e-6
    held = [x for x, body in zip(start[:, 0], bodies) if body >= 0 and not model.body_dofnum[body]]
    return (points[end, 2] - start[end, 2]).mean(), start[:, 0].max() - (max(held) if held else 0)


def sags(run):
    starts = {name: soft(run, name)[0].copy() for name in ("Bar", "Strip", "Wire")}
    run.go(1.5)
    for name, high, young, shape in (("Bar", 10, 2e8, 1), ("Strip", 1, 2e9, 1), ("Wire", 1, 2e9, 0.75)):
        # The weight of a metre over the stiffness, which is 12 / (E h²) for a bar and 16 / (E d²) for a rod.
        ratio = 1200 * G * 12 / (young * (high * 1e-3) ** 2) / shape
        down, length = tip(*soft(run, name), starts[name], run.model)
        wanted = ratio * length**4 / 8 * 1e3
        yield f"how far the end of the {name.lower()} sags, mm", -down * 1e3, wanted, 0.08 * wanted

    points, _ = soft(run, "Span")
    # Held at both ends, 83.3 mm apart.
    wanted = 1200 * G * 16 / (2e9 * 1e-3**2) * 0.0833**4 / 384 * 1e3
    yield "how far the wire between two posts sags, mm", (0.1 - points[:, 2].min()) * 1e3, wanted, 0.08 * wanted


def creases(run):
    points, bodies = soft(run, "Strip")
    start = points.copy()
    end = bodies[start[:, 0] > start[:, 0].max() - 1e-6]
    began, lead, forces = run.data.time, 300, []

    def bend():
        """Pulls the end down with a spring for 0.8 s, and lets go."""
        time = run.data.time - began
        high, _ = tip(points, bodies, start, run.model)
        push = lead * (-0.06 * min(1, time / 0.5) - high) - 0.1 * run.data.cvel[end, 5].mean() if time < 0.8 else 0
        run.data.xfrc_applied[end, 2] = push / len(end)
        forces.append(-push)

    run.go(0.8, bend)
    held, length = tip(points, bodies, start, run.model)
    force = forces[-10]
    run.go(0.8, bend)
    left, _ = tip(points, bodies, start, run.model)
    back = force * length**3 / (3 * 7e10 * 20e-3 * 1e-9 / 12) * 1e3
    yield "how far it springs back, mm", (left - held) * 1e3, back, 0.15 * back
    yield "it stays bent, by mm", -left * 1e3, -held * 1e3 - back, 0.15 * back


def squeezed(run):
    points, _ = soft(run, "Foam")
    top, bottom = points[:, 2] > points[:, 2].max() - 1e-6, points[:, 2] < points[:, 2].min() + 1e-6
    heights, sinks = [], []

    def watch():
        sinks.append(-points[bottom, 2].mean() * 1e3)
        heights.append(points[top, 2].mean() * 1e3 + sinks[-1])

    run.go(1)
    run.go(0.5, watch)
    wanted = 120 * 80 * 13 * 7.85e-6 * G * 0.03 / (4e4 * 0.1 * 0.06) * 1e3
    yield "how much thinner the foam is, mm", 30 - numpy.mean(heights), wanted, 0.08 * wanted
    yield "how far it is in the ground, mm", numpy.mean(sinks), 0, 0.05


def stands(run):
    points, _ = soft(run, "Foil")
    run.go(0.3)
    middle = run.at("Block")
    under = numpy.abs(points[:, :2] * 1e3 - middle[:2]).max(axis=1) < 10
    yield "height of the block over the foil under it, mm", middle[2] - 5 - points[under, 2].mean() * 1e3, 0.05, 0.15


def shared(out):
    """What is wrong with the files for other people."""
    one, other = (mujoco.MjModel.from_xml_path(str(out / name)) for name in ("model.xml", "shared.xml"))
    if (one.nq, one.ngeom, one.nmeshvert, one.nu) != (other.nq, other.ngeom, other.nmeshvert, other.nu):
        yield "shared.xml is another model"
    if not numpy.allclose(one.body_mass, other.body_mass) or not numpy.allclose(one.geom_pos, other.geom_pos, atol=1e-7):
        yield "shared.xml weighs something else"
    stage = Usd.Stage.Open(str(out / "shared.usdz"))
    places = UsdGeom.XformCache()
    for prim in stage.Traverse():
        joint = UsdPhysics.Joint(prim)
        if not joint or prim.IsA(UsdPhysics.DistanceJoint):
            continue
        # The sides of a joint of no kind are apart along its free ways.
        if prim.GetTypeName() == "PhysicsJoint":
            continue
        sides = []
        for body, at, turn in (
            (joint.GetBody0Rel(), joint.GetLocalPos0Attr(), joint.GetLocalRot0Attr()),
            (joint.GetBody1Rel(), joint.GetLocalPos1Attr(), joint.GetLocalRot1Attr()),
        ):
            on = body.GetTargets()
            place = places.GetLocalToWorldTransform(stage.GetPrimAtPath(on[0])) if on else Gf.Matrix4d(1)
            name = prim.GetAttribute("physics:axis").Get() or "X"
            way = Gf.Rotation(Gf.Quatd(turn.Get())).TransformDir(Gf.Vec3d(*(float(name == axis) for axis in "XYZ")))
            sides.append((place.Transform(Gf.Vec3d(at.Get())), place.TransformDir(way).GetNormalized()))
        (at, way), (there, other_way) = sides
        apart = there - at
        if prim.IsA(UsdPhysics.PrismaticJoint):
            apart -= way * (apart * way)
        if apart.GetLength() * UsdGeom.GetStageMetersPerUnit(stage) > 1e-6 or way * other_way < 0.99999:
            yield f"in shared.usdz the two sides of {prim.GetName()} are not at one place"


def unheard(run):
    # What has no effect is told, and the rest of the file is as it would be without it.
    yield "weight of the ball, g", run.model.body("/World/Ball").mass[0] * 1e3, 7850 * 4 / 3 * math.pi * 0.01**3 * 1e3, 0.5


def main():
    subprocess.run(["cargo", "build", "--quiet", "--example", "world"], cwd=core, check=True)
    said = []
    mujoco.set_mju_user_warning(lambda text: said.append(text.decode() if isinstance(text, bytes) else text))
    warnings.simplefilter("always")
    failed = False
    for file in sorted(folder.glob("*.usda")):
        name = file.stem
        if sys.argv[1:] and name not in sys.argv[1:]:
            continue
        said.clear()
        with tempfile.TemporaryDirectory() as out, warnings.catch_warnings(record=True) as heard:
            made = subprocess.run(
                [core / "target/debug/examples/world", folder, file.name, out], capture_output=True, text=True, check=False
            )
            print(name)
            problems = [line.strip() for line in made.stdout.splitlines() if line.startswith("  !")]
            if name in REFUSED:
                missing = [piece for piece in REFUSED[name] if piece not in made.stderr]
                print(f"  {made.stderr.strip()}")
                if missing or not made.returncode or any(pathlib.Path(out).iterdir()):
                    failed = True
                    print(f"  WRONG  it is written, or nothing said {missing}")
                continue
            if made.returncode:
                failed = True
                print(f"  WRONG  {made.stderr.strip()}")
                continue
            for what, found, wanted, band in globals()[name](Run(name, pathlib.Path(out))):
                is_right = band < 0 or abs(found - wanted) <= band
                failed |= not is_right
                print(f"  {'' if is_right else 'WRONG  '}{what}: {found:.4g}, and by the formula {wanted:.4g}")
            for told in TOLD.get(name, []):
                if not any(told in problem for problem in problems):
                    failed = True
                    print(f"  WRONG  nothing said that {told}")
                problems = [problem for problem in problems if told not in problem]
            for problem in problems + list(shared(pathlib.Path(out))) + said + [str(entry.message) for entry in heard]:
                failed = True
                print(f"  WRONG  {problem}")
    sys.exit(failed)


if __name__ == "__main__":
    main()

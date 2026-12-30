#!/usr/bin/env python3
"""Writes the hand that is moved by its tendons and the elbow that is moved by its muscles, in content/examples.

Bones, tendons and pulleys come from the tables below, each with its source. What a source gives is how far a tendon
runs from the middle of a joint. Where its pulleys have to be for that is worked out here, so change a table and run
this again; never edit skeleton.usda or tendons.usda by hand. Usage: scripts/limbs.py (needs nothing but Python).

Metres, kilograms and seconds. A finger's own space has Z along the bone, Y to its back and X towards the thumb.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from math import acos, atan2, cos, hypot, pi, radians, sin, sqrt, tan
from pathlib import Path

EXAMPLES = Path(__file__).parent.parent / "content/examples"

# --- What is known -------------------------------------------------------------------------------------------------

# Bone lengths in mm, from the palm outwards. Means of 66 adults: Buryanov and Kotiuk, Int. J. Morphol. 28(3), 2010.
BONES = {
    "Thumb": (46.22, 31.57, 21.67),
    "Index": (68.12, 39.78, 22.38, 15.82),
    "Middle": (64.60, 44.63, 26.33, 17.40),
    "Ring": (58.00, 41.37, 25.65, 17.30),
    "Little": (53.69, 32.74, 18.11, 15.96),
}
# How thick the index finger is at its three joints, in mm: An 1983, as given by Lee et al., Ann. Biomed. Eng. 2014.
# The other fingers are scaled by the length of their proximal bone, to the power of a half.
THICK = (15.57, 7.57, 5.58)

# Lever arms at the joints of the index finger, in mm. Positive bends the finger or moves it towards the thumb.
# Lee et al. 2014, table 2; at the middle joint An 1983 as quoted there. The other fingers are scaled like THICK:
# Mirakhorlo et al. 2018 found the same curves in all four.
#                                   knuckle  middle   end   sideways at the knuckle
ARMS = {
    "deep_flexor": (11.6, 7.9, 4.1, 0.0),
    "surface_flexor": (12.3, 6.2, None, 1.7),
    "extensor": (-6.7, -2.8, -2.1, 0.0),
    "lumbrical": (3.0, -1.9, -1.0, 5.7),
    "thumbward_interosseous": (5.9, None, None, 5.5),
    "littleward_interosseous": (3.6, None, None, -6.0),
}
# The angles over which those are means, in degrees.
OVER = ((0, 90), (0, 90), (0, 50))

# Greatest force in N and lever arm at the wrist in mm: Holzbaur et al., Ann. Biomed. Eng. 33(6), 2005, table 1.
FORCE = {
    "deep_flexor": {"Index": (68.3, 13), "Middle": (81.7, 13), "Ring": (64.1, 13), "Little": (79.7, 12)},
    "surface_flexor": {"Index": (61.2, 15), "Middle": (91.0, 15), "Ring": (57.9, 15), "Little": (16.5, 16)},
    "extensor": {"Index": (18.3, -16), "Middle": (35.3, -15), "Ring": (34.0, -14), "Little": (13.1, -11)},
}
# The small muscles inside the hand have no force in that table. These are of the right order, and chosen.
SMALL = {"lumbrical": 6.0, "thumbward_interosseous": 25.0, "littleward_interosseous": 20.0}

# How much muscle there is, in cm³, and how much of the path after it is tendon, in mm. Chosen too.
FLESH = {"lumbrical": (0.7, 68), "thumbward_interosseous": (1.3, 17), "littleward_interosseous": (1.1, 17)}

# Wrist: greatest force in N (Holzbaur 2005), and the lever arms in mm for bending towards the palm and for tilting
# towards the thumb, measured by tendon excursion: Garland et al. 2018, PMC5793998.
WRIST = {
    "Wrist_flexor_thumbward": (74.0, 12.2, 10.2),
    "Wrist_flexor_littleward": (128.9, 11.3, -11.7),
    "Wrist_extensor_long": (304.9, -6.6, 17.2),
    "Wrist_extensor_short": (100.5, -10.8, 10.0),
    "Wrist_extensor_littleward": (93.2, -4.0, -23.7),
}

# Tendon: Weber et al., J. Hand Surg. Eur. 40(7), 2015, the younger group.
YOUNG, STRENGTH, STRETCH = 660e6, 64.7e6, 0.14
TENDON_DENSITY = 1120.0
BONE_DENSITY = 1900.0

# --- What is chosen ------------------------------------------------------------------------------------------------

UP = 0.128  # the wrist above the table
FLOOR = 0.0135  # where the tendons come out of the stand
# Where the metacarpals begin and end from side to side, how far to the back their heads are, in mm.
PALM = {"Index": (15, 24.5, 0.0, 31), "Middle": (4, 5.5, 1.5, 33), "Ring": (-7, -13, 0.5, 31), "Little": (-17, -28, -3, 28)}
# Springs that bring a loose finger back, in N m per radian, and the damping, in N m s per radian.
SPRING = {"knuckle": (0.05, 1.5e-3), "side": (0.08, 1.5e-3), "middle": (0.03, 6e-4), "end": (0.015, 2e-4), "wrist": (0.6, 0.02)}
# Cross-sections in mm².
AREA = {"deep_flexor": 10.6, "surface_flexor": 8.0, "extensor": 4.0, "lumbrical": 3.0, "thumbward_interosseous": 4.0,
        "littleward_interosseous": 4.0, "Wrist": 15.3, "Thumb": 7.0}

# --- Sums ----------------------------------------------------------------------------------------------------------

Vector = tuple[float, float, float]


def plus(a: Vector, b: Vector, times: float = 1.0) -> Vector:
    return (a[0] + b[0] * times, a[1] + b[1] * times, a[2] + b[2] * times)


def cross(a: Vector, b: Vector) -> Vector:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def dot(a: Vector, b: Vector) -> float:
    return sum(x * y for x, y in zip(a, b))


def unit(a: Vector) -> Vector:
    size = sqrt(dot(a, a))
    return (a[0] / size, a[1] / size, a[2] / size)


@dataclass
class Frame:
    """A place, and where its X, Y and Z point."""

    at: Vector
    x: Vector = (1, 0, 0)
    y: Vector = (0, 1, 0)
    z: Vector = (0, 0, 1)

    @staticmethod
    def along(at: Vector, z: Vector, back: Vector) -> Frame:
        z = unit(z)
        y = unit(plus(back, z, -dot(back, z)))
        return Frame(at, cross(y, z), y, z)

    def out(self, p: Vector) -> Vector:
        return tuple(self.at[i] + p[0] * self.x[i] + p[1] * self.y[i] + p[2] * self.z[i] for i in range(3))

    def into(self, p: Vector) -> Vector:
        d = plus(p, self.at, -1)
        return (dot(d, self.x), dot(d, self.y), dot(d, self.z))

    def within(self, other: Frame) -> Frame:
        """This frame as `other` sees it."""
        origin = Frame((0, 0, 0), other.x, other.y, other.z)
        return Frame(other.into(self.at), origin.into(self.x), origin.into(self.y), origin.into(self.z))

    def turn(self) -> tuple[float, float, float, float]:
        """As a quaternion, the real part first."""
        m = [[a[i] for a in (self.x, self.y, self.z)] for i in range(3)]
        w, x, y, z = m[0][0] + m[1][1] + m[2][2], *(2 * m[i][i] - m[0][0] - m[1][1] - m[2][2] for i in range(3))
        # Worked out from its largest part, which cannot be close to nothing.
        if w >= max(x, y, z):
            q = (1 + w, m[2][1] - m[1][2], m[0][2] - m[2][0], m[1][0] - m[0][1])
        elif x >= max(y, z):
            q = (m[2][1] - m[1][2], 1 + x, m[1][0] + m[0][1], m[0][2] + m[2][0])
        elif y >= z:
            q = (m[0][2] - m[2][0], m[1][0] + m[0][1], 1 + y, m[2][1] + m[1][2])
        else:
            q = (m[1][0] - m[0][1], m[0][2] + m[2][0], m[2][1] + m[1][2], 1 + z)
        size = sqrt(sum(c * c for c in q))
        return tuple(c / size for c in q)


def pulleys(arm: float, apart: float, over: tuple[float, float], most: float) -> tuple[float, float]:
    """How far from the joint two pulleys have to be for this mean lever arm, and how far before and after it.

    The tendon runs straight between them. When the joint has turned by t, that is 2 (a cos(t/2) - h sin(t/2)) long for
    pulleys h from the joint and a before and after it. They must not pass each other before the joint has turned by
    `most`, so they are moved apart until they do not.
    """
    low, high = (radians(angle) for angle in over)
    while True:
        height = (arm * (high - low) / 2 - apart * (cos(low / 2) - cos(high / 2))) / (sin(high / 2) - sin(low / 2))
        if apart > 1.1 * height * tan(radians(most) / 2):
            return height, apart
        apart += 0.00025


def roller(arm: float, apart: float, over: tuple[float, float]) -> float:
    """How thick a roller has to be for this mean lever arm. A joint bent the other way lifts the tendon off it."""
    low, high = (radians(angle) for angle in over)
    lifted = max(0.0, -low)
    return (arm * (high - low) - 2 * apart * (1 - cos(lifted / 2))) / (max(high, 0) + 2 * sin(lifted / 2))


# --- The model -----------------------------------------------------------------------------------------------------


@dataclass
class Body:
    name: str
    frame: Frame
    parts: list[tuple[str, str, str, dict, Frame | None]] = field(default_factory=list)
    guides: list[str] = field(default_factory=list)
    mass: float | None = None
    # Bones that touch it without a joint between them.
    apart: list[str] = field(default_factory=list)


@dataclass
class Joint:
    name: str
    carrier: str | None
    body: str
    axis: str = "X"
    limits: tuple[float, float] | None = None
    rest: float = 0.0
    spring: tuple[float, float] | None = None


def n(value: float) -> str:
    return f"{value:.6g}" if abs(value) > 1e-9 else "0"


def tuple_(values) -> str:
    return "(" + ", ".join(n(v) for v in values) + ")"


class Model:
    def __init__(self, name: str):
        self.name = name
        self.bodies: dict[str, Body] = {}
        self.joints: list[Joint] = []
        self.tendons: list[dict] = []

    def body(self, name: str, frame: Frame, **more) -> Body:
        self.bodies[name] = Body(name, frame, **more)
        return self.bodies[name]

    def site(self, body: str, name: str, at: Vector) -> str:
        self.bodies[body].guides.append(f'''            def Sphere "{name}" (
                prepend apiSchemas = ["MjcSiteAPI"]
            )
            {{
                double radius = 0.0005
                double3 xformOp:translate = {tuple_(at)}
                uniform token[] xformOpOrder = ["xformOp:translate"]
            }}
''')
        return f"</{self.name}/{body}/Guides/{name}>"

    def roller(self, body: str, name: str, frame: Frame, radius: float, wide: float) -> str:
        """A cylinder that a tendon runs over, along the frame's X."""
        self.bodies[body].guides.append(f'''            def Cylinder "{name}"
            {{
                uniform token axis = "X"
                double height = {n(wide)}
                double radius = {n(radius)}
                double3 xformOp:translate = {tuple_(frame.at)}
                quatf xformOp:orient = {tuple_(frame.turn())}
                uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]
            }}
''')
        return f"</{self.name}/{body}/Guides/{name}>"

    def tendon(self, name: str, force: float, area: float, kind: str, muscle: Muscle | Flesh | None = None) -> Path_:
        path = Path_(self, name)
        self.tendons.append({"name": name, "force": force, "area": area * 1e-6, "kind": kind, "path": path, "muscle": muscle})
        return path

    # --- As USD

    def skeleton(self) -> str:
        out = []
        for body in self.bodies.values():
            schemas = ["PhysicsRigidBodyAPI"]
            schemas += ["PhysicsMassAPI"] if body.mass else []
            schemas += ["PhysicsFilteredPairsAPI"] if body.apart else []
            out.append(f'''
    def Xform "{body.name}" (
        prepend apiSchemas = [{", ".join(f'"{s}"' for s in schemas)}]
    )
    {{
''')
            if body.mass:
                m = body.mass
                out.append(f"        float physics:mass = {n(m)}\n")
                out.append(f"        float3 physics:diagonalInertia = {tuple_([m * 9e-6] * 3)}\n")
            if body.apart:
                targets = ", ".join(f"</{self.name}/{other}>" for other in body.apart)
                out.append(f"        rel physics:filteredPairs = [{targets}]\n")
            out.append(f'''        double3 xformOp:translate = {tuple_(body.frame.at)}
        quatf xformOp:orient = {tuple_(body.frame.turn())}
        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]
''')
            for name, file, material, values, frame in body.parts:
                # A bone is as good as its hull. The hull of the post would hold the whole arm, and nothing needs to touch it.
                touched = "bool physics:collisionEnabled = 0" if name == "Post" else 'uniform token physics:approximation = "convexHull"'
                out.append(f'''
        def Xform "{name}" (
            prepend apiSchemas = ["MaterialBindingAPI", "PhysicsCollisionAPI", "PhysicsMeshCollisionAPI"]
            prepend payload = @./{file}@
        )
        {{
            rel material:binding = </{self.name}/Materials/{material}>
            {touched}
''')
                out += [f"            double tau:part:params:{key} = {n(value)}\n" for key, value in values.items()]
                if frame:
                    out.append(f'''            double3 xformOp:translate = {tuple_(frame.at)}
            quatf xformOp:orient = {tuple_(frame.turn())}
            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]
''')
                out.append("        }\n")
            out.append("    }\n")
        return "".join(out)

    def cords(self) -> str:
        out = []
        for body in self.bodies.values():
            if body.guides:
                out.append(f'''
    over "{body.name}"
    {{
        def Scope "Guides"
        {{
            uniform token purpose = "guide"

{"".join(body.guides)}        }}
    }}
''')
        out.append('''
    def Scope "Tendons"
    {
''')
        for tendon in self.tendons:
            path: Path_ = tendon["path"]
            # It has no spring of its own: a pull goes through it whole, and what it stretches by follows from that.
            sides = ""
            if path.sides:
                sides = f'''            rel mjc:sideSites = [{", ".join(path.sides)}]
            int[] mjc:sideSites:indices = [{", ".join(str(i) for i in path.which)}]
'''
            out.append(f'''        def MjcTendon "{tendon["name"]}" (
            prepend apiSchemas = ["MaterialBindingAPI"]
        )
        {{
            uniform token mjc:type = "spatial"
            rel mjc:path = [{", ".join(path.points)}]
{sides}            float tau:tendon:area = {tendon["area"]:.4g}
{tendon["muscle"].drawn() if tendon["muscle"] else ""}            rel material:binding = </{self.name}/Materials/{tendon["kind"]}>
        }}
''')
        out.append('''    }

''')
        muscles = any(isinstance(tendon["muscle"], Muscle) for tendon in self.tendons)
        out.append(f'''    # {"How hard each muscle is told to pull, from 0 to 1." if muscles else "Each pulls on its tendon with a force in newtons."}
    def Scope "Pulls"
    {{
''')
        for tendon in self.tendons:
            muscle = tendon["muscle"] if isinstance(tendon["muscle"], Muscle) else None
            out.append(f'''        def MjcActuator "{tendon["name"]}"
        {{
            rel mjc:target = </{self.name}/Tendons/{tendon["name"]}>
            uniform double[] mjc:gear = [{1 if muscle else -1}, 0, 0, 0, 0, 0]
            uniform token mjc:ctrlLimited = "true"
            uniform double mjc:ctrlRange:min = 0
            uniform double mjc:ctrlRange:max = {1 if muscle else n(tendon["force"])}
{muscle.pulled() if muscle else ""}        }}
''')
        out.append("    }\n")
        return "".join(out)

    def joined(self) -> str:
        out = []
        for joint in self.joints:
            kind = "Revolute" if joint.limits else "Fixed"
            spring = ' (\n        prepend apiSchemas = ["PhysicsDriveAPI:angular"]\n    )' if joint.spring else ""
            out.append(f'\n    def Physics{kind}Joint "{joint.name}"{spring}\n    {{\n')
            if joint.carrier:
                out.append(f"        rel physics:body0 = </{self.name}/{joint.carrier}>\n")
            out.append(f"        rel physics:body1 = </{self.name}/{joint.body}>\n")
            if joint.limits:
                out.append(f'''        uniform token physics:axis = "{joint.axis}"
        float physics:lowerLimit = {n(joint.limits[0])}
        float physics:upperLimit = {n(joint.limits[1])}
''')
            if joint.spring:
                stiff, damping = (value * pi / 180 for value in joint.spring)
                out.append(f'''        float drive:angular:physics:stiffness = {stiff:.4g}
        float drive:angular:physics:damping = {damping:.4g}
        float drive:angular:physics:targetPosition = {n(joint.rest)}
''')
            if joint.rest:
                out.append(f"        double tau:joint:position = {n(joint.rest)}\n")
            out.append("    }\n")
        return "".join(out)


@dataclass
class Flesh:
    """How much muscle a tendon begins with, in cm³, and how long the tendon after it is, in mm."""

    volume: float
    cord: float

    def drawn(self) -> str:
        return f'''            float tau:muscle:volume = {n(self.volume * 1e-6)}
            float tau:muscle:tendonLength = {n(self.cord * MM)}
'''


@dataclass
class Muscle:
    """What a muscle can do. It pulls hardest when its fibres are at their best length."""

    force: float
    # The fibres' best length, and the tendon after them.
    fibre: float
    cord: float
    # The shortest and longest path from end to end.
    reach: tuple[float, float]
    area: float

    def drawn(self) -> str:
        return Flesh(self.area * self.fibre * 1e6, self.cord / MM).drawn()

    def pulled(self) -> str:
        # MuJoCo takes the two ends of the path in lengths of fibre. After the force come its own usual values: the
        # shortest and longest fibre that still pulls, its greatest speed, and the shape of the curves. Only the force
        # of a stretched muscle that is not told to pull is less, 0.4 instead of 1.3, or a loose arm would not hang.
        low, high = ((end - self.cord) / self.fibre for end in self.reach)
        values = f"[{n(low)}, {n(high)}, {n(self.force)}, 200, 0.5, 1.6, 1.5, 0.4, 1.2, 0]"
        return f'''            uniform token mjc:dynType = "muscle"
            uniform token mjc:gainType = "muscle"
            uniform token mjc:biasType = "muscle"
            uniform double[] mjc:dynPrm = [0.01, 0.04, 0, 0, 0, 0, 0, 0, 0, 0]
            uniform double[] mjc:gainPrm = {values}
            uniform double[] mjc:biasPrm = {values}
            uniform double mjc:lengthRange:min = {n(self.reach[0])}
            uniform double mjc:lengthRange:max = {n(self.reach[1])}
'''


class Path_:
    """Where a tendon goes, from the muscle to the bone it pulls."""

    def __init__(self, model: Model, name: str):
        self.model, self.name = model, name
        self.points: list[str] = []
        self.sides: list[str] = []
        self.which: list[int] = []

    def by(self, body: str, at: Vector) -> Path_:
        """Through a point, in the body's own space."""
        self.points.append(self.model.site(body, f"{self.name}_{len(self.points) + 1}", at))
        self.which.append(-1)
        return self

    def across(self, before: str, after: str, seen: Frame, moved: Frame, arm: float, side: float, apart: float,
               over: tuple[float, float], most: float = 90) -> Path_:
        """Past a joint that turns about X, `arm` from its middle: under it when positive, else over it on a roller."""
        if arm < 0:
            height, wide = roller(-arm, apart, over), 0.004 + 2 * abs(side)
            just_inside = height - 1e-4
            self.by(before, seen.out((side, just_inside, -apart)))
            self.points.append(self.model.roller(before, f"{self.name}_{len(self.points) + 1}_over", seen, height, wide))
            self.which.append(len(self.sides))
            self.sides.append(self.model.site(before, f"{self.name}_{len(self.points)}_side", seen.out((side, 2 * height, 0))))
            return self.by(after, moved.out((side, just_inside, apart)))
        height, apart = pulleys(arm, apart, over, most)
        return self.by(before, seen.out((side, -height, -apart))).by(after, moved.out((side, -height, apart)))


MM = 1e-3
OWN = Frame((0, 0, 0))


def usda(name: str, about: str, content: str, layers: list[str] = (), kind: str = "") -> str:
    below = "" if not layers else "    subLayers = [\n" + ",\n".join(f"        @./{layer}@" for layer in layers) + "\n    ]\n"
    what = f' (\n    kind = "{kind}"\n)' if kind else ""
    head = f'def Xform "{name}"{what}' if kind else f'over "{name}"'
    comment = "".join(f"# {line}\n" for line in about.split("\n"))
    return f'''#usda 1.0
(
    defaultPrim = "{name}"
    metersPerUnit = 1
    kilogramsPerUnit = 1
{below}    upAxis = "Z"
)

{comment}
{head}
{{{content}}}
'''


def material(name: str, color: Vector, rough: float, values: dict[str, float]) -> str:
    return f'''
        def Material "{name}" (
            prepend apiSchemas = ["PhysicsMaterialAPI"]
        )
        {{
{"".join(f"            float {key} = {value:g}{chr(10)}" for key, value in values.items())}            token outputs:surface.connect = <Surface.outputs:surface>

            def Shader "Surface"
            {{
                uniform token info:id = "UsdPreviewSurface"
                color3f inputs:diffuseColor = {tuple_(color)}
                float inputs:metallic = 0
                float inputs:roughness = {n(rough)}
                token outputs:surface
            }}
        }}
'''


CORD = {"physics:density": TENDON_DENSITY, "physics:youngsModulus": YOUNG, "tau:material:tensileStrength": STRENGTH,
        "tau:material:stretchAtBreak": STRETCH}


def hand() -> dict[str, str]:
    model = Model("Hand")
    wrist = Frame((0, 0, UP))
    model.body("Stand", OWN).parts += [
        ("Foot", "stand.scad", "Slate", {}, None),
        ("Forearm", "forearm.scad", "Bone", {"height": UP / MM}, None),
    ]
    model.body("Wrist", wrist, mass=0.03)
    palm = model.body("Palm", wrist, apart=["Stand"])
    palm.parts.append(("Carpals", "carpals.scad", "Bone", {}, None))
    model.joints += [
        Joint("On_the_table", None, "Stand"),
        Joint("Wrist_bend", "Stand", "Wrist", "X", (-65, 75), 0, SPRING["wrist"]),
        Joint("Wrist_tilt", "Wrist", "Palm", "Y", (-35, 20), 0, SPRING["wrist"]),
    ]
    scale = {name: sqrt(bones[1] / BONES["Index"][1]) for name, bones in BONES.items()}
    lanes = {"Index": 5.4, "Middle": 1.8, "Ring": -1.8, "Little": -5.4}

    for name, (base, head, back, up) in PALM.items():
        lengths = [length * MM for length in BONES[name]]
        size = scale[name]
        rise = sqrt(lengths[0] ** 2 - ((head - base) * MM) ** 2)
        start = (base * MM, 0, up * MM)
        knuckle = (head * MM, back * MM, up * MM + rise)
        ray = Frame.along(knuckle, plus(knuckle, start, -1), (0, 1, 0))
        thick = [t * size for t in THICK]
        # The joint turns about a point behind the middle of the bone's end, so that the extensor clears it.
        drops = [t / 2 - (-arm * size - 1.1) for t, arm in zip(thick, ARMS["extensor"])]
        palm.parts.append((f"{name}_metacarpal", "bone.scad", "Bone", {
            "length": lengths[0] / MM, "head": thick[0], "drop": drops[0], "width": 13 * size, "foot": 11 * size,
        }, Frame(ray.out((0, 0, -lengths[0])), ray.x, ray.y, ray.z)))

        seen = ray  # the knuckle as the palm sees it
        names = [f"{name}_proximal", f"{name}_middle", f"{name}_distal"]
        frames, at = [], wrist.out(ray.at)
        for length in lengths[1:]:
            frames.append(Frame(at, ray.x, ray.y, ray.z))
            at = plus(at, ray.z, length)
        model.body(f"{name}_hinge", frames[0], mass=0.002)
        for i, (bone, frame) in enumerate(zip(names, frames)):
            body = model.body(bone, frame, apart=["Palm"] if i == 0 else [])
            values = {"length": lengths[i + 1] / MM, "socket": thick[i], "socket_drop": drops[i], "foot": (12.5, 9.5, 7.6)[i] * size}
            if i < 2:
                body.parts.append((f"{bone}_bone", "bone.scad", "Bone", values | {
                    "head": thick[i + 1], "drop": drops[i + 1], "width": (9.8, 7.8)[i] * size}, None))
            else:
                body.parts.append((f"{bone}_bone", "tip.scad", "Bone", values, None))
        rest = {"Index": -3, "Middle": 0, "Ring": 2, "Little": 5}[name]
        slack = {"Index": 0, "Middle": 4, "Ring": 8, "Little": 12}[name]
        model.joints += [
            Joint(f"{name}_knuckle", "Palm", f"{name}_hinge", "X", (-25, 90), 18 + slack, SPRING["knuckle"]),
            Joint(f"{name}_spread", f"{name}_hinge", names[0], "Y", (-20, 20), rest, SPRING["side"]),
            Joint(f"{name}_bend", names[0], names[1], "X", (0, 105), 26 + slack, SPRING["middle"]),
            Joint(f"{name}_tip", names[1], names[2], "X", (-5, 75), 14 + slack / 2, SPRING["end"]),
        ]

        lane = lanes[name] * MM
        for kind, arms in ARMS.items():
            small = kind in SMALL
            force, at_wrist = (SMALL[kind] * size, None) if small else FORCE[kind][name]
            path = model.tendon(f"{name}_{kind}", force, AREA[kind] * size ** 2, "Muscle" if small else "Tendon",
                                Flesh(FLESH[kind][0] * size ** 2, FLESH[kind][1] * size) if small else None)
            arms = [arm and arm * size * MM for arm in arms]
            side = arms[3]
            if at_wrist is None:
                # From the side of its own metacarpal, or from the deep flexor for the lumbrical.
                low = -0.78 * lengths[0]
                path.by("Palm", seen.out((side * 0.6, -0.006 if kind == "lumbrical" else -0.001, low)))
            else:
                across = lane + side * 0.6
                level = at_wrist * MM
                path.by("Stand", (across * 1.6, -level * 0.9, FLOOR))
                path.across("Stand", "Palm", wrist, OWN, level, across, 0.012, (-65, 75))
            path.across("Palm", names[0], seen, OWN, arms[0], side, 0.004 if small else 0.009, OVER[0])
            for joint, apart in ((1, 0.006), (2, 0.004)):
                if arms[joint] is None:
                    break
                # The lumbrical runs from the palm's side of the knuckle to the back of the finger.
                aside = side * (0.45 if joint == 1 else 0) if small else side
                # What passes the joint in front of it is seen from the bone before.
                before = Frame((0, 0, lengths[joint]))
                path.across(names[joint - 1], names[joint], before, OWN, arms[joint], aside, apart, OVER[joint], (0, 105, 75)[joint])
            last = sum(arm is not None for arm in arms[:3]) - 1
            if last > 0:
                y = 0.35 * (-1 if arms[last] > 0 else 1) * thick[last] * MM
                path.by(names[last], (side if not small else 0, y, min(0.45 * lengths[last + 1], 0.012)))

    thumb(model, palm, wrist)

    for name, (force, bend, tilt) in WRIST.items():
        path = model.tendon(name, force, AREA["Wrist"], "Tendon")
        side = tilt * MM
        path.by("Stand", (side * 0.9, -bend * MM * 0.9, FLOOR))
        path.across("Stand", "Palm", wrist, OWN, bend * MM, side, 0.012, (-65, 75))
        path.by("Palm", (side * 0.95, (-0.006 if bend > 0 else 0.006), 0.034))

    materials = ('''
    def Scope "Materials"
    {'''
                 + material("Bone", (0.78, 0.71, 0.56), 0.5, {"physics:density": BONE_DENSITY})
                 + material("Tendon", (0.82, 0.8, 0.74), 0.28, CORD)
                 + material("Muscle", (0.5, 0.09, 0.07), 0.4, CORD)
                 + material("Slate", (0.035, 0.04, 0.05), 0.5, {"physics:density": 2700}) + "    }\n")
    made = "Written by scripts/limbs.py in the app's repository, which names the source of each size."
    return {
        "hand.usda": usda("Hand", (
            "A right hand on a stand, moved by its tendons as a real one is. The muscles are not there: their tendons\n"
            "run down the forearm, and a pull on one bends the joints that it passes.\n"
            "Every bone is written where it is with the hand straight and all joints at 0. Each joint is a slider.\n" + made),
            model.joined(), ["skeleton.usda", "tendons.usda"], "assembly"),
        "skeleton.usda": usda("Hand", "The bones, and what they are made of.\n" + made, materials + model.skeleton()),
        "tendons.usda": usda("Hand", (
            "The tendons. Each goes from the muscle to the bone that it pulls, through the points on its path. Where it\n"
            "runs over the back of a joint it lies on a roller, on the side that the side point is on.\n" + made), model.cords()),
    }


def thumb(model: Model, palm: Body, wrist: Frame) -> None:
    lengths = [length * MM for length in BONES["Thumb"]]
    seen = Frame.along((0.021, -0.009, 0.019), (0.56, -0.40, 0.73), (0.75, 0.25, -0.60))
    names = ["Thumb_metacarpal", "Thumb_proximal", "Thumb_distal"]
    frames, at = [], wrist.out(seen.at)
    for length in lengths:
        frames.append(Frame(at, seen.x, seen.y, seen.z))
        at = plus(at, seen.z, length)
    thick, drops = (12.0, 11.5, 8.6), (0.0, 1.2, 1.0)
    model.body("Thumb_saddle", frames[0], mass=0.002)
    for i, (bone, frame) in enumerate(zip(names, frames)):
        body = model.body(bone, frame, apart=["Palm"] if i == 0 else [])
        values = {"length": lengths[i] / MM, "socket": thick[i], "socket_drop": drops[i], "foot": (13.5, 13.0, 10.5)[i]}
        if i < 2:
            values |= {"head": thick[i + 1], "drop": drops[i + 1], "width": (13.0, 10.5)[i]}
        body.parts.append((f"{bone}_bone", "bone.scad" if i < 2 else "tip.scad", "Bone", values, None))
    model.joints += [
        Joint("Thumb_base_bend", "Palm", "Thumb_saddle", "X", (-25, 40), 0, SPRING["side"]),
        Joint("Thumb_base_spread", "Thumb_saddle", names[0], "Y", (-25, 30), 0, SPRING["side"]),
        Joint("Thumb_knuckle", names[0], names[1], "X", (-5, 60), 12, SPRING["knuckle"]),
        Joint("Thumb_tip", names[1], names[2], "X", (-15, 80), 16, SPRING["middle"]),
    ]
    at_knuckle, at_end = Frame((0, 0, lengths[0])), Frame((0, 0, lengths[1]))
    base, knuckle, end = (-25, 40), (0, 60), (0, 80)
    # The lever arms at the end joint and the flexor's at the knuckle are measured ones, 9.0, 5.2 and 13.6 mm: Smutz et
    # al., J. Biomech. 31(6), 1998, from its summary. Its table is not open, so the thumb's others are chosen.
    area = AREA["Thumb"]
    path = model.tendon("Thumb_flexor", 77.2, area, "Tendon").by("Stand", (0.014, -0.0135, FLOOR))
    path.across("Stand", "Palm", wrist, OWN, 0.0145, 0.0085, 0.012, (-65, 75))
    path.across("Palm", names[0], seen, OWN, 0.011, 0.001, 0.009, base)
    path.across(names[0], names[1], at_knuckle, OWN, 0.0136, 0, 0.009, knuckle)
    path.across(names[1], names[2], at_end, OWN, 0.009, 0, 0.006, end).by(names[2], (0, -0.003, 0.011))

    path = model.tendon("Thumb_extensor_long", 39.5, area * 0.7, "Tendon").by("Stand", (0.010, 0.009, FLOOR))
    path.across("Stand", "Palm", wrist, OWN, -0.009, 0.011, 0.012, (-65, 75))
    path.across("Palm", names[0], seen, OWN, -0.009, -0.006, 0.009, base)
    path.across(names[0], names[1], at_knuckle, OWN, -0.0075, 0, 0.009, knuckle)
    path.across(names[1], names[2], at_end, OWN, -0.0052, 0, 0.006, end).by(names[2], (0, 0.0025, 0.011))

    path = model.tendon("Thumb_extensor_short", 14.2, area * 0.5, "Tendon").by("Stand", (0.021, 0.001, FLOOR))
    path.by("Stand", (0.0225, 0, UP - 0.012)).by("Palm", (0.0235, 0, 0.006))
    path.across("Palm", names[0], seen, OWN, -0.0095, 0.001, 0.009, base)
    path.across(names[0], names[1], at_knuckle, OWN, -0.0075, 0.002, 0.009, knuckle)

    # Garland et al. 2018 give its lever arms at the wrist: 6.8 mm for bending and 23.6 mm for tilting.
    path = model.tendon("Thumb_abductor_long", 59.5, area, "Tendon").by("Stand", (0.021, -0.0062, FLOOR))
    path.by("Stand", (0.0236, -0.0072, UP - 0.010)).by("Palm", (0.0236, -0.0072, 0.006))
    path.by(names[0], (0.0065, 0.0055, 0.011))

    # The ball of the thumb. These start in the palm.
    path = model.tendon("Thumb_abductor_short", 25, area * 0.6, "Muscle", Flesh(2.2, 12)).by("Palm", (0.010, -0.021, 0.010))
    path.by(names[0], (0.011, -0.003, 0.030)).by(names[1], (0.007, -0.004, 0.009))
    path = model.tendon("Thumb_opposer", 35, area * 0.6, "Muscle", Flesh(2.4, 5)).by("Palm", (0.006, -0.019, 0.015))
    path.by(names[0], (0.0075, -0.003, 0.028))
    path = model.tendon("Thumb_adductor", 45, area * 0.8, "Muscle", Flesh(2.6, 8)).by("Palm", (0.0055, -0.0065, 0.068))
    path.by(names[1], (-0.007, -0.004, 0.009))


# Greatest force in N, cross-section of the muscle in cm², and best length of its fibres in cm: Holzbaur et al. 2005,
# table 1. The path is chosen so that the mean lever arm at the elbow is the one given there: 36, 36, 18, 57 and 21 mm.
#                         force  cm²  fibre  tendon mm²  how far it is bent where it pulls hardest
ARM = {
    "Biceps_long": (624.3, 4.5, 11.6, 22, 50),
    "Biceps_short": (435.6, 3.1, 13.2, 18, 50),
    "Brachialis": (987.3, 7.1, 8.6, 24, 60),
    "Brachioradialis": (261.3, 1.9, 17.3, 12, 60),
    "Triceps_long": (798.5, 5.7, 13.4, 24, 90),
    "Triceps_outer": (624.3, 4.5, 11.4, 20, 90),
    "Triceps_inner": (624.3, 4.5, 11.4, 20, 90),
}
BEND = (0, 140)


def elbow() -> dict[str, str]:
    model = Model("Elbow")
    down = lambda at: Frame.along(at, (0, 0, -1), (0, 1, 0))
    joint = down((0, 0, 0.31))
    upper = model.body("Stand", OWN)
    # The upper arm hangs from the stand. In its own space Z points down to the hand, and the elbow is the origin.
    upper.parts += [("Post", "post.scad", "Slate", {}, None), ("Humerus", "humerus.scad", "Bone", {}, joint)]
    model.body("Forearm", joint).parts += [
        ("Ulna", "ulna.scad", "Bone", {}, None), ("Radius", "radius.scad", "Bone", {}, None)]
    model.joints += [
        Joint("On_the_table", None, "Stand"),
        Joint("Bend", "Stand", "Forearm", "X", BEND, 35, (0.0, 0.4)),
    ]
    # Each path as it is with the elbow bent by some angle: its length, worked out as the solver does.
    front, back = -1, 1
    #                       from, on the upper arm          roller: radius, side   to, on the forearm
    ways = {
        "Biceps_long": ((0.012, -0.020, -0.275), 0.019, front, (0.012, -0.0085, 0.0455)),
        "Biceps_short": ((-0.016, -0.022, -0.262), 0.019, front, (0.010, -0.0085, 0.0455)),
        "Brachialis": ((0.0, -0.0125, -0.130), 0.0135, front, (-0.006, -0.0095, 0.0200)),
        "Brachioradialis": ((0.024, -0.004, -0.078), 0.017, front, (0.022, -0.007, 0.205)),
        "Triceps_long": ((-0.018, 0.022, -0.270), 0.021, back, (-0.008, 0.0208, 0.012)),
        "Triceps_outer": ((0.012, 0.0125, -0.200), 0.021, back, (0.002, 0.0208, 0.012)),
        "Triceps_inner": ((-0.006, 0.0125, -0.135), 0.021, back, (-0.003, 0.0208, 0.012)),
    }
    for name, (start, thick, side, end) in ways.items():
        force, area, fibre, cord, best = ARM[name]

        def long(angle: float) -> float:
            turn = radians(angle)
            y, z = end[1] * cos(turn) - end[2] * sin(turn), end[1] * sin(turn) + end[2] * cos(turn)
            flat = over_roller((start[1] * side, start[2]), (y * side, z), thick)
            return sqrt(flat ** 2 + (end[0] - start[0]) ** 2)

        lengths = [long(angle) for angle in range(BEND[0], BEND[1] + 1)]
        muscle = Muscle(force, fibre / 100, long(best) - fibre / 100, (min(lengths), max(lengths)), area * 1e-4)
        path = model.tendon(name, force, cord, "Muscle", muscle)
        path.by("Stand", joint.out(start))
        middle = Frame(joint.out(((start[0] + end[0]) / 2, 0, 0)))
        path.points.append(model.roller("Stand", f"{name}_over", middle, thick, 0.06))
        path.which.append(0)
        path.sides.append(model.site("Stand", f"{name}_side", joint.out(((start[0] + end[0]) / 2, 2 * thick * side, 0))))
        path.by("Forearm", end)

    materials = ("""
    def Scope "Materials"
    {"""
                 + material("Bone", (0.78, 0.71, 0.56), 0.5, {"physics:density": BONE_DENSITY})
                 + material("Muscle", (0.5, 0.09, 0.07), 0.4, CORD)
                 + material("Slate", (0.035, 0.04, 0.05), 0.5, {"physics:density": 2700}) + "    }\n")
    made = "Written by scripts/limbs.py in the app's repository, which names the source of each size."
    return {
        "elbow.usda": usda("Elbow", (
            "A right elbow with the muscles that bend it and the three that straighten it. A muscle pulls hardest when it\n"
            "is neither stretched nor short, so how strong the arm is depends on how far it is bent.\n"
            "The bones are written where they are with the arm straight and the joint at 0.\n" + made),
            model.joined(), ["skeleton.usda", "muscles.usda"], "assembly"),
        "skeleton.usda": usda("Elbow", "The bones, and what they are made of.\n" + made, materials + model.skeleton()),
        "muscles.usda": usda("Elbow", (
            "The muscles, each with its tendon. A muscle keeps its volume, so it gets thicker as it shortens.\n" + made), model.cords()),
    }


def over_roller(a: tuple[float, float], b: tuple[float, float], radius: float) -> float:
    """The way from one point to another past a circle round the origin, on the side where the first number is positive."""
    apart = (b[0] - a[0], b[1] - a[1])
    straight = hypot(*apart)
    share = min(1.0, max(0.0, -(a[0] * apart[0] + a[1] * apart[1]) / straight ** 2))
    near = (a[0] + apart[0] * share, a[1] + apart[1] * share)
    if hypot(*near) >= radius and near[0] > 0:
        return straight
    far = [hypot(*p) for p in (a, b)]
    angles = [atan2(p[1], p[0]) for p in (a, b)]
    # The first is above the joint, at a negative angle, and the second further round.
    sweep = (angles[1] - angles[0]) % (2 * pi) - sum(acos(radius / d) for d in far)
    return sum(sqrt(d * d - radius * radius) for d in far) + radius * max(0.0, sweep)


for folder, files in {"hand": hand(), "elbow": elbow()}.items():
    (EXAMPLES / folder).mkdir(exist_ok=True)
    for file, text in files.items():
        (EXAMPLES / folder / file).write_text(text)

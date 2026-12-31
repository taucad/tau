#!/usr/bin/env python3
"""Writes the two parts of the electronics library that have too many pins to write by hand: the breadboard and the Pico WH.

    scripts/electronics.py            writes content/electronics/breadboard-830.usda and pico-wh.usda
    scripts/electronics.py --check    fails when they are not what this writes

Lengths are millimetres with Z up, electrical numbers are SI. Every number says where it is from, in the customData of itself, its
pin or its part. One that nobody has read from a sheet or measured says that it is assumed, and why it has the value it has.
"""
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent.parent / "content/electronics"
PITCH = 2.54

BB830 = "BusBoard BB830 data sheet, revision 7, https://www.busboard.com/documents/datasheets/BPS-DAT-(BB830)-Datasheet.pdf"
PICO = "Raspberry Pi Pico W data sheet, chapters 2.1 and 2.3, https://datasheets.raspberrypi.com/picow/pico-w-datasheet.pdf"
RP2040 = "RP2040 data sheet, tables of absolute maximum ratings and of digital IO in chapter 5.5.3, at 3.3 V, https://datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf"
DIODE = "onsemi MBR120VLSFT1/D, the most at 1 A and 25 degrees C; the Pico W's schematic names the diode"


def said(source, assumed, pad):
    """Where a number is from, to go in the brackets behind it."""
    flag = f"{pad}        bool assumed = 1\n" if assumed else ""
    return f'{pad}customData = {{\n{pad}    dictionary tau = {{\n{flag}{pad}        string source = "{source}"\n{pad}    }}\n{pad}}}\n'


def number(pad, name, value, source=None, assumed=False):
    pad = " " * pad
    return f"{pad}double {name} = {value}" + (f" (\n{said(source, assumed, pad + '    ')}{pad})\n" if source else "\n")


def pin(name, at, lines="", source=None, turned=""):
    meta = said(source, False, " " * 12) if source else ""
    place = ", ".join(f"{c:.2f}".rstrip("0").rstrip(".").replace("-0", "0") if abs(c) < 0.005 else f"{c:.2f}".rstrip("0").rstrip(".") for c in at)
    order = '["xformOp:translate", "xformOp:rotateX"]' if turned else '["xformOp:translate"]'
    return (
        f'        def Xform "{name}" (\n            prepend apiSchemas = ["TauElecPinAPI"]\n{meta}        )\n        {{\n'
        f"            double3 xformOp:translate = ({place})\n{turned}            uniform token[] xformOpOrder = {order}\n{lines}        }}\n"
    )


def net(name, pins, role):
    targets = ", ".join(f"<../../{p if '/' in p else 'Pins/' + p}>" for p in pins)
    return (
        f'        def Scope "{name}" (\n            prepend apiSchemas = ["TauElecNetAPI"]\n        )\n        {{\n'
        f'            uniform token tau:elec:net:role = "{role}"\n            rel tau:elec:net:pins = [{targets}]\n        }}\n'
    )


def head(name, about):
    return (
        f'#usda 1.0\n(\n    "WRITTEN BY scripts/electronics.py. Do not change it here."\n    defaultPrim = "{name}"\n    metersPerUnit = 0.001\n    upAxis = "Z"\n)\n\n'
        + "".join(f"# {line}\n" for line in about)
    )


def breadboard():
    columns = "abcdefghij"
    x = lambda column: (columns.index(column) + (2 if column > "e" else 0)) * PITCH
    pins, nets = [], []
    for row in range(1, 64):
        pins += [pin(f"{c}{row}", (x(c), -(row - 1) * PITCH, 0)) for c in columns]
        nets += [net(f"row{row}L", [f"{c}{row}" for c in "abcde"], "signal"), net(f"row{row}R", [f"{c}{row}" for c in "fghij"], "signal")]
    for name, at, role in (("lp", -3, "power"), ("ln", -2, "ground"), ("rn", 13, "ground"), ("rp", 14, "power")):
        holes = [f"{name}{i}" for i in range(1, 51)]
        pins += [pin(hole, (at * PITCH, -(i + i // 5 + 1) * PITCH, 0)) for i, hole in enumerate(holes)]
        nets.append(net(f"rail_{name}", holes, role))
    about = [
        "A breadboard with 830 holes: 63 rows of ten, and four rails of 50 that each run the whole length, as the BB830's do. Boards of",
        "other makers split them in the middle. Hole a1 is at the origin, and the tops of the holes are at Z = 0.",
    ]
    return (
        head("Breadboard", about)
        + 'def Xform "Breadboard" (\n    kind = "component"\n    prepend apiSchemas = ["TauElecPartAPI"]\n' + said(BB830, False, "    ") + ")\n{\n"
        '    uniform token tau:elec:part:kind = "breadboard"\n    uniform string tau:elec:part:model = "Solderless breadboard, 830 points"\n'
        '    custom string tau:part:made = "bought"\n'
        "    # Ohms of one spring clip against one pin.\n"
        + number(4, "tau:elec:part:contactResistance", 0.02, "No maker prints it. The order of size of a clean spring contact, until one is measured", True)
        + number(4, "tau:elec:rating:voltage:max", 36) + number(4, "tau:elec:rating:current:max", 2)
        + '\n    def Xform "Body" (\n        prepend apiSchemas = ["PhysicsCollisionAPI"]\n        prepend payload = @./breadboard-830.scad@\n    )\n    {\n    }\n'
        + '\n    def Scope "Pins"\n    {\n' + "".join(pins) + '    }\n\n    def Scope "Strips"\n    {\n' + "".join(nets) + "    }\n}\n"
    )


NAMES = "GP0 GP1 GND GP2 GP3 GP4 GP5 GND GP6 GP7 GP8 GP9 GND GP10 GP11 GP12 GP13 GND GP14 GP15 GP16 GP17 GND GP18 GP19 GP20 GP21 GND GP22 RUN GP26 GP27 AGND GP28 ADC_VREF 3V3 3V3_EN GND VSYS VBUS".split()


def gpio(which):
    """A pad of the chip. What it survives is 0.5 V beyond its supply, and the levels are what it reads and gives."""
    p = 12
    functions = '"gpio", "pwm"' + (', "adc"' if which >= 26 else "")
    return (
        f'            uniform token tau:elec:pin:role = "bidirectional"\n            uniform token[] tau:elec:pin:functions = [{functions}]\n'
        f"            uniform int tau:elec:pin:gpio = {which}\n            rel tau:elec:pin:domain = <../P3V3>\n"
        + number(p, "tau:elec:pin:voltage:min", -0.5) + number(p, "tau:elec:pin:voltage:max", 3.8)
        + number(p, "tau:elec:pin:high:min", 2) + number(p, "tau:elec:pin:low:max", 0.8)
        + number(p, "tau:elec:pin:out:high:min", 2.62) + number(p, "tau:elec:pin:out:low:max", 0.5)
        + number(p, "tau:elec:pin:out:resistance", 40, "Not printed. With it a pad that gives 12 mA stays within both levels that are printed", True)
        + number(p, "tau:elec:pin:current:max", 0.012)
    )


def pico():
    p = 12
    role = lambda word: f'            uniform token tau:elec:pin:role = "{word}"\n'
    pins, grounds = [], []
    for i, label in enumerate(NAMES):
        left = i < 20
        at = (0 if left else 7 * PITCH, -(i if left else 39 - i) * PITCH, 0)
        name = "P" + label if label[0] == "3" else label
        lines, source = f"            uniform int tau:elec:pin:number = {i + 1}\n", None
        if label == "GND":
            name = f"GND{i + 1}"
            grounds.append(name)
        if label.startswith("GP"):
            lines, source = lines + gpio(int(label[2:])), RP2040
        elif label in ("GND", "AGND"):
            lines += role("ground")
        elif label == "VBUS":
            lines += role("power") + number(p, "tau:elec:pin:voltage:max", 5.5)
        elif label == "VSYS":
            # It works from 1.8 V. Only what it survives is a rule of safety.
            lines += role("power_in") + number(p, "tau:elec:pin:voltage:max", 5.5) + number(p, "tau:elec:pin:works:min", 1.8) + number(p, "tau:elec:pin:works:max", 5.5)
        elif label == "3V3":
            # The regulator inside gives, and this pin passes it on, so its role is `power`. A wire from 5 V to it is the commonest
            # way to break a Pico, and the rule `survives` can say so only because the limit is stated.
            lines += role("power") + "            uniform bool tau:elec:pin:logicSupply = true\n" + number(p, "tau:elec:pin:voltage", 3.3)
            lines += number(p, "tau:elec:pin:voltage:max", 3.63, RP2040) + number(p, "tau:elec:pin:current:max", 0.3)
        elif label == "ADC_VREF":
            lines += role("passive")
        else:
            # The board itself pulls RUN and 3V3_EN high, so nothing outside has to drive them.
            lines += role("input") + '            uniform token tau:elec:pin:pull = "up"\n' + number(p, "tau:elec:pin:pull:resistance", 100000 if label == "3V3_EN" else 50000)
        pins.append(pin(name, at, lines, source))
    # In the mouth of the socket, which opens towards +Y.
    mouth, turned = (3.5 * PITCH, -9.5 * PITCH + 26.8, 4.99), "            float xformOp:rotateX = -90\n"
    pins.append(pin("USB_VBUS", mouth, role("power_in") + number(p, "tau:elec:pin:voltage:max", 5.5), None, turned))
    pins.append(pin("USB_GND", mouth, role("ground"), None, turned))

    def inner(name, apis, lines, ends):
        body = "".join(f'                def Xform "{end}" (\n                    prepend apiSchemas = ["TauElecPinAPI"]\n                )\n                {{\n                    uniform token tau:elec:pin:role = "{word}"\n                }}\n' for end, word in ends)
        return f'        def Xform "{name}" (\n            prepend apiSchemas = [{", ".join(chr(34) + api + chr(34) for api in apis)}]\n        )\n        {{\n{lines}\n            def Scope "Pins"\n            {{\n{body}            }}\n        }}\n'

    inside = inner("D1", ["TauElecPartAPI"],
        '            uniform token tau:elec:part:kind = "diode"\n            uniform string tau:elec:part:model = "MBR120VLSFT1G"\n'
        + number(p, "tau:elec:part:forward:voltage", 0.34, DIODE) + number(p, "tau:elec:part:forward:current", 1, DIODE),
        [("A", "passive"), ("K", "passive")])
    inside += inner("Reg", ["TauElecPartAPI", "TauElecRegulatorAPI"],
        '            uniform token tau:elec:part:kind = "regulator"\n            uniform string tau:elec:part:model = "RT6154AGQW"\n'
        "            rel tau:elec:regulator:input = <Pins/IN>\n            rel tau:elec:regulator:output = <Pins/OUT>\n            rel tau:elec:regulator:return = <Pins/GND>\n"
        '            uniform token tau:elec:regulator:way = "switching"\n'
        + number(p, "tau:elec:regulator:voltage", 3.3) + number(p, "tau:elec:regulator:input:min", 1.8) + number(p, "tau:elec:regulator:input:max", 5.5)
        + number(p, "tau:elec:regulator:efficiency:min", 0.8, "The regulator's sheet prints up to 96 percent and no least. Taken well below that", True)
        + "            # What others may take from the 3.3 V pin.\n" + number(p, "tau:elec:regulator:current:max", 0.3),
        [("IN", "power_in"), ("OUT", "power_out"), ("GND", "ground")])
    nets = (net("ground", grounds + ["AGND", "USB_GND", "Inside/Reg/Pins/GND"], "ground") + net("vbus", ["VBUS", "USB_VBUS", "Inside/D1/Pins/A"], "power")
            + net("vsys", ["VSYS", "Inside/D1/Pins/K", "Inside/Reg/Pins/IN"], "power") + net("v3", ["P3V3", "Inside/Reg/Pins/OUT"], "power"))
    about = [
        "A Raspberry Pi Pico WH. Pin 1 is at the origin where it enters a hole, and the rows run towards -Y. Inside it is what its supply",
        "goes through: from the plug's 5 V through a diode to VSYS, and from there through a regulator to the chip's 3.3 V.",
    ]
    draw = "An order of size with the radio on. The sheet prints no number, and it is to be measured"
    return (
        head("PicoWH", about)
        + 'def Xform "PicoWH" (\n    kind = "component"\n    prepend apiSchemas = ["TauElecPartAPI", "TauElecControllerAPI"]\n' + said(PICO, False, "    ") + ")\n{\n"
        '    uniform token tau:elec:part:kind = "module"\n    uniform string tau:elec:part:model = "Raspberry Pi Pico WH"\n'
        '    uniform token tau:elec:controller:board = "rp2040-pico-w"\n    custom string tau:part:made = "bought"\n'
        "    # Amperes that the board takes, with its chip, its radio and what its pins give, and between which pins it takes them.\n"
        "    rel tau:elec:part:supply = <Pins/VSYS>\n    rel tau:elec:part:return = <Pins/GND38>\n"
        + number(4, "tau:elec:part:current:idle", 0.05, draw, True) + number(4, "tau:elec:part:current:max", 0.35, draw, True)
        + "    # Amperes that all its pads may give together.\n" + number(4, "tau:elec:part:pins:current:max", 0.05, RP2040)
        + '\n    def Xform "Body" (\n        prepend apiSchemas = ["PhysicsCollisionAPI"]\n        prepend payload = @./pico-wh.scad@\n    )\n    {\n    }\n'
        + '\n    def Scope "Pins"\n    {\n' + "".join(pins) + '    }\n\n    def Scope "Inside"\n    {\n' + inside + '    }\n\n    def Scope "Joined"\n    {\n' + nets + "    }\n}\n"
    )


wrong = []
for file, text in (("breadboard-830.usda", breadboard()), ("pico-wh.usda", pico())):
    if "--check" not in sys.argv:
        (HERE / file).write_text(text)
    elif (HERE / file).read_text() != text:
        wrong.append(f"content/electronics/{file} is not what scripts/electronics.py writes")
print("\n".join(wrong), end="\n" if wrong else "")
sys.exit(bool(wrong))

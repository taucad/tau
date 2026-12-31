#!/usr/bin/env python3
"""Runs the firmware on an emulated RP2040 and speaks to it as the app does, over Bumble's emulated radio.

    talk.py <folder with rp2040js 1.4.4> <boot ROM of the RP2040, 16 KB> [<the desk program>]

The app's half is `desk`, from the crate that the app has. What is said of the pins is measured in the board's own time. Fails on
the first thing that is not as the README says. Needs `bumble==0.0.236`; README.md, "Check it without a board".
"""
import asyncio
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from bumble.att import ATT_Error
from bumble.controller import Controller
from bumble.core import AdvertisingData
from bumble.device import Device, Peer
from bumble.hci import Address
from bumble.link import LocalLink
from bumble.transport import open_transport
from bumble.transport.common import AsyncPipeSink

HERE = Path(__file__).resolve().parent.parent
OUT = HERE / "out"
SERVICE = "e5f40ef9-e275-4092-aa82-cda5b0311409"
TO_BOARD = "8e13f5ad-9e62-41c3-ae72-4c03db40829b"
FROM_BOARD = "ceb8bf3f-5d41-4ea8-a15e-92d56d32aa44"
ports = iter(range(9732, 9800))  # Bumble does not give one back at once
KEY, OTHER = bytes(range(32)).hex(), bytes(range(1, 33)).hex()
SERVO = 15
LEASE_MS = 400  # four ticks, as specs/bench has it


class Board:
    """The emulated board. Its flash stays from one start to the next."""

    def __init__(self, folder, emulator, rom):
        self.flash, self.emulator, self.rom = Path(folder) / "flash.bin", emulator, rom
        self.lines, self.pins = [], {}

    async def start(self, *more):
        self.lines, self.pins = [], {}
        command = ["node", HERE / "tools/emulate.mjs", self.emulator, self.rom, self.flash, *more]
        self.process = await asyncio.create_subprocess_exec(
            *map(str, command), stdin=subprocess.PIPE, stdout=subprocess.PIPE
        )
        self.reader = asyncio.create_task(self.read())

    async def read(self):
        while line := (await self.process.stdout.readline()).decode().split():
            self.lines.append(line)
            if line[0] == "pin":
                self.pins.setdefault(int(line[1]), []).append((float(line[2]), line[3]))

    def say(self, word):
        self.process.stdin.write(f"{word}\n".encode())

    async def ms(self):
        before = len(self.said("ms"))
        self.say("ms")
        while len(self.said("ms")) == before:
            await asyncio.sleep(0.005)
        return float(self.said("ms")[-1][1])

    async def off(self):
        if self.process.returncode is None:
            self.say("power")
        await self.reader
        await self.process.wait()

    def said(self, word):
        return [line for line in self.lines if line[0] == word]

    def pulses(self, pin=SERVO):
        """(when it begins in ms, how long it is in us), for every whole pulse."""
        changes = self.pins.get(pin, [])
        return [(a, (b - a) * 1000) for (a, x), (b, y) in zip(changes, changes[1:]) if x == "1"]

    def number(self):
        """The newest number of a session, read here by hand and not by the crate."""
        flash, found = self.flash.read_bytes(), []
        for at in (0x1FE000, 0x1FF000):
            number, opposite = int.from_bytes(flash[at : at + 4], "little"), int.from_bytes(flash[at + 4 : at + 8], "little")
            if number ^ opposite == 0xFFFFFFFF:
                found.append(number)
        return max(found, default=None)


class App:
    def __init__(self, desk, key):
        self.process = subprocess.Popen([desk, "app", key], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    def ask(self, *words):
        self.process.stdin.write(" ".join(map(str, words)) + "\n")
        self.process.stdin.flush()
        return self.process.stdout.readline().strip()

    def close(self):
        self.process.stdin.close()
        self.process.wait()


class Link:
    """One link of an app to the board, with everything that went either way."""

    def __init__(self, ipad, app):
        self.ipad, self.app = ipad, app
        self.heard, self.sent, self.answers = [], [], []
        self.is_mute, self.is_over = False, asyncio.Event()

    async def open(self, address, width=185, listen=True):
        self.connection = await self.ipad.connect(address)
        self.connection.on("disconnection", lambda *_: self.is_over.set())
        peer = Peer(self.connection)
        self.width = await peer.request_mtu(width) if width else 23
        await peer.discover_services()
        service = next(s for s in peer.services if str(s.uuid).lower() == SERVICE)
        await service.discover_characteristics()
        by = {str(c.uuid).lower(): c for c in service.characteristics}
        self.to_board, self.from_board = by[TO_BOARD], by[FROM_BOARD]
        if listen:
            await self.from_board.subscribe(self.hear)
        return self

    def hear(self, value):
        self.heard.append(bytes(value))
        if self.is_mute:
            return
        answer = self.app.ask("hear", bytes(value).hex(), os.urandom(16).hex()).split()
        self.answers.append(answer[0])
        self.send(answer[1] if len(answer) == 2 else "")
        self.send(self.app.ask("piece"))

    def send(self, digits):
        if digits:
            self.sent.append(bytes.fromhex(digits))
            asyncio.ensure_future(self.write(self.sent[-1]))

    async def write(self, data, answered=False):
        if not self.is_over.is_set():
            await self.to_board.write_value(data, with_response=answered)

    def ask(self, *words):
        answer = self.app.ask(*words)
        self.send(answer)
        return answer

    async def until(self, what, seconds=10):
        for _ in range(int(seconds * 50)):
            if what():
                return
            await asyncio.sleep(0.02)
        raise AssertionError(f"it did not come: {self.app.ask('told')}; {len(self.heard)} heard, {self.answers[-3:]}")

    def mode(self):
        """0 idle, 1 armed, 2 stopped by itself, from the newest tick."""
        ticks = [h for h in self.heard if h[0] == 2]
        return ticks[-1][13] if ticks else None

    async def hold(self, what="open"):
        self.app.ask(what)
        await self.until(lambda: self.app.ask("agrees") == "true")

    async def move(self):
        assert self.app.ask("allow") == "true"
        await self.until(lambda: self.mode() == 1)

    async def close(self):
        if not self.is_over.is_set():
            await self.connection.disconnect()
        self.app.ask("gone")


async def find(ipad, seconds=20):
    found = asyncio.get_running_loop().create_future()

    def seen(a):
        if SERVICE in str(a.data).lower() and not found.done():
            found.set_result(a)

    ipad.on("advertisement", seen)
    await ipad.start_scanning(active=True)
    try:
        return await asyncio.wait_for(found, seconds)
    except TimeoutError:
        return None
    finally:
        await ipad.stop_scanning()
        ipad.remove_listener("advertisement", seen)


def unused(board):
    return int(board.said("unused")[-1][1])


def ok(text):
    print(f"ok  {text}", flush=True)


async def main(emulator, rom, desk):
    async def plug_in(board, *more):
        """The board with a radio of its own, and an iPad. Bumble's radio does not notice that another is gone, so both are new."""
        nonlocal ipad
        air, port = LocalLink(), next(ports)
        transport = await open_transport(f"tcp-server:127.0.0.1:{port}")
        radio = Controller("board", host_source=transport.source, host_sink=transport.sink, link=air)
        controller = Controller("ipad", link=air)
        controller.host = AsyncPipeSink(controller)
        ipad = Device.with_hci("iPad", Address("F0:F1:F2:F3:F4:F5"), controller, AsyncPipeSink(controller))
        await ipad.power_on()
        await board.start("--port", port, *more)
        return transport, radio

    async def pull_out(board, plug):
        await board.off()
        await plug[0].close()

    ipad = None

    def file(key, image="wire"):
        image = OUT / f"{image}.bin"
        subprocess.run([desk, "file", image, key, OUT / "board.uf2"], check=True)
        subprocess.run([sys.executable, "-I", HERE / "tools/image.py", "check", OUT / "board.uf2", image, key], check=True)
        return "--install", OUT / "board.uf2"

    with tempfile.TemporaryDirectory() as folder:
        global board
        board = Board(folder, emulator, rom)

        # Install the key, link, send the program.
        plug = await plug_in(board, *file(KEY))
        seen = await find(ipad)
        assert seen, "the board cannot be found"
        name = AdvertisingData.from_bytes(bytes(plug[1].le_legacy_advertiser.scan_response_data))
        assert "Rev0 Pico W" in str(name), name
        assert not board.pins, f"a pin changed before any link: {board.pins}"
        assert [line[1] for line in board.said("flash")] == ["erase", "write"]
        ok(f"installed; found by its service at {seen.address}; one number written; no pin has changed")

        link = await Link(ipad, App(desk, KEY)).open(seen.address)
        await link.hold()
        kinds = [s[0] for s in link.sent]
        assert kinds == [3] + [8] * 5 + [9], kinds
        assert "firmware Some(1)" in link.app.ask("told"), link.app.ask("told")
        ok(f"linked, packets of {link.width}; it holds the worked example after {len(link.heard)} packets of the board; "
           f"the longest is {max(map(len, link.heard + link.sent))} bytes")
        assert not board.pulses()
        changes = board.pins.pop(SERVO, [])
        assert not board.pins and all(state != "1" for _, state in changes), (changes, board.pins)
        ok(f"held and not armed: GPIO 15 is low {[state for _, state in changes]}, and no other pin has changed")

        # Arm, and move a value.
        await link.move()
        await asyncio.sleep(1)
        p = board.pulses()
        assert p and all(abs(us - 1450) < 1.5 for _, us in p), p
        periods = [b[0] - a[0] for a, b in zip(p, p[1:])]
        assert all(abs(x - 20) < 0.01 for x in periods), periods
        ok(f"armed: {len(p)} pulses of {p[0][1]:.1f} us, one every {min(periods):.3f} to {max(periods):.3f} ms")
        link.ask("set", 0, 180_000_000)
        await asyncio.sleep(1)
        p = board.pulses()
        steps = [b[1] - a[1] for a, b in zip(p, p[1:])]
        # 240 degrees a second are 4.8 in a step, which are 50.7 us.
        assert abs(p[-1][1] - 2400) < 1.5, p[-1]
        assert max(steps) < 2 * 51.5 and sorted(steps)[-3] < 51.5 and min(steps) > -1.5, steps
        ok(f"asked for 180 degrees: up to {p[-1][1]:.1f} us, by {sorted(steps)[-3]:.1f} us a pulse, at the most {max(steps):.1f}")
        assert all(abs(b[0] - a[0] - 20) < 0.01 for a, b in zip(p, p[1:])), "a wave was cut or doubled"

        # A frame that was sent before, and one that is nobody's.
        beat, arm = [s for s in link.sent if s[0] == 5][0], [s for s in link.sent if s[0] == 4][0]
        spoilt = bytes([*beat[:-1], beat[-1] ^ 1])

        # Stop.
        before = len(board.pulses())
        link.ask("back")
        await link.until(lambda: link.mode() == 0)
        await asyncio.sleep(0.2)
        end = board.pulses()[-1]
        await asyncio.sleep(0.5)
        assert board.pulses()[-1] == end and abs(end[1] - 2400) < 1.5 and before
        ok("stopped: the last pulse is a whole one, and none follows")
        for name, frame in ("the old arm", arm), ("an old beat", beat), ("a spoilt frame", spoilt), ("11 bytes of nothing", b"\7" * 11):
            await link.write(frame, answered=True)
            await asyncio.sleep(0.25)
            assert link.mode() == 0 and board.pulses()[-1] == end, name
        try:
            await link.write(b"\1" * 54, answered=True)
            raise AssertionError("54 bytes were taken")
        except ATT_Error as error:
            assert error.error_code == 0x0D, error
        ok("the arm of before, a beat of before, a spoilt frame and nonsense change nothing; 54 bytes are refused")

        # The app is put away: connected still, and says nothing.
        await link.move()
        await asyncio.sleep(0.4)
        link.is_mute = True
        await link.until(lambda: link.mode() == 2)
        await asyncio.sleep(0.3)
        ticks, last = [h for h in link.heard if h[0] == 2], int.from_bytes([s for s in link.sent if s[0] == 5][-1][9:13], "little")
        first_safe = next(int.from_bytes(h[9:13], "little") for h in ticks if h[13] == 2)
        assert first_safe - last <= 4, (last, first_safe)
        link.is_mute = False
        end = board.pulses()[-1]
        await link.until(lambda: link.mode() == 0)
        await asyncio.sleep(0.5)
        assert board.pulses()[-1] == end and link.app.ask("allowed") == "false"
        ok(f"the app fell silent after its answer to tick {last}: the board stopped by itself at tick {first_safe}, and stayed so")

        # A piece of the program is moved by nobody but a new tap.
        await link.move()
        await asyncio.sleep(0.4)
        gone = len(board.pulses())
        await link.close()
        await asyncio.sleep(1)
        after = len(board.pulses()) - gone
        changes = board.pins[SERVO]
        assert after <= 3, after
        ok(f"the link dropped while it moved: {after} pulses more, and then none")
        old = beat, arm, [s for s in link.sent if s[0] == 3][0]

        # A second link, with the frames of the first.
        link.app.close()
        link = Link(ipad, App(desk, KEY))
        link.is_mute = True
        await link.open((await find(ipad)).address)
        await link.until(lambda: link.heard)
        for frame in old:
            await link.write(frame, answered=True)
        await asyncio.sleep(0.5)
        assert {h[0] for h in link.heard} == {1}, "it took the hello of an earlier session"
        link.is_mute = False
        await link.hold()
        for frame in old:
            await link.write(frame, answered=True)
        await asyncio.sleep(0.3)
        assert link.mode() == 0 and board.pins[SERVO][-1][1] != "1" and len(board.pulses()) == gone + after
        assert board.said("flash")[-1][1] == "write" and len(board.said("flash")) == 4
        ok("found and linked again under a new number; the frames of the first link are worth nothing; it holds and moves nothing")

        # The processor hangs while it moves.
        await link.move()
        await asyncio.sleep(0.5)
        board.say("freeze")
        await link.until(lambda: board.said("dog"))
        froze, dog = float(board.said("frozen")[0][1]), float(board.said("dog")[0][1])
        await asyncio.sleep(1)
        assert dog - froze <= 201 and not [p for p in board.pulses() if p[0] > dog], (froze, dog)
        ok(f"the processor hung while it moved: the watchdog started the chip anew after {dog - froze:.0f} ms, and no pulse follows")
        await pull_out(board, plug)
        number = board.number()

        # Another key.
        plug = await plug_in(board)
        stranger = await Link(ipad, App(desk, OTHER)).open((await find(ipad)).address)
        stranger.app.ask("open")
        await stranger.until(lambda: "stranger" in stranger.answers)
        for frame in old:
            await stranger.write(frame, answered=True)
        await stranger.until(stranger.is_over.is_set, 15)
        assert {h[0] for h in stranger.heard} == {1} and not stranger.sent and not board.pins, board.pins
        ok(f"an app with another key is told so and gets nothing; the board sends it away after {len(stranger.heard) / 10:.0f} s")
        written = len(board.said("flash"))
        for _ in range(3):
            narrow = await Link(ipad, App(desk, KEY)).open((await find(ipad)).address, width=0)
            await asyncio.sleep(0.5)
            assert not narrow.heard, "it speaks over a narrow link"
            await narrow.close()
        assert len(board.said("flash")) == written
        ok("over packets of 20 bytes it says nothing; strangers use up no number")
        await pull_out(board, plug)

        # The power goes while the number is written, or a sector erased.
        numbers = [number, board.number()]
        for cut in (1, 2, 1, 2, 2, 1):
            plug = await plug_in(board, "--cut", str(cut))
            await board.reader
            assert "-cut" in board.said("flash")[-1][1], board.lines
            numbers.append(board.number())
            await pull_out(board, plug)
        plug = await plug_in(board, "--erase", "400")
        link = await Link(ipad, App(desk, KEY)).open((await find(ipad)).address)
        await link.hold()
        assert not board.said("dog")
        await pull_out(board, plug)
        numbers.append(board.number())
        assert numbers == sorted(numbers) and numbers[-1] > numbers[-2], numbers
        ok(f"the power cut in three erasures and three writes: the number goes {numbers} and the board links again")

        # Installed again: another key, and the number goes on.
        plug = await plug_in(board, *file(OTHER))
        link = await Link(ipad, App(desk, OTHER)).open((await find(ipad)).address)
        await link.hold()
        await pull_out(board, plug)
        assert board.number() == numbers[-1] + 1, (board.number(), numbers)
        ok("installed again with a new key: the number goes on")

        # The most that a table can ask for.
        plug = await plug_in(board)
        link = await Link(ipad, App(desk, OTHER)).open((await find(ipad)).address)
        await link.hold("busy")
        await link.move()
        link.ask("set", 0, 180_000_000)
        began, heard = await board.ms(), len(link.heard)
        while (took := await board.ms() - began) < 5000:  # this much work is slow to emulate
            await asyncio.sleep(0.1)
        ticks = len(link.heard) - heard
        waves = {pin: board.pulses(pin) for pin in board.pins}
        assert set(waves) == {2, 4, 6, 8, 10, 12, 14, 16} and link.mode() == 1, waves.keys()
        for pin, p in waves.items():
            assert all(abs(b[0] - a[0] - 20) < 0.01 for a, b in zip(p, p[1:])) and len(p) > 240, (pin, p[:9])
        assert abs(took / ticks - 100) < 3, (took, ticks)
        await pull_out(board, plug)
        ok(f"seven formulas of 15 steps and eight waves: a tick every {took / ticks:.1f} ms; {unused(board)} bytes of the memory never used")

        # No whole key.
        flash = bytearray(board.flash.read_bytes())
        flash[0x1FD000 + 20] ^= 4
        board.flash.write_bytes(flash)
        plug = await plug_in(board)
        assert await find(ipad, 6) is None and not board.pins and not board.said("flash")
        await pull_out(board, plug)
        ok("with a key that is not whole it cannot be found, writes nothing and moves nothing")

        # The image that goes to a board. There is no radio here, so this is what a board does whose radio is broken.
        await board.start(*file(KEY, "rev0-pico-w"))
        await asyncio.sleep(12)
        await board.off()
        dog = float(board.said("dog")[0][1])
        assert 10_000 < dog < 10_500 and not board.pins and not board.said("flash"), board.lines
        ok(f"the board's own image without a radio: it starts anew after {dog / 1000:.1f} s; no pin changes and no number is used up")


if len(sys.argv) == 3:
    sys.argv.append(next(HERE.glob("desk/target/*/debug/desk")))
try:
    asyncio.run(asyncio.wait_for(main(*sys.argv[1:4]), 400))
except BaseException:
    print("the board said last:", *board.lines[-12:], sep="\n  ", file=sys.stderr)
    raise
print("ok")
os._exit(0)

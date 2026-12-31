#!/usr/bin/env python3
"""Cuts the image out of the firmware's ELF, and checks the file for a board as the chip's boot ROM reads it.

    image.py cut <elf> <image>
    image.py sum <image>
    image.py check <uf2> <image> <key, 64 digits>

It shares no code with what writes the file (core/link/src/uf2.rs), so the one checks the other. Pages are those of the RP2040
datasheet, build date 2026-11-19 in its second page, as printed at the foot.
"""
import hashlib
import struct
import sys

MAGIC = (0x0A324655, 0x9E5D5157, 0x0AB16F30)
FAMILY_PRESENT = 0x2000
RP2040 = 0xE48BFF56  # page 143
FLASH, FLASH_END = 0x10000000, 0x10200000
RAM, RAM_END = 0x20000000, 0x20042000
PAGE, SECTOR = 256, 4096
KEY = FLASH_END - 3 * SECTOR


def cut(elf, to):
    data = open(elf, "rb").read()
    assert data[:5] == b"\x7fELF\x01", "not a 32-bit ELF"
    offset, size, count = struct.unpack_from("<I", data, 28)[0], *struct.unpack_from("<HH", data, 42)
    image = bytearray()
    for i in range(count):
        kind, at, _, physical, length = struct.unpack_from("<5I", data, offset + i * size)
        if kind == 1 and length:
            at_image = physical - FLASH
            assert 0 <= at_image and physical + length <= KEY, f"{length} bytes at {physical:#x} are not the image's"
            image.extend(b"\0" * (at_image + length - len(image)))
            image[at_image : at_image + length] = data[at : at + length]
    # The key's page comes after a gap. The boot ROM writes a file with a gap wrongly unless every sector before the last is
    # whole (RP2040-E14, page 603).
    image.extend(b"\0" * (-len(image) % SECTOR))
    open(to, "wb").write(image)


def say_sum(image):
    data = open(image, "rb").read()
    print(f"{len(data)} bytes, SHA-256 {hashlib.sha256(data).hexdigest()}")


def crc32_mpeg2(data):
    crc = 0xFFFFFFFF
    for byte in data:
        crc ^= byte << 24
        for _ in range(8):
            crc = (crc << 1 ^ (0x04C11DB7 if crc & 0x80000000 else 0)) & 0xFFFFFFFF
    return crc


def check(uf2, image, key):
    data, image, key = open(uf2, "rb").read(), open(image, "rb").read(), bytes.fromhex(key)
    assert data and len(data) % 512 == 0, "not a whole number of blocks"
    count, flash = len(data) // 512, {}
    for n in range(count):
        block = data[n * 512 : n * 512 + 512]
        m0, m1, flags, address, size, number, total, family = struct.unpack_from("<8I", block)
        end = struct.unpack_from("<I", block, 508)[0]
        assert (m0, m1, end) == MAGIC, f"block {n}: wrong magic"
        assert flags == FAMILY_PRESENT and family == RP2040, f"block {n}: flags {flags:#x}, family {family:#x}"
        assert size == PAGE and address % PAGE == 0, f"block {n}: {size} bytes at {address:#x}"
        assert FLASH <= address and address + size <= FLASH_END, f"block {n}: {address:#x} is outside the flash"
        assert number == n and total == count, f"block {n}: says {number} of {total}, the file has {count}"
        assert address not in flash, f"block {n}: {address:#x} written twice"
        flash[address] = block[32 : 32 + PAGE]

    sectors = sorted({a // SECTOR * SECTOR for a in flash})
    for sector in sectors[:-1]:
        assert all(sector + p in flash for p in range(0, SECTOR, PAGE)), f"{sector:#x} is not whole (RP2040-E14)"
    assert sectors[-1] == KEY and not any(a > KEY for a in flash), "it writes behind the key"
    assert data[-512 + 12 : -512 + 16] == struct.pack("<I", KEY), "the last block is not the key's"
    assert flash.pop(KEY) == (b"Rev0 key" + key + bytes(255 - b for b in key)).ljust(PAGE, b"\0"), "another key"
    assert b"".join(flash[a] for a in sorted(flash)) == image and max(flash) == FLASH + len(image) - PAGE, "another image"

    stored, worked_out = struct.unpack_from("<I", image, 252)[0], crc32_mpeg2(image[:252])
    assert any(image[:252]) and stored == worked_out, f"boot2: sum {stored:#x}, should be {worked_out:#x}"
    stack, reset = struct.unpack_from("<2I", image, PAGE)
    assert RAM < stack <= RAM_END and stack % 8 == 0, f"first stack pointer {stack:#x}"
    assert reset & 1 and FLASH <= reset < FLASH + len(image), f"reset vector {reset:#x}"
    print(f"ok: {count} blocks; image to {FLASH + len(image):#x}, key at {KEY:#x}; boot2 {stored:#010x}, stack {stack:#x}")


if __name__ == "__main__":
    {"cut": cut, "sum": say_sum, "check": check}[sys.argv[1]](*sys.argv[2:])

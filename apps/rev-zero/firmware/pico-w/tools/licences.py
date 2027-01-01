"""Writes the licence of everything in the image into core/licences, where the app's own list takes it from.

    python3 -I tools/licences.py          writes it
    python3 -I tools/licences.py check    fails when what is there is not what the crates say

Needs the files of the radio (tools/fetch-radio.sh) and cargo.
"""

import json
import pathlib
import re
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent.parent
TARGET = "thumbv6m-none-eabi"
WRITTEN = HERE / "../../core/licences/Rev0 for the Pico W.txt"
MIT = """Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE."""
BSD = """Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE."""

ZERO = """Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE."""


def cargo(*arguments: str) -> str:
    return subprocess.run(["cargo", *arguments], cwd=HERE, check=True, capture_output=True, text=True).stdout


def texts(package: dict) -> list[str]:
    """The licence files of a crate, which for a crate from git may lie at the top of its repository."""
    folder = pathlib.Path(package["manifest_path"]).parent
    top = folder.parent if (package["source"] or "").startswith("git+") else folder
    for place in dict.fromkeys((folder, top)):
        found = sorted(f for f in place.iterdir() if f.is_file() and re.match(r"licen[cs]e|copying|notice|unlicense", f.name, re.I))
        # Of Embassy's documents, which are not in the image.
        found = [f for f in found if "CC-BY" not in f.name]
        # Where the MIT licence is on offer it is the one used.
        if "MIT" in package["license"] and any("MIT" in f.name.upper() for f in found):
            found = [f for f in found if "APACHE" not in f.name.upper()]
        if found:
            return ["\n".join(line.rstrip() for line in f.read_text().strip().splitlines()) for f in found]
    return []


packages = {(p["name"], p["version"]): p for p in json.loads(cargo("metadata", "--locked", "--format-version", "1", "--filter-platform", TARGET))["packages"]}
inside = {
    tuple(line.split()[:2])
    for line in cargo("tree", "--locked", "--edges", "normal,no-proc-macro", "--target", TARGET, "--prefix", "none", "--format", "{p}").splitlines()
    if line.strip()
}
# The same words of several crates are written once, under all their names.
groups: dict[str, list[str]] = {}
for name, version in sorted(inside):
    version = version.removeprefix("v")
    if name.startswith("rev-zero-"):
        continue
    package = packages[name, version]
    found = texts(package)
    if not found:
        who = ", ".join(re.sub(r"\s*<[^>]*>", "", a) for a in package["authors"]) or f"The authors of {name}"
        words = MIT if "MIT" in package["license"] else {"BSD-3-Clause": BSD, "0BSD": ZERO}.get(package["license"])
        if words is None:
            sys.exit(f"{name} {version} ({package['license']}) ships no licence text, and none is written here.")
        found = [f"Copyright (c) {who}\n\n{words}"]
    groups.setdefault("\n\n".join(found), []).append(f"{name} {version} ({package['license']})")

radio = (HERE / "radio/LICENSE-permissive-binary-license-1.0.txt").read_text().strip()
parts = [
    "Rev0's firmware for the Raspberry Pi Pico W, which this app puts on a board, is made of the following.",
    "The firmware of the radio's chip, CYW43439, by Infineon and Cypress\n\n" + radio,
    "The radio's Bluetooth firmware, as published with cyw43-driver (MIT)\n\nCopyright (C) 2019-2026 George Robotics Pty Ltd\n\n" + MIT,
    "The second boot stage and the program for the radio's bus (BSD-3-Clause)\n\nCopyright (c) 2019-2021 Raspberry Pi (Trading) Ltd.\n\n" + BSD,
    *("\n".join(names) + "\n\n" + words for words, names in sorted(groups.items(), key=lambda g: g[1][0])),
]
text = ("\n\n" + "-" * 72 + "\n\n").join(parts) + "\n"

if sys.argv[1:] == ["check"]:
    if not WRITTEN.exists() or WRITTEN.read_text() != text:
        sys.exit("core/licences/Rev0 for the Pico W.txt is not what the crates say. Run python3 -I tools/licences.py.")
else:
    WRITTEN.write_text(text)
print(f"{len(inside)} crates, {len(groups)} texts")

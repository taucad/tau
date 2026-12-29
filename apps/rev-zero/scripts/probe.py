import re, sys

UNIT = {"K": 1 / 1024, "M": 1, "G": 1024}


def regions(path):
    """Dirty and swapped megabytes for each kind of region."""
    found = {}
    for line in open(path, errors="replace"):
        match = re.match(r"^(\S.*?)\s{2,}((?:[\d.]+[KMG]?\s+){6,}.*)$", line)
        if match:
            sizes = [float(n) * UNIT.get(u, 0) for n, u in re.findall(r"([\d.]+)([KMG]?)", match[2])]
            found[match[1]] = found.get(match[1], 0) + sizes[2] + sizes[3]
        elif line.startswith("Physical footprint"):
            print("  ", line.strip())
    return found


def objects(path):
    """Kilobytes for each class of object."""
    found = {}
    for line in open(path, errors="replace"):
        match = re.match(r"^\s*(\d+)\s+(\d+)\s+[\d.]+\s+(\S.*)$", line)
        if match:
            name = re.sub(r"\s{2,}", " ", match[3].strip())
            found[name] = found.get(name, 0) + int(match[2]) / 1024
    return found


for title, read, least, first, last in (("MB dirty", regions, 0.2, 1, 2), ("KB of objects", objects, 40, 3, 4)):
    before, after = read(sys.argv[first]), read(sys.argv[last])
    changes = sorted(((after.get(k, 0) - before.get(k, 0), k) for k in before.keys() | after.keys()), key=lambda c: -abs(c[0]))
    print(f"  {title}, {len(before)} kinds:", "; ".join(f"{k} {c:+.1f}" for c, k in changes[:14] if abs(c) >= least) or "nothing changed")

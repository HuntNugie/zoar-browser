#!/usr/bin/env python3
"""Record ephemeral build disk consumption without collecting user data."""
import argparse
import json
import os
import pathlib
import shutil

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("root", type=pathlib.Path)
parser.add_argument("phase", choices=("start", "before-build", "finish"))
args = parser.parse_args()
disk = shutil.disk_usage(args.root)
summary = {"phase": args.phase, "diskFreeBytes": disk.free, "diskCapacityBytes": disk.total}
if args.phase == "finish":
    sizes = {}
    for name in ("work/engine", "work/obj-zoar-artifact", "mozbuild", "artifacts"):
        path = args.root / name
        if path.is_dir():
            sizes[name] = sum(
                os.stat(os.path.join(directory, file), follow_symlinks=False).st_size
                for directory, _, files in os.walk(path)
                for file in files
            )
    summary["buildDirectoryBytes"] = sizes
print(json.dumps(summary))
# The known Linux checkout and object directory take about 6.2 GiB. Budget
# additional room for tool downloads, tests, and packaging scratch space.
minimum = {"start": 11, "before-build": 5}.get(args.phase, 0) * 1024**3
if disk.free < minimum:
    raise SystemExit(f"Insufficient runner free space for {args.phase}: {disk.free} bytes, need {minimum}")

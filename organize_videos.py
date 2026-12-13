"""Move intact recordings from the downloaded dataset into Videos-origin."""
import argparse
from pathlib import Path

root = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("source", nargs="?", type=Path, default=root, help="MP4 directory (default: repository root)")
parser.add_argument("--apply", action="store_true", help="move files (default is preview)")
args = parser.parse_args()
destination = root / "Videos-origin"
files = sorted(p for p in args.source.iterdir() if p.is_file() and p.suffix.lower() == ".mp4")
for src in files:
    target = destination / src.name
    if target.exists() or target.is_symlink():
        raise SystemExit(f"Already exists: {target}")
if args.apply:
    destination.mkdir(exist_ok=True)
for src in files:
    print(f"{src.name} -> Videos-origin/{src.name}")
    if args.apply:
        src.rename(destination / src.name)
print(len(files), "moved" if args.apply else "planned")

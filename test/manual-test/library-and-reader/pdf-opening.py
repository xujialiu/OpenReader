#!/usr/bin/env python3
"""Measure a recorded Library row tap, PDF viewport, first swipe and Play.

See pdf-opening.md for staging, control images and how to mark the input frames.
Frame numbers start at zero. Keep the recording and extracted pages private.
"""
import argparse
import datetime
import json
import math
import re
import subprocess
from pathlib import Path

from PIL import Image, ImageChops


def trace(log, page):
    pattern = re.compile(r"^(.*?) \[probe\] pdf-open (\w+) ([\w-]+) (.*)$")
    data = {}
    document = None
    for line in log.read_text().splitlines():
        match = pattern.fullmatch(line)
        if not match:
            continue
        stamp, doc, stage, payload = match.groups()
        if stage in data or (document and document != doc):
            raise ValueError("Give trace exactly one Library-open attempt")
        document = doc
        wall = datetime.datetime.strptime(stamp, "%Y-%m-%d %H:%M:%S.%f %z").timestamp() * 1000
        fields = json.loads(payload) if payload.startswith("{") else dict(s.split("=", 1) for s in payload.split())
        data[stage] = (wall, fields)

    row, touch = data["library-row"]
    if touch["held"] != "false":
        raise ValueError("A return to a held Reading cannot measure a Library open")
    _, ready = data["native-ready"]
    release = float(touch["touchUptimeMs"])
    if not math.isfinite(release) or not 0 < release <= ready["nativeReadyUptimeMs"]:
        raise ValueError("Missing native row touch release or mismatched uptime clock")
    origin = ready["nativeReadyAtMs"] - ready["nativeReadyUptimeMs"] + release

    def delta(ms):
        return round(ms - origin, 1)

    def duration(stage, field):
        value = data.get(stage, (None, {}))[1].get(field)
        return float(value) if value is not None else None

    if delta(row) < -2 or ready["nativeReadyAtMs"] < row - 2:
        raise ValueError("Touch, native and Debug Log clocks are inconsistent")
    _, drag = data.get("first-drag", (None, {}))
    _, moved = data.get("moved", (None, {}))
    installed = drag.get("lastImageAtMs") if drag.get("complete") and page in drag.get("pages", []) else None
    result = {
        "document": document, "expectedPage": page, "rowHandlerMs": delta(row),
        "geometryLoopMs": round(ready["geometryMs"], 1), "nativeReadyMs": delta(ready["nativeReadyAtMs"]),
        "nativeReadyPage": ready["page"], "jsReceivedReadyMs": delta(data["native-ready"][0]),
        "layoutSource": data.get("reader-layout", (None, {}))[1].get("source"),
        "sourceRequestMs": duration("prepared", "readMs"),
        "layoutPreparationMs": duration("prepared", "layoutMs"),
        "readerAttachMs": duration("attached", "attachMs"),
        "jsAttachedMs": delta(data["attached"][0]) if "attached" in data else None,
        "jsReportedPage": data.get("attached", (None, {}))[1].get("page"),
        "jsPlayEnabledMs": delta(data["play-enabled"][0]) if "play-enabled" in data else None,
        "gestureRecognizedMs": delta(drag["dragAtMs"]) if drag else None, "visiblePagesAtDrag": drag.get("pages"),
        "lastVisibleTileImageAssignedMs": delta(installed) if installed is not None else None,
        "gestureMovedMs": delta(moved["movedAtMs"]) if moved else None, "deltaY": moved.get("deltaY"),
    }
    print(json.dumps(result, indent=2))
    return 0


def unpack(movie, folder):
    folder.mkdir(parents=True, exist_ok=True)
    if any(folder.iterdir()):
        raise ValueError("Use an empty frame directory for this recording")
    result = subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_frames",
        "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", movie,
    ])
    pts = [float(f["best_effort_timestamp_time"]) for f in json.loads(result)["frames"]]
    if not pts or any(b <= a for a, b in zip(pts, pts[1:])):
        raise ValueError("Cannot identify increasing presentation times for every video frame")
    subprocess.run(["ffmpeg", "-v", "error", "-i", movie, "-map", "0:v:0",
                    "-fps_mode", "passthrough", "-start_number", "0", folder / "%06d.png"], check=True)
    if len(list(folder.glob("*.png"))) != len(pts):
        raise ValueError("Decoded frame count differs from the timestamp index")
    (folder / "pts.json").write_text(json.dumps(pts))
    print(f"{len(pts)} frames, first PTS {pts[0]} s, last PTS {pts[-1]} s")


def difference(frame, reference):
    # A missing edge tile or saved sentence can cover little of the full page.
    # Compare the worst local mean channel difference in 8 x 8 pixel patches.
    return max(high for _, high in ImageChops.difference(frame, reference).reduce(8).getextrema())


def measure(args):
    pts = json.loads((args.frames / "pts.json").read_text())
    first, last = args.tap
    if not 0 <= first <= last < len(pts):
        raise ValueError("Tap interval is outside the recording")
    if args.viewport and not (args.swipe is not None and args.moved is not None and last < args.swipe < args.moved < len(pts)):
        raise ValueError("For the viewport, mark the last frame before the swipe and the first moved frame")
    if not args.viewport and not args.play:
        raise ValueError("Select a viewport, Play, or both")
    with Image.open(args.reference) as image:
        reference = image.convert("RGB")
    boxes = [box for box in (args.viewport, args.play) if box]
    for left, top, right, bottom in boxes:
        if not (0 <= left < right <= reference.width and 0 <= top < bottom <= reference.height):
            raise ValueError("Crop is outside the reference screenshot")
    regions = [reference.crop(box) for box in boxes]
    scores = [[] for _ in boxes]
    for i in range(first, len(pts)):
        with Image.open(args.frames / f"{i:06d}.png") as image:
            if image.size != reference.size:
                raise ValueError("Capture and reference dimensions differ")
            for matches, box, region in zip(scores, boxes, regions):
                matches.append(difference(image.crop(box).convert("RGB"), region) <= args.tolerance)

    def elapsed(end, start):
        return round(1000 * (pts[end] - pts[start]), 1)

    def onset(matches, end):
        # Only the last uninterrupted matching interval qualifies. A temporary
        # early match that jumps away during restoration is a later opening.
        if matches[0] or not matches[end - first]:
            return None
        prior = max(i for i in range(end - first) if not matches[i]) + first
        return {"frame": prior + 1, "ms": [max(0, elapsed(prior, last)), elapsed(prior + 1, first)]}

    result = {"tapFrames": [first, last]}
    complete = True
    if args.viewport:
        page = scores[0]
        visible = onset(page, args.swipe)
        moved = not page[args.moved - first]
        complete = bool(visible and moved)
        result.update(preSwipeFrame=args.swipe, movedFrame=args.moved, targetPixels=visible,
                      viewportChangedAfterSwipe=moved,
                      openingTimeBoundsMs=[visible["ms"][0], elapsed(args.moved, first)] if complete else None)
    if args.play:
        enabled = onset(scores[-1], len(pts) - 1)
        result["visiblePlay"] = enabled
        complete = complete and enabled is not None
    print(json.dumps(result, indent=2))
    return 0 if complete else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    extract = commands.add_parser("frames")
    extract.add_argument("movie", type=Path)
    extract.add_argument("folder", type=Path)
    diagnostics = commands.add_parser("trace", help="one attempt's Debug Log milestones from row touch release")
    diagnostics.add_argument("log", type=Path)
    diagnostics.add_argument("--page", required=True, type=int, help="expected zero-based physical page")
    score = commands.add_parser("measure")
    score.add_argument("frames", type=Path)
    score.add_argument("--reference", required=True, type=Path)
    score.add_argument("--viewport", type=int, nargs=4, metavar=("L", "T", "R", "B"))
    score.add_argument("--play", type=int, nargs=4, metavar=("L", "T", "R", "B"))
    score.add_argument("--tap", required=True, type=int, nargs=2, metavar=("EARLIEST", "LATEST"))
    score.add_argument("--swipe", type=int, help="last settled frame before the real swipe")
    score.add_argument("--moved", type=int, help="first observed viewport displacement from that swipe")
    score.add_argument("--tolerance", type=int, default=8, choices=range(0, 256), metavar="0..255")
    args = parser.parse_args()
    if args.command == "frames":
        unpack(args.movie, args.folder)
        return 0
    if args.command == "trace":
        return trace(args.log, args.page)
    return measure(args)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (KeyError, ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(f"Incomplete timing evidence: {error}")

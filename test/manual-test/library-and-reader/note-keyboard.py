#!/usr/bin/env python3
"""Verify the keyboard on reopening a passage’s Note editor with one touch."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'kit'))
from ax import centre_of, frame, read_tree, touch, walk


def editor_with_keys(tree):
    nodes = [node for node, _, _ in walk(tree)]
    window = next(node for node in nodes if node.get('type') == 'Application')
    left, top, width, height = frame(window)
    field = any(n.get('type') == 'TextArea' and (n.get('AXLabel') or '').startswith('Note text') for n in nodes)
    for node in nodes:
        if node.get('type') != 'Button' or (node.get('AXLabel') or '').lower() not in ('q', 'return'):
            continue
        x, y, w, h = frame(node)
        if field and w > 0 and h > 0 and left <= x < left + width and top <= y < y + h <= top + height:
            return True
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('udid')
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    before = read_tree(args.udid)
    (args.output / 'control.json').write_text(json.dumps(before))
    if not editor_with_keys(before):
        sys.exit('Setup: open the Note editor with the software keyboard visibly on screen.')
    if touch(args.udid, before, 'Done', False) != 0:
        sys.exit('Setup: Done was not touched.')
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        tab = read_tree(args.udid)
        action = 'Edit note' if centre_of(tab, 'Edit note') else 'Add note'
        if centre_of(tab, action) and not centre_of(tab, 'Done'):
            break
    else:
        sys.exit('Setup: the Highlight tab did not return.')
    if touch(args.udid, tab, action, False) != 0:
        sys.exit(f'Setup: {action} was not touched.')
    # Only observe from this point. Typing, touching the editor and toggling
    # the simulator keyboard would all invalidate the one-touch check.
    deadline = time.monotonic() + 5
    while True:
        opened = read_tree(args.udid)
        visible = editor_with_keys(opened)
        if visible or time.monotonic() >= deadline:
            break
    (args.output / 'after-one-touch.json').write_text(json.dumps(opened))
    subprocess.run(['xcrun', 'simctl', 'io', args.udid, 'screenshot', str(args.output / 'after-one-touch.png')], check=True)
    if not visible:
        sys.exit(f'FAIL: {action} did not present the editor with on-screen keys.')
    print(f'PASS: Done, then one {action} touch, presented the editor with on-screen keys.')


if __name__ == '__main__':
    main()

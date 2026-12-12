"""Check actual label pixels from GeneralFontsProbe.testMenuRowsAfterScroll (#563)."""
import json
from pathlib import Path
import re
import sys

from PIL import Image


def inspect(log, attachments):
    manifest = json.loads((attachments / 'manifest.json').read_text())
    images = {item['suggestedHumanReadableName'].split('_')[0]: attachments / item['exportedFileName']
              for group in manifest for item in group['attachments'] if item['exportedFileName'].endswith('.png')}
    passed = True
    for step in ('initial', 'up-1', 'returned-1', 'up-2', 'returned-2'):
        line = next(line for line in log.splitlines() if f'SCROLL563 {step} ' in line)
        frames = {name: tuple(map(float, rect.split(', '))) for name, rect in re.findall(r'(bar|height)=\(([^)]+)\)', line)}
        left, top, _, height = frames['height']
        if abs(height - 53) > 1:
            raise ValueError(f'{step} needs a one-line Drawer height row, saw {height} pt')
        image = Image.open(images['general-scroll-' + step]).convert('L')
        scale = image.width / frames['bar'][2]
        # Measure only the first words of Drawer height. Compare against the
        # same card in its unpainted left margin, in either colour scheme.
        def ink(y):
            background = image.getpixel((round((left + 10) * scale), y))
            return sum(abs(image.getpixel((x, y)) - background) > 65
                       for x in range(round((left + 16) * scale), round((left + 95) * scale)))

        rows = [ink(y) for y in range(round((top + 1) * scale), round((top + height - 1) * scale))]
        gap = sum(rows[:round(12 * scale)])
        label = sum(rows[round(16 * scale):round(37 * scale)])
        # The upper 12 pt below the separator must be empty. A missing
        # screenshot or a blank row cannot pass as a correctly clipped menu.
        valid = gap < scale ** 2 and label > 25 * scale ** 2
        print(step, f'gap pixels={gap} label pixels={label}', 'PASS' if valid else 'FAIL')
        passed &= valid
    return passed


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit('Usage: check-menu-scroll.py TEST_LOG ATTACHMENTS_DIR')
    sys.exit(0 if inspect(Path(sys.argv[1]).read_text(), Path(sys.argv[2])) else 1)

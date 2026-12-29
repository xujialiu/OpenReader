"""Read fresh, complete Debug Log lines from a file and byte offset.

Shell probes call this with the Debug Log directory to get a position,
then with the same directory and that position to print subsequent lines.
"""
from pathlib import Path
import re
import sys

NUMBERED = re.compile(r'debug-log-(\d{6})\.txt')


def log_files(path):
    if not NUMBERED.fullmatch(path.name):
        return [path]
    return sorted(p for p in path.parent.iterdir() if NUMBERED.fullmatch(p.name) and p.is_file())


def read_after(path, offset):
    """Follow the writer's numbered files, never bridging a missing part."""
    files = [p for p in log_files(path) if p >= path]
    if not files or files[0] != path:
        raise ValueError('Captured Debug Log file is no longer present')
    first = NUMBERED.fullmatch(path.name)
    lines = []
    for index, file in enumerate(files):
        if first and int(NUMBERED.fullmatch(file.name)[1]) != int(first[1]) + index:
            raise ValueError('Missing intermediate Debug Log file')
        with file.open('rb') as stream:
            size = stream.seek(0, 2)
            # A truncation starts from zero. Otherwise ignore any line which
            # began before capture, even if its last bytes only just arrived.
            start = offset if not index and size >= offset else 0
            stream.seek(max(0, start - 1))
            if start and stream.read(1) != b'\n':
                stream.readline()
            parts = stream.read().split(b'\n')
        partial = parts.pop()
        if partial and file != files[-1]:
            raise ValueError('Incomplete record before Debug Log rotation')
        lines.extend(parts)
    return lines, partial


def position(directory):
    files = log_files(directory / 'debug-log-000001.txt')
    if not files:
        raise ValueError('No Debug Log files')
    return files[-1], files[-1].stat().st_size


def main(directory, marker=None):
    if marker is None:
        file, offset = position(directory)
        print(f'{file.name}:{offset}')
        return
    name, _, offset = marker.partition(':')
    if not NUMBERED.fullmatch(name) or not offset.isdecimal():
        raise ValueError('Invalid Debug Log position')
    lines, _ = read_after(directory / name, int(offset))
    # A line that is still being written will be complete on a later poll.
    for line in lines:
        sys.stdout.buffer.write(line + b'\n')


if __name__ == '__main__':
    try:
        main(Path(sys.argv[1]), *sys.argv[2:])
    except (OSError, ValueError) as error:
        sys.exit(str(error))

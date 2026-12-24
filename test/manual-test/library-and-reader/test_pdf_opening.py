"""Host controls for the PDF opening scorer. The pictures contain only coloured rectangles."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from PIL import Image, ImageDraw


KIT = Path(__file__).with_name("pdf-opening.py")


class PdfOpeningTest(unittest.TestCase):
    def test_variable_frame_times_partial_tile_and_independent_play(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest = []
            for i in range(9):
                image = Image.new("RGB", (96, 96), "black")
                draw = ImageDraw.Draw(image)
                if 1 <= i <= 5:
                    draw.rectangle((0, 0, 95, 47), fill="white")
                if i == 3:  # A previously matching target loses a single tile.
                    draw.rectangle((72, 16, 79, 23), fill="black")
                if i >= 7:
                    draw.rectangle((32, 70, 63, 88), fill="white")
                image.save(root / f"{i}.png")
                manifest += [f"file '{i}.png'", f"duration {0.04 * (i + 1)}"]
            (root / "frames.txt").write_text("\n".join(manifest))
            reference = Image.open(root / "4.png").copy()
            reference.paste(Image.open(root / "8.png").crop((0, 50, 96, 96)), (0, 50))
            reference.save(root / "reference.png")
            subprocess.run(["ffmpeg", "-v", "error", "-f", "concat", "-safe", "0", "-i", root / "frames.txt",
                            "-fps_mode", "vfr", "-c:v", "png", root / "sample.mov"], check=True)
            subprocess.run([sys.executable, KIT, "frames", root / "sample.mov", root / "decoded"],
                           capture_output=True, check=True)
            command = [sys.executable, KIT, "measure", root / "decoded", "--reference", root / "reference.png",
                       "--tap", "0", "0"]
            page = ["--viewport", "0", "0", "96", "48", "--swipe", "5", "--moved", "6"]
            play = ["--play", "32", "70", "64", "89"]
            def score(args, expected=0):
                result = subprocess.run(command + args, capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stderr)
                return json.loads(result.stdout)

            both = score(page + play)
            self.assertEqual(both["targetPixels"], {"frame": 4, "ms": [240.0, 400.0]})
            self.assertEqual(both["openingTimeBoundsMs"], [240.0, 840.0])
            self.assertEqual(both["visiblePlay"], {"frame": 7, "ms": [840.0, 1120.0]})
            self.assertEqual(score(play)["visiblePlay"], both["visiblePlay"])
            self.assertEqual(score(page)["targetPixels"], both["targetPixels"])
            bad_swipe = ["--viewport", "0", "0", "96", "48", "--swipe", "3", "--moved", "4"]
            failed = score(bad_swipe + play, 1)
            self.assertIsNone(failed["openingTimeBoundsMs"])
            self.assertEqual(failed["visiblePlay"], both["visiblePlay"])

    def test_input_clock_alignment_and_held_reading(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "debug.txt"
            def line(ms, message):
                return f"1970-01-01 00:01:40.{ms:03d} +00:00 [probe] pdf-open 01234567 {message}\n"
            trial = (line(10, "library-row held=false touchUptimeMs=5000") +
                     line(90, 'native-ready {"page":0,"nativeReadyAtMs":100080,"nativeReadyUptimeMs":5080,"geometryMs":12}') +
                     line(160, "attached page=16 restore=true") +
                     line(200, 'first-drag {"pages":[16,17],"complete":true,"lastImageAtMs":100170,"dragAtMs":100190}') +
                     line(230, 'moved {"movedAtMs":100210,"deltaY":14}'))
            command = [sys.executable, KIT, "trace", log, "--page", "16"]
            log.write_text(trial)
            result = json.loads(subprocess.check_output(command))
            self.assertEqual(result["nativeReadyMs"], 80)
            self.assertEqual(result["lastVisibleTileImageAssignedMs"], 170)
            self.assertEqual(result["gestureMovedMs"], 210)
            self.assertIsNone(result["jsPlayEnabledMs"])
            self.assertIsNone(result["sourceRequestMs"])
            log.write_text(trial.replace(line(160, "attached page=16 restore=true"),
                                         line(125, "prepared readMs=95 layoutMs=19") +
                                         line(160, "attached page=16 restore=true attachMs=32")))
            prepared = json.loads(subprocess.check_output(command))
            self.assertEqual([prepared["sourceRequestMs"], prepared["layoutPreparationMs"],
                              prepared["readerAttachMs"]], [95, 19, 32])
            log.write_text(trial.replace("held=false", "held=true"))
            self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)


if __name__ == "__main__":
    unittest.main()

# Downloads and offline narration

Each recipe is its own file. Read the one for what you are testing, or the one
that names the script or probe you are about to run.

## Before any recipe here

Current offline data lives in `Documents/offline-narration-v2`, including
`catalog.sqlite` and any SQLite WAL/SHM files. The unreleased JSON store was
discarded with the owner's approval; do not restore pre-SQLite backups. Create
fresh fixture downloads before testing persisted playback or management.
Terminate the app before taking or restoring a complete offline-directory
backup so an open database connection cannot keep writing to replaced files.
After restoration, launch the app again before testing.

## Recipes

- [recheck-321.md](recheck-321.md) (#321, #322): retained checks across rule updates,
  no-synthesis foreground Recheck, durable holds, explicit repair, and the
  offline diagnostics. This supersedes the expected lost-check/pause outcomes
  in the historical sentence-boundary migration recipe.

- [offline-narration.md](offline-narration.md): the short fixture's actions
  drawer and rename, Manage downloads' deletion, a name kept across a restart,
  a real download, a second voice's progress without spending quota, saved
  audio played with every request refused, and leaving the app with a task
  queued. `OfflineProbe.swift` (`inspect`, `management`, `alias`, `download`,
  `background`), `second-voice-progress.sh` with `SecondVoiceProbe.swift`,
  `offline-playback.cjs`.
- [fresh-library-and-deletions.md](fresh-library-and-deletions.md) (#13, #14,
  #15): Fish configured from empty settings, which is how the other recipes
  stage the Fish key; the first download into a new voice directory; Delete all
  saved audio and Delete this book actually confirmed; a store the app cannot
  open. `OfflineFixProbe.swift`.
- [download-ring-and-pausing.md](download-ring-and-pausing.md) (#37, #38, #56):
  the ring, pausing one chapter or all of them, Manage downloads listing only
  saved chapters, and the order chapters are written in, across a restart.
  `DownloadRingProbe.swift`, `PauseOrderProbe.swift`.
- [download-away.md](download-away.md) (#75, #76, #77): a download with the app
  in the background, the device locked or a Reading playing; a lock at a chosen
  moment of it; how each chapter preparation ends; the stutter when a download
  starts. `download-away.cjs`, `download-lock-at.cjs`, `download-ahead.cjs`,
  and the kit's `lock-device.sh`, `cdp-rtt.cjs`, `cdp-profile.cjs`,
  `frame-gaps.py`.
- [download-beside-reading.md](download-beside-reading.md) (#75): a Reading
  paused and played again from the lock screen while a download goes on, the
  end of the background time, and the Download drawer while a Reading plays.
  `download-sampler.cjs`, `download-prepare.cjs`, `download-lock-pause.cjs`,
  `download-drawer.sh` with `DownloadBesideReadingProbe.swift`, the kit's
  `lock-device.sh play|pause`.
- [two-finger.md](two-finger.md) (#57, ADR 0045): two-finger sweeps in Files
  and in the Download drawer, holding at the list's edges, and what one finger
  does there. `two-finger.sh`, `TwoFingerProbe.swift`.
- [fish-model-229.md](fish-model-229.md) (#229): the Settings Model list and
  its lock, the two Model/Voice rows, the pause on a Model change (live flip
  and the startup path), seeded per-Model audio for isolation, deletion and
  playback, and the model-less free address. Seeding recipe and its
  `JSON.stringify` hashing pitfall included.
- [download-concurrency.md](download-concurrency.md) (#64, #65): how fast a
  provider answers several requests at once, measured from the Mac; timing a
  chapter download on the simulator; OpenAI Compatible's fallback to MP3 and
  Speechify's queue on the short fixture. `download-concurrency.ts`,
  `DownloadConcurrencyProbe.swift`, the kit's `download-chapter.cjs`.
- [notes/NOTES_2026-10-21.md](../../../notes/NOTES_2026-10-21.md) (#311, the
  window across a Download's chapters): the four timed ABAB runs on Fish and
  the changed interactions on a controlled fake (`fake-kokoro-two-voices.cjs`,
  the Pause Order Fixture at 12–20 s per request). The run's new tools:
  `download-window-sampler.cjs` (samples the runtime's `task.state`,
  `task.writing`/`task.current` and `occupied` through one CDP connection,
  JSONL), `download-run-metrics.cjs` (enqueue→first/last clip, save-gap
  median/p90/max, and the chapter boundary gap attributed through the
  sampler's JSONL).
- For #586, save two Voices of a disposable Document. Switch to the Voice to keep
  in Manage. Check that `Delete all other voices audio` sits beside `Delete all audio`
  and identifies the kept Voice, Provider and Fish Model in its confirmation.
  Cancel once, then confirm. Verify that only the kept audio and Download remain
  on disk and in the catalogue. Manage should still show that Voice with no
  chapters selected and only the left action. [The #306 record](voice-delete-306.md)
  describes the earlier button, which deleted the Voice shown.
  `fake-kokoro-two-voices.cjs` (the kit's fake Kokoro serving two voices,
  `OPENREADER_FAKE_TTS_VOICES` names them) with the kit's
  `download-chapter.cjs` staged both Voices without spending quota.
- [offline-cleanup-313.md](offline-cleanup-313.md) (#313, #176, #175): the
  cleanup/audit/rekey verification on the device — `offline-audit.cjs`
  (catalog-vs-disk agreement, `--strict`), `offline-delete-sampler.cjs`
  (heartbeat + unrelated-Clip reads through CDP during a sweep), the staged
  interrupted deletion raced with a re-download, the 4,193-clip UI voice
  deletion measured, the legacy missing-payload repair, and the bracket rekey
  with a Document deleted mid-pass.
- [sentence-boundaries-batch.md](sentence-boundaries-batch.md) (#240, #245,
  #241, #242): the accepted sentence-boundary batch through the app — the
  pre-batch Reading baseline from a detached worktree's unpatched `sentencex`,
  legacy Downloads staged on it (one paused unfinished), the `segmentation`
  revision's migration (zero automatic synthesis, lost completeness, kept
  clips, persistent pause, explicit Resume/re-download fetching only changed
  text), and the repaired cuts played with painted highlights.
  `fixtures/segmentation-fixture.ts`'s seven books, two Metros, the fake
  Kokoro's request log as the boundary evidence.

# General, Theme, brackets, Manage-downloads delete-all, and Fonts

With the current Debug app connected to Metro and `A Short Test of Reading Aloud` in the Library, run the following methods. The Manage downloads method also needs saved audio in that document.

```sh
bash test/manual-test/kit/run-probe.sh GeneralFontsProbe SIMULATOR_UDID /tmp/openreader-general-fonts-01 \
  -only-testing:testFontFamiliesAvailableOnSystem \
  -only-testing:testGeneralThemeAndBrackets \
  -only-testing:testManageDownloadsDeleteAll \
  -only-testing:testFontsPageListAndBackButton \
  -only-testing:testFontSelectionChangesReadingPage \
  -only-testing:testLatinFontChangesEnglishReadingPage
```

Select the individual methods. The migration check below needs a separately prepared settings file.

`testFontFamiliesAvailableOnSystem` checks that UIKit resolves the five named previews: Georgia, Times New Roman, Palatino, Avenir Next and Helvetica. System and Original Book Font use the interface font for their rows.

`testGeneralThemeAndBrackets` opens Settings → General with real touches,
photographs it, opens the Theme menu (#33) and requires Light, Dark and Match
Device in that order with the system symbols `sun.max`, `moon` and
`circle.lefthalf.filled`, photographs it, picks Light, requires the row to read
`Theme, Light`, then restores whatever theme the device had before the run,
Match Device included (photographed at each step, so both themes are covered
regardless of which one the device started in). It then drives the full bracket interlock in `general-screen.tsx`: the
field cannot be typed into while the switch is on (no keyboard appears),
typing `abc` and `() ()` with the switch off and turning it back on is
refused with the switch staying off, an inline note naming the offending
entry, the `Use <> [] instead` recovery link, and zero `app.alerts` — never a
modal — and a valid non-default list is accepted silently. It ends by
restoring the default list. It never touches Providers or downloads.

`testManageDownloadsDeleteAll` opens the English fixture's Download drawer,
enters Manage downloads, and requires `Delete all audio` next to `Back
to downloads` and a confirmation titled `Delete all audio?` naming a
size. It always cancels — this mode never deletes saved audio — and a saved
SQLite byte count taken before and after confirms nothing was removed.

The font methods attach to an open, paused English reading page or open the short English fixture from the Library. Stage a paragraph with visible Latin letters. `testFontsPageListAndBackButton` checks the seven rows in order, the single checked row, and Back to Appearance. The font methods return to the reader by dismissing Document actions with its grabber.

`testFontSelectionChangesReadingPage` selects Georgia and Helvetica. `testLatinFontChangesEnglishReadingPage` selects Times New Roman and Georgia. Each verifies the selected row and the Font value, captures the unobscured page after every choice, and restores the prior font. Compare the same English passage in the screenshot attachments to verify that the letters change. The original text of a document can already be set in one of the offered fonts.

To verify the `serif`/`sans` id migration, terminate the app, edit the
on-device `settings.json` (`Paths.document`, reachable on the simulator via
`xcrun simctl get_app_container UDID top.xujialiu.openreader data`) to set
`"font": "serif"`, then run the one method that depends on it:

```sh
bash test/manual-test/kit/run-probe.sh GeneralFontsProbe SIMULATOR_UDID /tmp/openreader-general-fonts-migration \
  -only-testing:testMigratedFontShowsGeorgia
```

It launches (picking up the edited file), opens the English fixture's
Appearance, and requires the Font row to read `Font, Georgia`. Restore the
backed-up `settings.json` and relaunch afterward; this mode does not restore
it for you, since it is meant to be run against a deliberately prepared file.

None of these modes ever presses Play.

## Settled menu rows after a short scroll (#563)

With OpenReader paused in the foreground on a portrait iPhone at standard text size, start in the Library, Settings, or at the top of General. Use a fresh output directory with the assigned simulator already silenced.

```sh
bash test/manual-test/kit/run-probe.sh GeneralFontsProbe SIMULATOR_UDID /tmp/openreader-general-rows \
  -only-testing:testMenuRowsAfterScroll
```

The probe drags the first card across the navigation edge twice and returns to the top. It compares the settled Drawer height row with the movement of Pause between sentences, checks the two menu regions and opens each menu by touch without changing a setting. Inspect the SCROLL563 frame records and the initial, up, returned and menu attachments. At the upper edge Theme must leave the screen with its own row, while Drawer height stays in the lower half of the card. A native accessibility frame alone cannot establish where the label was painted. The probe does not check scrolling in other menus, larger text or landscape.

Run the pixel check on the log and matching attachments from each run. It uses Python 3 and Pillow. The supplied test log must contain all five SCROLL563 records, with a full-width portrait navigation bar and a standard 53 pt Drawer height row.

```sh
python3 test/manual-test/settings/check-menu-scroll.py OUTPUT/test-STAMP.log OUTPUT/attachments-STAMP
```

The script checks for visible label ink and a clear strip below the separator, in both light and dark appearance. All five observations must pass. It does not read the label text or prove that a tap opened the right menu. Use the native assertions and inspect the menu screenshots as well.

<p align="center"><img src="assets/readme/icon.png" width="80" alt="OpenReader icon"></p>
<h1 align="center">OpenReader</h1>

<p align="center"><em>Listen to your books and documents on iPhone and iPad with the voice you choose.</em></p>

<p align="center">
  <img src="https://img.shields.io/badge/iOS-17.2%2B-0071E3?style=flat-square&logo=apple" alt="iOS 17.2+">
  <a href="https://github.com/xujialiu/OpenReader/commits/main"><img src="https://img.shields.io/github/last-commit/xujialiu/OpenReader?style=flat-square&label=Last%20commit" alt="Last commit"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue?style=flat-square" alt="License"></a>
</p>

<p align="center">
  <a href="https://apps.apple.com/app/id6817809106"><img src="https://toolbox.marketingtools.apple.com/api/v2/badges/download-on-the-app-store/black/en-us" width="120" height="40" alt="Download on the App Store"></a>
  &nbsp;
  <a href="https://testflight.apple.com/join/vjC8QejW"><img src="assets/readme/testflight.svg" width="120" height="40" alt="Available on TestFlight"></a>
</p>

<p align="center">
  <img src="assets/readme/reading.gif" width="320" alt="OpenReader highlights each word of Pride and Prejudice as it reads the EPUB aloud in the dark theme.">
  <img src="assets/readme/pdf-reading.gif" width="320" alt="A magnified PDF follows the spoken words from the bottom of the left column to the top of the right column.">
</p>

<p align="center">If you like OpenReader, give it a ⭐ on <a href="https://github.com/xujialiu/OpenReader">GitHub</a> — it helps others find it.</p>

## What it does

OpenReader reads **PDFs**, **EPUB** books, **plain text** (`.txt`) and **Markdown** (`.md`) aloud. It also opens **DRM-free, reflowable Kindle books** in MOBI, AZW and AZW3 formats. You choose the speech service and use your own account with it.

**Read a PDF in its original layout.** Pinch to zoom in on a column and tap a sentence to start there. OpenReader keeps your zoom level as it follows the words into the next column or onto the next page. Figures and captions stay in place.

PDFs must open without a password and allow text extraction. You can browse image-only scans. Reading aloud needs a text layer.

When you import a text, Markdown or Kindle file, OpenReader keeps the original and prepares an EPUB reading copy on your device. You can share either one.

- 🗣️ **The voice you choose**: Fish Audio, Azure, Speechify, Xiaomi MiMo, Cloudflare Workers AI, a server you connect through OpenAI Compatible, or a Kokoro-FastAPI server of your own.
- ✨ **Follow along** with the current sentence highlighted in your own colours. Voices with word timings also highlight each spoken word.
- 📥 **Offline narration** lets you save audio by chapter, or by page for PDFs without a usable contents list.
- 🔄 **Sync** your reading position between OpenReader devices through your own WebDAV folder. PDF positions are separate from those in [Zotero-OpenReader](https://github.com/xujialiu/Zotero-OpenReader).
- 📖 **Word Lookup and translation**: long-press a word for its meanings, or translate a passage.
- 🎨 **Themes and highlight colours** for the reader, plus fonts, font size, margins and text alignment for reflowable text.
- 🎧 **Lock Screen and Dynamic Island** controls while it reads.
- 🔒 **No account, no server of its own, no analytics.** Text goes to a service only after you allow it.

## Install

OpenReader comes three ways. Reading, Word Lookup, translation and sync are free in all of them. Only reading aloud is paid for, and only on the App Store, where the purchase supports OpenReader's development.

| Where | Reading aloud |
| --- | --- |
| [TestFlight beta](https://testflight.apple.com/join/vjC8QejW) | Free |
| [Built from source](#building) | Free |
| [App Store](https://apps.apple.com/app/id6817809106) | Free for 30 days, then a one-time in-app purchase |

Apple charges nothing for in-app purchases in a TestFlight beta, so reading aloud stays free there.

1. On an iPhone or iPad running iOS or iPadOS 17.2 or later, install OpenReader from the [App Store](https://apps.apple.com/app/id6817809106). For the TestFlight beta instead, open the [TestFlight link](https://testflight.apple.com/join/vjC8QejW), install Apple's TestFlight app, then install OpenReader from it.
2. In OpenReader, open **Settings → Providers**, choose a service, enter its credentials and turn **Enabled** on. Cloudflare Workers AI uses an Account ID and API Token.
3. Choose **⋯ → Import file** in the Library, or share a supported file to OpenReader from Files. Open the document and press **Play**.

## Support

- Support: https://xujialiu.github.io/OpenReader/
- Privacy policy: https://xujialiu.github.io/OpenReader/privacy.html
- Author: Xujia Liu · xujialiuphd@gmail.com

Its desktop counterpart is [Zotero-OpenReader](https://github.com/xujialiu/Zotero-OpenReader), a plugin for Zotero. The two can share your place in an EPUB through your own WebDAV storage.

## Building

OpenReader is an Expo SDK 58 app with native modules of its own, so it runs as a development build rather than in Expo Go. [docs/install-on-simulator.md](docs/install-on-simulator.md) and [docs/install-on-iphone.md](docs/install-on-iphone.md) describe both builds.

A build from source reads aloud for free once the App Store's purchase is turned off. Set `EXPO_PUBLIC_OPENREADER_UNLOCKED=1` in the environment of the build, for example `EXPO_PUBLIC_OPENREADER_UNLOCKED=1 npx expo run:ios`. Without it, the build asks for the same purchase as the App Store, and under your own bundle ID there is nothing to buy.

## Licence

Copyright (C) 2026 Xujia Liu.

OpenReader is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License, version 3, as published by the Free Software Foundation. See [LICENSE](LICENSE).

Contributions are accepted on the terms in [CONTRIBUTING.md](CONTRIBUTING.md), which also let the author ship them in the App Store copy.

---
status: accepted
---

# Join Saved Highlights in the rendered chapter

A Saved Highlight stores an EPUB range and its excerpt. Two copies of the same word can have different ranges. During #411 a press on green “cloud soil” reported visible mark 2, but the selected word “cloud” exactly matched older mark 1. The Drawer opened mark 1 and its × deleted that mark’s Note. A fresh press now uses the renderer’s visible hit first.

For #412 the renderer resolves the ranges against the current chapter, orders them by start and joins passages sharing at least one character. When a handle moves, the adjusted selection takes the place of the edited mark’s old range. Including its old range in the union would prevent shortening a highlight. The resulting EPUB range must resolve back to both measured endpoints.

WebKit supplies two texts for a cross-paragraph mark. In the host reproduction the rendered excerpt was `white cloud\n\nsoil` and the range verifier read `white cloudsoil`. Measuring the union uses the rendered selection for display and keeps the DOM text for later verification. The measurement restores the selection’s original anchor and focus, including their direction.

SQLite commits the union and its Notes together. A result from the renderer identifies each input row by ID and range. An interactive write also checks the section’s range snapshot before replacing any rows. The transaction reads the current Notes in excerpt order. An older chapter is reconciled when it loads, when its range endpoints and rendered text can be verified. Until then its original records remain available in Highlights. The product rules for colours, Notes and removal are in [design 0093](../design/0093-saving-passages-in-a-document.md).

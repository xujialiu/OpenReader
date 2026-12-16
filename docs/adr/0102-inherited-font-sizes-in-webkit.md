---
status: accepted
---

# Detect repeated text adjustment and give each element its own font size

[ADR 0030](0030-font-size-is-the-owners-and-scales-everything.md) relies on a single application of the chosen percentage. [WebKit bug 330675](https://bugs.webkit.org/show_bug.cgi?id=330675) breaks that assumption. The iOS 27.3 WebView in #589 turned 16px at 150% into 24px, 36px, 54px and 81px through html, body, p and span. Only the 24px result is correct. Giving a child an independent pixel size kept the adjustment to one application. Changing only the weight can trigger the bug even with a root-only adjustment. The [upstream correction](https://github.com/WebKit/WebKit/pull/80476) need not be present in any particular installed iOS build.

Once per Reader, insert a hidden 16px parent and a child that resolves its own weight in the first section, both with a 150% adjustment. Compare the sizes and remove the probe before walking text. A child over 1.25 times its parent distinguishes the repeated 1.5 factor from the normal ratio of 1. Engines without compounding retain the existing stylesheet.

For affected engines at a non-neutral adjustment, temporarily set the adjustment to 100% in the Reader stylesheet. Read all computed font sizes before writing any marks. Group elements by numeric pixel size, restore the chosen percentage and assign each group a CSSOM rule for its original size. Explicit inputs let WebKit scale each size once. The same adjustment continues to handle fixed leading, and the division in sizesOf recovers the original size. Only measured numbers reach the generated rules. The rules disappear when the style text is replaced, so successive Appearance changes read publisher sizes again. The DOM keeps the numeric marks, without wrappers, new text nodes or changes to book files.

This adds a pass over the rendered section and a rule per distinct size on affected engines. It preserves relative, keyword and fixed sizes without parsing publisher stylesheets or applying page zoom. A publisher's conflicting higher-specificity important declarations can still win. The measurement captures the current layout and is refreshed on a new section or a stylesheet change.

Version 2 of the Body Text cache cannot distinguish a valid 36px answer from 54px divided by 1.5 on an affected device. Version 3 remeasures on first use, retaining the eligibility and scan limits in [ADR 0092](0092-body-text-evidence-excludes-identifiable-non-body-text.md). Only this measurement cache changes.

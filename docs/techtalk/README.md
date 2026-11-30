# TechTalk deck, 30 November 2026

`index.html` is the talk. One file, no build step, no network: open it in a
browser and present. It works from `file://`, so it does not need the dev
server and will not care what the room's wifi is doing.

## Presenting

| Key | What it does |
| --- | --- |
| <kbd>&rarr;</kbd> <kbd>&larr;</kbd> <kbd>Space</kbd> | Next / previous slide |
| <kbd>Home</kbd> <kbd>End</kbd> | First / last slide |
| <kbd>O</kbd> | Overview grid of all 34 slides |
| <kbd>N</kbd> | Speaker notes (a strip at the bottom of the current slide) |
| <kbd>T</kbd> / <kbd>Shift</kbd>+<kbd>T</kbd> | Start-stop / reset the talk timer |
| <kbd>F</kbd> | Full screen |
| <kbd>?</kbd> | Key list |

The URL carries the slide number (`index.html#16`), so you can reopen on the
slide you were on.

Interactive slides, in case the clicking is not obvious on the night:

- **2**: the look/screen-reader toggle. The opening beat of the talk.
- **7**: visual formatting vs semantic structure.
- **8**: alt text in lecture notes vs in an exam.
- **9**: click a score in the table. The toggle above changes what the
  screen reader announces for it.
- **13 to 18**: the six behind-the-scenes pipelines, four for Author and two
  for the Workbench. Click a step, or focus the list and use the arrow keys.
- **20**: the live demo slide, with a link to the deployed Workbench.
- **23**: four sources of untagged PDFs. Click each card.

## Branding

Ball State 2025 brand guidelines: Cardinal `#BA0C2F`, white, black,
`#54585A`, with the secondary palette used as backgrounds only. The licensed
brand faces (IvyPresto Display, Acumin Pro Extra Condensed, Helvetica Neue)
are first in each font stack, with Didot and Avenir Next Condensed behind
them so a Mac with no Adobe Fonts still renders close to the brand.

## Accessibility

The deck is checked with the same standard the talk argues for. axe-core
4.14.1, rule sets `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `wcag22aa`,
run over all 34 slides, over every interactive widget in both states, and
over the overview and help overlays: **zero violations**.

Specifically: every control is a real `button` reachable by <kbd>Tab</kbd>;
the step lists are proper ARIA tablists whose panels they name; slide changes
are announced through a live region; nothing relies on colour alone; the
clickable table cells meet the 24&times;24 target size of SC 2.5.8; and
`prefers-reduced-motion` turns off the counters and transitions.

To re-run the check, serve the folder and run axe against it. The deck must
be on `http://` rather than `file://` for the injection to work:

```bash
npx --yes serve docs/techtalk
```

## Sources

The content is drawn from `docs/REQUIREMENTS.md`, the CS 499 research report
(`CS499_Updated_Research_Report.pdf`) and the earlier `Accessibility_TechTalk.pptx`
draft. The 3.2% / 74.9% figures are Kumar &amp; Wang, ASSETS 2024, Table 2 and
Figure 2.

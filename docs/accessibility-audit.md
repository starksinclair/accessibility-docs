# Accessibility audit: axe scan (NFR-1)

**Last run:** 29 November 2026 · axe-core 4.14.1 · Chromium (Claude Code's
built-in browser) · dev server at `localhost:5199`

**Result: zero violations** — serious, critical, moderate or minor — across
every page and state listed below, in both light and dark themes.

NFR-1 asks for "WCAG 2.2 AA; axe scan with zero serious or critical issues".
The scan was run with axe's `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`,
`wcag22aa` **and** `best-practice` rule sets, so the bar it clears is higher
than the one NFR-1 sets: the advisory best-practice rules (landmarks, heading
structure) pass too.

## What was scanned

| Page or state | Why it is a separate state |
| --- | --- |
| `/` hub | Static page, but it carries the illustrated "what goes wrong" figures. |
| `/author` | The TipTap editor: toolbar, document surface, report panel. |
| `/workbench` empty | The dropzone and privacy note. |
| `/workbench` with a batch | The ranked list, per-file findings disclosures. |
| PDF viewer | Rasterised pages, page map, highlight boxes, issue sidebar. |
| PDF viewer + fix panel | An AI-assisted finding's panel open. |
| PPTX viewer | Slide plane, extracted images, table cards. |
| Viewer + manual-only panel | The "this has to be done by hand" path. |
| Viewer + continued-table panel | The FR-5.12 fix panel, on a file whose pages have no headings. |

Each state was scanned in both themes, because every contrast rule depends on
the palette in use and the dark theme is a different palette, not a filter.

## What the first run found, and what was done

1. **`color-contrast`, serious, WCAG 2 AA — the hub's layout-table caption.**
   `.doc-table .doc-tagbad` ("Table used for layout — no header row") rendered
   gold on white at **1.32:1** against a required 4.5:1. `.doc-table span` sets
   the cell background and is more specific than `.doc-tagbad`, so it had been
   overriding the dark background the tag expects. Fixed by restating
   `background: var(--carbon)` on the more specific selector.
   This was the only WCAG failure in the whole scan, and it sat on the page
   that explains accessibility failures to faculty.
2. **`landmark-one-main` and `region`, moderate, best-practice — `/author`.**
   The editor's body was not inside a landmark and the page had no `main`, so
   the toolbar, document surface and report panel were all outside the
   landmark structure. `.author-main` is now a `<main>`.
3. **`region`, moderate, best-practice — the route strip on every page.**
   `.route-banner` was a plain `div`, leaving the back control and theme
   toggle outside any landmark. It is now a `<header>` on the Workbench (where
   it is the page's own banner) and a labelled `<nav>` on `/author`, where the
   editor already carries the page banner with the `h1` — two banner landmarks
   would give a screen reader user two "top of page" targets.
4. **`page-has-heading-one`, moderate, best-practice — the document viewer.**
   Opening a file unmounts the batch page's `h1`, leaving the viewer's highest
   heading at `h2`. The open file's name is now the view's `h1`, and a slide or
   page card is an `h2` beside the issue pane's own heading, so the structure
   reads `h1` file → `h2` page → `h3` finding group with no skipped level.

## Keyboard pass (29 November 2026)

Tabbed through the Workbench from a cold load, with a PDF open in the viewer:

- The skip link is the first stop and reaches `#workbench-main`.
- Every stop draws a visible 3px focus ring: route strip controls, the theme
  toggle's three options, the viewer's own back control, the page map links,
  the inline edits inside a page card, the issue list and the fix panel.
- Order follows the visual layout — route strip, viewer actions, page map,
  document pane, issue sidebar — so the right-hand findings list comes after
  the page it refers to.
- Activating "← All files" with the keyboard returns focus to `<main>` and the
  batch page's `h1`, rather than dropping focus to the top of the document.
- No stop was unreachable and nothing trapped focus.

One cosmetic note, not a violation: focusing `<main>` programmatically draws
the 3px ring around the whole region. It tells a sighted keyboard user where
they landed, which is the point, but it is a large box; a `:focus-visible`
exception on that one container would be a reasonable polish.

## Re-run, 29 November 2026 (after the FR-5.12 work)

Scanning the continued-table fix panel turned up one more best-practice
finding, on a file whose pages have no headings at all:

5. **`landmark-unique`, moderate — the page cards.** Each card is a region
   named by its heading, so two untitled pages gave two regions with the same
   name ("No page heading"), which is a list of identical landmarks to move
   through. A card is now named by its number *and* its heading
   ("Page 2 · No page heading"), which is unique and more useful anyway.

Re-scanned after that fix: zero violations again.

## How to run it again

`axe-core` is a devDependency of `apps/author`, so no network access is
needed. Start the dev server (`npm run dev:author`), open a page, and in the
browser console:

```js
const el = document.createElement("script");
el.src = "/@fs" + "/absolute/path/to/repo/node_modules/axe-core/axe.min.js";
el.onload = async () => {
  const res = await axe.run(document, {
    runOnly: {
      type: "tag",
      values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"],
    },
  });
  console.table(res.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })));
};
document.head.appendChild(el);
```

Run it once per state in the table above, and once per theme — the toggle in
the route strip switches the palette. Re-run after any change to
`apps/author/src/styles/`.

## What a clean axe scan does not mean

axe checks what can be checked mechanically. It does not know whether a
heading is the right heading, whether the alt text in a fix panel describes
the image, whether the reading order of a rasterised PDF page matches what a
sighted reader sees, or whether an error message makes sense. "Zero axe
violations" is a floor, not a claim of conformance — the same distinction this
tool makes about the files it checks (section 1, honest scope).

Done beside the scan: a keyboard pass through the Workbench, recorded below.

Not yet done: a screen reader pass (VoiceOver or NVDA) through the viewer and
the fix panels, and a 200% zoom / 320px reflow check.

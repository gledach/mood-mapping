# Accessibility

Target: WCAG 2.2 AA. Checked automatically on every Playwright run and reviewed by hand (December 2026).

## Automated (tests/e2e/a11y.spec.ts)

axe-core (`wcag2a`, `wcag2aa`, `wcag21a/aa`, `wcag22aa`, `best-practice`) on desktop and mobile, English and German:

- the map view and every tab (City mood, Happy places, List, Privacy)
- every picker step: place, mood, where and why, the reveal
- the share dialog
- live mode (`?live=1`, deployed live Worker only): picker steps 1 and 3 with the Turnstile box
- the embed widget in both languages (deployed live Worker only)

The MapLibre WebGL canvas is excluded from the scan: it has no text, the map region has a label that points
to the List tab, and the same numbers are in the legend and the list views.

Keyboard test: open the picker with Enter, focus lands inside the dialog, the mood radio group has one tab stop
and follows the ARIA radio-group pattern (arrows wrap, Home/End), step changes are announced, the
"two reasons max" rule is announced, Escape closes and focus returns to the button that opened it,
tabs follow the ARIA tabs pattern.

## Found and fixed in this pass

| Issue | Fix |
| --- | --- |
| Share-card canvas (`role="img"`) had no accessible name (axe, serious) | `aria-label` = the card's alt text, updated on each render |
| "Back" buttons in the picker were not translated | `data-i18n="back"` |
| Step changes were silent for screen readers (focus moved, context did not) | polite status: "Step 2 of 4: Mood" |
| A third reason silently replaced the oldest | status: "Up to two reasons. Weather was removed." |
| Mood arrows jumped by 5 on Up/Down (grid assumption, wrong on 2-column phones) | radio-group pattern: Up/Down = previous/next, Home/End |
| Index numbers in lists were bare numbers | screen-reader-only label "Happiness index" (cycle 3, step 3) |
| List rows had no row headers | `<th scope="row">` (cycle 3, step 3) |
| Language switch | a real button with `lang="de"`/`lang="en"` on its label, `html lang` follows the choice |

## Manual review notes

- Focus is always visible (`:focus-visible` 3 px outline); native `<dialog>` gives focus trapping and return.
- Colour is never the only signal: moods have emoji and names, hexes have a text equivalent in the list and popups,
  the legend explains roll-up ("merged into a wider area") in text.
- `prefers-reduced-motion` turns off map fly-to animations and CSS transitions.
- Targets are at least 24×24 px (axe `target-size`); primary buttons are 42 px, filter buttons 32–36 px tall.
- Share cards come with copyable alt text; the embed has an `aria-label` on its map and bar.
- Embed: please give the iframe a `title` (the snippet in the share dialog and docs/EMBED.md does).

## Still open (needs people, not tools)

- A screen-reader pass with VoiceOver (iOS) and TalkBack (Android) on real phones before launch.
- German copy review by a native speaker (also for screen-reader wording).
- Dark mode for the main app (the embed already follows the system setting).

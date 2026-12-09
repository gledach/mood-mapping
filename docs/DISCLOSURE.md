# Disclosure control: stickiness and the differencing guard

Mood Mapping publishes only aggregates. k-anonymity per number isn't enough on its own, because readers can add
and subtract published numbers. This note explains what each snapshot publishes, what can be computed from it,
and the rules that keep every computable slice at 0 or at least k shares (k = `K_ANON`, default 10).
Code: `worker/disclosure.ts`, `worker/snapshot.ts`. Tests: `tests/unit/disclosure.test.ts`, which includes an
attacker that brute-forces every combination it can compute.

## 1. Daily stickiness (concept: "cells that cross the threshold stay visible for the day")

- The 4-week pattern covers the **28 full local days before today** (`patternRange`). It doesn't slide hour by hour,
  and today's shares never enter it. Outlier quarantine for the pattern also sees only those days.
- So the pattern is identical on every run of a local day. Every hex keeps one level (own hex, res-7 area,
  res-6 area or hidden) from the first snapshot of the day until midnight: no flicker, and nothing that was
  rolled up or hidden appears later that day.
- **"Right now"** changes every hour by definition, so its hex layout would change during the day. It is published
  for the **whole city only**. The concept says time filters work at city level first.
- Today's shares only feed city-level items: the live pulse and "today vs usual".

## 2. The differencing guard

### Atoms

The four fixed windows are unions of five disjoint "atoms" of the week:

| atom | hours |
|---|---|
| weekday-morning | Mon–Fri 07–09 |
| weekday-evening | Mon–Fri 18–22 |
| weekday-other | rest of Mon–Fri |
| weekend-evening | Sat–Sun 18–22 |
| weekend-other | rest of Sat–Sun |

`all` = all five; `mornings` = weekday-morning; `evenings` = weekday-evening + weekend-evening; `weekend` = both weekend atoms.

Any number a reader can compute from one group's window values (adding, subtracting, scaling) is a combination of
its atom totals. **If every atom of a group is 0 or ≥ k, every slice they can isolate is 0 or ≥ k.** The test
suite checks this exhaustively: for each published group it enumerates all 31 atom unions, solves which are
derivable from the published windows (Gaussian elimination), and asserts that each is 0 or ≥ k.

### Rules

1. **One layout for all fixed windows.** Each day, hexes are placed once (own hex → res-7 area → res-6 area →
   hidden), and the same groups are used in every window. Areas can't be differenced across windows because their
   membership doesn't change.
2. **Atom rule for groups.** A hex is shown on its own only if each of its five atoms is 0 or ≥ k. Otherwise it
   merges into its parent area, which must pass the same rule. Classic case: 12 shares overall, 11 of them in the
   evening. Before, "all minus evenings" exposed 1 person. Now that hex merges into its area.
3. **The rest.** City total minus everything shown = hidden hexes + shares without a location. That rest must also
   pass the atom rule. If it doesn't, the smallest shown group is hidden as well, until it does.
4. **City-level audit.** The hourly matrix (168 weekday×hour cells), the four fixed windows and all 24 "right now"
   windows of the day are audited together (`auditCity`). The hours not published on their own are grouped by
   which windows contain them, and each such atom must be 0 or ≥ k. If one isn't, another hourly cell is hidden
   or a window's city summary is withheld (never "all"). Because all 24 "right now" variants are in the audit,
   the result doesn't change during the day either.
5. **Reasons.** A reason count per mood is shown only if the rest of that mood's group (mood total minus the
   reason) is also 0 or ≥ k. "11 of 12 calm people said weather" would expose the 1 who didn't.
6. **Place types** publish a smoothed score and a dominant mood, but **no counts**. Their top-5 lists differ
   between windows, so counts would be hard to audit; without counts there's nothing to subtract.
7. **Live pulse** = the **last complete local hour**, and "today vs usual" uses completed hours only. Both change
   once an hour, so comparing two 5-minute snapshots can't isolate a single new share. "Today vs usual" is an
   index (0–100) without counts.
8. **Unlock progress** ("N more shares") is rounded up to 5.

## Known limits (to review before launch)

- **Across days.** Tomorrow's pattern = today's pattern + yesterday − the day that drops out. Someone who stores
  snapshots from two days can difference them. For a quiet hex the result can be a small number for one day.
  Options, in rising cost: (a) publish counts in bands ("10+", "50+", "200+") and shares rounded to 5 %;
  (b) only update the pattern weekly, which reduces but doesn't remove it; (c) add calibrated noise, which needs a
  privacy-budget decision. Recommendation: (a) for hex and area counts before public launch. **Decision for Alek.**
- **Across cities** isn't a concern: cities don't overlap.
- **Seeded preview data** isn't real and doesn't go through this path.
- The rules are deliberately conservative (five atoms even when a window is empty). With real data, expect more
  roll-ups in the first weeks. That's intended.
- Not legal advice. The lawyer review should cover this note together with the limiter and Turnstile.

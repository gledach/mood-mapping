import { latLngToCell, cellToLatLng, cellToChildren } from "h3-js";
import type { Map as MLMap, GeoJSONSource, MapLayerMouseEvent, Popup as MLPopup } from "maplibre-gl";
// The map (MapLibre, PMTiles, basemap style) is loaded lazily after the page renders.
type MapModule = typeof import("./map");
let mapMod: MapModule | null = null;
import { CITIES, DEFAULT_K, M, MOODS, PLACE_ICONS, PLACE_IDS, PLACE_TYPES, REASON_IDS, REASONS, RES, WEEKDAYS } from "./config";
import { greatCircleDistance, UNITS } from "h3-js";
import { getCities, worldCities, idx, areaName, type CityData } from "./data";
import type { Snapshot, SnapSummary, SnapWindow, WindowKey } from "./snapshot-types";
import { WINDOW_KEYS } from "./snapshot-types";
import { offlineStatus, enableOffline, disableOffline } from "./offline";
import {
  ALL_TIME, citySummary, shrinkScore, happinessColor, happinessIndex, happyAreas, happyPlaceTypes, hoursOf, mix, publish, summarize, sumMoods, topReasons,
  type PublishedCell, type Summary, type TimeFilter,
} from "./aggregate";
import { cardAltText, drawCard, type CardFormat } from "./share";
import { liveFlag, loadConfig, cooldownFor, submitMood as postMood, TurnstileField, timeLabel, type ApiConfig } from "./live";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const params = new URLSearchParams(location.search);
const cities = getCities();
type Place = "munich" | "starnberg" | "world";
const CITY_UNLOCK = 250; // prototype assumption: a city appears in the world view after 250 shares in the window

interface LocalShare { city: string; cell: string | null; mood: number; d: number; h: number }

const state = {
  place: (["munich", "starnberg", "world"].includes(params.get("city") ?? "") ? params.get("city") : "munich") as Place,
  lastCity: "munich" as "munich" | "starnberg",
  filter: { ...ALL_TIME, days: [...ALL_TIME.days] } as TimeFilter,
  preset: "all",
  k: Math.max(2, Math.min(50, Number(params.get("k")) || DEFAULT_K)),
  mode: -1, // -1 = happiness index, otherwise mood index
  tab: "map",
  local: [] as LocalShare[],
  published: [] as PublishedCell[],
  summary: null as Summary | null,
  focusId: null as number | null,
  lastPayload: null as null | Record<string, unknown>,
};
if (state.place !== "world") state.lastCity = state.place;

let map: MLMap | undefined;
// Live API mode is behind a flag so the public preview keeps working with seeded data only.
const live = { enabled: liveFlag(params), config: null as ApiConfig | null, turnstile: null as TurnstileField | null, cooldownUntil: null as number | null };
let popup: MLPopup | null = null;

function nowDH(): { d: number; h: number } {
  const n = new Date();
  return { d: (n.getDay() + 6) % 7, h: n.getHours() };
}

function city(): CityData { return cities[state.lastCity]; }

function localExtras(c: CityData, f: TimeFilter) {
  const hours = new Set(hoursOf(f));
  const cells = new Map<string, number[]>();
  const cityOnly = new Array(M).fill(0);
  for (const s of state.local) {
    if (s.city !== c.id || !f.days[s.d] || !hours.has(s.h)) continue;
    if (s.cell && c.cells.some((x) => x.id === s.cell)) {
      if (!cells.has(s.cell)) cells.set(s.cell, new Array(M).fill(0));
      cells.get(s.cell)![s.mood]++;
    } else cityOnly[s.mood]++;
  }
  return { cells, cityOnly };
}

function colorOf(p: PublishedCell): string {
  if (!p.summary) return "#e4dfd5";
  // colour by the smoothed score (concept formula 1) so thin hexes don't flash extreme colours
  if (state.mode < 0) return happinessColor(shrinkScore(p.summary.n, p.summary.mean, state.summary?.mean ?? 0.3));
  const share = p.summary.shares[state.mode];
  const max = Math.max(0.0001, ...state.published.filter((x) => x.summary).map((x) => x.summary!.shares[state.mode]));
  return mix("#f3eee4", MOODS[state.mode].color, 0.12 + 0.88 * (share / max));
}

function windowLabel(f: TimeFilter = state.filter): string {
  const days = f.days.every(Boolean) ? "Every day" : f.days.map((on, i) => (on ? WEEKDAYS[i] : null)).filter(Boolean).join(", ");
  const hrs = f.from === 0 && f.to === 23 ? "all day" : `${String(f.from).padStart(2, "0")}:00–${String(f.to).padStart(2, "0")}:59`;
  return `${days}, ${hrs}`;
}

/** Fake "usual" for today's weekday and a seeded wobble for "today" (prototype only). */
function todayVsUsual(c: CityData): { today: Summary; usual: Summary } {
  const { d, h } = nowDH();
  const f: TimeFilter = { from: 0, to: Math.max(h, 1), days: WEEKDAYS.map((_, i) => i === d) };
  const usual = citySummary(c, f);
  const wobble = usual.shares.map((s, i) => s * (1 + 0.18 * Math.sin(d * 3.1 + i * 1.7)));
  const tot = wobble.reduce((a, b) => a + b, 0);
  const today = summarize(wobble.map((w) => Math.round((w / tot) * (usual.n / 4))));
  return { today, usual };
}

// ---------- rendering ----------
// ---------- live snapshots (?live=1) ----------
const snaps: Record<string, Snapshot | null> = {};
const EMPTY: Summary = { n: 0, mean: 0, dominant: 0, shares: new Array(M).fill(0) };

async function loadSnapshots() {
  await Promise.all(
    CITIES.map(async (c) => {
      try {
        const r = await fetch(`/api/snapshot/${c.id}`);
        snaps[c.id] = r.ok ? ((await r.json()) as Snapshot) : null;
      } catch {
        snaps[c.id] = snaps[c.id] ?? null;
      }
    }),
  );
  document.body.dataset.snapshots = "loaded";
  renderAll();
}

/** The live snapshot for the current city, only when that city has passed the unlock threshold. */
function liveSnap(): Snapshot | null {
  if (!live.config) return null;
  const s = snaps[state.lastCity];
  return s && s.status === "unlocked" ? s : null;
}
function fromSnap(s: SnapSummary): Summary {
  return { n: s.n, mean: s.mean, dominant: s.dominant, shares: s.shares };
}
function liveWindowKey(): WindowKey | null {
  return (WINDOW_KEYS as string[]).includes(state.preset) ? (state.preset as WindowKey) : null;
}
/** Turn a snapshot window into the same PublishedCell list the seeded prototype uses. */
function publishedFromSnap(cityId: string, win: SnapWindow): PublishedCell[] {
  const out: PublishedCell[] = win.cells.map((c) => ({ id: c.id, area: areaName(cityId, c.id), level: "cell", groupId: c.id, summary: fromSnap(c) }));
  const covered = new Set(out.map((c) => c.id));
  for (const a of [...win.areas].sort((x, y) => y.res - x.res)) {
    // draw the wider area as its res-8 children, minus hexes already shown on their own
    for (const child of cellToChildren(a.id, 8)) {
      if (covered.has(child)) continue;
      covered.add(child);
      out.push({ id: child, area: areaName(cityId, child), level: a.res === 7 ? "r7" : "r6", groupId: a.id, summary: fromSnap(a) });
    }
  }
  return out;
}
/** City summary for a custom time range from the k-suppressed hourly matrix (city level only). */
function summaryFromHourly(snap: Snapshot, f: TimeFilter): Summary {
  const tot = new Array(M).fill(0);
  for (let d = 0; d < 7; d++) {
    if (!f.days[d]) continue;
    for (const h of hoursOf(f)) {
      const s = snap.hourly?.[d]?.[h];
      if (s) s.shares.forEach((x, i) => (tot[i] += x * s.n));
    }
  }
  return summarize(tot);
}
function tvuIndex(c: CityData): { ti: number | null; ui: number | null } {
  if (live.config && snaps[c.id] !== undefined) {
    const s = liveSnap();
    if (s) return { ti: s.today_vs_usual?.today ?? null, ui: s.today_vs_usual?.usual ?? null };
  }
  const tvu = todayVsUsual(c);
  return { ti: happinessIndex(tvu.today.mean), ui: happinessIndex(tvu.usual.mean) };
}

function dataNote(): string {
  if (!live.config || state.place === "world") return "";
  const c = city();
  const s = snaps[c.id];
  if (s === undefined) return `<p class="data-note">Loading live data for ${c.name}…</p>`;
  if (s === null) return `<p class="data-note">No live snapshot for ${c.name} yet. Showing preview data.</p>`;
  if (s.status === "collecting")
    return `<p class="data-note" data-status="collecting"><strong>${c.name} is collecting.</strong> ${s.needed.toLocaleString("en")} more shares until its live map opens. Until then you're seeing preview data.</p>`;
  const t = new Date(s.generated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const custom = state.preset === "now"
    ? " “Right now” is shown for the whole city only, so hexes don't change during the day."
    : liveWindowKey() ? "" : " Custom hours are shown for the whole city only; the hex map shows all times.";
  return `<p class="data-note" data-status="unlocked"><strong>Live data</strong> · snapshot from ${t}, published with a 5–10 min delay.${custom}</p>`;
}

function recompute() {
  const snap = liveSnap();
  if (snap) {
    const key = liveWindowKey() ?? "all";
    const win = snap.windows[key];
    state.published = win ? publishedFromSnap(snap.city, win) : [];
    state.summary = liveWindowKey() ? (win?.summary ? fromSnap(win.summary) : EMPTY) : summaryFromHourly(snap, state.filter);
    return;
  }
  const c = city();
  const ex = localExtras(c, state.filter);
  state.published = publish(c.cells, state.filter, state.k, ex.cells);
  state.summary = citySummary(c, state.filter, ex.cityOnly.map((v, i) => v + [...ex.cells.values()].reduce((a, b) => a + b[i], 0)));
}

function renderMapData() {
  if (!map || !mapMod) return;
  const { hexFeature } = mapMod;
  const world = state.place === "world";
  const hex = map.getSource("hex") as GeoJSONSource;
  hex.setData({
    type: "FeatureCollection",
    features: world ? [] : state.published.map((p) => hexFeature(p.id, { level: p.level, color: colorOf(p) })),
  });
  const wc = worldCities().filter((w) => w.n >= CITY_UNLOCK);
  (map.getSource("world-cities") as GeoJSONSource).setData({
    type: "FeatureCollection",
    features: world
      ? wc.map((w) => ({ type: "Feature" as const, properties: { color: happinessColor(w.mean), n: w.n, label: `${w.name} · ${happinessIndex(w.mean)}` }, geometry: { type: "Point" as const, coordinates: [w.lng, w.lat] } }))
      : [],
  });
  const mine = state.local.filter((s) => s.cell && s.city === state.lastCity).map((s) => hexFeature(s.cell!, {}));
  (map.getSource("you") as GeoJSONSource).setData({ type: "FeatureCollection", features: world ? [] : mine });
}

function renderLegend() {
  const el = $("#legend");
  if (state.place === "world") {
    el.innerHTML = `<strong>World</strong><div class="bar" style="background:${gradient()}"></div><div class="ends"><span>Lower</span><span>Neutral</span><span>Happier</span></div><div class="muted" style="margin-top:6px">One dot per city with ≥ ${CITY_UNLOCK} shares. Size = shares.</div>`;
    return;
  }
  const top = state.mode < 0
    ? `<strong>Happiness index</strong><div class="bar" style="background:${gradient()}"></div><div class="ends"><span>Low</span><span>Neutral</span><span>High</span></div>`
    : `<strong>Share of ${MOODS[state.mode].emoji} ${MOODS[state.mode].name}</strong><div class="bar" style="background:linear-gradient(90deg,#f3eee4,${MOODS[state.mode].color})"></div><div class="ends"><span>Fewer</span><span>More</span></div>`;
  const open = matchMedia("(min-width: 901px)").matches ? " open" : "";
  el.innerHTML = `${top}
    <details${open}><summary>What the patterns mean</summary>
    <div class="key"><span class="sw" style="background:${happinessColor(0.7)}"></span>Hex with ≥ ${state.k} shares</div>
    <div class="key"><span class="sw hatch"></span>Merged into a wider area (hex had &lt; ${state.k})</div>
    <div class="key"><span class="sw hatch-grey"></span>Not enough shares yet, no number shown</div></details>`;
}
function gradient() {
  const stops = [-0.6, 0, 0.3, 0.65, 1.0].map((v, i) => `${happinessColor(v)} ${i * 25}%`);
  return `linear-gradient(90deg, ${stops.join(",")})`;
}

function bars(s: Summary): string {
  const order = s.shares.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v);
  return `<ul class="bars" aria-label="Mood shares">${order
    .map(({ v, i }) => `<li><span>${MOODS[i].emoji} ${MOODS[i].name}</span><span class="track" aria-hidden="true"><span class="fill" style="display:block;width:${(v * 100).toFixed(1)}%;background:${MOODS[i].color}"></span></span><span class="pct">${Math.round(v * 100)}%</span></li>`)
    .join("")}</ul>`;
}

function renderMapTab() {
  const el = $("#view-map");
  if (state.place === "world") {
    const all = worldCities().sort((a, b) => b.mean - a.mean);
    const shown = all.filter((w) => w.n >= CITY_UNLOCK);
    const waiting = all.filter((w) => w.n < CITY_UNLOCK);
    el.innerHTML = `<h3>World view</h3><p class="muted small">Seeded demo cities. A city gets a dot once it passes ${CITY_UNLOCK} shares; before that it only shows progress.</p>
      <ol class="rank">${shown.map((w) => `<li><button type="button" data-fly="${w.lng},${w.lat}"><span>${w.name}<small>${w.n.toLocaleString("en")} shares this week</small></span><span class="score">${happinessIndex(w.mean)}</span></button></li>`).join("")}</ol>
      ${waiting.map((w) => `<div class="empty" style="margin-bottom:6px">${w.name}: collecting, ${CITY_UNLOCK - w.n} more shares to unlock.</div>`).join("")}`;
    el.querySelectorAll<HTMLButtonElement>("[data-fly]").forEach((b) => b.addEventListener("click", () => {
      const [lng, lat] = b.dataset.fly!.split(",").map(Number);
      move({ center: [lng, lat], zoom: 5 });
    }));
    return;
  }
  const c = city();
  const s = state.summary!;
  const m = MOODS[s.dominant];
  const { ti, ui } = tvuIndex(c);
  el.innerHTML = `${dataNote()}
    <p class="eyebrow">${c.name} · ${windowLabel()}</p>
    <p class="headline">Mostly ${m.name.toLowerCase()} ${m.emoji}</p>
    <div class="stat-row">
      <div class="stat"><b>${happinessIndex(s.mean)}</b><span>Happiness index (0–100)</span></div>
      <div class="stat"><b>${s.n.toLocaleString("en")}</b><span>Shares, last 4 weeks</span></div>
      <div class="stat"><b>${ti ?? "–"}<small style="font-size:14px"> vs ${ui ?? "–"}</small></b><span>Today vs usual ${WEEKDAYS[nowDH().d]}</span></div>
    </div>
    <h3>Colour the map by</h3>
    <div class="seg" role="group" aria-label="Colour the map by">
      <button type="button" data-mode="-1" aria-pressed="${state.mode < 0}">Happiness</button>
      ${MOODS.map((mo, i) => `<button type="button" data-mode="${i}" aria-pressed="${state.mode === i}" title="${mo.note}">${mo.emoji} ${mo.name}</button>`).join("")}
    </div>
    <h3>All ten moods</h3>
    ${bars(s)}
    <p class="note">${publishedStats()}</p>`;
  el.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => b.addEventListener("click", () => {
    state.mode = Number(b.dataset.mode);
    renderAll(false);
    (document.querySelector(`[data-mode="${state.mode}"]`) as HTMLElement)?.focus();
  }));
}

function publishedStats(): string {
  const n = { cell: 0, r7: 0, r6: 0, hidden: 0 } as Record<string, number>;
  state.published.forEach((p) => n[p.level]++);
  return `<strong>k = ${state.k}:</strong> ${n.cell} hexes shown on their own, ${n.r7 + n.r6} thin hexes merged into wider areas (H3 res 7 / 6), ${n.hidden} still waiting. Mood + place type and reasons are only ever shown for the whole city.`;
}

function renderHappyTab() {
  const el = $("#view-happy");
  if (state.place === "world") { el.innerHTML = `<div class="empty">Pick Munich or Starnberg to see its happy places.</div>`; return; }
  const c = city();
  const s = state.summary!;
  const snap = liveSnap();
  const win = snap?.windows[liveWindowKey() ?? "all"];
  const areas = win
    ? win.happy_areas.map((a) => ({ ...a, mean: a.score }))
    : happyAreas(state.published, s.mean, 5);
  const places = win
    ? win.happy_places.map((p) => ({ place: PLACE_IDS.indexOf(p.place as (typeof PLACE_IDS)[number]), n: null as number | null, mean: p.score, score: p.score, dominant: p.dominant }))
    : happyPlaceTypes(c, state.filter, state.k, s.mean, 5);
  el.innerHTML = `
    <h3>Happiest areas</h3>
    <p class="muted small">Hexes with ≥ ${state.k} shares, smoothed so tiny samples can't win. ${windowLabel()}.</p>
    ${areas.length ? `<ol class="rank">${areas.map((a) => `<li><button type="button" data-cell="${a.id}"><span>Around ${a.area}<small>mostly ${MOODS[a.dominant].emoji} ${MOODS[a.dominant].name.toLowerCase()} · ${a.n.toLocaleString("en")} shares</small></span><span class="score" aria-label="happiness index">${happinessIndex(a.score)}</span></button></li>`).join("")}</ol>`
      : `<div class="empty">Not enough shares in this window to rank areas yet. Try a wider time range.</div>`}
    <h3>Happiest place types</h3>
    <p class="muted small">City-wide only: mood + place type is never shown per hex.</p>
    ${places.length ? `<ol class="rank">${places.map((p) => `<li><div class="row"><span>${PLACE_ICONS[p.place]} ${PLACE_TYPES[p.place]}<small>mostly ${MOODS[p.dominant].name.toLowerCase()}${p.n == null ? "" : ` · ${p.n.toLocaleString("en")} shares`}</small></span><span class="score">${happinessIndex(p.score)}</span></div></li>`).join("")}</ol>`
      : `<div class="empty">Not enough place-type shares in this window yet.</div>`}
    <p class="note">We only rank the happy end. There is no public "saddest places" list, by design, so no neighbourhood gets shamed.</p>`;
  el.querySelectorAll<HTMLButtonElement>("[data-cell]").forEach((b) => b.addEventListener("click", () => focusCell(b.dataset.cell!)));
}

function renderListTab() {
  const el = $("#view-list");
  if (state.place === "world") {
    el.innerHTML = `<table class="list"><caption class="muted small" style="text-align:left">World cities (seeded)</caption><thead><tr><th>City</th><th class="num">Shares</th><th class="num">Index</th></tr></thead><tbody>${worldCities().map((w) => `<tr><td>${w.name}</td><td class="num">${w.n >= CITY_UNLOCK ? w.n.toLocaleString("en") : "collecting"}</td><td class="num">${w.n >= CITY_UNLOCK ? happinessIndex(w.mean) : "–"}</td></tr>`).join("")}</tbody></table>`;
    return;
  }
  // group published hexes by neighbourhood; roll-up groups listed once
  const rows = new Map<string, { label: string; level: string; s: Summary; hexes: number }>();
  for (const p of state.published) {
    if (!p.summary) continue;
    const key = p.level === "cell" ? "a:" + p.area : "g:" + p.groupId;
    const r = rows.get(key);
    if (r) {
      if (p.level === "cell") {
        r.s = summarize(r.s.shares.map((v, i) => v * r.s.n + p.summary!.shares[i] * p.summary!.n));
      }
      r.hexes++;
    } else rows.set(key, { label: p.level === "cell" ? p.area : `Wider area near ${p.area}`, level: p.level, s: p.summary, hexes: 1 });
  }
  const list = [...rows.values()].sort((a, b) => a.label.localeCompare(b.label));
  const hidden = state.published.filter((p) => p.level === "hidden").length;
  el.innerHTML = `<table class="list"><caption class="muted small" style="text-align:left;padding-bottom:6px">Same data as the map, as text. ${windowLabel()}.</caption>
    <thead><tr><th scope="col">Area</th><th scope="col">Mostly</th><th scope="col" class="num">Shares</th><th scope="col" class="num">Index</th></tr></thead>
    <tbody>${list.map((r) => `<tr><td>${r.label}${r.level !== "cell" ? ` <span class="muted">(res ${r.level === "r7" ? 7 : 6})</span>` : ""}</td><td>${MOODS[r.s.dominant].emoji} ${MOODS[r.s.dominant].name}</td><td class="num">${Math.round(r.s.n).toLocaleString("en")}</td><td class="num">${happinessIndex(r.s.mean)}</td></tr>`).join("")}</tbody></table>
    <p class="muted small">${hidden} hexes have too few shares to show, even merged. They still count towards the city total.</p>`;
}

async function renderOffline() {
  const box = document.getElementById("offline-box");
  if (!box) return;
  const st = await offlineStatus();
  if (st === "unsupported") { box.innerHTML = `<p class="muted small">This browser can't keep the app offline.</p>`; return; }
  box.innerHTML = st === "on"
    ? `<p class="small">On. This browser keeps the app files and the last city snapshot in its cache, so the page opens without a connection. Map tiles and your shares are never cached. No ID is stored.</p>
       <button type="button" class="btn" id="offline-off">Turn off and delete the cache</button>`
    : `<p class="small">Keep the app and the last snapshot in this browser's cache so it opens without a connection. Nothing about you is stored; it's off until you turn it on (installed apps turn it on automatically).</p>
       <button type="button" class="btn" id="offline-on">Save for offline use</button>`;
  box.querySelector("#offline-on")?.addEventListener("click", async (e) => {
    (e.currentTarget as HTMLButtonElement).disabled = true;
    try { await enableOffline(); document.body.dataset.offline = "on"; } catch { /* stays off */ }
    void renderOffline();
  });
  box.querySelector("#offline-off")?.addEventListener("click", async () => {
    await disableOffline();
    document.body.dataset.offline = "off";
    void renderOffline();
  });
}

function renderPrivacyTab() {
  const el = $("#view-privacy");
  el.innerHTML = `<div class="privacy">
    <h3>What we keep</h3>
    <ul>
      <li>Counters only: a tap becomes +1 on a number keyed by city, hex, hour, mood and place type. No row is a person.</li>
      <li>No account, no cookie, no localStorage ID. Unless you turn on offline mode below, this page stores nothing on your device.</li>
      <li>Location is optional and turned into an H3 res-8 hex (~0.74 km²) on your device. Coordinates never leave it.</li>
      <li>A hex shows numbers only with ≥ k shares; thinner hexes merge into wider areas (res 7, then res 6) or stay blank.</li>
      <li>The public map updates from snapshots every 5–15 minutes, so no one can watch one tap change one hex.</li>
      <li>Map tiles, fonts and scripts are self-hosted. This page makes no third-party requests.</li>
    </ul>
    <h3>Offline mode</h3>
    <div id="offline-box" class="offline-box"><p class="muted small">Checking…</p></div>
    <h3>Try the threshold</h3>
    <label for="k-range">k = <output id="k-out">${state.k}</output> (default ${DEFAULT_K})</label>
    <input type="range" id="k-range" min="3" max="40" value="${state.k}" style="width:100%">
    <h3>What the server would receive</h3>
    <pre class="payload" aria-label="Last submission payload">${state.lastPayload ? JSON.stringify(state.lastPayload, null, 2) : "Share a mood to see the exact payload.\nThere are no coordinates in it, ever."}</pre>
    <p class="note">Prototype with fake, seeded data. Nothing you tap here leaves your browser. Not legal advice: the limiter, Turnstile and Cloudflare transfers need a lawyer's review before launch.</p>
  </div>`;
  void renderOffline();
  const r = el.querySelector<HTMLInputElement>("#k-range")!;
  r.addEventListener("input", () => {
    state.k = Number(r.value);
    el.querySelector("#k-out")!.textContent = String(state.k);
    recompute();
    renderMapData();
    renderLegend();
  });
}

function renderWhen() {
  const f = state.filter;
  $("#when-summary").textContent = windowLabel();
  document.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.preset === state.preset)));
  ($("#hour-from") as HTMLSelectElement).value = String(f.from);
  ($("#hour-to") as HTMLSelectElement).value = String(f.to);
  document.querySelectorAll<HTMLButtonElement>("#days button").forEach((b, i) => b.setAttribute("aria-pressed", String(f.days[i])));
  const disabled = state.place === "world";
  document.querySelectorAll<HTMLButtonElement | HTMLSelectElement>("#when button, #when select").forEach((x) => (x.disabled = disabled));
}

function renderAll(data = true) {
  if (data) recompute();
  renderMapData();
  renderLegend();
  renderWhen();
  renderMapTab();
  renderHappyTab();
  renderListTab();
  renderPrivacyTab();
  renderPulse();
}

// ---------- live pulse (fake snapshot refresh) ----------
let pulseTick = 0;
function renderPulse() {
  const el = $("#pulse-text");
  if (state.place === "world") {
    const wc = worldCities().filter((w) => w.n >= CITY_UNLOCK);
    el.innerHTML = `<strong>Live</strong> · ${wc.length} cities with enough shares · snapshot refreshed ${1 + (pulseTick % 9)} min ago`;
    return;
  }
  const c = city();
  const snap = liveSnap();
  if (snap) {
    const t = new Date(snap.generated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (!snap.live) { el.innerHTML = `<strong>Live</strong> · past hour in ${c.name}: fewer than ${snap.k} shares, so nothing to show yet · snapshot ${t}`; return; }
    const mo = MOODS[snap.live.dominant];
    el.innerHTML = `<strong>Live</strong> · past hour in ${c.name}: <strong>${snap.live.n.toLocaleString("en")}</strong> shares, mostly ${mo.emoji} ${mo.name.toLowerCase()} · snapshot ${t}`;
    return;
  }
  const { d, h } = nowDH();
  const last = sumMoods(c.cityWide, { from: h, to: h, days: WEEKDAYS.map((_, i) => i === d) });
  for (const cell of c.cells) for (let m = 0; m < M; m++) last[m] += cell.counts[idx(d, h, m)];
  const wob = last.map((v, i) => Math.max(0, Math.round((v / 4) * (1 + 0.15 * Math.sin(pulseTick * 0.9 + i)))));
  const s = summarize(wob);
  if (s.n < state.k) {
    el.innerHTML = `<strong>${live.config ? "Preview data" : "Live"}</strong> · last 60 min in ${c.name}: fewer than ${state.k} shares, so nothing to show yet`;
    return;
  }
  const mo = MOODS[s.dominant];
  el.innerHTML = `<strong>${live.config ? "Preview data" : "Live"}</strong> · last 60 min in ${c.name}: <strong>${s.n.toLocaleString("en")}</strong> shares, mostly ${mo.emoji} ${mo.name.toLowerCase()} · snapshot refreshed ${1 + (pulseTick % 9)} min ago`;
}

// ---------- map interactions ----------
function move(opts: { center: [number, number]; zoom: number }) {
  if (!map) return;
  if (reducedMotion) map.jumpTo(opts);
  else map.flyTo({ ...opts, duration: 1400 });
}

function setFocus(id: string | null) {
  if (!map) { state.focusId = null; return; }
  if (state.focusId !== null) map.setFeatureState({ source: "hex", id: state.focusId }, { focus: false });
  state.focusId = id ? parseInt(id.slice(-8), 16) : null;
  if (state.focusId !== null) map.setFeatureState({ source: "hex", id: state.focusId }, { focus: true });
}

function popupHtml(p: PublishedCell): string {
  if (!p.summary) return `<h4>Around ${p.area}</h4><p>Not enough shares here yet. Numbers appear once ${state.k} people have shared; until then it only counts towards ${city().name}.</p>`;
  const m = MOODS[p.summary.dominant];
  const head = p.level === "cell" ? `<h4>Around ${p.area}</h4>` : `<h4>Wider area near ${p.area}</h4><p class="muted">This hex had fewer than ${state.k} shares, so it shows the merged H3 res-${p.level === "r7" ? 7 : 6} area.</p>`;
  return `${head}<p>Mostly <strong>${m.emoji} ${m.name.toLowerCase()}</strong> · index <strong>${happinessIndex(p.summary.mean)}</strong><br>${p.summary.n.toLocaleString("en")} shares · ${windowLabel()}</p>`;
}

function focusCell(id: string) {
  const p = state.published.find((x) => x.id === id);
  if (!p) return;
  const [lat, lng] = cellToLatLng(id);
  move({ center: [lng, lat], zoom: 13.4 });
  setFocus(id);
  if (map && popup) popup.setLngLat([lng, lat]).setHTML(popupHtml(p)).addTo(map);
}

// ---------- place switching ----------
function setPlace(p: Place, fly = true) {
  state.place = p;
  if (p !== "world") state.lastCity = p;
  document.querySelectorAll<HTMLButtonElement>("[data-place]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.place === p)));
  popup?.remove();
  setFocus(null);
  if (map && fly) {
    if (p === "world") move({ center: [12, 38], zoom: 1.7 });
    else move({ center: cities[p].center, zoom: cities[p].zoom });
  }
  renderAll();
}

// ---------- time filter ----------
function setPreset(name: string) {
  const { d, h } = nowDH();
  const all = [true, true, true, true, true, true, true];
  const presets: Record<string, TimeFilter> = {
    all: { from: 0, to: 23, days: all },
    now: { from: Math.max(0, h - 1), to: Math.min(23, h + 1), days: WEEKDAYS.map((_, i) => i === d) },
    mornings: { from: 7, to: 9, days: [true, true, true, true, true, false, false] },
    evenings: { from: 18, to: 22, days: all },
    weekend: { from: 0, to: 23, days: [false, false, false, false, false, true, true] },
  };
  state.filter = { ...presets[name], days: [...presets[name].days] };
  state.preset = name;
  renderAll();
}

function initWhen() {
  const opts = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${String(h).padStart(2, "0")}:00</option>`).join("");
  $("#hour-from").innerHTML = opts;
  $("#hour-to").innerHTML = opts.replace(/:00</g, ":59<");
  $("#days").innerHTML = WEEKDAYS.map((d, i) => `<button type="button" data-day="${i}" aria-pressed="true">${d}</button>`).join("");
  document.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((b) => b.addEventListener("click", () => setPreset(b.dataset.preset!)));
  $("#hour-from").addEventListener("change", (e) => { state.filter.from = Number((e.target as HTMLSelectElement).value); state.preset = ""; renderAll(); });
  $("#hour-to").addEventListener("change", (e) => { state.filter.to = Number((e.target as HTMLSelectElement).value); state.preset = ""; renderAll(); });
  document.querySelectorAll<HTMLButtonElement>("#days button").forEach((b) => b.addEventListener("click", () => {
    const i = Number(b.dataset.day);
    state.filter.days[i] = !state.filter.days[i];
    if (!state.filter.days.some(Boolean)) state.filter.days[i] = true; // keep at least one day
    state.preset = "";
    renderAll();
    (document.querySelector(`[data-day="${i}"]`) as HTMLElement).focus();
  }));
}

// ---------- tabs (WAI-ARIA tabs pattern) ----------
function initTabs() {
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const select = (t: HTMLButtonElement, focus = true) => {
    tabs.forEach((x) => {
      const on = x === t;
      x.setAttribute("aria-selected", String(on));
      x.tabIndex = on ? 0 : -1;
      document.getElementById(x.getAttribute("aria-controls")!)!.hidden = !on;
    });
    state.tab = t.id.replace("tab-", "");
    if (focus) t.focus();
  };
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => select(t));
    t.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") select(tabs[(i + 1) % tabs.length]);
      if (e.key === "ArrowLeft") select(tabs[(i - 1 + tabs.length) % tabs.length]);
      if (e.key === "Home") select(tabs[0]);
      if (e.key === "End") select(tabs[tabs.length - 1]);
    });
  });
  const initial = tabs.find((t) => t.id === "tab-" + (params.get("tab") ?? ""));
  if (initial) select(initial, false);
}

// ---------- mood picker ----------
const pick = { city: "munich" as "munich" | "starnberg", cell: null as string | null, mood: -1, place: -1, reasons: [] as number[] };

function chip(label: string, attrs: string, pressed: boolean) {
  return `<button type="button" class="chip" ${attrs} aria-pressed="${pressed}">${label}</button>`;
}

function renderPicker() {
  $("#city-chips").innerHTML = (["munich", "starnberg"] as const).map((c) => chip(cities[c].name, `data-pcity="${c}"`, pick.city === c)).join("");
  $("#mood-grid").setAttribute("role", "radiogroup");
  $("#mood-grid").innerHTML = MOODS.map((m, i) => `<button type="button" class="mood" role="radio" data-pmood="${i}" aria-checked="${pick.mood === i}" tabindex="${pick.mood === i || (pick.mood < 0 && i === 0) ? 0 : -1}" style="--c:${m.color}" aria-label="${m.name}: ${m.note}"><span class="e" aria-hidden="true">${m.emoji}</span><span class="n">${m.name}</span></button>`).join("");
  $("#place-chips").innerHTML = PLACE_TYPES.map((p, i) => chip(`${PLACE_ICONS[i]} ${p}`, `data-pplace="${i}"`, pick.place === i)).join("");
  $("#reason-chips").innerHTML = REASONS.map((r, i) => chip(r, `data-preason="${i}"`, pick.reasons.includes(i))).join("");
  ($("#mood-next") as HTMLButtonElement).disabled = pick.mood < 0;
}

function showStep(n: number) {
  document.querySelectorAll<HTMLElement>("#picker .step").forEach((s) => (s.hidden = s.dataset.step !== String(n)));
  document.querySelectorAll<HTMLElement>(".stepper li").forEach((li) => {
    const k = Number(li.dataset.step);
    if (k === n) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    li.classList.toggle("done", k < n);
  });
  const first = document.querySelector<HTMLElement>(`#picker .step[data-step="${n}"] button:not([disabled]), #picker .step[data-step="${n}"] [tabindex="0"]`);
  first?.focus();
  currentStep = n;
}
let currentStep = 1;

function openPicker() {
  pick.city = state.lastCity;
  pick.mood = -1; pick.place = -1; pick.reasons = [];
  renderPicker();
  ($("#picker") as HTMLDialogElement).showModal();
  showStep(1);
  $("#live-note").textContent = "";
  ($("#submit-mood") as HTMLButtonElement).disabled = false;
}

/** Live mode: re-check the server-side cooldown (nothing is stored on the device) and mount Turnstile. */
async function prepareLiveSubmit() {
  if (!live.config) return;
  const note = $("#live-note");
  const btn = $("#submit-mood") as HTMLButtonElement;
  live.cooldownUntil = await cooldownFor(pick.city);
  if (live.cooldownUntil && live.cooldownUntil > Date.now()) {
    btn.disabled = true;
    note.textContent = `You've already shared for ${cities[pick.city].name}. You can share again at ${timeLabel(live.cooldownUntil)}.`;
    return;
  }
  btn.disabled = false;
  note.textContent = "A quick, privacy-friendly bot check runs before sending.";
  live.turnstile ??= new TurnstileField($("#turnstile-box"), live.config.turnstile_site_key);
  try { await live.turnstile.mount(); } catch { note.textContent = "The bot check could not load. Please try again."; }
}

function initPicker() {
  const dlg = $("#picker") as HTMLDialogElement;
  $("#open-picker").addEventListener("click", openPicker);
  $("#open-picker-fab").addEventListener("click", openPicker);
  dlg.addEventListener("click", (e) => {
    const t = (e.target as HTMLElement).closest("button") as HTMLButtonElement | null;
    if (e.target === dlg) { dlg.close(); return; }
    if (!t) return;
    if (t.hasAttribute("data-close")) dlg.close();
    else if (t.hasAttribute("data-next")) { showStep(currentStep + 1); if (currentStep === 3) void prepareLiveSubmit(); }
    else if (t.hasAttribute("data-back")) showStep(currentStep - 1);
    else if (t.dataset.pcity) { pick.city = t.dataset.pcity as "munich"; pick.cell = null; $("#area-status").textContent = "Area cleared. Counted at city level unless you share your area."; renderPicker(); t.focus(); }
    else if (t.dataset.pmood) { pick.mood = Number(t.dataset.pmood); renderPicker(); (document.querySelector(`[data-pmood="${pick.mood}"]`) as HTMLElement).focus(); }
    else if (t.dataset.pplace) { const i = Number(t.dataset.pplace); pick.place = pick.place === i ? -1 : i; renderPicker(); (document.querySelector(`[data-pplace="${i}"]`) as HTMLElement).focus(); }
    else if (t.dataset.preason) {
      const i = Number(t.dataset.preason);
      if (pick.reasons.includes(i)) pick.reasons = pick.reasons.filter((x) => x !== i);
      else pick.reasons = [...pick.reasons, i].slice(-2);
      renderPicker();
      (document.querySelector(`[data-preason="${i}"]`) as HTMLElement).focus();
    }
  });
  // radio-group arrow keys for moods
  $("#mood-grid").addEventListener("keydown", (e) => {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 5, ArrowLeft: -1, ArrowUp: -5 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    pick.mood = ((pick.mood < 0 ? 0 : pick.mood) + keys[e.key] + M) % M;
    renderPicker();
    (document.querySelector(`[data-pmood="${pick.mood}"]`) as HTMLElement).focus();
  });
  $("#use-area").addEventListener("click", () => {
    const st = $("#area-status");
    if (!("geolocation" in navigator)) { st.textContent = "Location isn't available here. We'll count you at city level."; return; }
    st.textContent = "Asking your browser…";
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        // Converted on the device; the coordinates are dropped right here and never stored or sent.
        const cell = latLngToCell(pos.coords.latitude, pos.coords.longitude, RES);
        const cityDef = CITIES.find((x) => x.id === pick.city)!;
        const inCity = live.config
          ? greatCircleDistance(cellToLatLng(cell), [cityDef.lat, cityDef.lng], UNITS.km) <= cityDef.radiusKm
          : cities[pick.city].cells.some((c) => c.id === cell);
        pick.cell = inCity ? cell : null;
        st.innerHTML = inCity
          ? `Your area: hex <code>${cell}</code> (~0.74 km²). Coordinates discarded on this device.`
          : `You seem to be outside ${cities[pick.city].name}'s seeded area, so this prototype counts you at city level. Coordinates discarded.`;
      },
      () => { st.textContent = "No problem: counted at city level only."; },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 },
    );
  });
  $("#submit-mood").addEventListener("click", () => void submitMood());
  $("#reveal-share").addEventListener("click", () => { dlg.close(); openShare(); });
}

async function submitMood() {
  const { d, h } = nowDH();
  const c = cities[pick.city];
  const payload = {
    city: c.id,
    cell: pick.cell ?? "",
    mood: MOODS[pick.mood].id,
    place_type: pick.place >= 0 ? PLACE_IDS[pick.place] : "",
    reasons: pick.reasons.map((r) => REASON_IDS[r]),
  };
  state.lastPayload = { ...payload, turnstile_token: "<checked by the Worker, not stored>" };
  let liveLine = "Prototype: your tap was added instantly, only in this browser tab. The real app adds +1 to a counter and publishes it in the next snapshot (every 5–15 min).";
  if (live.config) {
    const btn = $("#submit-mood") as HTMLButtonElement;
    const note = $("#live-note");
    btn.disabled = true;
    note.textContent = "Sending…";
    const token = await live.turnstile?.getToken();
    if (!token) { note.textContent = "The bot check didn't finish. Please try again."; btn.disabled = false; return; }
    const res = await postMood({ ...payload, turnstile_token: token });
    live.turnstile?.reset();
    if (res.kind === "rate_limited") {
      note.textContent = res.nextAllowedAt ? `You've already shared recently. You can share again at ${timeLabel(res.nextAllowedAt)}.` : "You've already shared recently.";
      return;
    }
    if (res.kind === "error") { note.textContent = `Couldn't send (${res.error}). Please try again.`; btn.disabled = false; return; }
    note.textContent = "";
    live.cooldownUntil = res.nextAllowedAt;
    liveLine = `Counted on the server: +1 on an anonymous counter, nothing else. It appears on the public map after the next snapshot. You can share again at ${timeLabel(res.nextAllowedAt)}. (The map below still shows preview data.)`;
  } else {
    state.local.push({ city: c.id, cell: pick.cell, mood: pick.mood, d, h });
  }
  if (state.place !== c.id) setPlace(c.id as Place);
  else renderAll();
  // reveal: share of people in the city who feel the same around this hour, today vs usual
  const snapNow = liveSnap()?.windows.now?.summary;
  const near = snapNow ? fromSnap(snapNow) : citySummary(c, { from: Math.max(0, h - 1), to: Math.min(23, h + 1), days: WEEKDAYS.map((_, i) => i === d) });
  const same = Math.round(near.shares[pick.mood] * 100);
  const { ti, ui } = tvuIndex(c);
  const snapReasons = liveSnap()?.reasons[MOODS[pick.mood].id];
  const reasons = snapReasons
    ? snapReasons.slice(0, 2).map((r) => REASONS[REASON_IDS.indexOf(r.reason as (typeof REASON_IDS)[number])].toLowerCase())
    : topReasons(c, pick.mood, state.k, 2).map((r) => REASONS[r.reason].toLowerCase());
  const m = MOODS[pick.mood];
  $("#reveal").innerHTML = `
    <p class="eyebrow">Counted. Thank you.</p>
    <p class="reveal-big">${same}% of people in ${c.name} feel ${m.name.toLowerCase()} ${m.emoji} around now, too.</p>
    <p>${c.name} today: index <strong>${ti ?? "–"}</strong> vs <strong>${ui ?? "–"}</strong> on a usual ${WEEKDAYS[d]}.${reasons.length ? ` People who feel ${m.name.toLowerCase()} most often mention <strong>${reasons.join("</strong> and <strong>")}</strong>.` : ""}</p>
    <p class="muted small" id="reveal-note">${liveLine}</p>`;
  showStep(4);
  if (pick.cell && map) {
    const [lat, lng] = cellToLatLng(pick.cell);
    move({ center: [lng, lat], zoom: 13 });
  }
}

// ---------- share card ----------
let format: CardFormat = "x";
async function renderCard() {
  const c = city();
  const s = liveSnap() ? state.summary! : citySummary(c, state.filter);
  const input = { city: c.name, window: windowLabel(), summary: s, usualIndex: tvuIndex(c).ui ?? happinessIndex(s.mean), cells: state.published, colorOf };
  const canvas = $("#card") as HTMLCanvasElement;
  await drawCard(canvas, format, input);
  ($("#card-alt") as HTMLTextAreaElement).value = cardAltText(input);
  const a = $("#download-card") as HTMLAnchorElement;
  a.href = canvas.toDataURL("image/png");
  a.download = `mood-mapping-${c.id}-${format}.png`;
}
function openShare() {
  if (state.place === "world") setPlace(state.lastCity);
  ($("#share") as HTMLDialogElement).showModal();
  void renderCard();
}
function initShare() {
  const dlg = $("#share") as HTMLDialogElement;
  $("#open-share").addEventListener("click", openShare);
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) return dlg.close();
    const t = (e.target as HTMLElement).closest("button") as HTMLButtonElement | null;
    if (!t) return;
    if (t.hasAttribute("data-close")) dlg.close();
    if (t.dataset.format) {
      format = t.dataset.format as CardFormat;
      dlg.querySelectorAll<HTMLButtonElement>("[data-format]").forEach((b) => b.setAttribute("aria-pressed", String(b === t)));
      void renderCard();
    }
  });
  $("#copy-alt").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(($("#card-alt") as HTMLTextAreaElement).value); $("#copy-alt").textContent = "Copied"; } catch { ($("#card-alt") as HTMLTextAreaElement).select(); }
  });
}

// ---------- boot ----------
async function boot() {
  if (live.enabled) {
    live.config = await loadConfig();
    $(".tag").textContent = live.config ? "Preview · live data where a city has enough shares" : "Prototype · fake data (live API unavailable)";
    document.body.dataset.live = live.config ? "on" : "unavailable";
  }
  initWhen();
  initTabs();
  initPicker();
  initShare();
  document.querySelectorAll<HTMLButtonElement>("[data-place]").forEach((b) => b.addEventListener("click", () => setPlace(b.dataset.place as Place)));
  const preset = params.get("when");
  if (preset && ["all", "now", "mornings", "evenings", "weekend"].includes(preset)) { setPreset(preset); }
  setPlace(state.place, false);
  document.body.dataset.ready = "true";
  setInterval(() => { pulseTick++; renderPulse(); }, 15000);
  if (live.config) { void loadSnapshots(); setInterval(() => void loadSnapshots(), 120_000); }
  if (params.get("open") === "picker") openPicker();
  if (params.get("open") === "share") openShare();
  // The map comes last: page, lists and picker work before MapLibre is even downloaded.
  await loadMap();
}

async function loadMap() {
  try {
    mapMod = await import("./map");
  } catch {
    $("#map").innerHTML = `<p class="map-fallback">The map couldn't load. The List tab has the same data as text.</p>`;
    return;
  }
  const start = state.place === "world" ? { center: [12, 38] as [number, number], zoom: 1.7 } : { center: cities[state.place].center, zoom: cities[state.place].zoom };
  popup = new mapMod.Popup({ closeButton: true, maxWidth: "280px" });
  const m = await mapMod.createMap($("#map"), start.center, start.zoom, reducedMotion);
  map = m;
  renderMapData();
  m.on("click", "hex-fill", (e: MapLayerMouseEvent) => {
    const id = e.features?.[0]?.properties?.id as string | undefined;
    if (!id) return;
    const p = state.published.find((x) => x.id === id);
    if (!p) return;
    setFocus(id);
    popup!.setLngLat(e.lngLat).setHTML(popupHtml(p)).addTo(m);
  });
  m.on("mouseenter", "hex-fill", () => (m.getCanvas().style.cursor = "pointer"));
  m.on("mouseleave", "hex-fill", () => (m.getCanvas().style.cursor = ""));
  document.body.dataset.mapReady = "true";
}

export function start() {
  void boot();
}

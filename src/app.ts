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
import { t, getLang, setLang, detectLang, fmtN, moodName, moodNote, placeName, reasonName, weekday, cityName, timeOf, type Lang } from "./i18n";
import {
  ALL_TIME, citySummary, shrinkScore, happinessColor, happinessIndex, happyAreas, happyPlaceTypes, hoursOf, mix, publish, summarize, sumMoods, topReasons,
  type PublishedCell, type Summary, type TimeFilter,
} from "./aggregate";
import { cardAltText, drawCard, type CardFormat } from "./share";
import { shareUrl, embedUrl } from "./urls";
import { liveFlag, loadConfig, cooldownFor, submitMood as postMood, TurnstileField, timeLabel, type ApiConfig } from "./live";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const params = new URLSearchParams(location.search);
const cities = getCities();
setLang(detectLang(params.get("lang"), navigator.languages ?? [navigator.language]));
const cname = (id: string) => cityName(id);
const mlow = (i: number) => moodName(i).toLowerCase();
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
  const days = f.days.every(Boolean) ? t("days.every") : f.days.map((on, i) => (on ? weekday(i) : null)).filter(Boolean).join(", ");
  const hrs = f.from === 0 && f.to === 23 ? t("hours.all") : `${String(f.from).padStart(2, "0")}:00–${String(f.to).padStart(2, "0")}:59`;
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
  const name = cname(c.id);
  if (s === undefined) return `<p class="data-note">${t("note.loading", { city: name })}</p>`;
  if (s === null) return `<p class="data-note">${t("note.none", { city: name })}</p>`;
  if (s.status === "collecting")
    return `<p class="data-note" data-status="collecting">${t("note.collecting", { city: name, n: fmtN(s.needed) })}</p>`;
  const tm = timeOf(Date.parse(s.generated_at));
  const custom = state.preset === "now" ? " " + t("note.now") : liveWindowKey() ? "" : " " + t("note.custom");
  return `<p class="data-note" data-status="unlocked">${t("note.live", { t: tm })}${custom}</p>`;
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
    el.innerHTML = `<strong>${t("legend.world")}</strong><div class="bar" style="background:${gradient()}"></div><div class="ends"><span>${t("legend.lower")}</span><span>${t("legend.neutral")}</span><span>${t("legend.happier")}</span></div><div class="muted" style="margin-top:6px">${t("legend.worldNote", { n: CITY_UNLOCK })}</div>`;
    return;
  }
  const top = state.mode < 0
    ? `<strong>${t("legend.index")}</strong><div class="bar" style="background:${gradient()}"></div><div class="ends"><span>${t("legend.low")}</span><span>${t("legend.neutral")}</span><span>${t("legend.high")}</span></div>`
    : `<strong>${t("legend.shareOf", { mood: `${MOODS[state.mode].emoji} ${moodName(state.mode)}` })}</strong><div class="bar" style="background:linear-gradient(90deg,#f3eee4,${MOODS[state.mode].color})"></div><div class="ends"><span>${t("legend.fewer")}</span><span>${t("legend.more")}</span></div>`;
  const open = matchMedia("(min-width: 901px)").matches ? " open" : "";
  el.innerHTML = `${top}
    <details${open}><summary>${t("legend.what")}</summary>
    <div class="key"><span class="sw" aria-hidden="true" style="background:${happinessColor(0.7)}"></span>${t("legend.cell", { k: state.k })}</div>
    <div class="key"><span class="sw hatch" aria-hidden="true"></span>${t("legend.merged", { k: state.k }).replace("<", "&lt;")}</div>
    <div class="key"><span class="sw hatch-grey" aria-hidden="true"></span>${t("legend.empty")}</div></details>`;
}
function gradient() {
  const stops = [-0.6, 0, 0.3, 0.65, 1.0].map((v, i) => `${happinessColor(v)} ${i * 25}%`);
  return `linear-gradient(90deg, ${stops.join(",")})`;
}

function bars(s: Summary): string {
  const order = s.shares.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v);
  return `<ul class="bars" aria-label="${t("bars.aria")}">${order
    .map(({ v, i }) => `<li><span>${MOODS[i].emoji} ${moodName(i)}</span><span class="track" aria-hidden="true"><span class="fill" style="display:block;width:${(v * 100).toFixed(1)}%;background:${MOODS[i].color}"></span></span><span class="pct">${Math.round(v * 100)} %</span></li>`)
    .join("")}</ul>`;
}

function renderMapTab() {
  const el = $("#view-map");
  if (state.place === "world") {
    const all = worldCities().sort((a, b) => b.mean - a.mean);
    const shown = all.filter((w) => w.n >= CITY_UNLOCK);
    const waiting = all.filter((w) => w.n < CITY_UNLOCK);
    el.innerHTML = `<h3>${t("world.title")}</h3><p class="muted small">${t("world.note", { n: CITY_UNLOCK })}</p>
      <ol class="rank">${shown.map((w) => `<li><button type="button" data-fly="${w.lng},${w.lat}"><span>${w.name}<small>${t("world.week", { n: fmtN(w.n) })}</small></span><span class="score">${happinessIndex(w.mean)}</span></button></li>`).join("")}</ol>
      ${waiting.map((w) => `<div class="empty" style="margin-bottom:6px">${t("world.collecting", { city: w.name, n: CITY_UNLOCK - w.n })}</div>`).join("")}`;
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
    <p class="eyebrow">${cname(c.id)} · ${windowLabel()}</p>
    <p class="headline">${t("mostly", { mood: mlow(s.dominant) })} <span aria-hidden="true">${m.emoji}</span></p>
    <div class="stat-row">
      <div class="stat"><b>${happinessIndex(s.mean)}</b><span>${t("stat.index")}</span></div>
      <div class="stat"><b>${fmtN(s.n)}</b><span>${t("stat.shares")}</span></div>
      <div class="stat"><b>${ti ?? "–"}<small style="font-size:14px"> ${t("vs")} ${ui ?? "–"}</small></b><span>${t("stat.tvu", { day: weekday(nowDH().d) })}</span></div>
    </div>
    <h3 id="colour-by">${t("colourBy")}</h3>
    <div class="seg" role="group" aria-labelledby="colour-by">
      <button type="button" data-mode="-1" aria-pressed="${state.mode < 0}">${t("happiness")}</button>
      ${MOODS.map((mo, i) => `<button type="button" data-mode="${i}" aria-pressed="${state.mode === i}" title="${moodNote(i)}"><span aria-hidden="true">${mo.emoji}</span> ${moodName(i)}</button>`).join("")}
    </div>
    <h3>${t("allTen")}</h3>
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
  return t("stats", { k: state.k, cells: n.cell, merged: n.r7 + n.r6, hidden: n.hidden });
}

function renderHappyTab() {
  const el = $("#view-happy");
  if (state.place === "world") { el.innerHTML = `<div class="empty">${t("happy.pickCity")}</div>`; return; }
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
    <h3>${t("happy.areas")}</h3>
    <p class="muted small">${t("happy.areasNote", { k: state.k, window: windowLabel() })}</p>
    ${areas.length ? `<ol class="rank">${areas.map((a) => `<li><button type="button" data-cell="${a.id}"><span>${t("around", { area: a.area })}<small>${t("mostlyLower", { mood: `${MOODS[a.dominant].emoji} ${mlow(a.dominant)}` })} · ${t("nShares", { n: fmtN(a.n) })}</small></span><span class="score"><span class="sr-only">${t("indexAria")} </span>${happinessIndex(a.score)}</span></button></li>`).join("")}</ol>`
      : `<div class="empty">${t("happy.noAreas")}</div>`}
    <h3>${t("happy.places")}</h3>
    <p class="muted small">${t("happy.placesNote")}</p>
    ${places.length ? `<ol class="rank">${places.map((p) => `<li><div class="row"><span><span aria-hidden="true">${PLACE_ICONS[p.place]}</span> ${placeName(p.place)}<small>${t("mostlyLower", { mood: mlow(p.dominant) })}${p.n == null ? "" : ` · ${t("nShares", { n: fmtN(p.n) })}`}</small></span><span class="score"><span class="sr-only">${t("indexAria")} </span>${happinessIndex(p.score)}</span></div></li>`).join("")}</ol>`
      : `<div class="empty">${t("happy.noPlaces")}</div>`}
    <p class="note">${t("happy.note")}</p>`;
  el.querySelectorAll<HTMLButtonElement>("[data-cell]").forEach((b) => b.addEventListener("click", () => focusCell(b.dataset.cell!)));
}

function renderListTab() {
  const el = $("#view-list");
  if (state.place === "world") {
    el.innerHTML = `<table class="list"><caption class="muted small" style="text-align:left">${t("list.worldCaption")}</caption><thead><tr><th scope="col">${t("th.city")}</th><th scope="col" class="num">${t("th.shares")}</th><th scope="col" class="num">${t("th.index")}</th></tr></thead><tbody>${worldCities().map((w) => `<tr><td>${w.name}</td><td class="num">${w.n >= CITY_UNLOCK ? fmtN(w.n) : t("collecting")}</td><td class="num">${w.n >= CITY_UNLOCK ? happinessIndex(w.mean) : "–"}</td></tr>`).join("")}</tbody></table>`;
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
    } else rows.set(key, { label: p.level === "cell" ? p.area : t("wider", { area: p.area }), level: p.level, s: p.summary, hexes: 1 });
  }
  const list = [...rows.values()].sort((a, b) => a.label.localeCompare(b.label, getLang()));
  const hidden = state.published.filter((p) => p.level === "hidden").length;
  el.innerHTML = `<table class="list"><caption class="muted small" style="text-align:left;padding-bottom:6px">${t("list.caption", { window: windowLabel() })}</caption>
    <thead><tr><th scope="col">${t("th.area")}</th><th scope="col">${t("th.mostly")}</th><th scope="col" class="num">${t("th.shares")}</th><th scope="col" class="num">${t("th.index")}</th></tr></thead>
    <tbody>${list.map((r) => `<tr><th scope="row">${r.label}${r.level !== "cell" ? ` <span class="muted">(res ${r.level === "r7" ? 7 : 6})</span>` : ""}</th><td><span aria-hidden="true">${MOODS[r.s.dominant].emoji}</span> ${moodName(r.s.dominant)}</td><td class="num">${fmtN(r.s.n)}</td><td class="num">${happinessIndex(r.s.mean)}</td></tr>`).join("")}</tbody></table>
    <p class="muted small">${t("list.hidden", { n: hidden })}</p>`;
}

async function renderOffline() {
  const box = document.getElementById("offline-box");
  if (!box) return;
  const st = await offlineStatus();
  if (st === "unsupported") { box.innerHTML = `<p class="muted small">${t("offline.unsupported")}</p>`; return; }
  box.innerHTML = st === "on"
    ? `<p class="small">${t("offline.onText")}</p>
       <button type="button" class="btn" id="offline-off">${t("offline.offBtn")}</button>`
    : `<p class="small">${t("offline.offText")}</p>
       <button type="button" class="btn" id="offline-on">${t("offline.onBtn")}</button>`;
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
    <h3>${t("privacy.keep")}</h3>
    <ul>
      <li>${t("privacy.p1")}</li>
      <li>${t("privacy.p2")}</li>
      <li>${t("privacy.p3")}</li>
      <li>${t("privacy.p4")}</li>
      <li>${t("privacy.p5")}</li>
      <li>${t(live.config ? "privacy.p6live" : "privacy.p6")}</li>
    </ul>
    <h3>${t("privacy.offline")}</h3>
    <div id="offline-box" class="offline-box"><p class="muted small">${t("privacy.checking")}</p></div>
    <h3>${t("privacy.tryK")}</h3>
    <label for="k-range">k = <output id="k-out">${state.k}</output> ${t("privacy.default", { k: DEFAULT_K })}</label>
    <input type="range" id="k-range" min="3" max="40" value="${state.k}" style="width:100%">
    <h3>${t("privacy.server")}</h3>
    <pre class="payload" tabindex="0" aria-label="${t("privacy.payloadAria")}">${state.lastPayload ? JSON.stringify(state.lastPayload, null, 2) : t("privacy.payloadEmpty")}</pre>
    <p class="note">${t(live.config ? "privacy.noteLive" : "privacy.note")}</p>
    <h3>${t("credits.title")}</h3>
    <p class="small credits">${t("credits.body")}</p>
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
    el.innerHTML = `<strong>${t("live")}</strong> · ${t("pulse.world", { n: wc.length, m: 1 + (pulseTick % 9) })}`;
    return;
  }
  const c = city();
  const snap = liveSnap();
  if (snap) {
    const tm = timeOf(Date.parse(snap.generated_at));
    if (!snap.live) { el.innerHTML = `<strong>${t("live")}</strong> · ${t("pulse.snapNone", { city: cname(c.id), k: snap.k, t: tm })}`; return; }
    const mo = MOODS[snap.live.dominant];
    el.innerHTML = `<strong>${t("live")}</strong> · ${t("pulse.snap", { city: cname(c.id), n: fmtN(snap.live.n), mood: `${mo.emoji} ${mlow(snap.live.dominant)}`, t: tm })}`;
    return;
  }
  const { d, h } = nowDH();
  const last = sumMoods(c.cityWide, { from: h, to: h, days: WEEKDAYS.map((_, i) => i === d) });
  for (const cell of c.cells) for (let m = 0; m < M; m++) last[m] += cell.counts[idx(d, h, m)];
  const wob = last.map((v, i) => Math.max(0, Math.round((v / 4) * (1 + 0.15 * Math.sin(pulseTick * 0.9 + i)))));
  const s = summarize(wob);
  if (s.n < state.k) {
    el.innerHTML = `<strong>${t("previewData")}</strong> · ${t("pulse.seedNone", { city: cname(c.id), k: state.k })}`;
    return;
  }
  const mo = MOODS[s.dominant];
  el.innerHTML = `<strong>${t("previewData")}</strong> · ${t("pulse.seed", { city: cname(c.id), n: fmtN(s.n), mood: `${mo.emoji} ${mlow(s.dominant)}`, m: 1 + (pulseTick % 9) })}`;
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
  if (!p.summary) return `<h4>${t("around", { area: p.area })}</h4><p>${t("popup.empty", { k: state.k, city: cname(city().id) })}</p>`;
  const m = MOODS[p.summary.dominant];
  const head = p.level === "cell" ? `<h4>${t("around", { area: p.area })}</h4>` : `<h4>${t("wider", { area: p.area })}</h4><p class="muted">${t("popup.merged", { k: state.k, res: p.level === "r7" ? 7 : 6 })}</p>`;
  return `${head}<p>${t("popup.body", { mood: `${m.emoji} ${mlow(p.summary.dominant)}`, i: happinessIndex(p.summary.mean), n: fmtN(p.summary.n), window: windowLabel() })}</p>`;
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
  $("#days").innerHTML = WEEKDAYS.map((_, i) => `<button type="button" data-day="${i}" aria-pressed="true">${weekday(i)}</button>`).join("");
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
  $("#city-chips").innerHTML = (["munich", "starnberg"] as const).map((c) => chip(cname(c), `data-pcity="${c}"`, pick.city === c)).join("");
  $("#mood-grid").setAttribute("role", "radiogroup");
  $("#mood-grid").setAttribute("aria-labelledby", "mood-legend");
  $("#mood-grid").innerHTML = MOODS.map((m, i) => `<button type="button" class="mood" role="radio" data-pmood="${i}" aria-checked="${pick.mood === i}" tabindex="${pick.mood === i || (pick.mood < 0 && i === 0) ? 0 : -1}" style="--c:${m.color}" aria-label="${moodName(i)}: ${moodNote(i)}"><span class="e" aria-hidden="true">${m.emoji}</span><span class="n">${moodName(i)}</span></button>`).join("");
  $("#place-chips").innerHTML = PLACE_TYPES.map((_, i) => chip(`<span aria-hidden="true">${PLACE_ICONS[i]}</span> ${placeName(i)}`, `data-pplace="${i}"`, pick.place === i)).join("");
  $("#reason-chips").innerHTML = REASONS.map((_, i) => chip(reasonName(i), `data-preason="${i}"`, pick.reasons.includes(i))).join("");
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
  if (n !== currentStep) $("#pick-status").textContent = t("step.status", { n, name: t(`step.${n}` as never) });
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
    note.textContent = t("pick.cooldown", { city: cname(pick.city), t: timeOf(live.cooldownUntil) });
    return;
  }
  btn.disabled = false;
  note.textContent = t("pick.botcheck");
  live.turnstile ??= new TurnstileField($("#turnstile-box"), live.config.turnstile_site_key);
  try { await live.turnstile.mount(); } catch { note.textContent = t("pick.botfail"); }
}

function initPicker() {
  const dlg = $("#picker") as HTMLDialogElement;
  $("#open-picker").addEventListener("click", openPicker);
  $("#open-picker-fab").addEventListener("click", openPicker);
  dlg.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest("button") as HTMLButtonElement | null;
    if (e.target === dlg) { dlg.close(); return; }
    if (!el) return;
    if (el.hasAttribute("data-close")) dlg.close();
    else if (el.hasAttribute("data-next")) { showStep(currentStep + 1); if (currentStep === 3) void prepareLiveSubmit(); }
    else if (el.hasAttribute("data-back")) showStep(currentStep - 1);
    else if (el.dataset.pcity) { pick.city = el.dataset.pcity as "munich"; pick.cell = null; $("#area-status").textContent = t("pick.areaCleared"); renderPicker(); el.focus(); }
    else if (el.dataset.pmood) { pick.mood = Number(el.dataset.pmood); renderPicker(); (document.querySelector(`[data-pmood="${pick.mood}"]`) as HTMLElement).focus(); }
    else if (el.dataset.pplace) { const i = Number(el.dataset.pplace); pick.place = pick.place === i ? -1 : i; renderPicker(); (document.querySelector(`[data-pplace="${i}"]`) as HTMLElement).focus(); }
    else if (el.dataset.preason) {
      const i = Number(el.dataset.preason);
      if (pick.reasons.includes(i)) pick.reasons = pick.reasons.filter((x) => x !== i);
      else {
        const next = [...pick.reasons, i];
        if (next.length > 2) $("#pick-status").textContent = t("reason.dropped", { reason: reasonName(next[0]) });
        pick.reasons = next.slice(-2);
      }
      renderPicker();
      (document.querySelector(`[data-preason="${i}"]`) as HTMLElement).focus();
    }
  });
  // radio-group arrow keys for moods
  $("#mood-grid").addEventListener("keydown", (e) => {
    // WAI-ARIA radio group pattern: Right/Down = next, Left/Up = previous (wrapping), Home/End = first/last
    const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(e.key in keys) && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const cur = pick.mood < 0 ? 0 : pick.mood;
    pick.mood = e.key === "Home" ? 0 : e.key === "End" ? M - 1 : (cur + keys[e.key] + M) % M;
    renderPicker();
    (document.querySelector(`[data-pmood="${pick.mood}"]`) as HTMLElement).focus();
  });
  $("#use-area").addEventListener("click", () => {
    const st = $("#area-status");
    if (!("geolocation" in navigator)) { st.textContent = t("pick.noGeo"); return; }
    st.textContent = t("pick.asking");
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
          ? t("pick.yourArea", { cell })
          : t("pick.outside", { city: cname(pick.city) });
      },
      () => { st.textContent = t("pick.denied"); },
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
  let liveLine = t("submit.proto");
  if (live.config) {
    const btn = $("#submit-mood") as HTMLButtonElement;
    const note = $("#live-note");
    btn.disabled = true;
    note.textContent = t("submit.sending");
    const token = await live.turnstile?.getToken();
    if (!token) { note.textContent = t("submit.botNotDone"); btn.disabled = false; return; }
    const res = await postMood({ ...payload, turnstile_token: token });
    live.turnstile?.reset();
    if (res.kind === "rate_limited") {
      note.textContent = res.nextAllowedAt ? t("submit.rateAt", { t: timeOf(res.nextAllowedAt) }) : t("submit.rate");
      return;
    }
    if (res.kind === "error") { note.textContent = t("submit.error", { e: res.error }); btn.disabled = false; return; }
    note.textContent = "";
    live.cooldownUntil = res.nextAllowedAt;
    liveLine = t("submit.counted", { t: timeOf(res.nextAllowedAt) }) + (snaps[c.id]?.status === "unlocked" ? "" : " " + t("submit.previewNote", { city: cname(c.id) }));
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
    ? snapReasons.slice(0, 2).map((r) => reasonName(REASON_IDS.indexOf(r.reason as (typeof REASON_IDS)[number])))
    : topReasons(c, pick.mood, state.k, 2).map((r) => reasonName(r.reason));
  const m = MOODS[pick.mood];
  $("#reveal").innerHTML = `
    <p class="eyebrow">${t("reveal.thanks")}</p>
    <p class="reveal-big">${t("reveal.same", { p: same, city: cname(c.id), mood: `${mlow(pick.mood)} ${m.emoji}` })}</p>
    <p>${t("reveal.today", { city: cname(c.id), ti: ti ?? "–", ui: ui ?? "–", day: weekday(d) })}${reasons.length ? " " + t("reveal.reasons", { mood: mlow(pick.mood), list: reasons.join(`</strong> ${t("and")} <strong>`) }) : ""}</p>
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
  const input = { city: cname(c.id), window: windowLabel(), summary: s, usualIndex: tvuIndex(c).ui ?? happinessIndex(s.mean), cells: state.published, colorOf, lang: getLang(), live: !!liveSnap() };
  const canvas = $("#card") as HTMLCanvasElement;
  await drawCard(canvas, format, input);
  ($("#card-alt") as HTMLTextAreaElement).value = cardAltText(input);
  canvas.setAttribute("aria-label", cardAltText(input));
  const a = $("#download-card") as HTMLAnchorElement;
  a.href = canvas.toDataURL("image/png");
  a.download = `mood-mapping-${c.id}-${format}.png`;
  // Links unfurl with the server-rendered card (/card/{city}.png), which only ever uses the published snapshot.
  ($("#share-link") as HTMLInputElement).value = shareUrl(location.origin, c.id, getLang());
  $("#copy-link").textContent = t("share.copyLink");
  ($("#embed-code") as HTMLTextAreaElement).value =
    `<iframe src="${embedUrl(location.origin, c.id, getLang())}" title="${t("embed.title", { city: cname(c.id) })} – Mood Mapping" width="100%" height="330" style="border:0;max-width:640px" loading="lazy" referrerpolicy="no-referrer"></iframe>`;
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
  $("#copy-link").addEventListener("click", async () => {
    const input = $("#share-link") as HTMLInputElement;
    try { await navigator.clipboard.writeText(input.value); $("#copy-link").textContent = t("alt.copied"); } catch { input.select(); }
  });
  $("#copy-alt").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(($("#card-alt") as HTMLTextAreaElement).value); $("#copy-alt").textContent = t("alt.copied"); } catch { ($("#card-alt") as HTMLTextAreaElement).select(); }
  });
}

// ---------- language ----------
/** Static text in index.html carries data-i18n keys; this fills them in the current language. */
function applyStatic() {
  const l = getLang();
  document.documentElement.lang = l;
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => (el.textContent = t(el.dataset.i18n as never)));
  document.querySelectorAll<HTMLElement>("[data-i18n-aria]").forEach((el) => el.setAttribute("aria-label", t(el.dataset.i18nAria as never)));
  document.querySelectorAll<HTMLElement>("[data-i18n-content]").forEach((el) => el.setAttribute("content", t(el.dataset.i18nContent as never)));
  document.querySelectorAll<HTMLElement>("[data-i18n-city]").forEach((el) => (el.textContent = cname(el.dataset.i18nCity!)));
  $("#lang-switch").setAttribute("lang", l === "en" ? "de" : "en");
  document.title = t("meta.title");
}
/** Manual switch: no storage, only the URL changes (?lang=de), so a shared link keeps the language. */
function switchLang(l: Lang) {
  setLang(l);
  const u = new URL(location.href);
  u.searchParams.set("lang", l);
  history.replaceState(null, "", u);
  applyStatic();
  document.querySelectorAll<HTMLButtonElement>("#days button").forEach((b, i) => (b.textContent = weekday(i)));
  renderAll(false);
  renderPicker();
  if (($("#share") as HTMLDialogElement).open) void renderCard();
  mapMod?.setMapLanguage(map, l);
  $("#lang-switch").focus();
}

// ---------- boot ----------
async function boot() {
  if (live.enabled) {
    live.config = await loadConfig();
    $(".tag").dataset.i18n = live.config ? "tag.live" : "tag.unavailable";
    $(".tag").textContent = t(live.config ? "tag.live" : "tag.unavailable");
    document.body.dataset.live = live.config ? "on" : "unavailable";
  }
  applyStatic();
  $("#lang-switch").addEventListener("click", () => switchLang(getLang() === "en" ? "de" : "en"));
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
    $("#map").innerHTML = `<p class="map-fallback">${t("map.fail")}</p>`;
    return;
  }
  const start = state.place === "world" ? { center: [12, 38] as [number, number], zoom: 1.7 } : { center: cities[state.place].center, zoom: cities[state.place].zoom };
  popup = new mapMod.Popup({ closeButton: true, maxWidth: "280px" });
  const m = await mapMod.createMap($("#map"), start.center, start.zoom, reducedMotion, getLang());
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

// Moods, places and reasons exactly as in the product concept (canvas "Mood Mapping: product concept").
export interface Mood {
  id: string;
  name: string;
  emoji: string;
  color: string;
  valence: number; // pleasantness -2..2
  energy: number; // -2..2
  note: string;
}

export const MOODS: Mood[] = [
  { id: "joyful", name: "Joyful", emoji: "😄", color: "#F2B705", valence: 2, energy: 1, note: "Peak good" },
  { id: "energised", name: "Energised", emoji: "⚡", color: "#F28C28", valence: 1, energy: 2, note: "Buzzing, motivated" },
  { id: "content", name: "Content", emoji: "🙂", color: "#8DBE6A", valence: 1, energy: 0, note: "Quietly fine, good" },
  { id: "connected", name: "Connected", emoji: "🥰", color: "#D96C9B", valence: 2, energy: 0, note: "Close to people" },
  { id: "calm", name: "Calm", emoji: "😌", color: "#4FB3BF", valence: 1, energy: -2, note: "Relaxed, at ease" },
  { id: "okay", name: "Okay", emoji: "😐", color: "#A8A8A8", valence: 0, energy: 0, note: "The neutral anchor" },
  { id: "tired", name: "Tired", emoji: "😴", color: "#7C83C9", valence: -1, energy: -2, note: "Low battery" },
  { id: "annoyed", name: "Annoyed", emoji: "😒", color: "#A34A2A", valence: -1, energy: 1, note: "Irritated, fed up" },
  { id: "stressed", name: "Stressed", emoji: "😣", color: "#C8453C", valence: -2, energy: 2, note: "Under pressure" },
  { id: "low", name: "Low", emoji: "😔", color: "#3E5C9A", valence: -2, energy: -1, note: "Down, flat" },
];
export const M = MOODS.length;

export const PLACE_TYPES = [
  "Home",
  "Work or study",
  "Park or outdoors",
  "Café or restaurant",
  "Transit",
  "Shop",
  "Sport",
  "Culture or event",
  "With friends or family",
  "Other",
] as const;
export const P = PLACE_TYPES.length;

/** Stable API ids for place types (same order as PLACE_TYPES). */
export const PLACE_IDS = ["home", "work", "park", "cafe", "transit", "shop", "sport", "culture", "friends", "other"] as const;

export const PLACE_ICONS = ["🏠", "💼", "🌳", "☕", "🚆", "🛍️", "🏃", "🎭", "👥", "•"];

export const REASONS = [
  "Weather",
  "Friends",
  "Family",
  "Work",
  "Food",
  "Music",
  "Nature",
  "Traffic or transit",
  "Sleep",
  "News",
  "Money",
] as const;
export const R = REASONS.length;
/** Stable API ids for reasons (same order as REASONS). No Health or Medication tag, by design. */
export const REASON_IDS = ["weather", "friends", "family", "work", "food", "music", "nature", "transit", "sleep", "news", "money"] as const;

/** Cities that accept submissions. A cell must lie within radiusKm of the centre. */
export interface City { id: string; name: string; country: string; tz: string; lat: number; lng: number; radiusKm: number }
export const CITIES: City[] = [
  { id: "munich", name: "Munich", country: "DE", tz: "Europe/Berlin", lat: 48.139, lng: 11.575, radiusKm: 16 },
  { id: "starnberg", name: "Starnberg", country: "DE", tz: "Europe/Berlin", lat: 47.999, lng: 11.338, radiusKm: 8 },
];

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Default k-anonymity threshold (configurable, concept: start at 10). */
export const DEFAULT_K = 10;
/**
 * Prior weight m for small-number shrinkage (concept formula (1)).
 * The concept starts at m = 10; with realistic noise a 13-share hex still beat a 400-share park,
 * so the prototype uses 50. Proposal to Alek: tune with real data, or rank by a lower confidence bound.
 */
export const PRIOR_M = 50;
/** Finest public resolution. */
export const RES = 8;

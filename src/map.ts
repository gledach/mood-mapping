import { Map as MLMap, addProtocol, setWorkerUrl, NavigationControl, AttributionControl, Popup, type StyleSpecification, type LayerSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";
import { layers, namedFlavor } from "@protomaps/basemaps";
import { cellToBoundary } from "h3-js";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

setWorkerUrl(workerUrl);

let protocolAdded = false;

/** Basemap = two self-hosted PMTiles extracts (world z0-4, Munich/Starnberg z0-13). No third-party requests. */
export function buildStyle(origin: string, lang: "en" | "de" = "en"): StyleSpecification {
  const flavor = {
    ...namedFlavor("light"),
    background: "#ece6da",
    earth: "#f3eee4",
    water: "#c9dbe0",
    park_a: "#dfe8d2",
    park_b: "#d6e3c6",
    wood_a: "#dbe5cf",
    wood_b: "#d2e0c3",
    buildings: "#e6dfd2",
    landcover: { grassland: "#e3e7d3", barren: "#efe8da", urban_area: "#ebe4d6", farmland: "#ebe8d6", glacier: "#f7f6f2", scrub: "#e3e6d2", forest: "#dbe3cc" },
  };
  const prefix = (src: string, p: string, extra: Partial<LayerSpecification>) =>
    layers(src, flavor, { lang })
      .filter((l) => !(src === "region" && l.type === "background"))
      .map((l) => ({ ...l, id: p + l.id, ...extra }) as LayerSpecification);
  return {
    version: 8,
    glyphs: origin + "/basemap/fonts/{fontstack}/{range}.pbf",
    sprite: origin + "/basemap/sprites/v4/light",
    sources: {
      world: { type: "vector", url: "pmtiles://" + origin + "/tiles/world.pmtiles", attribution: '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>' },
      region: { type: "vector", url: "pmtiles://" + origin + "/tiles/region.pmtiles" },
    },
    layers: [...prefix("world", "w-", { maxzoom: 7 }), ...prefix("region", "r-", { minzoom: 7 })],
  };
}

function hatchImage(stroke: [number, number, number, number], bg: [number, number, number, number]) {
  const size = 12;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const on = (x + y) % 6 < 2;
      const c = on ? stroke : bg;
      data.set(c, (y * size + x) * 4);
    }
  return { width: size, height: size, data };
}

export interface HexFeatureProps {
  id: string;
  level: string;
  color: string;
  label: string;
}

export function hexFeature(id: string, props: Record<string, unknown>) {
  return {
    type: "Feature" as const,
    id: parseInt(id.slice(-8), 16),
    properties: { id, ...props },
    geometry: { type: "Polygon" as const, coordinates: [cellToBoundary(id, true)] },
  };
}

/** Switch basemap labels (e.g. München / Munich) without rebuilding the style, so the hex layers stay. */
export function setMapLanguage(map: MLMap | undefined, lang: "en" | "de") {
  if (!map) return;
  const style = buildStyle(location.origin, lang);
  for (const l of style.layers) {
    if (l.type !== "symbol" || !map.getLayer(l.id)) continue;
    const tf = (l.layout as Record<string, unknown> | undefined)?.["text-field"];
    if (tf !== undefined) map.setLayoutProperty(l.id, "text-field", tf as never);
  }
}

export function createMap(container: HTMLElement, center: [number, number], zoom: number, reducedMotion: boolean, lang: "en" | "de" = "en"): Promise<MLMap> {
  if (!protocolAdded) {
    const protocol = new Protocol();
    addProtocol("pmtiles", protocol.tile);
    protocolAdded = true;
  }
  const map = new MLMap({
    container,
    style: buildStyle(location.origin, lang),
    center,
    zoom,
    minZoom: 1,
    maxZoom: 15.5,
    attributionControl: false,
    canvasContextAttributes: { preserveDrawingBuffer: true },
    fadeDuration: reducedMotion ? 0 : 300,
  });
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new AttributionControl({ compact: matchMedia("(max-width: 700px)").matches }), "bottom-right");
  return new Promise((resolve) => {
    map.on("load", () => {
      map.addImage("hatch", hatchImage([31, 61, 59, 150], [0, 0, 0, 0]));
      map.addImage("hatch-grey", hatchImage([90, 90, 90, 120], [230, 227, 220, 140]));
      map.addSource("hex", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addSource("you", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addSource("world-cities", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      const before = map.getStyle().layers.find((l) => l.id.startsWith("r-") && l.type === "symbol")?.id;
      map.addLayer(
        {
          id: "hex-fill",
          type: "fill",
          source: "hex",
          paint: {
            "fill-color": ["get", "color"],
            "fill-opacity": ["match", ["get", "level"], "cell", 0.78, "r7", 0.5, "r6", 0.4, 0],
          },
        },
        before,
      );
      map.addLayer({ id: "hex-hatch", type: "fill", source: "hex", filter: ["in", ["get", "level"], ["literal", ["r7", "r6"]]], paint: { "fill-pattern": "hatch" } }, before);
      map.addLayer({ id: "hex-empty", type: "fill", source: "hex", filter: ["==", ["get", "level"], "hidden"], paint: { "fill-pattern": "hatch-grey", "fill-opacity": 0.8 } }, before);
      map.addLayer(
        {
          id: "hex-line",
          type: "line",
          source: "hex",
          paint: {
            "line-color": ["case", ["boolean", ["feature-state", "focus"], false], "#1f1d1a", "#ffffff"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, ["case", ["boolean", ["feature-state", "focus"], false], 3, 0.3], 14, ["case", ["boolean", ["feature-state", "focus"], false], 3.5, 1.2]],
            "line-opacity": 0.85,
          },
        },
        before,
      );
      map.addLayer({ id: "you-line", type: "line", source: "you", paint: { "line-color": "#b4530f", "line-width": 3.5, "line-dasharray": [2, 1] } });
      map.addLayer({
        id: "world-dots",
        type: "circle",
        source: "world-cities",
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": ["interpolate", ["linear"], ["get", "n"], 200, 7, 5000, 22],
          "circle-stroke-color": "#1f3d3b",
          "circle-stroke-width": 1.5,
          "circle-opacity": 0.92,
        },
      });
      map.addLayer({
        id: "world-labels",
        type: "symbol",
        source: "world-cities",
        layout: { "text-field": ["get", "label"], "text-font": ["Noto Sans Medium"], "text-size": 12, "text-offset": [0, 1.6], "text-anchor": "top", "text-allow-overlap": false },
        paint: { "text-color": "#1f1d1a", "text-halo-color": "#fffdf8", "text-halo-width": 1.6 },
      });
      resolve(map);
    });
  });
}

export { Popup };

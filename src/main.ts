// Entry: fonts + styles + a tiny loader. The app chunk follows, and MapLibre + basemap load only after first render.
import "@fontsource/fraunces/400.css";
import "@fontsource/fraunces/600.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "./style.css";
import { autoEnableIfInstalled } from "./offline";

autoEnableIfInstalled();
import("./app")
  .then((m) => m.start())
  .catch(() => {
    const el = document.getElementById("view-map");
    if (el) el.innerHTML = `<p class="empty">${(navigator.language || "").startsWith("de") ? "Die App konnte nicht laden. Prüfe die Verbindung und lade neu." : "Couldn't load the app. Check your connection and reload."}</p>`;
  });

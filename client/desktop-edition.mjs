// Main process, resident service and bundled CLI share the same signed package metadata.
import { createRequire } from "node:module";

export function desktopEdition(id) {
  return id === "bate"
    ? { bate: true, name: "Baton(Bate)", bundleId: "com.baton.desktop.bate", configDir: ".baton-bate", cli: "baton-bate", port: 9584 }
    : { bate: false, name: "Baton", bundleId: "com.baton.desktop", configDir: ".baton", cli: "baton", port: 9582 };
}

export const edition = Object.freeze(desktopEdition(createRequire(import.meta.url)("../package.json").batonEdition));

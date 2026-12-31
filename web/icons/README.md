# Application icons

`application.png` is the unmodified 1254×1254 owner-supplied master (SHA-256 `1f6d6b6d0f13a1ac43b725b6179c2ec1b16bcf96153b922f9d8f0e22dfeaf9a8`). Copy a replacement master verbatim only when the owner explicitly supplies a new icon; the generator never rewrites or redraws it.

Generate all committed presentation assets on macOS:

```sh
node scripts/build-app-icon.cjs
```

- `application-ui.png`: 1024px clean rounded tile for the sidebar. Uses the supplied white B tile, removing only the outer presentation margin (source rectangle 132,132,984,984); the master remains unchanged and no CSS frame is added.
- `application-dock.png`: the same tile at 824px, centred in a transparent 1024px canvas (100px inset on each edge), used by the running Dock and BrowserWindow.
- `apps/electron/application.icns`: native sizes generated from that inset Dock asset, so Finder/installation and the running app have the same visual scale.
- `trayTemplate.png` / `trayTemplate@2x.png`: 18/36px black-and-alpha B silhouettes derived from the blue source pixels without the coloured tile. Electron loads them as a native template. macOS renders white on dark menu bars and dark on light menu bars, including selected/disabled appearances. Do not force white or use the full tile as an alpha mask.

The existing optional build script uses the macOS Swift/AppKit/CoreGraphics/ImageIO tools and sips/iconutil, with a private temporary directory; no browser, network, package dependency or operator configuration is involved. Commit regenerated assets together. The menu-bar silhouette is extracted from the supplied B/play mark, then scaled for 18pt; the coloured mark remains the supplied master.

The `vscode/` subset has its own source and license.

Validation: `BATON_BRAND_ICONS_ONLY=1 node scripts/test-brand-presentation.mjs` runs isolated icon checks; add `BATON_BRAND_APP=/absolute/path/Baton.app` to target a bundle. Source and packaged Electron icon checks cover both application themes at 1320px and 760px, transparent corners, opaque tile edge pixels, absence of CSS frames, a square sidebar image, native template recognition with 1x/2x representations, and exact Dock alpha bounds `(100,100)–(924,924)`. No CLI/API or task execution protocol changes. System menu-bar colours are owned by macOS, not by renderer theme settings.

## Runtime provider marks

The settings list and dialog share local `runtime-*.svg` files. Claude Code, DeepSeek Harness, Cursor, Gemini CLI, Qwen Code, Kimi Code, Pi and OpenCode use the anthropic, deepseek, cursor, googlegemini, qwen, kimi, pi and opencode paths from [Simple Icons](https://github.com/simple-icons/simple-icons/tree/develop/icons) with fills adapted to the design. Codex uses the foreground path of the [OpenAI favicon](https://openai.com/favicon.svg), cropped to the mark. Brand names and marks belong to their respective owners.

Antigravity, Grok, Meta (Muse Code), TRAE and Qoder use recolored SVG marks from [Lobe Icons](https://github.com/lobehub/lobe-icons/tree/master/packages/static-svg/icons).

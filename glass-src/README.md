# glass-src: the liquid glass of Onboard

`web/glass.js` and `web/glass.css` are built from here by `tools/build_glass.sh`. Nothing is fetched at run time.

- `vendor/liquid-glass/`: the Liquid Glass UI kit, `src/components/liquid-glass/` of
  https://github.com/bilalgursen/liquid-glass at commit `UPSTREAM` (ce60ac1563d41a28db965233eeb793e6608b7774,
  12 Dec 2026), copied byte for byte (MIT, `LICENSE`). `VENDOR.sha256` holds its checksums and the build refuses an
  edited copy. Never edit these files: the kit customises through props, classes and `--glass-tint` only.
- `bridge.tsx`: the only code of ours. One React root renders every glass as a portal into the app's own elements:
  the kit's `GlassLayer` (its documented building block for "your own markup") into every `[data-lg="<kind>"]`
  host, the kit's `Switch` into `[data-lg-switch]` slots in Settings, and `GlassDialog` (alert, `createConfirm`)
  for `GLASS.confirm()`. Kinds and their props: `KINDS` in the file.
- `glass.css`: Tailwind v4 for the kit's own classes only (theme tokens + utilities, no preflight).
- Dependencies (exact, `package-lock.json`): React 19.2.8 (MIT), `@ui-sdk/core` and `@ui-sdk/react`
  0.1.0-beta.13 (Apache-2.0, the versions the kit's package.json names), Tailwind 4.3.3, esbuild 0.25.12.
  `node_modules/` is not committed: `npm ci` here once (the build script does it), then `tools/build_glass.sh`.

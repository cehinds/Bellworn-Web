# Project Ashened Tower · Unity Web

[Choose a build](https://cehinds.github.io/Bellworn-Web/) · [dev](https://cehinds.github.io/Bellworn-Web/dev/) · [test](https://cehinds.github.io/Bellworn-Web/test/) · [release](https://cehinds.github.io/Bellworn-Web/release/) · [main](https://cehinds.github.io/Bellworn-Web/main/)

Use **Dev** for the latest preview, **Test** for the reviewed candidate, **Release** for the stable game and **Main** for milestones. The launcher keeps each channel on its usual path so browser saves remain in the same location. Never overwrite an unavailable save to try to recover it.

Dev and Test playtest links include the full content ID. Two previews can share a four-part version and lifetime number. Their downloads have separate tags containing the first ten characters of that ID.

Each channel lists builds in `builds.json` and selects the current one in `version.json`. The loader reads the channel first and can use the original site for the same ID. A download-only entry never launches a different player.

For packed Web players, the publisher checks that the Unity archive expands to the same bytes before and after repacking. The browser verifies every fragment's size and SHA-256, tries shared objects first when marked, then uses that channel's local copy. For older Dev players, an optional `transport.archiveCommit` pins the data fallback to the same public Bellworn-Dev repository at its original full commit. The browser checks the same sizes and hashes. The loader and executable files stay on Pages. A missing or invalid fragment stops startup before Unity sees incomplete data. Test with `node tools/check-picker.mjs`, `node tools/check-stream.cjs` and `node tools/check-packed.cjs` using local Chromium and Playwright Core.

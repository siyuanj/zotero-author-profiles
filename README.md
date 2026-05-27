# Zotero Author Profiles

Standalone Zotero plugin for showing and generating Chinese corresponding-author profiles in the Zotero item info pane.

The plugin no longer patches AIdea's installed XPI. It runs as its own bootstrapped Zotero extension and reads the existing AIdea GMN-compatible preferences at runtime for API base URL, key, and model.

## Install

1. Download the latest XPI from the GitHub Releases page.
2. In Zotero, open `Tools -> Add-ons`.
3. Click the gear menu and choose `Install Add-on From File...`.
4. Select the downloaded `.xpi`.
5. Restart Zotero.

For local development, build the XPI with:

```powershell
powershell -ExecutionPolicy Bypass -File tools\package-standalone.ps1
```

The local package is written to `zotero-author-profiles@local.xpi`. Directly copying unknown XPI files into the Zotero profile `extensions` directory is not reliable in Zotero 9 and may be removed by Zotero on startup.

The build script also writes a release asset under `build\release\`, named to match the `update.json` `update_link`.

## Current Approach

- Registers a native Zotero info row labeled "Corresponding Author" / "通讯作者介绍" after the creator fields.
- Identifies corresponding-author candidates in this order:
  1. PMC/JATS XML explicit correspondence metadata, including `contrib corresp="yes"` and `author-notes/corresp`.
  2. Zotero indexed attachment/PDF text containing correspondence, corresponding-author, or email evidence.
  3. OpenAlex `is_corresponding`, while ignoring the common false case where only the first author is marked.
  4. Last-author or final-authors heuristic for life-science papers.
- Enriches matched authors with OpenAlex and Semantic Scholar data, and can optionally use a local `scholarly` helper for Google Scholar metrics.
- Calls the GMN-compatible API configured in AIdea with streaming enabled, then caches the generated result as a child note tagged `通讯作者介绍`.

## Verification

After JavaScript changes:

- Run `node --check content\author-profiles.js`.
- Run `node --check bootstrap.js`.
- Build with `powershell -ExecutionPolicy Bypass -File tools\package-standalone.ps1`.
- Install the resulting XPI through Zotero's Add-ons UI and restart Zotero.
- Check debug output for `AuthorProfiles: info row registered` and `AuthorProfiles: initialized`.

## Release Notes

- `manifest.json` must include `applications.zotero.update_url`; Zotero 9 rejects ordinary extensions without it during installation.
- `update.json` points Zotero to the GitHub Release asset for the current version.
- The tested target is Zotero 9.x (`strict_max_version: 9.*`).

## Optional Google Scholar Helper

Google Scholar scraping can trigger CAPTCHA or temporary IP blocks, so it is disabled by default.

1. Install the dependency only if needed: `pip install scholarly`
2. Start the helper: `python tools\scholarly-helper\server.py --host 127.0.0.1 --port 8765`
3. Enable it in Zotero's JavaScript console:
   `Zotero.Prefs.set("extensions.zotero.aidea.authorProfilesScholarlyURL", "http://127.0.0.1:8765", true)`

Generated content is cached in Zotero as a child note, so the side pane can display prior results without calling the API again.

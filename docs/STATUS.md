# Status

## Current State

- The project is now a standalone Zotero bootstrapped extension, not an AIdea XPI patch.
- The plugin registers a native Zotero item-info row for corresponding-author profiles.
- AIdea is only used as an optional source of existing GMN-compatible API preferences at runtime.
- The source of truth for author-profile behavior is `content/author-profiles.js`.

## Packaging

- Build command:
  `powershell -ExecutionPolicy Bypass -File tools\package-standalone.ps1`
- Local install package:
  `zotero-author-profiles@local.xpi`
- Public plugin id:
  `zotero-author-profiles@siyuanj`
- Update manifest:
  `update.json`

## Recent Changes

- Added the required `applications.zotero.update_url` to `manifest.json`.
- Changed the plugin id from the local temporary id to `zotero-author-profiles@siyuanj`.
- Added `update.json` for GitHub Release based updates.
- Added `.gitignore` to keep local XPI files, build output, Zotero profile files, debug logs, database snapshots, backups, and helper caches out of git.
- Added an MIT `LICENSE`.
- Updated the local debug script to use the stable public plugin id.
- Updated the packaging script to create both a local install XPI and a versioned GitHub Release asset under `build\release\`.

## Findings

- Zotero 9 validates ordinary plugin manifests with Zotero-specific requirements. In this project, the missing `applications.zotero.update_url` caused the Add-ons UI to show a generic compatibility/install failure.
- Zotero's official developer documentation says `applications.zotero` must be present in `manifest.json`; the official Make It Red sample and AIdea both include an update URL.
- Directly copying unknown XPI files into a Zotero profile's `extensions` directory is unreliable in Zotero 9. Use the Add-ons UI for install and upgrade testing.

## Verification

Passed:

- `node --check content/author-profiles.js`
- `node --check bootstrap.js`
- `node --check run-selected-author-profiles.js`
- `powershell -ExecutionPolicy Bypass -File tools\package-standalone.ps1`
- Isolated Zotero 9.0.4 profile startup accepted the XPI as active and not app-disabled.
- Isolated Zotero 9.0.4 debug startup logged `AuthorProfiles: info row registered` and `AuthorProfiles: initialized`.

Still needed:

- In the user's main Zotero profile, install the release XPI through the Add-ons UI and select a real item to confirm the `通讯作者介绍` info row displays cached or generated output.
- Future releases should bump `manifest.json`, rebuild, update `update.json`, tag, and upload the versioned XPI.

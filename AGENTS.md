# Repository Workflow

This directory holds the standalone Zotero Author Profiles plugin.

## Read First

Before substantial changes, read:

1. `AGENTS.md`
2. `README.md`
3. `docs/STATUS.md`

## Working Rules

- Treat `content/author-profiles.js` as the source of truth for author-profile logic.
- Treat `bootstrap.js` and `manifest.json` as the standalone Zotero extension entry files.
- Do not patch the installed AIdea XPI for normal development. AIdea is now only a source of optional GMN-compatible preferences.
- Do not expose or print the user's AIdea/GMN API key. The code reads preferences at runtime.
- After changing JavaScript, run:
  - `node --check content/author-profiles.js`
  - `node --check bootstrap.js`
- Build the standalone XPI with:
  - `powershell -ExecutionPolicy Bypass -File tools\package-standalone.ps1`
- Install/upgrade through Zotero's UI: `Tools -> Add-ons -> gear -> Install Add-on From File...`.
- Direct copying into Zotero's profile `extensions` directory is unreliable in Zotero 9 and should not be the primary install path.

## Documentation

After non-trivial changes, update `docs/STATUS.md`. Update `README.md` only when stable setup or architecture changes.

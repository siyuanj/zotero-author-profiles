/**
 * Standalone Zotero Author Profiles bootstrap.
 *
 * The author-profile logic still reads AIdea preferences for GMN settings,
 * but this extension no longer patches or depends on AIdea's XPI package.
 */

var chromeHandle;

function install(data, reason) {}

async function startup({ id, version, resourceURI, rootURI }, reason) {
  await Zotero.initializationPromise;

  if (!rootURI && resourceURI) {
    rootURI = resourceURI.spec;
  }

  const aomStartup = Components.classes[
    "@mozilla.org/addons/addon-manager-startup;1"
  ].getService(Components.interfaces.amIAddonManagerStartup);
  const manifestURI = Services.io.newURI(rootURI + "manifest.json");
  chromeHandle = aomStartup.registerChrome(manifestURI, [
    ["content", "zotero-author-profiles", rootURI + "content/"],
    ["locale", "zotero-author-profiles", "en-US", rootURI + "locale/en-US/"],
    ["locale", "zotero-author-profiles", "zh-CN", rootURI + "locale/zh-CN/"],
    ["locale", "zotero-author-profiles", "zh-TW", rootURI + "locale/zh-TW/"],
  ]);

  try {
    Services.scriptloader.loadSubScript(
      rootURI + "content/author-profiles.js",
      { Zotero, Services, ChromeUtils },
    );
    await Zotero.AuthorProfiles.init({ id, version, rootURI });
  }
  catch (err) {
    Zotero.logError(err);
    Zotero.debug(`AuthorProfiles: failed to initialize: ${err && err.message ? err.message : err}`);
  }
}

async function onMainWindowLoad({ window }, reason) {
  await Zotero.AuthorProfiles?.onMainWindowLoad?.(window);
}

async function onMainWindowUnload({ window }, reason) {
  await Zotero.AuthorProfiles?.onMainWindowUnload?.(window);
}

async function shutdown({ id, version, resourceURI, rootURI }, reason) {
  if (reason === APP_SHUTDOWN) {
    return;
  }

  if (Zotero.AuthorProfiles) {
    Zotero.AuthorProfiles.shutdown();
    delete Zotero.AuthorProfiles;
  }

  if (chromeHandle) {
    chromeHandle.destruct();
    chromeHandle = null;
  }
}

function uninstall(data, reason) {}

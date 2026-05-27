return (async () => {
  Services.scriptloader.loadSubScript("file:///D:/zotero_setting/ZoteroAuthorProfiles/content/author-profiles.js");
  const pane = Zotero.getActiveZoteroPane();
  const item = (pane.getSelectedItems() || []).find((x) => x && x.isRegularItem && x.isRegularItem());
  if (!item) {
    return "请先选中一篇文献。";
  }
  await Zotero.AuthorProfiles.init({
    id: "zotero-author-profiles@siyuanj",
    rootURI: "file:///D:/zotero_setting/ZoteroAuthorProfiles/"
  });
  await Zotero.AuthorProfiles.generateForItem(item);
  return "通讯作者介绍已生成。";
})();

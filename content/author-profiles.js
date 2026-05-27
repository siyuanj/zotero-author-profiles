if (typeof Services === "undefined") {
  var { Services } = ChromeUtils.import("resource://gre/modules/Services.jsm");
}

Zotero.AuthorProfiles = {
  id: null,
  rootURI: null,
  paneID: null,
  infoRowID: null,
  menuID: null,
  cacheTag: "通讯作者介绍",
  cacheMarker: "zotero-author-profile-cache-v7",
  demoMode: false,
  running: new Map(),
  rowCache: new Map(),
  rowStatus: new Map(),
  sideNavObservers: new Map(),
  sideNavStyleID: "zotero-author-profiles-sidenav-style",
  sideNavDebugLogged: false,

  async init({ id, rootURI }) {
    this.id = id;
    this.rootURI = rootURI;
    this.paneID = null;
    this.infoRowID = `${id}-corresponding-author-profile-row`;

    this.injectLocalization();
    this.registerInfoRow();
    this.registerItemMenu();
    Zotero.debug("AuthorProfiles: initialized");
  },

  shutdown() {
    if (this.paneID && Zotero.ItemPaneManager) {
      Zotero.ItemPaneManager.unregisterSection(this.paneID);
    }
    if (this.infoRowID && Zotero.ItemPaneManager) {
      Zotero.ItemPaneManager.unregisterInfoRow(this.infoRowID);
    }
    if (this.menuID && Zotero.MenuManager) {
      Zotero.MenuManager.unregisterMenu(this.menuID);
    }
    for (const { observer, doc } of this.sideNavObservers.values()) {
      observer.disconnect();
      doc.getElementById(this.sideNavStyleID)?.remove();
    }
    this.sideNavObservers.clear();
    this.running.clear();
    this.rowCache.clear();
    this.rowStatus.clear();
  },

  get authorIconURI() {
    return "chrome://zotero-author-profiles/content/icons/author-profile.svg";
  },

  get headerIconURI() {
    return "chrome://zotero-author-profiles/content/icons/author-profile-header.svg";
  },

  injectLocalization() {
    for (const win of Zotero.getMainWindows ? Zotero.getMainWindows() : [Zotero.getMainWindow()]) {
      try {
        win.MozXULElement.insertFTLIfNeeded("zotero-author-profiles.ftl");
      }
      catch (err) {
        Zotero.debug(`AuthorProfiles: failed to insert FTL: ${err.message || err}`);
      }
    }
  },

  registerItemPaneSection() {
    if (!Zotero.ItemPaneManager || !Zotero.ItemPaneManager.registerSection) {
      Zotero.warn("AuthorProfiles: Zotero.ItemPaneManager is unavailable");
      return;
    }

    const icon = this.authorIconURI;
    const registered = Zotero.ItemPaneManager.registerSection({
      paneID: "corresponding-author-profile",
      pluginID: this.id,
      header: {
        l10nID: "zotero-author-profiles-section-title",
        icon: this.headerIconURI
      },
      sidenav: {
        l10nID: "zotero-author-profiles-sidenav-tooltip",
        icon,
        orderable: true
      },
      bodyXHTML: '<html:div xmlns:html="http://www.w3.org/1999/xhtml" style="white-space:pre-wrap;padding:8px 12px;line-height:1.5;min-height:80px;">正在加载通讯作者介绍...</html:div>',
      onItemChange: (props) => {
        const enabled = Boolean(props.item && props.item.isRegularItem && props.item.isRegularItem() && !props.item.isFeedItem);
        props.setEnabled(enabled);
        props.setSectionSummary(enabled ? "可生成" : "");
      },
      onInit: (props) => {
        this.ensureSectionOpen(props.body);
        this.scheduleSideNavPatch();
        Zotero.debug("AuthorProfiles: item pane section initialized");
      },
      onToggle: (props) => {
        Zotero.debug(`AuthorProfiles: section toggled, item=${props.item && props.item.id ? props.item.id : "none"}`);
      },
      onRender: (props) => this.renderSkeleton(props),
      onAsyncRender: async (props) => this.renderCachedProfile(props)
    });

    if (registered) {
      this.paneID = registered;
      Zotero.debug(`AuthorProfiles: item pane section registered as ${registered}`);
    }
  },

  registerInfoRow() {
    if (!Zotero.ItemPaneManager || !Zotero.ItemPaneManager.registerInfoRow) {
      Zotero.warn("AuthorProfiles: Zotero.ItemPaneManager.registerInfoRow is unavailable");
      return;
    }

    const registered = Zotero.ItemPaneManager.registerInfoRow({
      rowID: "corresponding-author-profile-row",
      pluginID: this.id,
      label: {
        l10nID: "zotero-author-profiles-info-row-label"
      },
      position: "afterCreators",
      multiline: true,
      nowrap: false,
      editable: false,
      onGetData: ({ item }) => this.getInfoRowText(item),
      onItemChange: ({ item, setEnabled, setEditable }) => {
        const enabled = Boolean(item && item.isRegularItem && item.isRegularItem() && !item.isFeedItem);
        setEnabled(enabled);
        setEditable(false);
      }
    });

    if (registered) {
      this.infoRowID = registered;
      Zotero.debug(`AuthorProfiles: info row registered as ${registered}`);
    }
  },

  getInfoRowText(item) {
    if (!item || !item.isRegularItem || !item.isRegularItem()) return "";
    if (this.demoMode) {
      return this.buildDemoProfile(item).infoRow;
    }
    const cached = this.rowCache.get(item.id);
    if (cached) {
      return this.formatInfoRowProfile(cached);
    }

    const status = this.rowStatus.get(item.id);
    if (status && status.state === "loading") {
      return status.message || "正在生成通讯作者介绍...";
    }
    if (status && status.state === "error") {
      return `生成失败：${status.message || "未知错误"}\n可右键条目选择“生成通讯作者介绍”重试。`;
    }

    if (this.isSelectedItem(item)) {
      this.ensureInfoRowProfile(item);
      return "正在读取缓存；如无缓存将自动调用 GMN 生成...";
    }
    return "未生成。选中该条目后会自动生成；也可右键条目选择“生成通讯作者介绍”。";
  },

  isSelectedItem(item) {
    if (!item || !item.id) return false;
    for (const win of this.getMainWindows()) {
      const selectedItems = win.ZoteroPane && win.ZoteroPane.getSelectedItems
        ? win.ZoteroPane.getSelectedItems()
        : [];
      if (selectedItems.some((selected) => selected && selected.id === item.id)) {
        return true;
      }
    }
    return false;
  },

  ensureInfoRowProfile(item) {
    if (!item || !item.id || this.running.get(item.id)) return;
    this.running.set(item.id, true);
    this.rowStatus.set(item.id, {
      state: "loading",
      message: "正在读取缓存；如无缓存将调用 OpenAlex / Semantic Scholar / GMN..."
    });
    this.refreshInfoRow();

    this.loadOrGenerateProfile(item)
      .then((cache) => {
        this.rowCache.set(item.id, cache);
        this.rowStatus.set(item.id, { state: "ready" });
        this.refreshInfoRow();
      })
      .catch((err) => {
        Zotero.logError(err);
        this.rowStatus.set(item.id, {
          state: "error",
          message: err && err.message ? err.message : String(err)
        });
        this.refreshInfoRow();
      })
      .finally(() => {
        this.running.delete(item.id);
      });
  },

  async loadOrGenerateProfile(item) {
    const cached = await this.getCachedProfile(item);
    if (cached && cached.markdown) {
      Zotero.debug(`AuthorProfiles: loaded cached info row profile, item=${item.id}`);
      return cached;
    }
    Zotero.debug(`AuthorProfiles: generating info row profile, item=${item.id}`);
    return this.generateForItem(item);
  },

  async regenerateInfoRowProfile(item) {
    if (!item || !item.id || this.running.get(item.id)) return;
    this.running.set(item.id, true);
    this.rowCache.delete(item.id);
    this.rowStatus.set(item.id, {
      state: "loading",
      message: "正在重新生成通讯作者介绍..."
    });
    this.refreshInfoRow();
    try {
      const cache = await this.generateForItem(item);
      this.rowCache.set(item.id, cache);
      this.rowStatus.set(item.id, { state: "ready" });
      this.refreshInfoRow();
      return cache;
    }
    catch (err) {
      Zotero.logError(err);
      this.rowStatus.set(item.id, {
        state: "error",
        message: err && err.message ? err.message : String(err)
      });
      this.refreshInfoRow();
      throw err;
    }
    finally {
      this.running.delete(item.id);
    }
  },

  refreshInfoRow() {
    if (this.infoRowID && Zotero.ItemPaneManager && Zotero.ItemPaneManager.refreshInfoRow) {
      Zotero.ItemPaneManager.refreshInfoRow(this.infoRowID);
    }
  },

  formatInfoRowProfile(cache) {
    {
      const lines = String(cache && cache.markdown || "")
        .split(/\r?\n/)
        .map((line) => this.cleanProfileLine(line))
        .filter(Boolean)
        .filter((line) => !/^识别依据[:：]/.test(line) && !/^可信度/.test(line));
      const visibleLines = lines.slice(0, 6);
      if (cache && cache.authors) {
        visibleLines.unshift(`老师：${cache.authors}`);
      }
      const result = visibleLines.join("\n");
      if (result) return result;
    }
    const lines = String(cache && cache.markdown || "")
      .split(/\r?\n/)
      .map((line) => this.cleanProfileLine(line))
      .filter(Boolean);
    const visibleLines = lines.slice(0, 6);
    if (cache && cache.authors) {
      visibleLines.unshift(`老师：${cache.authors}`);
    }
    return visibleLines.join("\n") || "已生成通讯作者介绍，但没有可显示的文本。";
  },

  cleanProfileLine(line) {
    return String(line || "")
      .replace(/^#{1,6}\s*/, "")
      .replace(/^[-*•]\s*/, "")
      .replace(/\*\*/g, "")
      .replace(/`/g, "")
      .trim();
  },

  registerItemMenu() {
    if (!Zotero.MenuManager || !Zotero.MenuManager.registerMenu) return;
    this.menuID = Zotero.MenuManager.registerMenu({
      menuID: "generate-corresponding-author-profile",
      pluginID: this.id,
      target: "main/library/item",
      menus: [
        {
          menuType: "menuitem",
          l10nID: "zotero-author-profiles-menu-generate",
          icon: this.authorIconURI,
          onShowing: (_event, context) => {
            const items = context.items || [];
            const enabled = items.length === 1 && items[0].isRegularItem && items[0].isRegularItem();
            context.setEnabled(enabled);
            context.setVisible(enabled);
          },
          onCommand: async (_event, context) => {
            const item = context.items && context.items[0];
            if (item) {
              await this.regenerateInfoRowProfile(item);
            }
          }
        }
      ]
    });
  },

  getMainWindows() {
    const windows = Zotero.getMainWindows ? Zotero.getMainWindows() : [Zotero.getMainWindow()];
    return windows.filter(Boolean);
  },

  scheduleSideNavPatch() {
    for (const win of this.getMainWindows()) {
      for (const delay of [0, 250, 750, 1500, 3000, 6000]) {
        win.setTimeout(() => this.injectSideNavIconFix(win), delay);
      }
    }
  },

  injectSideNavIconFix(win) {
    const doc = win.document;
    if (!doc) return;

    let style = doc.getElementById(this.sideNavStyleID);
    if (!style) {
      style = doc.createElement("style");
      style.id = this.sideNavStyleID;
      style.textContent = `
        #zotero-view-item-sidenav .btn[data-pane*="corresponding-author-profile"],
        #zotero-view-item-sidenav .btn[data-l10n-id="zotero-author-profiles-sidenav-tooltip"],
        #zotero-view-item-sidenav .btn[data-l10n-id="zotero-author-profiles-section-title"] {
          color: transparent !important;
          font-size: 0 !important;
          line-height: 0 !important;
          overflow: hidden !important;
          text-indent: -9999px !important;
          background-image: url("${this.authorIconURI}") !important;
          background-position: center !important;
          background-repeat: no-repeat !important;
          background-size: 20px 20px !important;
        }
        #zotero-view-item-sidenav .btn[data-pane*="corresponding-author-profile"]::before,
        #zotero-view-item-sidenav .btn[data-l10n-id="zotero-author-profiles-sidenav-tooltip"]::before,
        #zotero-view-item-sidenav .btn[data-l10n-id="zotero-author-profiles-section-title"]::before {
          content: "" !important;
          display: block !important;
          width: 20px !important;
          height: 20px !important;
          margin: auto !important;
          background-image: url("${this.authorIconURI}") !important;
          background-position: center !important;
          background-repeat: no-repeat !important;
          background-size: 20px 20px !important;
        }
      `;
      doc.documentElement.appendChild(style);
    }

    this.patchSideNavButtons(doc);

    const sideNav = doc.getElementById("zotero-view-item-sidenav");
    if (!sideNav) {
      return;
    }
    if (sideNav && !this.sideNavObservers.has(win)) {
      const observer = new win.MutationObserver(() => this.patchSideNavButtons(doc));
      observer.observe(sideNav, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-l10n-id", "data-l10n-args", "style"]
      });
      this.sideNavObservers.set(win, { observer, doc });
    }
  },

  patchSideNavButtons(doc) {
    const buttons = doc.querySelectorAll([
      '#zotero-view-item-sidenav .btn[data-pane*="corresponding-author-profile"]',
      '#zotero-view-item-sidenav .btn[data-l10n-id="zotero-author-profiles-sidenav-tooltip"]',
      '#zotero-view-item-sidenav .btn[data-l10n-id="zotero-author-profiles-section-title"]'
    ].join(","));
    for (const button of buttons) {
      button.removeAttribute("data-l10n-id");
      button.removeAttribute("data-l10n-args");
      button.textContent = "";
      button.title = "通讯作者介绍";
      button.setAttribute("aria-label", "通讯作者介绍");
      button.setAttribute("data-author-profiles-icon-patched", "true");
      button.style.setProperty("--custom-sidenav-icon-light", `url('${this.authorIconURI}')`);
      button.style.setProperty("--custom-sidenav-icon-dark", `url('${this.authorIconURI}')`);
      button.style.setProperty("background-image", `url('${this.authorIconURI}')`, "important");
      button.style.setProperty("background-position", "center", "important");
      button.style.setProperty("background-repeat", "no-repeat", "important");
      button.style.setProperty("background-size", "20px 20px", "important");
    }
    if (buttons.length) {
      Zotero.debug(`AuthorProfiles: patched ${buttons.length} sidenav button(s)`);
    }
    else if (!this.sideNavDebugLogged) {
      const sideNav = doc.getElementById("zotero-view-item-sidenav");
      const panes = Array.from(sideNav?.querySelectorAll(".btn[data-pane]") || [])
        .map((button) => `${button.dataset.pane || ""}/${button.getAttribute("data-l10n-id") || ""}`)
        .join(" | ");
      Zotero.debug(`AuthorProfiles: no sidenav button matched yet; panes=${panes || "none"}`);
      this.sideNavDebugLogged = true;
    }
  },

  ensureSectionOpen(body) {
    const section = body && body.closest && body.closest("collapsible-section");
    if (!section) return;
    if (this.paneID) {
      Zotero.Prefs.set(`panes.${this.paneID}.open`, true);
    }
    section.empty = false;
    section.label = "通讯作者介绍";
    if (!section.open) {
      section.open = true;
    }
  },

  renderPlainText(body, text) {
    const pane = body.closest && body.closest("item-pane-custom-section");
    pane?.querySelector(":scope > .zotero-author-profiles-external-body")?.remove();

    body.replaceChildren();
    const wrapper = body.ownerDocument.createElementNS("http://www.w3.org/1999/xhtml", "div");
    wrapper.className = "zotero-author-profiles-native-body";

    for (const rowData of this.buildDisplayRows(text)) {
      const row = body.ownerDocument.createElementNS("http://www.w3.org/1999/xhtml", "div");
      const label = body.ownerDocument.createElementNS("http://www.w3.org/1999/xhtml", "span");
      const value = body.ownerDocument.createElementNS("http://www.w3.org/1999/xhtml", "span");

      label.textContent = rowData.label;
      value.textContent = rowData.value;

      row.style.setProperty("display", "flex", "important");
      row.style.setProperty("align-items", "baseline", "important");
      row.style.setProperty("gap", "8px", "important");
      row.style.setProperty("margin", "0", "important");
      row.style.setProperty("padding", "1px 0", "important");
      row.style.setProperty("line-height", "1.45", "important");
      row.style.setProperty("min-height", "18px", "important");

      label.style.setProperty("flex", "0 0 34px", "important");
      label.style.setProperty("color", "var(--fill-secondary)", "important");
      label.style.setProperty("font-size", "12px", "important");
      label.style.setProperty("white-space", "nowrap", "important");
      label.style.setProperty("text-align", "right", "important");

      value.style.setProperty("flex", "1 1 auto", "important");
      value.style.setProperty("min-width", "0", "important");
      value.style.setProperty("color", "var(--fill-primary)", "important");
      value.style.setProperty("font-size", "12px", "important");
      value.style.setProperty("white-space", "normal", "important");
      value.style.setProperty("overflow-wrap", "anywhere", "important");

      row.append(label, value);
      wrapper.appendChild(row);
    }

    wrapper.style.setProperty("display", "block", "important");
    wrapper.style.setProperty("margin", "0 12px 8px 28px", "important");
    wrapper.style.setProperty("padding", "4px 0 6px 0", "important");
    wrapper.style.setProperty("box-sizing", "border-box", "important");
    wrapper.style.setProperty("font-size", "12px", "important");
    wrapper.style.setProperty("line-height", "1.45", "important");
    wrapper.style.setProperty("background", "transparent", "important");
    wrapper.style.setProperty("border", "0", "important");

    body.appendChild(wrapper);
    body.style.setProperty("display", "block", "important");
    body.style.setProperty("visibility", "visible", "important");
    body.style.setProperty("opacity", "1", "important");
    body.style.setProperty("padding", "0", "important");
    body.style.setProperty("margin", "0", "important");
    body.style.setProperty("min-height", "0", "important");
    body.style.setProperty("height", "auto", "important");
    body.style.setProperty("overflow", "visible", "important");
    body.style.setProperty("box-sizing", "border-box", "important");

    this.ensureSectionOpen(body);
    this.updateSectionHeight(body);
    Zotero.debug(`AuthorProfiles: native body rendered, rows=${wrapper.children.length}, textLength=${wrapper.textContent.length}, bodyScrollHeight=${body.scrollHeight}, open=${body.closest("collapsible-section")?.open}`);
  },

  updateSectionHeight(body) {
    const section = body.closest && body.closest("collapsible-section");
    if (!section) return;
    const applyHeight = () => {
      const height = body.scrollHeight || body.offsetHeight;
      if (height) {
        section.style.setProperty("--open-height", `${height}px`);
      }
    };
    applyHeight();
    body.ownerDocument.defaultView?.requestAnimationFrame?.(applyHeight);
  },

  buildDisplayRows(text) {
    const cleaned = String(text || "")
      .split("\n")
      .map((line) => line.replace(/^[-•]\s*/, "").trim())
      .filter(Boolean)
      .filter((line) => !line.startsWith("示例模式"));

    const rows = cleaned.map((line) => {
      const match = line.match(/^([^：:]{1,8})[：:]\s*(.+)$/);
      if (match) {
        return {
          label: match[1],
          value: this.compactInlineText(match[2])
        };
      }
      return {
        label: "简介",
        value: this.compactInlineText(line)
      };
    });

    return rows.slice(0, 3);
  },

  compactInlineText(value) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return text.length > 72 ? `${text.slice(0, 70)}...` : text;
  },

  renderSkeleton({ doc, body, item }) {
    Zotero.debug(`AuthorProfiles: render skeleton, item=${item && item.id ? item.id : "none"}`);
    const demo = this.buildDemoProfile(item);
    this.renderPlainText(body, demo.markdown);
    this.scheduleSideNavPatch();
    const external = body.closest("item-pane-custom-section")?.querySelector(":scope > .zotero-author-profiles-external-body");
    Zotero.debug(`AuthorProfiles: demo body rendered, bodyText=${body.textContent.length}, externalText=${external?.textContent.length || 0}, externalHeight=${external?.offsetHeight || 0}, open=${body.closest("collapsible-section")?.open}`);
  },

  async renderCachedProfile(props) {
    const { body, item, setSectionSummary } = props;
    if (!item || !item.isRegularItem || !item.isRegularItem()) return;
    if (this.demoMode) {
      setSectionSummary("示例");
      return;
    }
    Zotero.debug(`AuthorProfiles: render cached profile, item=${item.id}`);
    const cache = await this.getCachedProfile(item);
    this.renderProfile(body, cache || this.buildDemoProfile(item), cache ? "ready" : "demo");
    setSectionSummary(cache ? cache.summary : "示例");
    this.ensureSectionOpen(body);
    this.scheduleSideNavPatch();
    Zotero.debug(`AuthorProfiles: async body rendered, textLength=${body.textContent.length}, open=${body.closest("collapsible-section")?.open}`);
  },

  renderProfile(body, cache, state = "ready") {
    if (this.demoMode || state === "demo") {
      this.renderPlainText(body, cache.markdown || "");
      return;
    }

    const status = body.querySelector(".zotero-author-profiles-status");
    const content = body.querySelector(".zotero-author-profiles-content");
    if (!status || !content) return;

    if (state === "loading") {
      status.textContent = "正在识别通讯作者并生成介绍...";
      content.textContent = "这一步会调用 OpenAlex / Semantic Scholar / GMN。";
      return;
    }

    if (state === "demo") {
      status.textContent = "示例模式：当前只验证显示效果，暂不调用 OpenAlex / Semantic Scholar / GMN。";
      content.textContent = cache.markdown || "";
      return;
    }

    if (!cache) {
      status.textContent = "未生成。点击“生成/刷新”后，会把结果保存为该条目的子笔记缓存。";
      content.textContent = "生成后会显示老师单位、研究方向、h-index、引用数和与本文的关系。";
      return;
    }

    status.textContent = `生成时间：${cache.generatedAt || "未知"}；老师：${cache.authors || "未识别"}`;
    content.textContent = cache.markdown || "";
  },

  async generateAndRender(item, body) {
    if (!item || !item.id) return;
    if (this.demoMode) {
      this.renderProfile(body, this.buildDemoProfile(item), "demo");
      this.ensureSectionOpen(body);
      this.scheduleSideNavPatch();
      return;
    }
    if (this.running.get(item.id)) return;
    this.running.set(item.id, true);
    this.renderProfile(body, null, "loading");
    try {
      const cache = await this.generateForItem(item);
      this.renderProfile(body, cache, "ready");
    }
    catch (err) {
      Zotero.logError(err);
      this.renderProfile(body, {
        generatedAt: new Date().toLocaleString(),
        authors: "生成失败",
        markdown: `生成失败：${err.message || err}`
      });
      this.alert("通讯作者介绍生成失败", err.message || String(err));
    }
    finally {
      this.running.delete(item.id);
    }
  },

  alert(title, message) {
    Services.prompt.alert(Zotero.getMainWindow(), title, message);
  },

  buildDemoProfile(item) {
    const title = item && item.getField ? item.getField("title") : "";
    const publicationTitle = item && item.getField ? item.getField("publicationTitle") : "";
    return {
      generatedAt: "示例模式",
      authors: "示例通讯作者",
      summary: "示例通讯作者画像",
      infoRow: "示例老师：方向包括 GPCR 药理学、纳米抗体、受体信号。正式版会调用 GMN 生成机构、研究方向、h-index 和引用情况。",
      markdown: [
        "老师：示例老师",
        `来源：${publicationTitle || "读取 Zotero 元数据"}${title ? "；" + title : ""}`,
        "方向：GPCR 药理学；纳米抗体；受体信号"
      ].join("\n")
    };
  },

  async generateForItem(item) {
    const title = item.getField("title") || "";
    const doi = this.normalizeDOI(item.getField("DOI") || item.getField("doi") || "");
    const publicationTitle = item.getField("publicationTitle") || "";
    if (!doi && !title) {
      throw new Error("条目缺少 DOI 和标题，无法检索作者信息。");
    }

    const work = await this.fetchOpenAlexWork({ doi, title });
    const semanticPaper = doi ? await this.fetchSemanticScholarPaper(doi).catch(() => null) : null;
    const explicitCorresponding = await this.detectExplicitCorrespondingAuthors(item, work, { doi, title });
    const candidates = this.selectCorrespondingAuthors(work, item, explicitCorresponding);
    if (!candidates.length) {
      throw new Error("没有识别到作者。");
    }

    const authors = [];
    for (const candidate of candidates.slice(0, 3)) {
      authors.push(await this.collectAuthorFacts(candidate, semanticPaper));
    }

    const facts = {
      zoteroItem: {
        title,
        doi,
        publicationTitle,
        date: item.getField("date") || "",
        creators: item.getCreators().map((creator) => ({
          firstName: creator.firstName || "",
          lastName: creator.lastName || "",
          name: creator.name || "",
          creatorTypeID: creator.creatorTypeID
        }))
      },
      work: this.compactWork(work),
      authorSelectionRule: candidates.map((candidate) => ({
        name: candidate.name,
        source: candidate.source,
        reason: candidate.reason,
        isCorresponding: candidate.isCorresponding,
        explicitCorresponding: candidate.explicitCorresponding,
        position: candidate.position,
        authorCount: candidate.authorCount,
        heuristicCorresponding: candidate.heuristicCorresponding,
        confidence: candidate.confidence,
        evidence: candidate.evidence
      })),
      authors
    };

    const markdown = await this.summarizeWithGMN(facts);
    const cache = {
      generatedAt: new Date().toLocaleString(),
      authors: authors.map((author) => author.name).filter(Boolean).join("；"),
      markdown,
      facts
    };
    await this.saveCacheNote(item, cache);
    return cache;
  },

  normalizeDOI(raw) {
    return String(raw || "")
      .trim()
      .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
      .replace(/^doi:\s*/i, "")
      .trim();
  },

  async fetchJSON(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        Accept: "application/json",
        "User-Agent": "Zotero Author Profiles local plugin",
        ...(options.headers || {})
      }
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`HTTP ${response.status}: ${text.slice(0, 240)}`);
    }
    return response.json();
  },

  async fetchOpenAlexWork({ doi, title }) {
    if (doi) {
      const directURL = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`;
      try {
        return await this.fetchJSON(directURL);
      }
      catch (err) {
        Zotero.debug(`AuthorProfiles: OpenAlex DOI lookup failed: ${err.message || err}`);
      }
    }
    const searchURL = `https://api.openalex.org/works?search=${encodeURIComponent(title)}&per-page=1`;
    const result = await this.fetchJSON(searchURL);
    if (result.results && result.results[0]) return result.results[0];
    throw new Error("OpenAlex 没有找到这篇文献。");
  },

  async fetchOpenAlexAuthor(authorID) {
    if (!authorID) return null;
    return this.fetchJSON(authorID.replace("https://openalex.org/", "https://api.openalex.org/"));
  },

  async fetchOpenAlexAuthorWorks(authorID) {
    if (!authorID) return [];
    const id = authorID.replace("https://openalex.org/", "");
    const url = `https://api.openalex.org/works?filter=author.id:${encodeURIComponent(id)}&sort=cited_by_count:desc&per-page=5`;
    const result = await this.fetchJSON(url).catch(() => null);
    return result && result.results ? result.results : [];
  },

  async fetchSemanticScholarPaper(doi) {
    const fields = [
      "title",
      "year",
      "venue",
      "citationCount",
      "influentialCitationCount",
      "authors.authorId",
      "authors.name"
    ].join(",");
    return this.fetchJSON(`https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=${fields}`);
  },

  async fetchSemanticScholarAuthor(authorID) {
    if (!authorID) return null;
    const fields = [
      "name",
      "affiliations",
      "homepage",
      "paperCount",
      "citationCount",
      "hIndex",
      "papers.title",
      "papers.year",
      "papers.venue",
      "papers.citationCount"
    ].join(",");
    return this.fetchJSON(`https://api.semanticscholar.org/graph/v1/author/${encodeURIComponent(authorID)}?fields=${fields}`);
  },

  getScholarlyHelperURL() {
    try {
      const value = Zotero.Prefs.get("extensions.zotero.aidea.authorProfilesScholarlyURL", true);
      return typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
    }
    catch (_err) {
      return "";
    }
  },

  async fetchScholarlyAuthor(name) {
    const base = this.getScholarlyHelperURL();
    if (!base || !name) return null;
    const url = `${base}/author?name=${encodeURIComponent(name)}`;
    const data = await this.fetchJSON(url).catch((err) => {
      Zotero.debug(`AuthorProfiles: scholarly helper lookup skipped: ${err.message || err}`);
      return null;
    });
    if (!data || data.error) return null;
    return {
      name: data.name || "",
      affiliation: data.affiliation || "",
      interests: data.interests || [],
      citedby: data.citedby,
      hIndex: data.hindex,
      i10Index: data.i10index,
      homepage: data.homepage || "",
      scholarID: data.scholar_id || ""
    };
  },

  async fetchText(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        Accept: "text/plain, application/xml, text/xml, */*",
        "User-Agent": "Zotero Author Profiles local plugin",
        ...(options.headers || {})
      }
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`HTTP ${response.status}: ${text.slice(0, 240)}`);
    }
    return response.text();
  },

  async detectExplicitCorrespondingAuthors(item, work, identifiers = {}) {
    const candidates = [];
    const addCandidate = (candidate) => {
      const key = this.normalizeName(candidate && candidate.name);
      if (!key || candidates.some((existing) => this.normalizeName(existing.name) === key)) return;
      candidates.push(candidate);
    };

    try {
      const publicationIDs = this.extractPublicationIDs(item, identifiers);
      const pmcXML = await this.fetchPMCXML(publicationIDs).catch((err) => {
        Zotero.debug(`AuthorProfiles: PMC corresponding-author lookup skipped: ${err.message || err}`);
        return "";
      });
      if (pmcXML) {
        for (const candidate of this.extractCorrespondingFromJATS(pmcXML, work, item)) {
          addCandidate(candidate);
        }
      }
    }
    catch (err) {
      Zotero.debug(`AuthorProfiles: explicit PMC detection failed: ${err.message || err}`);
    }

    try {
      const fullText = await this.getIndexedAttachmentText(item);
      if (fullText) {
        for (const candidate of this.extractCorrespondingFromText(fullText, work, item, "Zotero PDF text")) {
          addCandidate(candidate);
        }
      }
    }
    catch (err) {
      Zotero.debug(`AuthorProfiles: Zotero indexed text detection failed: ${err.message || err}`);
    }

    if (candidates.length) {
      Zotero.debug(`AuthorProfiles: explicit corresponding candidates=${candidates.map((candidate) => candidate.name).join(", ")}`);
    }
    return candidates.slice(0, 5);
  },

  extractPublicationIDs(item, identifiers = {}) {
    const safeField = (field) => {
      try {
        return item && item.getField ? String(item.getField(field) || "") : "";
      }
      catch (_err) {
        return "";
      }
    };
    const doi = this.normalizeDOI(identifiers.doi || safeField("DOI") || safeField("doi"));
    const raw = [
      identifiers.title || "",
      safeField("extra"),
      safeField("url"),
      safeField("PMID"),
      safeField("pmid"),
      safeField("PMCID"),
      safeField("pmcid")
    ].join("\n");
    const pmcidMatch = raw.match(/\bPMC\d+\b/i);
    const pmidMatch = raw.match(/\bPMID\s*[:#]?\s*(\d{5,})\b/i) || raw.match(/\bpubmed\/(\d{5,})\b/i);
    return {
      doi,
      pmcid: pmcidMatch ? pmcidMatch[0].toUpperCase() : "",
      pmid: pmidMatch ? pmidMatch[1] : ""
    };
  },

  async fetchPMCXML(ids = {}) {
    let pmcid = ids.pmcid || "";
    if (!pmcid) {
      const convertibleID = ids.doi || ids.pmid || "";
      if (!convertibleID) return "";
      const idconvURL = `https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/?ids=${encodeURIComponent(convertibleID)}&format=json&tool=zotero_author_profiles`;
      const idconv = await this.fetchJSON(idconvURL);
      const records = Array.isArray(idconv && idconv.records) ? idconv.records : [];
      const record = records.find((entry) => entry && entry.pmcid);
      pmcid = record && record.pmcid ? record.pmcid : "";
    }
    if (!pmcid) return "";
    const numericPMCID = String(pmcid).replace(/^PMC/i, "");
    const efetchURL = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=${encodeURIComponent(numericPMCID)}&retmode=xml&tool=zotero_author_profiles`;
    const xml = await this.fetchText(efetchURL);
    return /<article[\s>]/i.test(xml) ? xml : "";
  },

  extractCorrespondingFromJATS(xml, work, item) {
    const candidates = [];
    const addAll = (items) => {
      for (const candidate of items) {
        const key = this.normalizeName(candidate && candidate.name);
        if (!key || candidates.some((existing) => this.normalizeName(existing.name) === key)) continue;
        candidates.push(candidate);
      }
    };

    const contribBlocks = String(xml || "").match(/<contrib\b[\s\S]*?<\/contrib>/gi) || [];
    for (const block of contribBlocks) {
      const hasCorrespondingFlag = /\bcorresp\s*=\s*["']yes["']/i.test(block);
      const hasCorrespondingXref = /<xref\b[^>]*\bref-type\s*=\s*["']corresp["'][^>]*>/i.test(block);
      if (!hasCorrespondingFlag && !hasCorrespondingXref) continue;
      const name = this.extractContributorName(block);
      if (!name) continue;
      addAll(this.matchExplicitAuthorNames([name], work, item, {
        source: "PMC JATS",
        reason: hasCorrespondingFlag ? "PMC/JATS 明确标注 contrib corresp=yes" : "PMC/JATS 作者条目链接到 correspondence 注释",
        evidence: this.cleanEvidenceSnippet(this.xmlToText(block)),
        confidence: "high"
      }));
    }

    const correspNotes = String(xml || "").match(/<corresp\b[\s\S]*?<\/corresp>/gi) || [];
    for (const note of correspNotes) {
      const text = this.xmlToText(note);
      addAll(this.matchExplicitAuthorsFromText(text, work, item, {
        source: "PMC JATS",
        reason: "PMC/JATS author-notes/corresp 明确说明通讯作者",
        confidence: "high"
      }));
    }

    const authorNotes = String(xml || "").match(/<author-notes\b[\s\S]*?<\/author-notes>/gi) || [];
    for (const note of authorNotes) {
      for (const snippet of this.extractCorrespondenceSnippets(this.xmlToText(note))) {
        addAll(this.matchExplicitAuthorsFromText(snippet, work, item, {
          source: "PMC JATS",
          reason: "PMC/JATS author-notes 中出现 correspondence 说明",
          confidence: "high"
        }));
      }
    }

    return candidates;
  },

  extractCorrespondingFromText(text, work, item, source) {
    const candidates = [];
    const addAll = (items) => {
      for (const candidate of items) {
        const key = this.normalizeName(candidate && candidate.name);
        if (!key || candidates.some((existing) => this.normalizeName(existing.name) === key)) continue;
        candidates.push(candidate);
      }
    };
    for (const snippet of this.extractCorrespondenceSnippets(text)) {
      addAll(this.matchExplicitAuthorsFromText(snippet, work, item, {
        source,
        reason: "PDF/附件索引文本中出现 correspondence 或 corresponding author 说明",
        confidence: "medium"
      }));
    }
    return candidates;
  },

  extractCorrespondenceSnippets(text) {
    const raw = String(text || "");
    const snippets = [];
    const addSnippet = (index, before = 260, after = 760) => {
      const start = Math.max(0, index - before);
      const end = Math.min(raw.length, index + after);
      const snippet = this.cleanEvidenceSnippet(raw.slice(start, end));
      if (snippet && !snippets.includes(snippet)) snippets.push(snippet);
    };

    const correspondencePattern = /correspondence and requests|corresponding authors?|correspondence\s+to|correspondence|for correspondence|requests for materials|addressed to|lead contact|contact information|通讯作者|通信作者/gi;
    let match;
    while ((match = correspondencePattern.exec(raw)) && snippets.length < 8) {
      addSnippet(match.index);
    }

    const emailPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
    while ((match = emailPattern.exec(raw)) && snippets.length < 10) {
      addSnippet(match.index, 360, 420);
    }
    return snippets;
  },

  matchExplicitAuthorNames(names, work, item, options = {}) {
    const pool = this.getAuthorPool(work, item);
    const candidates = [];
    for (const rawName of names) {
      const name = this.cleanPersonName(rawName);
      if (!name) continue;
      const normalized = this.normalizeName(name);
      const compact = this.compactName(name);
      const match = pool.find((entry) => (
        entry.normalized === normalized ||
        (entry.normalized && normalized.includes(entry.normalized)) ||
        (normalized && entry.normalized.includes(normalized)) ||
        (entry.compact && compact && entry.compact === compact)
      ));
      candidates.push(this.buildExplicitCandidate(match, {
        ...options,
        name,
        evidence: options.evidence || name
      }));
    }
    return candidates;
  },

  matchExplicitAuthorsFromText(text, work, item, options = {}) {
    const pool = this.getAuthorPool(work, item);
    const focusText = this.focusCorrespondenceText(text);
    const scored = pool
      .map((entry) => ({
        entry,
        score: this.scoreAuthorMention(entry, focusText)
      }))
      .filter((entry) => entry.score >= 60)
      .sort((a, b) => b.score - a.score);
    return scored.slice(0, 5).map(({ entry }) => this.buildExplicitCandidate(entry, {
      ...options,
      evidence: this.cleanEvidenceSnippet(text)
    }));
  },

  focusCorrespondenceText(text) {
    const raw = String(text || "");
    const match = /correspondence and requests|corresponding authors?|correspondence\s+to|correspondence|for correspondence|requests for materials|addressed to|lead contact|contact information|通讯作者|通信作者/i.exec(raw);
    if (match) {
      return raw.slice(match.index, Math.min(raw.length, match.index + 900));
    }
    const emails = this.extractEmails(raw);
    return emails.length ? emails.join(" ") : raw;
  },

  extractEmails(text) {
    return String(text || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  },

  buildExplicitCandidate(entry, options = {}) {
    return {
      source: options.source || "Explicit metadata",
      reason: options.reason || "论文元数据或正文明确标注为通讯作者",
      authorship: entry && entry.authorship,
      zoteroCreator: entry && entry.zoteroCreator,
      name: (entry && entry.name) || options.name || "",
      isCorresponding: true,
      explicitCorresponding: true,
      heuristicCorresponding: false,
      position: entry && entry.position,
      authorCount: entry && entry.authorCount,
      confidence: options.confidence || "high",
      evidence: options.evidence || ""
    };
  },

  getAuthorPool(work, item) {
    const pool = [];
    const addEntry = (entry) => {
      const key = this.normalizeName(entry && entry.name);
      if (!key || pool.some((existing) => this.normalizeName(existing.name) === key)) return;
      const displayName = entry.name;
      pool.push({
        ...entry,
        normalized: key,
        compact: this.compactName(displayName),
        lastKey: this.getLastNameKey(displayName, entry.zoteroCreator),
        initialKeys: this.getInitialKeys(displayName, entry.zoteroCreator)
      });
    };

    const authorships = Array.isArray(work && work.authorships) ? work.authorships : [];
    for (let index = 0; index < authorships.length; index++) {
      const authorship = authorships[index];
      addEntry({
        name: (authorship.author && authorship.author.display_name) || authorship.raw_author_name || "",
        authorship,
        position: index + 1,
        authorCount: authorships.length
      });
    }

    const creators = item && item.getCreators ? item.getCreators() : [];
    for (let index = 0; index < creators.length; index++) {
      const creator = creators[index];
      addEntry({
        name: this.getCreatorName(creator),
        zoteroCreator: creator,
        position: index + 1,
        authorCount: creators.length
      });
    }
    return pool;
  },

  scoreAuthorMention(entry, text) {
    const normalizedText = this.normalizeName(text);
    const compactText = this.compactName(text);
    let score = 0;
    if (entry.normalized && entry.normalized.length >= 5 && normalizedText.includes(entry.normalized)) {
      score = Math.max(score, 100);
    }
    if (entry.compact && entry.compact.length >= 5 && compactText.includes(entry.compact)) {
      score = Math.max(score, 95);
    }
    if (entry.lastKey && entry.lastKey.length >= 4 && normalizedText.includes(entry.lastKey)) {
      score = Math.max(score, 65);
    }
    for (const initialKey of entry.initialKeys || []) {
      if (initialKey.length >= 3 && compactText.includes(initialKey)) {
        score = Math.max(score, 85);
      }
    }
    return score;
  },

  async getIndexedAttachmentText(item) {
    if (!item || !item.getAttachments) return "";
    const attachments = Zotero.Items.get(item.getAttachments()) || [];
    let combined = "";
    const maxLength = 180000;
    for (const attachment of attachments) {
      if (!attachment || !attachment.isAttachment || !attachment.isAttachment()) continue;
      let text = "";
      try {
        text = await attachment.attachmentText;
      }
      catch (_err) {
        text = "";
      }
      if (!text) continue;
      const remaining = maxLength - combined.length;
      if (remaining <= 0) break;
      combined += `\n\n${String(text).slice(0, remaining)}`;
    }
    return combined;
  },

  extractContributorName(block) {
    const nameBlock = (String(block || "").match(/<name\b[\s\S]*?<\/name>/i) || [])[0] || block;
    const surname = this.extractXMLTagText(nameBlock, "surname");
    const given = this.extractXMLTagText(nameBlock, "given-names");
    const stringName = this.extractXMLTagText(nameBlock, "string-name");
    return this.cleanPersonName([given, surname].filter(Boolean).join(" ") || stringName || this.xmlToText(nameBlock));
  },

  extractXMLTagText(xml, tag) {
    const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
    const match = String(xml || "").match(re);
    return match ? this.xmlToText(match[1]) : "";
  },

  xmlToText(xml) {
    return this.unescapeHTML(String(xml || "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " "))
      .trim();
  },

  cleanEvidenceSnippet(text) {
    const cleaned = String(text || "").replace(/\s+/g, " ").trim();
    return cleaned.length > 900 ? `${cleaned.slice(0, 897)}...` : cleaned;
  },

  cleanPersonName(name) {
    return String(name || "")
      .replace(/\b(corresponding author|correspondence|email|e-mail|author)\b/gi, " ")
      .replace(/[<>{}[\]();:]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  },

  getCreatorName(creator) {
    if (!creator) return "";
    return creator.name || [creator.firstName, creator.lastName].filter(Boolean).join(" ");
  },

  getLastNameKey(name, creator) {
    const lastName = creator && creator.lastName ? creator.lastName : "";
    const normalizedLast = this.normalizeName(lastName);
    if (normalizedLast) return normalizedLast;
    const parts = this.normalizeName(name).split(/\s+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : "";
  },

  getInitialKeys(name, creator) {
    const variants = new Set();
    const addInitials = (value) => {
      const words = String(value || "").match(/\p{L}+/gu) || [];
      const key = words.map((word) => word[0]).join("").toLowerCase();
      if (key.length >= 2) variants.add(key);
    };
    addInitials(name);
    if (creator) {
      addInitials([creator.firstName, creator.lastName].filter(Boolean).join(" "));
      if (creator.lastName) addInitials(creator.lastName);
    }
    return Array.from(variants);
  },

  compactName(value) {
    return String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  },

  selectCorrespondingAuthors(work, item, explicitCorresponding = []) {
    const authorships = Array.isArray(work && work.authorships) ? work.authorships : [];
    const fromAuthorship = (authorship, reason, index, heuristicCorresponding = false) => ({
      source: "OpenAlex",
      reason,
      authorship,
      name: (authorship.author && authorship.author.display_name) || authorship.raw_author_name || "",
      isCorresponding: Boolean(authorship.is_corresponding),
      explicitCorresponding: Boolean(authorship.is_corresponding),
      heuristicCorresponding,
      position: index + 1,
      authorCount: authorships.length
    });

    const addCandidate = (candidates, candidate) => {
      const key = this.normalizeName(candidate.name || (candidate.authorship && candidate.authorship.raw_author_name));
      if (!key || candidates.some((existing) => this.normalizeName(existing.name) === key)) return;
      candidates.push(candidate);
    };

    const explicitCandidates = Array.isArray(explicitCorresponding) ? explicitCorresponding : [];
    if (explicitCandidates.length) {
      const candidates = [];
      for (const candidate of explicitCandidates) {
        addCandidate(candidates, candidate);
      }
      if (candidates.length) return candidates.slice(0, 3);
    }

    if (authorships.length) {
      const candidates = [];
      const openAlexExplicit = authorships
        .map((authorship, index) => ({ authorship, index }))
        .filter(({ authorship }) => authorship.is_corresponding);
      const firstOnlyOpenAlexExplicit = openAlexExplicit.length === 1 && openAlexExplicit[0].index === 0;
      if (openAlexExplicit.length && !firstOnlyOpenAlexExplicit) {
        for (const { authorship, index } of openAlexExplicit) {
          addCandidate(candidates, fromAuthorship(
            authorship,
            "OpenAlex 标记为通讯作者",
            index,
            false
          ));
        }
      }
      else if (firstOnlyOpenAlexExplicit) {
        Zotero.debug("AuthorProfiles: ignored sole first-author OpenAlex corresponding marker and preferred trailing authors");
      }
      if (candidates.length) return candidates.slice(0, 3);

      const tailCount = authorships.length >= 8 ? 3 : authorships.length >= 4 ? 2 : 1;
      const tail = authorships
        .map((authorship, index) => ({ authorship, index }))
        .slice(-tailCount)
        .reverse();
      for (const { authorship, index } of tail) {
        addCandidate(candidates, fromAuthorship(
          authorship,
          "按生物医学/生命科学常见规则，优先把末位或最后几位作者作为通讯作者候选",
          index,
          true
        ));
      }

      const explicit = authorships
        .map((authorship, index) => ({ authorship, index }))
        .filter(({ authorship }) => authorship.is_corresponding);
      const firstOnlyExplicit = explicit.length === 1 && explicit[0].index === 0;
      if (explicit.length && !firstOnlyExplicit) {
        for (const { authorship, index } of explicit) {
          addCandidate(candidates, fromAuthorship(
            authorship,
            "OpenAlex 标记为通讯作者；与末位作者规则合并为候选",
            index,
            false
          ));
        }
      }
      else if (firstOnlyExplicit) {
        Zotero.debug("AuthorProfiles: ignored sole first-author OpenAlex corresponding marker and preferred trailing authors");
      }

      return candidates.slice(0, 3);
    }

    const creators = item.getCreators ? item.getCreators() : [];
    const tailCount = creators.length >= 8 ? 3 : creators.length >= 4 ? 2 : 1;
    return creators.slice(-tailCount).reverse().map((creator, offset) => {
      const index = creators.length - 1 - offset;
      const name = creator.name || [creator.firstName, creator.lastName].filter(Boolean).join(" ");
      return {
      source: "Zotero",
      reason: "OpenAlex 未返回作者列表，按末位或最后几位作者作为通讯作者候选",
      name,
      isCorresponding: false,
      heuristicCorresponding: true,
      position: index + 1,
      authorCount: creators.length,
      zoteroCreator: creator
      };
    });
  },

  matchSemanticAuthor(name, semanticPaper) {
    const target = this.normalizeName(name);
    const authors = Array.isArray(semanticPaper && semanticPaper.authors) ? semanticPaper.authors : [];
    return authors.find((author) => this.normalizeName(author.name) === target) || null;
  },

  normalizeName(name) {
    return String(name || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  },

  async collectAuthorFacts(candidate, semanticPaper) {
    const authorship = candidate.authorship || {};
    const openAlexAuthor = authorship.author || {};
    const openAlexID = openAlexAuthor.id || "";
    const openAlexProfile = await this.fetchOpenAlexAuthor(openAlexID).catch(() => null);
    const openAlexWorks = [];
    const semanticMatch = this.matchSemanticAuthor(candidate.name, semanticPaper);
    const semanticProfile = semanticMatch && semanticMatch.authorId
      ? await this.fetchSemanticScholarAuthor(semanticMatch.authorId).catch(() => null)
      : null;
    const googleScholar = await this.fetchScholarlyAuthor(candidate.name).catch(() => null);

    return {
      name: candidate.name,
      selection: {
        source: candidate.source,
        reason: candidate.reason,
        isCorresponding: candidate.isCorresponding,
        explicitCorresponding: candidate.explicitCorresponding,
        heuristicCorresponding: candidate.heuristicCorresponding,
        position: candidate.position,
        authorCount: candidate.authorCount,
        confidence: candidate.confidence,
        evidence: candidate.evidence
      },
      openAlexID,
      orcid: openAlexAuthor.orcid || (openAlexProfile && openAlexProfile.orcid) || "",
      institutionsOnPaper: (authorship.institutions || []).map((institution) => ({
        name: institution.display_name,
        country: institution.country_code,
        type: institution.type
      })),
      lastKnownInstitutions: (openAlexProfile && openAlexProfile.last_known_institutions || []).map((institution) => ({
        name: institution.display_name,
        country: institution.country_code,
        type: institution.type
      })),
      openAlexStats: openAlexProfile ? {
        worksCount: openAlexProfile.works_count,
        citedByCount: openAlexProfile.cited_by_count,
        hIndex: openAlexProfile.summary_stats && openAlexProfile.summary_stats.h_index,
        i10Index: openAlexProfile.summary_stats && openAlexProfile.summary_stats.i10_index,
        twoYearMeanCitedness: openAlexProfile.summary_stats && openAlexProfile.summary_stats["2yr_mean_citedness"]
      } : null,
      topics: (openAlexProfile && openAlexProfile.topics || []).slice(0, 8).map((topic) => ({
        name: topic.display_name,
        score: topic.score
      })),
      representativeWorks: openAlexWorks.slice(0, 5).map((work) => ({
        title: work.title,
        year: work.publication_year,
        venue: work.primary_location && work.primary_location.source && work.primary_location.source.display_name || "",
        citedByCount: work.cited_by_count,
        doi: work.doi || ""
      })),
      semanticScholar: semanticProfile ? {
        authorID: semanticProfile.authorId || (semanticMatch && semanticMatch.authorId),
        affiliations: semanticProfile.affiliations || [],
        homepage: semanticProfile.homepage || "",
        paperCount: semanticProfile.paperCount,
        citationCount: semanticProfile.citationCount,
        hIndex: semanticProfile.hIndex,
        representativePapers: (semanticProfile.papers || [])
          .filter((paper) => paper && paper.title)
          .sort((a, b) => (b.citationCount || 0) - (a.citationCount || 0))
          .slice(0, 5)
          .map((paper) => ({
            title: paper.title,
            year: paper.year,
            venue: paper.venue,
            citationCount: paper.citationCount
          }))
      } : null,
      googleScholar
    };
  },

  compactWork(work) {
    if (!work) return null;
    return {
      title: work.title || "",
      year: work.publication_year || "",
      doi: work.doi || "",
      venue: work.primary_location && work.primary_location.source && work.primary_location.source.display_name || "",
      citedByCount: work.cited_by_count,
      type: work.type || ""
    };
  },

  getGMNConfig() {
    const read = (key) => {
      const value = Zotero.Prefs.get(`extensions.zotero.aidea.${key}`, true);
      return typeof value === "string" ? value.trim() : "";
    };
    return {
      apiBase: read("apiBase"),
      apiKey: read("apiKey"),
      model: read("model") || "gpt-5.4"
    };
  },

  resolveAIEndpoint(apiBase) {
    const base = String(apiBase || "").replace(/\/+$/, "");
    if (base.endsWith("/responses")) return { type: "responses", url: base };
    if (base.endsWith("/chat/completions")) return { type: "chat", url: base };
    if (base.endsWith("/v1")) return { type: "responses", url: `${base}/responses` };
    return { type: "chat", url: `${base}/chat/completions` };
  },

  prepareProfileFactsForGMN(facts) {
    return {
      zoteroItem: facts.zoteroItem,
      work: facts.work,
      authors: (facts.authors || []).map((author) => {
        const { selection, representativeWorks, semanticScholar, ...profile } = author;
        return {
          ...profile,
          semanticScholar: semanticScholar ? {
            authorID: semanticScholar.authorID,
            affiliations: semanticScholar.affiliations,
            homepage: semanticScholar.homepage,
            paperCount: semanticScholar.paperCount,
            citationCount: semanticScholar.citationCount,
            hIndex: semanticScholar.hIndex
          } : null,
          googleScholar: profile.googleScholar ? {
            name: profile.googleScholar.name,
            affiliation: profile.googleScholar.affiliation,
            interests: profile.googleScholar.interests,
            citedby: profile.googleScholar.citedby,
            hIndex: profile.googleScholar.hIndex,
            i10Index: profile.googleScholar.i10Index,
            homepage: profile.googleScholar.homepage,
            scholarID: profile.googleScholar.scholarID
          } : null
        };
      })
    };
  },

  async summarizeWithGMN(facts) {
    const config = this.getGMNConfig();
    if (!config.apiBase || !config.apiKey || !config.model) {
      throw new Error("缺少 AIdea/GMN API 配置。请先确认 AIdea 插件里有 API URL、API key 和模型。");
    }

    const instructions = [
      "最高优先级：输出“老师/课题组画像”，不要讲通讯作者是怎么识别出来的。",
      "不要出现“识别依据”“PMC”“JATS”“PDF 文本”“OpenAlex 标记”“候选”“启发式”等过程性表述；除非确实无法确定姓名，否则直接称为“老师”或“通讯作者”。",
      "不要写代表作、代表论文或逐篇论文清单，避免内容杂乱。",
      "可以结合模型已知的公开学术常识来补全知名学者画像，例如作者姓名、机构、研究方向和领域地位；但不要编造不确定事实。",
      "能确定的信息就写，不能确定的信息直接省略，不要写“未找到”“未提供”“未知”“无法确认”“中文名未确定”等占位句。",
      "如果作者是中国学者并且常见中文姓名明确，优先使用中文姓名；不明确时直接使用原始英文署名，不要硬翻译。",
      "用户最关心：哪位老师、主要机构、主要研究方向、h-index/引用/论文数、与本文的关系。",
      "格式固定：第一行用一句话概括；然后用短项目列出：姓名与单位、研究方向、学术影响、与本文关系、备注。",
      "单位写到学校、研究所或公司级别即可，不需要强行细分学院、中心、课题组或部门。",
      "如果输入里有 googleScholar 字段，h-index、引用数、研究兴趣和机构优先参考 googleScholar；没有该字段时直接忽略，不要提 Google Scholar 抓取失败。",
      "OpenAlex 和 Semantic Scholar 只作为参考数据；如果数值明显不可信或信息冲突，可以模糊写“约”或省略，不要用它们覆盖明显常识。",
      "h-index 如果有可靠数值就写；没有可靠数值就省略 h-index，不要解释为什么没有。",
      "你是 Zotero 里的科研助理，任务是为用户整理论文通讯作者老师的学术画像。",
      "输出要像给科研新人看的简明背景介绍，而不是数据库字段汇总。",
      "输出中文，适合放在 Zotero 侧边栏。保持紧凑，优先给用户快速判断这位老师是谁、在哪、做什么、为什么与本文相关。",
    ].join("\n");

    const input = `论文和作者事实如下：\n\n${JSON.stringify(this.prepareProfileFactsForGMN(facts), null, 2)}`;
    const endpoint = this.resolveAIEndpoint(config.apiBase);
    const body = endpoint.type === "responses" ? {
      model: config.model,
      instructions,
      input,
      max_output_tokens: 1200,
      stream: true
    } : {
      model: config.model,
      messages: [
        { role: "system", content: instructions },
        { role: "user", content: input }
      ],
      max_tokens: 1200,
      temperature: 0.2,
      stream: true
    };

    Zotero.debug("AuthorProfiles: calling GMN with stream=true");
    const text = await this.fetchAIText(endpoint.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    }, endpoint.type);
    return String(text || "").trim() || "GMN 没有返回可显示文本。";
  },

  async fetchAIText(url, options = {}, endpointType = "responses") {
    const response = await fetch(url, {
      ...options,
      headers: {
        Accept: "text/event-stream, application/json",
        ...(options.headers || {})
      }
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`HTTP ${response.status}: ${text.slice(0, 240)}`);
    }

    const contentType = response.headers && response.headers.get
      ? String(response.headers.get("content-type") || "")
      : "";
    if (!response.body || !response.body.getReader || !/event-stream|stream/i.test(contentType)) {
      const raw = await response.text();
      try {
        const data = JSON.parse(raw);
        return endpointType === "responses"
          ? this.extractResponsesText(data)
          : this.extractChatText(data);
      }
      catch (_err) {
        return raw;
      }
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let streamedText = "";
    let finalText = "";

    const processLine = (line) => {
      const trimmed = String(line || "").trim();
      if (!trimmed || !trimmed.startsWith("data:")) return;
      const payload = trimmed.replace(/^data:\s*/, "");
      if (!payload || payload === "[DONE]") return;
      let data;
      try {
        data = JSON.parse(payload);
      }
      catch (_err) {
        return;
      }
      const piece = this.extractAIStreamPiece(data, endpointType);
      if (piece.delta) streamedText += piece.delta;
      if (piece.final) finalText = piece.final;
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) {
        processLine(line);
      }
    }
    buffer += decoder.decode();
    for (const line of buffer.split(/\r?\n/)) {
      processLine(line);
    }
    return streamedText || finalText;
  },

  extractAIStreamPiece(data, endpointType = "responses") {
    if (!data) return { delta: "", final: "" };
    if (typeof data.delta === "string") {
      return { delta: data.delta, final: "" };
    }
    if (typeof data.text === "string" && /delta$/i.test(String(data.type || ""))) {
      return { delta: data.text, final: "" };
    }
    const choice = Array.isArray(data.choices) ? data.choices[0] : null;
    if (choice && choice.delta && typeof choice.delta.content === "string") {
      return { delta: choice.delta.content, final: "" };
    }
    if (choice && typeof choice.text === "string") {
      return { delta: choice.text, final: "" };
    }
    if (choice && choice.message && typeof choice.message.content === "string") {
      return { delta: "", final: choice.message.content };
    }
    if (data.type === "response.output_text.done" && typeof data.text === "string") {
      return { delta: "", final: data.text };
    }
    if (data.type === "response.completed" && data.response) {
      return { delta: "", final: this.extractResponsesText(data.response) };
    }
    if (endpointType === "responses") {
      return { delta: "", final: this.extractResponsesText(data) };
    }
    return { delta: "", final: this.extractChatText(data) };
  },

  extractChatText(data) {
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    return choice && choice.message && choice.message.content || "";
  },

  extractResponsesText(data) {
    if (data && data.output_text) return data.output_text;
    const output = Array.isArray(data && data.output) ? data.output : [];
    const texts = [];
    for (const item of output) {
      for (const part of item.content || []) {
        if (part && part.text) texts.push(part.text);
      }
    }
    return texts.join("\n\n");
  },

  async findCacheNote(parentItem, options = {}) {
    if (!parentItem || !parentItem.getNotes) return null;
    const anyVersion = Boolean(options.anyVersion);
    const notes = Zotero.Items.get(parentItem.getNotes()) || [];
    return notes.find((note) => {
      if (!note || !note.isNote || !note.isNote()) return false;
      const noteHTML = note.getNote ? note.getNote() : "";
      if (noteHTML.includes(this.cacheMarker)) return true;
      if (!anyVersion) return false;
      return (note.hasTag && note.hasTag(this.cacheTag)) || noteHTML.includes("zotero-author-profile-cache-");
    }) || null;
  },

  async getCachedProfile(parentItem) {
    let note = await this.findCacheNote(parentItem);
    if (!note) {
      note = await this.findCacheNote(parentItem, { anyVersion: true });
      if (note) {
        Zotero.debug(`AuthorProfiles: loaded legacy cached profile, item=${parentItem && parentItem.id ? parentItem.id : "unknown"}`);
      }
    }
    if (!note) return null;
    return this.parseCacheNote(note.getNote());
  },

  parseCacheNote(noteHTML) {
    const markdown = this.extractHiddenBlock(noteHTML, "markdown") || this.htmlToText(noteHTML);
    const metaRaw = this.extractHiddenBlock(noteHTML, "metadata");
    let meta = {};
    try {
      meta = metaRaw ? JSON.parse(metaRaw) : {};
    }
    catch (_err) {
      meta = {};
    }
    return {
      generatedAt: meta.generatedAt || "",
      authors: meta.authors || "",
      markdown,
      summary: markdown.split("\n").find(Boolean) || "已生成"
    };
  },

  extractHiddenBlock(html, type) {
    const re = new RegExp(`<pre[^>]+data-zotero-author-profile-${type}=["']true["'][^>]*>([\\s\\S]*?)<\\/pre>`, "i");
    const match = String(html || "").match(re);
    return match ? this.unescapeHTML(match[1]).trim() : "";
  },

  async saveCacheNote(parentItem, cache) {
    let note = await this.findCacheNote(parentItem, { anyVersion: true });
    if (!note) {
      note = new Zotero.Item("note");
      note.libraryID = parentItem.libraryID;
      note.parentID = parentItem.id;
    }
    const meta = {
      generatedAt: cache.generatedAt,
      authors: cache.authors,
      marker: this.cacheMarker
    };
    const html = [
      `<h2>${this.escapeHTML(this.cacheTag)}</h2>`,
      `<p><strong>生成时间：</strong>${this.escapeHTML(cache.generatedAt)}</p>`,
      `<div>${this.markdownToHTML(cache.markdown)}</div>`,
      `<hr/>`,
      `<p><strong>数据来源：</strong>OpenAlex / Semantic Scholar / GMN</p>`,
      `<pre data-zotero-author-profile-markdown="true" style="display:none">${this.escapeHTML(cache.markdown)}</pre>`,
      `<pre data-zotero-author-profile-metadata="true" style="display:none">${this.escapeHTML(JSON.stringify(meta))}</pre>`,
      `<!-- ${this.cacheMarker} -->`
    ].join("\n");
    note.setNote(html);
    note.addTag(this.cacheTag);
    await note.saveTx();
    return note;
  },

  markdownToHTML(markdown) {
    return this.escapeHTML(markdown)
      .replace(/^### (.+)$/gm, "<h3>$1</h3>")
      .replace(/^## (.+)$/gm, "<h2>$1</h2>")
      .replace(/^- (.+)$/gm, "<p>• $1</p>")
      .replace(/\n{2,}/g, "<br/><br/>")
      .replace(/\n/g, "<br/>");
  },

  htmlToText(html) {
    return this.unescapeHTML(String(html || "")
      .replace(/<pre[^>]*data-zotero-author-profile-[^>]*>[\s\S]*?<\/pre>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/\n{3,}/g, "\n\n"))
      .trim();
  },

  escapeHTML(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  },

  unescapeHTML(value) {
    return String(value || "")
      .replace(/&quot;/g, "\"")
      .replace(/&gt;/g, ">")
      .replace(/&lt;/g, "<")
      .replace(/&amp;/g, "&");
  }
};

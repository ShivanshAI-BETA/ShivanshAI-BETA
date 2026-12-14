/* =========================================================
   ShivanshAI — writing tools page

   Clever's public API is not open yet, so this page embeds
   their free AI Detector and AI Humanizer widgets. Widget IDs
   live in clever-config.js. The widget itself renders in a
   cross-origin iframe and keeps its own branding visible.
   ========================================================= */

(function () {
  const CONFIG = window.SHIVANSHAI_CLEVER || {};
  const SCRIPT_SRC = "https://widgets.cleverhumanizer.ai/widget.js";

  const IDS = {
    detector: String(CONFIG.detectorWidgetId || "").trim(),
    humanizer: String(CONFIG.humanizerWidgetId || "").trim(),
  };

  const COPY = {
    detector: {
      title: "AI Detector",
      sub: "See how much of a draft reads as machine-written.",
      note:
        "Detection is an estimate, not proof. Text you submit is processed by Clever AI under their terms and privacy policy.",
    },
    humanizer: {
      title: "AI Humanizer",
      sub: "Rewrite a passage into natural, clear, human-sounding prose.",
      note:
        "Humanizing rewrites the text you submit. Text is processed by Clever AI under their terms and privacy policy.",
    },
  };

  const state = { tool: "detector" };

  const els = {
    themeBtn: document.getElementById("toolsThemeBtn"),
    mount: document.getElementById("cleverMount"),
    setup: document.getElementById("toolsSetup"),
    setupDev: document.getElementById("toolsSetupDev"),
    setupGeneric: document.getElementById("toolsSetupGeneric"),
    missing: document.getElementById("toolsMissing"),
    title: document.getElementById("toolsTitle"),
    sub: document.getElementById("toolsSub"),
    note: document.getElementById("toolsNote"),
    tabs: Array.from(document.querySelectorAll(".tools-tab[data-tool]")),
  };

  const validId = (id) => /^[a-f0-9]{32}$/i.test(id);

  const isLocalHost = () =>
    /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname) ||
    window.location.hostname.endsWith(".local");

  function currentTheme() {
    return document.documentElement.dataset.theme === "light" ? "light" : "dark";
  }

  function setTheme(theme) {
    if (window.SHIVANSHAI_PREFS?.setTheme) {
      window.SHIVANSHAI_PREFS.setTheme(theme);
    } else {
      document.documentElement.dataset.theme = theme;
      try { localStorage.setItem("shivanshai.theme", theme); } catch { /* storage unavailable */ }
    }
  }

  function updateTabs() {
    els.tabs.forEach((tab) => {
      const active = tab.dataset.tool === state.tool;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    });
  }

  function showSetup() {
    els.mount.replaceChildren();
    els.mount.hidden = true;
    els.setup.hidden = false;
    els.note.hidden = true;

    const local = isLocalHost();
    if (els.setupDev) els.setupDev.hidden = !local;
    if (els.setupGeneric) els.setupGeneric.hidden = local;

    const missing = [];
    if (!validId(IDS.detector)) missing.push("AI Detector");
    if (!validId(IDS.humanizer)) missing.push("AI Humanizer");
    els.missing.textContent =
      local && missing.length
        ? `Not connected yet: ${missing.join(" and ")} widget ${missing.length > 1 ? "IDs" : "ID"}.`
        : "";
  }

  function loadWidgetScript() {
    document.querySelectorAll("script[data-clever-loader]").forEach((node) => node.remove());

    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.dataset.cleverLoader = "true";
    script.onerror = () => {
      els.mount.replaceChildren();
      els.mount.hidden = true;
      els.setup.hidden = false;
      els.note.hidden = true;
      els.missing.textContent =
        "The Clever widget script could not load. Check your connection or an extension blocking third-party scripts.";
    };
    document.body.appendChild(script);
  }

  function mount() {
    const copy = COPY[state.tool];
    els.title.textContent = copy.title;
    els.sub.textContent = copy.sub;
    els.note.textContent = copy.note;

    const id = IDS[state.tool];
    if (!validId(id)) {
      showSetup();
      return;
    }

    els.setup.hidden = true;
    els.note.hidden = false;
    els.mount.hidden = false;
    els.mount.replaceChildren();

    const node = document.createElement("div");
    node.dataset.cleverWidget = id;
    node.dataset.theme = currentTheme();
    els.mount.appendChild(node);

    loadWidgetScript();
  }

  function select(tool, push = true) {
    if (!COPY[tool] || tool === state.tool) return;
    state.tool = tool;
    updateTabs();
    mount();

    if (push) {
      const url = new URL(window.location.href);
      url.searchParams.set("tool", tool);
      history.replaceState(null, "", url);
    }
  }

  function init() {
    const prefs = window.SHIVANSHAI_PREFS;
    const saved = prefs?.getTheme?.();
    if (saved) prefs.applyTheme(saved);
    else if (window.matchMedia("(prefers-color-scheme: light)").matches) {
      document.documentElement.dataset.theme = "dark";
    }

    const requested = new URLSearchParams(window.location.search).get("tool");
    if (requested && COPY[requested]) state.tool = requested;

    updateTabs();
    mount();

    els.tabs.forEach((tab) => {
      tab.addEventListener("click", () => select(tab.dataset.tool));
      tab.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const index = els.tabs.indexOf(tab);
        const next = els.tabs[(index + (event.key === "ArrowRight" ? 1 : -1) + els.tabs.length) % els.tabs.length];
        next.focus();
        select(next.dataset.tool);
      });
    });

    els.themeBtn?.addEventListener("click", () => {
      setTheme(currentTheme() === "dark" ? "light" : "dark");
      mount();
    });

    window.addEventListener("storage", (event) => {
      if (!event.key || !event.key.startsWith("shivanshai.theme")) return;
      if (event.newValue === "light" || event.newValue === "dark") {
        document.documentElement.dataset.theme = event.newValue;
        mount();
      }
    });
  }

  init();
})();

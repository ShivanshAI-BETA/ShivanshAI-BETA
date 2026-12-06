/* =========================================================
   ShivanshAI — theme + device preferences

   Signed in: the theme lives on the account (profiles.theme)
   so it follows you to any device. Guest: it lives in
   localStorage under this browser's device id.
   ========================================================= */

(function () {
  const DEVICE_KEY = "shivanshai.device.v1";
  const LEGACY_THEME_KEY = "shivanshai.theme";
  const VALID = new Set(["dark", "light"]);

  function read(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  function write(key, value) {
    try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
  }

  function newDeviceId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return "dev-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function getDeviceId() {
    let id = read(DEVICE_KEY);
    if (!id) {
      id = newDeviceId();
      write(DEVICE_KEY, id);
    }
    return id;
  }

  const deviceId = getDeviceId();
  const themeKey = "shivanshai.theme." + deviceId;

  function saveLocal(theme) {
    if (!VALID.has(theme)) return;
    write(themeKey, theme);
    // Pages that only read the plain key (the share reader) still follow it.
    write(LEGACY_THEME_KEY, theme);
  }

  function getTheme() {
    const scoped = read(themeKey);
    if (VALID.has(scoped)) return scoped;

    // A choice saved before device scoping becomes this device's choice.
    const legacy = read(LEGACY_THEME_KEY);
    if (VALID.has(legacy)) {
      saveLocal(legacy);
      return legacy;
    }
    return null;
  }

  function applyTheme(theme) {
    if (!VALID.has(theme)) return;
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "light" ? "#f2f2f3" : "#050506");
  }

  function accountDb() {
    const db = window.SHIVANSHAI_DB;
    return db?.isReady?.() ? db : null;
  }

  /* If the account already chose a theme, use it. On a first sign-in, push
     this device's choice up so the account starts remembering it. */
  async function syncFromAccount() {
    const db = accountDb();
    if (!db) return;
    try {
      await db.ready();
      if (!db.isSignedIn?.()) return;
      const remote = await db.loadTheme();
      if (remote) {
        saveLocal(remote);
        applyTheme(remote);
      } else {
        const local = getTheme() || document.documentElement.dataset.theme;
        if (local) await db.saveTheme(local);
      }
    } catch (err) {
      console.warn("ShivanshAI theme: account sync failed", err);
    }
  }

  function setTheme(theme) {
    if (!VALID.has(theme)) return;
    saveLocal(theme);
    applyTheme(theme);
    const db = accountDb();
    if (db?.isSignedIn?.()) {
      db.saveTheme(theme).catch((err) =>
        console.warn("ShivanshAI theme: account save failed", err)
      );
    }
  }

  window.SHIVANSHAI_PREFS = { deviceId, getTheme, setTheme, applyTheme, syncFromAccount };
})();

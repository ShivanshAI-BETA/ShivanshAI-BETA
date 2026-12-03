/* =========================================================
   ShivanshAI — landing page
   One room, six scenes, no scrolling. The page is the film.
   ========================================================= */

(function () {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finePointer = window.matchMedia("(pointer: fine)").matches;

  /* Supabase auth links land with a hash. Forward them to the page that
     knows how to read the session before the landing page gets in the way. */
  const hash = window.location.hash || "";
  if (hash.includes("access_token=") || hash.includes("error_description=")) {
    const target = hash.includes("type=recovery") ? "reset.html" : "app.html";
    window.location.replace(target + hash);
    return;
  }

  /* ------------------------- signed-in state ------------------------- */
  let session = null;
  try {
    session = JSON.parse(localStorage.getItem("shivanshai.session.v1") || "null");
  } catch {
    session = null;
  }

  if (session && session.provider) {
    document.querySelectorAll("[data-primary-link]").forEach((link) => {
      link.setAttribute("href", "app.html");
    });
    document.querySelectorAll("[data-primary-label]").forEach((label) => {
      label.textContent = "Open chat";
    });
    const loginLink = document.querySelector("[data-login-link]");
    if (loginLink) {
      loginLink.textContent = "Open chat";
      loginLink.setAttribute("href", "app.html");
    }
  }

  /* ------------------------- header ------------------------- */
  const head = document.getElementById("siteHead");
  const menuBtn = document.getElementById("menuBtn");
  const nav = document.getElementById("siteNav");

  function closeMenu() {
    if (!head) return;
    head.classList.remove("menu-open");
    if (menuBtn) {
      menuBtn.setAttribute("aria-expanded", "false");
      menuBtn.setAttribute("aria-label", "Open menu");
    }
  }

  if (menuBtn && head && nav) {
    menuBtn.addEventListener("click", () => {
      const open = head.classList.toggle("menu-open");
      menuBtn.setAttribute("aria-expanded", String(open));
      menuBtn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    });
    nav.querySelectorAll("a").forEach((link) => link.addEventListener("click", closeMenu));
    document.addEventListener("click", (event) => {
      if (!head.contains(event.target)) closeMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeMenu();
    });
  }

  /* ------------------------- headline words ------------------------- */
  const title = document.querySelector("[data-split]");
  const titleWords = [];
  if (title) {
    const words = title.textContent.trim().split(/\s+/);
    title.textContent = "";
    // A deliberate two-line lockup on desktop; on narrow screens the
    // headline wraps on its own.
    const breakAfter = words.indexOf("to");
    words.forEach((word, index) => {
      const span = document.createElement("span");
      span.className = "w";
      span.textContent = word;
      span.style.setProperty("--w", String(index));
      title.appendChild(span);
      titleWords.push(span);
      if (index === breakAfter) {
        const br = document.createElement("br");
        br.className = "hero-break";
        br.setAttribute("aria-hidden", "true");
        title.appendChild(br);
      }
      if (index < words.length - 1) title.appendChild(document.createTextNode(" "));
    });
  }

  function playTitle() {
    if (!title || reducedMotion) return;
    title.classList.remove("ready");
    void title.offsetWidth;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => title.classList.add("ready"));
    });
  }

  playTitle();

  /* ------------------------- typewriter ------------------------- */
  const typingLines = [...document.querySelectorAll(".type-line")];
  const typingTimers = new WeakMap();

  typingLines.forEach((line) => {
    if (!line.dataset.type) line.dataset.type = line.textContent.trim();
  });

  function stopTyping(line) {
    const timer = typingTimers.get(line);
    if (timer) window.clearTimeout(timer);
    typingTimers.delete(line);
  }

  function typeLine(line) {
    const fullText = line.dataset.type || "";
    stopTyping(line);
    line.classList.remove("typed");

    if (!fullText) return;

    if (reducedMotion) {
      line.textContent = fullText;
      line.classList.add("typed");
      return;
    }

    line.textContent = "";
    let index = 0;

    const tick = () => {
      index += 1;
      line.textContent = fullText.slice(0, index);
      if (index < fullText.length) {
        const timer = window.setTimeout(tick, 15 + Math.random() * 19);
        typingTimers.set(line, timer);
      } else {
        line.classList.add("typed");
        typingTimers.delete(line);
      }
    };

    const timer = window.setTimeout(tick, 620);
    typingTimers.set(line, timer);
  }

  /* ------------------------- rotating live line ------------------------- */
  const nowWords = [...document.querySelectorAll("#nowWords .now-word")];
  if (nowWords.length > 1 && !reducedMotion) {
    let current = 0;
    window.setInterval(() => {
      if (document.hidden) return;
      const outgoing = nowWords[current];
      current = (current + 1) % nowWords.length;
      const incoming = nowWords[current];
      outgoing.classList.remove("is-on");
      outgoing.classList.add("is-out");
      incoming.classList.remove("is-out");
      void incoming.offsetWidth;
      incoming.classList.add("is-on");
      window.setTimeout(() => outgoing.classList.remove("is-out"), 600);
    }, 3400);
  }

  /* ------------------------- the room (canvas) ------------------------- */
  const canvas = document.getElementById("scene");
  const ctx = canvas && canvas.getContext("2d");
  const lamp = document.getElementById("sceneLamp");

  let camTarget = 0;
  let camOffset = 0;
  let paintRoom = () => {};

  if (canvas && ctx) {
    const SPACING = 3.2;
    const CAM_Y = 1.35;
    const HORIZON = 0.40;
    const FRAME_MS = 1000 / 30;

    let W = 0;
    let H = 0;
    let dpr = 1;
    let focal = 800;
    let horizonY = 400;
    let gridFade = null;

    const pointer = { x: 0, y: 0, active: false };
    let lastPaint = 0;
    let clock = 0;

    const dust = [];
    const DUST_COUNT = window.innerWidth < 720 ? 44 : 72;
    for (let i = 0; i < DUST_COUNT; i += 1) {
      dust.push({
        x: (Math.random() - 0.5) * 26,
        y: Math.random() * 4.2,
        z: Math.random() * 90,
        drift: 0.12 + Math.random() * 0.4,
        warm: Math.random() > 0.72,
      });
    }

    function buildGradients() {
      // Erases the grid into transparency toward the horizon.
      gridFade = ctx.createLinearGradient(0, horizonY - 2, 0, horizonY + H * 0.28);
      gridFade.addColorStop(0, "rgba(0, 0, 0, 1)");
      gridFade.addColorStop(0.55, "rgba(0, 0, 0, .45)");
      gridFade.addColorStop(1, "rgba(0, 0, 0, 0)");
    }

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const px = window.innerWidth * window.innerHeight * dpr * dpr;
      if (px > 2.2e6) dpr = Math.max(1, dpr * Math.sqrt(2.2e6 / px));
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      canvas.style.width = W + "px";
      canvas.style.height = H + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      focal = H * 0.92;
      horizonY = H * HORIZON;
      if (!pointer.active) {
        pointer.x = W * 0.56;
        pointer.y = H * 0.44;
        if (lamp) lamp.style.transform = `translate3d(${pointer.x - 300}px, ${pointer.y - 300}px, 0)`;
      }
      buildGradients();
      draw();
    }

    function project(x, y, z) {
      const s = focal / z;
      return { x: W * 0.5 + x * s, y: horizonY + (CAM_Y - y) * s, s };
    }

    function drawGrid() {
      const t = clock;
      const camZ = clock * 0.42 + camOffset;
      const yaw = reducedMotion ? 0 : Math.sin(t * 0.09) * 0.012;
      const sway = reducedMotion ? 0 : Math.sin(t * 0.13) * 0.5;

      const cos = Math.cos(yaw);
      const sin = Math.sin(yaw);
      const rotateX = (x, z) => x * cos - z * sin;
      const rotateZ = (x, z) => x * sin + z * cos;

      ctx.lineWidth = 1;

      // Lines running away from the viewer.
      ctx.beginPath();
      for (let i = -10; i <= 10; i += 1) {
        const x = i * SPACING + sway;
        const near = project(rotateX(x, 2.2), 0, rotateZ(x, 2.2));
        const far = project(rotateX(x, 92), 0, rotateZ(x, 92));
        if (near.y < horizonY) continue;
        ctx.moveTo(near.x, near.y);
        ctx.lineTo(far.x, far.y);
      }
      ctx.strokeStyle = "rgba(242, 235, 221, .12)";
      ctx.stroke();

      ctx.beginPath();
      for (let i = -16; i <= 16; i += 1) {
        if (Math.abs(i) <= 10) continue;
        const x = i * SPACING + sway;
        const near = project(rotateX(x, 2.2), 0, rotateZ(x, 2.2));
        const far = project(rotateX(x, 92), 0, rotateZ(x, 92));
        if (near.y < horizonY) continue;
        ctx.moveTo(near.x, near.y);
        ctx.lineTo(far.x, far.y);
      }
      ctx.strokeStyle = "rgba(242, 235, 221, .055)";
      ctx.stroke();

      // Lines crossing the floor, sliding toward the camera.
      const offset = camZ % SPACING;
      ctx.beginPath();
      for (let k = 0; k < 30; k += 1) {
        const z = 1.6 + k * SPACING - offset;
        if (z < 1.4) continue;
        const left = project(rotateX(-62 + sway, z), 0, rotateZ(-62 + sway, z));
        const right = project(rotateX(62 + sway, z), 0, rotateZ(62 + sway, z));
        if (Math.min(left.y, right.y) < horizonY) continue;
        ctx.moveTo(left.x, left.y);
        ctx.lineTo(right.x, right.y);
      }
      ctx.strokeStyle = "rgba(242, 235, 221, .1)";
      ctx.stroke();

      // Warm the floor lines nearest the lamp.
      ctx.beginPath();
      for (let k = 0; k < 7; k += 1) {
        const z = 1.6 + k * SPACING - offset;
        if (z < 1.4) continue;
        const left = project(rotateX(-62 + sway, z), 0, rotateZ(-62 + sway, z));
        const right = project(rotateX(62 + sway, z), 0, rotateZ(62 + sway, z));
        if (Math.min(left.y, right.y) < horizonY) continue;
        ctx.moveTo(left.x, left.y);
        ctx.lineTo(right.x, right.y);
      }
      ctx.strokeStyle = "rgba(224, 164, 88, .09)";
      ctx.stroke();

      // Erase toward the horizon so the floor melts into the lamp light.
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = gridFade;
      ctx.fillRect(0, horizonY - 2, W, H * 0.28);
      ctx.globalCompositeOperation = "source-over";
    }

    function drawDust() {
      const t = clock;
      const camZ = clock * 0.42 + camOffset;
      ctx.globalCompositeOperation = "lighter";
      for (const mote of dust) {
        let z = mote.z - camZ * 0.55;
        if (!reducedMotion) z += Math.sin(t * mote.drift + mote.z) * 0.6;
        z = ((z % 90) + 90) % 90;
        if (z < 2) continue;
        const y = mote.y + (reducedMotion ? 0 : Math.sin(t * mote.drift * 0.7 + mote.x) * 0.25);
        const p = project(mote.x, y, z);
        if (p.y > H + 20 || p.y < -20) continue;
        const fade = Math.max(0, 1 - z / 90);
        const r = Math.max(0.45, p.s * 0.016);
        const alpha = 0.38 * fade * fade;
        ctx.fillStyle = mote.warm
          ? `rgba(224, 164, 88, ${alpha})`
          : `rgba(242, 235, 221, ${alpha})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = "source-over";
    }

    function draw() {
      ctx.clearRect(0, 0, W, H);
      drawGrid();
      drawDust();
    }

    paintRoom = draw;

    let frame = 0;
    let running = true;

    function loop(now) {
      if (!running) return;
      frame = window.requestAnimationFrame(loop);
      camOffset += (camTarget - camOffset) * 0.045;
      if (now - lastPaint < FRAME_MS) return;
      const dt = lastPaint ? Math.min(now - lastPaint, 120) : 0;
      lastPaint = now;
      clock += dt / 1000;
      draw();
    }

    window.addEventListener("resize", () => {
      window.clearTimeout(resize._t);
      resize._t = window.setTimeout(resize, 120);
    });

    window.addEventListener("pointermove", (event) => {
      if (!finePointer) return;
      pointer.active = true;
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      if (lamp) {
        lamp.style.transform = `translate3d(${(pointer.x - 300).toFixed(1)}px, ${(pointer.y - 300).toFixed(1)}px, 0)`;
      }
    }, { passive: true });

    document.addEventListener("visibilitychange", () => {
      running = !document.hidden;
      if (running) {
        lastPaint = 0;
        frame = window.requestAnimationFrame(loop);
      } else {
        window.cancelAnimationFrame(frame);
      }
    });

    resize();

    if (reducedMotion) {
      draw();
    } else {
      frame = window.requestAnimationFrame(loop);
    }
  }

  /* =========================================================
     The scene engine
     ========================================================= */
  const scenes = [...document.querySelectorAll(".scene")];
  const total = scenes.length;
  const durations = [9000, 8000, 9500, 8000, 7500, 10000];
  const dots = [...document.querySelectorAll(".scene-dot")];
  const sceneNum = document.getElementById("sceneNum");
  const sceneLabel = document.getElementById("sceneLabel");
  const status = document.getElementById("sceneStatus");
  const timelineBar = document.getElementById("timelineBar");
  const pauseBtn = document.getElementById("scenePause");
  const prevBtn = document.getElementById("prevScene");
  const nextBtn = document.getElementById("nextScene");
  const stage = document.getElementById("stage");
  const legalModal = document.getElementById("legalModal");
  const navLinks = [...document.querySelectorAll(".site-nav a[data-go]")];

  let current = -1;
  let elapsed = 0;
  let lastTick = performance.now();
  let paused = reducedMotion;
  let leavingTimer = 0;

  if (!total) return;

  const indexOfScene = (id) => scenes.findIndex((scene) => scene.dataset.scene === id || scene.id === id);

  function sceneDuration(i) {
    return durations[i] || 8000;
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function isModalOpen() {
    return !!(legalModal && legalModal.open);
  }

  function updateUI() {
    const scene = scenes[current];
    if (!scene) return;
    const label = scene.dataset.label || "";

    if (sceneNum) sceneNum.textContent = pad(current + 1);
    if (sceneLabel) sceneLabel.textContent = label;

    dots.forEach((dot, i) => {
      const on = i === current;
      dot.classList.toggle("is-active", on);
      if (on) dot.setAttribute("aria-current", "true");
      else dot.removeAttribute("aria-current");
    });

    navLinks.forEach((link) => {
      const on = link.dataset.go === scene.dataset.scene;
      link.classList.toggle("is-active", on);
      if (on) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    });

    if (prevBtn) prevBtn.disabled = current === 0;
    if (nextBtn) nextBtn.disabled = current === total - 1;

    if (status) status.textContent = `Scene ${current + 1} of ${total}: ${label}`;
  }

  function setPaused(value, announce) {
    paused = value;
    if (pauseBtn) {
      pauseBtn.dataset.paused = String(value);
      pauseBtn.setAttribute("aria-pressed", String(value));
      pauseBtn.setAttribute("aria-label", value ? "Play auto-advance" : "Pause auto-advance");
    }
    if (!value) lastTick = performance.now();
    if (announce && status) {
      status.textContent = value ? "Auto-advance paused" : "Auto-advance playing";
    }
  }

  function goTo(next, options = {}) {
    const wrap = options.wrap !== false;
    if (wrap) next = ((next % total) + total) % total;
    else next = Math.max(0, Math.min(total - 1, next));

    if (next === current) {
      elapsed = 0;
      return;
    }

    const previous = current;
    const forward = previous === -1 || next > previous || (previous === total - 1 && next === 0);

    if (stage) stage.dataset.dir = forward ? "fwd" : "back";

    scenes.forEach((scene, i) => {
      const on = i === next;
      if (on) scene.classList.remove("is-leaving");
      scene.classList.toggle("is-active", on);
      scene.setAttribute("aria-hidden", String(!on));
      scene.inert = !on;
      if (!on && i === previous) scene.classList.add("is-leaving");
    });

    window.clearTimeout(leavingTimer);
    const previousEl = previous >= 0 ? scenes[previous] : null;
    if (previousEl) {
      leavingTimer = window.setTimeout(() => previousEl.classList.remove("is-leaving"), 650);
    }

    current = next;
    elapsed = 0;
    lastTick = performance.now();
    camTarget = current * 15;

    updateUI();

    // Every scene retypes its own lines when it arrives.
    scenes[current].querySelectorAll(".type-line").forEach(typeLine);

    if (current === 0) playTitle();

    if (options.hash !== false) {
      const id = scenes[current].dataset.scene;
      try {
        history.replaceState(null, "", "#" + id);
      } catch {
        /* file:// or sandboxed contexts */
      }
    }

    if (reducedMotion) paintRoom();
  }

  function nextScene() {
    if (current >= total - 1) return;
    setPaused(true);
    goTo(current + 1);
  }

  function prevScene() {
    if (current <= 0) return;
    setPaused(true);
    goTo(current - 1);
  }

  if (nextBtn) nextBtn.addEventListener("click", nextScene);
  if (prevBtn) prevBtn.addEventListener("click", prevScene);

  if (pauseBtn) {
    pauseBtn.addEventListener("click", () => setPaused(!paused, true));
  }

  // Any control that navigates by name.
  document.querySelectorAll("[data-go]").forEach((el) => {
    el.addEventListener("click", (event) => {
      const target = indexOfScene(el.dataset.go);
      if (target === -1) return;
      event.preventDefault();
      closeMenu();
      setPaused(true);
      goTo(target);
    });
  });

  /* ------------------------- input: wheel ------------------------- */
  let wheelAccum = 0;
  let wheelReset = 0;
  let wheelLock = 0;

  window.addEventListener("wheel", (event) => {
    if (isModalOpen() || total < 2) return;
    if (event.ctrlKey) return;

    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (!delta) return;
    if (event.cancelable) event.preventDefault();

    const now = performance.now();
    if (now < wheelLock) return;

    wheelAccum += delta;
    window.clearTimeout(wheelReset);
    wheelReset = window.setTimeout(() => { wheelAccum = 0; }, 200);

    if (Math.abs(wheelAccum) > 55) {
      wheelAccum = 0;
      wheelLock = now + 900;
      setPaused(true);
      goTo(current + (delta > 0 ? 1 : -1), { wrap: false });
    }
  }, { passive: false });

  /* ------------------------- input: touch ------------------------- */
  let touchStart = null;

  window.addEventListener("touchstart", (event) => {
    if (isModalOpen() || event.touches.length !== 1) {
      touchStart = null;
      return;
    }
    const touch = event.touches[0];
    touchStart = { x: touch.clientX, y: touch.clientY, t: performance.now() };
  }, { passive: true });

  window.addEventListener("touchend", (event) => {
    if (!touchStart || isModalOpen()) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - touchStart.x;
    const dy = touch.clientY - touchStart.y;
    const dt = performance.now() - touchStart.t;
    touchStart = null;

    if (dt > 900) return;
    const horizontal = Math.abs(dx) > Math.abs(dy);
    const main = horizontal ? dx : dy;
    if (Math.abs(main) < 46) return;

    setPaused(true);
    const forward = horizontal ? main < 0 : main < 0;
    goTo(current + (forward ? 1 : -1), { wrap: false });
  }, { passive: true });

  /* ------------------------- input: keyboard ------------------------- */
  window.addEventListener("keydown", (event) => {
    if (isModalOpen()) return;

    const target = event.target;
    if (target && target.closest && target.closest("input, textarea, select, [contenteditable='true']")) return;

    const key = event.key;

    if (key === " " && target && target.closest && target.closest("a, button")) return;

    if (key === "ArrowRight" || key === "ArrowDown" || key === "PageDown" || (key === " " && !event.shiftKey)) {
      event.preventDefault();
      if (current < total - 1) nextScene();
      return;
    }

    if (key === "ArrowLeft" || key === "ArrowUp" || key === "PageUp" || (key === " " && event.shiftKey)) {
      event.preventDefault();
      if (current > 0) prevScene();
      return;
    }

    if (key === "Home") {
      event.preventDefault();
      setPaused(true);
      goTo(0);
      return;
    }

    if (key === "End") {
      event.preventDefault();
      setPaused(true);
      goTo(total - 1);
      return;
    }

    if (/^[1-6]$/.test(key)) {
      const targetScene = Number(key) - 1;
      if (targetScene < total) {
        event.preventDefault();
        setPaused(true);
        goTo(targetScene);
      }
    }
  });

  /* ------------------------- hash routing ------------------------- */
  function sceneFromHash() {
    const id = (window.location.hash || "").replace(/^#/, "");
    if (!id || id.includes("=")) return -1;
    return indexOfScene(id);
  }

  const initial = sceneFromHash();
  goTo(initial >= 0 ? initial : 0, { hash: false });
  setPaused(reducedMotion);

  window.addEventListener("hashchange", () => {
    const target = sceneFromHash();
    if (target >= 0 && target !== current) {
      setPaused(true);
      goTo(target, { hash: false });
    }
  });

  /* ------------------------- auto-advance ------------------------- */
  function tick(now) {
    window.requestAnimationFrame(tick);

    const dt = Math.min(now - lastTick, 120);
    lastTick = now;

    if (!paused && !document.hidden && !isModalOpen()) {
      elapsed += dt;
      const duration = sceneDuration(current);

      if (elapsed >= duration && current < total - 1) {
        goTo(current + 1);
      } else if (timelineBar) {
        const progress = Math.min(1, elapsed / duration);
        timelineBar.style.width = (progress * 100).toFixed(2) + "%";
      }
    }

    if (current === total - 1 && timelineBar && elapsed >= sceneDuration(current)) {
      timelineBar.style.width = "100%";
    }
  }

  window.requestAnimationFrame(tick);

  /* ------------------------- legal modal pause ------------------------- */
  if (legalModal) {
    const syncModal = () => {
      if (legalModal.open) setPaused(true);
    };
    legalModal.addEventListener("toggle", syncModal);
    legalModal.addEventListener("close", () => setPaused(true));
  }

  /* ------------------------- thread tilt ------------------------- */
  const tiltHost = document.querySelector("[data-tilt]");
  if (tiltHost && finePointer && !reducedMotion) {
    const card = tiltHost.querySelector(".thread");
    if (card) {
      tiltHost.addEventListener("pointermove", (event) => {
        const rect = tiltHost.getBoundingClientRect();
        const px = (event.clientX - rect.left) / rect.width;
        const py = (event.clientY - rect.top) / rect.height;
        card.style.setProperty("--rx", ((0.5 - py) * 5).toFixed(2) + "deg");
        card.style.setProperty("--ry", ((px - 0.5) * 6).toFixed(2) + "deg");
        card.style.setProperty("--mx", (px * 100).toFixed(1) + "%");
        card.style.setProperty("--my", (py * 100).toFixed(1) + "%");
      });
      tiltHost.addEventListener("pointerleave", () => {
        card.style.setProperty("--rx", "0deg");
        card.style.setProperty("--ry", "0deg");
      });
    }
  }

  /* ------------------------- magnetic buttons ------------------------- */
  if (finePointer && !reducedMotion) {
    document.querySelectorAll("[data-magnetic]").forEach((button) => {
      button.addEventListener("pointermove", (event) => {
        const rect = button.getBoundingClientRect();
        const dx = event.clientX - (rect.left + rect.width / 2);
        const dy = event.clientY - (rect.top + rect.height / 2);
        button.style.transform = `translate(${(dx * 0.12).toFixed(1)}px, ${(dy * 0.18).toFixed(1)}px)`;
      });
      button.addEventListener("pointerleave", () => {
        button.style.transform = "";
      });
    });
  }

  /* ------------------------- small details ------------------------- */
  const year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());
})();

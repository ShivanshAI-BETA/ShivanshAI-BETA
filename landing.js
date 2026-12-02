/* =========================================================
   ShivanshAI — landing page
   The page is the scene: a warm grid room that moves with you.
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

  if (head) {
    const onScroll = () => head.classList.toggle("scrolled", window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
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

  /* ------------------------- scroll progress ------------------------- */
  const scrollBar = document.getElementById("scrollBar");
  const hero = document.querySelector(".hero");
  let parallaxQueued = false;

  const setProgress = () => {
    if (scrollBar) {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const value = max > 0 ? window.scrollY / max : 0;
      scrollBar.style.width = (Math.min(1, Math.max(0, value)) * 100).toFixed(2) + "%";
    }
    if (hero && !reducedMotion) {
      parallaxQueued = false;
      const depth = Math.min(1, window.scrollY / Math.max(1, window.innerHeight));
      hero.style.setProperty("--scroll", depth.toFixed(3));
    }
  };
  const queueProgress = () => {
    if (parallaxQueued) return;
    parallaxQueued = true;
    window.requestAnimationFrame(setProgress);
  };
  setProgress();
  window.addEventListener("scroll", queueProgress, { passive: true });
  window.addEventListener("resize", queueProgress);

  /* ------------------------- the room ------------------------- */
  const canvas = document.getElementById("scene");
  const ctx = canvas && canvas.getContext("2d");
  const lamp = document.getElementById("sceneLamp");

  if (canvas && ctx) {
    const SPACING = 3.2;
    const CAM_Y = 1.35;
    const HORIZON = 0.40;

    let W = 0;
    let H = 0;
    let dpr = 1;
    let focal = 800;
    let horizonY = 400;
    let gridFade = null;

    const pointer = { x: 0, y: 0, active: false };
    let scrollSmooth = 0;
    let camZ = 0;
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
      draw(performance.now());
    }

    function project(x, y, z) {
      const s = focal / z;
      return { x: W * 0.5 + x * s, y: horizonY + (CAM_Y - y) * s, s };
    }

    function drawGrid() {
      const t = performance.now() / 1000;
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
      const t = performance.now() / 1000;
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

    function draw(now) {
      camZ = (reducedMotion ? 0 : clock * 0.42) + scrollSmooth * 0.013;

      ctx.clearRect(0, 0, W, H);
      drawGrid();
      drawDust();
    }

    let frame = 0;
    let running = true;
    const FRAME_MS = 1000 / 30;

    function loop(now) {
      if (!running) return;
      frame = window.requestAnimationFrame(loop);
      scrollSmooth += (window.scrollY - scrollSmooth) * 0.08;
      if (now - lastPaint < FRAME_MS) return;
      const dt = lastPaint ? Math.min(now - lastPaint, 120) : 0;
      lastPaint = now;
      clock += dt / 1000;
      draw(now);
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
        frame = window.requestAnimationFrame(loop);
      } else {
        window.cancelAnimationFrame(frame);
      }
    });

    resize();

    if (reducedMotion) {
      draw(performance.now());
      window.addEventListener("scroll", () => {
        scrollSmooth = window.scrollY;
        draw(performance.now());
      }, { passive: true });
    } else {
      frame = window.requestAnimationFrame(loop);
    }
  }

  /* ------------------------- headline words ------------------------- */
  const title = document.querySelector("[data-split]");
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
      if (index === breakAfter) {
        const br = document.createElement("br");
        br.className = "hero-break";
        br.setAttribute("aria-hidden", "true");
        title.appendChild(br);
      }
      if (index < words.length - 1) title.appendChild(document.createTextNode(" "));
    });
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => title.classList.add("ready"));
    });
  }

  /* ------------------------- reveal on scroll ------------------------- */
  const reveals = [...document.querySelectorAll("[data-reveal]")];
  if (reveals.length) {
    const revealNow = (el) => el.classList.add("in");

    if ("IntersectionObserver" in window && !reducedMotion) {
      const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            revealNow(entry.target);
            observer.unobserve(entry.target);
          }
        });
      }, { rootMargin: "0px 0px -12% 0px", threshold: 0.12 });
      reveals.forEach((el) => observer.observe(el));

      // Jumping to an anchor or the bottom skips sections. Reveal anything
      // the viewport has already passed so nothing stays invisible above.
      let sweepQueued = false;
      const sweep = () => {
        sweepQueued = false;
        for (const el of reveals) {
          if (el.classList.contains("in")) continue;
          if (el.getBoundingClientRect().top < window.innerHeight * 0.92) revealNow(el);
        }
      };
      const queueSweep = () => {
        if (sweepQueued) return;
        sweepQueued = true;
        window.requestAnimationFrame(sweep);
      };
      window.addEventListener("scroll", queueSweep, { passive: true });
      window.addEventListener("resize", queueSweep);
      queueSweep();
    } else {
      reveals.forEach(revealNow);
    }
  }

  /* ------------------------- typewriter ------------------------- */
  const typingLines = [...document.querySelectorAll(".type-line")];
  typingLines.forEach((typingLine) => {
    const fullText = typingLine.dataset.type || typingLine.textContent.trim();
    if (!fullText) return;

    if (reducedMotion) {
      typingLine.textContent = fullText;
      typingLine.classList.add("typed");
      return;
    }

    typingLine.textContent = "";

    const startTyping = () => {
      if (typingLine.dataset.typed) return;
      typingLine.dataset.typed = "1";
      let index = 0;
      const tick = () => {
        typingLine.textContent = fullText.slice(0, index);
        index += 1;
        if (index <= fullText.length) {
          window.setTimeout(tick, 16 + Math.random() * 20);
        } else {
          typingLine.classList.add("typed");
        }
      };
      window.setTimeout(tick, 1150);
    };

    if ("IntersectionObserver" in window) {
      const typeObserver = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          startTyping();
          typeObserver.disconnect();
        }
      }, { threshold: 0.35 });
      typeObserver.observe(typingLine);
    } else {
      startTyping();
    }
  });

  /* ------------------------- rotating live line ------------------------- */
  const nowWords = [...document.querySelectorAll("#nowWords .now-word")];
  if (nowWords.length > 1 && !reducedMotion) {
    let current = 0;
    window.setInterval(() => {
      const outgoing = nowWords[current];
      current = (current + 1) % nowWords.length;
      const incoming = nowWords[current];
      outgoing.classList.remove("is-on");
      outgoing.classList.add("is-out");
      incoming.classList.remove("is-out");
      void incoming.offsetWidth;
      incoming.classList.add("is-on");
      window.setTimeout(() => outgoing.classList.remove("is-out"), 600);
    }, 2800);
  }

  /* ------------------------- thread tilt ------------------------- */
  const tiltHost = document.querySelector("[data-tilt]");
  if (tiltHost && finePointer && !reducedMotion) {
    const card = tiltHost.querySelector(".thread");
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

  /* ------------------------- ticker ------------------------- */
  const ticker = document.getElementById("tickerTrack");
  if (ticker) {
    const items = [...ticker.childNodes].map((node) => node.cloneNode(true));
    const group = document.createElement("div");
    group.className = "ticker-group";
    items.forEach((node) => group.appendChild(node));
    const clone = group.cloneNode(true);
    ticker.textContent = "";
    ticker.appendChild(group);
    ticker.appendChild(clone);
  }

  /* ------------------------- small details ------------------------- */
  const year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());
})();

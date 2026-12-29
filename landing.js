/* =========================================================
   ShivanshAI — landing page
   Scrollable page: reveal on scroll, typewriter thread, mobile
   menu, scroll-spy nav, signed-in link swaps and hero motion.
   ========================================================= */

(function () {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* Supabase auth links land with a hash. Forward them to the page that
     knows how to read the session before the landing page gets in the way. */
  const hash = window.location.hash || "";
  if (hash.includes("access_token=") || hash.includes("error_description=")) {
    const target = hash.includes("type=recovery") ? "reset.html" : "app.html";
    window.location.replace(target + hash);
    return;
  }

  /* ------------------------- scroll reveal ------------------------- */
  const reveals = [...document.querySelectorAll(".reveal")];

  function showAllReveals() {
    reveals.forEach((el) => el.classList.add("is-visible"));
  }

  if (reducedMotion || !("IntersectionObserver" in window)) {
    showAllReveals();
  } else {
    const revealObserver = new IntersectionObserver(
      (entries, observer) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -6% 0px" }
    );
    reveals.forEach((el) => revealObserver.observe(el));
    // Anything already above the fold on load should reveal right away.
    window.requestAnimationFrame(() => {
      reveals.forEach((el) => {
        const box = el.getBoundingClientRect();
        if (box.top < window.innerHeight * 0.94) {
          el.classList.add("is-visible");
          revealObserver.unobserve(el);
        }
      });
    });
    // Safety net: never leave content hidden if something goes wrong.
    window.setTimeout(showAllReveals, 4200);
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
    document.querySelectorAll("[data-login-link]").forEach((link) => {
      const item = link.closest("li");
      (item || link).hidden = true;
    });
  }

  /* ------------------------- header, menu, scroll spy ------------------------- */
  const head = document.getElementById("siteHead");
  const menuBtn = document.getElementById("menuBtn");
  const nav = document.getElementById("siteNav");
  const navLinks = nav ? [...nav.querySelectorAll("[data-nav]")] : [];
  const spySections = navLinks
    .map((link) => {
      const id = (link.getAttribute("href") || "").replace(/^#/, "");
      return { link, el: id ? document.getElementById(id) : null };
    })
    .filter((item) => item.el);

  function closeMenu() {
    if (!head) return;
    head.classList.remove("menu-open");
    if (menuBtn) {
      menuBtn.setAttribute("aria-expanded", "false");
      menuBtn.setAttribute("aria-label", "Open menu");
    }
  }

  if (menuBtn && head && nav) {
    menuBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const open = head.classList.toggle("menu-open");
      menuBtn.setAttribute("aria-expanded", String(open));
      menuBtn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    });
    nav.querySelectorAll("a").forEach((link) => link.addEventListener("click", closeMenu));
    document.addEventListener("click", (event) => {
      if (!head.classList.contains("menu-open")) return;
      if (event.target.closest("#siteNav") || event.target.closest("#menuBtn")) return;
      closeMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeMenu();
    });
    window.addEventListener("resize", () => {
      if (window.innerWidth > 900) closeMenu();
    });
  }

  let ticking = false;

  function updateOnScroll() {
    ticking = false;
    const y = window.scrollY || window.pageYOffset || 0;
    if (head) head.classList.toggle("is-scrolled", y > 14);

    if (!spySections.length) return;
    const marker = y + Math.min(window.innerHeight * 0.36, 260);
    let active = null;
    spySections.forEach((item) => {
      if (item.el.offsetTop <= marker) active = item;
    });
    navLinks.forEach((link) => {
      const on = active && active.link === link;
      link.classList.toggle("is-active", Boolean(on));
      if (on) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    });
  }

  function onScroll() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(updateOnScroll);
  }

  updateOnScroll();
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll, { passive: true });

  /* ------------------------- typewriter in the hero window ------------------------- */
  const typingLines = [...document.querySelectorAll(".type-line")];
  typingLines.forEach((line) => {
    if (!line.dataset.type) line.dataset.type = line.textContent.trim();
  });

  function typeLine(line) {
    if (line.dataset.typed === "true") return;
    const fullText = line.dataset.type || "";
    if (!fullText) return;
    line.dataset.typed = "true";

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
        window.setTimeout(tick, 15 + Math.random() * 20);
      } else {
        line.classList.add("typed");
      }
    };

    window.setTimeout(tick, 720);
  }

  function startTyping() {
    typingLines.forEach(typeLine);
  }

  if (typingLines.length) {
    const firstLine = typingLines[0];
    if (reducedMotion || !("IntersectionObserver" in window)) {
      startTyping();
    } else {
      const typeObserver = new IntersectionObserver(
        (entries, observer) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          observer.disconnect();
          startTyping();
        },
        { threshold: 0.25 }
      );
      typeObserver.observe(firstLine.closest(".window") || firstLine);
      // Fallback in case the hero mock never crosses the threshold.
      window.setTimeout(() => {
        if (!typingLines[0].dataset.typed) startTyping();
      }, 2400);
    }
  }

  /* ------------------------- FAQ: one open at a time ------------------------- */
  const questions = [...document.querySelectorAll(".qa")];
  questions.forEach((item) => {
    item.addEventListener("toggle", () => {
      if (!item.open) return;
      questions.forEach((other) => {
        if (other !== item && other.open) other.open = false;
      });
    });
  });

  /* ------------------------- subtle hero parallax ------------------------- */
  const chips = [...document.querySelectorAll(".hero-chips .chip")];
  const peaks = document.querySelector(".hero-peaks");
  if (!reducedMotion && chips.length && window.matchMedia("(pointer: fine)").matches) {
    let px = 0;
    let py = 0;
    let tx = 0;
    let ty = 0;
    let raf = 0;

    const paint = () => {
      raf = 0;
      px += (tx - px) * 0.08;
      py += (ty - py) * 0.08;
      chips.forEach((chip, index) => {
        const depth = 5 + index * 2.2;
        chip.style.marginLeft = `${(-px * depth).toFixed(2)}px`;
        chip.style.marginTop = `${(-py * depth).toFixed(2)}px`;
      });
      if (peaks) peaks.style.transform = `translate3d(${(-px * 6).toFixed(2)}px, ${(-py * 3).toFixed(2)}px, 0)`;
      if (Math.abs(tx - px) > 0.01 || Math.abs(ty - py) > 0.01) raf = window.requestAnimationFrame(paint);
    };

    window.addEventListener(
      "pointermove",
      (event) => {
        if (event.pointerType && event.pointerType !== "mouse") return;
        tx = event.clientX / window.innerWidth - 0.5;
        ty = event.clientY / window.innerHeight - 0.5;
        if (!raf) raf = window.requestAnimationFrame(paint);
      },
      { passive: true }
    );
  }

  /* ------------------------- footer year ------------------------- */
  const year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());
})();

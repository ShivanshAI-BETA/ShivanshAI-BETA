/* =========================================================
   ShivanshAI — landing page interactions
   ========================================================= */

(function () {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const canHover = window.matchMedia("(hover: hover)").matches;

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

  const signedIn = Boolean(session && session.provider);
  if (signedIn) {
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

  /* ------------------------- reveal on scroll ------------------------- */
  const revealItems = [...document.querySelectorAll(".reveal")];
  if (!("IntersectionObserver" in window)) {
    revealItems.forEach((item) => item.classList.add("is-visible"));
  } else {
    const revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-visible");
          revealObserver.unobserve(entry.target);
        });
      },
      { threshold: 0.14, rootMargin: "0px 0px -7% 0px" }
    );
    revealItems.forEach((item) => revealObserver.observe(item));
  }

  /* ------------------------- particles ------------------------- */
  const particleHost = document.getElementById("heroParticles");
  if (particleHost && !reducedMotion) {
    const colors = [
      "rgba(183, 166, 255, .9)",
      "rgba(255, 154, 213, .75)",
      "rgba(255, 255, 255, .55)",
      "rgba(143, 227, 176, .65)",
    ];
    const total = window.innerWidth < 720 ? 16 : 28;

    for (let i = 0; i < total; i += 1) {
      const dot = document.createElement("span");
      const size = (Math.random() * 1.8 + 1).toFixed(1);
      dot.style.setProperty("--x", `${(Math.random() * 100).toFixed(2)}%`);
      dot.style.setProperty("--y", `${(Math.random() * 100).toFixed(2)}%`);
      dot.style.setProperty("--s", `${size}px`);
      dot.style.setProperty("--c", colors[Math.floor(Math.random() * colors.length)]);
      dot.style.setProperty("--o", (Math.random() * 0.45 + 0.2).toFixed(2));
      dot.style.setProperty("--dx", `${(Math.random() * 44 - 22).toFixed(1)}px`);
      dot.style.setProperty("--dy", `${(Math.random() * 52 - 26).toFixed(1)}px`);
      dot.style.setProperty("--dur", `${(Math.random() * 8 + 6).toFixed(1)}s`);
      dot.style.setProperty("--delay", `${(Math.random() * -10).toFixed(1)}s`);
      particleHost.appendChild(dot);
    }
  }

  /* ------------------------- pointer parallax + glow ------------------------- */
  const hero = document.querySelector(".hero");
  const heroVisual = document.getElementById("heroVisual");
  const glow = document.getElementById("cursorGlow");

  if (hero && heroVisual && canHover && !reducedMotion) {
    hero.addEventListener(
      "pointermove",
      (event) => {
        const rect = hero.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width - 0.5;
        const y = (event.clientY - rect.top) / rect.height - 0.5;
        heroVisual.style.setProperty("--mx", x.toFixed(3));
        heroVisual.style.setProperty("--my", y.toFixed(3));
      },
      { passive: true }
    );

    hero.addEventListener("pointerleave", () => {
      heroVisual.style.setProperty("--mx", "0");
      heroVisual.style.setProperty("--my", "0");
    });
  }

  if (glow && canHover && !reducedMotion) {
    window.addEventListener(
      "pointermove",
      (event) => {
        glow.style.opacity = "1";
        glow.style.transform = `translate(${event.clientX}px, ${event.clientY}px) translate(-50%, -50%)`;
      },
      { passive: true }
    );

    document.addEventListener("mouseleave", () => {
      glow.style.opacity = "0";
    });
  }

  /* ------------------------- bento card glow ------------------------- */
  document.querySelectorAll(".bento-card").forEach((card) => {
    card.addEventListener(
      "pointermove",
      (event) => {
        const rect = card.getBoundingClientRect();
        card.style.setProperty("--mx", `${event.clientX - rect.left}px`);
        card.style.setProperty("--my", `${event.clientY - rect.top}px`);
      },
      { passive: true }
    );
  });

  /* ------------------------- typewriter ------------------------- */
  const typingLine = document.querySelector(".typing-line");
  if (typingLine) {
    const fullText = typingLine.dataset.type || "";
    if (reducedMotion) {
      typingLine.textContent = fullText;
    } else {
      const startTyping = () => {
        if (typingLine.dataset.typed) return;
        typingLine.dataset.typed = "1";
        let index = 0;
        const tick = () => {
          typingLine.textContent = fullText.slice(0, index);
          index += 1;
          if (index <= fullText.length) {
            window.setTimeout(tick, 17 + Math.random() * 19);
          } else {
            typingLine.classList.add("typed");
          }
        };
        window.setTimeout(tick, 850);
      };

      if ("IntersectionObserver" in window) {
        const typeObserver = new IntersectionObserver(
          (entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
              startTyping();
              typeObserver.disconnect();
            }
          },
          { threshold: 0.35 }
        );
        typeObserver.observe(typingLine);
      } else {
        startTyping();
      }
    }
  }

  /* ------------------------- small details ------------------------- */
  const year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());
})();

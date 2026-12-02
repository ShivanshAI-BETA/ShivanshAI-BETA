/* =========================================================
   ShivanshAI — landing page interactions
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

    // Keep the full line as no-JS fallback, then clear it for the typewriter.
    typingLine.textContent = "";

    const startTyping = () => {
      if (typingLine.dataset.typed) return;
      typingLine.dataset.typed = "1";
      let index = 0;

      const tick = () => {
        typingLine.textContent = fullText.slice(0, index);
        index += 1;
        if (index <= fullText.length) {
          window.setTimeout(tick, 18 + Math.random() * 18);
        } else {
          typingLine.classList.add("typed");
        }
      };

      window.setTimeout(tick, 700);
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
  });

  /* ------------------------- small details ------------------------- */
  const year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());
})();

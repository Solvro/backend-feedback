// Keeps the preview in step with the form. Without this file the page still
// works: the service refuses to publish a text that was not shown before.
(() => {
  const page = document.querySelector(".rv");
  const form = document.getElementById("review");
  const byId = (id) => document.getElementById(id);

  if (page?.hasAttribute("data-waiting")) {
    // Sending takes a few seconds; show the result when it is there.
    const busy = () => page.contains(document.activeElement) && document.activeElement.matches("input, textarea");
    setInterval(() => {
      if (!document.hidden && !busy()) location.reload();
    }, 5000);
  }
  if (!form) return;

  let latest = 0;
  let timer;

  function warn(text) {
    const warning = byId("preview-warning");
    warning.textContent = text;
    warning.hidden = !text;
  }

  async function refresh() {
    const request = ++latest;
    try {
      const response = await fetch(form.dataset.preview, { method: "POST", body: new FormData(form) });
      const shown = response.headers.get("Content-Type")?.includes("json") ? await response.json() : null;
      if (request !== latest) return;
      if (!shown) {
        warn("Nie udało się odświeżyć podglądu. Odśwież stronę.");
      } else if (shown.problem) {
        warn(shown.problem);
      } else {
        const title = byId("preview-title");
        title.textContent = shown.title;
        title.hidden = !shown.title;
        // Cleaned by the service, see markdown.preview_html.
        byId("preview-html").innerHTML = shown.html;
        byId("preview-body").textContent = shown.body;
        form.elements.fingerprint.value = shown.fingerprint;
        warn(shown.warning);
      }
    } catch {
      if (request === latest) warn("Nie udało się odświeżyć podglądu. Sprawdź połączenie.");
    }
    if (request === latest) byId("preview").removeAttribute("aria-busy");
  }

  form.addEventListener("input", () => {
    byId("preview").setAttribute("aria-busy", "true");
    clearTimeout(timer);
    timer = setTimeout(refresh, 400);
  });
})();

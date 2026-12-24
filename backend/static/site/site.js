document.getElementById("theme-toggle")?.addEventListener("click", () => {
  const { dataset } = document.documentElement;
  dataset.theme = dataset.theme === "dark" ? "light" : "dark";
  try {
    localStorage.setItem("theme", dataset.theme);
  } catch {
    // The choice lasts until the page is closed.
  }
});

for (const button of document.querySelectorAll(".copy")) {
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(button.parentElement.querySelector("code").textContent);
      button.textContent = "Skopiowano";
    } catch {
      button.textContent = "Zaznacz tekst i skopiuj go ręcznie";
    }
    setTimeout(() => (button.textContent = "Kopiuj"), 2000);
  });
}

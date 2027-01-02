document.addEventListener("DOMContentLoaded", function () {
  const buttons = Array.from(document.querySelectorAll("[data-archive-filter]"));
  const rows = Array.from(document.querySelectorAll("[data-post-kind]"));
  const emptyEl = document.querySelector("[data-archive-empty]");

  if (buttons.length === 0) {
    return;
  }

  function normalizeFilter(rawValue) {
    if (!rawValue) {
      return "all";
    }
    const lower = String(rawValue).trim().toLowerCase();
    if (lower === "post" || lower === "posts") {
      return "post";
    }
    if (lower === "note" || lower === "notes") {
      return "note";
    }
    return "all";
  }

  function toQueryValue(filterValue) {
    if (filterValue === "post") {
      return "posts";
    }
    if (filterValue === "note") {
      return "notes";
    }
    return "";
  }

  function applyFilter(filterValue, updateUrl) {
    let visibleCount = 0;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const kind = row.getAttribute("data-post-kind") || "post";
      const show = (filterValue === "all" || kind === filterValue);
      row.hidden = !show;
      if (show) {
        visibleCount += 1;
      }
    }

    for (let j = 0; j < buttons.length; j++) {
      const btn = buttons[j];
      const isMatch = (btn.getAttribute("data-archive-filter") === filterValue);
      if (isMatch) {
        btn.classList.add("is-active");
      } else {
        btn.classList.remove("is-active");
      }
      btn.setAttribute("aria-pressed", isMatch ? "true" : "false");
    }

    if (emptyEl) {
      emptyEl.hidden = (visibleCount > 0);
    }

    if (updateUrl && window.history && typeof window.history.replaceState === "function") {
      const url = new URL(window.location.href);
      const queryValue = toQueryValue(filterValue);
      if (queryValue) {
        url.searchParams.set("type", queryValue);
      } else {
        url.searchParams.delete("type");
      }
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }

  for (let i = 0; i < buttons.length; i++) {
    const button = buttons[i];
    button.addEventListener("click", function () {
      const filterValue = normalizeFilter(button.getAttribute("data-archive-filter"));
      applyFilter(filterValue, true);
    });
  }

  const params = new URLSearchParams(window.location.search);
  const initialFilter = normalizeFilter(params.get("type"));
  applyFilter(initialFilter, false);
});

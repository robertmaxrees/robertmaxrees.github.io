document.addEventListener("DOMContentLoaded", function () {
  const searchInput = document.getElementById("search");
  const resultsEl = document.getElementById("results");
  const statusEl = document.getElementById("search-status");
  const feedEl = document.getElementById("feed");

  if (!searchInput || !resultsEl) {
    return;
  }

  const feedUrl = (feedEl && feedEl.value) ? feedEl.value : "/feed/feed.json";
  let posts = [];
  let isLoaded = false;
  let hasError = false;

  function stripHtml(html) {
    if (!html) {
      return "";
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    return (doc.body && doc.body.textContent) ? doc.body.textContent : "";
  }

  function toRelativeUrl(rawUrl) {
    if (!rawUrl) {
      return "/";
    }
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      return parsed.pathname + parsed.search + parsed.hash;
    } catch {
      return rawUrl;
    }
  }

  function slugifyTag(tag) {
    return tag
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  function renderResults() {
    const query = searchInput.value.trim().toLowerCase();
    resultsEl.textContent = "";

    if (hasError) {
      if (statusEl) {
        statusEl.textContent = "Unable to load the post index right now.";
      }
      return;
    }

    if (!isLoaded) {
      if (statusEl) {
        statusEl.textContent = query ? "Loading post index..." : "";
      }
      return;
    }

    if (query.length === 0) {
      if (statusEl) {
        statusEl.textContent = posts.length + " posts indexed. Start typing to filter.";
      }
      return;
    }

    const matches = posts.filter(function (post) {
      return post.searchText.indexOf(query) >= 0;
    });

    if (statusEl) {
      const noun = matches.length === 1 ? "result" : "results";
      statusEl.textContent = matches.length + " " + noun + " for \"" + searchInput.value.trim() + "\"";
    }

    if (matches.length === 0) {
      const emptyLi = document.createElement("li");
      emptyLi.className = "search-empty";
      emptyLi.textContent = "No matching posts found.";
      resultsEl.appendChild(emptyLi);
      return;
    }

    for (let i = 0; i < matches.length; i++) {
      const post = matches[i];
      const li = document.createElement("li");
      li.className = "post-row post-row--featured";

      const head = document.createElement("div");
      head.className = "post-row-head";

      const link = document.createElement("a");
      link.className = "post-title";
      link.href = post.relativeUrl;
      link.textContent = post.title;
      head.appendChild(link);

      if (post.dateStr) {
        const timeEl = document.createElement("time");
        timeEl.className = "post-row-date";
        timeEl.dateTime = post.dateStr;
        timeEl.textContent = post.dateStr;
        head.appendChild(timeEl);
      }

      li.appendChild(head);

      if (post.summary) {
        const excerpt = document.createElement("p");
        excerpt.className = "post-excerpt";
        excerpt.textContent = post.summary;
        li.appendChild(excerpt);
      }

      if (post.tags.length > 0) {
        const tagsWrap = document.createElement("div");
        tagsWrap.className = "post-tags";
        for (let j = 0; j < post.tags.length; j++) {
          const tagName = post.tags[j];
          const tagLink = document.createElement("a");
          tagLink.className = "tag";
          tagLink.href = "/tags/" + encodeURIComponent(slugifyTag(tagName)) + "/";
          tagLink.textContent = tagName;
          tagsWrap.appendChild(tagLink);
        }
        li.appendChild(tagsWrap);
      }

      resultsEl.appendChild(li);
    }
  }

  const params = new URLSearchParams(window.location.search);
  const initialQuery = params.get("q");
  if (initialQuery) {
    searchInput.value = initialQuery;
  }

  searchInput.addEventListener("input", function () {
    renderResults();
  });

  fetch(feedUrl)
    .then(function (res) {
      if (!res.ok) {
        throw new Error("HTTP " + res.status);
      }
      return res.json();
    })
    .then(function (data) {
      const items = (data && Array.isArray(data.items)) ? data.items : [];
      posts = items.map(function (item) {
        const tags = Array.isArray(item.tags) ? item.tags : [];
        const bodyText = stripHtml(item.content_html || "");
        const dateStr = item.date_published ? item.date_published.split("T")[0] : "";
        const title = item.title || "";
        const summary = item.summary || "";
        return {
          title: title,
          summary: summary,
          tags: tags,
          dateStr: dateStr,
          relativeUrl: toRelativeUrl(item.url),
          searchText: [title, summary, tags.join(" "), bodyText].join(" ").toLowerCase()
        };
      });
      isLoaded = true;
      renderResults();
    })
    .catch(function () {
      hasError = true;
      renderResults();
    });
});

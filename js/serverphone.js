(function () {
  var SUMMARY_URL = "https://home.robertmaxrees.com/public-summary";
  var REFRESH_INTERVAL_MS = 60000;
  var SERVICE_ORDER = ["web", "caddy", "hcms", "mightydoom", "cloudflared"];

  var stripEl = document.querySelector("[data-serverphone-strip]");
  var cardEl = document.querySelector("[data-serverphone-card]");

  if (!stripEl && !cardEl) {
    return;
  }

  function formatDuration(totalSeconds) {
    if (totalSeconds === null || totalSeconds === undefined || !Number.isFinite(Number(totalSeconds))) {
      return "—";
    }
    var secs = Math.max(0, Math.floor(Number(totalSeconds)));
    var days = Math.floor(secs / 86400);
    var hours = Math.floor((secs % 86400) / 3600);
    var mins = Math.floor((secs % 3600) / 60);

    if (days > 0) {
      return days + "d " + hours + "h";
    }
    if (hours > 0) {
      return hours + "h " + mins + "m";
    }
    if (mins > 0) {
      return mins + "m";
    }
    return secs + "s";
  }

  function formatTimeAgo(isoString) {
    if (!isoString) {
      return "just now";
    }
    var parsed = new Date(isoString);
    if (Number.isNaN(parsed.getTime())) {
      return "updated";
    }
    return parsed.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
  }

  function titleize(value) {
    if (!value) {
      return "";
    }
    var text = String(value).replace(/_/g, " ").toLowerCase();
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function setDotState(dotEl, state) {
    if (!dotEl) {
      return;
    }
    dotEl.classList.remove("is-loading", "is-ok", "is-warn", "is-down");
    dotEl.classList.add("is-" + state);
  }

  function setText(root, selector, value) {
    var el = root.querySelector(selector);
    if (el) {
      el.textContent = value;
    }
  }

  function computeOverallState(data) {
    var dc = data && data.datacenter ? data.datacenter : null;
    if (!dc) {
      return { state: "down", upCount: 0, totalCount: 0 };
    }
    var services = dc.services || {};
    var keys = Object.keys(services);
    var upCount = 0;
    for (var i = 0; i < keys.length; i++) {
      if (services[keys[i]] && services[keys[i]].ok) {
        upCount += 1;
      }
    }
    var totalCount = keys.length;
    var maintActive = Boolean(dc.maintenance && dc.maintenance.active);
    var tunnelDown = Boolean(dc.tunnel && dc.tunnel.ok === false);

    if (totalCount > 0 && upCount === 0) {
      return { state: "down", upCount: upCount, totalCount: totalCount };
    }
    if (maintActive || tunnelDown || upCount < totalCount) {
      return { state: "warn", upCount: upCount, totalCount: totalCount };
    }
    return { state: "ok", upCount: upCount, totalCount: totalCount };
  }

  function addStripChip(container, text, isMono) {
    var chip = document.createElement("span");
    chip.className = isMono ? "sp-strip-chip sp-mono" : "sp-strip-chip";
    chip.textContent = text;
    container.appendChild(chip);
  }

  function renderStrip(data, summary) {
    if (!stripEl) {
      return;
    }
    var dot = stripEl.querySelector("[data-sp-strip-dot]");
    var metrics = stripEl.querySelector("[data-sp-strip-metrics]");
    setDotState(dot, summary.state);

    if (!metrics) {
      return;
    }
    metrics.innerHTML = "";

    var dc = data.datacenter || {};
    if (dc.maintenance && dc.maintenance.active) {
      addStripChip(metrics, "maint", false);
    }
    if (summary.totalCount > 0) {
      addStripChip(metrics, summary.upCount + "/" + summary.totalCount + " svc", true);
    }
    if (dc.hostUptimeSeconds !== undefined) {
      addStripChip(metrics, "up " + formatDuration(dc.hostUptimeSeconds), true);
    }
    if (dc.memUsedPct !== undefined) {
      addStripChip(metrics, "RAM " + dc.memUsedPct + "%", true);
    }
    if (dc.battery && Number.isFinite(Number(dc.battery.percentage))) {
      var battLabel = "batt " + dc.battery.percentage + "%";
      if (Number.isFinite(Number(dc.battery.temperature))) {
        battLabel += " (" + dc.battery.temperature + "°C)";
      }
      addStripChip(metrics, battLabel, true);
    }
    if (dc.tunnel && dc.tunnel.pop) {
      var tunLabel = "CF " + dc.tunnel.pop;
      if (Number.isFinite(Number(dc.tunnel.latencyMs))) {
        tunLabel += " " + dc.tunnel.latencyMs + "ms";
      }
      addStripChip(metrics, tunLabel, true);
    }
    if (data.weather && data.weather.temp !== null && data.weather.temp !== undefined) {
      addStripChip(metrics, data.weather.temp + "°F " + (data.weather.condition || ""), false);
    }
    if (data.energy && data.energy.solarKw !== undefined) {
      addStripChip(metrics, "☀ " + data.energy.solarKw + " kW", true);
    }
  }

  function renderStripError() {
    if (!stripEl) {
      return;
    }
    var dot = stripEl.querySelector("[data-sp-strip-dot]");
    var metrics = stripEl.querySelector("[data-sp-strip-metrics]");
    setDotState(dot, "down");
    if (metrics) {
      metrics.innerHTML = "";
      var span = document.createElement("span");
      span.className = "sp-strip-muted";
      span.textContent = "offline / unreachable";
      metrics.appendChild(span);
    }
  }

  function renderServicesList(listEl, services) {
    if (!listEl) {
      return;
    }
    listEl.innerHTML = "";
    var seen = {};
    var orderedKeys = [];

    for (var i = 0; i < SERVICE_ORDER.length; i++) {
      var key = SERVICE_ORDER[i];
      if (services[key]) {
        orderedKeys.push(key);
        seen[key] = true;
      }
    }
    var allKeys = Object.keys(services);
    for (var j = 0; j < allKeys.length; j++) {
      if (!seen[allKeys[j]]) {
        orderedKeys.push(allKeys[j]);
      }
    }

    for (var k = 0; k < orderedKeys.length; k++) {
      var name = orderedKeys[k];
      var info = services[name] || {};
      var li = document.createElement("li");
      li.className = "sp-service-row";

      var left = document.createElement("span");
      left.className = "sp-service-name";

      var dot = document.createElement("span");
      dot.className = "sp-dot " + (info.ok ? "is-ok" : "is-down");
      dot.setAttribute("aria-hidden", "true");

      var label = document.createElement("span");
      label.textContent = name;

      left.appendChild(dot);
      left.appendChild(label);

      var right = document.createElement("span");
      right.className = "sp-service-meta sp-mono";
      if (info.ok) {
        right.textContent = formatDuration(info.uptimeSeconds);
      } else {
        right.textContent = info.status ? String(info.status) : "down";
      }

      li.appendChild(left);
      li.appendChild(right);
      listEl.appendChild(li);
    }
  }

  function renderSparkline(container, wrap, history) {
    if (!container || !wrap) {
      return;
    }
    if (!Array.isArray(history) || history.length === 0) {
      wrap.hidden = true;
      return;
    }
    var maxVal = 0;
    for (var i = 0; i < history.length; i++) {
      var n = Number(history[i]);
      if (Number.isFinite(n) && n > maxVal) {
        maxVal = n;
      }
    }
    if (maxVal <= 0) {
      maxVal = 1;
    }

    container.innerHTML = "";
    for (var j = 0; j < history.length; j++) {
      var val = Number(history[j]);
      var safeVal = Number.isFinite(val) && val > 0 ? val : 0;
      var pct = Math.max(safeVal > 0 ? 8 : 3, Math.round((safeVal / maxVal) * 100));
      var bar = document.createElement("span");
      bar.className = safeVal > 0 ? "sp-spark-bar is-active" : "sp-spark-bar";
      bar.style.height = pct + "%";
      bar.title = safeVal.toFixed(2) + " kW";
      container.appendChild(bar);
    }
    wrap.hidden = false;
  }

  function renderCard(data, summary) {
    if (!cardEl) {
      return;
    }
    var overallDot = cardEl.querySelector("[data-sp-overall-dot]");
    var placeholder = cardEl.querySelector("[data-sp-placeholder]");
    var grid = cardEl.querySelector("[data-sp-grid]");
    var maintBadge = cardEl.querySelector("[data-sp-maintenance]");

    setDotState(overallDot, summary.state);
    setText(cardEl, "[data-sp-updated]", "Updated " + formatTimeAgo(data.timestamp));

    if (placeholder) {
      placeholder.hidden = true;
    }
    if (grid) {
      grid.hidden = false;
    }

    var dc = data.datacenter || {};
    setText(cardEl, "[data-sp-device]", dc.device || "serverphone");
    setText(cardEl, "[data-sp-location]", dc.location || "");

    if (maintBadge) {
      if (dc.maintenance && dc.maintenance.active) {
        maintBadge.hidden = false;
        maintBadge.textContent = "maintenance (" + formatDuration(dc.maintenance.remainingSeconds) + ")";
        maintBadge.title = dc.maintenance.reason || "Maintenance mode active";
      } else {
        maintBadge.hidden = true;
      }
    }

    setText(cardEl, "[data-sp-uptime]", formatDuration(dc.hostUptimeSeconds));

    if (dc.memUsedPct !== undefined) {
      var ramText = dc.memUsedPct + "%";
      if (dc.memTotalGb !== undefined) {
        ramText += " of " + dc.memTotalGb + " GB";
      }
      setText(cardEl, "[data-sp-ram]", ramText);
    } else {
      setText(cardEl, "[data-sp-ram]", "—");
    }

    if (Array.isArray(dc.loadAvg) && dc.loadAvg.length > 0) {
      setText(cardEl, "[data-sp-load]", dc.loadAvg.join(" / "));
    } else {
      setText(cardEl, "[data-sp-load]", "—");
    }

    if (dc.battery && Number.isFinite(Number(dc.battery.percentage))) {
      var battParts = [dc.battery.percentage + "%"];
      if (dc.battery.status && dc.battery.status !== "UNKNOWN") {
        battParts.push(titleize(dc.battery.status));
      }
      setText(cardEl, "[data-sp-battery]", battParts.join(" · "));

      if (Number.isFinite(Number(dc.battery.temperature))) {
        setText(cardEl, "[data-sp-batt-temp]", dc.battery.temperature + "°C");
      } else {
        setText(cardEl, "[data-sp-batt-temp]", "—");
      }
    } else {
      setText(cardEl, "[data-sp-battery]", "—");
      setText(cardEl, "[data-sp-batt-temp]", "—");
    }

    if (dc.tunnel) {
      var tunParts = [];
      if (dc.tunnel.ok === false) {
        tunParts.push("down");
      } else {
        tunParts.push(dc.tunnel.pop || "ok");
      }
      if (Number.isFinite(Number(dc.tunnel.latencyMs))) {
        tunParts.push(dc.tunnel.latencyMs + "ms");
      }
      if (dc.tunnel.protocol) {
        tunParts.push(dc.tunnel.protocol);
      }
      setText(cardEl, "[data-sp-tunnel]", tunParts.join(" · "));
    } else {
      setText(cardEl, "[data-sp-tunnel]", "—");
    }

    var services = dc.services || {};
    setText(cardEl, "[data-sp-services-count]", summary.upCount + "/" + summary.totalCount + " online");
    renderServicesList(cardEl.querySelector("[data-sp-services]"), services);

    var weatherPanel = cardEl.querySelector("[data-sp-weather-panel]");
    if (weatherPanel) {
      if (data.weather) {
        weatherPanel.hidden = false;
        setText(cardEl, "[data-sp-weather-loc]", data.weather.location || "");
        setText(
          cardEl,
          "[data-sp-weather-temp]",
          data.weather.temp !== null && data.weather.temp !== undefined ? data.weather.temp + "°F" : "—"
        );
        setText(cardEl, "[data-sp-weather-cond]", data.weather.condition || "");

        var hl = "—";
        if (data.weather.highToday !== null && data.weather.lowToday !== null && data.weather.highToday !== undefined && data.weather.lowToday !== undefined) {
          hl = data.weather.highToday + "° / " + data.weather.lowToday + "°";
        }
        setText(cardEl, "[data-sp-weather-hl]", hl);
        setText(
          cardEl,
          "[data-sp-weather-humidity]",
          data.weather.humidity !== null && data.weather.humidity !== undefined ? data.weather.humidity + "%" : "—"
        );

        var wind = "—";
        if (data.weather.windSpeed !== null && data.weather.windSpeed !== undefined) {
          wind = data.weather.windSpeed + " mph" + (data.weather.windCardinal ? " " + data.weather.windCardinal : "");
        }
        setText(cardEl, "[data-sp-weather-wind]", wind);
        setText(
          cardEl,
          "[data-sp-weather-uv]",
          data.weather.uvIndex !== null && data.weather.uvIndex !== undefined ? String(data.weather.uvIndex) : "—"
        );
        setText(cardEl, "[data-sp-weather-sunrise]", data.weather.sunrise || "—");
        setText(cardEl, "[data-sp-weather-sunset]", data.weather.sunset || "—");
      } else {
        weatherPanel.hidden = true;
      }
    }

    var energyPanel = cardEl.querySelector("[data-sp-energy-panel]");
    if (energyPanel) {
      if (data.energy) {
        energyPanel.hidden = false;
        var moodEl = cardEl.querySelector("[data-sp-energy-mood]");
        if (moodEl) {
          var mood = data.energy.mood;
          if (mood && mood.label) {
            moodEl.textContent = mood.label;
            moodEl.className = "sp-mood sp-mood--" + (mood.tone || "muted");
            moodEl.hidden = false;
          } else {
            moodEl.hidden = true;
          }
        }
        setText(cardEl, "[data-sp-solar-kw]", data.energy.solarKw + " kW");
        setText(cardEl, "[data-sp-solar-kwh]", data.energy.solarKwhToday + " kWh");
        setText(
          cardEl,
          "[data-sp-grid-flow]",
          data.energy.gridKw + " kW (" + (data.energy.gridState || "idle") + ")"
        );
        var storageText = data.energy.batterySoc !== null && data.energy.batterySoc !== undefined
          ? data.energy.batterySoc + "% · " + data.energy.batteryKw + " kW (" + (data.energy.batteryState || "idle") + ")"
          : "—";
        setText(cardEl, "[data-sp-storage]", storageText);
        renderSparkline(
          cardEl.querySelector("[data-sp-spark]"),
          cardEl.querySelector("[data-sp-spark-wrap]"),
          data.energy.solarHistory
        );
      } else {
        energyPanel.hidden = true;
      }
    }
  }

  function renderCardError() {
    if (!cardEl) {
      return;
    }
    var overallDot = cardEl.querySelector("[data-sp-overall-dot]");
    var placeholder = cardEl.querySelector("[data-sp-placeholder]");
    var grid = cardEl.querySelector("[data-sp-grid]");
    setDotState(overallDot, "down");
    setText(cardEl, "[data-sp-updated]", "Unavailable");
    if (grid) {
      grid.hidden = true;
    }
    if (placeholder) {
      placeholder.hidden = false;
      placeholder.textContent = "Unable to reach serverphone telemetry right now. It may be restarting or waiting on CORS.";
    }
  }

  var isFetching = false;
  function loadSummary() {
    if (isFetching) {
      return;
    }
    isFetching = true;
    fetch(SUMMARY_URL, { headers: { Accept: "application/json" } })
      .then(function (res) {
        if (!res.ok) {
          throw new Error("HTTP " + res.status);
        }
        return res.json();
      })
      .then(function (data) {
        var summary = computeOverallState(data);
        renderStrip(data, summary);
        renderCard(data, summary);
      })
      .catch(function () {
        renderStripError();
        renderCardError();
      })
      .finally(function () {
        isFetching = false;
      });
  }

  loadSummary();

  window.setInterval(function () {
    if (!document.hidden) {
      loadSummary();
    }
  }, REFRESH_INTERVAL_MS);
})();

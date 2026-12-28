/**
 * Stream Discord Rich Presence v2.0 — Popup Control Center
 * Manages Miruro, VidBox, Cinejoy tabs, live Discord card previews, watch stats/history, and privacy controls.
 */

const DEFAULT_APP_ID = "1563994278965813358";

function formatDuration(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  if (sec < 60) return sec > 0 ? `${sec}s` : "0m";
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

function formatClock(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function formatRelativeTime(ts) {
  if (!ts) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return "Yesterday";
  return `${diffDay}d ago`;
}

function getTodayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

document.addEventListener("DOMContentLoaded", async () => {
  // Header & Shared
  const btnGlobalPause = document.getElementById("btnGlobalPause");
  const globalPauseLabel = document.getElementById("globalPauseLabel");
  const btnReconnect = document.getElementById("btnReconnect");
  const statusDot = document.getElementById("statusDot");
  const statusText = document.getElementById("statusText");

  // Tabs
  const tabs = {
    miruro: { btn: document.getElementById("tabBtnMiruro"), panel: document.getElementById("panelMiruro") },
    vidbox: { btn: document.getElementById("tabBtnVidbox"), panel: document.getElementById("panelVidbox") },
    cinejoy: { btn: document.getElementById("tabBtnCinejoy"), panel: document.getElementById("panelCinejoy") },
    stats: { btn: document.getElementById("tabBtnStats"), panel: document.getElementById("panelStats") }
  };

  // Service preview DOM map
  const serviceEls = {
    miruro: {
      fallbackIcon: "icons/icon-48.png",
      label: "Miruro",
      verb: document.getElementById("miruroPreviewVerb"),
      badge: document.getElementById("miruroPreviewBadge"),
      poster: document.getElementById("miruroPreviewPoster"),
      subicon: document.getElementById("miruroPreviewSubicon"),
      title: document.getElementById("miruroPreviewTitle"),
      desc: document.getElementById("miruroPreviewDesc"),
      progressWrap: document.getElementById("miruroProgressWrap"),
      progressFill: document.getElementById("miruroProgressFill"),
      timeElapsed: document.getElementById("miruroTimeElapsed"),
      timeTotal: document.getElementById("miruroTimeTotal"),
      buttonsWrap: document.getElementById("miruroButtonsWrap"),
      masterSwitch: document.getElementById("miruroMasterSwitch"),
      optBrowsing: document.getElementById("miruroOptBrowsing"),
      optTimestamps: document.getElementById("miruroOptTimestamps"),
      optCover: document.getElementById("miruroOptCover"),
      optButtons: document.getElementById("miruroOptButtons")
    },
    vidbox: {
      fallbackIcon: "icons/vidbox-icon.png",
      label: "VidBox",
      verb: document.getElementById("vidboxPreviewVerb"),
      badge: document.getElementById("vidboxPreviewBadge"),
      poster: document.getElementById("vidboxPreviewPoster"),
      subicon: document.getElementById("vidboxPreviewSubicon"),
      title: document.getElementById("vidboxPreviewTitle"),
      desc: document.getElementById("vidboxPreviewDesc"),
      progressWrap: document.getElementById("vidboxProgressWrap"),
      progressFill: document.getElementById("vidboxProgressFill"),
      timeElapsed: document.getElementById("vidboxTimeElapsed"),
      timeTotal: document.getElementById("vidboxTimeTotal"),
      buttonsWrap: document.getElementById("vidboxButtonsWrap"),
      masterSwitch: document.getElementById("vidboxMasterSwitch"),
      optBrowsing: document.getElementById("vidboxOptBrowsing"),
      optTimestamps: document.getElementById("vidboxOptTimestamps"),
      optCover: document.getElementById("vidboxOptCover"),
      optButtons: document.getElementById("vidboxOptButtons")
    },
    cinejoy: {
      fallbackIcon: "icons/cinejoy-icon.png",
      label: "Cinejoy",
      verb: document.getElementById("cinejoyPreviewVerb"),
      badge: document.getElementById("cinejoyPreviewBadge"),
      poster: document.getElementById("cinejoyPreviewPoster"),
      subicon: document.getElementById("cinejoyPreviewSubicon"),
      title: document.getElementById("cinejoyPreviewTitle"),
      desc: document.getElementById("cinejoyPreviewDesc"),
      progressWrap: document.getElementById("cinejoyProgressWrap"),
      progressFill: document.getElementById("cinejoyProgressFill"),
      timeElapsed: document.getElementById("cinejoyTimeElapsed"),
      timeTotal: document.getElementById("cinejoyTimeTotal"),
      buttonsWrap: document.getElementById("cinejoyButtonsWrap"),
      masterSwitch: document.getElementById("cinejoyMasterSwitch"),
      optBrowsing: document.getElementById("cinejoyOptBrowsing"),
      optTimestamps: document.getElementById("cinejoyOptTimestamps"),
      optCover: document.getElementById("cinejoyOptCover"),
      optButtons: document.getElementById("cinejoyOptButtons")
    }
  };

  // Miruro rewatch extras
  const miruroAnilistUsername = document.getElementById("miruroAnilistUsername");
  const miruroRewatchStatus = document.getElementById("miruroRewatchStatus");

  // Stats & Advanced elements
  const statTotalTime = document.getElementById("statTotalTime");
  const statTodayTime = document.getElementById("statTodayTime");
  const statSessions = document.getElementById("statSessions");
  const statStreak = document.getElementById("statStreak");
  const segMiruro = document.getElementById("segMiruro");
  const segVidbox = document.getElementById("segVidbox");
  const segCinejoy = document.getElementById("segCinejoy");
  const legMiruro = document.getElementById("legMiruro");
  const legVidbox = document.getElementById("legVidbox");
  const legCinejoy = document.getElementById("legCinejoy");
  const historyList = document.getElementById("historyList");
  const btnClearHistory = document.getElementById("btnClearHistory");
  const styleButtons = Array.from(document.querySelectorAll("#styleGroup .seg-btn"));
  const selectIdleClear = document.getElementById("selectIdleClear");

  // Discord Config
  const inputUserId = document.getElementById("inputUserId");
  const inputAppId = document.getElementById("inputAppId");
  const btnSaveConfig = document.getElementById("btnSaveConfig");
  const btnResetConfig = document.getElementById("btnResetConfig");
  const saveFeedback = document.getElementById("saveFeedback");

  // Track active timestamps for live ticking preview bars
  const activeTimestamps = {
    miruro: null,
    vidbox: null,
    cinejoy: null
  };

  // Load state from storage
  const data = await chrome.storage.local.get([
    "activeTab",
    "globalPaused",
    "activityStyle",
    "idleClearMinutes",
    "miruro_enabled", "miruro_browsing", "miruro_timestamps", "miruro_cover", "miruro_buttons",
    "miruro_anilist_username", "miruro_rewatch_debug", "miruro_lastPresence",
    "vidbox_enabled", "vidbox_browsing", "vidbox_timestamps", "vidbox_cover", "vidbox_buttons", "vidbox_lastPresence",
    "cinejoy_enabled", "cinejoy_browsing", "cinejoy_timestamps", "cinejoy_cover", "cinejoy_buttons", "cinejoy_lastPresence",
    "enabled", "browsing", "timestamps", "cover", "buttons", "lastPresence",
    "discordUserId", "discordAppId", "discordConnected", "discordUser",
    "watchStats", "watchHistory"
  ]);

  // Tab switcher
  function switchTab(tabKey) {
    const chosen = tabs[tabKey] ? tabKey : "miruro";
    for (const [k, obj] of Object.entries(tabs)) {
      const isAct = k === chosen;
      obj.btn.classList.toggle("active", isAct);
      obj.panel.classList.toggle("active", isAct);
    }
    chrome.storage.local.set({ activeTab: chosen });
  }

  for (const [k, obj] of Object.entries(tabs)) {
    obj.btn.addEventListener("click", () => switchTab(k));
  }
  switchTab(data.activeTab || "miruro");

  // Global Privacy Pause button
  let isGlobalPaused = Boolean(data.globalPaused);
  function renderGlobalPauseUI(paused) {
    isGlobalPaused = Boolean(paused);
    btnGlobalPause.classList.toggle("muted", isGlobalPaused);
    globalPauseLabel.textContent = isGlobalPaused ? "MUTED" : "LIVE";
  }
  renderGlobalPauseUI(isGlobalPaused);

  btnGlobalPause.addEventListener("click", () => {
    const next = !isGlobalPaused;
    renderGlobalPauseUI(next);
    chrome.storage.local.set({ globalPaused: next });
  });

  // Manual Reconnect / Sync button
  btnReconnect.addEventListener("click", () => {
    btnReconnect.textContent = "...";
    chrome.runtime.sendMessage({ type: "RECONNECT_BRIDGE" }).catch(() => {});
    chrome.runtime.sendMessage({ type: "FORCE_PRESENCE_SYNC" }).catch(() => {});
    setTimeout(() => {
      btnReconnect.textContent = "↻ Sync";
    }, 900);
  });

  // Populate Service Toggles
  const miruroEnabled = data.miruro_enabled !== undefined ? data.miruro_enabled : (data.enabled !== false);
  serviceEls.miruro.masterSwitch.checked = miruroEnabled;
  serviceEls.miruro.optBrowsing.checked = data.miruro_browsing !== undefined ? data.miruro_browsing : (data.browsing !== false);
  serviceEls.miruro.optTimestamps.checked = data.miruro_timestamps !== undefined ? data.miruro_timestamps : (data.timestamps !== false);
  serviceEls.miruro.optCover.checked = data.miruro_cover !== undefined ? data.miruro_cover : (data.cover !== false);
  serviceEls.miruro.optButtons.checked = data.miruro_buttons !== undefined ? data.miruro_buttons : (data.buttons !== false);
  if (miruroAnilistUsername) miruroAnilistUsername.value = data.miruro_anilist_username || "";

  const vidboxEnabled = data.vidbox_enabled !== undefined ? data.vidbox_enabled : true;
  serviceEls.vidbox.masterSwitch.checked = vidboxEnabled;
  serviceEls.vidbox.optBrowsing.checked = data.vidbox_browsing !== undefined ? data.vidbox_browsing : true;
  serviceEls.vidbox.optTimestamps.checked = data.vidbox_timestamps !== undefined ? data.vidbox_timestamps : true;
  serviceEls.vidbox.optCover.checked = data.vidbox_cover !== undefined ? data.vidbox_cover : true;
  serviceEls.vidbox.optButtons.checked = data.vidbox_buttons !== undefined ? data.vidbox_buttons : true;

  const cinejoyEnabled = data.cinejoy_enabled !== undefined ? data.cinejoy_enabled : true;
  serviceEls.cinejoy.masterSwitch.checked = cinejoyEnabled;
  serviceEls.cinejoy.optBrowsing.checked = data.cinejoy_browsing !== undefined ? data.cinejoy_browsing : true;
  serviceEls.cinejoy.optTimestamps.checked = data.cinejoy_timestamps !== undefined ? data.cinejoy_timestamps : true;
  serviceEls.cinejoy.optCover.checked = data.cinejoy_cover !== undefined ? data.cinejoy_cover : true;
  serviceEls.cinejoy.optButtons.checked = data.cinejoy_buttons !== undefined ? data.cinejoy_buttons : true;

  // Bind Service Event Listeners
  function bindServiceControls(svc, legacyMirror = false) {
    const els = serviceEls[svc];
    els.masterSwitch.addEventListener("change", () => {
      const val = els.masterSwitch.checked;
      const update = { [`${svc}_enabled`]: val };
      if (legacyMirror) update.enabled = val;
      chrome.storage.local.set(update);
      chrome.storage.local.get([`${svc}_lastPresence`], (res) => {
        renderServicePreview(svc, res[`${svc}_lastPresence`], val);
      });
    });

    const optMap = [
      ["optBrowsing", "browsing"],
      ["optTimestamps", "timestamps"],
      ["optCover", "cover"],
      ["optButtons", "buttons"]
    ];
    for (const [elKey, key] of optMap) {
      els[elKey].addEventListener("change", () => {
        const val = els[elKey].checked;
        const update = { [`${svc}_${key}`]: val };
        if (legacyMirror) update[key] = val;
        chrome.storage.local.set(update);
      });
    }
  }

  bindServiceControls("miruro", true);
  bindServiceControls("vidbox", false);
  bindServiceControls("cinejoy", false);

  if (miruroAnilistUsername) {
    miruroAnilistUsername.addEventListener("change", () => {
      const username = miruroAnilistUsername.value.trim().replace(/^@/, "");
      miruroAnilistUsername.value = username;
      chrome.storage.local.set({ miruro_anilist_username: username }, () => {
        chrome.runtime.sendMessage({ type: "FORCE_PRESENCE_SYNC" }).catch(() => {});
      });
    });
  }

  // Activity Display Style selector
  const initialStyle = data.activityStyle || "detailed";
  function renderStyleButtons(activeStyle) {
    for (const btn of styleButtons) {
      btn.classList.toggle("active", btn.dataset.style === activeStyle);
    }
  }
  renderStyleButtons(initialStyle);
  for (const btn of styleButtons) {
    btn.addEventListener("click", () => {
      const st = btn.dataset.style;
      renderStyleButtons(st);
      chrome.storage.local.set({ activityStyle: st });
    });
  }

  // Auto-Clear When Paused dropdown
  selectIdleClear.value = String(data.idleClearMinutes || 0);
  selectIdleClear.addEventListener("change", () => {
    chrome.storage.local.set({ idleClearMinutes: Number(selectIdleClear.value) || 0 });
  });

  // Discord Config fields
  inputUserId.value = data.discordUserId || "";
  inputAppId.value = data.discordAppId || "";

  btnSaveConfig.addEventListener("click", () => {
    const userId = inputUserId.value.trim().replace(/\D/g, "");
    const appId = inputAppId.value.trim().replace(/\D/g, "");
    const anilistUser = miruroAnilistUsername ? miruroAnilistUsername.value.trim().replace(/^@/, "") : "";

    inputUserId.value = userId;
    inputAppId.value = appId;
    if (miruroAnilistUsername) miruroAnilistUsername.value = anilistUser;

    chrome.storage.local.set({
      discordUserId: userId,
      discordAppId: appId,
      miruro_anilist_username: anilistUser
    }, () => {
      chrome.runtime.sendMessage({
        type: "UPDATE_CONFIG",
        clientId: appId || DEFAULT_APP_ID,
        userId
      }).catch(() => {});
      chrome.runtime.sendMessage({ type: "FORCE_PRESENCE_SYNC" }).catch(() => {});
      showFeedback("Settings saved!");
    });
  });

  btnResetConfig.addEventListener("click", () => {
    inputUserId.value = "";
    inputAppId.value = "";
    chrome.storage.local.set({ discordUserId: "", discordAppId: "" }, () => {
      chrome.runtime.sendMessage({
        type: "UPDATE_CONFIG",
        clientId: DEFAULT_APP_ID,
        userId: ""
      }).catch(() => {});
      chrome.runtime.sendMessage({ type: "FORCE_PRESENCE_SYNC" }).catch(() => {});
      showFeedback("Reset to default App ID!");
    });
  });

  btnClearHistory.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "CLEAR_WATCH_HISTORY" }, () => {
      renderStatsAndHistory(null, []);
    });
  });

  function showFeedback(text) {
    saveFeedback.textContent = text;
    saveFeedback.style.display = "block";
    setTimeout(() => { saveFeedback.style.display = "none"; }, 2400);
  }

  // Initial Renders
  updateDiscordStatus(Boolean(data.discordConnected), data.discordUser, !data.discordConnected);
  renderServicePreview("miruro", data.miruro_lastPresence || (data.lastPresence?.name?.includes("Miruro") ? data.lastPresence : null), miruroEnabled);
  renderServicePreview("vidbox", data.vidbox_lastPresence, vidboxEnabled);
  renderServicePreview("cinejoy", data.cinejoy_lastPresence, cinejoyEnabled);
  updateMiruroRewatchStatus(data.miruro_rewatch_debug);
  renderStatsAndHistory(data.watchStats, data.watchHistory);

  chrome.runtime.sendMessage({ type: "CHECK_DISCORD_STATUS" }, (res) => {
    if (res && res.connected) updateDiscordStatus(true, res.user);
  });

  // Live ticking progress bars (every 1s)
  function tickProgressBars() {
    const now = Math.floor(Date.now() / 1000);
    for (const svc of ["miruro", "vidbox", "cinejoy"]) {
      const ts = activeTimestamps[svc];
      const els = serviceEls[svc];
      if (!ts || !ts.start || !ts.end || ts.end <= ts.start) {
        els.progressWrap.classList.remove("visible");
        continue;
      }
      const total = ts.end - ts.start;
      const elapsed = Math.min(total, Math.max(0, now - ts.start));
      const pct = total > 0 ? (elapsed / total) * 100 : 0;
      els.progressWrap.classList.add("visible");
      els.progressFill.style.width = `${pct.toFixed(1)}%`;
      els.timeElapsed.textContent = formatClock(elapsed);
      els.timeTotal.textContent = formatClock(total);
    }
  }
  tickProgressBars();
  setInterval(tickProgressBars, 1000);

  // Live storage listener
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.globalPaused) renderGlobalPauseUI(changes.globalPaused.newValue);
    if (changes.discordConnected || changes.discordUser) {
      chrome.storage.local.get(["discordConnected", "discordUser"], (res) => {
        updateDiscordStatus(Boolean(res.discordConnected), res.discordUser);
      });
    }
    if (changes.miruro_lastPresence || changes.miruro_enabled || changes.miruro_rewatch_debug) {
      chrome.storage.local.get(["miruro_lastPresence", "miruro_enabled", "miruro_rewatch_debug"], (res) => {
        renderServicePreview("miruro", res.miruro_lastPresence, res.miruro_enabled !== false);
        updateMiruroRewatchStatus(res.miruro_rewatch_debug);
      });
    }
    if (changes.vidbox_lastPresence || changes.vidbox_enabled) {
      chrome.storage.local.get(["vidbox_lastPresence", "vidbox_enabled"], (res) => {
        renderServicePreview("vidbox", res.vidbox_lastPresence, res.vidbox_enabled !== false);
      });
    }
    if (changes.cinejoy_lastPresence || changes.cinejoy_enabled) {
      chrome.storage.local.get(["cinejoy_lastPresence", "cinejoy_enabled"], (res) => {
        renderServicePreview("cinejoy", res.cinejoy_lastPresence, res.cinejoy_enabled !== false);
      });
    }
    if (changes.watchStats || changes.watchHistory) {
      chrome.storage.local.get(["watchStats", "watchHistory"], (res) => {
        renderStatsAndHistory(res.watchStats, res.watchHistory);
      });
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "DISCORD_STATUS_UPDATE") {
      updateDiscordStatus(Boolean(msg.connected), msg.user ? msg.user.username : null);
    }
  });

  function updateDiscordStatus(connected, username, connecting = false) {
    statusDot.className = "status-dot";
    if (connected) {
      statusDot.classList.add("connected");
      statusText.textContent = username ? `Connected as @${username}` : "Discord Connected • Port 19890";
      statusText.style.color = "#4ade80";
    } else if (connecting) {
      statusText.textContent = "Connecting to Bridge...";
      statusText.style.color = "#fcd34d";
    } else {
      statusDot.classList.add("disconnected");
      statusText.textContent = "Bridge Offline — Run setup-bridge.bat";
      statusText.style.color = "#f87171";
    }
  }

  function updateMiruroRewatchStatus(debug) {
    if (!miruroRewatchStatus) return;
    if (!debug || !debug.anilistId) {
      miruroRewatchStatus.textContent = "Fallback if AniList isn't linked directly in Miruro.";
      miruroRewatchStatus.style.color = "#5d667a";
      return;
    }

    const activeSources = Object.entries(debug.sources || {})
      .filter(([, v]) => v === true)
      .map(([k]) => k);

    if (debug.isRewatching) {
      const via = activeSources.length ? activeSources.join(", ") : "auto";
      miruroRewatchStatus.textContent = `Rewatching detected (#${debug.anilistId} via ${via})`;
      miruroRewatchStatus.style.color = "#c084fc";
      return;
    }

    const hasTracker = Boolean(debug.linkedAniListUserId || debug.configuredUsername || debug.localTracker);
    if (!hasTracker) {
      miruroRewatchStatus.textContent = "No AniList/MAL link found — enter your AniList username above.";
      miruroRewatchStatus.style.color = "#fbbf24";
    } else {
      const sourceLabel = debug.configuredUsername
        ? `@${debug.configuredUsername}`
        : (debug.linkedAniListUserId ? `ID ${debug.linkedAniListUserId}` : debug.localTracker);
      miruroRewatchStatus.textContent = `Checked #${debug.anilistId} (${sourceLabel}): not marked Rewatching.`;
      miruroRewatchStatus.style.color = "#8b95ab";
    }
  }

  function renderServicePreview(svc, presence, enabled) {
    const els = serviceEls[svc];
    activeTimestamps[svc] = null;
    els.progressWrap.classList.remove("visible");
    els.buttonsWrap.classList.remove("visible");
    els.buttonsWrap.textContent = "";
    els.subicon.classList.remove("visible");

    if (!enabled) {
      els.poster.src = els.fallbackIcon;
      els.verb.textContent = `${els.label} Disabled`;
      els.title.textContent = `${els.label} Presence Disabled`;
      els.desc.textContent = "Toggle switch below to enable";
      els.badge.className = "preview-badge badge-idle";
      els.badge.textContent = "OFF";
      return;
    }

    if (!presence) {
      els.poster.src = els.fallbackIcon;
      els.verb.textContent = `Idle on ${els.label}`;
      els.title.textContent = svc === "miruro" ? "No Active Anime" : "No Active Movie / TV";
      els.desc.textContent = `Open ${els.label} to start`;
      els.badge.className = "preview-badge badge-idle";
      els.badge.textContent = "IDLE";
      return;
    }

    els.poster.src = presence.assets?.large_image || els.fallbackIcon;
    els.title.textContent = presence.details || presence.name || els.label;
    els.desc.textContent = presence.state || "Active";
    els.verb.textContent = presence.name && presence.name !== els.label
      ? `Watching ${presence.name}`
      : `On ${els.label}`;

    if (presence.assets?.small_image) {
      els.subicon.src = presence.assets.small_image;
      els.subicon.classList.add("visible");
    }

    const smallText = (presence.assets?.small_text || "").toLowerCase();
    const stateText = (presence.state || "").toLowerCase();
    const detailsText = (presence.details || "").toLowerCase();

    els.badge.className = "preview-badge";
    if (stateText.includes("rewatching") || smallText.includes("rewatching")) {
      els.badge.classList.add("badge-rewatching");
      els.badge.textContent = smallText.includes("paused") ? "PAUSED • REWATCH" : "REWATCHING";
    } else if (smallText === "playing") {
      els.badge.classList.add("badge-playing");
      els.badge.textContent = "PLAYING";
    } else if (smallText.includes("paused")) {
      els.badge.classList.add("badge-paused");
      els.badge.textContent = "PAUSED";
    } else if (detailsText.includes("browsing") || detailsText.includes("viewing") || stateText.includes("details")) {
      els.badge.classList.add("badge-browsing");
      els.badge.textContent = "BROWSING";
    } else {
      els.badge.classList.add("badge-idle");
      els.badge.textContent = "ACTIVE";
    }

    if (presence.timestamps?.start && presence.timestamps?.end) {
      activeTimestamps[svc] = presence.timestamps;
      tickProgressBars();
    }

    if (Array.isArray(presence.buttons) && presence.buttons.length > 0) {
      for (const b of presence.buttons.slice(0, 2)) {
        const pill = document.createElement("div");
        pill.className = "dc-btn-pill";
        pill.textContent = b.label || "Open";
        els.buttonsWrap.appendChild(pill);
      }
      els.buttonsWrap.classList.add("visible");
    }
  }

  function renderStatsAndHistory(stats, history) {
    const s = stats || {};
    const total = s.totalSeconds || 0;
    const todaySec = s.dailyDate === getTodayKey() ? (s.dailySeconds || 0) : 0;
    const mSec = s.miruroSeconds || 0;
    const vSec = s.vidboxSeconds || 0;
    const cSec = s.cinejoySeconds || 0;

    statTotalTime.textContent = formatDuration(total);
    statTodayTime.textContent = `Today: ${formatDuration(todaySec)}`;
    statSessions.textContent = String(s.sessions || 0);
    statStreak.textContent = s.rewatchSessions > 0
      ? `Streak: ${s.streakDays || 0}d • ${s.rewatchSessions} re`
      : `Streak: ${s.streakDays || 0}d`;

    const denom = Math.max(1, mSec + vSec + cSec);
    segMiruro.style.width = total > 0 ? `${(mSec / denom) * 100}%` : "0%";
    segVidbox.style.width = total > 0 ? `${(vSec / denom) * 100}%` : "0%";
    segCinejoy.style.width = total > 0 ? `${(cSec / denom) * 100}%` : "0%";
    legMiruro.textContent = formatDuration(mSec);
    legVidbox.textContent = formatDuration(vSec);
    legCinejoy.textContent = formatDuration(cSec);

    historyList.textContent = "";
    const items = Array.isArray(history) ? history : [];
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "Start watching an episode or movie to build your local history.";
      historyList.appendChild(empty);
      return;
    }

    for (const item of items.slice(0, 12)) {
      const row = document.createElement(item.url ? "a" : "div");
      row.className = "history-item";
      if (item.url) {
        row.href = item.url;
        row.target = "_blank";
        row.rel = "noopener noreferrer";
      }

      const thumb = document.createElement("img");
      thumb.className = "history-thumb";
      thumb.src = item.poster || (item.service === "vidbox" ? "icons/vidbox-icon.png" : item.service === "cinejoy" ? "icons/cinejoy-icon.png" : "icons/icon-48.png");
      thumb.alt = "";

      const meta = document.createElement("div");
      meta.className = "history-meta";
      const name = document.createElement("div");
      name.className = "history-name";
      name.textContent = item.title || "Untitled";
      const sub = document.createElement("div");
      sub.className = "history-sub";
      const svcLabel = item.service === "vidbox" ? "VidBox" : item.service === "cinejoy" ? "Cinejoy" : "Miruro";
      sub.textContent = `${svcLabel}${item.subtitle ? ` • ${item.subtitle}` : ""}`;
      meta.appendChild(name);
      meta.appendChild(sub);

      const right = document.createElement("div");
      right.className = "history-right";
      const timeEl = document.createElement("div");
      timeEl.className = "history-time";
      timeEl.textContent = formatRelativeTime(item.timestamp);
      right.appendChild(timeEl);
      if (item.isRewatching) {
        const chip = document.createElement("span");
        chip.className = "rewatch-chip";
        chip.textContent = "REWATCH";
        right.appendChild(chip);
      }

      row.appendChild(thumb);
      row.appendChild(meta);
      row.appendChild(right);
      historyList.appendChild(row);
    }
  }
});

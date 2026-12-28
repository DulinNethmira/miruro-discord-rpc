/**
 * Miruro, VidBox & Cinejoy Discord Rich Presence — Background Service Worker
 * Coordinates content scripts, tab lifecycles, tri-service arbitration, settings, and offscreen Discord bridge.
 */

const MIRURO_URL_PATTERNS = [
  "*://*.miruro.tv/*",
  "*://*.miruro.cx/*",
  "*://*.miruro.online/*"
];

const VIDBOX_URL_PATTERNS = [
  "*://*.vidbox.wtf/*",
  "*://*.vidbox.to/*",
  "*://*.vidbox.cc/*",
  "*://*.vidbox.ag/*",
  "*://*.vidbox.me/*"
];

const CINEJOY_URL_PATTERNS = [
  "*://*.cinejoy.pk/*",
  "*://cinejoy.pk/*"
];

// In-memory state tracking
const activePresences = {
  miruro: null,
  vidbox: null,
  cinejoy: null
};

const activePlayback = {
  miruro: false,
  vidbox: false,
  cinejoy: false
};

const pausedSince = {
  miruro: null,
  vidbox: null,
  cinejoy: null
};

let lastActiveService = "miruro";
let lastStatsTick = Date.now();
let currentTrackedKey = null;
let currentTrackedService = null;

function getTodayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getYesterdayKey() {
  const d = new Date(Date.now() - 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isActivityPaused(activity) {
  if (!activity) return false;
  const st = (activity.assets?.small_text || "").toLowerCase();
  return st.includes("paused");
}

function isActivityPlaying(activity) {
  if (!activity) return false;
  const st = (activity.assets?.small_text || "").toLowerCase();
  return st === "playing" || st === "rewatching";
}

function formatActivityByStyle(activity, style) {
  if (!activity || !style || style === "detailed") return activity;

  const clone = {
    ...activity,
    assets: activity.assets ? { ...activity.assets } : undefined
  };

  const isPlaying = isActivityPlaying(clone) || isActivityPaused(clone);
  if (!isPlaying) return clone;

  if (style === "minimal") {
    // Strip episode/movie subtitle after " - " for a cleaner compact look
    if (clone.state && clone.state.includes(" - ")) {
      clone.state = clone.state.split(" - ")[0].trim();
    }
  } else if (style === "stealth") {
    // Hide exact episode/movie title & buttons, keep generic watching state
    clone.name = "Streaming";
    clone.details = "Watching something";
    clone.state = isActivityPaused(clone) ? "Paused" : "Online";
    delete clone.timestamps;
    delete clone.buttons;
  }

  return clone;
}

async function updateToolbarBadge(globalPaused) {
  try {
    if (globalPaused) {
      await chrome.action.setBadgeText({ text: "OFF" });
      await chrome.action.setBadgeBackgroundColor({ color: "#475569" });
    } else {
      await chrome.action.setBadgeText({ text: "" });
    }
  } catch (_) {}
}

function ensureHeartbeatAlarm() {
  try {
    chrome.alarms.get("rpc_heartbeat", (alarm) => {
      if (!alarm) {
        chrome.alarms.create("rpc_heartbeat", { periodInMinutes: 1 });
      }
    });
  } catch (_) {}
}

async function recordWatchTick(forceSessionIncrement = false) {
  try {
    const now = Date.now();
    const rawDelta = Math.floor((now - lastStatsTick) / 1000);
    lastStatsTick = now;

    // Only track real active playback (never browsing or paused)
    const playingService = activePlayback.cinejoy
      ? "cinejoy"
      : activePlayback.vidbox
      ? "vidbox"
      : activePlayback.miruro
      ? "miruro"
      : null;

    if (!playingService || !activePresences[playingService]) {
      currentTrackedKey = null;
      currentTrackedService = null;
      return;
    }

    const activity = activePresences[playingService];
    const title = activity.details || activity.name || "Unknown";
    const state = activity.state || "";
    const poster = activity.assets?.large_image || "";
    const url = activity.buttons?.[0]?.url || "";
    const isRewatching = state.toLowerCase().includes("rewatching") || (activity.assets?.small_text || "").toLowerCase().includes("rewatching");
    const mediaKey = `${playingService}:${title}:${state}`;

    // Cap delta to 90s so PC sleep/resume doesn't inflate watch time
    const deltaSec = rawDelta > 0 ? Math.min(rawDelta, 90) : 0;
    const isNewSession = mediaKey !== currentTrackedKey || forceSessionIncrement;
    currentTrackedKey = mediaKey;
    currentTrackedService = playingService;

    if (deltaSec === 0 && !isNewSession) return;

    const stored = await chrome.storage.local.get(["watchStats", "watchHistory"]);
    const today = getTodayKey();
    const yesterday = getYesterdayKey();

    const stats = stored.watchStats || {
      totalSeconds: 0,
      miruroSeconds: 0,
      vidboxSeconds: 0,
      cinejoySeconds: 0,
      sessions: 0,
      rewatchSessions: 0,
      dailyDate: today,
      dailySeconds: 0,
      streakDays: 0,
      lastWatchDate: null
    };

    if (stats.dailyDate !== today) {
      stats.dailyDate = today;
      stats.dailySeconds = 0;
    }

    if (stats.lastWatchDate !== today) {
      if (stats.lastWatchDate === yesterday) {
        stats.streakDays = (stats.streakDays || 0) + 1;
      } else {
        stats.streakDays = 1;
      }
      stats.lastWatchDate = today;
    }

    stats.totalSeconds = (stats.totalSeconds || 0) + deltaSec;
    stats.dailySeconds = (stats.dailySeconds || 0) + deltaSec;
    if (playingService === "miruro") stats.miruroSeconds = (stats.miruroSeconds || 0) + deltaSec;
    if (playingService === "vidbox") stats.vidboxSeconds = (stats.vidboxSeconds || 0) + deltaSec;
    if (playingService === "cinejoy") stats.cinejoySeconds = (stats.cinejoySeconds || 0) + deltaSec;

    if (isNewSession) {
      stats.sessions = (stats.sessions || 0) + 1;
      if (isRewatching) stats.rewatchSessions = (stats.rewatchSessions || 0) + 1;
    }

    let history = Array.isArray(stored.watchHistory) ? stored.watchHistory : [];
    const existingIdx = history.findIndex((h) => h.key === mediaKey);
    if (existingIdx >= 0) {
      const existing = history[existingIdx];
      existing.timestamp = now;
      existing.watchedSec = (existing.watchedSec || 0) + deltaSec;
      existing.isRewatching = existing.isRewatching || isRewatching;
      if (poster) existing.poster = poster;
      if (url) existing.url = url;
      history.splice(existingIdx, 1);
      history.unshift(existing);
    } else {
      history.unshift({
        key: mediaKey,
        service: playingService,
        title,
        subtitle: state,
        poster,
        url,
        isRewatching,
        watchedSec: deltaSec,
        timestamp: now
      });
    }
    history = history.slice(0, 20);

    await chrome.storage.local.set({ watchStats: stats, watchHistory: history });
  } catch (_) {}
}

// Ensure Origin header bypass rules are active for local Discord WebSocket probe
async function ensureOriginRules() {
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1001, 1002],
      addRules: [
        {
          id: 1001,
          priority: 10,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              { header: "Origin", operation: "set", value: "https://discord.com" }
            ]
          },
          condition: {
            urlFilter: "||127.0.0.1",
            resourceTypes: ["websocket", "xmlhttprequest", "other"]
          }
        },
        {
          id: 1002,
          priority: 10,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              { header: "Origin", operation: "set", value: "https://discord.com" }
            ]
          },
          condition: {
            urlFilter: "127.0.0.1",
            resourceTypes: ["websocket", "xmlhttprequest", "other"]
          }
        }
      ]
    });
    console.log("[ServiceWorker] Dynamic declarativeNetRequest rules registered.");
  } catch (err) {
    console.warn("[ServiceWorker] Rule registration warning:", err);
  }
}

// Initialize default settings on install
chrome.runtime.onInstalled.addListener(async () => {
  const data = await chrome.storage.local.get([
    "miruro_enabled",
    "miruro_browsing",
    "miruro_timestamps",
    "miruro_cover",
    "miruro_buttons",
    "vidbox_enabled",
    "vidbox_browsing",
    "vidbox_timestamps",
    "vidbox_cover",
    "vidbox_buttons",
    "cinejoy_enabled",
    "cinejoy_browsing",
    "cinejoy_timestamps",
    "cinejoy_cover",
    "cinejoy_buttons",
    "enabled",
    "browsing",
    "timestamps",
    "cover",
    "buttons",
    "discordUserId",
    "discordAppId",
    "activeTab"
  ]);

  const defaults = {
    // Miruro settings (preserving legacy 'enabled' if previously set)
    miruro_enabled: data.miruro_enabled !== undefined ? data.miruro_enabled : (data.enabled !== false),
    miruro_browsing: data.miruro_browsing !== undefined ? data.miruro_browsing : (data.browsing !== false),
    miruro_timestamps: data.miruro_timestamps !== undefined ? data.miruro_timestamps : (data.timestamps !== false),
    miruro_cover: data.miruro_cover !== undefined ? data.miruro_cover : (data.cover !== false),
    miruro_buttons: data.miruro_buttons !== undefined ? data.miruro_buttons : (data.buttons !== false),

    // VidBox settings
    vidbox_enabled: data.vidbox_enabled !== undefined ? data.vidbox_enabled : true,
    vidbox_browsing: data.vidbox_browsing !== undefined ? data.vidbox_browsing : true,
    vidbox_timestamps: data.vidbox_timestamps !== undefined ? data.vidbox_timestamps : true,
    vidbox_cover: data.vidbox_cover !== undefined ? data.vidbox_cover : true,
    vidbox_buttons: data.vidbox_buttons !== undefined ? data.vidbox_buttons : true,

    // Cinejoy settings
    cinejoy_enabled: data.cinejoy_enabled !== undefined ? data.cinejoy_enabled : true,
    cinejoy_browsing: data.cinejoy_browsing !== undefined ? data.cinejoy_browsing : true,
    cinejoy_timestamps: data.cinejoy_timestamps !== undefined ? data.cinejoy_timestamps : true,
    cinejoy_cover: data.cinejoy_cover !== undefined ? data.cinejoy_cover : true,
    cinejoy_buttons: data.cinejoy_buttons !== undefined ? data.cinejoy_buttons : true,

    // Shared Discord Settings & v2.0 Features
    discordUserId: data.discordUserId || "",
    discordAppId: data.discordAppId || "",
    activeTab: data.activeTab || "miruro",
    globalPaused: false,
    activityStyle: "detailed",
    idleClearMinutes: 0,

    miruro_lastPresence: null,
    vidbox_lastPresence: null,
    cinejoy_lastPresence: null,
    lastPresence: null,
    discordConnected: false,
    discordPort: null
  };

  await chrome.storage.local.set(defaults);
  await ensureOriginRules();
  await ensureOffscreenDocument();
  ensureHeartbeatAlarm();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureOriginRules();
  await ensureOffscreenDocument();
  ensureHeartbeatAlarm();
  const s = await chrome.storage.local.get(["globalPaused"]);
  await updateToolbarBadge(Boolean(s.globalPaused));
});

// Keyboard shortcut: Alt+Shift+P toggles global privacy pause
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "toggle-presence") {
    const s = await chrome.storage.local.get(["globalPaused"]);
    const nextPaused = !Boolean(s.globalPaused);
    await chrome.storage.local.set({ globalPaused: nextPaused });
    await updateToolbarBadge(nextPaused);
    syncDiscordActivity();
  }
});

// MV3 Heartbeat alarm: tracks watch time & auto-clears idle paused presence
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "rpc_heartbeat") {
    await recordWatchTick();
    await syncDiscordActivity();
  }
});

/**
 * Ensure the offscreen document is open and running the Discord WebSocket engine
 */
async function ensureOffscreenDocument() {
  try {
    if (chrome.offscreen.hasDocument && (await chrome.offscreen.hasDocument())) {
      return;
    }
    if (chrome.runtime.getContexts) {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"]
      });
      if (contexts && contexts.length > 0) return;
    }

    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: [chrome.offscreen.Reason.WEB_RTC || "WEB_RTC"],
      justification: "Maintain live WebSocket connection to local Discord RPC client"
    });
    console.log("[ServiceWorker] Offscreen document launched.");
  } catch (err) {
    console.warn("[ServiceWorker] ensureOffscreenDocument:", err.message);
  }
}

/**
 * Core Presence Arbitration Engine:
 * Selects between Miruro, VidBox, and Cinejoy presence based on video playback and active tab focus.
 */
async function syncDiscordActivity() {
  const settings = await chrome.storage.local.get([
    "miruro_enabled",
    "vidbox_enabled",
    "cinejoy_enabled",
    "enabled",
    "globalPaused",
    "activityStyle",
    "idleClearMinutes"
  ]);

  const globalPaused = Boolean(settings.globalPaused);
  await updateToolbarBadge(globalPaused);

  if (globalPaused) {
    await chrome.storage.local.set({ lastPresence: null });
    chrome.runtime.sendMessage({ type: "CLEAR_ACTIVITY" }).catch(() => {});
    return;
  }

  const miruroEnabled = settings.miruro_enabled !== undefined ? settings.miruro_enabled : (settings.enabled !== false);
  const vidboxEnabled = settings.vidbox_enabled !== undefined ? settings.vidbox_enabled : true;
  const cinejoyEnabled = settings.cinejoy_enabled !== undefined ? settings.cinejoy_enabled : true;
  const activityStyle = settings.activityStyle || "detailed";
  const idleClearMinutes = Number(settings.idleClearMinutes) || 0;
  const now = Date.now();

  function isServiceAllowed(svc) {
    const enabled = svc === "cinejoy" ? cinejoyEnabled : svc === "vidbox" ? vidboxEnabled : miruroEnabled;
    if (!enabled || !activePresences[svc]) return false;
    if (idleClearMinutes > 0 && pausedSince[svc]) {
      const idleMs = now - pausedSince[svc];
      if (idleMs >= idleClearMinutes * 60 * 1000) return false;
    }
    return true;
  }

  let chosenService = null;

  // Rule 1: Active video playback takes absolute priority
  if (activePlayback.cinejoy && isServiceAllowed("cinejoy")) {
    chosenService = "cinejoy";
  } else if (activePlayback.vidbox && isServiceAllowed("vidbox")) {
    chosenService = "vidbox";
  } else if (activePlayback.miruro && isServiceAllowed("miruro")) {
    chosenService = "miruro";
  } else {
    // Rule 2: Most recently updated or active service tab
    if (lastActiveService === "cinejoy" && isServiceAllowed("cinejoy")) {
      chosenService = "cinejoy";
    } else if (lastActiveService === "vidbox" && isServiceAllowed("vidbox")) {
      chosenService = "vidbox";
    } else if (lastActiveService === "miruro" && isServiceAllowed("miruro")) {
      chosenService = "miruro";
    } else if (isServiceAllowed("miruro")) {
      chosenService = "miruro";
    } else if (isServiceAllowed("vidbox")) {
      chosenService = "vidbox";
    } else if (isServiceAllowed("cinejoy")) {
      chosenService = "cinejoy";
    }
  }

  const chosenActivity = chosenService
    ? formatActivityByStyle(activePresences[chosenService], activityStyle)
    : null;

  if (chosenActivity) {
    await chrome.storage.local.set({ lastPresence: chosenActivity });
    chrome.runtime.sendMessage({
      type: "SET_ACTIVITY",
      activity: chosenActivity
    }).catch(() => {});
  } else {
    await chrome.storage.local.set({ lastPresence: null });
    chrome.runtime.sendMessage({ type: "CLEAR_ACTIVITY" }).catch(() => {});
  }
}

/**
 * Check if active tabs remain open for Miruro, VidBox, and Cinejoy.
 */
async function checkAllTabs() {
  try {
    const miruroTabs = await chrome.tabs.query({ url: MIRURO_URL_PATTERNS });
    if (!miruroTabs || miruroTabs.length === 0) {
      activePresences.miruro = null;
      activePlayback.miruro = false;
      await chrome.storage.local.set({ miruro_lastPresence: null });
    }

    const vidboxTabs = await chrome.tabs.query({ url: VIDBOX_URL_PATTERNS });
    if (!vidboxTabs || vidboxTabs.length === 0) {
      activePresences.vidbox = null;
      activePlayback.vidbox = false;
      await chrome.storage.local.set({ vidbox_lastPresence: null });
    }

    const cinejoyTabs = await chrome.tabs.query({ url: CINEJOY_URL_PATTERNS });
    if (!cinejoyTabs || cinejoyTabs.length === 0) {
      activePresences.cinejoy = null;
      activePlayback.cinejoy = false;
      await chrome.storage.local.set({ cinejoy_lastPresence: null });
    }

    await syncDiscordActivity();
  } catch (err) {
    console.warn("[ServiceWorker] checkAllTabs error:", err);
  }
}

chrome.tabs.onRemoved.addListener(() => {
  checkAllTabs();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    checkAllTabs();
  }
});

// Detect tab switching to automatically surface active service
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    if (!tab || !tab.url) return;

    if (
      tab.url.includes("miruro.tv") ||
      tab.url.includes("miruro.cx") ||
      tab.url.includes("miruro.online")
    ) {
      lastActiveService = "miruro";
      syncDiscordActivity();
    } else if (
      tab.url.includes("vidbox.wtf") ||
      tab.url.includes("vidbox.to") ||
      tab.url.includes("vidbox.cc") ||
      tab.url.includes("vidbox.ag") ||
      tab.url.includes("vidbox.me")
    ) {
      lastActiveService = "vidbox";
      syncDiscordActivity();
    } else if (tab.url.includes("cinejoy.pk")) {
      lastActiveService = "cinejoy";
      syncDiscordActivity();
    }
  } catch (_) {}
});

// React to user changes in popup toggles
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local") {
    if (
      changes.miruro_enabled ||
      changes.vidbox_enabled ||
      changes.cinejoy_enabled ||
      changes.enabled ||
      changes.globalPaused ||
      changes.activityStyle ||
      changes.idleClearMinutes
    ) {
      syncDiscordActivity();
      if (changes.miruro_enabled || changes.vidbox_enabled || changes.cinejoy_enabled || changes.enabled) {
        requestTabsPresenceUpdate();
      }
    }
  }
});

async function requestTabsPresenceUpdate() {
  const miruroTabs = await chrome.tabs.query({ url: MIRURO_URL_PATTERNS });
  for (const tab of miruroTabs) {
    chrome.tabs.sendMessage(tab.id, { type: "FORCE_PRESENCE_SYNC" }, { frameId: 0 }).catch(() => {});
  }

  const vidboxTabs = await chrome.tabs.query({ url: VIDBOX_URL_PATTERNS });
  for (const tab of vidboxTabs) {
    chrome.tabs.sendMessage(tab.id, { type: "FORCE_PRESENCE_SYNC" }, { frameId: 0 }).catch(() => {});
  }

  const cinejoyTabs = await chrome.tabs.query({ url: CINEJOY_URL_PATTERNS });
  for (const tab of cinejoyTabs) {
    chrome.tabs.sendMessage(tab.id, { type: "FORCE_PRESENCE_SYNC" }, { frameId: 0 }).catch(() => {});
  }
}

// Message routing center
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  ensureOffscreenDocument();

  // 1. Relay iframe video playback event to top-level content script of the sender tab
  if (message.type === "VIDEO_STATE" || message.type === "MIRURO_VIDEO_STATE") {
    if (sender.tab?.id) {
      chrome.tabs.sendMessage(
        sender.tab.id,
        { type: "VIDEO_STATE", data: message.data },
        { frameId: 0 }
      ).catch(() => {});
      chrome.tabs.sendMessage(
        sender.tab.id,
        { type: "MIRURO_VIDEO_STATE", data: message.data },
        { frameId: 0 }
      ).catch(() => {});
    }
    sendResponse({ received: true });
    return true;
  }

  // 2. Miruro Presence update
  if (message.type === "MIRURO_SET_PRESENCE") {
    activePresences.miruro = message.data;
    activePlayback.miruro = isActivityPlaying(message.data);
    pausedSince.miruro = isActivityPaused(message.data) ? (pausedSince.miruro || Date.now()) : null;
    lastActiveService = "miruro";

    chrome.storage.local.set({ miruro_lastPresence: message.data }).catch(() => {});
    recordWatchTick();
    syncDiscordActivity();
    sendResponse({ received: true });
    return true;
  }

  // 2b. Check MyAnimeList user list status (avoids CORS in content script)
  if (message.type === "CHECK_MAL_LIST_STATUS") {
    const { malId, token } = message;
    if (!malId || !token) {
      sendResponse({ ok: false });
      return false;
    }

    fetch(`https://api.myanimelist.net/v2/anime/${encodeURIComponent(malId)}?fields=my_list_status`, {
      headers: { Authorization: `Bearer ${token}` }
    })
      .then(async (resp) => {
        if (!resp.ok) {
          sendResponse({ ok: false, status: resp.status });
          return;
        }
        const json = await resp.json();
        sendResponse({ ok: true, status: json?.my_list_status || null });
      })
      .catch(() => sendResponse({ ok: false }));

    return true;
  }

  // 3. VidBox Presence update
  if (message.type === "VIDBOX_SET_PRESENCE") {
    activePresences.vidbox = message.data;
    activePlayback.vidbox = isActivityPlaying(message.data);
    pausedSince.vidbox = isActivityPaused(message.data) ? (pausedSince.vidbox || Date.now()) : null;
    lastActiveService = "vidbox";

    chrome.storage.local.set({ vidbox_lastPresence: message.data }).catch(() => {});
    recordWatchTick();
    syncDiscordActivity();
    sendResponse({ received: true });
    return true;
  }

  // 4. Cinejoy Presence update
  if (message.type === "CINEJOY_SET_PRESENCE") {
    activePresences.cinejoy = message.data;
    activePlayback.cinejoy = isActivityPlaying(message.data);
    pausedSince.cinejoy = isActivityPaused(message.data) ? (pausedSince.cinejoy || Date.now()) : null;
    lastActiveService = "cinejoy";

    chrome.storage.local.set({ cinejoy_lastPresence: message.data }).catch(() => {});
    recordWatchTick();
    syncDiscordActivity();
    sendResponse({ received: true });
    return true;
  }

  // 5. Miruro Clear Presence
  if (message.type === "MIRURO_CLEAR_PRESENCE") {
    activePresences.miruro = null;
    activePlayback.miruro = false;
    pausedSince.miruro = null;
    chrome.storage.local.set({ miruro_lastPresence: null }).catch(() => {});
    syncDiscordActivity();
    sendResponse({ received: true });
    return true;
  }

  // 6. VidBox Clear Presence
  if (message.type === "VIDBOX_CLEAR_PRESENCE") {
    activePresences.vidbox = null;
    activePlayback.vidbox = false;
    pausedSince.vidbox = null;
    chrome.storage.local.set({ vidbox_lastPresence: null }).catch(() => {});
    syncDiscordActivity();
    sendResponse({ received: true });
    return true;
  }

  // 7. Cinejoy Clear Presence
  if (message.type === "CINEJOY_CLEAR_PRESENCE") {
    activePresences.cinejoy = null;
    activePlayback.cinejoy = false;
    pausedSince.cinejoy = null;
    chrome.storage.local.set({ cinejoy_lastPresence: null }).catch(() => {});
    syncDiscordActivity();
    sendResponse({ received: true });
    return true;
  }

  // 7b. Clear local Watch History & Stats
  if (message.type === "CLEAR_WATCH_HISTORY") {
    currentTrackedKey = null;
    currentTrackedService = null;
    chrome.storage.local.set({
      watchHistory: [],
      watchStats: {
        totalSeconds: 0,
        miruroSeconds: 0,
        vidboxSeconds: 0,
        cinejoySeconds: 0,
        sessions: 0,
        rewatchSessions: 0,
        dailyDate: getTodayKey(),
        dailySeconds: 0,
        streakDays: 0,
        lastWatchDate: null
      }
    }).then(() => sendResponse({ cleared: true })).catch(() => sendResponse({ cleared: false }));
    return true;
  }

  // 7c. Force Bridge WebSocket reconnect
  if (message.type === "RECONNECT_BRIDGE") {
    ensureOffscreenDocument().then(() => {
      chrome.runtime.sendMessage({ type: "RECONNECT_BRIDGE" }).catch(() => {});
    });
    sendResponse({ reconnecting: true });
    return true;
  }

  // 6. Update Discord connection status from offscreen document
  if (message.type === "DISCORD_STATUS_UPDATE") {
    chrome.storage.local.set({
      discordConnected: Boolean(message.connected),
      discordPort: message.port || null,
      discordUser: message.user ? message.user.username : null
    }).catch(() => {});
    sendResponse({ received: true });
    return true;
  }

  // 7. Query Discord connection status from popup
  if (message.type === "GET_DISCORD_STATUS" || message.type === "CHECK_DISCORD_STATUS") {
    ensureOffscreenDocument();
    chrome.storage.local.get(["discordConnected", "discordPort", "discordUser"], (res) => {
      sendResponse({
        connected: Boolean(res.discordConnected),
        port: res.discordPort || null,
        user: res.discordUser || null
      });
    });
    return true;
  }

  // 8. Update Bridge Client ID Configuration
  if (message.type === "UPDATE_CONFIG") {
    ensureOffscreenDocument();
    chrome.runtime.sendMessage({
      type: "UPDATE_CONFIG",
      clientId: message.clientId
    }).catch(() => {});
    sendResponse({ received: true });
    return true;
  }

  // 9. Force all service tabs to sync presence
  if (message.type === "FORCE_PRESENCE_SYNC") {
    requestTabsPresenceUpdate();
    sendResponse({ received: true });
    return true;
  }

  return false;
});

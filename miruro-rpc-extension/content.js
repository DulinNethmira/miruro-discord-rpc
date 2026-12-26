/**
 * Miruro Discord Rich Presence — Content Script
 * Runs in the top-level Miruro page (*://*.miruro.tv/*, *://*.miruro.cx/*, *://*.miruro.online/*)
 * Tracks SPA navigation, scrapes metadata/covers, listens to video playback, and sends Discord activity.
 */

(function () {
  // Only execute in top-level window
  if (window !== window.top) return;

  const LOGO = "https://cdn.jsdelivr.net/gh/DulinNethmira/miruro-discord-rpc@main/assets/icon.png";
  const PLAY_ICON = "https://cdn.rcd.gg/PreMiD/resources/play.png";
  const PAUSE_ICON = "https://cdn.rcd.gg/PreMiD/resources/pause.png";
  const browsingTimestamp = Math.floor(Date.now() / 1000);
  const REWATCH_CACHE_TTL_MS = 60 * 1000;
  const REFETCH_COOLDOWN_MS = 15 * 1000;

  const coverCache = {};
  const titleCache = {};
  const rewatchCache = {};
  const idCache = {};
  const lastFetchTime = {};
  const lastMalCheckTime = {};
  const invalidAuthTime = {};
  const lastPublicAniListCheck = {};
  const resolvedAniListUserIds = {};
  const pendingFetches = new Set();
  const pendingMalFetches = new Set();
  const pendingPublicAniList = new Set();
  let hasLoggedTracker = false;
  let lastLoggedAuthFingerprint = null;
  let configuredAniListUsername = null;

  // Miruro Account API caches (same-origin cookie-authenticated)
  let miruroWatchlistPending = false;
  let miruroWatchlistFetchedAt = 0;
  let miruroWatchlistUnauthorizedAt = 0;
  let miruroWatchlistByHash = {};
  let miruroWatchlistByAniListId = {};
  let miruroProvidersPending = false;
  let miruroProvidersFetchedAt = 0;
  let miruroProvidersUnauthorizedAt = 0;
  let linkedAniListUserId = null;
  let linkedMalConnected = false;

  /* ── Safe Miruro Storage Reader (handles JSON-stringified values) ── */
  function readMiruroStorage(key) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw == null) return null;
      const trimmed = raw.trim();
      if (!trimmed) return null;
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === "string") {
          const clean = parsed.trim();
          return clean || null;
        }
        return parsed;
      } catch (_) {
        return trimmed.replace(/^"+|"+$/g, "").trim() || null;
      }
    } catch (_) {
      return null;
    }
  }

  function getAuthFingerprint(auth) {
    if (!auth || !auth.token) return "none";
    const t = String(auth.token);
    return `${auth.provider}:${t.length}:${t.slice(-6)}`;
  }

  function getCurrentRouteHash() {
    const match = document.location.pathname.match(/\/(?:watch|info)\/([^/?#]+)/i);
    return match ? match[1] : null;
  }

  function getCurrentShowCoverImg() {
    const { pathname } = document.location;
    const routeHash = getCurrentRouteHash();

    // 1. On /watch pages, Miruro renders the active anime's poster inside .watch-show-cover
    if (pathname.startsWith("/watch")) {
      const coverAnchor = document.querySelector('a.watch-show-cover, [class*="watch-show-cover"]');
      if (coverAnchor) {
        const href = coverAnchor.getAttribute("href") || "";
        // Guard against stale DOM during SPA route transitions
        if (!routeHash || !href || href.includes(routeHash)) {
          const img = coverAnchor.tagName === "IMG" ? coverAnchor : coverAnchor.querySelector("img");
          if (img) return img;
        }
      }
    }

    // 2. On /info pages, check the main poster element
    if (pathname.startsWith("/info")) {
      const posterImg = document.querySelector('[class*="poster"] img, [data-testid*="poster"] img');
      if (posterImg) return posterImg;
    }

    return null;
  }

  function extractImageSrc(img) {
    if (!img) return null;
    let src = img.currentSrc || img.src || img.getAttribute("src");
    if (!src) return null;
    if (src.includes("url=")) {
      try {
        const u = new URL(src, window.location.origin);
        const rawUrl = u.searchParams.get("url");
        if (rawUrl && rawUrl.startsWith("http")) src = rawUrl;
      } catch (_) {}
    }
    return src;
  }

  function extractAniListIdFromUrl(url) {
    if (!url || typeof url !== "string") return null;
    const coverMatch = url.match(/\/anime\/cover\/(?:large|medium|small)\/bx(\d+)-/i);
    if (coverMatch) return coverMatch[1];
    const bannerMatch = url.match(/\/anime\/banner\/(\d+)-/i);
    if (bannerMatch) return bannerMatch[1];
    return null;
  }

  function setRewatchSource(keys, source, value, isAuthoritative = true) {
    const now = Date.now();
    const boolVal = Boolean(value);
    let anyChanged = false;

    for (const rawKey of keys) {
      if (!rawKey) continue;
      const k = String(rawKey);
      const prev = rewatchCache[k];
      const prevEffective = prev ? computeRewatchEffective(prev) : null;
      const next = prev
        ? {
            sources: { ...(prev.sources || {}) },
            checkedAt: prev.checkedAt || 0,
            hasAuth: Boolean(prev.hasAuth)
          }
        : { sources: {}, checkedAt: 0, hasAuth: false };

      next.sources[source] = boolVal;
      if (isAuthoritative) {
        next.hasAuth = true;
        next.checkedAt = now;
      } else if (!next.hasAuth) {
        next.checkedAt = now;
      }

      const nextEffective = computeRewatchEffective(next);
      if (prevEffective !== nextEffective) anyChanged = true;
      rewatchCache[k] = next;
    }

    return anyChanged;
  }

  function computeRewatchEffective(entry) {
    if (!entry || !entry.sources) return false;
    const s = entry.sources;
    return Boolean(
      s.miruroApi === true ||
      s.anilistAuth === true ||
      s.anilistPublic === true ||
      s.malAuth === true ||
      s.dom === true ||
      s.legacyCache === true
    );
  }

  function setRewatchCacheEntry(keys, value, hasAuth) {
    return setRewatchSource(keys, hasAuth ? "anilistAuth" : "dom", value, hasAuth);
  }

  function getRewatchCacheEntry(keys) {
    const now = Date.now();
    for (const k of keys) {
      if (!k) continue;
      const entry = rewatchCache[String(k)];
      if (!entry) continue;
      const ttl = entry.hasAuth ? REWATCH_CACHE_TTL_MS : REFETCH_COOLDOWN_MS;
      return {
        value: computeRewatchEffective(entry),
        stale: now - entry.checkedAt > ttl,
        hasAuth: entry.hasAuth,
        sources: entry.sources || {}
      };
    }
    return null;
  }

  /* ── String Normalizer ─────────────────────────────────── */
  function normalizeStr(str) {
    return (str || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  /* ── Extract URL Slug ──────────────────────────────────── */
  function getUrlSlug() {
    const { pathname } = document.location;
    const parts = pathname.split("/").filter(Boolean);
    const last = parts[parts.length - 1];
    if (last && !/^\d+$/.test(last) && !last.startsWith("ep-") && last !== "watch" && last !== "info") {
      return last;
    }
    return null;
  }
  let videoData = { currentTime: 0, duration: 0, paused: true };
  let boundMainVideo = null;
  let updateCounter = 0;

  /* ── Settings Reader ───────────────────────────────────── */
  async function getSettings() {
    try {
      const res = await chrome.storage.local.get([
        "miruro_enabled",
        "miruro_browsing",
        "miruro_timestamps",
        "miruro_cover",
        "miruro_buttons",
        "miruro_anilist_username",
        "enabled",
        "browsing",
        "timestamps",
        "cover",
        "buttons",
        "discordUserId",
        "discordAppId"
      ]);
      const rawUsername = res.miruro_anilist_username ? String(res.miruro_anilist_username).trim().replace(/^@/, "") : "";
      configuredAniListUsername = rawUsername || null;
      return {
        enabled: res.miruro_enabled !== undefined ? res.miruro_enabled : (res.enabled !== false),
        browsing: res.miruro_browsing !== undefined ? res.miruro_browsing : (res.browsing !== false),
        timestamps: res.miruro_timestamps !== undefined ? res.miruro_timestamps : (res.timestamps !== false),
        cover: res.miruro_cover !== undefined ? res.miruro_cover : (res.cover !== false),
        buttons: res.miruro_buttons !== undefined ? res.miruro_buttons : (res.buttons !== false),
        anilistUsername: configuredAniListUsername,
        discordUserId: res.discordUserId ? String(res.discordUserId).trim() : null,
        discordAppId: res.discordAppId ? String(res.discordAppId).trim() : null
      };
    } catch (_) {
      return {
        enabled: true,
        browsing: true,
        timestamps: true,
        cover: true,
        buttons: true,
        discordUserId: null,
        discordAppId: null
      };
    }
  }

  /* ── Extract AniList ID from URL, Storage, or Cache ─────── */
  function getAniListId() {
    const { pathname, search, href } = document.location;

    // 1. Path match: /watch/156092/... or /info/156092/...
    const pathMatch = pathname.match(/\/(?:watch|info|anime)\/(\d+)/i);
    if (pathMatch) return pathMatch[1];

    // 2. Query param: ?id=156092, ?anilistId=156092
    const params = new URLSearchParams(search);
    const idParam = params.get("id") || params.get("anilistId") || params.get("mediaId");
    if (idParam && /^\d+$/.test(idParam)) return idParam;

    // 3. Fallback check on href
    const hrefMatch = href.match(/[?&](?:id|anilistId|mediaId)=(\d+)/i);
    if (hrefMatch) return hrefMatch[1];

    // 4. Standalone numeric segment
    const segmentMatch = pathname.match(/(?:^|\/)(\d{2,8})(?:\/|$)/);
    if (segmentMatch) return segmentMatch[1];

    // 5. Extract AniList ID directly from active show cover image (bx<id>-...)
    const currentCoverImg = getCurrentShowCoverImg();
    const currentCoverSrc = extractImageSrc(currentCoverImg);
    const imgAniListId = extractAniListIdFromUrl(currentCoverSrc);
    if (imgAniListId) {
      const slug = getUrlSlug();
      if (slug) idCache[normalizeStr(slug)] = imgAniListId;
      return imgAniListId;
    }

    // 6. In-memory resolved slug or title mapping
    const slug = getUrlSlug();
    if (slug && idCache[normalizeStr(slug)]) return idCache[normalizeStr(slug)];

    const title = cleanTitle(document.title || "");
    if (title && idCache[normalizeStr(title)]) return idCache[normalizeStr(title)];

    // 7. Look up in Miruro legacy localStorage ("miruro:navigation:anime-ids", "priver:navigation")
    try {
      const hash = getCurrentRouteHash();

      if (hash && !/^\d+$/.test(hash)) {
        const navIds = readMiruroStorage("miruro:navigation:anime-ids");
        if (typeof navIds === "object" && navIds !== null && navIds[hash]) {
          const mapped = navIds[hash];
          const numId = typeof mapped === "number" ? mapped : (mapped.anime_id || mapped.id || mapped.anilist_id);
          if (numId) {
            if (slug) idCache[normalizeStr(slug)] = String(numId);
            return String(numId);
          }
        }

        const pNav = readMiruroStorage("priver:navigation");
        const animeIds = pNav?.animeIds;
        if (typeof animeIds === "object" && animeIds !== null && animeIds[hash]) {
          const mapped = animeIds[hash];
          const numId = typeof mapped === "number" ? mapped : (mapped.anime_id || mapped.id || mapped.anilist_id);
          if (numId) {
            if (slug) idCache[normalizeStr(slug)] = String(numId);
            return String(numId);
          }
        }
      }
    } catch (_) {}

    return null;
  }

  /* ── Detect User's Connected Tracker (AniList or MAL) ── */
  function getConnectedTracker() {
    const rawProvider = readMiruroStorage("miruro:auth:provider");
    const provider = typeof rawProvider === "string" ? rawProvider.toLowerCase() : "";
    const rawAnilist = readMiruroStorage("miruro:auth:token");
    const rawMal = readMiruroStorage("miruro:auth:mal-token");

    const anilistToken = typeof rawAnilist === "string" && rawAnilist.length > 0 ? rawAnilist : null;
    const malToken = typeof rawMal === "string" && rawMal.length > 0 ? rawMal : null;

    if (provider === "mal" && malToken) {
      return { name: "MyAnimeList", provider: "mal", token: malToken };
    }
    if (provider === "anilist" && anilistToken) {
      return { name: "AniList", provider: "anilist", token: anilistToken };
    }
    if (anilistToken) {
      return { name: "AniList", provider: "anilist", token: anilistToken };
    }
    if (malToken) {
      return { name: "MyAnimeList", provider: "mal", token: malToken };
    }
    return null;
  }

  /* ── Check if Anime is in Rewatching / Repeating status ── */
  function isAnimeRewatching(anilistId, animeTitle, forceRefetch = false) {
    const title = animeTitle || getAnimeTitleFromDocument();
    const normTitle = normalizeStr(title);
    const slug = getUrlSlug();
    const normSlug = normalizeStr(slug);
    const cacheKeys = [anilistId, normTitle, normSlug];
    const lookupKeys = anilistId ? [anilistId] : [normTitle, normSlug];
    const auth = getConnectedTracker();
    const authFp = getAuthFingerprint(auth);

    // Trigger refetch if auth state changed (e.g., token finished loading)
    if (authFp !== lastLoggedAuthFingerprint) {
      lastLoggedAuthFingerprint = authFp;
      forceRefetch = true;
    }

    // 1. In-memory cache (with TTL so changes on AniList/Miruro propagate automatically)
    const cached = getRewatchCacheEntry(lookupKeys);
    if (cached && !cached.stale && !forceRefetch) {
      return cached.value;
    }

    // 2. Check DOM elements (Miruro ListButtons component renders title/label with "Repeating" or "Rewatching")
    let domRewatching = false;
    const domSelectors = [
      'button[title*="Repeating" i]',
      'button[title*="Rewatching" i]',
      'button[aria-label*="Repeating" i]',
      'button[aria-label*="Rewatching" i]',
      '[class*="editListButton"][title*="Repeating" i]',
      '[class*="editListButton"][title*="Rewatching" i]',
      '[class*="isOnList"][title*="Repeating" i]',
      '[class*="isOnList"][title*="Rewatching" i]'
    ];

    for (const sel of domSelectors) {
      if (document.querySelector(sel)) {
        domRewatching = true;
        break;
      }
    }

    if (!domRewatching) {
      const listBtns = document.querySelectorAll(
        'button[class*="editList" i], button[class*="addButton" i], button[class*="list" i]'
      );
      for (const btn of listBtns) {
        const text = (btn.textContent || btn.getAttribute("title") || btn.getAttribute("aria-label") || "").toLowerCase();
        if (text.includes("repeating") || text.includes("rewatching")) {
          domRewatching = true;
          break;
        }
      }
    }

    if (domRewatching) {
      setRewatchSource(cacheKeys, "dom", true, false);
      return true;
    }

    // 3. Check cached Miruro Account Watchlist synchronously (if already loaded)
    const routeHash = getCurrentRouteHash();
    const wlEntry = (routeHash && miruroWatchlistByHash[routeHash]) || (anilistId && miruroWatchlistByAniListId[String(anilistId)]);
    if (wlEntry) {
      const wlRewatch = wlEntry.status === "REPEATING" || (typeof wlEntry.repeat === "number" && wlEntry.repeat > 0);
      setRewatchSource(cacheKeys, "miruroApi", wlRewatch, true);
      if (wlRewatch) {
        return true;
      }
    }

    // 4. Check legacy TanStack Query Cache in window.localStorage ("miruro:cache:query-v2")
    try {
      const cache = readMiruroStorage("miruro:cache:query-v2");
      const queries = cache?.clientState?.queries;
      if (Array.isArray(queries)) {
        const targetIdNum = anilistId ? parseInt(anilistId, 10) : null;
        for (const q of queries) {
          const qKey = q?.queryKey;
          if (!Array.isArray(qKey)) continue;

          // AniList user-list
          if (qKey[0] === "anilist" && qKey[1] === "user-list") {
            const lists = q?.state?.data?.lists || [];
            for (const list of lists) {
              const isRepeatingList = list?.status === "REPEATING" || /rewatch|repeat/i.test(list?.name || "");
              const entries = list?.entries || [];
              for (const entry of entries) {
                const entryId = entry?.mediaId || entry?.media?.id || entry?.id;

                let matches = false;
                if (targetIdNum && entryId == targetIdNum) {
                  matches = true;
                } else {
                  const titles = [
                    entry?.media?.title?.english,
                    entry?.media?.title?.romaji,
                    entry?.media?.title?.userPreferred,
                    entry?.title
                  ].filter(Boolean);
                  matches = titles.some((t) => {
                    const n = normalizeStr(t);
                    return n && (n === normTitle || n === normSlug || (normTitle && n.includes(normTitle)) || (normTitle && normTitle.includes(n)));
                  });
                }

                if (matches) {
                  if (entryId) {
                    if (normTitle) idCache[normTitle] = String(entryId);
                    if (normSlug) idCache[normSlug] = String(entryId);
                  }
                  if (isRepeatingList || entry?.status === "REPEATING" || (entry?.repeat && entry.repeat > 0)) {
                    setRewatchSource([entryId, ...cacheKeys], "legacyCache", true, true);
                    return true;
                  }
                }
              }
            }
          }

          // MAL user-list
          if (qKey[0] === "mal" && qKey[1] === "user-list") {
            const entries = q?.state?.data?.data || q?.state?.data?.list || [];
            for (const item of entries) {
              const node = item?.node || item;
              const status = item?.list_status || item?.status;
              const animeId = node?.id;

              let matches = false;
              if (targetIdNum && animeId == targetIdNum) {
                matches = true;
              } else {
                const titles = [node?.title, node?.alternative_titles?.en, node?.alternative_titles?.ja].filter(Boolean);
                matches = titles.some((t) => {
                  const n = normalizeStr(t);
                  return n && (n === normTitle || n === normSlug || (normTitle && n.includes(normTitle)) || (normTitle && normTitle.includes(n)));
                });
              }

              if (matches) {
                if (animeId) {
                  if (normTitle) idCache[normTitle] = String(animeId);
                  if (normSlug) idCache[normSlug] = String(animeId);
                }
                if (status?.is_rewatching || status?.status === "rewatching" || status === "rewatching") {
                  setRewatchSource([animeId, ...cacheKeys], "legacyCache", true, true);
                  return true;
                }
              }
            }
          }

          // Anime detail entry in query cache
          if (qKey[0] === "catalog" && qKey[1] === "anime") {
            const data = q?.state?.data;
            const entry = data?.mediaListEntry || data?.entry;
            const dId = data?.id;

            let matches = false;
            if (targetIdNum && (qKey[3] == targetIdNum || dId == targetIdNum)) {
              matches = true;
            } else {
              const titles = [data?.title?.english, data?.title?.romaji, data?.title?.userPreferred].filter(Boolean);
              matches = titles.some((t) => {
                const n = normalizeStr(t);
                return n && (n === normTitle || n === normSlug || (normTitle && n.includes(normTitle)) || (normTitle && normTitle.includes(n)));
              });
            }

            if (matches) {
              if (dId) {
                if (normTitle) idCache[normTitle] = String(dId);
                if (normSlug) idCache[normSlug] = String(dId);
              }
              if (entry?.status === "REPEATING" || entry?.status === "rewatching" || (entry?.repeat && entry.repeat > 0)) {
                setRewatchSource([dId, ...cacheKeys], "legacyCache", true, true);
                return true;
              }
            }
          }
        }
      }
    } catch (_) {}

    // 5. Refresh Miruro Account API watchlist & linked providers (same-origin cookie auth)
    fetchMiruroAccountWatchlist(routeHash, anilistId, cacheKeys, forceRefetch);
    fetchMiruroAccountProviders(anilistId, cacheKeys, forceRefetch);

    // 6. Refresh public AniList status if user configured an AniList username or linked provider ID
    const publicAniListTarget = configuredAniListUsername || linkedAniListUserId;
    if (publicAniListTarget && anilistId) {
      fetchPublicAniListEntry(publicAniListTarget, anilistId, cacheKeys, forceRefetch);
    }

    // 7. Refresh AniList / MAL status in background (by exact ID first, otherwise by title)
    if (anilistId) {
      fetchAniListMedia(anilistId, document.location.pathname, false, forceRefetch);
    } else if (title && title !== "Anime" && title !== "Miruro") {
      fetchAniListMedia(title, document.location.pathname, true, forceRefetch);
    }

    // Preserve previous cached value while revalidating so Discord doesn't flicker
    return cached ? cached.value : false;
  }

  /* ── Miruro Account Watchlist API (/api/account/watchlist) ── */
  async function fetchMiruroAccountWatchlist(routeHash, anilistId, cacheKeys, forceRefetch = false) {
    if (miruroWatchlistPending) return;
    const now = Date.now();
    if (miruroWatchlistUnauthorizedAt && now - miruroWatchlistUnauthorizedAt < REWATCH_CACHE_TTL_MS) return;
    const minInterval = forceRefetch ? 5000 : REWATCH_CACHE_TTL_MS;
    if (miruroWatchlistFetchedAt && now - miruroWatchlistFetchedAt < minInterval) return;

    miruroWatchlistPending = true;
    try {
      const byHash = {};
      const byAniList = {};
      let cursor = null;
      const seenCursors = new Set();

      for (let page = 0; page < 10; page++) {
        const params = new URLSearchParams({ limit: "100" });
        if (cursor) params.set("cursor", cursor);

        const resp = await fetch(`/api/account/watchlist?${params.toString()}`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store"
        });

        if (resp.status === 401 || resp.status === 403) {
          miruroWatchlistUnauthorizedAt = Date.now();
          return;
        }
        if (!resp.ok) return;

        const json = await resp.json();
        const rows = Array.isArray(json?.data) ? json.data : [];
        for (const entry of rows) {
          if (entry && entry.anime_id) {
            byHash[String(entry.anime_id)] = entry;
          }
          const entryAniListId = entry && (entry.anilist_id || entry.anilistId || entry.media_id || entry.mediaId);
          if (entryAniListId) {
            byAniList[String(entryAniListId)] = entry;
          }
        }

        if (json?.has_more && json?.next_cursor && !seenCursors.has(json.next_cursor)) {
          cursor = json.next_cursor;
          seenCursors.add(cursor);
        } else {
          break;
        }
      }

      miruroWatchlistByHash = byHash;
      miruroWatchlistByAniListId = byAniList;
      miruroWatchlistFetchedAt = Date.now();
      miruroWatchlistUnauthorizedAt = 0;

      const curHash = getCurrentRouteHash() || routeHash;
      const curAniListId = getAniListId() || anilistId;
      const match = (curHash && byHash[curHash]) || (curAniListId && byAniList[String(curAniListId)]);
      const matchStatus = match ? String(match.status || "").toUpperCase() : "";
      const isRewatch = Boolean(
        match && (
          matchStatus === "REPEATING" ||
          matchStatus.includes("REWATCH") ||
          (typeof match.repeat === "number" && match.repeat > 0)
        )
      );

      const keys = [curAniListId, ...(cacheKeys || [])];
      const changed = setRewatchSource(keys, "miruroApi", isRewatch, true);
      if (match && !hasLoggedTracker) {
        hasLoggedTracker = true;
        console.log(`[Miruro RPC] Watchlist status from Miruro account: ${match.status} (repeat=${match.repeat || 0})`);
      }
      if (changed) {
        updatePresence();
      }
    } catch (_) {
      // Fail safely when offline or blocked
    } finally {
      miruroWatchlistPending = false;
    }
  }

  /* ── Miruro Account Linked Providers API (/api/account/providers) ── */
  async function fetchMiruroAccountProviders(anilistId, cacheKeys, forceRefetch = false) {
    if (miruroProvidersPending) return;
    const now = Date.now();
    if (miruroProvidersUnauthorizedAt && now - miruroProvidersUnauthorizedAt < REWATCH_CACHE_TTL_MS) return;
    const minInterval = forceRefetch ? 15000 : 5 * 60 * 1000;
    if (miruroProvidersFetchedAt && now - miruroProvidersFetchedAt < minInterval) return;

    miruroProvidersPending = true;
    try {
      const resp = await fetch("/api/account/providers", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store"
      });
      if (resp.status === 401 || resp.status === 403) {
        miruroProvidersUnauthorizedAt = Date.now();
        return;
      }
      if (!resp.ok) return;

      const json = await resp.json();
      const providers = Array.isArray(json?.data) ? json.data : (Array.isArray(json) ? json : []);
      miruroProvidersFetchedAt = Date.now();
      miruroProvidersUnauthorizedAt = 0;

      const anilistProv = providers.find(
        (p) =>
          p &&
          String(p.provider || "").toLowerCase() === "anilist" &&
          p.connected !== false &&
          p.provider_user_id &&
          /^\d+$/.test(String(p.provider_user_id))
      );
      if (anilistProv) {
        linkedAniListUserId = String(anilistProv.provider_user_id);
        console.log(`[Miruro RPC] Detected linked AniList user ID: ${linkedAniListUserId}`);
        const curId = getAniListId() || anilistId;
        if (curId) {
          fetchPublicAniListEntry(linkedAniListUserId, curId, [curId, ...(cacheKeys || [])], forceRefetch);
        }
      }

      const malProv = providers.find(
        (p) => p && String(p.provider || "").toLowerCase() === "mal" && p.connected !== false
      );
      linkedMalConnected = Boolean(malProv);
    } catch (_) {
      // Fail safely
    } finally {
      miruroProvidersPending = false;
    }
  }

  /* ── Public AniList MediaList Query (no OAuth token needed!) ── */
  async function fetchPublicAniListEntry(userIdOrName, anilistId, cacheKeys, forceRefetch = false) {
    if (!userIdOrName || !anilistId) return;
    const target = String(userIdOrName).trim().replace(/^@/, "");
    const mediaIdStr = String(anilistId);
    if (!target || !/^\d+$/.test(mediaIdStr)) return;

    const dedupeKey = `${target.toLowerCase()}:${mediaIdStr}`;
    if (pendingPublicAniList.has(dedupeKey)) return;
    const lastTs = lastPublicAniListCheck[dedupeKey] || 0;
    const minInterval = forceRefetch ? 5000 : REWATCH_CACHE_TTL_MS;
    if (Date.now() - lastTs < minInterval) return;

    pendingPublicAniList.add(dedupeKey);
    lastPublicAniListCheck[dedupeKey] = Date.now();

    try {
      let userIdNum = /^\d+$/.test(target) ? parseInt(target, 10) : resolvedAniListUserIds[target.toLowerCase()] || null;

      if (!userIdNum) {
        const uResp = await fetch("https://graphql.anilist.co", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            query: `query ($name: String) { User(name: $name) { id } }`,
            variables: { name: target }
          })
        });
        const uJson = await uResp.json().catch(() => null);
        const resolved = uJson?.data?.User?.id;
        if (resolved) {
          userIdNum = Number(resolved);
          resolvedAniListUserIds[target.toLowerCase()] = userIdNum;
        }
      }

      if (!userIdNum) return;

      const resp = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          query: `
            query ($userId: Int, $mediaId: Int) {
              MediaList(userId: $userId, mediaId: $mediaId, type: ANIME) {
                status
                progress
                repeat
              }
            }
          `,
          variables: { userId: userIdNum, mediaId: parseInt(mediaIdStr, 10) }
        })
      });

      const json = await resp.json().catch(() => null);
      const entry = json?.data?.MediaList || null;
      // Treat "Not Found" (404/no list entry) as valid authoritative false
      const notFound = !entry && json?.errors?.some((e) => e.status === 404 || /not found/i.test(e.message || ""));
      if (!entry && !notFound && !resp.ok) return;

      const isRewatch = Boolean(
        entry && (entry.status === "REPEATING" || (typeof entry.repeat === "number" && entry.repeat > 0))
      );

      const keys = [mediaIdStr, ...(cacheKeys || [])];
      const changed = setRewatchSource(keys, "anilistPublic", isRewatch, true);
      if (isRewatch) {
        console.log(`[Miruro RPC] AniList public status for #${mediaIdStr}: ${entry.status} (repeat=${entry.repeat || 0})`);
      }
      if (changed) {
        updatePresence();
      }
    } catch (_) {
      // Fail safely
    } finally {
      pendingPublicAniList.delete(dedupeKey);
    }
  }

  /* ── Clean Anime Title ─────────────────────────────────── */
  function cleanTitle(str) {
    if (!str) return "";
    let clean = str.trim();

    // Strip site suffixes: " - Miruro", " · Miruro", " — Miruro", " | Miruro", " / Miruro", etc.
    clean = clean.replace(/\s*[-–—·|/]\s*Miruro(?:\.tv|\.cx|\.online)?.*$/i, "").trim();

    // Strip leading "Watch " or "Watching "
    clean = clean.replace(/^(?:Watch(?:ing)?)\s+/i, "").trim();

    // Strip trailing episode markers if present
    clean = clean.replace(/\s+(?:[-–—·|]\s*)?(?:Episode|Ep\.?)\s*\d+.*$/i, "").trim();

    return clean;
  }

  /* ── Extract Anime Title from Document ─────────────────── */
  function getAnimeTitleFromDocument() {
    const anilistId = getAniListId();

    // 1. Official AniList title from API
    if (anilistId && titleCache[anilistId]) {
      return titleCache[anilistId];
    }

    // 2. Cleaned document.title (Miruro updates document.title to "[Anime Title] - Miruro")
    const cleanedDocTitle = cleanTitle(document.title || "");
    if (
      cleanedDocTitle &&
      cleanedDocTitle.toLowerCase() !== "miruro" &&
      !cleanedDocTitle.toLowerCase().includes("free anime streaming") &&
      !cleanedDocTitle.toLowerCase().includes("stream sub & dub")
    ) {
      return cleanedDocTitle.length > 128 ? cleanedDocTitle.slice(0, 125) + "..." : cleanedDocTitle;
    }

    // 3. Primary heading (h1)
    const h1 = document.querySelector("h1");
    if (h1) {
      const clone = h1.cloneNode(true);
      clone.querySelectorAll("span, p, div, small, button, badge, a").forEach((el) => el.remove());
      const cleanedH1 = cleanTitle(clone.textContent || h1.textContent);
      if (
        cleanedH1 &&
        cleanedH1.toLowerCase() !== "miruro" &&
        !cleanedH1.toLowerCase().includes("free anime streaming") &&
        !cleanedH1.toLowerCase().includes("stream sub & dub")
      ) {
        return cleanedH1.length > 128 ? cleanedH1.slice(0, 125) + "..." : cleanedH1;
      }
    }

    // 4. Breadcrumb link on /watch linking to /info
    const infoLink = document.querySelector('a[href*="/info/"]');
    if (infoLink && infoLink.textContent) {
      const text = cleanTitle(infoLink.textContent);
      if (
        text &&
        text.toLowerCase() !== "miruro" &&
        !text.toLowerCase().includes("home")
      ) {
        return text.length > 128 ? text.slice(0, 125) + "..." : text;
      }
    }

    // 5. Fallback: Parse title from URL slug (e.g. /info/ID/title-slug or /watch/ID/title-slug)
    const pathParts = document.location.pathname.split("/").filter(Boolean);
    const lastPart = pathParts[pathParts.length - 1];
    if (lastPart && !/^\d+$/.test(lastPart) && !lastPart.startsWith("ep-") && !lastPart.startsWith("watch")) {
      const slugTitle = lastPart
        .replace(/-+/g, " ")
        .split(" ")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")
        .trim();
      if (slugTitle && slugTitle.length > 2 && slugTitle.toLowerCase() !== "miruro") {
        return slugTitle.length > 128 ? slugTitle.slice(0, 125) + "..." : slugTitle;
      }
    }

    return "Anime";
  }

  /* ── Extract Episode Number ────────────────────────────── */
  function getEpisodeNumber() {
    const { pathname, search } = document.location;
    const params = new URLSearchParams(search);
    const epParam = params.get("ep") || params.get("episode");
    if (epParam) return epParam;

    const pathParts = pathname.split("/").filter(Boolean);
    if (pathParts.length >= 3 && pathParts[0] === "watch") {
      const last = pathParts[pathParts.length - 1];
      const epMatch = last.match(/^(?:ep(?:isode)?-?)?(\d+)$/i);
      if (epMatch) return epMatch[1];
    }

    const activeCard = document.querySelector(
      '[class*="ring-primary"], [class*="bg-primary"], [aria-current="true"], [class*="active"]'
    );
    if (activeCard) {
      const text = activeCard.textContent || "";
      const domEpMatch = text.match(/(?:Episode|Ep\.?)\s*(\d+)/i);
      if (domEpMatch) return domEpMatch[1];
    }

    return null;
  }

  /* ── Extract Episode Title ─────────────────────────────── */
  function getEpisodeTitle() {
    const activeCard = document.querySelector(
      '[class*="ring-primary"], [class*="bg-primary"], [aria-current="true"], [class*="active"]'
    );
    if (activeCard) {
      const titleEl = activeCard.querySelector(
        '[class*="font-bold"], [class*="font-semibold"], [class*="line-clamp"], [class*="title"], h3, h4, span'
      );
      if (titleEl && titleEl.textContent) {
        const text = titleEl.textContent.trim();
        if (text && !/^(?:ep(?:isode)?\s*)?\d+$/i.test(text)) {
          return text;
        }
      }
    }
    return null;
  }

  /* ── URL Validator ─────────────────────────────────────── */
  function isAnimeCoverUrl(url) {
    if (!url || typeof url !== "string" || !url.startsWith("http")) return false;
    const lower = url.toLowerCase();

    // Reject logos, favicons, avatars, banners, screenshots, and episode thumbnails
    if (
      lower.includes("logo") ||
      lower.includes("favicon") ||
      lower.includes("icon") ||
      lower.includes("avatar") ||
      lower.includes("ssj.png") ||
      lower.includes("episode") ||
      lower.includes("episodes") ||
      lower.includes("thumb") ||
      lower.includes("screenshot") ||
      lower.includes("banner") ||
      lower.includes("backdrop")
    ) {
      return false;
    }

    return true;
  }

  /* ── Smart Cover-Art Scraping with AniList Fallback ────── */
  function getCoverArt() {
    const key = document.location.pathname;
    const anilistId = getAniListId();
    const animeTitle = getAnimeTitleFromDocument();
    const normTitle = normalizeStr(animeTitle);

    // 1. Memory cache check
    if (anilistId && coverCache[anilistId]) return coverCache[anilistId];
    if (normTitle && coverCache[normTitle]) return coverCache[normTitle];
    if (coverCache[key]) return coverCache[key];

    // 2. Prioritize the active show's cover image (.watch-show-cover on /watch, main poster on /info)
    const activeCoverImg = getCurrentShowCoverImg();
    const activeCoverSrc = extractImageSrc(activeCoverImg);
    if (activeCoverSrc && isAnimeCoverUrl(activeCoverSrc)) {
      const detectedId = extractAniListIdFromUrl(activeCoverSrc) || anilistId;
      if (detectedId) coverCache[detectedId] = activeCoverSrc;
      coverCache[key] = activeCoverSrc;
      return activeCoverSrc;
    }

    // 3. Fetch official extraLarge cover directly from AniList GraphQL
    if (anilistId) {
      fetchAniListMedia(anilistId, key);
    } else if (animeTitle && animeTitle !== "Anime" && animeTitle !== "Miruro") {
      fetchAniListMedia(animeTitle, key, true);
    }

    // 4. Fallback: Scrape ONLY genuine anime poster images in the DOM
    //    (Avoid matching random recommendation cards on /watch pages)
    if (!document.location.pathname.startsWith("/watch")) {
      const validCoverSelectors = [
        'img[src*="/anime/cover/"]',
        'img[src*="anilist.co/file/anilistcdn/media/anime/cover"]',
        'img[src*="myanimelist.net/images/anime/"]'
      ];

      for (const sel of validCoverSelectors) {
        const imgs = document.querySelectorAll(sel);
        for (const img of imgs) {
          const src = extractImageSrc(img);
          if (src && isAnimeCoverUrl(src)) {
            if (anilistId) coverCache[anilistId] = src;
            coverCache[key] = src;
            return src;
          }
        }
      }
    }

    return LOGO;
  }

  /* ── Check MAL List Status via Background Worker ───────── */
  function checkMalListStatus(malId, cacheKeys, token, forceRefetch = false) {
    if (!malId || !token) return;
    const malKey = String(malId);
    if (pendingMalFetches.has(malKey)) return;
    const lastTs = lastMalCheckTime[malKey] || 0;
    if (!forceRefetch && Date.now() - lastTs < REWATCH_CACHE_TTL_MS) return;

    pendingMalFetches.add(malKey);
    lastMalCheckTime[malKey] = Date.now();

    try {
      chrome.runtime.sendMessage(
        { type: "CHECK_MAL_LIST_STATUS", malId: malId, token: token },
        (res) => {
          pendingMalFetches.delete(malKey);
          if (chrome.runtime.lastError || !res || !res.ok) return;
          const status = res.status;
          const isRewatch = Boolean(
            status?.is_rewatching || status?.status === "rewatching"
          );
          const changed = setRewatchSource(cacheKeys, "malAuth", isRewatch, true);
          if (changed) {
            updatePresence();
          }
        }
      );
    } catch (_) {
      pendingMalFetches.delete(malKey);
    }
  }

  /* ── Fetch official Cover, Title & Rewatch Status from AniList GraphQL ─── */
  async function fetchAniListMedia(idOrTitle, cacheKey, isSearch = false, forceRefetch = false) {
    if (!idOrTitle) return;
    const rawKey = String(idOrTitle);
    const auth = getConnectedTracker();
    const authFp = getAuthFingerprint(auth);
    const fetchKey = `${isSearch ? "s" : "i"}:${normalizeStr(rawKey) || rawKey}`;
    const cacheKeyWithAuth = `${fetchKey}:${authFp}`;

    if (pendingFetches.has(fetchKey)) return;

    const lastTs = lastFetchTime[cacheKeyWithAuth] || 0;
    const hasCover = Boolean(coverCache[cacheKey] || coverCache[rawKey] || coverCache[normalizeStr(rawKey)]);
    const minCooldown = forceRefetch ? 3000 : (auth && auth.provider === "anilist" ? REWATCH_CACHE_TTL_MS : (hasCover ? REWATCH_CACHE_TTL_MS : REFETCH_COOLDOWN_MS));
    if (Date.now() - lastTs < minCooldown) return;

    pendingFetches.add(fetchKey);
    lastFetchTime[cacheKeyWithAuth] = Date.now();

    const isNumeric = /^\d+$/.test(rawKey) && !isSearch;
    const query = isNumeric
      ? `
        query ($id: Int) {
          Media(id: $id, type: ANIME) {
            id
            idMal
            title {
              english
              romaji
              userPreferred
            }
            coverImage {
              extraLarge
              large
            }
            mediaListEntry {
              status
              progress
              repeat
            }
          }
        }
      `
      : `
        query ($search: String) {
          Media(search: $search, type: ANIME) {
            id
            idMal
            title {
              english
              romaji
              userPreferred
            }
            coverImage {
              extraLarge
              large
            }
            mediaListEntry {
              status
              progress
              repeat
            }
          }
        }
      `;

    const variables = isNumeric
      ? { id: parseInt(rawKey, 10) }
      : { search: rawKey };

    async function doRequest(withAuth) {
      const headers = {
        "Content-Type": "application/json",
        Accept: "application/json"
      };
      if (withAuth && auth && auth.provider === "anilist" && auth.token) {
        headers.Authorization = `Bearer ${auth.token}`;
      }
      const resp = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: headers,
        body: JSON.stringify({ query, variables })
      });
      let json = null;
      try {
        json = await resp.json();
      } catch (_) {}
      return { resp, json };
    }

    try {
      const hasAniListToken = Boolean(auth && auth.provider === "anilist" && auth.token);
      const tokenRecentlyRejected = hasAniListToken && (Date.now() - (invalidAuthTime[authFp] || 0) < REWATCH_CACHE_TTL_MS);
      const usingAniListAuth = hasAniListToken && !tokenRecentlyRejected;
      let { resp, json } = await doRequest(usingAniListAuth);
      let usedValidAuth = usingAniListAuth && resp.ok && !json?.errors?.length;

      // If AniList rejected the auth token (e.g. expired/invalid), retry unauthenticated
      // so cover art, title, and AniList/MAL IDs still resolve instead of breaking completely.
      if (usingAniListAuth && (!resp.ok || !json?.data?.Media)) {
        const errMsg = json?.errors?.[0]?.message || `HTTP ${resp.status}`;
        if (resp.status === 400 || resp.status === 401 || /invalid token|unauthenticated/i.test(errMsg)) {
          invalidAuthTime[authFp] = Date.now();
        }
        console.warn(`[Miruro RPC] AniList authenticated query failed (${errMsg}); retrying without auth for metadata.`);
        const fallback = await doRequest(false);
        resp = fallback.resp;
        json = fallback.json;
        usedValidAuth = false;
      }

      const media = json?.data?.Media;
      if (!media) return;

      const id = String(media.id);
      const cover = media.coverImage?.extraLarge || media.coverImage?.large;
      const title = media.title?.english || media.title?.romaji || media.title?.userPreferred;
      const listEntry = media.mediaListEntry;

      const normOrig = normalizeStr(rawKey);
      const normTitle = normalizeStr(title);
      const slug = getUrlSlug();
      const normSlug = normalizeStr(slug);

      if (normOrig) idCache[normOrig] = id;
      if (normTitle) idCache[normTitle] = id;
      if (normSlug) idCache[normSlug] = id;

      // Mark both ID and search keys as freshly fetched so resolving ID from title
      // doesn't immediately trigger a duplicate request for the same anime.
      const now = Date.now();
      lastFetchTime[`i:${id}:${authFp}`] = now;
      if (normTitle) lastFetchTime[`s:${normTitle}:${authFp}`] = now;

      let rewatchChanged = false;
      const rKeys = [id, normOrig, normTitle, normSlug];
      if (usedValidAuth) {
        const isRewatch = Boolean(
          listEntry &&
          (listEntry.status === "REPEATING" || (typeof listEntry.repeat === "number" && listEntry.repeat > 0))
        );
        rewatchChanged = setRewatchSource(rKeys, "anilistAuth", isRewatch, true);
      } else if (auth && auth.provider === "mal" && auth.token && media.idMal) {
        checkMalListStatus(media.idMal, rKeys, auth.token, forceRefetch);
      }

      // If we just resolved an AniList ID from title search, also check public AniList
      // (via configured username or Miruro's linked AniList provider) immediately.
      const publicAniListTarget = configuredAniListUsername || linkedAniListUserId;
      if (publicAniListTarget && !rewatchChanged) {
        fetchPublicAniListEntry(publicAniListTarget, id, rKeys, forceRefetch);
      }

      let updated = false;
      if (cover && coverCache[id] !== cover) {
        coverCache[cacheKey] = cover;
        coverCache[id] = cover;
        if (normOrig) coverCache[normOrig] = cover;
        if (normTitle) coverCache[normTitle] = cover;
        updated = true;
      } else if (cover) {
        coverCache[cacheKey] = cover;
      }
      if (title && titleCache[id] !== title) {
        titleCache[id] = title;
        if (normOrig) titleCache[normOrig] = title;
        if (normTitle) titleCache[normTitle] = title;
        updated = true;
      }

      if (updated || rewatchChanged) {
        updatePresence();
      }
    } catch (_) {
      // Fail safely
    } finally {
      pendingFetches.delete(fetchKey);
    }
  }

  /* ── Timestamps Calculation ────────────────────────────── */
  function calculateTimestamps(currentTime, duration) {
    const now = Math.floor(Date.now() / 1000);
    return {
      start: now - Math.floor(currentTime),
      end: now + Math.floor(duration - currentTime)
    };
  }

  /* ═══════════════════════════════════════════════════════
   *  CORE: updatePresence()
   * ═══════════════════════════════════════════════════════ */
  async function updatePresence(options = {}) {
    const forceRefetch = Boolean(options && options.forceRefetch);
    const currentUpdate = ++updateCounter;

    const { pathname, search, href } = document.location;
    const settings = await getSettings();

    if (!settings.enabled) {
      chrome.runtime.sendMessage({ type: "MIRURO_CLEAR_PRESENCE" }).catch(() => {});
      return;
    }

    if (currentUpdate !== updateCounter) return;

    // Discord RPC Activity Object
    const activity = {
      name: "Miruro",
      type: 3, // ActivityType.Watching
      status_display_type: 2,
      assets: {
        large_image: LOGO,
        large_text: "Miruro"
      },
      timestamps: {
        start: browsingTimestamp
      }
    };

    /* ── /watch — Active Anime Playback ─────────────────── */
    if (pathname.startsWith("/watch")) {
      const animeTitle = getAnimeTitleFromDocument();
      const episodeNum = getEpisodeNumber();
      const episodeTitle = getEpisodeTitle();
      const coverArt = getCoverArt();

      // Dynamic Activity Header Title ("Watching [Anime Title]")
      activity.name = animeTitle;
      activity.details = animeTitle;

      const anilistId = getAniListId();
      const isRewatching = isAnimeRewatching(anilistId, animeTitle, forceRefetch);
      const connectedTracker = getConnectedTracker();
      if (connectedTracker && !hasLoggedTracker) {
        hasLoggedTracker = true;
        console.log(`[Miruro RPC] Connected Tracker: ${connectedTracker.name} (${connectedTracker.provider})`);
        try { chrome.storage.local.set({ miruro_tracker: connectedTracker.name }).catch(() => {}); } catch (_) {}
      }

      // Save lightweight rewatch diagnostic info (no tokens) for popup status display
      try {
        const rewatchEntry = anilistId ? rewatchCache[String(anilistId)] : null;
        chrome.storage.local.set({
          miruro_rewatch_debug: {
            anilistId: anilistId || null,
            routeHash: getCurrentRouteHash() || null,
            isRewatching: Boolean(isRewatching),
            sources: rewatchEntry?.sources || {},
            linkedAniListUserId: linkedAniListUserId || null,
            configuredUsername: configuredAniListUsername || null,
            localTracker: connectedTracker ? connectedTracker.name : null,
            updatedAt: Date.now()
          }
        }).catch(() => {});
      } catch (_) {}

      if (isRewatching) {
        activity.state = episodeNum
          ? (episodeTitle ? `Rewatching Ep ${episodeNum} - ${episodeTitle}` : `Rewatching Episode ${episodeNum}`)
          : (episodeTitle ? `Rewatching: ${episodeTitle}` : "Rewatching Episode");
      } else {
        if (episodeNum) {
          activity.state = episodeTitle
            ? `Episode ${episodeNum} - ${episodeTitle}`
            : `Episode ${episodeNum}`;
        } else {
          activity.state = episodeTitle || "Watching Episode";
        }
      }

      if (settings.cover && coverArt) {
        activity.assets.large_image = coverArt;
        activity.assets.large_text = animeTitle;
      }

      // Check direct page video or iframe bridge data
      const directVideo = document.querySelector("video");
      if (directVideo && directVideo !== boundMainVideo) {
        bindMainVideoListeners(directVideo);
      }

      const activeVideo =
        directVideo && !isNaN(directVideo.duration) && directVideo.duration > 0
          ? {
              currentTime: directVideo.currentTime,
              duration: directVideo.duration,
              paused: directVideo.paused
            }
          : videoData;

      // Play & Pause sub-icons and timestamps
      if (activeVideo && !activeVideo.paused && activeVideo.duration > 0) {
        // Playing
        if (settings.timestamps) {
          activity.timestamps = calculateTimestamps(
            activeVideo.currentTime,
            activeVideo.duration
          );
        } else {
          delete activity.timestamps;
        }
        activity.assets.small_image = PLAY_ICON;
        activity.assets.small_text = isRewatching ? "Rewatching" : "Playing";
      } else if (activeVideo && activeVideo.paused) {
        // Paused: immediately delete timestamps
        delete activity.timestamps;
        activity.assets.small_image = PAUSE_ICON;
        activity.assets.small_text = isRewatching ? "Paused (Rewatching)" : "Paused";
      }

      if (settings.buttons) {
        activity.buttons = [{ label: "Watch Episode", url: href }];
        if (settings.discordUserId && /^\d{17,21}$/.test(settings.discordUserId)) {
          activity.buttons.push({
            label: "Discord Profile",
            url: `https://discord.com/users/${settings.discordUserId}`
          });
        }
      }

    /* ── /info — Anime Details Page ─────────────────────── */
    } else if (pathname.startsWith("/info")) {
      activity.name = "Miruro";
      if (!settings.browsing) {
        chrome.runtime.sendMessage({ type: "MIRURO_CLEAR_PRESENCE" }).catch(() => {});
        return;
      }

      const animeTitle = getAnimeTitleFromDocument();
      const coverArt = getCoverArt();

      activity.details = animeTitle || "Viewing Anime";
      const infoId = getAniListId();
      const isInfoRewatching = isAnimeRewatching(infoId, animeTitle, forceRefetch);
      activity.state = isInfoRewatching ? "Rewatching Anime Details" : "Viewing Anime Details";

      if (settings.cover && coverArt) {
        activity.assets.large_image = coverArt;
        activity.assets.large_text = animeTitle;
      }
      if (settings.buttons) {
        activity.buttons = [{ label: "View on Miruro", url: href }];
        if (settings.discordUserId && /^\d{17,21}$/.test(settings.discordUserId)) {
          activity.buttons.push({
            label: "Discord Profile",
            url: `https://discord.com/users/${settings.discordUserId}`
          });
        }
      }

    /* ── /search — Search Page ──────────────────────────── */
    } else if (pathname.startsWith("/search")) {
      activity.name = "Miruro";
      if (!settings.browsing) {
        chrome.runtime.sendMessage({ type: "MIRURO_CLEAR_PRESENCE" }).catch(() => {});
        return;
      }

      const query =
        new URLSearchParams(search).get("q") ||
        new URLSearchParams(search).get("query");
      activity.details = "Searching...";
      activity.state = query ? `"${query}"` : "Browsing search";

    /* ── General Browsing Pages ─────────────────────────── */
    } else {
      activity.name = "Miruro";
      if (!settings.browsing) {
        chrome.runtime.sendMessage({ type: "MIRURO_CLEAR_PRESENCE" }).catch(() => {});
        return;
      }

      activity.details = "Browsing Miruro...";

      if (pathname === "/" || pathname === "") {
        activity.state = "Home";
      } else if (pathname.startsWith("/trending")) {
        activity.state = "Trending";
      } else if (pathname.startsWith("/discover")) {
        activity.state = "Discover";
      } else if (pathname.startsWith("/schedule")) {
        activity.state = "Schedule";
      } else if (pathname.startsWith("/history")) {
        activity.state = "Watch History";
      } else if (pathname.startsWith("/bookmarks")) {
        activity.state = "Bookmarks";
      } else if (pathname.startsWith("/settings")) {
        activity.state = "Settings";
      } else {
        activity.state = "Exploring Catalog";
      }
    }

    // Send payload to background.js -> offscreen.js -> Discord RPC
    if (currentUpdate === updateCounter) {
      chrome.runtime.sendMessage({
        type: "MIRURO_SET_PRESENCE",
        data: activity
      }).catch(() => {});
    }
  }

  /* ── Direct <video> Event Listeners ────────────────────── */
  function onMainVideoEvent() {
    updatePresence();
  }

  function bindMainVideoListeners(video) {
    if (!video || boundMainVideo === video) return;

    if (boundMainVideo) {
      try {
        boundMainVideo.removeEventListener("play", onMainVideoEvent);
        boundMainVideo.removeEventListener("pause", onMainVideoEvent);
        boundMainVideo.removeEventListener("seeked", onMainVideoEvent);
        boundMainVideo.removeEventListener("loadedmetadata", onMainVideoEvent);
        boundMainVideo.removeEventListener("ratechange", onMainVideoEvent);
      } catch (_) {}
    }

    boundMainVideo = video;
    video.addEventListener("play", onMainVideoEvent);
    video.addEventListener("pause", onMainVideoEvent);
    video.addEventListener("seeked", onMainVideoEvent);
    video.addEventListener("loadedmetadata", onMainVideoEvent);
    video.addEventListener("ratechange", onMainVideoEvent);
  }

  function checkAndBindMainVideo() {
    const video = document.querySelector("video");
    if (video && video !== boundMainVideo) {
      bindMainVideoListeners(video);
    }
  }

  /* ── Listen for Video State from iFrames & Background ──── */
  window.addEventListener("message", (event) => {
    if (
      event.data &&
      (event.data.type === "MIRURO_VIDEO_STATE" || event.data.type === "VIDEO_STATE") &&
      event.data.data
    ) {
      const data = event.data.data;
      const stateChanged =
        data.paused !== videoData.paused ||
        Math.abs(data.currentTime - videoData.currentTime) > 2 ||
        (data.duration > 0 && videoData.duration === 0);
      videoData = data;
      if (stateChanged) {
        updatePresence();
      }
    }
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (
      (message.type === "MIRURO_VIDEO_STATE" || message.type === "VIDEO_STATE") &&
      message.data
    ) {
      const data = message.data;
      const stateChanged =
        data.paused !== videoData.paused ||
        Math.abs(data.currentTime - videoData.currentTime) > 2 ||
        (data.duration > 0 && videoData.duration === 0);
      videoData = data;
      if (stateChanged) {
        updatePresence();
      }
    } else if (message.type === "FORCE_PRESENCE_SYNC") {
      updatePresence({ forceRefetch: true });
    }
  });

  /* ── SPA Navigation Tracking (<100ms Reaction) ─────────── */
  function onLocationChange() {
    lastHref = document.location.href;
    lastTitle = document.title;
    checkAndBindMainVideo();
    updatePresence();
  }

  const originalPushState = history.pushState;
  if (typeof originalPushState === "function") {
    history.pushState = function (...args) {
      const res = originalPushState.apply(this, args);
      window.dispatchEvent(new Event("miruro:routechange"));
      return res;
    };
  }

  const originalReplaceState = history.replaceState;
  if (typeof originalReplaceState === "function") {
    history.replaceState = function (...args) {
      const res = originalReplaceState.apply(this, args);
      window.dispatchEvent(new Event("miruro:routechange"));
      return res;
    };
  }

  window.addEventListener("popstate", onLocationChange);
  window.addEventListener("miruro:routechange", onLocationChange);
  window.addEventListener("storage", () => { updatePresence({ forceRefetch: true }); });
  window.addEventListener("focus", () => { updatePresence({ forceRefetch: true }); });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) updatePresence({ forceRefetch: true });
  });

  // MutationObserver for DOM changes, title updates, route changes
  let lastHref = document.location.href;
  let lastTitle = document.title;

  const target = document.body || document.documentElement;
  if (target) {
    const domObserver = new MutationObserver(() => {
      checkAndBindMainVideo();
      const currentHref = document.location.href;
      const currentTitle = document.title;
      if (currentHref !== lastHref || currentTitle !== lastTitle) {
        lastHref = currentHref;
        lastTitle = currentTitle;
        updatePresence();
      }
    });

    domObserver.observe(target, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  // Initial execution
  checkAndBindMainVideo();
  updatePresence();
})();

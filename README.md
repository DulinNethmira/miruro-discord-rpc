<div align="center">

  <img src="miruro-rpc-extension/icons/icon-128.png" alt="Stream Discord RPC Logo" width="96" height="96" style="border-radius: 20px;">

  # Stream Discord Rich Presence v2.0
  ### Miruro (Anime) • VidBox (Movies & TV) • Cinejoy (Movies & TV)

  **A modern, standalone Manifest V3 Chrome Extension & zero-dependency local Discord RPC bridge.**  
  *Live Discord card previews, real-time watch stats & history, smart rewatching detection, privacy modes, auto-clear on pause, and keyboard shortcuts.*

  [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
  [![Manifest V3](https://img.shields.io/badge/Chrome%20Extension-Manifest%20V3-informational.svg)](https://developer.chrome.com/docs/extensions/mv3/intro/)
  [![Discord RPC](https://img.shields.io/badge/Discord-Rich%20Presence-5865F2?logo=discord&logoColor=white)](https://discord.com)
  [![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Chrome-lightgrey.svg)]()

</div>

---

## ✨ What's New in v2.0

- **Redesigned Control Center UI**: Realistic live Discord activity card previews with **live ticking progress bars**, play/pause sub-icon overlays, active button previews, and dynamic brand accent colors.
- **Watch Stats & Local History (`Stats` Tab)**: 100% private, stored locally in `chrome.storage.local` — tracks total watch time, today's time, sessions, day streak, proportional **Miruro / VidBox / Cinejoy** platform mix, and clickable recent history.
- **Global Privacy Pause & Shortcut**: Mute/unmute Discord presence across all 3 sites in 1 click from the header **or press `Alt+Shift+P`** anywhere (displays an `OFF` badge on the toolbar icon).
- **Activity Display Styles**: Switch between **Detailed** (full title + episode subtitle), **Minimal** (compact episode/movie code), and **Stealth** (hides exact media title & buttons).
- **Auto-Clear When Paused**: Automatically hides your Discord activity after `5`, `10`, `15`, or `30` minutes of paused inactivity.
- **1-Click Bridge Sync (`↻ Sync`)**: Force-reconnects the WebSocket to port `19890` and refreshes all open tabs.

---

## 🎬 Supported Platforms

| Platform | Domains | Features |
| :--- | :--- | :--- |
| **Miruro** | `miruro.tv`, `miruro.cx`, `miruro.online` | Anime covers, AniList GraphQL metadata, episode tracking, **Rewatching detection** (Miruro account watchlist, linked AniList provider, OAuth token, or optional AniList username) |
| **VidBox** | `vidbox.wtf`, `vidbox.to`, `vidbox.cc`, `vidbox.ag`, `vidbox.me` | TMDB movie/TV posters, `S{X} E{Y} - {Title}`, embedded iframe player sync |
| **Cinejoy** | `cinejoy.pk` | SvelteKit SPA route detection (`/watch/movie/[id]`, `/watch/tv/[id]/[s]/[e]`), TMDB posters & episode titles |

---

## 🚀 Quick Start Guide

### 1. Load the Chrome Extension
1. Clone or download this repository:
   ```bash
   git clone https://github.com/DulinNethmira/miruro-discord-rpc.git
   ```
2. Open Chrome (or Brave, Edge, Opera) and go to `chrome://extensions/`.
3. Enable **Developer mode** (top-right).
4. Click **Load unpacked** and select the [`miruro-rpc-extension`](miruro-rpc-extension) folder.

### 2. Start the Local Discord Bridge
Because Chrome extensions cannot open Windows Named Pipes (`\\.\pipe\discord-ipc-0`) directly, a tiny zero-dependency Node.js loopback bridge relays payloads locally to Discord desktop:

- **Silent Auto-Start (Recommended)**: Double-click **`setup-bridge.bat`** once to run silently on Windows startup with no console window.
- **Debug Console Mode**: Double-click **`start-bridge.bat`**.
- **Stop / Uninstall**: Double-click **`stop-bridge.bat`**.

---

## ⚙️ Controls & Privacy

- **Quick Mute Shortcut**: Press **`Alt+Shift+P`** to toggle presence globally (`LIVE` / `MUTED`).
- **Miruro Rewatching**: Automatically reads your Miruro account watchlist (`/api/account/watchlist`), linked AniList provider (`/api/account/providers`), and local OAuth tokens — plus an optional **AniList Username** field in the **Miruro** tab as fallback.
- **Zero External Servers**: All presence updates, watch stats, and history stay strictly on your machine (`127.0.0.1:19890` → `\\.\pipe\discord-ipc-0`).

---

## 🛠️ Requirements

- **Windows 10 / 11**
- **Discord Desktop App**
- **Google Chrome** (or Chromium-based browser)
- **Node.js** v16+

---

## 📄 License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for details.

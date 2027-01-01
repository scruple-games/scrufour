(() => {
  const $ = (id) => document.getElementById(id);

  const state = {
    config: null,
    auth: { authenticated: false, pubkey: null, isAdmin: false },
    profile: { displayName: null, l1Address: null },
    roomSnapshot: null,
    sse: null,
    timerInterval: null,
    currentQuote: null,
    showFinalBoard: false,
    shownCoinFlipKey: null,
  };

  function showToast(msg, isError = false) {
    const el = $("toast");
    el.textContent = msg;
    el.className = isError ? "toast error" : "toast";
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 4000);
  }
  const shortPk = (pk) => (pk && pk.length > 14 ? `${pk.slice(0, 6)}…${pk.slice(-4)}` : pk || "—");
  const escapeHtml = (s) =>
    String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const formatGrains = (raw) => {
    const g = BigInt(raw ?? "0");
    const whole = g / 100_000_000n;
    const frac = (g % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
    return frac ? `${whole}.${frac} XSL` : `${whole} XSL`;
  };

  async function api(path, options = {}) {
    const res = await fetch(path, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  async function loadConfig() {
    state.config = await api("/api/config");
    const badge = $("mintBadge");
    badge.textContent = state.config.mintMode === "live" ? "LIVE MINT" : "MOCK MINT";
    badge.className = state.config.mintMode === "live" ? "badge badge-live" : "badge badge-warn";
    if (state.config.experimentalWarning) {
      $("warningBanner").textContent = state.config.experimentalWarning;
      $("warningBanner").classList.remove("hidden");
    }
    $("buyInInput").min = state.config.dustFloorGrains;
    $("buyInInput").value = state.config.defaultBuyInGrains;
    $("buyInXslHint").textContent = formatGrains(state.config.defaultBuyInGrains);
  }

  async function loadAuth() {
    state.auth = await api("/api/auth/me");
    renderAuth();
    if (state.auth.authenticated) {
      api("/api/profile").then((p) => {
        state.profile = p;
        if (p.displayName && !$("displayNameInput").value) $("displayNameInput").value = p.displayName;
        if (state.roomSnapshot) renderSettlements();
      }).catch(() => {});
    }
  }

  function updateHomeVisibility() {
    $("welcomeView").classList.toggle("hidden", state.auth.authenticated);
    $("homeView").classList.toggle("hidden", !state.auth.authenticated);
  }

  function renderAuth() {
    const area = $("authArea");
    $("adminLink").classList.toggle("hidden", !state.auth.isAdmin);
    if (!state.auth.authenticated) {
      area.innerHTML = `<button id="loginBtn" class="btn btn-primary btn-sm">Sign in (NIP-07)</button>`;
      $("loginBtn").onclick = loginWithNip07;
    } else {
      const label = state.profile.displayName || shortPk(state.auth.pubkey);
      area.innerHTML = `<div class="row-inline"><span class="pill" title="${state.auth.pubkey}">${escapeHtml(label)}</span><button id="logoutBtn" class="btn btn-ghost btn-sm">Sign out</button></div>`;
      $("logoutBtn").onclick = logout;
    }
    if (!state.roomSnapshot) updateHomeVisibility();
  }

  async function loginWithNip07() {
    if (!window.nostr?.signEvent) return showToast("No NIP-07 extension found (install Alby or nos2x).", true);
    try {
      const ch = await api("/api/auth/challenge", { method: "POST" });
      const signed = await window.nostr.signEvent({
        kind: 27235,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["u", `${window.location.origin}/api/auth/verify`], ["method", "POST"], ["challenge", ch.challenge]],
        content: `ScruFour login challenge: ${ch.challenge}`,
      });
      await api("/api/auth/verify", { method: "POST", body: JSON.stringify({ event: signed, challenge: ch.challenge }) });
      await loadAuth();
      showToast("Signed in with NIP-07!");
      if (state.roomSnapshot) openRoom(state.roomSnapshot.room.code);
    } catch (err) {
      showToast(err.message || "NIP-07 sign-in failed", true);
    }
  }

  async function logout() {
    await api("/api/auth/logout", { method: "POST" });
    state.auth = { authenticated: false, pubkey: null, isAdmin: false };
    state.profile = { displayName: null, l1Address: null };
    renderAuth();
    showToast("Signed out");
  }

  function closeSse() {
    if (state.sse) { state.sse.close(); state.sse = null; }
  }

  function showHome() {
    closeSse();
    state.roomSnapshot = null;
    history.pushState({}, "", "/");
    $("roomView").classList.add("hidden");
    updateHomeVisibility();
    refreshRooms();
  }

  async function refreshRooms() {
    try {
      const { rooms } = await api("/api/rooms");
      const html = !rooms?.length
        ? `<div class="muted small">No rooms yet. Create the first match!</div>`
        : rooms.map((r) => `
          <div class="room-row" data-code="${r.code}">
            <div>
              <div><strong>${escapeHtml(r.name || `Room ${r.code}`)}</strong> <span class="code-pill">${r.code}</span></div>
              <div class="small muted">${r.playerCount}/2 players • ${r.fundedCount} funded • ${formatGrains(r.buyInGrains)}</div>
            </div>
            <span class="badge">${r.status}</span>
          </div>`).join("");
      for (const id of ["roomsList", "welcomeRoomsList"]) {
        const list = $(id);
        if (!list) continue;
        list.innerHTML = html;
        list.querySelectorAll(".room-row").forEach((el) => { el.onclick = () => openRoom(el.dataset.code); });
      }
    } catch (err) { showToast(err.message, true); }
  }

  async function openRoom(code) {
    const clean = code.trim().toUpperCase();
    closeSse();
    try {
      state.roomSnapshot = await api(`/api/rooms/${encodeURIComponent(clean)}`);
      state.showFinalBoard = false;
      history.pushState({}, "", `/room/${clean}`);
      $("welcomeView").classList.add("hidden");
      $("homeView").classList.add("hidden");
      $("roomView").classList.remove("hidden");
      renderRoom();

      const sse = new EventSource(`/api/rooms/${encodeURIComponent(clean)}/events`);
      sse.addEventListener("room", (ev) => {
        try {
          const prevStatus = state.roomSnapshot?.room?.status;
          state.roomSnapshot = JSON.parse(ev.data);
          renderRoom();
          const r = state.roomSnapshot.room;
          if (prevStatus === "LOBBY" && r.status === "ACTIVE") {
            playCoinFlipAnimation(r);
          }
        } catch {}
      });
      state.sse = sse;
    } catch (err) { showToast(err.message, true); showHome(); }
  }

  const getMyPlayer = () =>
    state.roomSnapshot && state.auth.pubkey
      ? state.roomSnapshot.room.state.players.find((p) => p.pubkey === state.auth.pubkey) || null
      : null;

  function renderRoom() {
    const snap = state.roomSnapshot;
    if (!snap) return;
    const room = snap.room;
    const me = getMyPlayer();
    const isHost = state.auth.pubkey && room.hostPubkey === state.auth.pubkey;

    $("roomTitle").textContent = room.name || "ScruFour Match";
    $("roomCodeBadge").textContent = room.code;
    $("roomStatusBadge").textContent = room.status;
    $("roomMeta").textContent = `Buy-in: ${formatGrains(room.buyInGrains)} (${room.buyInGrains} grains) • Pool: ${formatGrains(room.poolGrains)} • ${room.state.players.length}/2 players`;

    $("leaveRoomBtn").classList.toggle("hidden", !(room.status === "LOBBY" && me && !isHost));
    $("cancelRoomBtn").classList.toggle("hidden", !(room.status === "LOBBY" && isHost));
    const allFunded = room.state.players.length === 2 && room.state.players.every((p) => p.funded);
    $("startGameBtn").classList.toggle("hidden", !(room.status === "LOBBY" && isHost));
    $("startGameBtn").disabled = !allFunded;

    if (room.status === "LOBBY") {
      $("lobbyFundingPanel").classList.remove("hidden");
      $("matchCompletePanel").classList.add("hidden");
      $("gameLayout").classList.add("hidden");
      renderLobby(room, me);
    } else if (room.status === "FINISHED" || room.status === "CANCELLED") {
      $("lobbyFundingPanel").classList.add("hidden");
      $("matchCompletePanel").classList.remove("hidden");
      $("gameLayout").classList.toggle("hidden", !state.showFinalBoard);
      renderMatchCompleteHero(room);
      renderGame(room, me);
    } else {
      $("lobbyFundingPanel").classList.add("hidden");
      $("matchCompletePanel").classList.add("hidden");
      $("gameLayout").classList.remove("hidden");
      renderGame(room, me);
    }
  }

  function renderMatchCompleteHero(room) {
    const winner = room.state.players.find((p) => p.pubkey === room.state.winnerPubkey);
    if (room.status === "CANCELLED") {
      $("winnerHeroTitle").textContent = "Room Cancelled";
      $("winnerHeroSub").textContent = "Funded buy-ins are available for full refund below.";
    } else if (room.state.isDraw) {
      $("winnerHeroTitle").textContent = "It's a Draw!";
      $("winnerHeroSub").textContent = `Board full • Pool split 50/50 (${formatGrains(room.poolGrains)})`;
    } else if (winner) {
      $("winnerHeroTitle").textContent = `🏆 ${winner.displayName} Wins!`;
      $("winnerHeroSub").textContent = `${room.state.endReason || "Match finished"} • Pool: ${formatGrains(room.poolGrains)}`;
    }
    $("toggleFinalBoardBtn").textContent = state.showFinalBoard ? "Hide Final Board" : "View Final Board";
  }

  function renderLobby(room, me) {
    $("fundBuyInLabel").textContent = `${formatGrains(room.buyInGrains)} (${room.buyInGrains} grains)`;
    const controls = $("fundingControls");
    const statusText = $("fundingStatusText");
    if (!state.auth.authenticated) {
      statusText.innerHTML = `<span class="muted">Sign in with NIP-07 to join and fund your buy-in.</span>`;
      controls.classList.add("hidden");
    } else if (!me) {
      const prefill = escapeHtml($("displayNameInput").value.trim() || state.profile.displayName || "");
      statusText.innerHTML = `
        <div class="row-inline-wrap" style="margin-bottom:8px;">
          <input id="joinInlineNameInput" type="text" maxlength="24" placeholder="Your player name" value="${prefill}" style="flex:1;min-width:160px;">
          <button id="joinInlineBtn" class="btn btn-primary btn-sm">Join This Room</button>
        </div>`;
      controls.classList.add("hidden");
      $("joinInlineBtn").onclick = async () => {
        try {
          await api(`/api/rooms/${room.code}/join`, {
            method: "POST",
            body: JSON.stringify({ displayName: $("joinInlineNameInput").value.trim() || state.profile.displayName || "" }),
          });
          showToast("Joined room!");
        } catch (err) { showToast(err.message, true); }
      };
    } else {
      const nameRow = `
        <div class="row-inline-wrap" style="margin-bottom:8px;">
          <input id="lobbyNameInput" type="text" maxlength="24" placeholder="Your player name" value="${escapeHtml(me.displayName || "")}" style="flex:1;min-width:150px;">
          <button id="lobbySaveNameBtn" class="btn btn-ghost btn-sm">Set Name</button>
        </div>`;
      if (me.funded) {
        statusText.innerHTML = `<span class="badge badge-live" style="margin-bottom:8px;display:inline-block;">Funded via ${escapeHtml(me.fundingSource || "eCash")}</span>${nameRow}`;
        controls.classList.add("hidden");
      } else {
        statusText.innerHTML = `<span class="badge badge-warn" style="margin-bottom:8px;display:inline-block;">Not funded yet</span>${nameRow}`;
        controls.classList.remove("hidden");
      }
      $("lobbySaveNameBtn").onclick = async () => {
        const displayName = $("lobbyNameInput").value.trim();
        if (!displayName) return showToast("Enter a player name first.", true);
        try {
          await api(`/api/rooms/${room.code}/join`, {
            method: "POST",
            body: JSON.stringify({ displayName }),
          });
          showToast(`Name updated to ${displayName}`);
        } catch (err) { showToast(err.message, true); }
      };
    }

    $("lobbyPlayersList").innerHTML = room.state.players.map((p) => `
      <div class="lobby-player">
        <div>
          <strong>${escapeHtml(p.displayName)}</strong>
          ${p.pubkey === room.hostPubkey ? `<span class="badge">HOST</span>` : ""}
          <div class="small muted">${shortPk(p.pubkey)}</div>
        </div>
        <span class="badge ${p.funded ? "badge-live" : "badge-warn"}">${p.funded ? "FUNDED" : "UNPAID"}</span>
      </div>`).join("");
  }

  function renderGame(room, me) {
    const isMyTurn = room.status === "ACTIVE" && me && !me.conceded && room.state.currentPlayerPubkey === me.pubkey;
    const current = room.state.players.find((p) => p.pubkey === room.state.currentPlayerPubkey);
    $("turnBanner").textContent =
      room.status === "ACTIVE"
        ? isMyTurn
          ? `Your turn (${me.color.toUpperCase()})! Drop a disc.`
          : `Waiting for ${current ? current.displayName : "opponent"}…`
        : room.state.endReason || "Match complete";
    $("movePill").textContent = `Move ${room.state.turnNumber || 1}`;
    $("concedeBtn").classList.toggle("hidden", !(room.status === "ACTIVE" && me && !me.conceded));

    const dropRow = $("dropButtons");
    dropRow.innerHTML = "";
    for (let c = 0; c < 7; c++) {
      const colFull = room.state.board[0][c] !== null;
      const btn = document.createElement("button");
      btn.className = "drop-btn";
      btn.textContent = "▼";
      btn.disabled = !isMyTurn || colFull;
      btn.onclick = () => doDrop(c);
      dropRow.appendChild(btn);
    }

    const winSet = new Set((room.state.winningCells || []).map((p) => `${p.row},${p.col}`));
    const rack = $("boardRack");
    rack.innerHTML = "";
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 7; c++) {
        const val = room.state.board[r][c];
        const slot = document.createElement("div");
        slot.className = `slot${val ? ` ${val}` : ""}`;
        if (room.state.lastDrop && room.state.lastDrop.row === r && room.state.lastDrop.col === c) slot.classList.add("last");
        if (winSet.has(`${r},${c}`)) slot.classList.add("win");
        if (isMyTurn && room.state.board[0][c] === null) slot.onclick = () => doDrop(c);
        rack.appendChild(slot);
      }
    }

    $("playersStrip").innerHTML = room.state.players.map((p) => {
      const active = room.status === "ACTIVE" && room.state.currentPlayerPubkey === p.pubkey;
      return `<div class="player-row ${active ? "active" : ""}">
        <div><span class="disc-swatch ${p.color}"></span><strong>${escapeHtml(p.displayName)}</strong>${p.pubkey === state.auth.pubkey ? ` <span class="badge">YOU</span>` : ""}</div>
        <span class="badge">${p.color}</span>
      </div>`;
    }).join("");

    $("moveLog").innerHTML = [...(room.state.logs || [])].reverse().map((l) => `<div class="log-item ${l.type}">${escapeHtml(l.summary)}</div>`).join("");
    renderFairness(room);
    renderSettlements();
  }

  async function doDrop(col) {
    try {
      await api(`/api/rooms/${state.roomSnapshot.room.code}/drop`, { method: "POST", body: JSON.stringify({ col }) });
    } catch (err) { showToast(err.message, true); }
  }

  function playCoinFlipAnimation(room) {
    const idx = room.fairness?.firstPlayerIndex;
    if (idx === null || idx === undefined) return;
    const key = `${room.code}:${room.fairness.serverSeedHash}`;
    if (state.shownCoinFlipKey === key) return;
    state.shownCoinFlipKey = key;

    const winner = room.state.players[idx];
    if (!winner) return;
    const overlay = $("coinFlipOverlay");
    const coin = $("flipCoin");
    const resultEl = $("coinFlipResult");
    const btn = $("coinFlipDismissBtn");

    coin.className = "flip-coin";
    resultEl.textContent = "Flipping…";
    btn.classList.add("hidden");
    overlay.classList.remove("hidden");

    // Force reflow so transition always replays cleanly
    void coin.offsetWidth;
    requestAnimationFrame(() => {
      coin.classList.add(winner.color === "gold" ? "land-gold" : "land-red");
    });

    clearTimeout(playCoinFlipAnimation._t1);
    clearTimeout(playCoinFlipAnimation._t2);
    playCoinFlipAnimation._t1 = setTimeout(() => {
      resultEl.textContent = `${winner.displayName} (${winner.color.toUpperCase()}) goes first!`;
      btn.classList.remove("hidden");
    }, 1450);
    playCoinFlipAnimation._t2 = setTimeout(() => {
      overlay.classList.add("hidden");
    }, 3400);
  }

  function renderFairness(room) {
    const f = room.fairness;
    $("fairnessBox").innerHTML = `
      <div><strong>Commit hash:</strong> <code>${f.serverSeedHash}</code></div>
      <div><strong>Client seed:</strong> <code>${f.clientSeed || "(locked on start)"}</code></div>
      <div><strong>Server seed:</strong> <code>${f.revealed ? f.serverSeed : "(revealed after game ends)"}</code></div>
      <div><strong>First player (coin flip):</strong> ${f.firstPlayerIndex === null ? "—" : `Seat ${f.firstPlayerIndex + 1} (${room.state.players[f.firstPlayerIndex]?.displayName || ""})`}</div>`;
    $("verifyFairnessBtn").classList.toggle("hidden", !(f.revealed && f.serverSeed && f.clientSeed));

    const termBox = $("fairTerminalBox");
    if (f.revealed && f.serverSeed) {
      const cmd = `printf '%s' '${f.serverSeed}' | sha256sum # expect ${f.serverSeedHash}`;
      $("fairTerminalCmd").textContent = cmd;
      termBox.classList.remove("hidden");
      $("copyFairCmdBtn").onclick = () => navigator.clipboard?.writeText(cmd).then(() => showToast("Verify command copied!"));
      const hmacWrap = $("fairHmacWrap");
      if (f.clientSeed) {
        const hmacCmd = `printf '%s' '${f.clientSeed}:coinflip' | openssl dgst -sha256 -hmac '${f.serverSeed}'`;
        $("fairHmacCmd").textContent = hmacCmd;
        hmacWrap.classList.remove("hidden");
        $("copyFairHmacBtn").onclick = () => navigator.clipboard?.writeText(hmacCmd).then(() => showToast("HMAC command copied!"));
      } else {
        hmacWrap.classList.add("hidden");
      }
    } else {
      termBox.classList.add("hidden");
    }

    const moves = room.state.moves || [];
    $("fairOrderCount").textContent = String(moves.length);
    $("fairOrderList").innerHTML = moves.length
      ? [...moves].reverse().map((m) => `<div>#${m.turn} · ${m.color.toUpperCase()} · col ${m.col + 1}, row ${m.row + 1} · ${shortPk(m.pubkey)}</div>`).join("")
      : "No moves recorded yet.";
  }

  async function verifyFairnessInBrowser() {
    const f = state.roomSnapshot?.room?.fairness;
    const out = $("verifyResult");
    if (!f || !f.serverSeed || !f.clientSeed) return;
    try {
      const enc = new TextEncoder();
      const digest = await crypto.subtle.digest("SHA-256", enc.encode(f.serverSeed));
      const hashHex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      const commitOk = hashHex === f.serverSeedHash;
      const key = await crypto.subtle.importKey("raw", enc.encode(f.serverSeed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${f.clientSeed}:coinflip`)));
      const coinOk = (sig[0] & 1) === f.firstPlayerIndex;
      out.innerHTML = commitOk && coinOk
        ? `<span style="color:#87f5ce">✓ Commit hash &amp; opening coin flip verified!</span>`
        : `<span style="color:#ffb3b3">✗ Verification failed (commit=${commitOk}, coin=${coinOk})</span>`;
    } catch (err) { out.textContent = `Verify error: ${err.message}`; }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
  }

  async function connectScrumpleAddress(expectedNetwork) {
    if (!window.scruple || typeof window.scruple.connect !== "function") {
      throw new Error("Scrumple wallet extension (window.scruple) not detected.");
    }
    const res = await window.scruple.connect();
    if (expectedNetwork && res?.network && res.network !== expectedNetwork) {
      throw new Error(
        `Scrumple is on ${res.network}, but this table runs on ${expectedNetwork}. Switch network in Scrumple.`,
      );
    }
    if (!res?.address) {
      throw new Error("No address returned by Scrumple wallet.");
    }
    try {
      localStorage.setItem("scruple_games_payout_addr", res.address);
    } catch {}
    return res.address;
  }

  function renderSettlements() {
    const snap = state.roomSnapshot;
    const list = $("settlementHeroList");
    if (!snap?.settlements?.length) {
      list.innerHTML = `<div class="muted small">No payouts recorded for this room.</div>`;
      return;
    }
    const hasScrumple = typeof window.scruple !== "undefined";
    const savedAddr = (() => {
      try {
        return localStorage.getItem("scruple_games_payout_addr") || "";
      } catch {
        return "";
      }
    })();
    list.innerHTML = snap.settlements.map((s) => {
      const isMine = s.pubkey === state.auth.pubkey;
      const p = snap.room.state.players.find((pl) => pl.pubkey === s.pubkey);
      const name = p ? p.displayName : shortPk(s.pubkey);
      let actionHtml = "";
      if (isMine && s.status === "PENDING") {
        const defaultAddr = escapeHtml(state.profile.l1Address || savedAddr);
        actionHtml = `<div class="stack-sm">
          <button class="btn btn-primary btn-sm" data-claim-note="${s.id}">Claim as eCash Note</button>
          <div class="row-inline-wrap">
            <input type="text" placeholder="dxsl1p... / txsl1p... / xsl1p..." value="${defaultAddr}" data-melt-addr="${s.id}" style="flex:1;min-width:210px;">
            ${hasScrumple ? `<button class="btn btn-secondary btn-sm" data-scrumple-addr="${s.id}">Use Scrumple</button>` : ""}
            <button class="btn btn-secondary btn-sm" data-claim-melt="${s.id}">Melt to L1 Address</button>
          </div>
          <div class="small muted">
            Need a Scruple L1 payout address or want to publish yours to Nostr (<code>kind:10133</code> / <code>kind:10022</code>)?
            <a href="https://5tzjs3qjjoky652oxnnxehn80ix4tj1s20y8ocjxaosu7pyt3aa3web.nsite.scuba323.com/" target="_blank" rel="noopener noreferrer" style="color:var(--accent);">Manage on nsite ↗</a>
          </div>
          <div class="small muted">L1 melts deduct the mint's network fee reserve from the payout amount before broadcasting.</div>
        </div>`;
      } else if (isMine && s.payoutNote) {
        actionHtml = `<div class="qr-row">
          <img class="qr-img" src="/api/qr?text=${encodeURIComponent(s.payoutNote)}" alt="Payout eCash QR" onerror="this.style.display='none'">
          <div style="flex:1;min-width:0;">
            <div class="small muted" style="margin-bottom:4px;">Bearer note (scan QR or copy into your Scruple wallet):</div>
            <pre class="fair-cmd-pre" style="color:var(--text);">${escapeHtml(s.payoutNote)}</pre>
            <button class="btn btn-secondary btn-sm" data-copy-note="${s.id}" style="margin-top:6px;">Copy Note</button>
          </div>
        </div>`;
      } else if (isMine && s.status === "MELTING") {
        actionHtml = `<div class="small muted">Tx: <code>${escapeHtml(s.meltTxid || "pending")}</code> (${s.meltConfirmations} confs)</div>
          <button class="btn btn-ghost btn-sm" data-refresh-melt="${s.id}">Refresh Melt Status</button>`;
      }
      return `<div class="settlement-item">
        <div class="row-between"><strong>#${s.rank} ${escapeHtml(name)}</strong><span class="badge ${s.status === "CLAIMED_NOTE" || s.status === "CONFIRMED" ? "badge-live" : "badge-warn"}">${s.status}</span></div>
        <div class="small muted">${s.reason} • <strong>${formatGrains(s.amountGrains)}</strong> (${s.amountGrains} grains)</div>
        ${s.errorMessage ? `<div class="small danger-text">${escapeHtml(s.errorMessage)}</div>` : ""}
        ${actionHtml}
      </div>`;
    }).join("");

    list.querySelectorAll("[data-claim-note]").forEach((btn) => {
      btn.onclick = async () => { try { await api(`/api/settlements/${btn.dataset.claimNote}/claim-note`, { method: "POST" }); showToast("Bearer note issued! Scan QR or copy into your Scruple wallet."); } catch (err) { showToast(err.message, true); } };
    });
    list.querySelectorAll("[data-copy-note]").forEach((btn) => {
      btn.onclick = async () => {
        const s = snap.settlements.find((item) => item.id === btn.dataset.copyNote);
        if (!s?.payoutNote) return;
        await copyText(s.payoutNote);
        btn.textContent = "Copied!";
        setTimeout(() => { btn.textContent = "Copy Note"; }, 1800);
      };
    });
    list.querySelectorAll("[data-scrumple-addr]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.scrumpleAddr;
        const input = list.querySelector(`[data-melt-addr="${id}"]`);
        try {
          const addr = await connectScrumpleAddress(state.config?.network);
          if (input) input.value = addr;
          showToast(`Connected Scrumple: ${shortPk(addr)}`);
        } catch (err) {
          showToast(err.message, true);
        }
      };
    });
    list.querySelectorAll("[data-claim-melt]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.claimMelt;
        const addr = list.querySelector(`[data-melt-addr="${id}"]`).value.trim();
        if (addr) {
          try {
            localStorage.setItem("scruple_games_payout_addr", addr);
          } catch {}
        }
        try { await api(`/api/settlements/${id}/claim-melt`, { method: "POST", body: JSON.stringify({ destinationAddress: addr }) }); showToast("L1 melt submitted!"); } catch (err) { showToast(err.message, true); }
      };
    });
    list.querySelectorAll("[data-refresh-melt]").forEach((btn) => {
      btn.onclick = async () => { try { await api(`/api/settlements/${btn.dataset.refreshMelt}/refresh-melt`, { method: "POST" }); openRoom(snap.room.code); } catch (err) { showToast(err.message, true); } };
    });
  }

  function startTimerLoop() {
    clearInterval(state.timerInterval);
    state.timerInterval = setInterval(() => {
      const room = state.roomSnapshot?.room;
      const pill = $("timerPill");
      const btn = $("resolveTimeoutBtn");
      if (!room || room.status !== "ACTIVE" || !state.config) { pill.textContent = "--:--"; btn.classList.add("hidden"); return; }
      const remaining = state.config.turnTimeoutSecs - (Math.floor(Date.now() / 1000) - room.state.turnStartedAt);
      if (remaining > 0) {
        pill.textContent = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
        btn.classList.add("hidden");
      } else { pill.textContent = "0:00"; btn.classList.remove("hidden"); }
    }, 1000);
  }

  function wireEvents() {
    $("brandHome").onclick = showHome;
    $("backHomeBtn").onclick = showHome;
    $("settlementBackLobbyBtn").onclick = showHome;
    $("refreshRoomsBtn").onclick = refreshRooms;
    $("welcomeLoginBtn").onclick = loginWithNip07;
    $("welcomeRefreshRoomsBtn").onclick = refreshRooms;
    $("buyInInput").oninput = () => { try { $("buyInXslHint").textContent = formatGrains($("buyInInput").value || "0"); } catch {} };

    $("createRoomForm").onsubmit = async (e) => {
      e.preventDefault();
      if (!state.auth.authenticated) { await loginWithNip07(); if (!state.auth.authenticated) return; }
      try {
        const snap = await api("/api/rooms", {
          method: "POST",
          body: JSON.stringify({
            name: $("roomNameInput").value.trim(),
            displayName: $("displayNameInput").value.trim(),
            buyInGrains: $("buyInInput").value.trim(),
          }),
        });
        openRoom(snap.room.code);
      } catch (err) { showToast(err.message, true); }
    };

    $("joinCodeForm").onsubmit = (e) => { e.preventDefault(); const c = $("joinCodeInput").value.trim().toUpperCase(); if (c) openRoom(c); };
    $("roomCodeBadge").onclick = () => navigator.clipboard?.writeText(window.location.href).then(() => showToast("Room link copied!"));
    $("copyCodeBtn").onclick = () => { const c = state.roomSnapshot?.room?.code; if (c) navigator.clipboard?.writeText(c).then(() => showToast(`Copied room code: ${c}`)); };
    $("copyLinkBtn").onclick = () => navigator.clipboard?.writeText(window.location.href).then(() => showToast("Room link copied!"));
    $("leaveRoomBtn").onclick = async () => { try { await api(`/api/rooms/${state.roomSnapshot.room.code}/leave`, { method: "POST" }); showHome(); } catch (err) { showToast(err.message, true); } };
    $("cancelRoomBtn").onclick = async () => { if (!confirm("Cancel this room?")) return; try { await api(`/api/rooms/${state.roomSnapshot.room.code}/cancel`, { method: "POST" }); } catch (err) { showToast(err.message, true); } };
    $("startGameBtn").onclick = async () => { try { await api(`/api/rooms/${state.roomSnapshot.room.code}/start`, { method: "POST" }); } catch (err) { showToast(err.message, true); } };
    $("createQuoteBtn").onclick = async () => {
      try {
        const q = await api(`/api/rooms/${state.roomSnapshot.room.code}/fund/quote`, { method: "POST" });
        state.currentQuote = q;
        $("quoteIdText").textContent = q.quoteId;
        $("quoteAddrText").textContent = q.depositAddress;
        $("quoteBox").classList.remove("hidden");
        $("simPayBtn").classList.toggle("hidden", q.mintMode !== "mock");
      } catch (err) { showToast(err.message, true); }
    };
    $("simPayBtn").onclick = async () => {
      if (!state.currentQuote) return;
      try { await api(`/api/rooms/${state.roomSnapshot.room.code}/fund/quote/${encodeURIComponent(state.currentQuote.quoteId)}/simulate-pay`, { method: "POST" }); showToast("Simulated L1 payment confirmed!"); } catch (err) { showToast(err.message, true); }
    };
    $("claimQuoteBtn").onclick = async () => {
      if (!state.currentQuote) return;
      try { await api(`/api/rooms/${state.roomSnapshot.room.code}/fund/quote/${encodeURIComponent(state.currentQuote.quoteId)}/claim`, { method: "POST" }); $("quoteBox").classList.add("hidden"); showToast("Buy-in funded!"); } catch (err) { showToast(err.message, true); }
    };
    $("submitNoteBtn").onclick = async () => {
      const bearerNote = $("bearerNoteInput").value.trim();
      if (!bearerNote) return showToast("Paste a scashA... bearer note first.", true);
      try { await api(`/api/rooms/${state.roomSnapshot.room.code}/fund/note`, { method: "POST", body: JSON.stringify({ bearerNote }) }); $("bearerNoteInput").value = ""; showToast("Note swapped & buy-in funded!"); } catch (err) { showToast(err.message, true); }
    };
    $("concedeBtn").onclick = async () => { if (!confirm("Concede this match?")) return; try { await api(`/api/rooms/${state.roomSnapshot.room.code}/concede`, { method: "POST" }); } catch (err) { showToast(err.message, true); } };
    $("resolveTimeoutBtn").onclick = async () => { try { await api(`/api/rooms/${state.roomSnapshot.room.code}/resolve-timeout`, { method: "POST" }); } catch (err) { showToast(err.message, true); } };
    $("toggleFinalBoardBtn").onclick = () => { state.showFinalBoard = !state.showFinalBoard; renderRoom(); };
    $("verifyFairnessBtn").onclick = verifyFairnessInBrowser;
    $("roomFairnessBtn").onclick = () => { if (state.roomSnapshot?.room) renderFairness(state.roomSnapshot.room); $("fairnessModal").classList.remove("hidden"); };
    $("fairnessCloseBtn").onclick = () => $("fairnessModal").classList.add("hidden");
    $("fairnessModal").onclick = (e) => { if (e.target === $("fairnessModal")) $("fairnessModal").classList.add("hidden"); };
    $("coinFlipDismissBtn").onclick = () => $("coinFlipOverlay").classList.add("hidden");
    $("coinFlipOverlay").onclick = (e) => { if (e.target === $("coinFlipOverlay")) $("coinFlipOverlay").classList.add("hidden"); };

    window.addEventListener("popstate", () => {
      const m = window.location.pathname.match(/^\/room\/([A-Za-z0-9]+)/);
      if (m) openRoom(m[1]); else showHome();
    });
  }

  async function init() {
    wireEvents();
    await loadConfig();
    await loadAuth();
    startTimerLoop();
    const m = window.location.pathname.match(/^\/room\/([A-Za-z0-9]+)/);
    if (m) openRoom(m[1]); else refreshRooms();
  }

  init().catch((err) => showToast(err.message, true));
})();

// Star Conquest — UI glue: screens, input, panels, persistence.
(function () {
  const C = SC.CONST;
  const SAVE_KEY = 'starconquest_save_v1';

  let state = null;
  let setupOpts = { universeSize: 'medium', difficulty: 'medium', playerColor: '#3ad6b0', rivalCount: 3 };
  let ui = { selectedId: null, drag: null };
  let pointers = new Map();
  let pinchStartDist = 0;
  let pinchStartScaleRef = null;
  let panLast = null;
  let downInfo = null; // {x,y,time,planet}
  let fleetDraft = null; // { fromId, toId, counts }
  let rafRunning = false;
  let lastFrameIsPortrait = null; // tracks orientation across resizes so a real flip (not just a resize) re-fits the camera

  const $ = (sel) => document.querySelector(sel);
  const el = (id) => document.getElementById(id);

  // ---------------- Fixed-aspect device frame ----------------
  // The whole app (every screen) renders inside a fixed-aspect frame,
  // letterboxed within whatever the real viewport is — so layout is
  // consistent across devices instead of stretching to fill odd aspect
  // ratios. Sized in JS rather than pure CSS aspect-ratio because
  // clamping BOTH dimensions against the real viewport (true "contain"
  // letterboxing) isn't reliable across browsers with CSS alone.
  //
  // Phones get the original narrow 9:18 portrait frame. Tablets (shorter
  // viewport side >= TABLET_MIN_SIDE, checked orientation-independently
  // so it works the same in portrait or landscape) get a squarer ~4:3
  // frame instead, in whichever orientation the device is actually held.
  // css/style.css's rotate-overlay media query and the orientation lock
  // below use this same threshold to decide who stays portrait-only.
  const TABLET_MIN_SIDE = 768; // matches the classic iPad's 768x1024 short side
  function isTabletClass(vw, vh) { return Math.min(vw, vh) >= TABLET_MIN_SIDE; }
  function frameAspectFor(vw, vh) {
    if (!isTabletClass(vw, vh)) return 9 / 18;
    return vw >= vh ? 4 / 3 : 3 / 4;
  }
  function fitStage() {
    // Read the small (toolbars-always-visible) viewport via #vh-probe
    // rather than window.innerWidth/innerHeight — those change as a
    // mobile browser's address bar collapses on scroll/tap, which would
    // otherwise resize the whole #app frame and visibly reflow every
    // element on an ordinary tap.
    const probe = el('vh-probe');
    const vw = probe ? probe.clientWidth : window.innerWidth;
    const vh = probe ? probe.clientHeight : window.innerHeight;
    const frameAspect = frameAspectFor(vw, vh);
    let w, h;
    if (vw / vh > frameAspect) {
      h = vh;
      w = h * frameAspect;
    } else {
      w = vw;
      h = w / frameAspect;
    }
    const app = el('app');
    app.style.width = Math.round(w) + 'px';
    app.style.height = Math.round(h) + 'px';
  }

  // ---------------- Screen management ----------------
  function showScreen(id) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    el(id).classList.add('active');
  }

  // ---------------- Setup form ----------------
  function initSetupForm() {
    document.querySelectorAll('.chip-row[data-field]').forEach(row => {
      const field = row.dataset.field;
      row.querySelectorAll('.chip, .swatch').forEach(btn => {
        btn.addEventListener('click', () => {
          row.querySelectorAll('.chip, .swatch').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          setupOpts[field] = btn.dataset.value;
        });
      });
    });

    const rivalRange = el('rivalCount');
    rivalRange.addEventListener('input', () => {
      setupOpts.rivalCount = parseInt(rivalRange.value, 10);
      el('rivalCountLabel').textContent = rivalRange.value;
    });

    el('setup-form').addEventListener('submit', (e) => {
      e.preventDefault();
      startNewGame();
    });

    if (loadSave()) {
      el('continueBtn').hidden = false;
      el('continueBtn').addEventListener('click', () => {
        state = loadSave();
        enterGameScreen(true);
      });
    }
  }

  function startNewGame() {
    // Switch to the game screen first so #map-wrap has real layout to
    // measure — the generated galaxy is shaped to that exact aspect
    // ratio so it fills the canvas instead of floating in a letterboxed
    // strip of it.
    showScreen('screen-game');
    const rect = el('map-wrap').getBoundingClientRect();
    const aspect = rect.width / rect.height;

    const rng = SC.MapGen.seededRng(Date.now() ^ Math.floor(Math.random() * 1e9));
    state = SC.Engine.newGame({
      universeSize: setupOpts.universeSize,
      rivalCount: setupOpts.rivalCount,
      difficulty: setupOpts.difficulty,
      playerColor: setupOpts.playerColor,
      rng,
      aspect,
    });
    SC.Engine.addLog(state, `Campaign begins. ${state.players.length - 1} rival empire(s) contest the galaxy. Fog of war is active — send Scouts to reveal unexplored worlds.`, 'info');
    saveGame();
    enterGameScreen(false);
  }

  function enterGameScreen(isContinue) {
    showScreen('screen-game');
    SC.Render.init(el('mapCanvas'));
    SC.Render.fitCamera(state);
    ui.selectedId = null;
    ui.drag = null;
    hidePlanetPanel();
    updateHUD();
    if (!rafRunning) { rafRunning = true; requestAnimationFrame(loop); }
    if (isContinue) toast('Campaign resumed.');
  }

  function loop() {
    if (state && el('screen-game').classList.contains('active')) {
      SC.Render.draw(state, ui);
    }
    requestAnimationFrame(loop);
  }

  // ---------------- Persistence ----------------
  function saveGame() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch (e) { /* ignore quota errors */ }
  }
  function loadSave() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || s.status !== 'active') return null;
      if (!s.intel) { s.intel = {}; SC.Engine.refreshVision(s); } // migrate saves from before fog of war
      if (!s.stats) { // migrate saves from before the end-of-game stat screen
        s.stats = {};
        for (const player of s.players) {
          const owned = SC.Engine.ownedPlanets(s, player.id).length;
          s.stats[player.id] = { shipsBuilt: 0, planetsCaptured: 0, planetsLost: 0, battlesWon: 0, battlesLost: 0, peakPlanets: Math.max(1, owned) };
        }
      }
      return s;
    } catch (e) { return null; }
  }
  function clearSave() {
    try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* ignore */ }
  }

  // ---------------- Campaign history ----------------
  const HISTORY_KEY = 'starconquest_history_v1';
  const HISTORY_MAX = 50;

  function loadHistory() {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }

  function recordHistory(result) {
    if (!state) return;
    const human = state.players.find(p => p.isHuman);
    const entry = {
      date: Date.now(),
      result, // 'won' | 'lost' | 'abandoned'
      turns: state.turn,
      universeSize: state.universeSize,
      rivalCount: state.players.length - 1,
      difficulty: human.difficulty,
      planets: SC.Engine.ownedPlanets(state, human.id).length,
      totalPlanets: state.planets.length,
      techLevel: human.techLevel,
    };
    const history = loadHistory();
    history.unshift(entry);
    if (history.length > HISTORY_MAX) history.length = HISTORY_MAX;
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch (e) { /* ignore quota errors */ }
  }

  function clearHistory() {
    try { localStorage.removeItem(HISTORY_KEY); } catch (e) { /* ignore */ }
  }

  const RESULT_LABEL = { won: '🏆 Victory', lost: '💀 Defeat', abandoned: '🏳️ Abandoned' };
  const RESULT_CLASS = { won: '', lost: 'combat', abandoned: 'abandoned' };

  function renderStats() {
    const history = loadHistory();
    const wins = history.filter(h => h.result === 'won');
    const losses = history.filter(h => h.result === 'lost');
    const decided = wins.length + losses.length;
    const winRate = decided > 0 ? Math.round((wins.length / decided) * 100) : 0;
    const fastestWin = wins.length ? Math.min(...wins.map(h => h.turns)) : null;
    const biggestEmpire = history.length ? Math.max(...history.map(h => h.planets)) : 0;
    const highestTech = history.length ? Math.max(...history.map(h => h.techLevel)) : 0;

    el('statsSummary').innerHTML = `
      <div class="stat-box"><div class="v">${history.length}</div><div class="l">Played</div></div>
      <div class="stat-box"><div class="v">${wins.length}</div><div class="l">Wins</div></div>
      <div class="stat-box"><div class="v">${winRate}%</div><div class="l">Win Rate</div></div>
      <div class="stat-box"><div class="v">${fastestWin ?? '—'}</div><div class="l">Fastest Win</div></div>
      <div class="stat-box"><div class="v">${biggestEmpire}</div><div class="l">Biggest Empire</div></div>
      <div class="stat-box"><div class="v">${highestTech}</div><div class="l">Highest Tech</div></div>
    `;

    const list = el('statsHistoryList');
    if (history.length === 0) {
      list.innerHTML = `<p class="hint">No campaigns recorded yet — launch one to start your track record.</p>`;
      return;
    }
    list.innerHTML = history.map(h => {
      const dateStr = new Date(h.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      return `<div class="log-entry ${RESULT_CLASS[h.result] || ''}">
        <div class="t">${dateStr} · ${escapeHtml(cap(h.universeSize))} · ${h.rivalCount} rival(s) · ${escapeHtml(cap(h.difficulty))}</div>
        ${RESULT_LABEL[h.result] || h.result} — Turn ${h.turns}, ${h.planets}/${h.totalPlanets} planets, Tech ${h.techLevel}
      </div>`;
    }).join('');
  }

  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  // ---------------- HUD ----------------
  function updateHUD() {
    const human = state.players.find(p => p.isHuman);
    el('statCredits').textContent = Math.floor(human.credits);
    el('statTech').textContent = human.techLevel;
    el('statPlanets').textContent = SC.Engine.ownedPlanets(state, human.id).length;
    el('statTurn').textContent = state.turn;
  }

  let toastTimer = null;
  function toast(msg) {
    const t = el('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
  }

  // ---------------- Planet panel ----------------
  function hidePlanetPanel() {
    el('planet-panel').classList.add('hidden');
    el('sheet-backdrop').classList.add('hidden');
    ui.selectedId = null;
  }

  function openPlanetPanel(planet) {
    ui.selectedId = planet.id;
    const human = state.players.find(p => p.isHuman);
    const isMine = planet.owner === human.id;
    const view = SC.Engine.planetView(state, planet);

    let html = '';

    if (!view.known) {
      html += `<div class="planet-title"><h2>${escapeHtml(planet.name)}</h2><span class="planet-tag">🌫️ Unexplored</span></div>`;
      html += `<div class="planet-sub">No intel on this world yet.</div>`;
      html += `<p class="hint">Send a Scout (or any fleet) here to survey it — class, garrison, and ownership stay hidden until you do. Scouts project the widest sensor range while in transit.</p>`;
      el('planetPanelBody').innerHTML = html;
      el('planet-panel').classList.remove('hidden');
      el('sheet-backdrop').classList.remove('hidden');
      return;
    }

    const owner = view.owner ? SC.Engine.playerById(state, view.owner) : null;

    html += `<div class="planet-title">
      <h2>${escapeHtml(planet.name)}</h2>
      <span class="planet-tag">Class ${view.className}</span>
      ${view.isHome ? '<span class="planet-tag">🏠 Home</span>' : ''}
      ${view.stale ? `<span class="planet-tag">🕓 Turn ${view.lastSeenTurn}</span>` : ''}
    </div>`;
    html += `<div class="planet-sub">${owner ? (isMine ? 'Under your command' : `Held by ${owner.name}`) : 'Unclaimed / neutral world'}${view.stale ? ' — last surveyed, may have changed' : ''}</div>`;

    const slotsUsed = view.factories + view.labs;
    html += `<div class="stat-grid">
      <div class="stat-box"><div class="v">${slotsUsed}/${view.slots}</div><div class="l">Slots</div></div>
      <div class="stat-box"><div class="v">${view.factories}</div><div class="l">Factories</div></div>
      <div class="stat-box"><div class="v">${view.labs}</div><div class="l">Labs</div></div>
    </div>`;

    if (isMine) {
      html += `<div class="section-title">Build Facilities</div>`;
      html += facilityRowHtml(planet, 'factory', '🏭', 'Factory', `+${C.FACTORY_OUTPUT} credits/turn`);
      html += facilityRowHtml(planet, 'lab', '🔬', 'Lab', `+${C.LAB_OUTPUT} tech pts/turn`);

      html += `<div class="section-title">Build Ships</div>`;
      for (const id of C.SHIP_ORDER) html += shipRowHtml(state, planet, id);

      html += `<div class="section-title">Garrison</div>`;
      html += garrisonHtml(planet.stationed);

      const hasShips = SC.Engine.fleetShipTotal(planet.stationed) > 0;
      html += `<button class="send-btn-full" id="panelSendBtn" ${hasShips ? '' : 'disabled'}>🚀 Send Fleet From ${escapeHtml(planet.name)}</button>`;
    } else {
      html += `<div class="section-title">${owner ? 'Garrison (est.)' : 'Neutral Defense'}</div>`;
      if (owner) {
        html += garrisonHtml(view.stationed);
      } else {
        html += `<div class="garrison-line"><span>Defense Strength</span><span>${view.neutralDefense}</span></div>`;
      }
      if (view.stale) {
        html += `<p class="hint">This is last-known intel from turn ${view.lastSeenTurn} — the real garrison may have changed since. Fly back over it to refresh.</p>`;
      } else {
        html += `<p class="hint">Drag from one of your fleets on the map, or use Send Fleet on an owned planet, and choose this world as the destination.</p>`;
      }
    }

    el('planetPanelBody').innerHTML = html;
    el('planet-panel').classList.remove('hidden');
    el('sheet-backdrop').classList.remove('hidden');

    if (isMine) {
      el('planetPanelBody').querySelectorAll('[data-build-facility]').forEach(btn => {
        btn.addEventListener('click', () => {
          const kind = btn.dataset.buildFacility;
          const res = SC.Engine.buildFacility(state, planet.id, kind);
          if (res.ok) { saveGame(); updateHUD(); openPlanetPanel(planet); } else toast(res.reason);
        });
      });
      el('planetPanelBody').querySelectorAll('[data-build-ship]').forEach(btn => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.buildShip;
          const res = SC.Engine.buildShip(state, planet.id, id, 1);
          if (res.ok) { saveGame(); updateHUD(); openPlanetPanel(planet); } else toast(res.reason);
        });
      });
      const sendBtn = el('panelSendBtn');
      if (sendBtn) sendBtn.addEventListener('click', () => openFleetModal({ fromId: planet.id, toId: null }));
    }
  }

  function facilityRowHtml(planet, kind, icon, name, desc) {
    const check = SC.Engine.canBuildFacility(state, planet, kind);
    return `<div class="facility-row">
      <div class="fi-icon">${icon}</div>
      <div class="fi-body"><div class="fi-name">${name}</div><div class="fi-desc">${desc}</div></div>
      <button data-build-facility="${kind}" ${check.ok ? '' : 'disabled'}>${check.ok ? `Build · ${check.cost}` : (planet.factories + planet.labs >= planet.slots ? 'Full' : 'Build')}</button>
    </div>`;
  }

  function shipRowHtml(state, planet, id) {
    const def = C.SHIP_TYPES[id];
    const check = SC.Engine.canBuildShip(state, planet, id, 1);
    const stationed = planet.stationed[id] || 0;
    return `<div class="ship-row">
      <div class="si-icon">${def.icon}</div>
      <div class="si-body">
        <div class="si-name">${def.name} <span style="color:var(--text-dim);font-weight:400;">×${stationed}</span></div>
        <div class="si-desc">ATK ${def.atk} · DEF ${def.def} · Tech ${def.minTech}+ · ${def.cost}cr</div>
      </div>
      <button data-build-ship="${id}" ${check.ok ? '' : 'disabled'}>Build</button>
    </div>`;
  }

  function garrisonHtml(counts) {
    let rows = '';
    let any = false;
    for (const id of C.SHIP_ORDER) {
      const n = counts[id] || 0;
      if (n <= 0) continue;
      any = true;
      rows += `<div class="garrison-line"><span>${C.SHIP_TYPES[id].icon} ${C.SHIP_TYPES[id].name}</span><span>${n}</span></div>`;
    }
    return any ? rows : `<p class="hint">No ships stationed here.</p>`;
  }

  function escapeHtml(s) { return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  // ---------------- Fleet send modal ----------------
  function openFleetModal(opts) {
    const from = SC.Engine.planetById(state, opts.fromId);
    fleetDraft = { fromId: from.id, toId: opts.toId, counts: SC.Engine.emptyCounts() };

    el('fleetModalTitle').textContent = `Send Fleet · ${from.name}`;
    renderFleetModalBody();
    el('fleet-modal').classList.remove('hidden');
  }

  function renderFleetModalBody() {
    const from = SC.Engine.planetById(state, fleetDraft.fromId);
    let html = '';

    if (fleetDraft.toId == null) {
      const others = state.planets
        .filter(p => p.id !== from.id)
        .map(p => ({ p, d: SC.Engine.distance(from, p) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 40);
      html += `<div class="section-title">Destination</div>
        <select id="destSelect" style="width:100%;padding:10px;border-radius:10px;background:var(--panel2);color:var(--text);border:1px solid var(--line);margin-bottom:10px;">
        <option value="">Choose a target planet…</option>
        ${others.map(({ p, d }) => {
          const view = SC.Engine.planetView(state, p);
          let tag;
          if (!view.known) tag = 'unexplored';
          else {
            const owner = view.owner ? SC.Engine.playerById(state, view.owner) : null;
            tag = owner ? (owner.isHuman ? 'yours' : owner.name) : 'neutral';
            if (view.stale) tag += `, turn ${view.lastSeenTurn}`;
          }
          return `<option value="${p.id}">${escapeHtml(p.name)} — ${tag} — ${Math.round(d)}u</option>`;
        }).join('')}
        </select>`;
    } else {
      const to = SC.Engine.planetById(state, fleetDraft.toId);
      html += `<div class="section-title">Destination</div><p style="margin-bottom:10px;">🎯 ${to.name}</p>`;
    }

    html += `<div class="section-title">Ships to Send</div><div id="fleetShipPicker">`;
    for (const id of C.SHIP_ORDER) {
      const max = from.stationed[id] || 0;
      if (max <= 0) continue;
      const def = C.SHIP_TYPES[id];
      html += `<div class="ship-picker-row">
        <div>
          <div class="sp-name">${def.icon} ${def.name}</div>
          <div class="sp-max">max ${max}</div>
        </div>
        <div class="stepper">
          <button type="button" data-step="-1" data-ship="${id}">−</button>
          <span id="qty-${id}">${fleetDraft.counts[id] || 0}</span>
          <button type="button" data-step="1" data-ship="${id}">+</button>
        </div>
      </div>`;
    }
    html += `</div>`;
    if (SC.Engine.fleetShipTotal(from.stationed) === 0) {
      html += `<p class="hint">No ships stationed at ${from.name}.</p>`;
    }

    el('fleetShipList').innerHTML = html;

    const destSelect = el('destSelect');
    if (destSelect) {
      destSelect.addEventListener('change', () => {
        fleetDraft.toId = destSelect.value ? parseInt(destSelect.value, 10) : null;
        updateFleetMeta();
      });
    }
    el('fleetShipList').querySelectorAll('[data-step]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.ship;
        const max = from.stationed[id] || 0;
        const delta = parseInt(btn.dataset.step, 10);
        fleetDraft.counts[id] = Math.max(0, Math.min(max, (fleetDraft.counts[id] || 0) + delta));
        el(`qty-${id}`).textContent = fleetDraft.counts[id];
        updateFleetMeta();
      });
    });

    updateFleetMeta();
  }

  function updateFleetMeta() {
    const from = SC.Engine.planetById(state, fleetDraft.fromId);
    const total = SC.Engine.fleetShipTotal(fleetDraft.counts);
    const power = SC.Engine.fleetPower(fleetDraft.counts, 'atk');
    el('fleetPower').textContent = total > 0 ? `Attack power ≈ ${Math.round(power)}` : '';
    const hasDest = fleetDraft.toId != null;
    if (hasDest) {
      const to = SC.Engine.planetById(state, fleetDraft.toId);
      const eta = total > 0 ? SC.Engine.travelTurns(state, from, to, fleetDraft.counts) : null;
      el('fleetEta').textContent = eta ? `ETA ${eta} turn${eta > 1 ? 's' : ''}` : '';
    } else {
      el('fleetEta').textContent = '';
    }
    el('fleetSendBtn').disabled = !(total > 0 && hasDest);
  }

  function closeFleetModal() {
    el('fleet-modal').classList.add('hidden');
    fleetDraft = null;
  }

  // ---------------- Log modal ----------------
  function renderLog() {
    const list = el('logList');
    if (state.log.length === 0) {
      list.innerHTML = `<p class="hint">No events yet.</p>`;
      return;
    }
    list.innerHTML = state.log.map(entry =>
      `<div class="log-entry ${entry.kind === 'combat' ? 'combat' : ''}">
        <div class="t">Turn ${entry.turn}</div>${escapeHtml(entry.text)}
      </div>`
    ).join('');
  }

  // ---------------- End turn / game over ----------------
  function doEndTurn() {
    const before = state.log.length;
    const { battles } = SC.Engine.endTurn(state);
    const newEvents = state.log.slice(0, Math.max(0, state.log.length - before));
    const combatEvents = newEvents.filter(e => e.kind === 'combat');

    const human = state.players.find(p => p.isHuman);
    battleQueue = battles.filter(b => b.attackerId === human.id || b.defenderId === human.id);

    updateHUD();
    hidePlanetPanel();
    saveGame();

    if (battleQueue.length > 0) {
      showNextBattle();
    } else {
      if (combatEvents.length > 0) toast(combatEvents[0].text);
      else toast(`Turn ${state.turn} begins.`);
      if (state.status !== 'active') showEndModal();
    }
  }

  // ---------------- Battle modal (play-by-play, human battles only) ----------------
  let battleQueue = [];
  let currentBattle = null;
  let battleRoundIndex = -1;
  let animTimers = []; // every pending setTimeout for the current battle's animation
  let arenaTokens = { attacker: {}, defender: {} }; // shipId (or 'neutral'/'bonus') -> {elem, countEl, count}

  function pushAnimTimer(id) { animTimers.push(id); return id; }
  function clearAnimTimers() { animTimers.forEach(clearTimeout); animTimers = []; }

  function makeArenaToken(icon, count, title) {
    const elem = document.createElement('div');
    elem.className = 'battle-token';
    elem.title = title;
    elem.innerHTML = `<div class="token-icon">${icon}</div><div class="token-count">${count}</div>`;
    return { elem, countEl: elem.querySelector('.token-count'), count };
  }

  function defenderTokenOrder() {
    return currentBattle.defenderId == null ? ['neutral'] : [...C.SHIP_ORDER, 'bonus'];
  }

  function buildArena() {
    const b = currentBattle;
    const atkEl = el('battleArenaAttacker');
    const defEl = el('battleArenaDefender');
    atkEl.innerHTML = '';
    defEl.innerHTML = '';
    arenaTokens = { attacker: {}, defender: {} };

    for (const id of C.SHIP_ORDER) {
      const n = b.attackerStart[id] || 0;
      if (n <= 0) continue;
      arenaTokens.attacker[id] = makeArenaToken(C.SHIP_TYPES[id].icon, n, C.SHIP_TYPES[id].name);
      atkEl.appendChild(arenaTokens.attacker[id].elem);
    }

    if (b.defenderId == null) {
      arenaTokens.defender.neutral = makeArenaToken('🛡️', b.defenderStart.neutral || 0, 'Planetary Defense');
      defEl.appendChild(arenaTokens.defender.neutral.elem);
    } else {
      for (const id of C.SHIP_ORDER) {
        const n = b.defenderStart[id] || 0;
        if (n <= 0) continue;
        arenaTokens.defender[id] = makeArenaToken(C.SHIP_TYPES[id].icon, n, C.SHIP_TYPES[id].name);
        defEl.appendChild(arenaTokens.defender[id].elem);
      }
      const bonus = C.CLASS_DEFENSE_BONUS * b.classId;
      if (bonus > 0.5) {
        arenaTokens.defender.bonus = makeArenaToken('🛡️', Math.round(bonus), `Class ${b.className} Defense`);
        defEl.appendChild(arenaTokens.defender.bonus.elem);
      }
    }
  }

  // Snaps every token's displayed count to its true value as of round
  // `idx` (idx < 0 = pre-battle starting strength). Used both for the
  // instant Skip path and, mid-animation, as the moment a round's
  // damage numbers land.
  function setArenaCounts(idx) {
    const b = currentBattle;
    const clampedIdx = Math.min(idx, b.rounds.length - 1);
    const atkCounts = clampedIdx < 0 ? b.attackerStart : b.rounds[clampedIdx].attackerRemaining;
    const defCounts = clampedIdx < 0 ? b.defenderStart : b.rounds[clampedIdx].defenderRemaining;
    const bonusRemaining = clampedIdx < 0
      ? (b.defenderId ? C.CLASS_DEFENSE_BONUS * b.classId : 0)
      : (b.rounds[clampedIdx].defenderBonusRemaining || 0);

    for (const id of C.SHIP_ORDER) {
      const tok = arenaTokens.attacker[id];
      if (!tok) continue;
      tok.count = atkCounts[id] || 0;
      tok.countEl.textContent = tok.count;
      tok.elem.classList.toggle('wiped', tok.count <= 0);
    }
    if (b.defenderId == null) {
      const tok = arenaTokens.defender.neutral;
      if (tok) {
        tok.count = Math.max(0, Math.round(defCounts.neutral || 0));
        tok.countEl.textContent = tok.count;
        tok.elem.classList.toggle('wiped', tok.count <= 0);
      }
    } else {
      for (const id of C.SHIP_ORDER) {
        const tok = arenaTokens.defender[id];
        if (!tok) continue;
        tok.count = defCounts[id] || 0;
        tok.countEl.textContent = tok.count;
        tok.elem.classList.toggle('wiped', tok.count <= 0);
      }
      const bonusTok = arenaTokens.defender.bonus;
      if (bonusTok) {
        bonusTok.count = Math.max(0, Math.round(bonusRemaining));
        bonusTok.countEl.textContent = bonusTok.count;
        bonusTok.elem.classList.toggle('wiped', bonusRemaining <= 0.5);
      }
    }
  }

  function resetArenaAnimClasses() {
    el('battleClash').classList.remove('flash');
    el('battleArena').classList.remove('shake');
    for (const group of [arenaTokens.attacker, arenaTokens.defender]) {
      for (const tok of Object.values(group)) {
        tok.elem.classList.remove('lunge-attacker', 'lunge-defender', 'hit');
        tok.elem.querySelectorAll('.dmg-float').forEach(n => n.remove());
      }
    }
  }

  function spawnDamageFloat(tokenElem, amount) {
    const dmg = document.createElement('div');
    dmg.className = 'dmg-float';
    dmg.textContent = `-${amount}`;
    tokenElem.appendChild(dmg);
    pushAnimTimer(setTimeout(() => dmg.remove(), 800));
  }

  function pulseHit(tok) {
    tok.elem.classList.remove('hit');
    void tok.elem.offsetWidth; // reflow so re-adding the class restarts the animation
    tok.elem.classList.add('hit');
    pushAnimTimer(setTimeout(() => tok.elem.classList.remove('hit'), 400));
  }

  // Plays the lunge -> impact -> losses -> explosions sequence for one
  // round, then schedules the next round. Skip bypasses this entirely
  // and jumps straight to setArenaCounts.
  function animateArenaRound(round, idx) {
    const b = currentBattle;
    const aliveAttackers = C.SHIP_ORDER.map(id => arenaTokens.attacker[id]).filter(t => t && t.count > 0);
    const aliveDefenders = defenderTokenOrder().map(id => arenaTokens.defender[id]).filter(t => t && t.count > 0);

    for (const t of aliveAttackers) t.elem.classList.add('lunge-attacker');
    for (const t of aliveDefenders) t.elem.classList.add('lunge-defender');
    el('battleClash').classList.add('flash');
    el('battleArena').classList.add('shake');

    pushAnimTimer(setTimeout(() => {
      for (const t of aliveAttackers) t.elem.classList.remove('lunge-attacker');
      for (const t of aliveDefenders) t.elem.classList.remove('lunge-defender');
      el('battleClash').classList.remove('flash');
      el('battleArena').classList.remove('shake');

      // Snapshot who's about to die (before setArenaCounts overwrites
      // counts) so we know which tokens get the explosion treatment.
      const hits = [];
      for (const id of C.SHIP_ORDER) {
        const lost = round.attackerLosses[id] || 0;
        if (lost > 0 && arenaTokens.attacker[id]) hits.push({ tok: arenaTokens.attacker[id], lost });
      }
      if (b.defenderId == null) {
        const lost = round.defenderLosses.neutral || 0;
        if (lost > 0 && arenaTokens.defender.neutral) hits.push({ tok: arenaTokens.defender.neutral, lost });
      } else {
        for (const id of C.SHIP_ORDER) {
          const lost = round.defenderLosses[id] || 0;
          if (lost > 0 && arenaTokens.defender[id]) hits.push({ tok: arenaTokens.defender[id], lost });
        }
        const bonusTok = arenaTokens.defender.bonus;
        if (bonusTok) {
          const bonusLost = bonusTok.count - (round.defenderBonusRemaining || 0);
          if (bonusLost > 0.5) hits.push({ tok: bonusTok, lost: Math.round(bonusLost) });
        }
      }
      const newlyWiped = new Set(hits.filter(h => h.tok.count > 0 && h.tok.count - h.lost <= 0).map(h => h.tok));

      setArenaCounts(idx);

      for (const { tok, lost } of hits) {
        if (!newlyWiped.has(tok)) pulseHit(tok);
        spawnDamageFloat(tok.elem, lost);
      }
      for (const tok of newlyWiped) tok.elem.classList.add('exploding');

      pushAnimTimer(setTimeout(advanceBattleRound, 500));
    }, 380));
  }

  function appendBattleRoundLog(round, index) {
    const b = currentBattle;
    const atkLost = SC.Engine.fleetShipTotal(round.attackerLosses);
    const defLost = 'neutral' in round.defenderLosses ? round.defenderLosses.neutral : SC.Engine.fleetShipTotal(round.defenderLosses);
    const line = document.createElement('div');
    line.className = 'log-entry battle-round';
    line.innerHTML = `<div class="t">Round ${index + 1}</div>
      ${escapeHtml(b.attackerName)} strikes for ${Math.round(round.attackerPowerRolled)} —
      <span class="losses">${defLost > 0 ? `${defLost} lost` : 'no losses'}</span>.
      ${escapeHtml(b.defenderName)} returns ${Math.round(round.defenderPowerRolled)} —
      <span class="losses">${atkLost > 0 ? `${atkLost} lost` : 'no losses'}</span>.`;
    el('battleLog').appendChild(line);
    el('battleLog').scrollTop = el('battleLog').scrollHeight;
  }

  function showNextBattle() {
    if (battleQueue.length === 0) {
      if (state.status !== 'active') showEndModal();
      return;
    }
    clearAnimTimers();
    currentBattle = battleQueue.shift();
    battleRoundIndex = -1;
    el('battleLog').innerHTML = '';
    el('battleResult').classList.add('hidden');
    el('battleSkipBtn').hidden = false;
    el('battleContinueBtn').hidden = true;

    el('battlePlanetName').textContent = `${currentBattle.planetName} · Class ${currentBattle.className}`;
    el('battleAttackerName').textContent = currentBattle.attackerName;
    el('battleAttackerName').style.color = currentBattle.attackerColor;
    el('battleDefenderName').textContent = currentBattle.defenderName;
    el('battleDefenderName').style.color = currentBattle.defenderColor;

    buildArena();
    setArenaCounts(-1);
    el('battle-modal').classList.remove('hidden');
    pushAnimTimer(setTimeout(advanceBattleRound, 500));
  }

  function advanceBattleRound() {
    battleRoundIndex++;
    if (battleRoundIndex >= currentBattle.rounds.length) {
      finishBattleDisplay();
      return;
    }
    const round = currentBattle.rounds[battleRoundIndex];
    appendBattleRoundLog(round, battleRoundIndex);
    animateArenaRound(round, battleRoundIndex);
  }

  function skipBattle() {
    if (el('battleSkipBtn').hidden) return; // already finished (e.g. auto-advance beat the click)
    clearAnimTimers();
    resetArenaAnimClasses();
    while (battleRoundIndex < currentBattle.rounds.length - 1) {
      battleRoundIndex++;
      appendBattleRoundLog(currentBattle.rounds[battleRoundIndex], battleRoundIndex);
    }
    setArenaCounts(battleRoundIndex);
    finishBattleDisplay();
  }

  function finishBattleDisplay() {
    clearAnimTimers();
    const b = currentBattle;
    const won = b.attackerWins;
    const isHumanAttacker = b.attackerId === state.players.find(p => p.isHuman).id;
    const humanWon = isHumanAttacker ? won : !won;

    const resultEl = el('battleResult');
    resultEl.classList.remove('hidden', 'won', 'lost');
    resultEl.classList.add(humanWon ? 'won' : 'lost');
    if (isHumanAttacker) {
      resultEl.textContent = won ? `Victory! ${b.planetName} is yours.` : `Defeat — your fleet was destroyed.`;
    } else {
      resultEl.textContent = won ? `Defeat — ${b.planetName} has fallen.` : `Victory! You repelled the attack.`;
    }
    if (b.wasHome) resultEl.textContent += won ? ` ${b.defenderName} is eliminated!` : '';

    el('battleSkipBtn').hidden = true;
    el('battleContinueBtn').hidden = false;
  }

  function closeBattleModal() {
    clearAnimTimers();
    el('battle-modal').classList.add('hidden');
    if (battleQueue.length > 0) {
      showNextBattle();
    } else {
      toast(`Turn ${state.turn} begins.`);
      if (state.status !== 'active') showEndModal();
    }
  }

  function showEndModal() {
    const won = state.status === 'won';
    el('endTitle').textContent = won ? 'Victory!' : 'Defeat';
    el('endBody').textContent = won
      ? 'Every rival home world has fallen. The galaxy is yours to command.'
      : 'Your home world has been conquered. Your empire falls silent.';

    const human = state.players.find(p => p.isHuman);
    const s = state.stats[human.id];
    const owned = SC.Engine.ownedPlanets(state, human.id).length;
    const battles = s.battlesWon + s.battlesLost;
    const battleRate = battles > 0 ? Math.round((s.battlesWon / battles) * 100) : 0;

    el('endStats').innerHTML = `
      <div class="stat-box"><div class="v">${state.turn}</div><div class="l">Turns Survived</div></div>
      <div class="stat-box"><div class="v">${owned}/${state.planets.length}</div><div class="l">Planets Held</div></div>
      <div class="stat-box"><div class="v">${s.peakPlanets}</div><div class="l">Peak Planets</div></div>
      <div class="stat-box"><div class="v">${human.techLevel}</div><div class="l">Tech Level</div></div>
      <div class="stat-box"><div class="v">${s.planetsCaptured}</div><div class="l">Planets Captured</div></div>
      <div class="stat-box"><div class="v">${s.planetsLost}</div><div class="l">Planets Lost</div></div>
      <div class="stat-box"><div class="v">${s.shipsBuilt}</div><div class="l">Ships Built</div></div>
      <div class="stat-box"><div class="v">${battles}</div><div class="l">Battles Fought</div></div>
      <div class="stat-box"><div class="v">${battleRate}%</div><div class="l">Battle Win Rate</div></div>
    `;

    el('end-modal').classList.remove('hidden');
    recordHistory(state.status);
    clearSave();
  }

  // ---------------- Input: pan / zoom / tap / drag-to-send ----------------
  function initInput() {
    const canvas = el('mapCanvas');

    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 1) {
        const rect = canvas.getBoundingClientRect();
        const px = e.clientX - rect.left, py = e.clientY - rect.top;
        const planet = SC.Render.planetAtScreen(px, py, state);
        downInfo = { x: e.clientX, y: e.clientY, time: performance.now(), planet };
        const human = state.players.find(p => p.isHuman);
        if (planet && planet.owner === human.id && SC.Engine.fleetShipTotal(planet.stationed) > 0) {
          ui.drag = { active: false, fromId: planet.id, px, py };
        } else {
          panLast = { x: e.clientX, y: e.clientY };
        }
      } else if (pointers.size === 2) {
        ui.drag = null;
        const pts = Array.from(pointers.values());
        pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        pinchStartScaleRef = true;
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        const pts = Array.from(pointers.values());
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (pinchStartDist > 10) {
          const rect = canvas.getBoundingClientRect();
          const midX = (pts[0].x + pts[1].x) / 2 - rect.left;
          const midY = (pts[0].y + pts[1].y) / 2 - rect.top;
          SC.Render.zoomAt(midX, midY, d / pinchStartDist, state);
          pinchStartDist = d;
        }
        return;
      }

      if (ui.drag) {
        const rect = canvas.getBoundingClientRect();
        ui.drag.px = e.clientX - rect.left;
        ui.drag.py = e.clientY - rect.top;
        const dx = e.clientX - downInfo.x, dy = e.clientY - downInfo.y;
        if (Math.hypot(dx, dy) > 9) ui.drag.active = true;
      } else if (panLast) {
        const dx = e.clientX - panLast.x, dy = e.clientY - panLast.y;
        SC.Render.pan(dx, dy);
        SC.Render.clampCamera(state);
        panLast = { x: e.clientX, y: e.clientY };
      }
    });

    function endPointer(e) {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchStartDist = 0;
      if (pointers.size === 0) {
        if (ui.drag && ui.drag.active) {
          const target = SC.Render.planetAtScreen(ui.drag.px, ui.drag.py, state);
          const from = SC.Engine.planetById(state, ui.drag.fromId);
          if (target && target.id !== from.id) {
            openFleetModal({ fromId: from.id, toId: target.id });
            if (fleetDraft) {
              for (const id of C.SHIP_ORDER) fleetDraft.counts[id] = from.stationed[id] || 0;
              renderFleetModalBody();
            }
          }
        } else if (downInfo) {
          const dx = e.clientX - downInfo.x, dy = e.clientY - downInfo.y;
          if (Math.hypot(dx, dy) < 9) {
            if (downInfo.planet) openPlanetPanel(downInfo.planet);
            else hidePlanetPanel();
          }
        }
        ui.drag = null;
        panLast = null;
        downInfo = null;
      }
    }
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      SC.Render.zoomAt(e.clientX - rect.left, e.clientY - rect.top, e.deltaY < 0 ? 1.08 : 0.93, state);
    }, { passive: false });

    window.addEventListener('resize', () => {
      if (!state) return;
      const probe = el('vh-probe');
      const vw = probe ? probe.clientWidth : window.innerWidth;
      const vh = probe ? probe.clientHeight : window.innerHeight;
      const isPortrait = vh >= vw;
      SC.Render.resize();
      // A real orientation flip (portrait<->landscape, tablets only —
      // phones are locked to portrait) changes the frame's shape, not
      // just its size, so re-fit/re-center the camera rather than only
      // clamping its existing pan/zoom against the new bounds.
      if (lastFrameIsPortrait !== null && lastFrameIsPortrait !== isPortrait) {
        SC.Render.fitCamera(state);
      } else {
        SC.Render.clampCamera(state);
      }
      lastFrameIsPortrait = isPortrait;
    });
  }

  // ---------------- Static UI wiring ----------------
  function initChrome() {
    el('endTurnBtn').addEventListener('click', doEndTurn);

    el('planetCloseBtn').addEventListener('click', hidePlanetPanel);

    el('logBtn').addEventListener('click', () => { renderLog(); el('log-modal').classList.remove('hidden'); });
    el('logCloseBtn').addEventListener('click', () => el('log-modal').classList.add('hidden'));

    el('battleSkipBtn').addEventListener('click', skipBattle);
    el('battleContinueBtn').addEventListener('click', closeBattleModal);

    el('menuBtn').addEventListener('click', () => el('menu-modal').classList.remove('hidden'));
    el('resumeBtn').addEventListener('click', () => el('menu-modal').classList.add('hidden'));
    el('restartBtn').addEventListener('click', () => {
      el('menu-modal').classList.add('hidden');
      if (confirm('Abandon this campaign and return to the main menu?')) {
        recordHistory('abandoned');
        clearSave();
        state = null;
        showScreen('screen-start');
      }
    });

    el('statsBtn').addEventListener('click', () => { renderStats(); el('stats-modal').classList.remove('hidden'); });
    el('statsCloseBtn').addEventListener('click', () => el('stats-modal').classList.add('hidden'));
    el('statsClearBtn').addEventListener('click', () => {
      if (confirm('Clear all recorded campaign history? This can\'t be undone.')) {
        clearHistory();
        renderStats();
      }
    });

    el('fleetCancelBtn').addEventListener('click', closeFleetModal);
    el('fleetSendBtn').addEventListener('click', () => {
      const res = SC.Engine.sendFleet(state, fleetDraft.fromId, fleetDraft.toId, fleetDraft.counts, 'player');
      if (res.ok) {
        closeFleetModal();
        hidePlanetPanel();
        saveGame();
        toast('Fleet launched.');
      } else {
        toast(res.reason);
      }
    });

    el('endRestartBtn').addEventListener('click', () => {
      el('end-modal').classList.add('hidden');
      state = null;
      showScreen('screen-start');
    });
  }

  // ---------------- PWA: install prompt + service worker ----------------
  function initPWA() {
    let deferredPrompt = null;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      el('installBtn').hidden = false;
    });
    el('installBtn').addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      el('installBtn').hidden = true;
    });

    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      let pendingUpdate = null;
      const showUpdateBanner = (reg) => { pendingUpdate = reg; el('update-banner').classList.remove('hidden'); };

      el('updateNowBtn').addEventListener('click', () => {
        if (pendingUpdate && pendingUpdate.waiting) pendingUpdate.waiting.postMessage({ type: 'SKIP_WAITING' });
        el('update-banner').classList.add('hidden');
      });

      let reloadedForUpdate = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloadedForUpdate) return;
        reloadedForUpdate = true;
        window.location.reload();
      });

      window.addEventListener('load', () => {
        navigator.serviceWorker.register('sw.js').then((reg) => {
          if (reg.waiting) showUpdateBanner(reg);
          reg.addEventListener('updatefound', () => {
            const newWorker = reg.installing;
            if (!newWorker) return;
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(reg);
            });
          });
        }).catch(() => { /* offline support best-effort */ });
      });
    }

    if (screen.orientation && screen.orientation.lock) {
      // Only phones get locked to portrait — tablets are allowed to
      // rotate freely between the portrait/landscape frames fitStage()
      // picks for them.
      const tryLock = () => {
        const probe = el('vh-probe');
        const vw = probe ? probe.clientWidth : window.innerWidth;
        const vh = probe ? probe.clientHeight : window.innerHeight;
        if (!isTabletClass(vw, vh)) screen.orientation.lock('portrait').catch(() => {});
      };
      document.addEventListener('click', tryLock, { once: true });
    }
  }

  // ---------------- Boot ----------------
  document.addEventListener('DOMContentLoaded', () => {
    fitStage();
    window.addEventListener('resize', fitStage);
    window.addEventListener('orientationchange', fitStage);
    initSetupForm();
    initChrome();
    initInput();
    initPWA();
  });
})();

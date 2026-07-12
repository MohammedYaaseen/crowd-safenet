/* dashboard.js — SafeNet Police Command Center */
(function () {
  'use strict';

  // ── Auth Guard ──────────────────────────────────────────────────────────────
  const token = localStorage.getItem('safenet_token');
  const user  = JSON.parse(localStorage.getItem('safenet_user') || 'null');
  if (!token || !user || user.role !== 'admin') {
    window.location.replace('/');
    return;
  }

  // ── State ───────────────────────────────────────────────────────────────────
  const state = {
    incidents:        {},   // { [incidentId]: incidentData }
    selectedIncident: null,
    victimMarkers:    {},   // { [incidentId]: L.Marker }
    volunteerMarkers: {},   // { [volunteerId]: L.Marker }
    radiusCircles:    {},   // { [incidentId]: L.Circle }
    audioQueue:       [],
    audioPlaying:     false,
    soundEnabled:     true,
    pendingVollunteers: [],
    currentVetId:     null,
  };

  // ── API Helper ──────────────────────────────────────────────────────────────
  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { logout(); return null; }
    return res.json();
  }

  // ── UI Helpers ──────────────────────────────────────────────────────────────
  function toast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = msg;
    document.getElementById('toastContainer').appendChild(el);
    setTimeout(() => el.remove(), 4000);
  }

  function formatTime(iso) {
    return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function formatCoords(lat, lng) {
    return `${parseFloat(lat).toFixed(5)}, ${parseFloat(lng).toFixed(5)}`;
  }

  function logout() {
    localStorage.clear();
    window.location.replace('/');
  }

  // ── Alert Sound ─────────────────────────────────────────────────────────────
  function playAlertSound() {
    if (!state.soundEnabled) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [0, 200, 400].forEach(delay => {
        const osc  = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.frequency.value = 880;
        osc.type = 'sine';
        gain.gain.setValueAtTime(0.4, ctx.currentTime + delay / 1000);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay / 1000 + 0.3);
        osc.start(ctx.currentTime + delay / 1000);
        osc.stop(ctx.currentTime + delay / 1000 + 0.35);
      });
    } catch (_) { /* AudioContext not available */ }
  }

  // ── Map Initialization ──────────────────────────────────────────────────────
  const map = L.map('map', {
    center: [20.5937, 78.9629], // India center
    zoom: 5,
    zoomControl: true,
    attributionControl: false,
  });

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© OpenStreetMap',
  }).addTo(map);

  function createVictimIcon() {
    return L.divIcon({
      className: '',
      html: '<div class="victim-marker"></div>',
      iconSize: [32, 32], iconAnchor: [16, 16],
    });
  }

  function createVolunteerIcon() {
    return L.divIcon({
      className: '',
      html: '<div class="volunteer-marker"></div>',
      iconSize: [28, 28], iconAnchor: [14, 14],
    });
  }

  function addOrUpdateVictimMarker(incidentId, lat, lng) {
    if (state.victimMarkers[incidentId]) {
      state.victimMarkers[incidentId].setLatLng([lat, lng]);
    } else {
      const marker = L.marker([lat, lng], { icon: createVictimIcon() })
        .addTo(map)
        .bindPopup(`<strong>⚠ VICTIM</strong><br>${formatCoords(lat, lng)}`);
      state.victimMarkers[incidentId] = marker;

      // Draw 2 km radius circle
      state.radiusCircles[incidentId] = L.circle([lat, lng], {
        radius: 2000, color: '#e11d48', fillColor: '#e11d48',
        fillOpacity: 0.05, weight: 1.5, dashArray: '6 4',
      }).addTo(map);
    }
  }

  function addOrUpdateVolunteerMarker(volunteerId, lat, lng, name) {
    if (state.volunteerMarkers[volunteerId]) {
      state.volunteerMarkers[volunteerId].setLatLng([lat, lng]);
    } else {
      state.volunteerMarkers[volunteerId] = L.marker([lat, lng], { icon: createVolunteerIcon() })
        .addTo(map)
        .bindPopup(`<strong>🔵 ${name || 'Volunteer'}</strong><br>${formatCoords(lat, lng)}`);
    }
  }

  function focusIncident(incidentId) {
    const inc = state.incidents[incidentId];
    if (!inc) return;
    state.selectedIncident = incidentId;

    map.flyTo([inc.lat, inc.lng], 15, { animate: true, duration: 1.2 });

    // Update overlay
    document.getElementById('overlayVictim').textContent  = inc.victimName || 'Unknown';
    document.getElementById('overlayTime').textContent    = formatTime(inc.timestamp);
    document.getElementById('overlayVolCount').textContent = `${inc.volCount || 0} notified`;
    document.getElementById('overlayCoords').textContent  = formatCoords(inc.lat, inc.lng);
    document.getElementById('mapOverlay').style.display   = 'block';
    document.getElementById('btnResolve').dataset.incidentId = incidentId;

    // Highlight card
    document.querySelectorAll('.incident-card').forEach(c => c.classList.remove('selected'));
    const card = document.querySelector(`[data-incident-id="${incidentId}"]`);
    if (card) card.classList.add('selected');
  }

  // ── Incident Feed ───────────────────────────────────────────────────────────
  function renderIncidentCard(inc) {
    const feed = document.getElementById('incidentFeed');
    const emptyState = feed.querySelector('.empty-state');
    if (emptyState) emptyState.remove();

    let card = feed.querySelector(`[data-incident-id="${inc.incidentId}"]`);
    if (!card) {
      card = document.createElement('div');
      card.className = 'incident-card';
      card.dataset.incidentId = inc.incidentId;
      feed.prepend(card);
    }

    card.innerHTML = `
      <div class="incident-card-header">
        <span class="incident-id">${inc.incidentId.slice(0, 8)}…</span>
        <span class="incident-time">${formatTime(inc.timestamp)}</span>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between">
        <span class="incident-victim">${inc.victimName || 'Unknown Victim'}</span>
        <span class="incident-status status-active">● LIVE</span>
      </div>
      <div class="incident-coords">${formatCoords(inc.lat, inc.lng)}</div>
      <div class="incident-vol-count">👥 ${inc.volCount || 0} volunteers notified</div>
    `;
    card.addEventListener('click', () => focusIncident(inc.incidentId));

    // Update badge count
    document.getElementById('incidentCount').textContent =
      feed.querySelectorAll('.incident-card').length;
  }

  // ── Stats Refresh ───────────────────────────────────────────────────────────
  async function refreshStats() {
    const data = await api('GET', '/api/admin/stats');
    if (!data) return;
    document.getElementById('statActive').textContent    = data.totalIncidents - data.resolvedIncidents;
    document.getElementById('statVolunteers').textContent = data.activeVolunteers;
    document.getElementById('statResolved').textContent  = data.resolvedIncidents;
  }

  // ── Volunteer Vetting ───────────────────────────────────────────────────────
  async function refreshVetting() {
    const data = await api('GET', '/api/admin/volunteers/pending');
    if (!data) return;
    state.pendingVolunteers = data;

    const list = document.getElementById('vettingList');
    list.innerHTML = '';
    if (!data.length) {
      list.innerHTML = '<div class="empty-state small"><p>No pending approvals</p></div>';
      return;
    }
    data.forEach(vol => {
      const card = document.createElement('div');
      card.className = 'vetting-card';
      card.innerHTML = `
        <div class="vetting-avatar">${vol.name.charAt(0).toUpperCase()}</div>
        <div class="vetting-info">
          <div class="vetting-name">${vol.name}</div>
          <div class="vetting-email">${vol.email}</div>
        </div>
        <div class="vetting-actions">
          <button class="btn-vet-view" data-vol-id="${vol.id}">Review ID</button>
        </div>
      `;
      card.querySelector('.btn-vet-view').addEventListener('click', () => openVetModal(vol));
      list.appendChild(card);
    });
  }

  function openVetModal(vol) {
    state.currentVetId = vol.id;
    document.getElementById('vetName').textContent  = vol.name;
    document.getElementById('vetEmail').textContent = vol.email;
    document.getElementById('vetPhone').textContent = vol.phone;
    document.getElementById('vetDate').textContent  = `Registered: ${new Date(vol.created_at).toLocaleDateString()}`;
    document.getElementById('vetAvatar').textContent = vol.name.charAt(0).toUpperCase();

    const imgUrl = vol.id_card_url ? `/${vol.id_card_url}` : '';
    document.getElementById('vetIdImage').src   = imgUrl;
    document.getElementById('vetIdLink').href   = imgUrl;
    document.getElementById('vetModal').classList.remove('hidden');
  }

  document.getElementById('vetModalClose').addEventListener('click', () =>
    document.getElementById('vetModal').classList.add('hidden'));

  document.getElementById('btnApprove').addEventListener('click', async () => {
    if (!state.currentVetId) return;
    const res = await api('POST', `/api/admin/volunteers/${state.currentVetId}/approve`);
    if (res) {
      toast('Volunteer approved ✓', 'success');
      document.getElementById('vetModal').classList.add('hidden');
      refreshVetting();
      refreshStats();
    }
  });

  document.getElementById('btnReject').addEventListener('click', async () => {
    if (!state.currentVetId) return;
    const res = await api('POST', `/api/admin/volunteers/${state.currentVetId}/reject`);
    if (res) {
      toast('Volunteer rejected', 'error');
      document.getElementById('vetModal').classList.add('hidden');
      refreshVetting();
    }
  });

  // ── Resolve Incident ────────────────────────────────────────────────────────
  document.getElementById('btnResolve').addEventListener('click', async (e) => {
    const incidentId = e.target.dataset.incidentId;
    if (!incidentId) return;
    const res = await api('POST', `/api/incident/${incidentId}/resolve`);
    if (res && !res.error) {
      toast('Incident marked as resolved', 'success');
      document.getElementById('mapOverlay').style.display = 'none';

      // Remove markers
      if (state.victimMarkers[incidentId]) {
        map.removeLayer(state.victimMarkers[incidentId]);
        delete state.victimMarkers[incidentId];
      }
      if (state.radiusCircles[incidentId]) {
        map.removeLayer(state.radiusCircles[incidentId]);
        delete state.radiusCircles[incidentId];
      }

      // Update card
      const card = document.querySelector(`[data-incident-id="${incidentId}"]`);
      if (card) {
        card.querySelector('.incident-status').textContent = '✓ RESOLVED';
        card.querySelector('.incident-status').className = 'incident-status status-resolved';
      }
      refreshStats();
    }
  });

  document.getElementById('overlayClose').addEventListener('click', () =>
    document.getElementById('mapOverlay').style.display = 'none');

  // ── Audio ────────────────────────────────────────────────────────────────────
  async function processAudioChunk(data) {
    const audioSection = document.getElementById('audioSection');
    audioSection.style.display = 'block';
    document.getElementById('audioIncidentId').textContent = `INC: ${data.incidentId.slice(0, 8)}…`;
    document.getElementById('audioChunkCount').textContent =
      `${(state.audioQueue.length + 1)} chunks received`;

    // If chunk has a URL (from HTTP upload route), set audio player src
    if (data.url) {
      const audioEl = document.getElementById('audioPlayer');
      audioEl.style.display = 'block';
      audioEl.src = data.url;
    }

    // If raw buffer, decode via Web Audio API
    if (data.buffer) {
      state.audioQueue.push(data.buffer);
      if (!state.audioPlaying) playNextAudioChunk();
    }
  }

  async function playNextAudioChunk() {
    if (!state.audioQueue.length) { state.audioPlaying = false; return; }
    state.audioPlaying = true;
    const buffer = state.audioQueue.shift();
    try {
      const ctx    = new (window.AudioContext || window.webkitAudioContext)();
      const decoded = await ctx.decodeAudioData(buffer);
      const source  = ctx.createBufferSource();
      source.buffer = decoded;
      source.connect(ctx.destination);
      source.onended = playNextAudioChunk;
      source.start(0);
    } catch { playNextAudioChunk(); }
  }

  // ── Socket.io ───────────────────────────────────────────────────────────────
  const socket = io({ auth: { token } });

  socket.on('connect', () => {
    document.getElementById('socketStatus').className = 'status-dot status-connected';
    document.getElementById('socketStatusText').textContent = 'Live';
    toast('Connected to SafeNet server', 'success');
    refreshStats();
    refreshVetting();
  });

  socket.on('disconnect', () => {
    document.getElementById('socketStatus').className = 'status-dot status-disconnected';
    document.getElementById('socketStatusText').textContent = 'Disconnected';
  });

  socket.on('connect_error', (err) => {
    document.getElementById('socketStatus').className = 'status-dot status-error';
    document.getElementById('socketStatusText').textContent = 'Error';
    console.error('[Socket]', err.message);
  });

  // New emergency incident from victim
  socket.on('dashboard:new_incident', (data) => {
    console.log('[Dashboard] New incident:', data);
    playAlertSound();

    const incidentId = data.incidentId || data.incident?.id;
    const lat        = data.lat || data.incident?.trigger_lat;
    const lng        = data.lng || data.incident?.trigger_lng;
    const volCount   = data.nearbyVolunteers?.length || 0;
    const victimName = data.incident?.victim_name || '—';

    state.incidents[incidentId] = { incidentId, lat, lng, timestamp: data.timestamp || new Date().toISOString(), victimName, volCount };

    addOrUpdateVictimMarker(incidentId, lat, lng);
    renderIncidentCard(state.incidents[incidentId]);
    focusIncident(incidentId);
    refreshStats();

    toast(`🚨 New emergency at ${formatCoords(lat, lng)}`, 'error');
  });

  // Victim location streaming
  socket.on('alert:location_update', (data) => {
    const { incidentId, lat, lng } = data;
    if (state.incidents[incidentId]) {
      state.incidents[incidentId].lat = lat;
      state.incidents[incidentId].lng = lng;
    }
    addOrUpdateVictimMarker(incidentId, lat, lng);
    if (state.selectedIncident === incidentId) {
      document.getElementById('overlayCoords').textContent = formatCoords(lat, lng);
    }
  });

  // Volunteer moving to victim
  socket.on('alert:volunteer_moving', (data) => {
    const { volunteerId, lat, lng } = data;
    addOrUpdateVolunteerMarker(volunteerId, lat, lng);
  });

  // Volunteer accepted
  socket.on('volunteer:accepted', (data) => {
    const inc = state.incidents[data.incidentId];
    if (inc) { inc.volCount = (inc.volCount || 0) + 1; }
    toast(`Volunteer accepted incident ${data.incidentId.slice(0, 8)}`, 'info');
    refreshStats();
  });

  // Alert resolved
  socket.on('alert:resolved', (data) => {
    const { incidentId } = data;
    const card = document.querySelector(`[data-incident-id="${incidentId}"]`);
    if (card) {
      card.querySelector('.incident-status').textContent = '✓ RESOLVED';
      card.querySelector('.incident-status').className = 'incident-status status-resolved';
    }
    toast(`Incident ${incidentId.slice(0, 8)} resolved`, 'success');
    refreshStats();
  });

  // Audio chunk received
  socket.on('audio:new_chunk', processAudioChunk);

  // ── Nav Actions ─────────────────────────────────────────────────────────────
  document.getElementById('navUserName').textContent = user.name;
  document.querySelector('.avatar').textContent = user.name.charAt(0).toUpperCase();
  document.getElementById('btnLogout').addEventListener('click', logout);
  document.getElementById('btnToggleSound').addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    toast(state.soundEnabled ? 'Alert sound ON' : 'Alert sound OFF');
  });
  document.getElementById('btnRefreshVetting').addEventListener('click', refreshVetting);

  // ── Init ────────────────────────────────────────────────────────────────────
  refreshStats();
  setInterval(refreshStats, 30000);
  setInterval(refreshVetting, 60000);

})();

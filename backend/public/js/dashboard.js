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
    routeLines:       {},   // { [`${incidentId}:${volunteerId}`]: L.Polyline }
    responderCoords:  {},   // { [`${incidentId}:${volunteerId}`]: { incidentId, volunteerId, lat, lng } }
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

  function radiusColor(radiusMeters) {
    if (radiusMeters >= 10000) return '#a855f7'; // 10 km expanded
    if (radiusMeters >= 5000)  return '#f59e0b'; // 5 km expanded
    return '#e11d48';                            // 2 km default
  }

  function addOrUpdateVictimMarker(incidentId, lat, lng, radiusMeters) {
    const effectiveRadius = radiusMeters || state.incidents[incidentId]?.searchRadiusMeters || 2000;
    const color = radiusColor(effectiveRadius);

    if (state.victimMarkers[incidentId]) {
      state.victimMarkers[incidentId].setLatLng([lat, lng]);
    } else {
      const marker = L.marker([lat, lng], { icon: createVictimIcon() })
        .addTo(map)
        .bindPopup(`<strong>⚠ VICTIM</strong><br>${formatCoords(lat, lng)}`);
      state.victimMarkers[incidentId] = marker;
    }

    if (state.radiusCircles[incidentId]) {
      state.radiusCircles[incidentId].setLatLng([lat, lng]);
      state.radiusCircles[incidentId].setRadius(effectiveRadius);
      state.radiusCircles[incidentId].setStyle({ color, fillColor: color });
    } else {
      state.radiusCircles[incidentId] = L.circle([lat, lng], {
        radius: effectiveRadius, color, fillColor: color,
        fillOpacity: 0.05, weight: 1.5, dashArray: '6 4',
      }).addTo(map);
    }
  }

  function formatDistance(meters) {
    return meters >= 1000
      ? `${(meters / 1000).toFixed(2)} km`
      : `${Math.round(meters)} m`;
  }

  function updateRoutePolyline(incidentId, volunteerId, volLat, volLng) {
    const inc = state.incidents[incidentId];
    if (!inc || isNaN(inc.lat) || isNaN(inc.lng)) return;

    const key = `${incidentId}:${volunteerId}`;
    state.responderCoords[key] = { incidentId, volunteerId, lat: volLat, lng: volLng };

    const points = [[volLat, volLng], [inc.lat, inc.lng]];
    const distMeters = L.latLng(volLat, volLng).distanceTo(L.latLng(inc.lat, inc.lng));
    const label = `🔵 Responder · ${formatDistance(distMeters)} away`;

    if (state.routeLines[key]) {
      state.routeLines[key].setLatLngs(points);
      state.routeLines[key].setTooltipContent(label);
    } else {
      state.routeLines[key] = L.polyline(points, {
        color: '#38bdf8',
        weight: 3,
        opacity: 0.9,
        dashArray: '8 6',
      })
        .bindTooltip(label, { permanent: true, direction: 'center', className: 'route-tooltip' })
        .addTo(map);
    }
  }

  function clearIncidentRouteLines(incidentId) {
    Object.keys(state.routeLines).forEach(key => {
      if (key.startsWith(`${incidentId}:`)) {
        map.removeLayer(state.routeLines[key]);
        delete state.routeLines[key];
        delete state.responderCoords[key];
      }
    });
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

    const btnReviewVideo = document.getElementById('btnReviewVideo');
    if (btnReviewVideo) {
      if (inc.status === 'PENDING_VERIFICATION' && inc.resolutionVideoUrl) {
        btnReviewVideo.style.display = 'block';
        btnReviewVideo.onclick = () => openVerifyResolutionModal(incidentId);
      } else {
        btnReviewVideo.style.display = 'none';
        btnReviewVideo.onclick = null;
      }
    }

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

    const isPendingVerify = inc.status === 'PENDING_VERIFICATION';
    const statusBadge = isPendingVerify
      ? `<span class="incident-status" style="color:#fbbf24; font-weight:700;">⏳ VERIFY VIDEO</span>`
      : `<span class="incident-status status-active">● LIVE</span>`;

    const radiusKm = Math.round((inc.searchRadiusMeters || 2000) / 1000);
    card.innerHTML = `
      <div class="incident-card-header">
        <span class="incident-id">${inc.incidentId.slice(0, 8)}…</span>
        <span class="incident-time">${formatTime(inc.timestamp)}</span>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between">
        <span class="incident-victim">${inc.victimName || 'Unknown Victim'}</span>
        ${statusBadge}
      </div>
      <div class="incident-coords">${formatCoords(inc.lat, inc.lng)}</div>
      <div class="incident-vol-count">👥 ${inc.volCount || 0} notified · ${radiusKm} km radius</div>
      ${isPendingVerify ? `<div style="margin-top:6px; font-size:11px; color:#fbbf24; font-weight:600;">🎥 Click to review safety video</div>` : ''}
    `;
    card.onclick = () => {
      focusIncident(inc.incidentId);
      if (inc.status === 'PENDING_VERIFICATION' && inc.resolutionVideoUrl) {
        openVerifyResolutionModal(inc.incidentId);
      }
    };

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

    const imgUrl = vol.id_card_url
      ? (/^https?:\/\//i.test(vol.id_card_url) ? vol.id_card_url : `/${vol.id_card_url.replace(/^\/+/, '')}`)
      : '';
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
      fetchResolvedIncidents();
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
      clearIncidentRouteLines(incidentId);

      // Update card
      const card = document.querySelector(`[data-incident-id="${incidentId}"]`);
      if (card) {
        card.querySelector('.incident-status').textContent = '✓ RESOLVED';
        card.querySelector('.incident-status').className = 'incident-status status-resolved';
      }
      refreshStats();
      fetchResolvedIncidents();
    }
  });

  document.getElementById('overlayClose').addEventListener('click', () =>
    document.getElementById('mapOverlay').style.display = 'none');

  // ── Safety Video Verification Modal ────────────────────────────────────────
  function openVerifyResolutionModal(incidentId) {
    const inc = state.incidents[incidentId];
    if (!inc || !inc.resolutionVideoUrl) return;
    state.currentVerifyId = incidentId;
    document.getElementById('verifyVictimName').textContent = inc.victimName || 'Unknown Victim';
    document.getElementById('verifyVictimPhone').textContent = inc.victimPhone || 'No phone on file';
    document.getElementById('verifyRequestedAt').textContent = inc.resolutionRequestedAt
      ? `Video submitted: ${new Date(inc.resolutionRequestedAt).toLocaleString()}`
      : 'Awaiting verification';
    const videoEl = document.getElementById('verifyVideoPlayer');
    videoEl.src = inc.resolutionVideoUrl;
    videoEl.load();
    document.getElementById('verifyResolutionModal').classList.remove('hidden');
  }

  function closeVerifyResolutionModal() {
    const videoEl = document.getElementById('verifyVideoPlayer');
    if (videoEl) { videoEl.pause(); videoEl.removeAttribute('src'); videoEl.load(); }
    document.getElementById('verifyResolutionModal').classList.add('hidden');
    state.currentVerifyId = null;
  }

  const verifyModalClose = document.getElementById('verifyModalClose');
  if (verifyModalClose) verifyModalClose.addEventListener('click', closeVerifyResolutionModal);

  const btnApproveResolution = document.getElementById('btnApproveResolution');
  if (btnApproveResolution) btnApproveResolution.addEventListener('click', async () => {
    const incidentId = state.currentVerifyId;
    if (!incidentId) return;
    const res = await api('POST', `/api/incident/${incidentId}/resolve`);
    if (res && !res.error) {
      toast('Safety verified — incident resolved ✓', 'success');
      closeVerifyResolutionModal();
      refreshStats();
      fetchResolvedIncidents();
    }
  });

  const btnRejectResolution = document.getElementById('btnRejectResolution');
  if (btnRejectResolution) btnRejectResolution.addEventListener('click', async () => {
    const incidentId = state.currentVerifyId;
    if (!incidentId) return;
    const res = await api('POST', `/api/incident/${incidentId}/reject-resolve`);
    if (res && !res.error) {
      toast('⚠ Verification rejected — SOS kept ACTIVE!', 'error');
      if (state.incidents[incidentId]) {
        state.incidents[incidentId].status = 'ACTIVE';
        renderIncidentCard(state.incidents[incidentId]);
        focusIncident(incidentId);
      }
      closeVerifyResolutionModal();
    }
  });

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

    const incidentId         = data.incidentId || data.incident?.id;
    const lat                = parseFloat(data.lat ?? data.incident?.trigger_lat);
    const lng                = parseFloat(data.lng ?? data.incident?.trigger_lng);
    const volCount           = data.nearbyVolunteers?.length ?? state.incidents[incidentId]?.volCount ?? 0;
    const searchRadiusMeters = data.searchRadiusMeters || data.incident?.search_radius_meters || 2000;
    const victimName         = data.incident?.victim_name || state.incidents[incidentId]?.victimName || 'Unknown Victim';
    const victimPhone        = data.incident?.victim_phone || state.incidents[incidentId]?.victimPhone || null;
    const timestamp          = data.timestamp || data.incident?.created_at || new Date().toISOString();

    state.incidents[incidentId] = {
      incidentId, lat, lng, status: 'ACTIVE', timestamp,
      victimName, victimPhone, volCount, searchRadiusMeters,
    };

    addOrUpdateVictimMarker(incidentId, lat, lng, searchRadiusMeters);
    renderIncidentCard(state.incidents[incidentId]);
    focusIncident(incidentId);
    refreshStats();

    const radiusLabel = `${Math.round(searchRadiusMeters / 1000)} km`;
    toast(`🚨 New emergency at ${formatCoords(lat, lng)} (${radiusLabel} radius, ${volCount} notified)`, 'error');
  });

  // Victim location streaming
  socket.on('alert:location_update', (data) => {
    const { incidentId, lat, lng } = data;
    if (state.incidents[incidentId]) {
      state.incidents[incidentId].lat = lat;
      state.incidents[incidentId].lng = lng;
    }
    addOrUpdateVictimMarker(incidentId, lat, lng);
    // Keep any live responder route polylines attached to the moving victim
    Object.values(state.responderCoords).forEach(r => {
      if (r.incidentId === incidentId) {
        updateRoutePolyline(incidentId, r.volunteerId, r.lat, r.lng);
      }
    });
    if (state.selectedIncident === incidentId) {
      document.getElementById('overlayCoords').textContent = formatCoords(lat, lng);
    }
  });

  // Volunteer moving to victim
  socket.on('alert:volunteer_moving', (data) => {
    const { incidentId, volunteerId, lat, lng } = data;
    addOrUpdateVolunteerMarker(volunteerId, lat, lng);
    if (incidentId) {
      updateRoutePolyline(incidentId, volunteerId, lat, lng);
    }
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
    if (state.victimMarkers[incidentId]) {
      map.removeLayer(state.victimMarkers[incidentId]);
      delete state.victimMarkers[incidentId];
    }
    if (state.radiusCircles[incidentId]) {
      map.removeLayer(state.radiusCircles[incidentId]);
      delete state.radiusCircles[incidentId];
    }
    clearIncidentRouteLines(incidentId);
    const card = document.querySelector(`[data-incident-id="${incidentId}"]`);
    if (card) {
      card.querySelector('.incident-status').textContent = '✓ RESOLVED';
      card.querySelector('.incident-status').className = 'incident-status status-resolved';
    }
    if (state.selectedIncident === incidentId) {
      document.getElementById('mapOverlay').style.display = 'none';
      state.selectedIncident = null;
    }
    toast(`Incident ${incidentId.slice(0, 8)} resolved`, 'success');
    refreshStats();
    fetchResolvedIncidents();
  });

  // Audio chunk received
  socket.on('audio:new_chunk', processAudioChunk);

  // Victim submitted safety confirmation video to request resolving SOS
  socket.on('dashboard:resolution_requested', (data) => {
    playAlertSound();
    const incidentId = data.incidentId || data.incident?.id;
    const inc = state.incidents[incidentId] || {
      incidentId,
      lat: parseFloat(data.incident?.trigger_lat || 0),
      lng: parseFloat(data.incident?.trigger_lng || 0),
      timestamp: data.requestedAt || new Date().toISOString(),
      volCount: 0,
    };
    inc.status = 'PENDING_VERIFICATION';
    inc.resolutionVideoUrl = data.videoUrl || data.incident?.resolution_video_url;
    inc.resolutionRequestedAt = data.requestedAt || data.incident?.resolution_requested_at;
    inc.victimName = data.incident?.victim_name || inc.victimName || 'Unknown Victim';
    inc.victimPhone = data.incident?.victim_phone || inc.victimPhone || null;
    state.incidents[incidentId] = inc;

    addOrUpdateVictimMarker(incidentId, inc.lat, inc.lng);
    renderIncidentCard(inc);
    focusIncident(incidentId);
    toast(`🎥 Safety video received for ${inc.victimName} — verify before resolving!`, 'info');
  });

  socket.on('dashboard:resolution_rejected', (data) => {
    const { incidentId } = data;
    if (state.incidents[incidentId]) {
      state.incidents[incidentId].status = 'ACTIVE';
      renderIncidentCard(state.incidents[incidentId]);
    }
  });

  // ── Nav Actions ─────────────────────────────────────────────────────────────
  document.getElementById('navUserName').textContent = user.name;
  document.querySelector('.avatar').textContent = user.name.charAt(0).toUpperCase();
  document.getElementById('btnLogout').addEventListener('click', logout);
  document.getElementById('btnToggleSound').addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    toast(state.soundEnabled ? 'Alert sound ON' : 'Alert sound OFF');
  });
  document.getElementById('btnRefreshVetting').addEventListener('click', refreshVetting);

  // ── Phase 3: Volunteer DB & Asset Tracking ─────────────────────────────────
  const activeVolLayerGroup = L.layerGroup().addTo(map);
  const globalVolMarkers = {}; // { volId: L.Marker }

  async function fetchVolunteersAndPlot() {
    const data = await api('GET', '/api/admin/volunteers/all');
    if (!data) return;

    // 1. Populate DB Table
    const tbody = document.getElementById('volDbTableBody');
    if (tbody) {
      tbody.innerHTML = '';
      data.forEach(v => {
        const tr = document.createElement('tr');
        tr.style.borderBottom = '1px solid #334155';
        const isOnline = v.is_active ? '<span style="color:#22c55e">● Online</span>' : '<span style="color:#64748b">Offline</span>';
        tr.innerHTML = `
          <td style="padding: 12px 16px; color: #f1f5f9;">${v.name}</td>
          <td style="padding: 12px 16px; color: #cbd5e1;">${v.phone}<br><small style="color:#64748b">${v.email}</small></td>
          <td style="padding: 12px 16px;">
            <span style="background: ${v.status === 'APPROVED' ? '#065f46' : '#9a3412'}; color: white; padding: 2px 6px; border-radius: 4px; font-size: 11px;">
              ${v.status}
            </span>
          </td>
          <td style="padding: 12px 16px;">${isOnline}</td>
        `;
        tbody.appendChild(tr);
      });
    }

    // 2. Plot Active Volunteers on Map
    data.forEach(v => {
      if (v.is_active && v.loc_wkt) {
        // Parse POINT(lng lat)
        const match = v.loc_wkt.match(/POINT\(([^ ]+) ([^)]+)\)/);
        if (match) {
          const lng = parseFloat(match[1]);
          const lat = parseFloat(match[2]);
          if (!globalVolMarkers[v.id]) {
            globalVolMarkers[v.id] = L.marker([lat, lng], { icon: createVolunteerIcon() })
              .bindPopup(`<strong>🔵 ${v.name}</strong><br>${v.phone}`);
            activeVolLayerGroup.addLayer(globalVolMarkers[v.id]);
          } else {
            globalVolMarkers[v.id].setLatLng([lat, lng]);
          }
        }
      } else {
        if (globalVolMarkers[v.id]) {
          activeVolLayerGroup.removeLayer(globalVolMarkers[v.id]);
          delete globalVolMarkers[v.id];
        }
      }
    });
  }

  const volCard = document.getElementById('statCardVolunteers');
  if (volCard) volCard.addEventListener('click', () => {
    fetchVolunteersAndPlot();
    document.getElementById('volDbModal').classList.remove('hidden');
  });

  const volDbClose = document.getElementById('volDbModalClose');
  if (volDbClose) volDbClose.addEventListener('click', () => {
    document.getElementById('volDbModal').classList.add('hidden');
  });

  const toggleVol = document.getElementById('toggleVolunteers');
  if (toggleVol) toggleVol.addEventListener('change', (e) => {
    if (e.target.checked) map.addLayer(activeVolLayerGroup);
    else map.removeLayer(activeVolLayerGroup);
  });

  // ── Load Active Incidents on Startup/Refresh ────────────────────────────────
  async function fetchActiveIncidents() {
    const data = await api('GET', '/api/admin/incidents?status=ACTIVE,PENDING_VERIFICATION');
    if (!data || !data.length) return;
    data.forEach(inc => {
      const incidentId = inc.id;
      const lat = parseFloat(inc.trigger_lat);
      const lng = parseFloat(inc.trigger_lng);
      state.incidents[incidentId] = {
        incidentId,
        lat,
        lng,
        status: inc.status,
        timestamp: inc.created_at,
        victimName: inc.victim_name || 'Unknown Victim',
        victimPhone: inc.victim_phone || null,
        volCount: parseInt(inc.volunteer_count || 0, 10),
        searchRadiusMeters: parseInt(inc.search_radius_meters || 2000, 10),
        resolutionVideoUrl: inc.resolution_video_url || null,
        resolutionRequestedAt: inc.resolution_requested_at || null,
      };
      addOrUpdateVictimMarker(incidentId, lat, lng, state.incidents[incidentId].searchRadiusMeters);
      renderIncidentCard(state.incidents[incidentId]);
    });
  }

  // ── Phase 3: Resolved History ───────────────────────────────────────────────
  async function fetchResolvedIncidents() {
    const data = await api('GET', '/api/admin/incidents?status=RESOLVED');
    if (!data) return;

    const feed = document.getElementById('resolvedFeed');
    const countBadge = document.getElementById('resolvedCount');
    if (countBadge) countBadge.textContent = data.length;
    
    if (feed) {
      feed.innerHTML = '';
      if (!data.length) {
        feed.innerHTML = '<div class="empty-state small">No history</div>';
        return;
      }
      data.forEach(inc => {
        const card = document.createElement('div');
        card.className = 'incident-card';
        card.style.opacity = '0.8';
        card.innerHTML = `
          <div class="incident-card-header">
            <span class="incident-id">${inc.id.slice(0, 8)}…</span>
            <span class="incident-time">${new Date(inc.created_at).toLocaleDateString()}</span>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between">
            <span class="incident-victim">${inc.victim_name || 'Unknown'}</span>
            <span class="incident-status status-resolved">✓ RESOLVED</span>
          </div>
          <div class="incident-coords">Volunteers Involved: ${inc.volunteer_count || 0}</div>
        `;
        card.addEventListener('click', () => openIncidentReport(inc.id));
        feed.appendChild(card);
      });
    }
  }

  // ── Phase 3: Incident Report & Audio Playback ───────────────────────────────
  let currentEvidenceQueue = [];
  let currentEvidenceIndex = 0;
  const audioPlayer = document.getElementById('evidenceAudioPlayer');

  async function openIncidentReport(incidentId) {
    document.getElementById('incidentReportModal').classList.remove('hidden');
    document.getElementById('reportTitle').textContent = `Incident ${incidentId.slice(0,8)} Report`;
    document.getElementById('reportVolunteersList').innerHTML = '<p style="color:#94a3b8">Loading...</p>';
    
    // Fetch deep details (Who saved whom)
    const incData = await api('GET', `/api/incident/${incidentId}`);
    if (incData && incData.incident) {
      const inc = incData.incident;
      document.getElementById('reportVictimName').textContent = inc.victim_name || 'Unknown';
      document.getElementById('reportVictimPhone').textContent = inc.victim_phone || 'No phone';
      document.getElementById('reportTime').textContent = `Reported: ${new Date(inc.created_at).toLocaleString()}`;

      const resVideo = document.getElementById('reportResolutionVideo');
      const resVideoEmpty = document.getElementById('reportVideoEmpty');
      if (resVideo && resVideoEmpty) {
        if (inc.resolution_video_url) {
          resVideo.src = inc.resolution_video_url;
          resVideo.style.display = 'block';
          resVideoEmpty.style.display = 'none';
        } else {
          resVideo.removeAttribute('src');
          resVideo.style.display = 'none';
          resVideoEmpty.style.display = 'block';
        }
      }
      
      const vList = document.getElementById('reportVolunteersList');
      vList.innerHTML = '';
      if (incData.volunteers && incData.volunteers.length) {
        incData.volunteers.forEach(v => {
          const div = document.createElement('div');
          div.style.padding = '8px 0';
          div.style.borderBottom = '1px solid #334155';
          const icon = v.status === 'ACCEPTED' ? '✓' : '—';
          const color = v.status === 'ACCEPTED' ? '#22c55e' : '#94a3b8';
          div.innerHTML = `
            <div style="display:flex;justify-content:space-between;">
              <span style="color:#f1f5f9">${v.name} <small style="color:#64748b">(${v.phone})</small></span>
              <span style="color:${color}; font-size:12px; font-weight:bold;">${icon} ${v.status}</span>
            </div>
          `;
          vList.appendChild(div);
        });
      } else {
        vList.innerHTML = '<p style="color:#94a3b8; font-size:13px;">No volunteers responded.</p>';
      }
    }

    // Fetch Audio Evidence
    const audioData = await api('GET', `/api/audio/${incidentId}`);
    const btnPlay = document.getElementById('btnPlayEvidence');
    if (audioData && audioData.length) {
      currentEvidenceQueue = audioData.map(a => a.url);
      currentEvidenceIndex = 0;
      document.getElementById('audioProgressText').textContent = `${audioData.length} chunks available`;
      btnPlay.disabled = false;
    } else {
      currentEvidenceQueue = [];
      document.getElementById('audioProgressText').textContent = 'No audio recorded';
      btnPlay.disabled = true;
    }
  }

  const btnPlay = document.getElementById('btnPlayEvidence');
  if (btnPlay) {
    btnPlay.addEventListener('click', () => {
      if (currentEvidenceQueue.length === 0) return;
      currentEvidenceIndex = 0;
      playNextEvidenceChunk();
    });
  }

  function playNextEvidenceChunk() {
    if (currentEvidenceIndex >= currentEvidenceQueue.length) {
      document.getElementById('audioProgressText').textContent = `Playback complete (${currentEvidenceQueue.length} chunks)`;
      return;
    }
    document.getElementById('audioProgressText').textContent = `Playing chunk ${currentEvidenceIndex + 1} of ${currentEvidenceQueue.length}`;
    audioPlayer.src = currentEvidenceQueue[currentEvidenceIndex];
    audioPlayer.play().catch(e => console.error('Playback failed', e));
  }

  if (audioPlayer) {
    audioPlayer.addEventListener('ended', () => {
      currentEvidenceIndex++;
      playNextEvidenceChunk();
    });
  }

  const reportClose = document.getElementById('reportModalClose');
  if (reportClose) reportClose.addEventListener('click', () => {
    document.getElementById('incidentReportModal').classList.add('hidden');
    if(audioPlayer) audioPlayer.pause();
  });

  // ── Init ────────────────────────────────────────────────────────────────────
  refreshStats();
  fetchActiveIncidents();
  fetchVolunteersAndPlot();
  fetchResolvedIncidents();
  setInterval(refreshStats, 30000);
  setInterval(refreshVetting, 60000);
  setInterval(fetchVolunteersAndPlot, 60000); // refresh locations
  setInterval(fetchResolvedIncidents, 60000);

})();

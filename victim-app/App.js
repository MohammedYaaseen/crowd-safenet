// Victim App — Main Entry Point
// SafeNet Emergency SOS Application

import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet, View, Text, TouchableOpacity, Alert,
  Vibration, StatusBar, Animated, Platform,
} from 'react-native';
import * as Location from 'expo-location';
import { Audio } from 'expo-av';
import { io } from 'socket.io-client';
import * as SecureStore from 'expo-secure-store';
import axios from 'axios';

// Update this to your computer's local IP address and port 5001!
// If your IP changes (e.g. you restart your router), you will need to update this again.
const SERVER_URL = 'https://crowd-backend-mj99.onrender.com';
// const SERVER_URL = 'https://YOUR-NGROK-URL.ngrok.io'; // For physical device

export default function SOSScreen() {
  const [isAlertActive, setIsAlertActive]   = useState(false);
  const [statusText, setStatusText]         = useState('Press and hold to trigger SOS');
  const [incidentId, setIncidentId]         = useState(null);
  const [token, setToken]                   = useState(null);

  const socketRef        = useRef(null);
  const recordingRef     = useRef(null);
  const locationSubRef   = useRef(null);
  const isAlertActiveRef = useRef(false);
  const tokenRef         = useRef(null);
  const incidentIdRef    = useRef(null);
  const pulseAnim        = useRef(new Animated.Value(1)).current;
  const chunkIndexRef    = useRef(0);

  // Pulsing animation for SOS button when active
  useEffect(() => {
    if (isAlertActive) {
      Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1.15, duration: 700, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1,    duration: 700, useNativeDriver: true }),
        ])
      ).start();
    } else {
      pulseAnim.stopAnimation();
      pulseAnim.setValue(1);
    }
  }, [isAlertActive]);

  // Helper: ensure we have a valid JWT token (retries if Render was sleeping on startup)
  const ensureAuthToken = async () => {
    if (tokenRef.current) return tokenRef.current;
    let savedToken = await SecureStore.getItemAsync('safenet_token');
    if (!savedToken) {
      const randomSuffix = Math.floor(Math.random() * 100000);
      const res = await axios.post(`${SERVER_URL}/api/auth/register`, {
        name: `Test Victim ${randomSuffix}`,
        email: `victim${randomSuffix}@test.local`,
        phone: `5550${randomSuffix}`,
        password: 'password',
        role: 'victim',
      });
      savedToken = res.data.token;
      await SecureStore.setItemAsync('safenet_token', savedToken);
      console.log('[Auth] Registered new test victim');
    }
    tokenRef.current = savedToken;
    setToken(savedToken);
    return savedToken;
  };

  // Load or generate JWT token on mount
  useEffect(() => {
    (async () => {
      try {
        await ensureAuthToken();
      } catch (err) {
        console.error('[Auth] Failed to auto-register on mount:', err.message);
      }
    })();
    return () => stopAlert(true);
  }, []);

  // ── TRIGGER ALERT ─────────────────────────────────────────────────────────
  const triggerAlert = async () => {
    if (isAlertActiveRef.current) return;

    // Permissions
    const { status: locStatus } = await Location.requestForegroundPermissionsAsync();
    if (locStatus !== 'granted') {
      Alert.alert('Permission Required', 'Location permission is needed for SOS.');
      return;
    }
    const { status: audStatus } = await Audio.requestPermissionsAsync();
    if (audStatus !== 'granted') {
      Alert.alert('Permission Required', 'Microphone permission is needed for SOS.');
      return;
    }

    Vibration.vibrate([0, 200, 100, 200, 100, 200]);
    isAlertActiveRef.current = true;
    setIsAlertActive(true);
    setStatusText('🔴 SOS ACTIVE — Connecting to server…');

    // Ensure auth token exists (retries if Render free tier was sleeping on app launch)
    let activeToken = tokenRef.current;
    try {
      activeToken = await ensureAuthToken();
    } catch (err) {
      console.error('[Auth] Retry failed:', err.message);
      isAlertActiveRef.current = false;
      setIsAlertActive(false);
      setStatusText('Server unavailable. Please try again in a moment.');
      return;
    }

    // Get initial location
    const location = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    const { latitude: lat, longitude: lng } = location.coords;

    // POST to backend to create incident
    let newIncidentId = null;
    try {
      const res = await axios.post(
        `${SERVER_URL}/api/incident/trigger`,
        { lat, lng },
        { headers: { Authorization: `Bearer ${activeToken}` } }
      );
      newIncidentId = res.data.incident.id;
      incidentIdRef.current = newIncidentId;
      setIncidentId(newIncidentId);
      setStatusText('🔴 SOS ACTIVE — Help is on the way');
    } catch (err) {
      console.error('[SOS] Incident trigger failed:', err.message);
      setStatusText('Failed to reach server. Please retry.');
      isAlertActiveRef.current = false;
      setIsAlertActive(false);
      return;
    }

    // Connect Socket.io
    const sock = io(SERVER_URL, { auth: { token: activeToken } });
    socketRef.current = sock;

    sock.on('connect', () => {
      console.log('[Socket] Connected as victim');
      if (newIncidentId) {
        sock.emit('victim:alert', { lat, lng, incidentId: newIncidentId });
      }
    });

    sock.on('alert:resolved', (data) => {
      if (!data?.incidentId || data.incidentId === incidentIdRef.current) {
        stopAlert(true);
      }
    });

    // Stream GPS every 5 seconds
    locationSubRef.current = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.High, timeInterval: 5000, distanceInterval: 5 },
      (loc) => {
        const { latitude, longitude } = loc.coords;
        if (sock.connected && newIncidentId) {
          sock.emit('victim:location_update', { incidentId: newIncidentId, lat: latitude, lng: longitude });
        }
      }
    );

    // Start audio recording in chunks
    startAudioRecording(activeToken, newIncidentId);
  };

  // ── AUDIO RECORDING IN CHUNKS ─────────────────────────────────────────────
  const startAudioRecording = async (activeToken, currentIncidentId) => {
    const recordChunk = async () => {
      if (!isAlertActiveRef.current) return;
      try {
        await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
        const { recording } = await Audio.Recording.createAsync(
          Audio.RecordingOptionsPresets.LOW_QUALITY
        );
        recordingRef.current = recording;
        await new Promise(res => setTimeout(res, 5000)); // Record 5 second chunk
        if (!recordingRef.current) return;
        await recording.stopAndUnloadAsync();
        recordingRef.current = null;
        const uri = recording.getURI();

        // Upload audio chunk via HTTP
        if (uri && activeToken && currentIncidentId) {
          const formData = new FormData();
          formData.append('audio_chunk', { uri, type: 'audio/m4a', name: `chunk_${chunkIndexRef.current}.m4a` });
          await axios.post(
            `${SERVER_URL}/api/audio/chunk/${currentIncidentId}`,
            formData,
            { headers: { Authorization: `Bearer ${activeToken}`, 'Content-Type': 'multipart/form-data' } }
          );
          chunkIndexRef.current++;
        }

        // Record next chunk while SOS remains active
        if (isAlertActiveRef.current) recordChunk();
      } catch (err) {
        console.error('[Audio Chunk]', err.message);
      }
    };
    recordChunk();
  };

  // ── STOP ALERT ────────────────────────────────────────────────────────────
  const stopAlert = async (skipApiCall = false) => {
    isAlertActiveRef.current = false;
    setIsAlertActive(false);
    setStatusText('Press and hold to trigger SOS');

    locationSubRef.current?.remove?.();
    locationSubRef.current = null;
    socketRef.current?.disconnect?.();
    socketRef.current = null;

    if (recordingRef.current) {
      const activeRec = recordingRef.current;
      recordingRef.current = null;
      try { await activeRec.stopAndUnloadAsync(); } catch (_) {}
    }

    const activeIncidentId = incidentIdRef.current;
    const activeToken = tokenRef.current;
    if (!skipApiCall && activeIncidentId && activeToken) {
      try {
        await axios.post(
          `${SERVER_URL}/api/incident/${activeIncidentId}/resolve`,
          {},
          { headers: { Authorization: `Bearer ${activeToken}` } }
        );
      } catch (_) {}
    }
    incidentIdRef.current = null;
    setIncidentId(null);
    chunkIndexRef.current = 0;
  };

  const handleSOSPress = () => {
    if (isAlertActive) {
      Alert.alert('Stop SOS', 'Are you safe? This will cancel the emergency alert.', [
        { text: 'No, keep SOS active', style: 'cancel' },
        { text: 'Yes, I am safe', onPress: stopAlert, style: 'destructive' },
      ]);
    } else {
      triggerAlert();
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#060b14" />

      <View style={styles.header}>
        <Text style={styles.headerTitle}>SafeNet</Text>
        <Text style={styles.headerSubtitle}>Women's Safety</Text>
      </View>

      <View style={styles.center}>
        <Animated.View style={[styles.sosOuter, isAlertActive && styles.sosOuterActive,
                                { transform: [{ scale: pulseAnim }] }]}>
          <TouchableOpacity
            style={[styles.sosButton, isAlertActive && styles.sosButtonActive]}
            onPress={handleSOSPress}
            activeOpacity={0.85}
          >
            <Text style={styles.sosLabel}>{isAlertActive ? '■ STOP' : 'SOS'}</Text>
            <Text style={styles.sosHint}>{isAlertActive ? 'Tap to cancel' : 'Tap to activate'}</Text>
          </TouchableOpacity>
        </Animated.View>

        <Text style={styles.statusText}>{statusText}</Text>

        {isAlertActive && (
          <View style={styles.activeInfo}>
            <View style={styles.activeDot} />
            <Text style={styles.activeInfoText}>
              Live audio & location streaming to police & nearby volunteers
            </Text>
          </View>
        )}
      </View>

      <View style={styles.footer}>
        <Text style={styles.footerText}>
          In a genuine emergency, also call 112 (Emergency) or 1091 (Women's Helpline)
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container:       { flex: 1, backgroundColor: '#060b14' },
  header:          { paddingTop: 60, paddingHorizontal: 24, paddingBottom: 20 },
  headerTitle:     { fontSize: 28, fontWeight: '800', color: '#f1f5f9', letterSpacing: -0.5 },
  headerSubtitle:  { fontSize: 13, color: '#94a3b8', marginTop: 2 },
  center:          { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 32 },
  sosOuter: {
    width: 220, height: 220, borderRadius: 110,
    backgroundColor: 'rgba(225,29,72,0.1)',
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 2, borderColor: 'rgba(225,29,72,0.2)',
  },
  sosOuterActive: {
    backgroundColor: 'rgba(225,29,72,0.2)',
    borderColor: '#e11d48',
    shadowColor: '#e11d48', shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.6, shadowRadius: 30, elevation: 20,
  },
  sosButton: {
    width: 180, height: 180, borderRadius: 90,
    backgroundColor: 'rgba(225,29,72,0.15)',
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 3, borderColor: 'rgba(225,29,72,0.4)',
  },
  sosButtonActive: {
    backgroundColor: '#e11d48',
    borderColor: '#f43f5e',
  },
  sosLabel:        { fontSize: 36, fontWeight: '800', color: '#f1f5f9', letterSpacing: 2 },
  sosHint:         { fontSize: 11, color: 'rgba(241,245,249,0.7)', marginTop: 4 },
  statusText:      { fontSize: 14, color: '#94a3b8', textAlign: 'center', paddingHorizontal: 32 },
  activeInfo: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: 'rgba(225,29,72,0.1)',
    borderRadius: 20, paddingHorizontal: 16, paddingVertical: 10,
    borderWidth: 1, borderColor: 'rgba(225,29,72,0.2)',
  },
  activeDot:       { width: 8, height: 8, borderRadius: 4, backgroundColor: '#e11d48' },
  activeInfoText:  { fontSize: 12, color: '#fca5a5', flex: 1 },
  footer:          { paddingHorizontal: 24, paddingBottom: 40 },
  footerText:      { fontSize: 11, color: '#475569', textAlign: 'center', lineHeight: 18 },
});

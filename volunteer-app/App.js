// Volunteer App — Main Entry Point
// SafeNet Emergency Response Volunteer Application

import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet, View, Text, TouchableOpacity, Switch,
  Alert, ScrollView, TextInput, Image, StatusBar,
  Linking, Platform,
} from 'react-native';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import * as TaskManager from 'expo-task-manager';
import { io } from 'socket.io-client';
import * as SecureStore from 'expo-secure-store';
import axios from 'axios';

// ── CONFIG ────────────────────────────────────────────────────────────────────
const SERVER_URL    = 'https://crowd-backend-mj99.onrender.com';
const BG_TASK_NAME  = 'SAFENET_LOCATION_TASK';

// ── Background Location Task ──────────────────────────────────────────────────
TaskManager.defineTask(BG_TASK_NAME, async ({ data, error }) => {
  if (error) { console.error('[BG Task]', error); return; }
  if (data) {
    const { locations } = data;
    const { latitude, longitude } = locations[0].coords;
    // Read token from SecureStore and ping server
    const token = await SecureStore.getItemAsync('safenet_token');
    if (token) {
      try {
        await axios.post(`${SERVER_URL}/api/volunteer/location`,
          { lat: latitude, lng: longitude },
          { headers: { Authorization: `Bearer ${token}` } }
        );
      } catch (_) {}
    }
  }
});

// ── Main App ──────────────────────────────────────────────────────────────────
export default function VolunteerApp() {
  const [screen, setScreen]           = useState('login'); // login | register | home | alert
  const [token, setToken]             = useState(null);
  const [user, setUser]               = useState(null);
  const [volStatus, setVolStatus]     = useState(null); // PENDING | APPROVED | REJECTED
  const [isActive, setIsActive]       = useState(false);
  const [activeAlert, setActiveAlert] = useState(null);  // { incidentId, lat, lng }

  const socketRef = useRef(null);
  const mapRef    = useRef(null);

  // Form state
  const [email, setEmail]       = useState('');
  const [password, setPassword] = useState('');
  const [name, setName]         = useState('');
  const [phone, setPhone]       = useState('');
  const [idImage, setIdImage]   = useState(null);
  const [hasIdUploaded, setHasIdUploaded] = useState(false);

  // Load saved token
  useEffect(() => {
    (async () => {
      const saved = await SecureStore.getItemAsync('safenet_token');
      const savedUser = await SecureStore.getItemAsync('safenet_user');
      if (saved && savedUser) {
        setToken(saved);
        setUser(JSON.parse(savedUser));
        setScreen('home');
        fetchVolStatus(saved);
        connectSocket(saved);
      }
    })();
  }, []);

  const fetchVolStatus = async (tok) => {
    try {
      const res = await axios.get(`${SERVER_URL}/api/volunteer/status`,
        { headers: { Authorization: `Bearer ${tok}` } });
      setVolStatus(res.data.status);
      setIsActive(res.data.is_active);
      setHasIdUploaded(!!res.data.id_card_url);
    } catch (_) {}
  };

  // ── Socket Connection ────────────────────────────────────────────────────
  const connectSocket = (tok) => {
    const sock = io(SERVER_URL, { auth: { token: tok } });
    socketRef.current = sock;

    sock.on('connect', () => console.log('[Socket] Volunteer connected'));

    // Incoming emergency alert
    sock.on('alert:new', (data) => {
      setActiveAlert(data);
      setScreen('alert');
      Alert.alert(
        '🚨 EMERGENCY ALERT',
        `A woman needs help nearby!\n\nLocation: ${data.victimLat?.toFixed(4)}, ${data.victimLng?.toFixed(4)}`,
        [
          { text: 'Decline', style: 'cancel', onPress: () => setScreen('home') },
          { text: 'Accept & Respond', onPress: () => acceptAlert(data.incidentId, tok, data.victimLat, data.victimLng) },
        ],
        { cancelable: false }
      );
    });

    // Real-time victim location update
    sock.on('alert:location_update', (data) => {
      setActiveAlert(prev => prev ? { ...prev, victimLat: data.lat, victimLng: data.lng } : prev);
    });

    sock.on('alert:resolved', () => {
      setActiveAlert(null);
      setScreen('home');
      Alert.alert('✓ Incident Resolved', 'The emergency has been resolved. Thank you for responding!');
    });
  };

  const acceptAlert = async (incidentId, tok, victimLat, victimLng) => {
    if (!socketRef.current || !incidentId) return;
    socketRef.current.emit('volunteer:accept_alert', { incidentId });
    // Start streaming volunteer's location to dashboard
    startLocationStreaming(tok, incidentId);

    // Use explicit coordinates passed in (avoids stale activeAlert closure)
    const targetLat = victimLat ?? activeAlert?.victimLat;
    const targetLng = victimLng ?? activeAlert?.victimLng;
    if (targetLat != null && targetLng != null) {
      const url = Platform.OS === 'ios'
        ? `maps://app?daddr=${targetLat},${targetLng}`
        : `google.navigation:q=${targetLat},${targetLng}`;
      Linking.openURL(url).catch(err => console.error('Error opening maps', err));
    }
  };

  const startLocationStreaming = async (tok, incidentId) => {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') return;

    await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.High, timeInterval: 3000, distanceInterval: 5 },
      (loc) => {
        const { latitude, longitude } = loc.coords;
        socketRef.current?.emit('volunteer:location_update', {
          incidentId, lat: latitude, lng: longitude,
        });
      }
    );
  };

  const toggleActive = async (val) => {
    if (volStatus !== 'APPROVED') {
      Alert.alert('Not Approved', 'Your account must be approved before going active.'); return;
    }
    try {
      await axios.post(`${SERVER_URL}/api/volunteer/set-active`,
        { is_active: val },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setIsActive(val);
      if (val) {
        startBackgroundLocation();
        // Force an immediate location update to the DB so we can receive alerts instantly!
        try {
          const { status } = await Location.requestForegroundPermissionsAsync();
          if (status === 'granted') {
            const loc = await Location.getCurrentPositionAsync({});
            await axios.post(`${SERVER_URL}/api/volunteer/location`,
              { lat: loc.coords.latitude, lng: loc.coords.longitude },
              { headers: { Authorization: `Bearer ${token}` } }
            );
          }
        } catch(e) { console.warn(e); }
      }
      else Location.stopLocationUpdatesAsync(BG_TASK_NAME).catch(() => {});
    } catch (err) {
      Alert.alert('Error', err.response?.data?.error || 'Failed to update status');
    }
  };

  const startBackgroundLocation = async () => {
    const { status } = await Location.requestBackgroundPermissionsAsync();
    if (status !== 'granted') { Alert.alert('Permission Required', 'Background location needed.'); return; }
    await Location.startLocationUpdatesAsync(BG_TASK_NAME, {
      accuracy: Location.Accuracy.Balanced,
      timeInterval: 30000,
      distanceInterval: 50,
      showsBackgroundLocationIndicator: true,
    });
  };

  // ── ID Upload ─────────────────────────────────────────────────────────────
  const pickImage = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 0.8,
    });
    if (!result.canceled) setIdImage(result.assets[0]);
  };

  const uploadId = async () => {
    if (!idImage) { Alert.alert('No image', 'Please select your ID card image.'); return; }
    const lowerUri = idImage.uri.toLowerCase();
    const isPng = lowerUri.endsWith('.png');
    const formData = new FormData();
    formData.append('id_card', {
      uri: idImage.uri,
      type: isPng ? 'image/png' : 'image/jpeg',
      name: isPng ? 'id_card.png' : 'id_card.jpg',
    });
    try {
      await axios.post(`${SERVER_URL}/api/volunteer/upload-id`, formData, {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'multipart/form-data' },
      });
      Alert.alert('Uploaded!', 'Your ID card has been submitted. Awaiting admin approval.');
      fetchVolStatus(token);
    } catch (err) {
      Alert.alert('Upload Failed', err.response?.data?.error || 'Please try again.');
    }
  };

  // ── Auth ──────────────────────────────────────────────────────────────────
  const doLogin = async () => {
    try {
      const res = await axios.post(`${SERVER_URL}/api/auth/login`, { email, password });
      if (res.data.user.role !== 'volunteer') { Alert.alert('Error', 'This app is for volunteers only.'); return; }
      await SecureStore.setItemAsync('safenet_token', res.data.token);
      await SecureStore.setItemAsync('safenet_user', JSON.stringify(res.data.user));
      setToken(res.data.token); setUser(res.data.user); setScreen('home');
      fetchVolStatus(res.data.token);
      connectSocket(res.data.token);
    } catch (err) {
      Alert.alert('Login Failed', err.response?.data?.error || 'Invalid credentials');
    }
  };

  const doRegister = async () => {
    try {
      const res = await axios.post(`${SERVER_URL}/api/auth/register`,
        { name, email, phone, password, role: 'volunteer' });
      await SecureStore.setItemAsync('safenet_token', res.data.token);
      await SecureStore.setItemAsync('safenet_user', JSON.stringify(res.data.user));
      setToken(res.data.token); setUser(res.data.user); setScreen('home');
      fetchVolStatus(res.data.token);
      connectSocket(res.data.token);
    } catch (err) {
      Alert.alert('Registration Failed', err.response?.data?.error || 'Please try again');
    }
  };

  const doLogout = async () => {
    await SecureStore.deleteItemAsync('safenet_token');
    await SecureStore.deleteItemAsync('safenet_user');
    socketRef.current?.disconnect();
    setToken(null); setUser(null); setScreen('login');
  };

  // ═══════════════════════════════════════════════════════════ SCREENS ══════

  if (screen === 'login') return (
    <ScrollView style={s.container} contentContainerStyle={s.center}>
      <StatusBar barStyle="light-content" backgroundColor="#060b14" />
      <Text style={s.logo}>SafeNet</Text>
      <Text style={s.subtitle}>Volunteer Portal</Text>
      <TextInput style={s.input} placeholder="Email" placeholderTextColor="#475569"
        value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" />
      <TextInput style={s.input} placeholder="Password" placeholderTextColor="#475569"
        value={password} onChangeText={setPassword} secureTextEntry />
      <TouchableOpacity style={s.btnPrimary} onPress={doLogin}>
        <Text style={s.btnText}>Sign In</Text>
      </TouchableOpacity>
      <TouchableOpacity onPress={() => setScreen('register')} style={{ marginTop: 16 }}>
        <Text style={s.linkText}>Don't have an account? Register as Volunteer →</Text>
      </TouchableOpacity>
    </ScrollView>
  );

  if (screen === 'register') return (
    <ScrollView style={s.container} contentContainerStyle={s.center}>
      <Text style={s.logo}>SafeNet</Text>
      <Text style={s.subtitle}>Create Volunteer Account</Text>
      {[['Full Name', name, setName, 'none', false],
        ['Email Address', email, setEmail, 'email-address', false],
        ['Phone Number', phone, setPhone, 'phone-pad', false],
        ['Password', password, setPassword, 'default', true]
      ].map(([label, val, setter, kbd, secure]) => (
        <TextInput key={label} style={s.input} placeholder={label} placeholderTextColor="#475569"
          value={val} onChangeText={setter} keyboardType={kbd} secureTextEntry={secure} autoCapitalize="none" />
      ))}
      <TouchableOpacity style={s.btnPrimary} onPress={doRegister}>
        <Text style={s.btnText}>Create Account</Text>
      </TouchableOpacity>
      <TouchableOpacity onPress={() => setScreen('login')} style={{ marginTop: 16 }}>
        <Text style={s.linkText}>← Back to Sign In</Text>
      </TouchableOpacity>
    </ScrollView>
  );

  if (screen === 'alert') return (
    <View style={[s.container, { backgroundColor: '#300' }]}>
      <View style={s.alertScreen}>
        <Text style={s.alertTitle}>🚨 EMERGENCY ALERT</Text>
        <Text style={s.alertCoords}>
          {activeAlert?.victimLat?.toFixed(5)}, {activeAlert?.victimLng?.toFixed(5)}
        </Text>
        <Text style={s.alertInfo}>Navigate to the victim's location immediately.</Text>
        <TouchableOpacity style={[s.btnPrimary, { backgroundColor: '#10b981' }]}
          onPress={() => acceptAlert(activeAlert?.incidentId, token, activeAlert?.victimLat, activeAlert?.victimLng)}>
          <Text style={s.btnText}>✓ Accept & Navigate</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[s.btnPrimary, { backgroundColor: '#374151', marginTop: 10 }]}
          onPress={() => { setScreen('home'); setActiveAlert(null); }}>
          <Text style={s.btnText}>Decline</Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  // HOME SCREEN
  return (
    <ScrollView style={s.container}>
      <StatusBar barStyle="light-content" backgroundColor="#060b14" />
      <View style={s.homeHeader}>
        <View>
          <Text style={s.logo}>SafeNet</Text>
          <Text style={s.subtitle}>Welcome, {user?.name?.split(' ')[0]}</Text>
        </View>
        <TouchableOpacity style={s.logoutBtn} onPress={doLogout}>
          <Text style={s.logoutText}>Sign Out</Text>
        </TouchableOpacity>
      </View>

      {/* Status Banner */}
      <View style={[s.statusBanner, { borderColor: volStatus === 'APPROVED' ? '#10b981' : '#f59e0b' }]}>
        <Text style={s.statusTitle}>Account Status</Text>
        <Text style={[s.statusValue, { color: volStatus === 'APPROVED' ? '#10b981' : volStatus === 'REJECTED' ? '#e11d48' : '#f59e0b' }]}>
          ● {volStatus || 'NOT SUBMITTED'}
        </Text>
        {volStatus === 'PENDING' && hasIdUploaded && <Text style={s.statusNote}>Admin is reviewing your ID. Please wait.</Text>}
        {volStatus === 'PENDING' && !hasIdUploaded && <Text style={s.statusNote}>Please upload your ID below to get verified.</Text>}
        {volStatus === 'REJECTED' && <Text style={s.statusNote}>Your ID was rejected. Please re-upload a clearer image.</Text>}
      </View>

      {/* Go Active Toggle */}
      {volStatus === 'APPROVED' && (
        <View style={s.card}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <View>
              <Text style={s.cardTitle}>Availability</Text>
              <Text style={s.cardSub}>{isActive ? 'You are ACTIVE — ready to receive alerts' : 'Go active to receive emergency alerts'}</Text>
            </View>
            <Switch value={isActive} onValueChange={toggleActive}
              trackColor={{ false: '#374151', true: '#10b981' }} thumbColor="white" />
          </View>
        </View>
      )}

      {/* ID Upload */}
      {(!volStatus || (volStatus === 'PENDING' && !hasIdUploaded) || volStatus === 'REJECTED') && (
        <View style={s.card}>
          <Text style={s.cardTitle}>Upload Government ID</Text>
          <Text style={s.cardSub}>Required for volunteer verification. Accepted: Driver's License, National ID.</Text>
          <TouchableOpacity style={s.imagePicker} onPress={pickImage}>
            {idImage
              ? <Image source={{ uri: idImage.uri }} style={{ width: '100%', height: 180, borderRadius: 8 }} resizeMode="contain" />
              : <Text style={{ color: '#475569', textAlign: 'center' }}>Tap to select ID card image</Text>
            }
          </TouchableOpacity>
          {idImage && (
            <TouchableOpacity style={s.btnPrimary} onPress={uploadId}>
              <Text style={s.btnText}>Submit ID for Verification</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      <Text style={s.footerNote}>
        Emergency helpline: 112 · Women's helpline: 1091
      </Text>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  container:   { flex: 1, backgroundColor: '#060b14' },
  center:      { flexGrow: 1, padding: 24, justifyContent: 'center' },
  logo:        { fontSize: 28, fontWeight: '800', color: '#f1f5f9', letterSpacing: -0.5 },
  subtitle:    { fontSize: 13, color: '#94a3b8', marginBottom: 28 },
  input: {
    width: '100%', backgroundColor: 'rgba(255,255,255,0.05)',
    borderRadius: 10, padding: 14, color: '#f1f5f9',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', marginBottom: 12, fontSize: 14,
  },
  btnPrimary: {
    backgroundColor: '#e11d48', borderRadius: 10,
    padding: 14, alignItems: 'center', marginTop: 4,
  },
  btnText:     { color: 'white', fontWeight: '700', fontSize: 15 },
  linkText:    { color: '#7c3aed', fontSize: 13, textAlign: 'center' },
  homeHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    padding: 24, paddingTop: 52,
  },
  logoutBtn:   { backgroundColor: 'rgba(225,29,72,0.1)', borderRadius: 8, padding: 8, paddingHorizontal: 12 },
  logoutText:  { color: '#e11d48', fontSize: 12, fontWeight: '600' },
  statusBanner: {
    margin: 16, borderRadius: 12, borderWidth: 1,
    backgroundColor: 'rgba(255,255,255,0.03)', padding: 16,
  },
  statusTitle: { fontSize: 11, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 4 },
  statusValue: { fontSize: 18, fontWeight: '700' },
  statusNote:  { fontSize: 12, color: '#94a3b8', marginTop: 6 },
  card:        { margin: 16, marginTop: 0, backgroundColor: 'rgba(255,255,255,0.04)', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)' },
  cardTitle:   { fontSize: 14, fontWeight: '700', color: '#f1f5f9', marginBottom: 4 },
  cardSub:     { fontSize: 12, color: '#94a3b8', marginBottom: 12 },
  imagePicker: { backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 10, padding: 16, minHeight: 100, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', borderStyle: 'dashed', marginBottom: 12 },
  alertScreen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  alertTitle:  { fontSize: 28, fontWeight: '800', color: '#f1f5f9', marginBottom: 12, textAlign: 'center' },
  alertCoords: { fontFamily: 'monospace', fontSize: 14, color: '#fca5a5', marginBottom: 8 },
  alertInfo:   { fontSize: 14, color: '#d1d5db', marginBottom: 32, textAlign: 'center' },
  footerNote:  { fontSize: 11, color: '#475569', textAlign: 'center', padding: 24 },
});

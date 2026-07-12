# SafeNet — Crowdsourced Emergency Response & Women's Safety System

## Project Structure

```
safenet/
├── backend/                  ← Node.js + Express + Socket.io + PostgreSQL
│   ├── src/
│   │   ├── app.js            ← Main entry point
│   │   ├── config/
│   │   │   ├── db.js         ← Shared PG pool
│   │   │   └── schema.sql    ← Database DDL (run once)
│   │   ├── middleware/
│   │   │   ├── auth.js       ← JWT authentication
│   │   │   └── upload.js     ← Multer for ID cards & audio
│   │   ├── routes/
│   │   │   ├── auth.js       ← Register, login, me
│   │   │   ├── volunteer.js  ← Upload ID, location ping, active toggle
│   │   │   ├── incident.js   ← Trigger alert, resolve
│   │   │   ├── admin.js      ← Vet volunteers, view incidents, stats
│   │   │   └── audio.js      ← Upload & list audio chunks
│   │   └── socket/
│   │       └── socketManager.js  ← All real-time WebSocket logic
│   ├── public/               ← Police/Admin Web Dashboard (served by Express)
│   │   ├── index.html        ← Login page
│   │   ├── dashboard.html    ← Main command center
│   │   ├── css/
│   │   │   └── dashboard.css ← Premium dark-mode design system
│   │   └── js/
│   │       ├── auth.js       ← Login page logic
│   │       └── dashboard.js  ← Dashboard: map, socket, audio, vetting
│   ├── uploads/              ← Auto-created by server
│   │   ├── id_cards/         ← Volunteer ID card uploads
│   │   └── audio/            ← Emergency audio chunks
│   └── .env                  ← Environment variables
│
├── victim-app/               ← React Native (Expo) Victim App
│   ├── App.js                ← SOS button, GPS stream, audio recording
│   └── package.json
│
└── volunteer-app/            ← React Native (Expo) Volunteer App
    ├── App.js                ← Login, ID upload, alert response, navigation
    └── package.json
```

---

## 🚀 Getting Started

### Step 1 — Database Setup

Make sure PostgreSQL is running and `safenet_db` exists:

```bash
psql -U postgres -c "CREATE DATABASE safenet_db;"
psql -U postgres -d safenet_db -f backend/src/config/schema.sql
```

After running the schema, create the admin user with a real bcrypt hash:

```bash
cd backend
node -e "const b=require('bcrypt');b.hash('admin123',10).then(h=>console.log(h))"
```

Copy the printed hash and run:

```sql
UPDATE users SET password = '<your_hash>' WHERE email = 'admin@safenet.local';
```

### Step 2 — Start the Backend

```bash
cd backend
npm run dev
```

Server runs at: `http://localhost:5000`

### Step 3 — Open the Police Dashboard

Navigate to: `http://localhost:5000`

Login with:
- **Email**: `admin@safenet.local`
- **Password**: `admin123`

---

## 📱 Mobile Apps

### Victim App
```bash
cd victim-app
npm install
npx expo start
```

### Volunteer App
```bash
cd volunteer-app
npm install
npx expo start
```

> **For physical devices**: Update `SERVER_URL` in both `App.js` files to your Ngrok URL:
> ```bash
> npx ngrok http 5000
> ```

---

## 🔌 API Reference

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/auth/register` | None | Register victim or volunteer |
| POST | `/api/auth/login` | None | Login, returns JWT |
| GET | `/api/auth/me` | JWT | Current user info |
| POST | `/api/volunteer/upload-id` | JWT (volunteer) | Upload ID card |
| GET | `/api/volunteer/status` | JWT (volunteer) | Vetting status |
| POST | `/api/volunteer/set-active` | JWT (volunteer) | Toggle availability |
| POST | `/api/volunteer/location` | JWT (volunteer) | Periodic location ping |
| POST | `/api/incident/trigger` | JWT (victim) | 🚨 Trigger SOS alert |
| POST | `/api/incident/:id/resolve` | JWT (victim/admin) | Resolve incident |
| GET | `/api/admin/volunteers/pending` | JWT (admin) | Pending verifications |
| POST | `/api/admin/volunteers/:id/approve` | JWT (admin) | Approve volunteer |
| POST | `/api/admin/volunteers/:id/reject` | JWT (admin) | Reject volunteer |
| GET | `/api/admin/stats` | JWT (admin) | System statistics |

---

## 🔌 WebSocket Events

### Client → Server
| Event | Payload | Description |
|-------|---------|-------------|
| `victim:alert` | `{ lat, lng, incidentId }` | Alert is live |
| `victim:location_update` | `{ incidentId, lat, lng }` | GPS stream |
| `victim:audio_chunk` | `{ incidentId, chunkIndex, buffer }` | Raw audio blob |
| `volunteer:accept_alert` | `{ incidentId }` | Volunteer accepts |
| `volunteer:location_update` | `{ incidentId, lat, lng }` | Moving to victim |

### Server → Client
| Event | Payload | Who receives it |
|-------|---------|----------------|
| `dashboard:new_incident` | Incident + victim info | Admin dashboard |
| `alert:new` | `{ incidentId, victimLat, victimLng }` | Nearby volunteers |
| `alert:location_update` | `{ incidentId, lat, lng }` | Volunteers + Dashboard |
| `alert:volunteer_moving` | `{ volunteerId, lat, lng }` | Dashboard |
| `alert:resolved` | `{ incidentId }` | All parties |
| `audio:new_chunk` | Chunk metadata + URL | Dashboard |

---

## 🔐 Security Notes

- **All WebSocket connections** require a valid JWT in the `auth.token` handshake header
- **Volunteers** cannot receive alerts until admin manually approves their ID card
- **Location and microphone** are never accessed until the SOS trigger fires
- **Audio chunks** are stored on disk for forensic archiving, access-controlled by JWT
- Change `JWT_SECRET` in `.env` before any deployment

---

## 🧪 Testing with Postman

1. Register a victim: `POST /api/auth/register` `{ name, email, phone, password, role: "victim" }`
2. Register a volunteer: same endpoint with `role: "volunteer"`
3. Login as admin: `POST /api/auth/login` `{ email: "admin@safenet.local", password: "admin123" }`
4. Approve the volunteer via dashboard or `POST /api/admin/volunteers/:id/approve`
5. Trigger alert as victim: `POST /api/incident/trigger` `{ lat: 17.3850, lng: 78.4867 }`
6. Watch the dashboard light up!

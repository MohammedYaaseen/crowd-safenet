# Contributing to SafeNet

Welcome to the **SafeNet** team! Please follow this guide so all 3 team members can build and fix modules in parallel without breaking the live deployment or causing merge conflicts.

> **Golden Rule:** **Never push directly to `main`.** Render auto-deploys `main`, so every change must go through a feature branch and a Pull Request (PR).

---

## 1. Repository Structure & Ownership

To minimize merge conflicts, coordinate tasks by folder:

| Folder | Module | Notes |
|---|---|---|
| `backend/src/` | Node.js / Express 5 / Socket.io API & DB config | Auto-deploys to Render on merge to `main` |
| `backend/public/` | Police / Admin Command Center web dashboard | Served directly by the backend (`index.html`, `dashboard.html`) |
| `victim-app/` | React Native (Expo SDK 51) Victim SOS App | Points to `https://crowd-backend-mj99.onrender.com` |
| `volunteer-app/` | React Native (Expo SDK 51) Volunteer App | Points to `https://crowd-backend-mj99.onrender.com` |

---

## 2. First-Time Setup

```powershell
git clone https://github.com/mohammedyaseen-46/crowd-safenet.git
cd crowd-safenet
```

### Mobile Apps (`victim-app/` or `volunteer-app/`)
You do **not** need any `.env` file or database credentials to work on the mobile apps — both already connect to the live backend at `https://crowd-backend-mj99.onrender.com`.

```powershell
cd victim-app   # or volunteer-app
npm install
npx expo start --tunnel -c
```

### Backend (`backend/` — only if running locally)
1. Install dependencies:
   ```powershell
   cd backend
   npm install
   ```
2. Create `backend/.env` locally (**never commit this file!**) with:
   ```env
   PORT=5001
   DB_URL=<request-from-repo-lead>
   JWT_SECRET=<your-local-or-shared-secret>
   NODE_ENV=development
   ```
3. Start the server:
   ```powershell
   npm run dev
   ```
   - Login Page: `http://localhost:5001`
   - Health Check: `http://localhost:5001/health`

*(The backend automatically runs safe idempotent schema checks via `src/config/ensureSchema.js` on startup.)*

---

## 3. Daily Git Workflow

Follow these steps for **every** bug fix or feature:

```powershell
# 1. Always sync with the latest main branch first
git checkout main
git pull origin main

# 2. Create a new branch for your task
git checkout -b feat/your-task-name
# (use fix/..., feat/..., docs/..., or chore/...)

# 3. Work on your assigned folder, then stage and commit
git status
git add .
git commit -m "feat(victim-app): short description of what changed"

# 4. Push your branch (NOT main)
git push -u origin feat/your-task-name
```

5. Go to GitHub and open a **Pull Request (PR)** from your branch into **`main`**.
6. Wait for the repo lead to review and merge. After it's merged, switch back to `main` and run `git pull origin main` before starting your next task.

---

## 4. Commit Message Convention

Use clear, short prefixes so everyone understands the history:
- `feat(scope):` — new feature (e.g., `feat(dashboard): add route polyline`)
- `fix(scope):` — bug fix (e.g., `fix(volunteer-app): fix navigation coordinates`)
- `docs:` — documentation (e.g., `docs: update README`)
- `chore:` — config/dependency cleanup

---

## 5. Rules & Security Checklist

- **Never commit secrets:** Do not commit `.env`, API keys, keystores (`.jks`), or database passwords.
- **Keep `main` protected:** Require a PR before merging (`Settings -> Branches`).
- **One task = one branch:** Keep PRs small and focused on one bug or feature so reviews are quick.
- **Check before opening a PR:**
  - [ ] Pulled latest `main` before branching
  - [ ] Only touched files relevant to your assigned task
  - [ ] No `.env`, `node_modules/`, or temporary debug files staged (`git status`)
  - [ ] Briefly describe what you changed and how you tested it in the PR description

---

## 6. Helpful Links

- **Live Backend / Admin Login:** https://crowd-backend-mj99.onrender.com
- **Health Check:** https://crowd-backend-mj99.onrender.com/health
- **Use GitHub Issues** to assign and track bugs/features across the team.

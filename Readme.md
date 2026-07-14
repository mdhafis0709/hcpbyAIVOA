# Log HCP Interaction Copilot

A **React + Vite** frontend paired with a **FastAPI** backend that extracts details from natural‑language descriptions of HCP meetings and stores the interaction records in MongoDB.

---

## 📦 Prerequisites

- **Node.js** (v18 or later) – for the frontend.
- **Python** (3.10+) – for the backend.
- **MongoDB** – a running instance (local or cloud).  You need a connection string that can be accessed from the backend.
- **Git** – optional, for cloning the repository.

---

## 🗂️ Repository layout
```
loghcp/                     # repository root
├─ loghcpfrontend/          # React + Vite SPA
│   ├─ src/                # source files
│   ├─ vite.config.ts      # dev proxy (localhost → 8000)
│   └─ package.json
├─ loghcpbackend/           # FastAPI backend
│   ├─ main.py             # API entry point
│   ├─ db.py               # MongoDB helper
│   ├─ .env                # environment variables
│   └─ requirements.txt
└─ README.md                # <-- this file
```

---

## 🚀 Quick start (local development)

### 1. Clone the repo (if you haven’t already)
```bash
git clone https://github.com/mdhafis0709/hcpbyAIVOA.git
cd loghcp
```

### 2. Set up the **backend**
```bash
cd loghcpbackend
# Create a virtual environment (recommended)
python -m venv venv
# Activate it
# Windows:
venv\Scripts\activate
# macOS/Linux:
source venv/bin/activate
# Install dependencies
pip install -r requirements.txt
```
Create a **.env** file in `loghcpbackend/` with your MongoDB connection string:
```env
MONGODB_URL=mongodb+srv://<user>:<pwd>@<cluster>.mongodb.net/<db>?retryWrites=true&w=majority
GROQ_API_KEY=   # add your Groq API key
```
> **Tip:** If you run MongoDB locally, the URL may look like `mongodb://localhost:27017/hcp_database`.

Start the FastAPI server:
```bash
uvicorn main:app --reload
```
You should see:
```
INFO: Uvicorn running on http://127.0.0.1:8000
```
The API docs are available at `http://127.0.0.1:8000/docs`.

### 3. Set up the **frontend**
```bash
cd ../loghcpfrontend
npm install
```
Open `src/apiConfig.ts` and make sure the base URL points to your backend. For local development you can leave it empty – Vite’s proxy (defined in `vite.config.ts`) will forward `/api` calls to `http://127.0.0.1:8000`:
```ts
export const API_BASE_URL = ""; // local backend – proxy handles it
```
Start the dev server:
```bash
npm run dev
```
The app will be served at `http://localhost:5174` (Vite picks the next free port if 5173 is busy).

---

## 📚 How it works
- **Frontend** sends a POST request to `/api/interactions` when the SSE stream indicates the form has been submitted. A guard (`hasSubmitted` state) makes sure the POST happens only once per interaction.
- **Backend** receives the payload, stores it in MongoDB via `save_interaction`, and returns the saved document (including its `_id`).
- The **History** tab fetches data from `/api/interactions` and displays all saved records.

---

## 🔧 Common pitfalls & fixes
| Issue | Fix |
|-------|-----|
| **Port conflict** (Vite shows *Port 5173 is in use*) | Vite automatically falls back to the next free port (e.g., `5174`). Just use the URL printed in the console.
| **CORS errors** | The backend already enables `allow_origins=["*"]` via `CORSMiddleware`.
| **MongoDB connection fails** | Verify `MONGODB_URL` in `.env` is correct and reachable from the backend process.
| **Duplicate records** | The frontend now tracks a `hasSubmitted` flag and only posts once per interaction.
| **Live vs. local backend** | Change `API_BASE_URL` in `src/apiConfig.ts` to the live URL (`https://loghcpbackend.onrender.com`) for production, or leave it empty for local development.

---

## 🎨 Styling & Design
The UI uses a dark‑mode glassmorphism style with subtle hover animations and Tailwind‑like utility classes (implemented via custom CSS). Feel free to tweak `src/index.css` or add new components.

---

## 🧪 Testing
You can quickly verify the end‑to‑end flow:
1. Open the app in the browser.
2. Type a natural‑language description, e.g.:
   > "Today I met Dr. Sarah Smith, we discussed Cardiology and I gave her Metformin."
3. Press **Enter** – the assistant will fill the form.
4. Click **🚀 Submit Form** (or trigger the auto‑submit tag). The interaction should appear under the **Logged Interactions** tab.
5. Refresh the page – the entry persists (pulled from MongoDB).

---

## 📦 Production build
```bash
# Frontend
npm run build   # creates a static bundle in ./dist
# Backend – you can serve the compiled bundle with any static file server or host the API separately.
```
Deploy the backend to a platform of choice (e.g., Render, Fly.io, Railway) and update `src/apiConfig.ts` to point to the deployed URL.

---

## 🌐 Live Demo

**Frontend:** https://loghcpfrontend.onrender.com/

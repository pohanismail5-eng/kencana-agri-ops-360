# 🌴 Kencana Agri-Ops 360
**Integrated Estate & Engineering Monitoring Dashboard** — portfolio prototype for Management Trainee (MT) Estate & MT Engineering roles in palm oil plantations and mills.

Static frontend (GitHub Pages) + real-time multi-user sync via **Firebase Realtime Database**, with an automatic **demo fallback** (`localStorage` + `BroadcastChannel` + seed data + live simulator) so it works the moment you open `index.html`.

## 1. Business problem solved
| Bottleneck | How the dashboard helps |
|---|---|
| **Restan (uncollected FFB)** is discovered late, causing high FFA & lost oil | Per-block restan tracking; auto priority flag for restan > 24 h; KPI turns red above 50 janjang |
| **Warehouse stock-outs** of fertilizer, herbicide, diesel | Real-time stock opname with min-threshold bars and low-stock alerts |
| **Tractor / heavy equipment downtime** | Fleet readiness %, HM tracking, service estimates, breakdown alerts |
| **Oil losses** in pressing station not tied to process parameters | Screw press pressure vs oil losses correlation chart, 1.80% threshold |
| **CPO tank quality risk** (viscosity / overheating) | IoT-style tank gauges; anomaly when temp < 50 °C or > 60 °C |
| Paper reports & delayed information | Mobile-first input portal; every submit updates all open dashboards instantly |

## 2. Architecture
```
index.html            Tailwind (CDN) UI, 4 views, Chart.js, FontAwesome
style.css            Theme, pulse animations, tables, print styles
firebase-config.js Data layer: Firebase (modular SDK v10, CDN) OR local fallback; seed data
app.js                State, onValue-style listeners, KPIs, charts, forms, IoT simulator
```
- `AgriDB` exposes `subscribe / push / set / update / remove / reset`; the app never touches Firebase directly, so both backends behave identically.
- On first run with Firebase, the empty database is seeded automatically.
- Demo mode syncs across browser tabs on the same device through `BroadcastChannel`.
- All user text is HTML-escaped; all inputs are range-validated (e.g. stock-out cannot exceed stock, HM cannot go backwards).

## 3. Deploy on GitHub Pages (3 steps)
1. Create a GitHub repository and push these files (semua file di root: `index.html`, `app.js`, `firebase-config.js`, `style.css`, `tailwind.css`, `chart.umd.min.js`, `README.md`).
2. Repo → **Settings → Pages** → Source: *Deploy from a branch* → `main` / `(root)` → Save.
3. Open `https://<username>.github.io/<repo>/` (ready in ~1 minute).

Locally: just double-click `index.html` (no build step needed).

## 4. Connect free Firebase Realtime Database (24/7 global sync)
1. [console.firebase.google.com](https://console.firebase.google.com) → **Add project** (Spark/free plan).
2. **Build → Realtime Database → Create Database** (choose Singapore `asia-southeast1`). Start in *test mode*.
3. **Project settings → Your apps → Web (`</>`)** → copy the `firebaseConfig`.
4. Paste `apiKey`, `databaseURL`, `projectId`, etc. into `FIREBASE_CONFIG` in `firebase-config.js`, commit & push.
5. The badge turns to `● LIVE SYNC: FIREBASE`. Open on two devices and submit a form to see it sync.

> ⚠️ **Security:** test mode rules are open to anyone. For a public portfolio demo that is acceptable short-term; afterwards restrict it, e.g. enable Firebase Authentication, and set rules such as `".read": true, ".write": "auth != null"`. Also consider Firebase App Check and API-key restrictions to your GitHub Pages domain.
>
> The "Reset Data Demo" button and the simulator write to the shared database — turn them off / remove them in a real deployment.

## 5. Using the app
- **Executive Overview** — 4 KPIs, production trend, pressure vs oil-loss chart, live alert ticker.
- **MT Estate** — harvest/restan table (filter by Afdeling, "Tandai Terkirim" action), stock opname.
- **MT Teknik** — fleet table with service estimates, CPO tank gauges, pressing control log.
- **Field Input Portal** — Panen, Mutasi Gudang, Log Teknis (pressing / unit HM & status / tank telemetry).
- **Simulate Live Field Data** (header) — streams realistic sensor/harvest updates every 5 s.

## 6. Extending to real IoT
An ESP32 can write straight to the same database via the Firebase REST API (`PUT/POST https://<db>.firebasedatabase.app/press.json`) with `{ts, temp, pressure, oil}` — the dashboard will pick it up with no code change.

*All data is illustrative.*

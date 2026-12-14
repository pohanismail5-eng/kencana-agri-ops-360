/* =====================================================================
   Kencana Agri-Ops 360 — Lapisan Data
   ---------------------------------------------------------------------
   Menyediakan window.AgriDB dengan API sederhana:
     AgriDB.ready                    -> Promise (selesai saat backend dipilih)
     AgriDB.mode                     -> 'firebase' | 'local'
     AgriDB.subscribe(path, cb)      -> fungsi berhenti berlangganan
     AgriDB.push(path, nilai)        -> Promise<kunci>
     AgriDB.set(path, nilai)         -> Promise
     AgriDB.update(path, sebagian)   -> Promise (penggabungan dangkal)
     AgriDB.remove(path)             -> Promise
     AgriDB.reset()                  -> Promise (kembalikan data awal)
     AgriDB.wibDate(ts)              -> 'YYYY-MM-DD' zona waktu WIB

   CARA MENGAKTIFKAN FIREBASE (sinkronisasi global 24 jam):
   1. Firebase Console -> Tambah proyek -> Build -> Realtime Database -> Buat.
   2. Setelan proyek -> Aplikasi Anda -> Web (</>) -> salin konfigurasinya.
   3. Tempel nilainya di bawah. Selesai. Jika dikosongkan, aplikasi berjalan
      dalam MODE SIMULASI DEMO (localStorage + BroadcastChannel antar-tab).
   ===================================================================== */
(function () {
  'use strict';

  // >>>>>>>>>>>>>>>>>>>>  TEMPEL KONFIGURASI FIREBASE ANDA DI SINI  <<<<<<<<<<<<<<<<<<<<
  const FIREBASE_CONFIG = {
    apiKey: "",                // contoh: "AIzaSy...."
    authDomain: "",            // contoh: "your-project.firebaseapp.com"
    databaseURL: "",           // contoh: "https://your-project-default-rtdb.asia-southeast1.firebasedatabase.app"
    projectId: "",             // contoh: "your-project"
    storageBucket: "",
    messagingSenderId: "",
    appId: ""
  };
  // >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>

  const FIREBASE_SDK_VERSION = '10.12.2';
  const LS_KEY = 'kencana_agri_ops_v2';
  const BC_NAME = 'kencana_agri_ops_channel';

  const isConfigured = !!(FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.databaseURL);

  /* ---------------------------- helpers ---------------------------- */
  function wibDate(ts) {
    return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
  }
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function clone(v) {
    return v === undefined || v === null ? null : JSON.parse(JSON.stringify(v));
  }
  function rnd(min, max) { return min + Math.random() * (max - min); }
  function rndInt(min, max) { return Math.floor(rnd(min, max + 1)); }
  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('Waktu tunggu Firebase habis')), ms))
    ]);
  }

  /* ------------------------- seed data ------------------------- */
  const AFD_BLOCKS = {
    'Afd. I': ['A01', 'A02', 'A03', 'A04', 'A05'],
    'Afd. II': ['B01', 'B02', 'B03', 'B04', 'B05'],
    'Afd. III': ['C01', 'C02', 'C03', 'C04', 'C05'],
    'Afd. IV': ['D01', 'D02', 'D03', 'D04', 'D05']
  };
  const AFD_MANDOR = {
    'Afd. I': 'Sutrisno',
    'Afd. II': 'Bambang H.',
    'Afd. III': 'Ahmad Fauzi',
    'Afd. IV': 'Yohanes Lumban'
  };

  function buildSeed() {
    const now = Date.now();
    const DAY = 86400000;
    const seed = { harvest: {}, stock: {}, stockLog: {}, fleet: {}, press: {}, tanks: {} };
    const afds = Object.keys(AFD_BLOCKS);

    // ---- Harvest history: 6 previous days (all delivered) ----
    for (let d = 6; d >= 1; d--) {
      afds.forEach((afd, ai) => {
        const blocks = AFD_BLOCKS[afd];
        const n = rndInt(2, 3);
        for (let k = 0; k < n; k++) {
          const kg = rndInt(11000, 22000);
          const ts = now - d * DAY - rndInt(0, 5) * 3600000 - ai * 60000 - k * 120000;
          seed.harvest['h' + d + ai + k] = {
            ts, date: wibDate(ts), afd, blok: blocks[(d + k + ai) % blocks.length],
            mandor: AFD_MANDOR[afd], pemanen: rndInt(14, 22), kg,
            brondol: Math.round(kg * rnd(0.025, 0.04)), restanJjg: 0,
            status: 'Terkirim ke PKS'
          };
        }
      });
    }

    // ---- Harvest today ----
    const today = wibDate(now);
    afds.forEach((afd, ai) => {
      const blocks = AFD_BLOCKS[afd];
      for (let k = 0; k < 2; k++) {
        const kg = rndInt(7500, 13500);
        const ts = now - (ai * 25 + k * 70 + 15) * 60000;
        seed.harvest['t' + ai + k] = {
          ts, date: today, afd, blok: blocks[(ai + k) % blocks.length],
          mandor: AFD_MANDOR[afd], pemanen: rndInt(14, 22), kg,
          brondol: Math.round(kg * rnd(0.025, 0.04)), restanJjg: 0,
          status: 'Terkirim ke PKS'
        };
      }
    });
    // Restan records: one older than 24h (priority alert), one recent
    const tsOld = now - 30 * 3600000;
    seed.harvest['r-old'] = {
      ts: tsOld, date: wibDate(tsOld), afd: 'Afd. III', blok: 'C04', mandor: AFD_MANDOR['Afd. III'],
      pemanen: 16, kg: 9800, brondol: 310, restanJjg: 58, status: 'Restan di TPH'
    };
    const tsNew = now - 4 * 3600000;
    seed.harvest['r-new'] = {
      ts: tsNew, date: wibDate(tsNew), afd: 'Afd. II', blok: 'B03', mandor: AFD_MANDOR['Afd. II'],
      pemanen: 18, kg: 7400, brondol: 240, restanJjg: 34, status: 'Restan di TPH'
    };

    // ---- Warehouse stock ----
    seed.stock = {
      npk:      { name: 'Pupuk NPK',               unit: 'Sak',   qty: 640,  min: 300,  max: 1200 },
      urea:     { name: 'Pupuk Urea',              unit: 'Sak',   qty: 180,  min: 250,  max: 900 },
      glifosat: { name: 'Herbisida Glifosat',      unit: 'Liter', qty: 420,  min: 200,  max: 800 },
      solar:    { name: 'Solar/Bio-Solar Traksi',  unit: 'Liter', qty: 5200, min: 2000, max: 10000 }
    };
    const logs = [
      ['npk', 'Barang Keluar', 120, 'Kerani Gudang Afd. I', 9],
      ['solar', 'Barang Keluar', 800, 'Kerani Gudang Afd. II', 6],
      ['urea', 'Barang Keluar', 150, 'Kerani Gudang Afd. IV', 4],
      ['glifosat', 'Barang Masuk', 200, 'Kerani Gudang Pusat', 2]
    ];
    logs.forEach((l, i) => {
      seed.stockLog['s' + i] = { ts: now - l[4] * 3600000, item: l[0], type: l[1], qty: l[2], by: l[3] };
    });

    // ---- Fleet ----
    const fl = (name, type, hm, status, next) => ({ name, type, hm, status, nextServiceHM: next, ts: now });
    seed.fleet = {
      'TR-JD-01': fl('Traktor John Deere 5075E', 'Traktor', 4820, 'Siap Operasi', 4950),
      'TR-JD-02': fl('Traktor John Deere 5075E', 'Traktor', 5310, 'Perawatan Berkala', 5300),
      'EX-KM-01': fl('Ekskavator Komatsu PC200', 'Ekskavator', 8765, 'Siap Operasi', 8900),
      'EX-KM-02': fl('Ekskavator Komatsu PC200', 'Ekskavator', 9120, 'Rusak / Perbaikan', 9150),
      'DT-MF-01': fl('Truk Dump Mitsubishi Fuso', 'Truk Dump', 12480, 'Siap Operasi', 12500),
      'DT-MF-02': fl('Truk Dump Mitsubishi Fuso', 'Truk Dump', 11205, 'Siap Operasi', 11400),
      'GR-CT-01': fl('Motor Grader Caterpillar 120K', 'Motor Grader', 6390, 'Siap Operasi', 6500)
    };

    // ---- Pressing station readings: 24 readings, every 10 min ----
    let temp = 93, pres = 45;
    for (let i = 23; i >= 0; i--) {
      temp = Math.min(100, Math.max(86, temp + rnd(-2, 2)));
      pres = Math.min(56, Math.max(34, pres + rnd(-3, 3)));
      const oil = Math.min(2.4, Math.max(1.0, 1.55 - (pres - 45) * 0.025 + rnd(-0.12, 0.12)));
      seed.press['p' + String(100 - i)] = {
        ts: now - i * 600000, temp: +temp.toFixed(1), pressure: +pres.toFixed(1), oil: +oil.toFixed(2)
      };
    }

    // ---- CPO tanks ----
    seed.tanks = {
      'T-01': { name: 'Tangki Timbun CPO 1', capacityTon: 1000, maxCm: 1200, level: 820, temp: 56.5, ts: now },
      'T-02': { name: 'Tangki Timbun CPO 2', capacityTon: 1000, maxCm: 1200, level: 545, temp: 48.6, ts: now }
    };
    return seed;
  }

  /* ----------------------- LOCAL (demo) adapter ----------------------- */
  function createLocalAdapter() {
    let data = null;
    let persist = true;
    try {
      data = JSON.parse(localStorage.getItem(LS_KEY));
    } catch (e) { data = null; }
    if (!data || !data.fleet || !data.harvest) {
      data = buildSeed();
      save();
    }
    const listeners = [];
    let bc = null;
    try { if ('BroadcastChannel' in window) bc = new BroadcastChannel(BC_NAME); } catch (e) { bc = null; }

    function save() {
      if (!persist) return;
      try { localStorage.setItem(LS_KEY, JSON.stringify(data)); } catch (e) { persist = false; }
    }
    function parts(path) { return String(path).split('/').filter(Boolean); }
    function getAt(path) {
      let n = data;
      for (const p of parts(path)) {
        if (n === null || typeof n !== 'object') return null;
        n = n[p];
      }
      return n === undefined ? null : n;
    }
    function setAt(path, val) {
      const ps = parts(path);
      if (!ps.length) { data = val || {}; return; }
      let n = data;
      for (let i = 0; i < ps.length - 1; i++) {
        if (typeof n[ps[i]] !== 'object' || n[ps[i]] === null) n[ps[i]] = {};
        n = n[ps[i]];
      }
      const last = ps[ps.length - 1];
      if (val === null || val === undefined) delete n[last]; else n[last] = clone(val);
    }
    function notify() {
      listeners.forEach(l => { try { l.cb(clone(getAt(l.path))); } catch (e) { console.warn(e); } });
    }
    function reloadFromStorage() {
      try {
        const d = JSON.parse(localStorage.getItem(LS_KEY));
        if (d) { data = d; notify(); }
      } catch (e) { /* ignore */ }
    }
    function commit() {
      save(); notify();
      if (bc) bc.postMessage('sync');
    }
    if (bc) bc.onmessage = reloadFromStorage;
    window.addEventListener('storage', e => { if (e.key === LS_KEY) reloadFromStorage(); });

    return {
      mode: 'local',
      subscribe(path, cb) {
        const l = { path, cb };
        listeners.push(l);
        setTimeout(() => cb(clone(getAt(path))), 0);
        return () => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
      },
      async push(path, val) { const key = uid(); setAt(path + '/' + key, val); commit(); return key; },
      async set(path, val) { setAt(path, val); commit(); },
      async update(path, partial) {
        const cur = getAt(path) || {};
        setAt(path, Object.assign({}, cur, partial)); commit();
      },
      async remove(path) { setAt(path, null); commit(); },
      async reset() { data = buildSeed(); commit(); }
    };
  }

  /* ----------------------- FIREBASE adapter ----------------------- */
  async function createFirebaseAdapter() {
    const base = 'https://www.gstatic.com/firebasejs/' + FIREBASE_SDK_VERSION + '/';
    const [appM, dbM] = await Promise.all([
      import(base + 'firebase-app.js'),
      import(base + 'firebase-database.js')
    ]);
    const app = appM.initializeApp(FIREBASE_CONFIG);
    const db = dbM.getDatabase(app);
    const snap = await withTimeout(dbM.get(dbM.ref(db, '/')), 8000);
    if (!snap.exists()) await withTimeout(dbM.set(dbM.ref(db, '/'), buildSeed()), 8000);

    return {
      mode: 'firebase',
      subscribe(path, cb) {
        return dbM.onValue(dbM.ref(db, path), s => cb(s.val()), err => console.warn('Pendengar Firebase:', err.message));
      },
      async push(path, val) {
        const r = dbM.push(dbM.ref(db, path));
        await dbM.set(r, val);
        return r.key;
      },
      set: (path, val) => dbM.set(dbM.ref(db, path), val),
      update: (path, partial) => dbM.update(dbM.ref(db, path), partial),
      remove: path => dbM.remove(dbM.ref(db, path)),
      reset: () => dbM.set(dbM.ref(db, '/'), buildSeed())
    };
  }

  /* ----------------------------- bootstrap ----------------------------- */
  let impl = null;
  const AgriDB = {
    mode: 'local',
    isConfigured,
    wibDate,
    AFD_BLOCKS,
    AFD_MANDOR,
    subscribe: (p, cb) => impl.subscribe(p, cb),
    push: (p, v) => impl.push(p, v),
    set: (p, v) => impl.set(p, v),
    update: (p, v) => impl.update(p, v),
    remove: p => impl.remove(p),
    reset: () => impl.reset(),
    ready: null
  };

  AgriDB.ready = (async function init() {
    if (isConfigured) {
      try {
        impl = await createFirebaseAdapter();
      } catch (err) {
        console.warn('Firebase tidak tersedia, beralih ke mode simulasi demo:', err.message);
        impl = createLocalAdapter();
      }
    } else {
      impl = createLocalAdapter();
    }
    AgriDB.mode = impl.mode;
    return impl.mode;
  })();

  window.AgriDB = AgriDB;
})();

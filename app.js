'use strict';

/* =================================================================
   Momentum – träningslogg, recept och inköpslista (PWA)
   -----------------------------------------------------------------
   All data sparas lokalt i telefonen (IndexedDB). Ingen server,
   inget konto. Backup görs med Exportera/Importera under "Mer".

   Datastruktur (SCHEMA_VERSION 2):
     exercise: { id, name, archived, createdAt }
     template: { id, name, order, createdAt,
                 items: [{ exerciseId, sets, reps, alternates: [exerciseId] }] }
     workout:  { id, templateId, name, startedAt, finishedAt, note,
                 exercises: [{ exerciseId, target: { sets, reps } | null, alternates,
                               sets: [{ weight, reps, done, doneAt }] }] }
     recipe (egna): { id, name, category, servings, time, tags, steps, nutrition,
                      ingredients: [{ amount, unit, name, section }] }
     meta.food: { plan: [{ id, recipeId, portions }], checked: { nyckel: true },
                  extras: [{ id, name, section, checked }], favorites: [receptId] }

   Ändras strukturen: höj SCHEMA_VERSION och lägg till ett steg i
   migrateData() – då uppgraderas gammal data (och gamla backupfiler)
   automatiskt och inget försvinner.
   ================================================================= */

const APP_VERSION = '1.1.0';
const SCHEMA_VERSION = 2;
const DB_NAME = 'momentum';
const DB_VERSION = 2;
const DATA_STORES = ['exercises', 'templates', 'workouts', 'recipes'];
const DEFAULT_SETTINGS = { restSeconds: 120, bodyWeight: null, kcalGoal: null, avoid: ['valnöt'] };
const REST_OPTIONS = [0, 60, 90, 120, 150, 180, 240, 300];
const BACKUP_REMIND_DAYS = 14;
const PROTEIN_PER_KG = 1.8;

const emptyFood = () => ({ plan: [], checked: {}, extras: [], favorites: [] });

/* ---------- Små hjälpfunktioner ---------- */

const $ = (sel, root = document) => root.querySelector(sel);

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function uid() {
  if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

function parseWeight(str) {
  const s = String(str ?? '').trim().replace(',', '.');
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 2000) return null;
  return Math.round(n * 100) / 100;
}

function parseReps(str) {
  const s = String(str ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  const n = parseInt(s, 10);
  return n > 1000 ? null : n;
}

function parseNum(str) {
  const s = String(str ?? '').trim().replace(',', '.');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function fmtNum(n) {
  if (n === null || n === undefined || n === '' || !Number.isFinite(Number(n))) return '';
  return String(Math.round(Number(n) * 100) / 100).replace('.', ',');
}

function fmtInt(n) {
  return Math.round(n).toLocaleString('sv-SE');
}

function cap(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

const lower = (s) => String(s ?? '').trim().toLocaleLowerCase('sv');

function clampInt(x, min, max, fallback) {
  const n = Math.round(Number(x));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/* ---------- Datum & tid ---------- */

const DF_DAY = new Intl.DateTimeFormat('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' });
const DF_DAY_YEAR = new Intl.DateTimeFormat('sv-SE', { day: 'numeric', month: 'short', year: 'numeric' });
const DF_LONG = new Intl.DateTimeFormat('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' });
const DF_TIME = new Intl.DateTimeFormat('sv-SE', { hour: '2-digit', minute: '2-digit' });
const DF_MONTH = new Intl.DateTimeFormat('sv-SE', { month: 'long', year: 'numeric' });
const DAY_MS = 86400000;

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfWeek(ts) {
  const d = new Date(startOfDay(ts));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // måndag
  return d.getTime();
}

function fmtDay(ts) {
  const diff = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / DAY_MS);
  if (diff === 0) return 'idag';
  if (diff === 1) return 'igår';
  const d = new Date(ts);
  const f = d.getFullYear() === new Date().getFullYear() ? DF_DAY : DF_DAY_YEAR;
  return f.format(d).replace(/\.$/, '');
}

function fmtTime(ts) {
  return DF_TIME.format(new Date(ts));
}

function fmtDuration(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

function fmtClock(totalSec) {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

function toDateInput(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* =================================================================
   Databas (IndexedDB)
   ================================================================= */

const DB = {
  conn: null,
  ok: false,        // false = inget sparas (t.ex. privat läge eller läsfel)
  error: null,

  open() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('IndexedDB stöds inte'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = req.result;
        // Varje steg körs bara en gång. Nya steg läggs till nedanför – ta aldrig bort gamla.
        if (event.oldVersion < 1) {
          db.createObjectStore('exercises', { keyPath: 'id' });
          db.createObjectStore('templates', { keyPath: 'id' });
          db.createObjectStore('workouts', { keyPath: 'id' });
          db.createObjectStore('meta');
        }
        if (event.oldVersion < 2) {
          db.createObjectStore('recipes', { keyPath: 'id' });
        }
      };
      let blockedTimer = null;
      req.onsuccess = () => {
        clearTimeout(blockedTimer);
        this.conn = req.result;
        // En nyare version av appen (t.ex. i en annan flik) vill uppgradera databasen:
        // släpp den direkt och be om omladdning i stället för att blockera.
        this.conn.onversionchange = () => {
          this.conn.close();
          this.ok = false;
          toast('Appen har uppdaterats – ladda om sidan.', 'error');
        };
        this.ok = true;
        resolve();
      };
      req.onerror = () => { clearTimeout(blockedTimer); reject(req.error); };
      // "blocked" betyder att en gammal flik fortfarande håller databasen. Vänta en stund innan vi ger upp.
      req.onblocked = () => {
        clearTimeout(blockedTimer);
        blockedTimer = setTimeout(() => reject(new Error('Databasen är upptagen. Stäng andra flikar med appen och öppna igen.')), 5000);
      };
    });
  },

  getAll(store) {
    return new Promise((resolve, reject) => {
      const req = this.conn.transaction(store).objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  },

  getMeta() {
    return new Promise((resolve, reject) => {
      const out = {};
      const req = this.conn.transaction('meta').objectStore('meta').openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          out[cursor.key] = cursor.value;
          cursor.continue();
        } else {
          resolve(out);
        }
      };
      req.onerror = () => reject(req.error);
    });
  },

  // ops: [{ store, type: 'put' | 'delete' | 'clear', value, key }]
  write(ops) {
    if (!this.ok) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const names = [...new Set(ops.map((o) => o.store))];
      const tx = this.conn.transaction(names, 'readwrite');
      for (const op of ops) {
        const st = tx.objectStore(op.store);
        if (op.type === 'put') {
          if (op.key !== undefined) st.put(op.value, op.key);
          else st.put(op.value);
        } else if (op.type === 'delete') {
          st.delete(op.key);
        } else if (op.type === 'clear') {
          st.clear();
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Sparningen avbröts'));
    });
  },

  replaceAll(data) {
    const ops = DATA_STORES.map((store) => ({ store, type: 'clear' }));
    for (const store of DATA_STORES) {
      for (const value of data[store]) ops.push({ store, type: 'put', value });
    }
    ops.push({ store: 'meta', type: 'put', key: 'schemaVersion', value: SCHEMA_VERSION });
    ops.push({ store: 'meta', type: 'put', key: 'settings', value: data.settings });
    ops.push({ store: 'meta', type: 'put', key: 'food', value: data.food });
    return this.write(ops);
  }
};

function persist(ops) {
  return DB.write(ops).catch((err) => {
    console.error(err);
    toast('Kunde inte spara! ' + (err && err.message ? err.message : ''), 'error');
  });
}

const putRec = (store, value) => persist([{ store, type: 'put', value }]);
const delRec = (store, key) => persist([{ store, type: 'delete', key }]);
const setMeta = (key, value) => persist([{ store: 'meta', type: 'put', key, value }]);
const saveFood = () => setMeta('food', state.food);
const saveSettings = () => setMeta('settings', state.settings);

// Fördröjd sparning medan man skriver (sparar 0,4 s efter sista knapptryck)
const pendingSaves = new Map();

function saveSoon(store, obj) {
  const key = store + ':' + obj.id;
  const prev = pendingSaves.get(key);
  if (prev) clearTimeout(prev.timer);
  pendingSaves.set(key, {
    store,
    obj,
    timer: setTimeout(() => {
      pendingSaves.delete(key);
      putRec(store, obj);
    }, 400)
  });
}

function saveNow(store, obj) {
  cancelSave(store, obj.id);
  return putRec(store, obj);
}

function cancelSave(store, id) {
  const key = store + ':' + id;
  const prev = pendingSaves.get(key);
  if (prev) clearTimeout(prev.timer);
  pendingSaves.delete(key);
}

function flushSaves() {
  for (const [key, p] of pendingSaves) {
    clearTimeout(p.timer);
    pendingSaves.delete(key);
    putRec(p.store, p.obj);
  }
}

function dropPendingSaves() {
  pendingSaves.forEach((p) => clearTimeout(p.timer));
  pendingSaves.clear();
}

/* =================================================================
   Butiksavdelningar & ingredienser
   ================================================================= */

const SECTIONS = [
  ['frukt', 'Frukt & grönt'],
  ['brod', 'Bröd'],
  ['kott', 'Kött, fågel & fisk'],
  ['mejeri', 'Mejeri, ost & ägg'],
  ['skafferi', 'Skafferi'],
  ['kryddor', 'Kryddor & såser'],
  ['frys', 'Frys'],
  ['ovrigt', 'Övrigt'],
  ['bas', 'Basvaror – kolla om du har hemma']
];
const SECTION_KEYS = SECTIONS.map((s) => s[0]);

// Gissar butiksavdelning från namnet. Ordningen spelar roll (t.ex. "tonfisk" före "fisk").
const SECTION_WORDS = [
  ['skafferi', ['tonfisk', 'kokosmjölk', 'jordnötssmör', 'krossade tomater', 'tomatpuré', 'passata', 'majs', 'kikärt', 'bönor', 'linser']],
  ['frys', ['fryst', 'frysta', 'djupfryst']],
  ['bas', ['salt', 'peppar', 'olja', 'spiskummin', 'chilipulver', 'paprikapulver', 'kanel', 'oregano', 'timjan', 'curry',
    'garam masala', 'buljong', 'vinäger', 'kardemumma', 'lagerblad', 'vaniljsocker', 'bakpulver']],
  ['kryddor', ['soja', 'salsa', 'tacokrydda', 'currypasta', 'ketchup', 'senap', 'sriracha', 'sweet chili', 'tabasco', 'sås',
    'krydda', 'dressing', 'pesto', 'majonnäs']],
  ['kott', ['kyckling', 'kalkon', 'färs', 'nötkött', 'fläsk', 'gris', 'biff', 'entrecote', 'oxfilé', 'bacon', 'skinka', 'korv',
    'lax', 'torsk', 'fisk', 'räk', 'sej', 'köttbullar', 'kött', 'lamm', 'tofu', 'högrev']],
  ['mejeri', ['mjölk', 'ägg', 'kvarg', 'skyr', 'yoghurt', 'fil', 'keso', 'grädde', 'crème fraiche', 'creme fraiche', 'smör',
    'ost', 'feta', 'mozzarella', 'halloumi', 'parmesan', 'cottage', 'kesella']],
  ['skafferi', ['ris', 'pasta', 'spaghetti', 'makaroner', 'nudlar', 'havre', 'müsli', 'granola', 'quinoa', 'bulgur', 'couscous',
    'mjöl', 'socker', 'honung', 'sirap', 'nötter', 'mandel', 'mandlar', 'cashew', 'jordnöt', 'frön', 'chia', 'kakao', 'russin',
    'konserv', 'gryn', 'flingor']],
  ['brod', ['bröd', 'tortilla', 'knäcke', 'pita', 'bagel', 'wrap', 'naan', 'fralla', 'limpa', 'tunnbröd']],
  ['frukt', ['lök', 'paprika', 'tomat', 'gurka', 'sallad', 'spenat', 'broccoli', 'morot', 'morötter', 'potatis', 'banan',
    'äpple', 'päron', 'citron', 'lime', 'avokado', 'ingefära', 'dill', 'persilja', 'koriander', 'basilika', 'svamp',
    'champinjon', 'zucchini', 'squash', 'blomkål', 'kål', 'purjo', 'selleri', 'bär', 'apelsin', 'mango', 'ananas',
    'druv', 'ruccola', 'sparris', 'rödbeta', 'chili', 'frukt', 'grönsak']],
  ['ovrigt', ['protein', 'kreatin']]
];

function guessSection(name) {
  const n = lower(name);
  for (const [section, words] of SECTION_WORDS) {
    if (words.some((w) => n.includes(w))) return section;
  }
  return 'ovrigt';
}

const UNIT_ALIASES = {
  kg: 'kg', g: 'g', gr: 'g', gram: 'g', hg: 'hg', l: 'l', liter: 'l', dl: 'dl', cl: 'cl', ml: 'ml',
  msk: 'msk', tsk: 'tsk', krm: 'krm', st: 'st', styck: 'st', burk: 'burk', burkar: 'burk', påse: 'påse', påsar: 'påse',
  förp: 'förp', förpackning: 'förp', förpackningar: 'förp', paket: 'paket', klyfta: 'klyfta', klyftor: 'klyfta',
  skiva: 'skiva', skivor: 'skiva', knippe: 'knippe', knippen: 'knippe', nypa: 'nypa', nypor: 'nypa',
  skopa: 'skopa', skopor: 'skopa', kruka: 'kruka', krukor: 'kruka'
};
const PLURAL = {
  burk: 'burkar', påse: 'påsar', klyfta: 'klyftor', skiva: 'skivor', skopa: 'skopor', knippe: 'knippen',
  nypa: 'nypor', kruka: 'krukor'
};
const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };

function parseAmount(s) {
  const t = s.trim();
  const mixed = t.match(/^(\d+)([½¼¾⅓⅔])$/);
  if (mixed) return Number(mixed[1]) + FRACTIONS[mixed[2]];
  if (FRACTIONS[t]) return FRACTIONS[t];
  const frac = t.match(/^(\d+)\/(\d+)$/);
  if (frac) return Number(frac[2]) ? Number(frac[1]) / Number(frac[2]) : null;
  return parseNum(t);
}

// "500 g kycklingfilé" → { amount: 500, unit: 'g', name: 'kycklingfilé', section: 'kott' }
function parseIngredientLine(line) {
  const t = String(line).trim().replace(/^[-•*]\s*/, '');
  if (!t) return null;
  const m = t.match(/^(\d+(?:[.,]\d+)?(?:\/\d+)?|\d*[½¼¾⅓⅔])\s*(.*)$/);
  if (!m || !m[2]) return { amount: null, unit: null, name: t.slice(0, 80), section: guessSection(t) };
  const amount = parseAmount(m[1]);
  let rest = m[2].trim();
  let unit = 'st';
  const um = rest.match(/^([a-zåäö]+)\.?\s+(.+)$/i);
  if (um && UNIT_ALIASES[um[1].toLowerCase()]) {
    unit = UNIT_ALIASES[um[1].toLowerCase()];
    rest = um[2].trim();
  }
  if (unit === 'hg') return { amount: amount * 100, unit: 'g', name: rest.slice(0, 80), section: guessSection(rest) };
  return { amount: amount > 0 ? amount : null, unit: amount > 0 ? unit : null, name: rest.slice(0, 80), section: guessSection(rest) };
}

function niceNum(n) {
  const whole = Math.floor(n + 1e-9);
  const frac = n - whole;
  const hit = [[0.25, '¼'], [0.5, '½'], [0.75, '¾'], [1 / 3, '⅓'], [2 / 3, '⅔']].find(([v]) => Math.abs(frac - v) < 0.02);
  if (hit) return (whole || '') + hit[1];
  return fmtNum(Math.round(n * 10) / 10);
}

// Mängd för receptvisning, t.ex. "600 g", "2 klyftor", "½"
function fmtQty(amount, unit) {
  if (amount == null) return '';
  let v = amount;
  let u = unit;
  if (u === 'g' || u === 'ml') {
    v = v >= 100 ? Math.round(v / 5) * 5 : v >= 10 ? Math.round(v) : Math.round(v * 10) / 10;
    if (u === 'g' && v >= 1000) { u = 'kg'; v = Math.round(v / 10) / 100; }
  } else if (u === 'kg' || u === 'l') {
    v = Math.round(v * 100) / 100;
  } else {
    v = Math.round(v * 12) / 12; // fjärdedelar och tredjedelar
  }
  const num = ['g', 'kg', 'ml', 'l', 'cl'].includes(u) ? fmtNum(v) : niceNum(v);
  if (!u || u === 'st') return num;
  return `${num} ${v > 1 && PLURAL[u] ? PLURAL[u] : u}`;
}

function ingredientToLine(ing) {
  if (ing.amount == null) return ing.name;
  const num = niceNum(ing.amount);
  return !ing.unit || ing.unit === 'st' ? `${num} ${ing.name}` : `${num} ${ing.unit} ${ing.name}`;
}

// Gör om till basenhet så att samma vara från flera recept kan läggas ihop
function toBase(amount, unit) {
  switch (unit) {
    case 'g': return ['g', amount];
    case 'kg': return ['g', amount * 1000];
    case 'hg': return ['g', amount * 100];
    case 'ml': return ['ml', amount];
    case 'cl': return ['ml', amount * 10];
    case 'dl': return ['ml', amount * 100];
    case 'l': return ['ml', amount * 1000];
    case 'krm': return ['tsk', amount / 5];
    case 'tsk': return ['tsk', amount];
    case 'msk': return ['tsk', amount * 3];
    default: return [unit || 'st', amount];
  }
}

function fmtShopQty(fam, v) {
  if (fam === 'g') {
    if (v >= 1000) return `${fmtNum(Math.round(v / 100) / 10)} kg`;
    return `${v >= 100 ? Math.round(v / 10) * 10 : Math.max(1, Math.round(v))} g`;
  }
  if (fam === 'ml') {
    if (v >= 1000) return `${fmtNum(Math.round(v / 100) / 10)} l`;
    if (v >= 50) return `${fmtNum(Math.round(v / 50) / 2)} dl`;
    return `${Math.max(1, Math.round(v))} ml`;
  }
  if (fam === 'tsk') {
    if (v >= 3) return `${niceNum(Math.max(0.5, Math.round((v / 3) * 2) / 2))} msk`;
    return `${niceNum(Math.max(0.5, Math.round(v * 2) / 2))} tsk`;
  }
  const n = Math.max(1, Math.ceil(v - 1e-9)); // hela förpackningar/styck i affären
  if (fam === 'st') return `${n} st`;
  return `${n} ${n > 1 && PLURAL[fam] ? PLURAL[fam] : fam}`;
}

/* =================================================================
   Migrering & kontroll av data
   ================================================================= */

function migrateData(data) {
  let v = Number(data.schemaVersion) || 1;
  if (v > SCHEMA_VERSION) {
    throw new Error(`Datan är från en nyare version av Momentum (format ${v}). Uppdatera appen först.`);
  }
  if (v < 2) {
    // v2: övningar i passmallar kan växla med andra övningar, plus recept, veckoplan och inköpslista
    for (const t of Array.isArray(data.templates) ? data.templates : []) {
      for (const it of Array.isArray(t.items) ? t.items : []) {
        if (!Array.isArray(it.alternates)) it.alternates = [];
      }
    }
    if (!Array.isArray(data.recipes)) data.recipes = [];
    if (!data.food || typeof data.food !== 'object') data.food = emptyFood();
    v = 2;
  }
  // Nästa ändring: if (v < 3) { ...; v = 3; }
  data.schemaVersion = v;
  return data;
}

function numOrNull(x) {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

const CATEGORIES = [['frukost', 'Frukost'], ['middag', 'Lunch & middag'], ['mellanmal', 'Mellanmål']];
const CATEGORY_LABEL = Object.fromEntries(CATEGORIES);
const TAGS = { mealprep: 'Meal prep', snabb: 'Snabb', vego: 'Vegetarisk' };

// Säkerställer rätt typer utan att kasta bort okända fält.
function normalizeData(data) {
  const arr = (x) => (Array.isArray(x) ? x : []);
  const hasId = (x) => x && typeof x === 'object' && (typeof x.id === 'string' || typeof x.id === 'number');

  const exercises = arr(data.exercises).filter(hasId).map((e) => ({
    ...e,
    id: String(e.id),
    name: String(e.name ?? 'Namnlös övning').slice(0, 80),
    archived: !!e.archived,
    createdAt: numOrNull(e.createdAt) ?? Date.now()
  }));

  const templates = arr(data.templates).filter(hasId).map((t, i) => ({
    ...t,
    id: String(t.id),
    name: String(t.name ?? 'Namnlöst pass').slice(0, 60),
    order: numOrNull(t.order) ?? i,
    items: arr(t.items).filter((it) => it && it.exerciseId != null).map((it) => ({
      ...it,
      exerciseId: String(it.exerciseId),
      sets: clampInt(numOrNull(it.sets) ?? 3, 1, 20, 3),
      reps: String(it.reps ?? '').slice(0, 12),
      alternates: arr(it.alternates).filter((a) => a != null).map(String)
    })),
    createdAt: numOrNull(t.createdAt) ?? Date.now()
  }));

  const workouts = arr(data.workouts).filter(hasId).map((w) => ({
    ...w,
    id: String(w.id),
    templateId: w.templateId != null ? String(w.templateId) : null,
    name: String(w.name ?? 'Pass').slice(0, 60),
    startedAt: numOrNull(w.startedAt) ?? Date.now(),
    finishedAt: numOrNull(w.finishedAt),
    note: String(w.note ?? ''),
    exercises: arr(w.exercises).filter((e) => e && e.exerciseId != null).map((e) => ({
      ...e,
      exerciseId: String(e.exerciseId),
      target: e.target && typeof e.target === 'object'
        ? { sets: numOrNull(e.target.sets) ?? 3, reps: String(e.target.reps ?? '') }
        : null,
      alternates: arr(e.alternates).filter((a) => a != null).map(String),
      sets: arr(e.sets).filter((s) => s && typeof s === 'object').map((s) => ({
        ...s,
        weight: numOrNull(s.weight),
        reps: numOrNull(s.reps),
        done: !!s.done,
        doneAt: numOrNull(s.doneAt)
      }))
    }))
  }));

  const recipes = arr(data.recipes).filter(hasId).map((r) => ({
    ...r,
    id: String(r.id),
    builtin: false,
    name: String(r.name ?? 'Namnlöst recept').slice(0, 80),
    category: CATEGORY_LABEL[r.category] ? r.category : 'middag',
    servings: clampInt(r.servings, 1, 50, 1),
    time: numOrNull(r.time),
    tags: arr(r.tags).filter((t) => TAGS[t]),
    ingredients: arr(r.ingredients).filter((i) => i && i.name).map((i) => ({
      amount: numOrNull(i.amount),
      unit: i.unit ? String(i.unit) : null,
      name: String(i.name).slice(0, 80),
      section: SECTION_KEYS.includes(i.section) ? i.section : guessSection(i.name)
    })),
    steps: arr(r.steps).map((s) => String(s)).filter(Boolean),
    nutrition: r.nutrition && typeof r.nutrition === 'object'
      ? {
          kcal: numOrNull(r.nutrition.kcal),
          protein: numOrNull(r.nutrition.protein),
          carbs: numOrNull(r.nutrition.carbs),
          fat: numOrNull(r.nutrition.fat)
        }
      : null,
    createdAt: numOrNull(r.createdAt) ?? Date.now()
  }));

  const f = data.food && typeof data.food === 'object' ? data.food : {};
  const food = {
    plan: arr(f.plan).filter((p) => p && p.recipeId != null).map((p) => ({
      id: String(p.id ?? uid()),
      recipeId: String(p.recipeId),
      portions: clampInt(p.portions, 1, 99, 1)
    })),
    checked: f.checked && typeof f.checked === 'object'
      ? Object.fromEntries(Object.entries(f.checked).filter(([, v]) => v === true))
      : {},
    extras: arr(f.extras).filter((x) => x && x.name).map((x) => ({
      id: String(x.id ?? uid()),
      name: String(x.name).slice(0, 80),
      section: SECTION_KEYS.includes(x.section) ? x.section : guessSection(x.name),
      checked: !!x.checked
    })),
    favorites: arr(f.favorites).map(String)
  };

  const s = { ...DEFAULT_SETTINGS, ...(data.settings && typeof data.settings === 'object' ? data.settings : {}) };
  if (!REST_OPTIONS.includes(s.restSeconds)) s.restSeconds = DEFAULT_SETTINGS.restSeconds;
  s.bodyWeight = numOrNull(s.bodyWeight) && s.bodyWeight >= 20 && s.bodyWeight <= 400 ? s.bodyWeight : null;
  s.kcalGoal = numOrNull(s.kcalGoal) && s.kcalGoal >= 800 && s.kcalGoal <= 10000 ? Math.round(s.kcalGoal) : null;
  s.avoid = Array.isArray(s.avoid) ? s.avoid.map(lower).filter(Boolean).slice(0, 20) : [...DEFAULT_SETTINGS.avoid];

  return { schemaVersion: data.schemaVersion, exercises, templates, workouts, recipes, food, settings: s };
}

/* =================================================================
   Appens tillstånd
   ================================================================= */

const state = {
  exercises: [],
  templates: [],
  workouts: [],
  recipes: [],
  food: emptyFood(),
  settings: { ...DEFAULT_SETTINGS },
  meta: { onboarded: false, lastBackupAt: null, backupSnoozedAt: null }
};

async function loadAll() {
  const [exercises, templates, workouts, recipes, meta] = await Promise.all([
    DB.getAll('exercises'), DB.getAll('templates'), DB.getAll('workouts'), DB.getAll('recipes'), DB.getMeta()
  ]);
  const stored = Number(meta.schemaVersion) || 0;
  const data = normalizeData(migrateData({
    schemaVersion: stored || SCHEMA_VERSION,
    exercises, templates, workouts, recipes, food: meta.food, settings: meta.settings
  }));

  state.exercises = data.exercises;
  state.templates = data.templates;
  state.workouts = data.workouts;
  state.recipes = data.recipes;
  state.food = data.food;
  state.settings = data.settings;
  state.meta.onboarded = !!meta.onboarded;
  state.meta.lastBackupAt = numOrNull(meta.lastBackupAt);
  state.meta.backupSnoozedAt = numOrNull(meta.backupSnoozedAt);

  if (!stored) {
    await setMeta('schemaVersion', SCHEMA_VERSION);
  } else if (stored < SCHEMA_VERSION) {
    await DB.replaceAll(data); // spara den uppgraderade datan
  }
}

const exById = (id) => state.exercises.find((e) => e.id === id);
const exName = (id) => (exById(id) ? exById(id).name : 'Okänd övning');
const activeExercises = () => state.exercises
  .filter((e) => !e.archived)
  .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
const sortedTemplates = () => [...state.templates].sort((a, b) => a.order - b.order);
const finishedWorkouts = () => state.workouts.filter((w) => w.finishedAt).sort((a, b) => b.startedAt - a.startedAt);
const activeWorkout = () => state.workouts.find((w) => !w.finishedAt) || null;
const doneSets = (entry) => entry.sets.filter((s) => s.done);

function workoutStats(w) {
  let sets = 0;
  let volume = 0;
  let exercises = 0;
  for (const e of w.exercises) {
    const done = doneSets(e);
    if (done.length) exercises++;
    sets += done.length;
    for (const s of done) volume += (s.weight || 0) * (s.reps || 0);
  }
  return { sets, volume, exercises };
}

// Senaste avslutade pass där övningen gjordes (bara avbockade set räknas)
function lastPerformance(exerciseId, { excludeId = null, before = Infinity } = {}) {
  let best = null;
  for (const w of state.workouts) {
    if (!w.finishedAt || w.id === excludeId || w.startedAt >= before) continue;
    if (best && w.startedAt <= best.workout.startedAt) continue;
    const entry = w.exercises.find((e) => e.exerciseId === exerciseId && e.sets.some((s) => s.done));
    if (entry) best = { workout: w, sets: doneSets(entry) };
  }
  return best;
}

// Ny övning i ett pass – förifylld med förra gångens vikter och reps
function createEntry(exerciseId, target, alternates = []) {
  const last = lastPerformance(exerciseId);
  const count = (target && target.sets) || (last ? last.sets.length : 3);
  const sets = [];
  for (let i = 0; i < count; i++) {
    const src = last ? (last.sets[i] || last.sets[last.sets.length - 1]) : null;
    sets.push({ weight: src ? src.weight : null, reps: src ? src.reps : null, done: false, doneAt: null });
  }
  return {
    exerciseId,
    target: target ? { sets: target.sets, reps: target.reps || '' } : null,
    alternates: alternates.filter((id) => id !== exerciseId && exById(id)),
    sets
  };
}

// Växlande övningar: välj den som INTE gjordes senast
function pickRotation(item) {
  const options = [item.exerciseId, ...(item.alternates || [])].filter((id, k, a) => exById(id) && a.indexOf(id) === k);
  if (options.length <= 1) return { id: options[0] || item.exerciseId, others: [] };
  let lastIdx = -1;
  let lastTs = -Infinity;
  for (const w of state.workouts) {
    if (!w.finishedAt || w.startedAt <= lastTs) continue;
    for (const e of w.exercises) {
      const k = options.indexOf(e.exerciseId);
      if (k >= 0 && e.sets.some((s) => s.done)) {
        lastIdx = k;
        lastTs = w.startedAt;
        break;
      }
    }
  }
  const idx = lastIdx >= 0 ? (lastIdx + 1) % options.length : 0;
  return { id: options[idx], others: options.filter((_, k) => k !== idx) };
}

function createExercise(name) {
  const clean = name.trim().slice(0, 60);
  const existing = state.exercises.find((e) => lower(e.name) === lower(clean));
  if (existing) {
    if (existing.archived) {
      existing.archived = false;
      putRec('exercises', existing);
    }
    return existing;
  }
  const ex = { id: uid(), name: clean, archived: false, createdAt: Date.now() };
  state.exercises.push(ex);
  putRec('exercises', ex);
  return ex;
}

function nextTemplate() {
  const tpls = sortedTemplates();
  if (!tpls.length) return null;
  const last = finishedWorkouts().find((w) => tpls.some((t) => t.id === w.templateId));
  if (!last) return tpls[0];
  const idx = tpls.findIndex((t) => t.id === last.templateId);
  return tpls[(idx + 1) % tpls.length];
}

function markOnboarded() {
  if (!state.meta.onboarded) {
    state.meta.onboarded = true;
    setMeta('onboarded', true);
  }
}

/* ---------- Startprogram: 3 pass ---------- */

// [namn, set, reps, (övningar som den växlar med)]
const START_PROGRAM = [
  { name: 'Bröst, axlar & triceps', items: [
    ['Incline bröstpress i smithmaskin', 3, '6–10'],
    ['Incline bröstpress med hantlar', 3, '8–12'],
    ['Cable flyes', 3, '10–15', ['Pec deck fly']],
    ['Triceps pushdown med stång', 3, '10–12'],
    ['Dips', 3, '6–12'],
    ['Overhead triceps extension med rep', 3, '10–12'],
    ['Axelpress med hantlar', 3, '8–12'],
    ['Lateral raises i kabelmaskin', 3, '12–15'],
    ['Face pulls', 3, '12–15'],
    ['Rear delts i pec deck', 3, '12–15']
  ] },
  { name: 'Biceps & rygg', items: [
    ['Preacher curls i maskin', 3, '8–12'],
    ['Hammer curls med hantlar', 3, '10–12'],
    ['Bicepscurl i kabelmaskin', 3, '10–12'],
    ['Lat pulldown', 3, '8–12'],
    ['Seated cable row', 3, '8–12'],
    ['Latsdrag i kabelmaskin', 3, '10–12'],
    ['Marklyft', 3, '5–8']
  ] },
  { name: 'Ben & mage', items: [
    ['Leg extensions', 3, '10–15'],
    ['Hamstring curls', 3, '10–12'],
    ['Vadpress', 4, '10–15'],
    ['Squats', 3, '6–10'],
    ['Abduktormaskin', 3, '12–15'],
    ['Sittande crunch i maskin', 3, '10–15']
  ] }
];

function seedProgram() {
  let order = state.templates.length ? Math.max(...state.templates.map((t) => t.order)) + 1 : 0;
  for (const t of START_PROGRAM) {
    const tpl = {
      id: uid(),
      name: t.name,
      order: order++,
      items: t.items.map(([name, sets, reps, alts]) => ({
        exerciseId: createExercise(name).id,
        sets,
        reps,
        alternates: (alts || []).map((a) => createExercise(a).id)
      })),
      createdAt: Date.now()
    };
    state.templates.push(tpl);
    putRec('templates', tpl);
  }
  markOnboarded();
}

/* =================================================================
   Recept & mat – data
   ================================================================= */

const builtinRecipes = () => (typeof BUILTIN_RECIPES !== 'undefined' ? BUILTIN_RECIPES : []);
const allRecipes = () => [...builtinRecipes(), ...state.recipes];
const recipeById = (id) => builtinRecipes().find((r) => r.id === id) || state.recipes.find((r) => r.id === id) || null;
const isFavorite = (id) => state.food.favorites.includes(id);
const planItemFor = (recipeId) => state.food.plan.find((p) => p.recipeId === recipeId) || null;
const proteinGoal = () => (state.settings.bodyWeight ? Math.round((state.settings.bodyWeight * PROTEIN_PER_KG) / 5) * 5 : null);

function avoidedIn(recipe) {
  const words = state.settings.avoid;
  if (!words.length) return [];
  const texts = [recipe.name, ...recipe.ingredients.map((i) => i.name)].map(lower);
  return words.filter((w) => texts.some((t) => t.includes(w)));
}

function buildShoppingList() {
  const map = new Map();
  for (const p of state.food.plan) {
    const r = recipeById(p.recipeId);
    if (!r) continue;
    const factor = p.portions / r.servings;
    for (const ing of r.ingredients) {
      const key = lower(ing.name);
      if (!key) continue;
      let item = map.get(key);
      if (!item) {
        item = { key, name: cap(ing.name.trim()), section: ing.section || guessSection(ing.name), qty: new Map(), sources: new Set(), extra: false };
        map.set(key, item);
      }
      item.sources.add(r.name);
      if (ing.amount != null) {
        const [fam, val] = toBase(ing.amount * factor, ing.unit);
        item.qty.set(fam, (item.qty.get(fam) || 0) + val);
      }
    }
  }
  const items = [...map.values()].map((it) => ({
    key: it.key,
    name: it.name,
    section: it.section,
    qtyText: [...it.qty].map(([fam, v]) => fmtShopQty(fam, v)).join(' + '),
    sources: [...it.sources],
    checked: !!state.food.checked[it.key],
    extra: false
  }));
  for (const x of state.food.extras) {
    items.push({ key: 'x:' + x.id, id: x.id, name: cap(x.name), section: x.section, qtyText: '', sources: [], checked: x.checked, extra: true });
  }
  return items;
}

/* =================================================================
   Gränssnitt: toast & ark (dialoger)
   ================================================================= */

let toastTimer = null;
function toast(msg, type = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = type;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, type === 'error' ? 5000 : 2600);
}

let sheetEl = null;
let sheetResolve = null;

function openSheet(html, { top = false } = {}) {
  closeSheet();
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop' + (top ? ' top' : '');
  backdrop.innerHTML = `<div class="sheet${top ? ' top' : ''}" role="dialog" aria-modal="true">${top ? '' : '<div class="sheet-grip"></div>'}${html}</div>`;
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeSheet(null);
  });
  document.body.appendChild(backdrop);
  document.body.classList.add('sheet-open');
  $('#toast').hidden = true;
  sheetEl = backdrop;
  return new Promise((resolve) => { sheetResolve = resolve; });
}

function closeSheet(value = null) {
  if (!sheetEl) return;
  sheetEl.remove();
  sheetEl = null;
  document.body.classList.remove('sheet-open');
  const resolve = sheetResolve;
  sheetResolve = null;
  if (resolve) resolve(value);
}

function confirmSheet({ title, text = '', ok = 'OK', cancel = 'Avbryt', danger = false }) {
  return openSheet(`
    <h2 class="sheet-title">${esc(title)}</h2>
    ${text ? `<p class="sheet-text">${esc(text).replace(/\n/g, '<br>')}</p>` : ''}
    <div class="sheet-actions stack">
      <button class="btn ${danger ? 'btn-danger' : 'btn-primary'} btn-lg" data-sheet-value="ok">${esc(ok)}</button>
      <button class="btn btn-secondary btn-lg" data-sheet-close>${esc(cancel)}</button>
    </div>`).then((v) => v === 'ok');
}

function actionSheet(title, options) {
  return openSheet(`
    ${title ? `<h2 class="sheet-title">${esc(title)}</h2>` : ''}
    <div class="sheet-list">
      ${options.map((o) => `<button class="sheet-option${o.danger ? ' danger' : ''}" data-sheet-value="${esc(o.value)}">${esc(o.label)}</button>`).join('')}
    </div>
    <button class="btn btn-secondary btn-block btn-lg" data-sheet-close>Avbryt</button>`);
}

// Returnerar { value } vid Spara, en sträng från extra-knappar, eller null vid Avbryt
function promptSheet({ title, value = '', placeholder = '', ok = 'Spara', extra = '', hint = '' }) {
  const promise = openSheet(`
    <form class="sheet-form" novalidate>
      <h2 class="sheet-title">${esc(title)}</h2>
      <input class="input" name="value" value="${esc(value)}" placeholder="${esc(placeholder)}"
             autocomplete="off" autocapitalize="sentences" maxlength="60" enterkeyhint="done">
      ${hint ? `<p class="muted small" style="margin:8px 2px 0">${esc(hint)}</p>` : ''}
      <div class="sheet-actions">
        <button type="button" class="btn btn-secondary" data-sheet-close>Avbryt</button>
        <button type="submit" class="btn btn-primary">${esc(ok)}</button>
      </div>
      ${extra}
    </form>`, { top: true });
  const form = sheetEl.querySelector('form');
  const input = form.elements.value;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (!v) {
      input.classList.add('invalid');
      input.focus();
      return;
    }
    closeSheet({ value: v });
  });
  input.focus();
  return promise;
}

function pickerSheet({ title, placeholder, items, create }) {
  // items: () => [{ value, label, sub, dim }]; create: text för "Skapa" eller null
  const promise = openSheet(`
    <h2 class="sheet-title">${esc(title)}</h2>
    <input class="input" type="search" placeholder="${esc(placeholder)}" autocomplete="off"
           autocapitalize="sentences" enterkeyhint="done" data-picker-search>
    <div class="picker-list" data-picker-list></div>
    <button class="btn btn-secondary btn-block" data-sheet-close>Avbryt</button>`, { top: true });
  const input = sheetEl.querySelector('[data-picker-search]');
  const list = sheetEl.querySelector('[data-picker-list]');
  const draw = () => {
    const q = input.value.trim();
    const ql = lower(q);
    const all = items();
    const shown = all.filter((it) => !ql || lower(it.label).includes(ql));
    const exact = all.some((it) => lower(it.label) === ql);
    list.innerHTML =
      (create && q && !exact ? `<button class="sheet-option create" data-sheet-value="new:${esc(q)}">+ ${esc(create)} ”${esc(q)}”</button>` : '') +
      shown.map((it) => `<button class="sheet-option${it.dim ? ' dim' : ''}" data-sheet-value="id:${esc(it.value)}">${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</button>`).join('') +
      (!shown.length && !(create && q) ? '<p class="muted">Inga träffar.</p>' : '');
  };
  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const first = list.querySelector('[data-sheet-value]');
    if (first) closeSheet(first.dataset.sheetValue);
  });
  draw();
  if (!matchMedia('(pointer: coarse)').matches) input.focus();
  return promise;
}

function pickExercise({ title = 'Välj övning', exclude = [] } = {}) {
  return pickerSheet({
    title,
    placeholder: 'Sök eller skriv en ny övning…',
    create: 'Skapa',
    items: () => activeExercises().map((e) => ({ value: e.id, label: e.name, dim: exclude.includes(e.id) }))
  }).then((v) => {
    if (!v) return null;
    if (v.startsWith('id:')) return v.slice(3);
    if (v.startsWith('new:')) return createExercise(v.slice(4)).id;
    return null;
  });
}

function pickRecipe() {
  return pickerSheet({
    title: 'Välj recept',
    placeholder: 'Sök recept…',
    create: null,
    items: () => sortRecipes(allRecipes()).map((r) => ({
      value: r.id,
      label: r.name,
      sub: `${CATEGORY_LABEL[r.category]}${r.nutrition ? ` · ${nv(r.nutrition.protein, ' g')} protein · ${nv(r.nutrition.kcal)} kcal per portion` : ''}`,
      dim: !!planItemFor(r.id)
    }))
  }).then((v) => (v && v.startsWith('id:') ? v.slice(3) : null));
}

async function renameExercise(id) {
  const ex = exById(id);
  if (!ex) return false;
  const r = await promptSheet({ title: 'Byt namn på övningen', value: ex.name, hint: 'Namnet ändras överallt, även i historiken.' });
  if (!r || !r.value || r.value === ex.name) return false;
  const clash = state.exercises.find((e) => e.id !== ex.id && !e.archived && lower(e.name) === lower(r.value));
  if (clash) {
    toast('Det finns redan en övning med det namnet', 'error');
    return false;
  }
  ex.name = r.value.slice(0, 60);
  putRec('exercises', ex);
  toast('Namnet är ändrat');
  return true;
}

function goalsSheet() {
  const s = state.settings;
  const promise = openSheet(`
    <form class="sheet-form" novalidate>
      <h2 class="sheet-title">Dina mål</h2>
      <label class="field"><span>Kroppsvikt (kg)</span>
        <input class="input" name="weight" inputmode="decimal" autocomplete="off" value="${esc(fmtNum(s.bodyWeight))}" placeholder="t.ex. 75">
      </label>
      <label class="field"><span>Kalorimål per dag (valfritt)</span>
        <input class="input" name="kcal" inputmode="numeric" autocomplete="off" value="${s.kcalGoal || ''}" placeholder="t.ex. 3000">
        <span class="hint">För att bygga muskler: ät lite mer än du gör av med, ungefär 200–400 kcal över ditt underhållsbehov.</span>
      </label>
      <p class="muted small">Proteinmålet räknas som ${fmtNum(PROTEIN_PER_KG)} g per kg kroppsvikt och dag. För muskeluppbyggnad brukar man rekommendera ungefär 1,6–2,2 g/kg.</p>
      <div class="sheet-actions">
        <button type="button" class="btn btn-secondary" data-sheet-close>Avbryt</button>
        <button type="submit" class="btn btn-primary">Spara</button>
      </div>
    </form>`, { top: true });
  const form = sheetEl.querySelector('form');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const w = parseNum(form.elements.weight.value);
    const k = parseNum(form.elements.kcal.value);
    if (form.elements.weight.value.trim() && (w == null || w < 20 || w > 400)) {
      form.elements.weight.classList.add('invalid');
      return;
    }
    if (form.elements.kcal.value.trim() && (k == null || k < 800 || k > 10000)) {
      form.elements.kcal.classList.add('invalid');
      return;
    }
    closeSheet({ weight: w, kcal: k ? Math.round(k) : null });
  });
  return promise;
}

/* =================================================================
   Routing (vilken sida som visas)
   ================================================================= */

let currentWorkout = null;   // passet som visas i loggningsvyn
let currentMode = null;      // 'active' (pågående) eller 'edit' (redigera historik)
let currentTemplate = null;  // passmallen som redigeras
let currentRecipe = null;    // receptet som visas
let lastRouteKey = '';

function route() {
  return location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
}

function render() {
  closeSheet();
  const [p0, p1, p2, p3] = route();
  const view = $('#view');
  const routeKey = location.hash;
  currentWorkout = null;
  currentMode = null;
  currentTemplate = null;
  currentRecipe = null;
  document.body.classList.remove('in-workout');
  let tab = 'train';

  if (p0 === 'workout') {
    const w = activeWorkout();
    if (!w) { location.replace('#/'); return; }
    viewWorkout(view, w, 'active');
  } else if (p0 === 'historik' && p1) {
    tab = 'history';
    const w = state.workouts.find((x) => x.id === p1 && x.finishedAt);
    if (!w) { location.replace('#/historik'); return; }
    if (p2 === 'redigera') viewWorkout(view, w, 'edit');
    else viewHistoryDetail(view, w);
  } else if (p0 === 'historik') {
    tab = 'history';
    viewHistory(view);
  } else if (p0 === 'pass' && p1) {
    tab = 'templates';
    const t = state.templates.find((x) => x.id === p1);
    if (!t) { location.replace('#/pass'); return; }
    viewTemplateEdit(view, t);
  } else if (p0 === 'pass') {
    tab = 'templates';
    viewTemplates(view);
  } else if (p0 === 'ovningar') {
    tab = 'templates';
    viewExercises(view);
  } else if (p0 === 'mat') {
    tab = 'food';
    if (p1 === 'recept' && p2) {
      const r = recipeById(p2);
      if (!r) { location.replace('#/mat'); return; }
      if (p3 === 'redigera' && !r.builtin) viewRecipeEditor(view, r);
      else viewRecipe(view, r);
    } else if (p1 === 'nytt') {
      viewRecipeEditor(view, null);
    } else if (p1 === 'plan') {
      viewPlan(view);
    } else if (p1 === 'inkop') {
      viewShopping(view);
    } else {
      viewRecipes(view);
    }
  } else if (p0 === 'mer') {
    tab = 'more';
    viewMore(view);
  } else {
    viewTrain(view);
  }

  document.querySelectorAll('#tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  if (routeKey !== lastRouteKey) window.scrollTo(0, 0);
  lastRouteKey = routeKey;
  renderRestBar();
}

const rerender = () => render();

/* =================================================================
   Vy: Träna (startsidan)
   ================================================================= */

const CHECK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="5 12.5 10 17.5 19 7"/></svg>';
const WEEK_DAYS = ['M', 'T', 'O', 'T', 'F', 'L', 'S'];

function viewTrain(el) {
  const active = activeWorkout();
  const templates = sortedTemplates();
  const next = nextTemplate();
  const finished = finishedWorkouts();
  const now = Date.now();
  const weekStart = startOfWeek(now);
  const thisWeek = finished.filter((w) => w.startedAt >= weekStart);
  const doneDays = new Set(thisWeek.map((w) => Math.round((startOfDay(w.startedAt) - weekStart) / DAY_MS)));
  const todayIdx = Math.round((startOfDay(now) - weekStart) / DAY_MS);
  const showOnboarding = !state.meta.onboarded && !state.templates.length && !state.workouts.length;

  let html = `
    <header class="page-head">
      <h1>Momentum</h1>
      <div class="head-stat">${esc(cap(DF_LONG.format(new Date(now))))}</div>
    </header>`;

  html += storageWarning();

  if (showOnboarding) {
    html += `
      <section class="card onboarding">
        <h2>Välkommen till Momentum 👋</h2>
        <p>Logga dina pass snabbt – förra passets vikter och reps fylls i automatiskt. All data sparas bara i din telefon.</p>
        <button class="btn btn-primary btn-block btn-lg" data-action="onboard-program">Börja med 3-dagarsprogrammet</button>
        <p class="muted small" style="margin:8px 2px 0">Bröst/axlar/triceps · Biceps/rygg · Ben/mage. Du kan ändra alla pass och övningar.</p>
        <button class="btn btn-secondary btn-block" data-action="onboard-empty">Börja helt tomt</button>
        <button class="btn btn-ghost btn-block" data-action="import">Återställ från backup</button>
      </section>`;
  } else {
    html += `
      <section class="hero">
        <div class="hero-label">Denna vecka</div>
        <div class="hero-count">${thisWeek.length} <span>pass</span></div>
        <div class="week">
          ${WEEK_DAYS.map((d, i) => `
            <div class="week-day${i === todayIdx ? ' today' : ''}">
              <div class="week-dot${doneDays.has(i) ? ' done' : ''}">${doneDays.has(i) ? CHECK_SVG : ''}</div>${d}
            </div>`).join('')}
        </div>
        ${!active && next ? `<button class="btn btn-primary btn-block btn-lg" data-action="start-template" data-id="${esc(next.id)}">Starta ${esc(next.name)}</button>` : ''}
      </section>`;
  }

  html += backupBanner(finished.length);

  if (active) {
    const all = active.exercises.flatMap((e) => e.sets);
    const done = all.filter((s) => s.done).length;
    html += `
      <a class="card active-card" href="#/workout">
        <span class="pulse"></span>
        <div class="grow">
          <div class="active-title">Pågående: ${esc(active.name)}</div>
          <div class="muted small">Start ${esc(fmtDay(active.startedAt))} ${fmtTime(active.startedAt)} · ${done} av ${all.length} set klara</div>
        </div>
        <span class="btn btn-primary btn-sm">Fortsätt</span>
      </a>`;
  }

  if (templates.length) {
    html += `<h2 class="section-title">Dina pass</h2>`;
    for (const t of templates) {
      const last = finished.find((w) => w.templateId === t.id);
      const names = t.items.map((it) => [it.exerciseId, ...(it.alternates || [])].map(exName).join('/'));
      const shown = names.slice(0, 5).join(' · ') + (names.length > 5 ? ` · +${names.length - 5}` : '');
      const isNext = templates.length > 1 && next && next.id === t.id && !active;
      html += `
        <button class="card tpl-card${isNext ? ' is-next' : ''}" data-action="start-template" data-id="${esc(t.id)}">
          <div class="tpl-card-top">
            <span class="tpl-name">${esc(t.name)}</span>
            ${isNext ? '<span class="badge">Nästa</span>' : ''}
          </div>
          <div class="tpl-ex">${names.length ? esc(shown) : '<span class="muted">Inga övningar än</span>'}</div>
          <div class="tpl-meta">${plural(names.length, 'övning', 'övningar')} · ${last ? 'Senast ' + esc(fmtDay(last.startedAt)) : 'Inte kört än'}</div>
        </button>`;
    }
  } else if (!showOnboarding) {
    html += `
      <div class="empty">
        <p>Du har inga pass än.</p>
        <a class="btn btn-primary" href="#/pass">Skapa ett pass</a>
      </div>`;
  }

  if (!showOnboarding) {
    html += `<button class="btn btn-outline btn-block" data-action="start-empty">+ Starta tomt pass</button>`;
  }

  el.innerHTML = html;
}

function storageWarning() {
  if (DB.ok) return '';
  return `
    <div class="banner danger">
      <div><b>Data sparas inte!</b><br>${esc(DB.error || 'Webbläsaren tillåter inte lagring (privat läge?).')}</div>
    </div>`;
}

function backupBanner(finishedCount) {
  if (!DB.ok || finishedCount < 1) return '';
  const now = Date.now();
  const last = state.meta.lastBackupAt;
  if (last && now - last < BACKUP_REMIND_DAYS * DAY_MS) return '';
  if (state.meta.backupSnoozedAt && now - state.meta.backupSnoozedAt < 3 * DAY_MS) return '';
  return `
    <div class="banner">
      <div><b>Dags för backup</b><br><span class="small">${last ? 'Senaste backup ' + esc(fmtDay(last)) + '.' : 'Du har inte tagit någon backup än.'} Din data finns bara i den här telefonen.</span></div>
      <button class="btn btn-primary btn-sm" data-action="export">Spara</button>
      <button class="icon-btn" data-action="snooze-backup" aria-label="Påminn senare">×</button>
    </div>`;
}

/* =================================================================
   Vy: Logga pass (pågående pass eller redigering av gammalt pass)
   ================================================================= */

function prevFor(w, entry) {
  return lastPerformance(entry.exerciseId, {
    excludeId: w.id,
    before: currentMode === 'edit' ? w.startedAt : Infinity
  });
}

function setCounts(w) {
  const all = w.exercises.flatMap((e) => e.sets);
  return { total: all.length, done: all.filter((s) => s.done).length };
}

function viewWorkout(el, w, mode) {
  currentWorkout = w;
  currentMode = mode;
  document.body.classList.add('in-workout');
  const c = setCounts(w);

  const top = mode === 'active'
    ? `
      <header class="topbar">
        <a class="icon-btn" href="#/" aria-label="Till startsidan">‹</a>
        <div class="topbar-title">
          <div class="title">${esc(w.name)}</div>
          <div class="sub"><span id="elapsed">${fmtClock((Date.now() - w.startedAt) / 1000)}</span> · <span id="set-progress">${c.done}/${c.total} set</span></div>
        </div>
        <button class="btn btn-primary btn-sm" data-action="finish-workout">Avsluta</button>
      </header>`
    : `
      <header class="topbar">
        <button class="icon-btn" data-action="done-editing" aria-label="Tillbaka">‹</button>
        <div class="topbar-title">
          <div class="title">Redigera pass</div>
          <div class="sub">${esc(w.name)} · ${esc(fmtDay(w.startedAt))}</div>
        </div>
        <button class="btn btn-primary btn-sm" data-action="done-editing">Klar</button>
      </header>`;

  const cards = w.exercises.length
    ? w.exercises.map((_, i) => renderExerciseCard(w, i)).join('')
    : '<div class="empty"><p>Inga övningar i passet än.</p></div>';

  const editFields = mode === 'edit'
    ? `
      <div class="edit-fields">
        <label class="field"><span>Namn</span><input data-input="workout-name" value="${esc(w.name)}" maxlength="60" autocomplete="off"></label>
        <label class="field"><span>Datum</span><input type="date" data-change="workout-date" value="${toDateInput(w.startedAt)}"></label>
      </div>`
    : '';

  const bottom = mode === 'active'
    ? `
      <button class="btn btn-primary btn-block btn-lg" data-action="finish-workout">Avsluta pass</button>
      <button class="btn btn-ghost-danger btn-block" data-action="cancel-workout">Avbryt pass</button>`
    : `<button class="btn btn-primary btn-block btn-lg" data-action="done-editing">Klar</button>`;

  el.innerHTML = `
    ${top}
    ${storageWarning()}
    <div id="ex-list">${cards}</div>
    <button class="btn btn-outline btn-block" data-action="add-exercise">+ Lägg till övning</button>
    ${editFields}
    <label class="field">
      <span>Anteckning</span>
      <textarea data-input="workout-note" rows="2" maxlength="1000" placeholder="T.ex. sov dåligt, ny maskin, ont i axeln…">${esc(w.note)}</textarea>
    </label>
    ${bottom}`;
}

function renderExerciseCard(w, i) {
  const entry = w.exercises[i];
  const prev = prevFor(w, entry);
  const target = entry.target;
  const subParts = [];
  if (target && target.sets) subParts.push(`Mål ${target.sets} × ${esc(target.reps || '?')}`);
  subParts.push(prev ? `Förra: ${esc(fmtDay(prev.workout.startedAt))}` : 'Första gången');
  const alts = (entry.alternates || []).filter((id) => exById(id));

  const rows = entry.sets.map((s, j) => {
    const p = prev ? prev.sets[j] : null;
    const prevText = p ? `${fmtNum(p.weight || 0)}×${p.reps}` : '–';
    return `
      <div class="set-row${s.done ? ' done' : ''}">
        <span class="set-num">${j + 1}</span>
        ${p
          ? `<button class="set-prev" data-action="use-prev" data-ex="${i}" data-set="${j}" aria-label="Använd förra: ${esc(prevText)}">${esc(prevText)}</button>`
          : `<span class="set-prev">–</span>`}
        <input class="set-input" type="text" inputmode="decimal" enterkeyhint="next" autocomplete="off"
               data-input="set-field" data-field="weight" data-ex="${i}" data-set="${j}"
               value="${fmtNum(s.weight)}" placeholder="kg" aria-label="Vikt i kg, set ${j + 1}">
        <input class="set-input" type="text" inputmode="numeric" enterkeyhint="done" autocomplete="off"
               data-input="set-field" data-field="reps" data-ex="${i}" data-set="${j}"
               value="${s.reps ?? ''}" placeholder="${esc(target && target.reps ? target.reps : 'reps')}" aria-label="Reps, set ${j + 1}">
        <button class="check-btn" data-action="toggle-set" data-ex="${i}" data-set="${j}"
                aria-pressed="${s.done}" aria-label="Set ${j + 1} klart">${CHECK_SVG}</button>
      </div>`;
  }).join('');

  return `
    <section class="card ex-card" data-card="${i}">
      <div class="ex-head">
        <div class="grow">
          <h3 class="ex-name">${esc(exName(entry.exerciseId))}</h3>
          <div class="ex-sub">${subParts.join(' · ')}</div>
          ${alts.length ? `<div class="ex-alt">⇄ Växlar med ${esc(alts.map(exName).join(', '))}</div>` : ''}
        </div>
        <button class="icon-btn" data-action="ex-menu" data-ex="${i}" aria-label="Fler val">⋯</button>
      </div>
      <div class="set-row set-head"><span>Set</span><span>Förra</span><span>kg</span><span>Reps</span><span>✓</span></div>
      ${rows}
      <div class="ex-foot">
        <button class="btn" data-action="remove-set" data-ex="${i}">− Set</button>
        <button class="btn" data-action="add-set" data-ex="${i}">+ Set</button>
      </div>
    </section>`;
}

function refreshCard(i) {
  const card = document.querySelector(`[data-card="${i}"]`);
  if (card && currentWorkout) card.outerHTML = renderExerciseCard(currentWorkout, i);
  updateSetProgress();
}

function updateSetProgress() {
  const el = $('#set-progress');
  if (el && currentWorkout) {
    const c = setCounts(currentWorkout);
    el.textContent = `${c.done}/${c.total} set`;
  }
}

function startWorkout(tpl) {
  const w = {
    id: uid(),
    templateId: tpl ? tpl.id : null,
    name: tpl ? tpl.name : 'Eget pass',
    startedAt: Date.now(),
    finishedAt: null,
    note: '',
    exercises: []
  };
  if (tpl) {
    for (const item of tpl.items) {
      const pick = pickRotation(item);
      if (exById(pick.id)) w.exercises.push(createEntry(pick.id, { sets: item.sets, reps: item.reps }, pick.others));
    }
  }
  state.workouts.push(w);
  saveNow('workouts', w);
  stopRest();
  markOnboarded();
  location.hash = '#/workout';
}

function finalizeWorkout(w) {
  w.exercises = w.exercises
    .map((e) => ({ ...e, sets: doneSets(e) }))
    .filter((e) => e.sets.length);
}

function removeWorkout(w) {
  cancelSave('workouts', w.id);
  state.workouts = state.workouts.filter((x) => x.id !== w.id);
  delRec('workouts', w.id);
}

/* ---------- Vilotimer ---------- */

const rest = { endAt: 0, total: 0, finished: false };

function startRest(seconds) {
  if (!seconds) return;
  rest.endAt = Date.now() + seconds * 1000;
  rest.total = seconds;
  rest.finished = false;
  renderRestBar();
}

function stopRest() {
  rest.endAt = 0;
  rest.finished = false;
  renderRestBar();
}

function renderRestBar() {
  const bar = $('#restbar');
  const show = rest.endAt && currentMode === 'active';
  if (!show) {
    bar.hidden = true;
    bar.innerHTML = '';
    bar.dataset.key = '';
    return;
  }
  const left = (rest.endAt - Date.now()) / 1000;
  if (left <= 0) {
    if (!rest.finished) {
      rest.finished = true;
      if (document.visibilityState === 'visible' && navigator.vibrate) navigator.vibrate([200, 100, 200]);
    }
    if (left < -10) { stopRest(); return; }
  }
  bar.hidden = false;
  bar.classList.toggle('finished', left <= 0);
  const pct = left > 0 ? Math.max(0, Math.min(100, (left / rest.total) * 100)) : 100;
  const html = left > 0
    ? `
      <div class="rest-progress" style="width:${pct}%"></div>
      <div class="rest-info"><div class="rest-label">Vila</div><div class="rest-time">${fmtClock(Math.ceil(left))}</div></div>
      <button class="btn btn-secondary" data-action="rest-adjust" data-sec="-15">−15</button>
      <button class="btn btn-secondary" data-action="rest-adjust" data-sec="15">+15</button>
      <button class="btn btn-secondary" data-action="rest-skip">Hoppa</button>`
    : `
      <div class="rest-progress" style="width:100%"></div>
      <div class="rest-info"><div class="rest-label">Vila klar</div><div class="rest-time">Dags för nästa set 💪</div></div>
      <button class="btn btn-primary" data-action="rest-skip">OK</button>`;
  // Byt bara innehåll när något faktiskt ändrats (så knapparna inte "blinkar")
  const key = left > 0 ? `r${Math.ceil(left)}` : 'done';
  if (bar.dataset.key !== key) {
    bar.dataset.key = key;
    bar.innerHTML = html;
  }
}

function tick() {
  if (currentMode === 'active' && currentWorkout) {
    const el = $('#elapsed');
    if (el) el.textContent = fmtClock((Date.now() - currentWorkout.startedAt) / 1000);
  }
  if (rest.endAt) renderRestBar();
}

/* =================================================================
   Vy: Historik
   ================================================================= */

function viewHistory(el) {
  const list = finishedWorkouts();
  let html = `<header class="page-head"><h1>Historik</h1><div class="head-stat">${plural(list.length, 'pass', 'pass')} totalt</div></header>`;
  if (!list.length) {
    html += `<div class="empty"><p>Inga loggade pass än.</p><a class="btn btn-primary" href="#/">Starta ett pass</a></div>`;
  }
  let month = '';
  for (const w of list) {
    const m = cap(DF_MONTH.format(new Date(w.startedAt)));
    if (m !== month) {
      month = m;
      html += `<h2 class="section-title">${esc(m)}</h2>`;
    }
    const st = workoutStats(w);
    html += `
      <a class="card" href="#/historik/${esc(w.id)}">
        <div class="hist-top"><span class="hist-name">${esc(w.name)}</span><span class="hist-date">${esc(cap(fmtDay(w.startedAt)))}</span></div>
        <div class="hist-meta">${fmtDuration(w.finishedAt - w.startedAt)} · ${plural(st.exercises, 'övning', 'övningar')} · ${st.sets} set · ${fmtInt(st.volume)} kg</div>
      </a>`;
  }
  el.innerHTML = html;
}

function fmtSet(s) {
  return s.weight ? `${fmtNum(s.weight)} kg × ${s.reps}` : `${s.reps} reps (kroppsvikt)`;
}

function viewHistoryDetail(el, w) {
  const st = workoutStats(w);
  const entries = w.exercises.filter((e) => e.sets.some((s) => s.done));
  el.innerHTML = `
    <header class="topbar">
      <a class="icon-btn" href="#/historik" aria-label="Tillbaka">‹</a>
      <div class="topbar-title">
        <div class="title">${esc(w.name)}</div>
        <div class="sub">${esc(cap(fmtDay(w.startedAt)))} · ${fmtTime(w.startedAt)}–${fmtTime(w.finishedAt)}</div>
      </div>
    </header>
    <div class="stats">
      <div class="stat"><b>${fmtDuration(w.finishedAt - w.startedAt)}</b><span>Tid</span></div>
      <div class="stat"><b>${st.sets}</b><span>Set</span></div>
      <div class="stat"><b>${fmtInt(st.volume)}</b><span>kg volym</span></div>
    </div>
    ${entries.map((e) => `
      <section class="card">
        <h2>${esc(exName(e.exerciseId))}</h2>
        <ol class="detail-sets">
          ${doneSets(e).map((s, j) => `<li><span class="n">${j + 1}</span><span>${esc(fmtSet(s))}</span></li>`).join('')}
        </ol>
      </section>`).join('') || '<div class="empty"><p>Inga set i det här passet.</p></div>'}
    ${w.note ? `<section class="card"><h2>Anteckning</h2><p class="note-text">${esc(w.note)}</p></section>` : ''}
    <a class="btn btn-outline btn-block" href="#/historik/${esc(w.id)}/redigera">Redigera pass</a>
    <button class="btn btn-ghost-danger btn-block" data-action="delete-workout" data-id="${esc(w.id)}">Ta bort pass</button>`;
}

/* =================================================================
   Vy: Pass (mallar) och Övningar
   ================================================================= */

function segmented(items, active) {
  return `<div class="segmented">${items.map(([key, label, href]) => `<a href="${href}" class="${key === active ? 'active' : ''}">${label}</a>`).join('')}</div>`;
}

const passTabs = (active) => segmented([['pass', 'Pass', '#/pass'], ['ovningar', 'Övningar', '#/ovningar']], active);

function viewTemplates(el) {
  const tpls = sortedTemplates();
  el.innerHTML = `
    <header class="page-head"><h1>Pass</h1></header>
    ${passTabs('pass')}
    ${tpls.length ? '' : '<div class="empty"><p>Inga pass än. Skapa ditt första pass, t.ex. ”Push”.</p></div>'}
    <div class="list-plain">
      ${tpls.map((t, i) => `
        <div class="card row-card">
          <a class="row-main" href="#/pass/${esc(t.id)}">
            <div class="row-title">${esc(t.name)}</div>
            <div class="row-sub">${plural(t.items.length, 'övning', 'övningar')}</div>
          </a>
          <button class="icon-btn" data-action="tpl-move" data-id="${esc(t.id)}" data-dir="-1" aria-label="Flytta upp" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="icon-btn" data-action="tpl-move" data-id="${esc(t.id)}" data-dir="1" aria-label="Flytta ned" ${i === tpls.length - 1 ? 'disabled' : ''}>↓</button>
          <a class="chevron" href="#/pass/${esc(t.id)}" aria-hidden="true">›</a>
        </div>`).join('')}
    </div>
    <button class="btn btn-primary btn-block btn-lg" data-action="new-template">+ Nytt pass</button>
    ${!state.templates.length ? '<button class="btn btn-secondary btn-block" data-action="onboard-program">Lägg till 3-dagarsprogrammet</button>' : ''}`;
}

function viewTemplateEdit(el, t) {
  currentTemplate = t;
  const n = t.items.length;
  el.innerHTML = `
    <header class="topbar">
      <a class="icon-btn" href="#/pass" aria-label="Tillbaka">‹</a>
      <div class="topbar-title"><div class="title">Redigera pass</div><div class="sub">Ändringar sparas direkt</div></div>
    </header>
    <label class="field"><span>Namn på passet</span>
      <input data-input="tpl-name" value="${esc(t.name)}" maxlength="60" autocomplete="off" placeholder="T.ex. Push">
    </label>
    <h2 class="section-title">Övningar</h2>
    ${n ? '<p class="muted small" style="margin:-4px 4px 10px">Tryck på en övnings namn för att byta namn på den.</p>' : '<div class="empty"><p>Lägg till övningarna du kör i det här passet.</p></div>'}
    ${t.items.map((it, i) => {
      const alts = (it.alternates || []).filter((id) => exById(id));
      return `
      <div class="card tpl-item">
        <div class="tpl-item-head">
          <span class="num">${i + 1}</span>
          <button class="name" data-action="rename-exercise" data-id="${esc(it.exerciseId)}">${esc(exName(it.exerciseId))}<span class="pen">✎</span></button>
          <button class="icon-btn" data-action="tpl-item-move" data-i="${i}" data-dir="-1" aria-label="Flytta upp" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="icon-btn" data-action="tpl-item-move" data-i="${i}" data-dir="1" aria-label="Flytta ned" ${i === n - 1 ? 'disabled' : ''}>↓</button>
          <button class="icon-btn" data-action="tpl-item-remove" data-i="${i}" aria-label="Ta bort">×</button>
        </div>
        <div class="tpl-item-body">
          <div class="stepper">
            <span class="lbl">Set</span>
            <button data-action="tpl-sets" data-i="${i}" data-d="-1" aria-label="Färre set">−</button>
            <span class="val">${it.sets}</span>
            <button data-action="tpl-sets" data-i="${i}" data-d="1" aria-label="Fler set">+</button>
          </div>
          <label class="reps-field"><span>Reps</span>
            <input data-input="tpl-reps" data-i="${i}" value="${esc(it.reps)}" maxlength="12" placeholder="8–12" autocomplete="off">
          </label>
        </div>
        <div class="tpl-alts">
          ${alts.length ? `<span>Växlar varannan gång med:</span>${alts.map((id) => `
            <span class="chip">${esc(exName(id))}<button data-action="tpl-alt-remove" data-i="${i}" data-alt="${esc(id)}" aria-label="Sluta växla med ${esc(exName(id))}">×</button></span>`).join('')}` : ''}
          <button class="link-btn" data-action="tpl-alt-add" data-i="${i}">⇄ ${alts.length ? 'Lägg till fler' : 'Växla med annan övning'}</button>
        </div>
      </div>`;
    }).join('')}
    <button class="btn btn-secondary btn-block btn-lg" data-action="tpl-add-ex">+ Lägg till övning</button>
    <button class="btn btn-ghost-danger btn-block" data-action="delete-template">Ta bort passet</button>`;
}

function viewExercises(el) {
  const counts = new Map();
  for (const w of finishedWorkouts()) {
    for (const e of w.exercises) {
      if (e.sets.some((s) => s.done)) counts.set(e.exerciseId, (counts.get(e.exerciseId) || 0) + 1);
    }
  }
  const list = activeExercises();
  el.innerHTML = `
    <header class="page-head"><h1>Pass</h1></header>
    ${passTabs('ovningar')}
    ${list.length ? '<p class="muted small" style="margin:-4px 4px 10px">Tryck på en övning för att byta namn eller ta bort den.</p>' : '<div class="empty"><p>Inga övningar än.</p></div>'}
    <div class="list-plain">
      ${list.map((e) => `
        <button class="card row-card" data-action="edit-exercise" data-id="${esc(e.id)}">
          <div class="row-main">
            <div class="row-title">${esc(e.name)}</div>
            <div class="row-sub">${counts.get(e.id) ? 'Loggad ' + plural(counts.get(e.id), 'gång', 'gånger') : 'Inte loggad än'}</div>
          </div>
          <span class="chevron" aria-hidden="true">✎</span>
        </button>`).join('')}
    </div>
    <button class="btn btn-primary btn-block btn-lg" data-action="new-exercise">+ Ny övning</button>`;
}

function moveTemplate(id, dir) {
  const list = sortedTemplates();
  const i = list.findIndex((t) => t.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  list.forEach((t, k) => {
    if (t.order !== k) {
      t.order = k;
      putRec('templates', t);
    }
  });
}

async function deleteExercise(ex) {
  const used = state.workouts.some((w) => w.exercises.some((e) => e.exerciseId === ex.id));
  const inTpl = state.templates.filter((t) => t.items.some((it) => it.exerciseId === ex.id || (it.alternates || []).includes(ex.id)));
  const text = [
    inTpl.length ? `Den tas bort från ${plural(inTpl.length, 'pass', 'pass')}: ${inTpl.map((t) => t.name).join(', ')}.` : '',
    used ? 'Det du redan loggat finns kvar i historiken.' : ''
  ].filter(Boolean).join('\n');
  const ok = await confirmSheet({ title: `Ta bort ”${ex.name}”?`, text, ok: 'Ta bort övningen', danger: true });
  if (!ok) return;
  for (const t of inTpl) {
    t.items = t.items.map((it) => {
      const alternates = (it.alternates || []).filter((a) => a !== ex.id);
      if (it.exerciseId !== ex.id) return { ...it, alternates };
      // Var det huvudövningen tar nästa växlingsövning över platsen
      return alternates.length ? { ...it, exerciseId: alternates[0], alternates: alternates.slice(1) } : null;
    }).filter(Boolean);
    putRec('templates', t);
  }
  if (used) {
    ex.archived = true;
    putRec('exercises', ex);
  } else {
    state.exercises = state.exercises.filter((e) => e.id !== ex.id);
    delRec('exercises', ex.id);
  }
  rerender();
  toast('Övningen är borttagen');
}

/* =================================================================
   Vy: Mat – recept, veckoplan, inköpslista
   ================================================================= */

let recipeFilter = 'alla';
let recipeQuery = '';
const detailPortions = {};

const foodTabs = (active) => segmented([
  ['recept', 'Recept', '#/mat'],
  ['plan', 'Veckoplan', '#/mat/plan'],
  ['inkop', 'Inköpslista', '#/mat/inkop']
], active);

function sortRecipes(list) {
  const catOrder = (c) => CATEGORIES.findIndex(([k]) => k === c);
  return [...list].sort((a, b) =>
    catOrder(a.category) - catOrder(b.category) ||
    (((b.nutrition && b.nutrition.protein) ?? -1) - ((a.nutrition && a.nutrition.protein) ?? -1)) ||
    a.name.localeCompare(b.name, 'sv'));
}

const nv = (x, unit = '') => (x == null ? '–' : fmtInt(x) + unit);

function macrosHtml(n) {
  if (!n) return '<div class="macros"><span class="macro">Näringsvärden ej angivna</span></div>';
  return `
    <div class="macros">
      <span class="macro protein"><b>${nv(n.protein, ' g')}</b> protein</span>
      <span class="macro"><b>${nv(n.kcal)}</b> kcal</span>
      <span class="macro"><b>${nv(n.carbs, ' g')}</b> kh</span>
      <span class="macro"><b>${nv(n.fat, ' g')}</b> fett</span>
    </div>`;
}

function goalCard() {
  const goal = proteinGoal();
  if (!goal) {
    return `
      <div class="card goal-card">
        <div class="grow"><b>Dina mål</b><div class="small muted">Ange din vikt så ser du hur mycket av ditt proteinbehov varje recept täcker.</div></div>
        <button class="btn btn-secondary btn-sm" data-action="edit-goals">Ange</button>
      </div>`;
  }
  return `
    <div class="card goal-card">
      <div class="grow"><div class="small muted">Ditt dagsmål</div><b>${goal} g protein</b>${state.settings.kcalGoal ? ` · <b>${fmtInt(state.settings.kcalGoal)} kcal</b>` : ''}</div>
      <button class="btn btn-secondary btn-sm" data-action="edit-goals">Ändra</button>
    </div>`;
}

function filteredRecipes() {
  const q = lower(recipeQuery);
  return sortRecipes(allRecipes()).filter((r) => {
    if (recipeFilter === 'fav' && !isFavorite(r.id)) return false;
    if (recipeFilter === 'egna' && r.builtin) return false;
    if (CATEGORY_LABEL[recipeFilter] && r.category !== recipeFilter) return false;
    if (q && !lower(r.name).includes(q) && !r.ingredients.some((i) => lower(i.name).includes(q))) return false;
    return true;
  });
}

function recipeCard(r) {
  const avoided = avoidedIn(r);
  const inPlan = planItemFor(r.id);
  const chips = [
    ...avoided.map((w) => `<span class="chip warn">⚠ Innehåller ${esc(w)}</span>`),
    inPlan ? '<span class="chip">✓ I veckoplanen</span>' : '',
    ...r.tags.map((t) => `<span class="chip">${esc(TAGS[t])}</span>`),
    !r.builtin ? '<span class="chip">Eget</span>' : ''
  ].filter(Boolean);
  return `
    <a class="card recipe-card" href="#/mat/recept/${encodeURIComponent(r.id)}">
      <div class="r-top"><div class="r-name">${esc(r.name)}</div>${isFavorite(r.id) ? '<span class="heart" aria-label="Favorit">♥</span>' : ''}</div>
      <div class="r-meta">${esc(CATEGORY_LABEL[r.category])}${r.time ? ` · ${r.time} min` : ''} · ${plural(r.servings, 'portion', 'portioner')}</div>
      ${macrosHtml(r.nutrition)}
      ${chips.length ? `<div class="r-tags">${chips.join('')}</div>` : ''}
    </a>`;
}

function recipeListHtml() {
  const list = filteredRecipes();
  if (!list.length) {
    return `<div class="empty"><p>${recipeFilter === 'fav' ? 'Inga favoriter än. Tryck på ♡ på ett recept.' : recipeFilter === 'egna' ? 'Du har inga egna recept än.' : 'Inga recept matchar.'}</p></div>`;
  }
  return list.map(recipeCard).join('');
}

function viewRecipes(el) {
  const filters = [['alla', 'Alla'], ...CATEGORIES, ['fav', '♥ Favoriter'], ['egna', 'Egna']];
  const safeFrom = state.settings.avoid.length && builtinRecipes().every((r) => !avoidedIn(r).length)
    ? `Alla förslag är fria från ${state.settings.avoid.join(', ')}.` : '';
  el.innerHTML = `
    <header class="page-head"><h1>Mat</h1><div class="head-stat">Recept för muskeluppbyggnad</div></header>
    ${foodTabs('recept')}
    ${goalCard()}
    <input class="input" type="search" placeholder="Sök recept eller ingrediens…" data-input="recipe-search"
           value="${esc(recipeQuery)}" autocomplete="off" enterkeyhint="search" style="margin-bottom:10px">
    <div class="chips-row">
      ${filters.map(([k, label]) => `<button class="filter-chip${recipeFilter === k ? ' active' : ''}" data-action="recipe-filter" data-f="${k}">${esc(label)}</button>`).join('')}
    </div>
    <div id="recipe-list">${recipeListHtml()}</div>
    <a class="btn btn-secondary btn-block btn-lg" href="#/mat/nytt">+ Skapa eget recept</a>
    ${safeFrom ? `<p class="muted small" style="text-align:center;margin-top:14px">${esc(safeFrom)} Näringsvärdena är ungefärliga och gäller per portion.</p>` : ''}`;
}

function viewRecipe(el, r) {
  currentRecipe = r;
  const p = detailPortions[r.id] || r.servings;
  const factor = p / r.servings;
  const n = r.nutrition;
  const inPlan = planItemFor(r.id);
  const avoided = avoidedIn(r);
  const goal = proteinGoal();
  let goalText = '';
  if (n && goal && n.protein != null) {
    goalText = `En portion ger ca ${Math.round((n.protein / goal) * 100)} % av ditt proteinmål (${goal} g)`;
    if (state.settings.kcalGoal && n.kcal != null) goalText += ` och ${Math.round((n.kcal / state.settings.kcalGoal) * 100)} % av ditt kalorimål`;
    goalText += '.';
  }
  el.innerHTML = `
    <header class="topbar">
      <a class="icon-btn" href="#/mat" aria-label="Tillbaka">‹</a>
      <div class="topbar-title">
        <div class="title">${esc(r.name)}</div>
        <div class="sub">${esc(CATEGORY_LABEL[r.category])}${r.time ? ` · ${r.time} min` : ''}</div>
      </div>
      <button class="icon-btn${isFavorite(r.id) ? ' on' : ''}" data-action="fav" data-id="${esc(r.id)}" aria-label="Favorit">${isFavorite(r.id) ? '♥' : '♡'}</button>
    </header>
    ${avoided.length ? `<div class="banner danger"><div><b>Obs!</b> Receptet innehåller ${esc(avoided.join(', '))}.</div></div>` : ''}
    ${n ? `
      <div class="stats four">
        <div class="stat"><b>${nv(n.protein, ' g')}</b><span>Protein</span></div>
        <div class="stat"><b>${nv(n.kcal)}</b><span>kcal</span></div>
        <div class="stat"><b>${nv(n.carbs, ' g')}</b><span>Kolhydrater</span></div>
        <div class="stat"><b>${nv(n.fat, ' g')}</b><span>Fett</span></div>
      </div>
      <p class="muted small" style="margin:-2px 4px 14px">Per portion, ungefärligt. ${esc(goalText)}</p>` : '<p class="muted small">Näringsvärden är inte angivna för det här receptet.</p>'}
    ${r.tags.length ? `<div class="r-tags" style="display:flex;gap:6px;flex-wrap:wrap;margin:0 2px 12px">${r.tags.map((t) => `<span class="chip">${esc(TAGS[t])}</span>`).join('')}</div>` : ''}
    <section class="card">
      <div class="portion-row">
        <h2 style="margin:0">Ingredienser</h2>
        <div class="stepper">
          <button data-action="portions" data-d="-1" aria-label="Färre portioner">−</button>
          <span class="val">${p}</span>
          <button data-action="portions" data-d="1" aria-label="Fler portioner">+</button>
          <span class="lbl">port.</span>
        </div>
      </div>
      ${r.ingredients.length ? `<ul class="ing-list">
        ${r.ingredients.map((i) => `<li><span class="amt">${esc(fmtQty(i.amount == null ? null : i.amount * factor, i.unit))}</span><span>${esc(i.name)}</span></li>`).join('')}
      </ul>` : '<p class="muted">Inga ingredienser angivna.</p>'}
    </section>
    ${r.steps.length ? `<section class="card"><h2>Gör så här</h2><ol class="steps-list">${r.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></section>` : ''}
    ${inPlan
      ? `<a class="btn btn-secondary btn-block btn-lg" href="#/mat/plan">✓ I veckoplanen (${plural(inPlan.portions, 'portion', 'portioner')})</a>`
      : `<button class="btn btn-primary btn-block btn-lg" data-action="plan-add" data-id="${esc(r.id)}">Lägg i veckoplanen (${plural(p, 'portion', 'portioner')})</button>`}
    ${r.builtin
      ? `<button class="btn btn-outline btn-block" data-action="recipe-copy" data-id="${esc(r.id)}">Kopiera och gör egen version</button>`
      : `<a class="btn btn-outline btn-block" href="#/mat/recept/${encodeURIComponent(r.id)}/redigera">Redigera receptet</a>
         <button class="btn btn-ghost-danger btn-block" data-action="recipe-delete" data-id="${esc(r.id)}">Ta bort receptet</button>`}`;
}

function viewRecipeEditor(el, r) {
  const isNew = !r;
  const v = r || { name: '', category: 'middag', servings: 4, time: null, tags: [], ingredients: [], steps: [], nutrition: null };
  const n = v.nutrition || {};
  el.innerHTML = `
    <header class="topbar">
      <a class="icon-btn" href="${isNew ? '#/mat' : '#/mat/recept/' + encodeURIComponent(v.id)}" aria-label="Tillbaka">‹</a>
      <div class="topbar-title"><div class="title">${isNew ? 'Nytt recept' : 'Redigera recept'}</div></div>
    </header>
    <form data-form="recipe" data-id="${isNew ? '' : esc(v.id)}" novalidate>
      <label class="field"><span>Namn</span>
        <input name="name" value="${esc(v.name)}" maxlength="80" autocomplete="off" placeholder="T.ex. Kycklinggryta" required>
      </label>
      <div class="grid-2">
        <label class="field"><span>Kategori</span>
          <select name="category">${CATEGORIES.map(([k, label]) => `<option value="${k}"${v.category === k ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>
        </label>
        <label class="field"><span>Tid (minuter)</span>
          <input name="time" inputmode="numeric" value="${v.time ?? ''}" autocomplete="off" placeholder="30">
        </label>
      </div>
      <label class="field"><span>Antal portioner</span>
        <input name="servings" inputmode="numeric" value="${v.servings}" autocomplete="off">
      </label>
      <label class="field"><span>Ingredienser – en per rad</span>
        <textarea name="ingredients" rows="7" placeholder="500 g kycklingfilé&#10;3 dl ris&#10;1 gul lök&#10;2 msk olivolja&#10;salt och peppar">${esc(v.ingredients.map(ingredientToLine).join('\n'))}</textarea>
        <span class="hint">Skriv mängd, enhet och vara, t.ex. ”2 dl mjölk”. Då hamnar de rätt i inköpslistan.</span>
      </label>
      <label class="field"><span>Gör så här – ett steg per rad</span>
        <textarea name="steps" rows="5" placeholder="Koka riset.&#10;Stek kycklingen…">${esc(v.steps.join('\n'))}</textarea>
      </label>
      <h2 class="section-title">Näring per portion (valfritt)</h2>
      <div class="grid-4">
        <label class="field"><span>Protein g</span><input name="protein" inputmode="decimal" value="${n.protein ?? ''}" autocomplete="off"></label>
        <label class="field"><span>kcal</span><input name="kcal" inputmode="numeric" value="${n.kcal ?? ''}" autocomplete="off"></label>
        <label class="field"><span>Kolhydr. g</span><input name="carbs" inputmode="decimal" value="${n.carbs ?? ''}" autocomplete="off"></label>
        <label class="field"><span>Fett g</span><input name="fat" inputmode="decimal" value="${n.fat ?? ''}" autocomplete="off"></label>
      </div>
      <h2 class="section-title">Taggar</h2>
      ${Object.entries(TAGS).map(([k, label]) => `<label class="check-line"><input type="checkbox" name="tag" value="${k}"${v.tags.includes(k) ? ' checked' : ''}> ${esc(label)}</label>`).join('')}
      <button type="submit" class="btn btn-primary btn-block btn-lg">Spara receptet</button>
    </form>`;
}

function viewPlan(el) {
  const items = state.food.plan.map((p) => ({ p, r: recipeById(p.recipeId) })).filter((x) => x.r);
  let totalPortions = 0;
  let protein = 0;
  let kcal = 0;
  for (const { p, r } of items) {
    totalPortions += p.portions;
    if (r.nutrition) {
      protein += (r.nutrition.protein || 0) * p.portions;
      kcal += (r.nutrition.kcal || 0) * p.portions;
    }
  }
  const shopCount = buildShoppingList().length;
  el.innerHTML = `
    <header class="page-head"><h1>Mat</h1><div class="head-stat">Veckans matlådor & måltider</div></header>
    ${foodTabs('plan')}
    ${items.length ? `
      <div class="stats">
        <div class="stat"><b>${plural(items.length, 'recept', 'recept')}</b><span>i planen</span></div>
        <div class="stat"><b>${totalPortions}</b><span>portioner</span></div>
        <div class="stat"><b>${fmtInt(protein)} g</b><span>protein totalt</span></div>
      </div>
      ${items.map(({ p, r }) => `
        <div class="card plan-item">
          <div class="grow">
            <a class="p-name" href="#/mat/recept/${encodeURIComponent(r.id)}">${esc(r.name)}</a>
            <div class="p-sub">${r.nutrition ? `${nv(r.nutrition.protein, ' g')} protein · ${nv(r.nutrition.kcal)} kcal / portion` : esc(CATEGORY_LABEL[r.category])}</div>
            ${avoidedIn(r).length ? `<div class="p-sub" style="color:var(--danger)">⚠ Innehåller ${esc(avoidedIn(r).join(', '))}</div>` : ''}
          </div>
          <div class="stepper">
            <button data-action="plan-portions" data-id="${esc(p.id)}" data-d="-1" aria-label="Färre portioner">−</button>
            <span class="val">${p.portions}</span>
            <button data-action="plan-portions" data-id="${esc(p.id)}" data-d="1" aria-label="Fler portioner">+</button>
          </div>
          <button class="icon-btn" data-action="plan-remove" data-id="${esc(p.id)}" aria-label="Ta bort ur planen">×</button>
        </div>`).join('')}
      <p class="muted small" style="margin:2px 4px 0">Totalt ca ${fmtInt(kcal)} kcal. Siffran vid varje recept är antal portioner du vill laga.</p>
      <button class="btn btn-outline btn-block" data-action="plan-pick">+ Lägg till recept</button>
      <a class="btn btn-primary btn-block btn-lg" href="#/mat/inkop">Visa inköpslistan (${plural(shopCount, 'vara', 'varor')})</a>
      <button class="btn btn-ghost-danger btn-block" data-action="plan-clear">Ny vecka – töm planen</button>`
    : `
      <div class="empty">
        <p>Välj vad du vill laga den här veckan. Inköpslistan skapas automatiskt.</p>
        <button class="btn btn-primary" data-action="plan-pick">Välj recept</button>
      </div>
      <a class="btn btn-secondary btn-block" href="#/mat">Bläddra bland recepten</a>`}`;
}

function viewShopping(el) {
  const items = buildShoppingList();
  const checked = items.filter((i) => i.checked).length;
  const bySection = SECTIONS.map(([key, label]) => ({
    key,
    label,
    items: items.filter((i) => i.section === key)
      .sort((a, b) => (a.checked - b.checked) || a.name.localeCompare(b.name, 'sv'))
  })).filter((s) => s.items.length);

  el.innerHTML = `
    <header class="page-head"><h1>Mat</h1><div class="head-stat">Sorterad efter butiken</div></header>
    ${foodTabs('inkop')}
    <form class="add-row" data-form="shop-add" novalidate>
      <input class="input" name="vara" placeholder="Lägg till vara, t.ex. kaffe" autocomplete="off" autocapitalize="sentences" enterkeyhint="done" maxlength="80">
      <button type="submit" class="btn btn-primary">Lägg till</button>
    </form>
    ${items.length ? `
      <div class="card">
        <div class="kv" style="padding:0"><span><b>${checked}</b> av ${plural(items.length, 'vara', 'varor')} klara</span></div>
        <div class="progress-line"><div style="width:${items.length ? (checked / items.length) * 100 : 0}%"></div></div>
        <div class="grid-2" style="margin-top:10px">
          <button class="btn btn-secondary btn-sm" data-action="shop-share">Dela listan</button>
          <button class="btn btn-secondary btn-sm" data-action="shop-uncheck"${checked ? '' : ' disabled'}>Avmarkera alla</button>
        </div>
      </div>
      <div class="card shop-card">
        ${bySection.map((s) => `
          <div class="shop-section">
            <h3>${esc(s.label)}</h3>
            ${s.items.map((it) => `
              <div class="shop-row">
                <button class="shop-item${it.checked ? ' checked' : ''}" data-action="shop-toggle" data-key="${esc(it.key)}" aria-pressed="${it.checked}">
                  <span class="shop-box">${CHECK_SVG}</span>
                  <span class="s-text">
                    <span class="s-line"><span class="s-name">${esc(it.name)}</span>${it.qtyText ? `<span class="s-qty">${esc(it.qtyText)}</span>` : ''}</span>
                    ${it.sources.length ? `<span class="s-src">Till: ${esc(it.sources.join(', '))}</span>` : it.extra ? '<span class="s-src">Egen vara</span>' : ''}
                  </span>
                </button>
                ${it.extra ? `<button class="icon-btn" data-action="shop-remove" data-id="${esc(it.id)}" aria-label="Ta bort ${esc(it.name)}">×</button>` : ''}
              </div>`).join('')}
          </div>`).join('')}
      </div>`
    : `
      <div class="empty">
        <p>Inköpslistan skapas automatiskt från veckoplanen. Du kan också lägga till egna varor ovan.</p>
        <a class="btn btn-primary" href="#/mat/plan">Till veckoplanen</a>
      </div>`}`;
}

/* =================================================================
   Vy: Mer (backup, inställningar, installation)
   ================================================================= */

let deferredInstall = null;
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function viewMore(el) {
  const s = state.settings;
  const last = state.meta.lastBackupAt;
  const restOpts = REST_OPTIONS.map((sec) => `<option value="${sec}" ${s.restSeconds === sec ? 'selected' : ''}>${sec ? fmtClock(sec) + ' min' : 'Av'}</option>`).join('');
  const counts = `${plural(finishedWorkouts().length, 'loggat pass', 'loggade pass')}, ${plural(state.templates.length, 'passmall', 'passmallar')}, ${plural(activeExercises().length, 'övning', 'övningar')} och ${plural(state.recipes.length, 'eget recept', 'egna recept')}`;

  let install;
  if (isStandalone()) {
    install = '<p class="muted">✓ Appen är installerad på hemskärmen.</p>';
  } else if (deferredInstall) {
    install = '<p class="muted">Lägg Momentum på hemskärmen så öppnas den som en vanlig app och fungerar offline.</p><button class="btn btn-primary btn-block" data-action="install">Installera appen</button>';
  } else if (isIOS()) {
    install = `<p class="muted">Lägg Momentum på hemskärmen så öppnas den som en vanlig app:</p>
      <ol class="steps"><li>Öppna sidan i <b>Safari</b>.</li><li>Tryck på <b>Dela</b>-knappen (fyrkant med pil upp).</li><li>Välj <b>Lägg till på hemskärmen</b>.</li></ol>`;
  } else {
    install = `<p class="muted">Lägg Momentum på hemskärmen så öppnas den som en vanlig app:</p>
      <ol class="steps"><li>Tryck på menyn <b>⋮</b> i Chrome.</li><li>Välj <b>Installera app</b> eller <b>Lägg till på startskärmen</b>.</li></ol>`;
  }

  el.innerHTML = `
    <header class="page-head"><h1>Mer</h1></header>
    ${storageWarning()}
    <section class="card">
      <h2>Backup</h2>
      <p class="muted">All data finns bara i den här telefonen. Spara en backupfil ibland, t.ex. i Filer/iCloud eller Google Drive – då kan du återställa allt om du byter telefon.</p>
      <div class="kv"><span>Senaste backup</span><b>${last ? esc(cap(fmtDay(last))) : 'Aldrig'}</b></div>
      <p class="muted small">I appen nu: ${esc(counts)}.</p>
      <button class="btn btn-primary btn-block" data-action="export">Exportera backup</button>
      <button class="btn btn-secondary btn-block" data-action="import">Importera backup</button>
    </section>
    <section class="card">
      <h2>Kost</h2>
      <div class="kv"><span>Kroppsvikt</span><b>${s.bodyWeight ? fmtNum(s.bodyWeight) + ' kg' : '–'}</b></div>
      <div class="kv"><span>Proteinmål</span><b>${proteinGoal() ? proteinGoal() + ' g/dag' : '–'}</b></div>
      <div class="kv"><span>Kalorimål</span><b>${s.kcalGoal ? fmtInt(s.kcalGoal) + ' kcal/dag' : '–'}</b></div>
      <button class="btn btn-secondary btn-block" data-action="edit-goals">Ändra mål</button>
      <label class="field" style="margin-bottom:4px"><span>Varna för ingredienser</span>
        <input data-input="avoid" value="${esc(s.avoid.join(', '))}" placeholder="t.ex. valnöt, räkor" autocomplete="off" autocapitalize="off">
        <span class="hint">Separera med komma. Recept som innehåller något av dem får en tydlig varning.</span>
      </label>
    </section>
    <section class="card">
      <h2>Vilotimer</h2>
      <label class="field" style="margin-bottom:6px"><span>Vilotid mellan set</span>
        <select data-change="rest-setting">${restOpts}</select>
      </label>
      <p class="muted small">Startar automatiskt när du bockar av ett set.</p>
    </section>
    <section class="card">
      <h2>Installera</h2>
      ${install}
    </section>
    <section class="card">
      <h2>Lagring</h2>
      <div class="kv"><span>Skyddad lagring</span><b id="persist-status">Kontrollerar…</b></div>
      <div class="kv"><span>Använt utrymme</span><b id="storage-usage">–</b></div>
      <p class="muted small" id="persist-help"></p>
    </section>
    <section class="card">
      <h2>Om Momentum</h2>
      <p class="muted">Version ${APP_VERSION} · dataformat ${SCHEMA_VERSION}<br>Ingen inloggning och ingen server – varje person har sin egen data i sin egen telefon.</p>
    </section>
    <button class="btn btn-ghost-danger btn-block" data-action="wipe-all">Radera all data</button>`;

  fillStorageInfo();
}

async function fillStorageInfo() {
  const statusEl = $('#persist-status');
  const usageEl = $('#storage-usage');
  const helpEl = $('#persist-help');
  if (!statusEl) return;
  const st = navigator.storage;
  if (st && st.persisted) {
    try {
      const persisted = await st.persisted();
      statusEl.textContent = persisted ? 'Ja ✓' : 'Nej';
      helpEl.textContent = persisted
        ? 'Webbläsaren har lovat att inte rensa appens data automatiskt.'
        : 'Webbläsaren kan i värsta fall rensa data om telefonen får ont om utrymme. Installera appen på hemskärmen och ta backup regelbundet.';
      if (!persisted && st.persist) {
        helpEl.insertAdjacentHTML('afterend', '<button class="btn btn-secondary btn-block" data-action="request-persist">Be om skyddad lagring</button>');
      }
    } catch {
      statusEl.textContent = 'Okänt';
    }
  } else {
    statusEl.textContent = 'Stöds inte';
    helpEl.textContent = 'Ta backup regelbundet för säkerhets skull.';
  }
  if (st && st.estimate) {
    try {
      const est = await st.estimate();
      if (usageEl) usageEl.textContent = est.usage != null ? `${Math.max(1, Math.round(est.usage / 1024))} kB` : '–';
    } catch { /* ignorera */ }
  }
}

async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch { /* ignorera */ }
  return false;
}

/* ---------- Backup: export & import ---------- */

function exportBackup() {
  flushSaves();
  const payload = {
    app: 'Momentum',
    schemaVersion: SCHEMA_VERSION,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    settings: state.settings,
    exercises: state.exercises,
    templates: state.templates,
    workouts: state.workouts,
    recipes: state.recipes,
    food: state.food
  };
  const json = JSON.stringify(payload, null, 1);
  const filename = `momentum-backup-${toDateInput(Date.now())}.json`;
  const file = new File([json], filename, { type: 'application/json' });

  const done = () => {
    state.meta.lastBackupAt = Date.now();
    setMeta('lastBackupAt', state.meta.lastBackupAt);
    rerender();
  };

  // iPhone: dela-menyn ("Spara i Filer") fungerar bäst. Övriga: vanlig nedladdning.
  if (isIOS() && navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: 'Momentum backup' })
      .then(() => { done(); toast('Backup sparad ✓'); })
      .catch((err) => {
        if (err && err.name === 'AbortError') return;
        downloadFile(file);
        done();
      });
    return;
  }
  downloadFile(file);
  done();
  toast('Backupfilen är nedladdad ✓');
}

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function importBackupFile(file) {
  let obj;
  try {
    obj = JSON.parse(await file.text());
  } catch {
    toast('Filen gick inte att läsa. Välj en backupfil från Momentum (.json).', 'error');
    return;
  }
  if (!obj || obj.app !== 'Momentum' || !Array.isArray(obj.workouts)) {
    toast('Det här är ingen backupfil från Momentum.', 'error');
    return;
  }
  let data;
  try {
    data = normalizeData(migrateData(obj));
  } catch (err) {
    toast(err.message, 'error');
    return;
  }
  const exportedAt = Date.parse(obj.exportedAt);
  const date = Number.isFinite(exportedAt) ? fmtDay(exportedAt) : 'okänt datum';
  const hasData = state.workouts.length || state.templates.length || state.exercises.length || state.recipes.length;
  const parts = [
    plural(data.workouts.filter((w) => w.finishedAt).length, 'loggat pass', 'loggade pass'),
    plural(data.templates.length, 'passmall', 'passmallar'),
    plural(data.exercises.filter((e) => !e.archived).length, 'övning', 'övningar')
  ];
  if (data.recipes.length) parts.push(plural(data.recipes.length, 'eget recept', 'egna recept'));
  const ok = await confirmSheet({
    title: 'Återställ backup?',
    text: `Backupen är från ${date} och innehåller ${parts.slice(0, -1).join(', ')} och ${parts[parts.length - 1]}.` +
      (hasData ? '\n\nAll data som finns i appen nu ersätts med backupen.' : ''),
    ok: hasData ? 'Ersätt med backupen' : 'Återställ',
    danger: !!hasData
  });
  if (!ok) return;

  dropPendingSaves();
  stopRest();
  try {
    await DB.replaceAll(data);
  } catch (err) {
    toast('Kunde inte återställa: ' + err.message, 'error');
    return;
  }
  state.exercises = data.exercises;
  state.templates = data.templates;
  state.workouts = data.workouts;
  state.recipes = data.recipes;
  state.food = data.food;
  state.settings = data.settings;
  markOnboarded();
  // Backupfilen finns ju redan – påminn inte direkt om en ny backup
  if (Number.isFinite(exportedAt) && exportedAt > (state.meta.lastBackupAt || 0)) {
    state.meta.lastBackupAt = exportedAt;
    setMeta('lastBackupAt', exportedAt);
  }
  toast('Backupen är återställd ✓');
  if (location.hash === '#/' || location.hash === '') render();
  else location.hash = '#/';
}

/* =================================================================
   Knapptryck (actions)
   ================================================================= */

const actions = {
  // Start & onboarding
  'onboard-program': () => {
    seedProgram();
    toast('Dina 3 pass är tillagda');
    rerender();
  },
  'onboard-empty': () => {
    markOnboarded();
    location.hash = '#/pass';
  },
  'start-template': async (el) => {
    const tpl = state.templates.find((t) => t.id === el.dataset.id);
    if (!tpl) return;
    const active = activeWorkout();
    if (active) {
      const v = await actionSheet(`Du har redan ett pass igång (${active.name})`, [
        { label: `Fortsätt ${active.name}`, value: 'resume' },
        { label: `Avbryt ${active.name} och starta ${tpl.name}`, value: 'replace', danger: true }
      ]);
      if (v === 'resume') location.hash = '#/workout';
      if (v === 'replace') {
        removeWorkout(active);
        startWorkout(tpl);
      }
      return;
    }
    startWorkout(tpl);
  },
  'start-empty': () => {
    if (activeWorkout()) {
      location.hash = '#/workout';
      return;
    }
    startWorkout(null);
  },
  'snooze-backup': () => {
    state.meta.backupSnoozedAt = Date.now();
    setMeta('backupSnoozedAt', state.meta.backupSnoozedAt);
    rerender();
  },

  // Loggning
  'toggle-set': (el) => {
    const w = currentWorkout;
    if (!w) return;
    const i = Number(el.dataset.ex);
    const j = Number(el.dataset.set);
    const set = w.exercises[i] && w.exercises[i].sets[j];
    if (!set) return;
    if (set.done) {
      set.done = false;
      set.doneAt = null;
    } else {
      if (!set.reps) {
        const input = document.querySelector(`.set-input[data-ex="${i}"][data-set="${j}"][data-field="reps"]`);
        if (input) {
          input.classList.remove('invalid');
          void input.offsetWidth; // starta om animationen
          input.classList.add('invalid');
          input.focus();
        }
        toast('Fyll i antal reps först');
        return;
      }
      if (set.weight == null) set.weight = 0;
      set.done = true;
      set.doneAt = Date.now();
      if (currentMode === 'active') startRest(state.settings.restSeconds);
    }
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    saveNow('workouts', w);
    refreshCard(i);
  },
  'use-prev': (el) => {
    const w = currentWorkout;
    if (!w) return;
    const i = Number(el.dataset.ex);
    const j = Number(el.dataset.set);
    const entry = w.exercises[i];
    const prev = entry && prevFor(w, entry);
    const p = prev && prev.sets[j];
    if (!p) return;
    entry.sets[j].weight = p.weight;
    entry.sets[j].reps = p.reps;
    saveNow('workouts', w);
    refreshCard(i);
  },
  'add-set': (el) => {
    const w = currentWorkout;
    const i = Number(el.dataset.ex);
    const entry = w && w.exercises[i];
    if (!entry) return;
    const lastSet = entry.sets[entry.sets.length - 1];
    let weight = lastSet ? lastSet.weight : null;
    let reps = lastSet ? lastSet.reps : null;
    if (!lastSet) {
      const prev = prevFor(w, entry);
      const p = prev && prev.sets[0];
      if (p) ({ weight, reps } = p);
    }
    entry.sets.push({ weight, reps, done: false, doneAt: null });
    saveNow('workouts', w);
    refreshCard(i);
  },
  'remove-set': async (el) => {
    const w = currentWorkout;
    const i = Number(el.dataset.ex);
    const entry = w && w.exercises[i];
    if (!entry || !entry.sets.length) return;
    const lastSet = entry.sets[entry.sets.length - 1];
    if (lastSet.done) {
      const ok = await confirmSheet({ title: `Ta bort set ${entry.sets.length}?`, text: 'Setet är redan avbockat.', ok: 'Ta bort set', danger: true });
      if (!ok) return;
    }
    entry.sets.pop();
    saveNow('workouts', w);
    refreshCard(i);
  },
  'ex-menu': async (el) => {
    const w = currentWorkout;
    const i = Number(el.dataset.ex);
    const entry = w && w.exercises[i];
    if (!entry) return;
    const alts = (entry.alternates || []).filter((id) => exById(id));
    const opts = alts.map((id) => ({ label: `⇄  Byt till ${exName(id)}`, value: 'alt:' + id }));
    if (i > 0) opts.push({ label: '↑  Flytta upp', value: 'up' });
    if (i < w.exercises.length - 1) opts.push({ label: '↓  Flytta ned', value: 'down' });
    opts.push({ label: '⇄  Byt till en annan övning', value: 'swap' });
    opts.push({ label: '✎  Byt namn på övningen', value: 'rename' });
    opts.push({ label: 'Ta bort övningen från passet', value: 'remove', danger: true });
    const v = await actionSheet(exName(entry.exerciseId), opts);
    if (!v || currentWorkout !== w) return;
    const hasDone = entry.sets.some((s) => s.done);
    const confirmDrop = () => (hasDone
      ? confirmSheet({ title: 'Byta övning?', text: 'Avbockade set för den här övningen i passet raderas.', ok: 'Byt övning', danger: true })
      : Promise.resolve(true));
    if (v === 'up' || v === 'down') {
      const j = v === 'up' ? i - 1 : i + 1;
      [w.exercises[i], w.exercises[j]] = [w.exercises[j], w.exercises[i]];
    } else if (v === 'rename') {
      await renameExercise(entry.exerciseId);
      rerender();
      return;
    } else if (v === 'remove') {
      if (hasDone) {
        const ok = await confirmSheet({ title: 'Ta bort övningen?', text: 'Avbockade set för övningen i det här passet raderas.', ok: 'Ta bort', danger: true });
        if (!ok) return;
      }
      w.exercises.splice(i, 1);
    } else if (v.startsWith('alt:')) {
      const altId = v.slice(4);
      if (!(await confirmDrop())) return;
      const others = [entry.exerciseId, ...alts.filter((id) => id !== altId)];
      w.exercises[i] = createEntry(altId, entry.target, others);
    } else if (v === 'swap') {
      const newId = await pickExercise({ title: 'Byt till…', exclude: w.exercises.map((e) => e.exerciseId) });
      if (!newId || currentWorkout !== w) return;
      if (!(await confirmDrop())) return;
      w.exercises[i] = createEntry(newId, entry.target, entry.alternates || []);
    }
    saveNow('workouts', w);
    rerender();
  },
  'add-exercise': async () => {
    const w = currentWorkout;
    if (!w) return;
    const id = await pickExercise({ title: 'Lägg till övning', exclude: w.exercises.map((e) => e.exerciseId) });
    if (!id || currentWorkout !== w) return;
    w.exercises.push(createEntry(id, null));
    saveNow('workouts', w);
    rerender();
    const card = document.querySelector(`[data-card="${w.exercises.length - 1}"]`);
    if (card) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
  },
  'finish-workout': async () => {
    const w = currentWorkout;
    if (!w || currentMode !== 'active') return;
    flushSaves();
    const c = setCounts(w);
    if (c.done === 0) {
      const discard = await confirmSheet({
        title: 'Inga set är avbockade',
        text: 'Tryck på ✓ efter varje set du gjort.\nVill du avbryta passet istället? Då sparas ingenting.',
        ok: 'Avbryt passet', cancel: 'Fortsätt träna', danger: true
      });
      if (discard) {
        removeWorkout(w);
        stopRest();
        location.hash = '#/';
      }
      return;
    }
    const undone = c.total - c.done;
    const ok = await confirmSheet({
      title: 'Avsluta passet?',
      text: undone
        ? `${c.done} set är klara. ${undone === 1 ? '1 set som inte är avbockat' : undone + ' set som inte är avbockade'} sparas inte.`
        : `Alla ${c.done} set är klara. Snyggt jobbat!`,
      ok: 'Avsluta och spara', cancel: 'Fortsätt träna'
    });
    if (!ok || currentWorkout !== w) return;
    const now = Date.now();
    const lastDone = Math.max(0, ...w.exercises.flatMap((e) => e.sets.map((s) => s.doneAt || 0)));
    // Glömt avsluta? Då räknas passet som slut strax efter sista setet.
    w.finishedAt = now - w.startedAt > 4 * 3600000 && lastDone > w.startedAt ? lastDone + 60000 : now;
    finalizeWorkout(w);
    saveNow('workouts', w);
    stopRest();
    requestPersist();
    toast('Passet är sparat 💪');
    location.hash = '#/historik/' + w.id;
  },
  'cancel-workout': async () => {
    const w = currentWorkout;
    if (!w) return;
    const ok = await confirmSheet({ title: 'Avbryt passet?', text: 'Allt du loggat i det här passet raderas.', ok: 'Avbryt och radera', cancel: 'Fortsätt träna', danger: true });
    if (!ok) return;
    removeWorkout(w);
    stopRest();
    location.hash = '#/';
  },
  'done-editing': async () => {
    const w = currentWorkout;
    if (!w || currentMode !== 'edit') return;
    flushSaves();
    const c = setCounts(w);
    if (c.done === 0) {
      const del = await confirmSheet({ title: 'Inga set kvar', text: 'Passet har inga avbockade set. Vill du ta bort hela passet?', ok: 'Ta bort passet', cancel: 'Fortsätt redigera', danger: true });
      if (!del) return;
      removeWorkout(w);
      location.hash = '#/historik';
      return;
    }
    if (c.total > c.done) {
      const n = c.total - c.done;
      const ok = await confirmSheet({ title: 'Spara ändringarna?', text: `${n === 1 ? '1 set som inte är avbockat' : n + ' set som inte är avbockade'} tas bort.`, ok: 'Spara', cancel: 'Fortsätt redigera' });
      if (!ok) return;
    }
    finalizeWorkout(w);
    saveNow('workouts', w);
    toast('Ändringarna är sparade');
    location.hash = '#/historik/' + w.id;
  },
  'delete-workout': async (el) => {
    const w = state.workouts.find((x) => x.id === el.dataset.id);
    if (!w) return;
    const ok = await confirmSheet({ title: 'Ta bort passet?', text: `${w.name}, ${fmtDay(w.startedAt)}. Det går inte att ångra.`, ok: 'Ta bort', danger: true });
    if (!ok) return;
    removeWorkout(w);
    toast('Passet är borttaget');
    location.hash = '#/historik';
  },

  // Vilotimer
  'rest-adjust': (el) => {
    if (!rest.endAt) return;
    const sec = Number(el.dataset.sec);
    rest.endAt += sec * 1000;
    rest.total = Math.max(1, rest.total + sec);
    if (rest.endAt <= Date.now()) stopRest();
    else renderRestBar();
  },
  'rest-skip': () => stopRest(),

  // Passmallar
  'new-template': async () => {
    const r = await promptSheet({ title: 'Nytt pass', placeholder: 'T.ex. Push, Ben eller Överkropp', ok: 'Skapa' });
    if (!r || !r.value) return;
    const tpl = { id: uid(), name: r.value, order: state.templates.length ? Math.max(...state.templates.map((t) => t.order)) + 1 : 0, items: [], createdAt: Date.now() };
    state.templates.push(tpl);
    putRec('templates', tpl);
    markOnboarded();
    location.hash = '#/pass/' + tpl.id;
  },
  'tpl-move': (el) => {
    moveTemplate(el.dataset.id, Number(el.dataset.dir));
    rerender();
  },
  'tpl-add-ex': async () => {
    const t = currentTemplate;
    if (!t) return;
    const id = await pickExercise({ title: 'Lägg till övning', exclude: t.items.map((it) => it.exerciseId) });
    if (!id || currentTemplate !== t) return;
    t.items.push({ exerciseId: id, sets: 3, reps: '8–12', alternates: [] });
    saveNow('templates', t);
    rerender();
  },
  'tpl-item-move': (el) => {
    const t = currentTemplate;
    const i = Number(el.dataset.i);
    const j = i + Number(el.dataset.dir);
    if (!t || j < 0 || j >= t.items.length) return;
    [t.items[i], t.items[j]] = [t.items[j], t.items[i]];
    saveNow('templates', t);
    rerender();
  },
  'tpl-item-remove': (el) => {
    const t = currentTemplate;
    if (!t) return;
    t.items.splice(Number(el.dataset.i), 1);
    saveNow('templates', t);
    rerender();
  },
  'tpl-sets': (el) => {
    const t = currentTemplate;
    const it = t && t.items[Number(el.dataset.i)];
    if (!it) return;
    it.sets = Math.min(10, Math.max(1, it.sets + Number(el.dataset.d)));
    saveNow('templates', t);
    rerender();
  },
  'tpl-alt-add': async (el) => {
    const t = currentTemplate;
    const it = t && t.items[Number(el.dataset.i)];
    if (!it) return;
    const taken = [it.exerciseId, ...(it.alternates || [])];
    const id = await pickExercise({ title: `Växla ${exName(it.exerciseId)} med…`, exclude: taken });
    if (!id || currentTemplate !== t || taken.includes(id)) return;
    it.alternates = [...(it.alternates || []), id];
    saveNow('templates', t);
    rerender();
    toast('Övningarna växlar nu varannan gång');
  },
  'tpl-alt-remove': (el) => {
    const t = currentTemplate;
    const it = t && t.items[Number(el.dataset.i)];
    if (!it) return;
    it.alternates = (it.alternates || []).filter((a) => a !== el.dataset.alt);
    saveNow('templates', t);
    rerender();
  },
  'rename-exercise': async (el) => {
    if (await renameExercise(el.dataset.id)) rerender();
  },
  'delete-template': async () => {
    const t = currentTemplate;
    if (!t) return;
    const ok = await confirmSheet({ title: `Ta bort passet ”${t.name}”?`, text: 'Dina loggade pass i historiken påverkas inte.', ok: 'Ta bort passet', danger: true });
    if (!ok) return;
    cancelSave('templates', t.id);
    state.templates = state.templates.filter((x) => x.id !== t.id);
    delRec('templates', t.id);
    toast('Passet är borttaget');
    location.hash = '#/pass';
  },

  // Övningar
  'new-exercise': async () => {
    const r = await promptSheet({ title: 'Ny övning', placeholder: 'T.ex. Bänkpress', ok: 'Skapa' });
    if (!r || !r.value) return;
    const exists = state.exercises.some((e) => !e.archived && lower(e.name) === lower(r.value));
    createExercise(r.value);
    markOnboarded();
    rerender();
    toast(exists ? 'Övningen finns redan' : 'Övningen är skapad');
  },
  'edit-exercise': async (el) => {
    const ex = exById(el.dataset.id);
    if (!ex) return;
    const r = await promptSheet({
      title: 'Byt namn på övningen',
      value: ex.name,
      hint: 'Namnet ändras överallt, även i historiken.',
      extra: '<button type="button" class="btn btn-ghost-danger btn-block" data-sheet-value="delete">Ta bort övningen</button>'
    });
    if (r === 'delete') {
      await deleteExercise(ex);
      return;
    }
    if (!r || !r.value || r.value === ex.name) return;
    const clash = state.exercises.find((e) => e.id !== ex.id && !e.archived && lower(e.name) === lower(r.value));
    if (clash) {
      toast('Det finns redan en övning med det namnet', 'error');
      return;
    }
    ex.name = r.value.slice(0, 60);
    putRec('exercises', ex);
    rerender();
    toast('Namnet är ändrat');
  },

  // Recept
  'recipe-filter': (el) => {
    recipeFilter = el.dataset.f;
    rerender();
  },
  'fav': (el) => {
    const id = el.dataset.id;
    const favs = state.food.favorites;
    state.food.favorites = favs.includes(id) ? favs.filter((f) => f !== id) : [...favs, id];
    saveFood();
    rerender();
  },
  'portions': (el) => {
    const r = currentRecipe;
    if (!r) return;
    detailPortions[r.id] = Math.min(50, Math.max(1, (detailPortions[r.id] || r.servings) + Number(el.dataset.d)));
    rerender();
  },
  'edit-goals': async () => {
    const r = await goalsSheet();
    if (!r) return;
    state.settings.bodyWeight = r.weight;
    state.settings.kcalGoal = r.kcal;
    saveSettings();
    rerender();
    toast(r.weight ? `Proteinmål: ${proteinGoal()} g per dag` : 'Målen är sparade');
  },
  'recipe-copy': (el) => {
    const src = recipeById(el.dataset.id);
    if (!src) return;
    const copy = {
      ...JSON.parse(JSON.stringify(src)),
      id: uid(),
      builtin: false,
      name: `${src.name} (egen)`.slice(0, 80),
      createdAt: Date.now()
    };
    state.recipes.push(copy);
    putRec('recipes', copy);
    toast('Kopian är skapad – ändra den som du vill');
    location.hash = `#/mat/recept/${encodeURIComponent(copy.id)}/redigera`;
  },
  'recipe-delete': async (el) => {
    const r = state.recipes.find((x) => x.id === el.dataset.id);
    if (!r) return;
    const ok = await confirmSheet({ title: `Ta bort ”${r.name}”?`, text: 'Receptet tas också bort ur veckoplanen.', ok: 'Ta bort receptet', danger: true });
    if (!ok) return;
    state.recipes = state.recipes.filter((x) => x.id !== r.id);
    delRec('recipes', r.id);
    state.food.plan = state.food.plan.filter((p) => p.recipeId !== r.id);
    state.food.favorites = state.food.favorites.filter((f) => f !== r.id);
    saveFood();
    toast('Receptet är borttaget');
    location.hash = '#/mat';
  },

  // Veckoplan
  'plan-add': (el) => {
    const r = recipeById(el.dataset.id);
    if (!r || planItemFor(r.id)) return;
    state.food.plan.push({ id: uid(), recipeId: r.id, portions: detailPortions[r.id] || r.servings });
    saveFood();
    rerender();
    toast('Tillagt i veckoplanen ✓');
  },
  'plan-pick': async () => {
    const id = await pickRecipe();
    if (!id) return;
    const r = recipeById(id);
    const existing = planItemFor(id);
    if (existing) existing.portions = Math.min(99, existing.portions + r.servings);
    else state.food.plan.push({ id: uid(), recipeId: id, portions: r.servings });
    saveFood();
    rerender();
  },
  'plan-portions': (el) => {
    const p = state.food.plan.find((x) => x.id === el.dataset.id);
    if (!p) return;
    p.portions = Math.min(99, Math.max(1, p.portions + Number(el.dataset.d)));
    saveFood();
    rerender();
  },
  'plan-remove': (el) => {
    state.food.plan = state.food.plan.filter((x) => x.id !== el.dataset.id);
    saveFood();
    rerender();
  },
  'plan-clear': async () => {
    const ok = await confirmSheet({ title: 'Börja om med en ny vecka?', text: 'Veckoplanen och inköpslistan töms. Recepten finns kvar.', ok: 'Töm planen', danger: true });
    if (!ok) return;
    state.food.plan = [];
    state.food.checked = {};
    state.food.extras = [];
    saveFood();
    rerender();
    toast('Klart – välj recept för nya veckan');
  },

  // Inköpslista
  'shop-toggle': (el) => {
    const key = el.dataset.key;
    if (key.startsWith('x:')) {
      const x = state.food.extras.find((e) => e.id === key.slice(2));
      if (x) x.checked = !x.checked;
    } else if (state.food.checked[key]) {
      delete state.food.checked[key];
    } else {
      state.food.checked[key] = true;
    }
    saveFood();
    rerender();
  },
  'shop-remove': (el) => {
    state.food.extras = state.food.extras.filter((x) => x.id !== el.dataset.id);
    saveFood();
    rerender();
  },
  'shop-uncheck': () => {
    state.food.checked = {};
    state.food.extras.forEach((x) => { x.checked = false; });
    saveFood();
    rerender();
  },
  'shop-share': async () => {
    const items = buildShoppingList().filter((i) => !i.checked);
    if (!items.length) {
      toast('Allt är redan avbockat');
      return;
    }
    const lines = ['Inköpslista'];
    for (const [key, label] of SECTIONS) {
      const list = items.filter((i) => i.section === key).sort((a, b) => a.name.localeCompare(b.name, 'sv'));
      if (!list.length) continue;
      lines.push('', label.replace(/ –.*$/, ''));
      for (const i of list) lines.push(`- ${i.name}${i.qtyText ? ` (${i.qtyText})` : ''}`);
    }
    const text = lines.join('\n');
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        await navigator.share({ text });
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast('Listan är kopierad – klistra in den där du vill');
    } catch {
      toast('Kunde inte dela listan', 'error');
    }
  },

  // Mer
  'export': () => exportBackup(),
  'import': () => {
    const input = $('#import-file');
    input.value = '';
    input.click();
  },
  'request-persist': async () => {
    const ok = await requestPersist();
    toast(ok ? 'Skyddad lagring är på ✓' : 'Webbläsaren sa nej just nu. Installera appen på hemskärmen och försök igen.');
    rerender();
  },
  'install': async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    try { await deferredInstall.userChoice; } catch { /* ignorera */ }
    deferredInstall = null;
    rerender();
  },
  'wipe-all': async () => {
    const ok = await confirmSheet({
      title: 'Radera all data?',
      text: 'Alla pass, övningar, recept och all historik raderas från den här telefonen. Det går inte att ångra.\n\nTa en backup först om du vill kunna få tillbaka datan.',
      ok: 'Radera allt', danger: true
    });
    if (!ok) return;
    dropPendingSaves();
    stopRest();
    await persist([
      ...DATA_STORES.map((store) => ({ store, type: 'clear' })),
      { store: 'meta', type: 'clear' },
      { store: 'meta', type: 'put', key: 'schemaVersion', value: SCHEMA_VERSION }
    ]);
    state.exercises = [];
    state.templates = [];
    state.workouts = [];
    state.recipes = [];
    state.food = emptyFood();
    state.settings = { ...DEFAULT_SETTINGS, avoid: [...DEFAULT_SETTINGS.avoid] };
    state.meta = { onboarded: false, lastBackupAt: null, backupSnoozedAt: null };
    toast('All data är raderad');
    location.hash = '#/';
    render();
  },
  'apply-update': () => applyUpdate()
};

/* ---------- Formulär ---------- */

const forms = {
  'shop-add': (form) => {
    const input = form.querySelector('[name="vara"]');
    const name = input.value.trim();
    if (!name) {
      input.focus();
      return;
    }
    state.food.extras.push({ id: uid(), name: name.slice(0, 80), section: guessSection(name), checked: false });
    saveFood();
    rerender();
    const again = $('[data-form="shop-add"] input');
    if (again) again.focus();
  },
  'recipe': (form) => {
    const field = (n) => form.querySelector(`[name="${n}"]`);
    const f = { name: field('name'), category: field('category'), servings: field('servings'), time: field('time'),
      ingredients: field('ingredients'), steps: field('steps'), protein: field('protein'), kcal: field('kcal'),
      carbs: field('carbs'), fat: field('fat') };
    const name = f.name.value.trim();
    if (!name) {
      f.name.classList.add('invalid');
      f.name.focus();
      toast('Ge receptet ett namn');
      return;
    }
    const nums = ['protein', 'kcal', 'carbs', 'fat'].map((k) => parseNum(f[k].value));
    const r0 = (x) => (x == null ? null : Math.max(0, Math.round(x)));
    const nutrition = nums.some((x) => x != null)
      ? { protein: r0(nums[0]), kcal: r0(nums[1]), carbs: r0(nums[2]), fat: r0(nums[3]) }
      : null;
    const id = form.dataset.id;
    const existing = id ? state.recipes.find((r) => r.id === id) : null;
    const recipe = {
      ...(existing || {}),
      id: existing ? existing.id : uid(),
      builtin: false,
      name: name.slice(0, 80),
      category: CATEGORY_LABEL[f.category.value] ? f.category.value : 'middag',
      servings: clampInt(parseNum(f.servings.value), 1, 50, 1),
      time: parseNum(f.time.value) ? Math.round(parseNum(f.time.value)) : null,
      tags: [...form.querySelectorAll('input[name="tag"]:checked')].map((c) => c.value),
      ingredients: f.ingredients.value.split('\n').map(parseIngredientLine).filter(Boolean),
      steps: f.steps.value.split('\n').map((s) => s.trim()).filter(Boolean),
      nutrition,
      createdAt: existing ? existing.createdAt : Date.now()
    };
    if (existing) Object.assign(existing, recipe);
    else state.recipes.push(recipe);
    putRec('recipes', existing || recipe);
    const avoided = avoidedIn(recipe);
    toast(avoided.length ? `Sparat – obs, innehåller ${avoided.join(', ')}` : 'Receptet är sparat ✓', avoided.length ? 'error' : '');
    location.hash = `#/mat/recept/${encodeURIComponent(recipe.id)}`;
  }
};

/* ---------- Textfält ---------- */

let avoidTimer = null;

const inputs = {
  'set-field': (el) => {
    const w = currentWorkout;
    if (!w) return;
    const i = Number(el.dataset.ex);
    const j = Number(el.dataset.set);
    const f = el.dataset.field;
    const entry = w.exercises[i];
    if (!entry || !entry.sets[j]) return;
    const val = f === 'weight' ? parseWeight(el.value) : parseReps(el.value);
    const old = entry.sets[j][f];
    entry.sets[j][f] = val;
    el.classList.remove('invalid');
    // Samma ändring på kommande set som hade samma värde och inte är klara än
    for (let k = j + 1; k < entry.sets.length; k++) {
      const s = entry.sets[k];
      if (!s.done && s[f] === old) {
        s[f] = val;
        const other = document.querySelector(`.set-input[data-ex="${i}"][data-set="${k}"][data-field="${f}"]`);
        if (other) other.value = f === 'weight' ? fmtNum(val) : (val ?? '');
      }
    }
    saveSoon('workouts', w);
  },
  'workout-note': (el) => {
    if (!currentWorkout) return;
    currentWorkout.note = el.value.slice(0, 1000);
    saveSoon('workouts', currentWorkout);
  },
  'workout-name': (el) => {
    if (!currentWorkout) return;
    currentWorkout.name = el.value.trim().slice(0, 60) || 'Pass';
    saveSoon('workouts', currentWorkout);
  },
  'tpl-name': (el) => {
    if (!currentTemplate) return;
    currentTemplate.name = el.value.trim().slice(0, 60) || 'Namnlöst pass';
    saveSoon('templates', currentTemplate);
  },
  'tpl-reps': (el) => {
    const t = currentTemplate;
    const it = t && t.items[Number(el.dataset.i)];
    if (!it) return;
    it.reps = el.value.trim().slice(0, 12);
    saveSoon('templates', t);
  },
  'recipe-search': (el) => {
    recipeQuery = el.value;
    const list = $('#recipe-list');
    if (list) list.innerHTML = recipeListHtml();
  },
  'avoid': (el) => {
    state.settings.avoid = el.value.split(',').map(lower).filter(Boolean).slice(0, 20);
    clearTimeout(avoidTimer);
    avoidTimer = setTimeout(saveSettings, 400);
  }
};

const changes = {
  'rest-setting': (el) => {
    state.settings.restSeconds = Number(el.value) || 0;
    saveSettings();
    toast(state.settings.restSeconds ? `Vilotid: ${fmtClock(state.settings.restSeconds)} min` : 'Vilotimern är avstängd');
  },
  'workout-date': (el) => {
    const w = currentWorkout;
    if (!w || !el.value) return;
    const [y, m, d] = el.value.split('-').map(Number);
    const start = new Date(w.startedAt);
    start.setFullYear(y, m - 1, d);
    const delta = start.getTime() - w.startedAt;
    w.startedAt += delta;
    if (w.finishedAt) w.finishedAt += delta;
    w.exercises.forEach((e) => e.sets.forEach((s) => { if (s.doneAt) s.doneAt += delta; }));
    saveNow('workouts', w);
    rerender();
  }
};

/* =================================================================
   Händelser
   ================================================================= */

document.addEventListener('click', (e) => {
  const closeEl = e.target.closest('[data-sheet-close]');
  if (closeEl) {
    e.preventDefault();
    closeSheet(null);
    return;
  }
  const valueEl = e.target.closest('[data-sheet-value]');
  if (valueEl) {
    e.preventDefault();
    closeSheet(valueEl.dataset.sheetValue);
    return;
  }
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.action];
  if (!fn) return;
  e.preventDefault();
  const fail = (err) => {
    console.error(err);
    toast('Något gick fel: ' + (err && err.message ? err.message : err), 'error');
  };
  try {
    const result = fn(el, e); // körs direkt, så att t.ex. filväljaren och dela-menyn tillåts
    if (result && typeof result.catch === 'function') result.catch(fail);
  } catch (err) {
    fail(err);
  }
});

document.addEventListener('submit', (e) => {
  const key = e.target.dataset && e.target.dataset.form;
  if (!key || !forms[key]) return;
  e.preventDefault();
  try {
    forms[key](e.target, e);
  } catch (err) {
    console.error(err);
    toast('Något gick fel: ' + err.message, 'error');
  }
});

document.addEventListener('input', (e) => {
  const key = e.target.dataset && e.target.dataset.input;
  if (key && inputs[key]) inputs[key](e.target, e);
});

document.addEventListener('change', (e) => {
  const key = e.target.dataset && e.target.dataset.change;
  if (key && changes[key]) changes[key](e.target, e);
});

// Markera hela värdet när man trycker i ett set-fält, så man direkt kan skriva nytt
document.addEventListener('focusin', (e) => {
  const t = e.target;
  if (t.classList && t.classList.contains('set-input')) {
    setTimeout(() => {
      try { t.setSelectionRange(0, t.value.length); } catch { /* ignorera */ }
    }, 0);
  }
});

// Snygga till värdet när man lämnar fältet (t.ex. "82," → "82")
document.addEventListener('focusout', (e) => {
  const t = e.target;
  if (!t.classList || !t.classList.contains('set-input') || !currentWorkout) return;
  const entry = currentWorkout.exercises[Number(t.dataset.ex)];
  const set = entry && entry.sets[Number(t.dataset.set)];
  if (!set) return;
  const v = set[t.dataset.field];
  t.value = t.dataset.field === 'weight' ? fmtNum(v) : (v ?? '');
});

// Enter i vikt-fältet hoppar till reps, Enter i reps stänger tangentbordet
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (e.key !== 'Enter' || !t.classList || !t.classList.contains('set-input')) return;
  e.preventDefault();
  if (t.dataset.field === 'weight') {
    const reps = document.querySelector(`.set-input[data-ex="${t.dataset.ex}"][data-set="${t.dataset.set}"][data-field="reps"]`);
    if (reps) reps.focus();
  } else {
    t.blur();
  }
});

$('#import-file').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (file) importBackupFile(file);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flushSaves();
    if (avoidTimer) { clearTimeout(avoidTimer); avoidTimer = null; saveSettings(); }
  } else {
    tick();
  }
});
window.addEventListener('pagehide', flushSaves);

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  if (route()[0] === 'mer') rerender();
});

/* =================================================================
   Offline (service worker) & uppdateringar
   ================================================================= */

let swReg = null;
let updateRequested = false;

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    if (!reg) return;
    swReg = reg;
    if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner();
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      if (!nw) return;
      nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner();
      });
    });
  }).catch((err) => console.warn('Service worker kunde inte registreras', err));

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updateRequested) location.reload();
  });

  // Leta efter ny version när appen öppnas igen
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && swReg) swReg.update().catch(() => {});
  });
}

function showUpdateBanner() {
  $('#update-banner').hidden = false;
}

function applyUpdate() {
  flushSaves();
  updateRequested = true;
  $('#update-banner').hidden = true;
  if (swReg && swReg.waiting) swReg.waiting.postMessage({ type: 'SKIP_WAITING' });
  else location.reload();
}

/* =================================================================
   Start
   ================================================================= */

async function init() {
  try {
    await DB.open();
  } catch (err) {
    console.warn(err);
    DB.ok = false;
    DB.error = 'Webbläsaren tillåter inte lagring här (privat läge?). Inget du loggar sparas.';
  }
  if (DB.ok) {
    try {
      await loadAll();
    } catch (err) {
      console.error(err);
      DB.ok = false; // skriv inget – skydda befintlig data
      DB.error = 'Kunde inte läsa din data: ' + (err && err.message ? err.message : err);
    }
  }

  // Öppnar man appen mitt i ett pass hamnar man direkt i passet
  const active = activeWorkout();
  if (active && route().length === 0 && Date.now() - active.startedAt < 3 * 3600000) {
    location.replace('#/workout');
  }

  render();
  window.addEventListener('hashchange', render);
  setInterval(tick, 500);
  registerServiceWorker();
  requestPersist();
}

init();

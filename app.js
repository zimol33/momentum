'use strict';

/* =================================================================
   Momentum – träningslogg, poäng, recept, matdagbok och inköpslista (PWA)
   -----------------------------------------------------------------
   All data sparas lokalt i telefonen (IndexedDB). Ingen server,
   inget konto. Backup görs med Exportera/Importera under "Mer".

   Datastruktur (SCHEMA_VERSION 3):
     exercise: { id, name, archived, createdAt }
     template: { id, name, order, createdAt,
                 items: [{ exerciseId, sets, reps, alternates: [exerciseId] }] }
     workout:  { id, templateId, name, startedAt, finishedAt, note,
                 exercises: [{ exerciseId, target: { sets, reps } | null, alternates,
                               sets: [{ weight, reps, done, doneAt }] }] }
     recipe (egna): { id, name, category, servings, time, tags, steps, nutrition, cost,
                      ingredients: [{ amount, unit, name, section }] }
     foodlog:  { id, date: 'ÅÅÅÅ-MM-DD', at, recipeId | null, name, portions,
                 per: { kcal, protein, carbs, fat }, cost }   (värden per portion)
     meta.food: { plan: [{ id, recipeId, portions }], checked: { nyckel: true },
                  extras: [{ id, name, section, checked }], favorites: [receptId] }
     meta.rewards: { purchases: [{ item, cost, at }], equipped: { theme, avatar, fx },
                     seenBadges: [medalj-id] }
     Poängen sparas inte – de räknas fram från historiken varje gång.

   Ändras strukturen: höj SCHEMA_VERSION och lägg till ett steg i
   migrateData() – då uppgraderas gammal data (och gamla backupfiler)
   automatiskt och inget försvinner.
   ================================================================= */

const APP_VERSION = '1.4.0';
const SCHEMA_VERSION = 3;
const DB_NAME = 'momentum';
const DB_VERSION = 3;
const DATA_STORES = ['exercises', 'templates', 'workouts', 'recipes', 'foodlog'];
const DEFAULT_SETTINGS = { restSeconds: 120, bodyWeight: null, kcalGoal: null, avoid: ['valnöt'], weeklyGoal: 3, recipeSort: 'standard' };
const REST_OPTIONS = [0, 60, 90, 120, 150, 180, 240, 300];
const BACKUP_REMIND_DAYS = 14;
const PROTEIN_PER_KG = 1.8;

const emptyFood = () => ({ plan: [], checked: {}, extras: [], favorites: [] });
const emptyRewards = () => ({ purchases: [], equipped: { theme: 'standard', avatar: 'kyckling', fx: 'konfetti' }, seenBadges: [] });
const RECIPE_SORTS = [
  ['standard', 'Kategori'],
  ['pris', 'Billigast först'],
  ['pkr', 'Mest protein per krona'],
  ['protein', 'Mest protein'],
  ['tid', 'Snabbast']
];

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
        if (event.oldVersion < 3) {
          db.createObjectStore('foodlog', { keyPath: 'id' });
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
    ops.push({ store: 'meta', type: 'put', key: 'rewards', value: data.rewards });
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
const saveRewards = () => setMeta('rewards', state.rewards);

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
  if (v < 3) {
    // v3: matdagbok och poäng/belöningar (köp i butiken)
    if (!Array.isArray(data.foodlog)) data.foodlog = [];
    if (!data.rewards || typeof data.rewards !== 'object') data.rewards = emptyRewards();
    v = 3;
  }
  // Nästa ändring: if (v < 4) { ...; v = 4; }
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
    ...(numOrNull(e.step) > 0 && numOrNull(e.step) <= 50 ? { step: numOrNull(e.step) } : { step: undefined }),
    ...(Array.isArray(e.muscles) ? { muscles: e.muscles.filter((m) => MUSCLE_IDS.includes(m)) } : { muscles: undefined }),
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
    cost: numOrNull(r.cost) != null && r.cost >= 0 ? Math.round(r.cost * 10) / 10 : null,
    createdAt: numOrNull(r.createdAt) ?? Date.now()
  }));

  const foodlog = arr(data.foodlog).filter(hasId).map((x) => {
    const at = numOrNull(x.at) ?? Date.now();
    const per = x.per && typeof x.per === 'object' ? x.per : {};
    const portions = numOrNull(x.portions);
    return {
      ...x,
      id: String(x.id),
      date: /^\d{4}-\d{2}-\d{2}$/.test(x.date) ? x.date : toDateInput(at),
      at,
      recipeId: x.recipeId != null ? String(x.recipeId) : null,
      name: String(x.name ?? 'Måltid').slice(0, 80),
      portions: portions != null && portions > 0 && portions <= 50 ? portions : 1,
      per: { kcal: numOrNull(per.kcal), protein: numOrNull(per.protein), carbs: numOrNull(per.carbs), fat: numOrNull(per.fat) },
      cost: numOrNull(x.cost)
    };
  });

  const rw = data.rewards && typeof data.rewards === 'object' ? data.rewards : {};
  const eq = rw.equipped && typeof rw.equipped === 'object' ? rw.equipped : {};
  const defaults = emptyRewards();
  const rewards = {
    ...rw,
    purchases: arr(rw.purchases).filter((x) => x && typeof x.item === 'string').map((x) => ({
      item: x.item,
      cost: Math.max(0, numOrNull(x.cost) ?? 0),
      at: numOrNull(x.at) ?? Date.now()
    })),
    equipped: {
      theme: typeof eq.theme === 'string' ? eq.theme : defaults.equipped.theme,
      avatar: typeof eq.avatar === 'string' ? eq.avatar : defaults.equipped.avatar,
      fx: typeof eq.fx === 'string' ? eq.fx : defaults.equipped.fx
    },
    seenBadges: arr(rw.seenBadges).map(String)
  };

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
  s.weeklyGoal = clampInt(s.weeklyGoal, 1, 7, DEFAULT_SETTINGS.weeklyGoal);
  if (!RECIPE_SORTS.some(([k]) => k === s.recipeSort)) s.recipeSort = DEFAULT_SETTINGS.recipeSort;

  return { schemaVersion: data.schemaVersion, exercises, templates, workouts, recipes, foodlog, food, rewards, settings: s };
}

/* =================================================================
   Appens tillstånd
   ================================================================= */

const state = {
  exercises: [],
  templates: [],
  workouts: [],
  recipes: [],
  foodlog: [],
  food: emptyFood(),
  rewards: emptyRewards(),
  settings: { ...DEFAULT_SETTINGS },
  meta: { onboarded: false, lastBackupAt: null, backupSnoozedAt: null }
};

async function loadAll() {
  const [exercises, templates, workouts, recipes, foodlog, meta] = await Promise.all([
    DB.getAll('exercises'), DB.getAll('templates'), DB.getAll('workouts'), DB.getAll('recipes'), DB.getAll('foodlog'), DB.getMeta()
  ]);
  const stored = Number(meta.schemaVersion) || 0;
  const data = normalizeData(migrateData({
    schemaVersion: stored || SCHEMA_VERSION,
    exercises, templates, workouts, recipes, foodlog, food: meta.food, rewards: meta.rewards, settings: meta.settings
  }));

  state.exercises = data.exercises;
  state.templates = data.templates;
  state.workouts = data.workouts;
  state.recipes = data.recipes;
  state.foodlog = data.foodlog;
  state.food = data.food;
  state.rewards = data.rewards;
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
   Matdagbok – data
   ================================================================= */

const todayKey = () => toDateInput(Date.now());

function dateFromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}

function shiftDay(key, delta) {
  const d = new Date(dateFromKey(key));
  d.setDate(d.getDate() + delta);
  return toDateInput(d.getTime());
}

const fmtDayKey = (key) => cap(fmtDay(dateFromKey(key)));
const foodlogFor = (key) => state.foodlog.filter((x) => x.date === key).sort((a, b) => a.at - b.at);

function dayTotals(entries) {
  const t = { kcal: 0, protein: 0, carbs: 0, fat: 0, cost: 0 };
  for (const x of entries) {
    for (const k of ['kcal', 'protein', 'carbs', 'fat']) t[k] += (x.per[k] || 0) * x.portions;
    t.cost += (x.cost || 0) * x.portions;
  }
  return t;
}

function addFoodEntry({ recipe = null, name = '', per = null, cost = null, portions = 1, date = todayKey() }) {
  // Loggar man i efterhand på en annan dag hamnar tiden mitt på den dagen
  const at = date === todayKey() ? Date.now() : dateFromKey(date) + 12 * 3600000;
  const n = recipe ? recipe.nutrition || {} : per || {};
  const entry = {
    id: uid(),
    date,
    at,
    recipeId: recipe ? recipe.id : null,
    name: String(recipe ? recipe.name : name).slice(0, 80),
    portions,
    per: { kcal: numOrNull(n.kcal), protein: numOrNull(n.protein), carbs: numOrNull(n.carbs), fat: numOrNull(n.fat) },
    cost: recipe ? numOrNull(recipe.cost) : numOrNull(cost)
  };
  state.foodlog.push(entry);
  putRec('foodlog', entry);
  return entry;
}

const fmtPortions = (p) => (p === 0.5 ? '½ portion' : p === 1 ? '1 portion' : `${niceNum(p).replace('.', ',')} portioner`);

/* =================================================================
   Poäng, nivåer, medaljer, veckans utmaningar och butik
   -----------------------------------------------------------------
   Poängen räknas fram från historiken varje gång (inget saldo sparas),
   så ändrar eller tar man bort ett pass blir poängen ändå rätt.
   Bara köpen i butiken sparas (state.rewards).
   ================================================================= */

const PTS = {
  workout: 50,      // genomfört pass
  perSet: 3,        // per avbockat set …
  maxSets: 40,      // … upp till 40 set per pass
  prWeight: 40,     // ny tyngsta vikt i en övning
  prReps: 20,       // fler reps på din tyngsta vikt
  week: 100,        // veckomålet nått
  streakStep: 25,   // extra per vecka i rad
  streakMax: 200,
  protein: 15,      // proteinmålet nått en dag
  kcal: 10          // kalorimålet (minst 90 %) nått en dag
};

const LEVEL_TITLES = ['Nybörjare', 'Gymbesökare', 'Stammis', 'Järnflyttare', 'Gymråtta', 'Pumpmästare',
  'Kraftpaket', 'Stålmuskel', 'Järnjätte', 'Titan', 'Legend'];

// Nivå n börjar på 125·n·(n−1) poäng: 0, 250, 750, 1 500, 2 500, 3 750 …
const levelStart = (n) => 125 * n * (n - 1);

function levelFor(total) {
  let level = 1;
  while (total >= levelStart(level + 1)) level++;
  const title = level <= LEVEL_TITLES.length ? LEVEL_TITLES[level - 1] : `Legend ${level - LEVEL_TITLES.length + 1}`;
  return { level, title, start: levelStart(level), next: levelStart(level + 1) };
}

const BADGES = [
  { id: 'pass-1', icon: '🎉', name: 'Första passet', desc: 'Logga ditt första pass.', pts: 50, metric: 'workouts', goal: 1 },
  { id: 'pass-10', icon: '🔟', name: '10 pass', desc: 'Logga 10 pass.', pts: 100, metric: 'workouts', goal: 10 },
  { id: 'pass-25', icon: '🏅', name: '25 pass', desc: 'Logga 25 pass.', pts: 200, metric: 'workouts', goal: 25 },
  { id: 'pass-50', icon: '🥈', name: '50 pass', desc: 'Logga 50 pass.', pts: 300, metric: 'workouts', goal: 50 },
  { id: 'pass-100', icon: '🥇', name: '100 pass', desc: 'Logga 100 pass.', pts: 500, metric: 'workouts', goal: 100 },
  { id: 'pass-250', icon: '🏆', name: '250 pass', desc: 'Logga 250 pass.', pts: 1000, metric: 'workouts', goal: 250 },
  { id: 'pb-1', icon: '📈', name: 'Första personbästat', desc: 'Slå ditt eget rekord i en övning.', pts: 50, metric: 'prs', goal: 1 },
  { id: 'pb-10', icon: '🚀', name: '10 personbästan', desc: 'Slå 10 personbästan.', pts: 150, metric: 'prs', goal: 10 },
  { id: 'pb-50', icon: '⭐', name: '50 personbästan', desc: 'Slå 50 personbästan.', pts: 400, metric: 'prs', goal: 50 },
  { id: 'pb-100', icon: '🌟', name: '100 personbästan', desc: 'Slå 100 personbästan.', pts: 800, metric: 'prs', goal: 100 },
  { id: 'ton-10', icon: '🏋️', name: '10 ton', desc: 'Lyft totalt 10 ton (vikt × reps i alla set).', pts: 100, metric: 'volume', goal: 10000 },
  { id: 'ton-100', icon: '🦾', name: '100 ton', desc: 'Lyft totalt 100 ton.', pts: 300, metric: 'volume', goal: 100000 },
  { id: 'ton-500', icon: '🐘', name: '500 ton', desc: 'Lyft totalt 500 ton.', pts: 600, metric: 'volume', goal: 500000 },
  { id: 'ton-1000', icon: '🐋', name: '1 000 ton', desc: 'Lyft totalt 1 000 ton.', pts: 1000, metric: 'volume', goal: 1000000 },
  { id: 'streak-2', icon: '🔥', name: '2 veckor i rad', desc: 'Nå veckomålet två veckor i rad.', pts: 100, metric: 'streak', goal: 2 },
  { id: 'streak-4', icon: '🔥', name: 'En månad i rad', desc: 'Nå veckomålet fyra veckor i rad.', pts: 250, metric: 'streak', goal: 4 },
  { id: 'streak-8', icon: '☄️', name: '8 veckor i rad', desc: 'Nå veckomålet åtta veckor i rad.', pts: 500, metric: 'streak', goal: 8 },
  { id: 'streak-12', icon: '🌋', name: '12 veckor i rad', desc: 'Nå veckomålet tolv veckor i rad.', pts: 800, metric: 'streak', goal: 12 },
  { id: 'hundra', icon: '💯', name: 'Tresiffrigt', desc: 'Lyft minst 100 kg i någon övning.', pts: 100, metric: 'maxWeight', goal: 100 },
  { id: 'kroppsvikt', icon: '⚖️', name: 'Din egen vikt', desc: 'Lyft minst din kroppsvikt i någon övning (ange vikten under Mat → mål).', pts: 100, metric: 'bodyLift', goal: 1 },
  { id: 'helprogram', icon: '🧩', name: 'Hela programmet', desc: 'Kör alla dina pass under samma vecka.', pts: 100, metric: 'fullProgram', goal: 1 },
  { id: 'morgon', icon: '🌅', name: 'Morgonpigg', desc: 'Starta ett pass mellan kl. 05 och 08.', pts: 50, metric: 'morning', goal: 1 },
  { id: 'natt', icon: '🦉', name: 'Nattuggla', desc: 'Starta ett pass efter kl. 21 (eller mitt i natten).', pts: 50, metric: 'night', goal: 1 },
  { id: 'comeback', icon: '💪', name: 'Comeback', desc: 'Träna igen efter minst två veckors uppehåll.', pts: 50, metric: 'comeback', goal: 1 },
  { id: 'mat-7', icon: '🥗', name: 'Matloggare', desc: 'Logga mat i matdagboken 7 dagar.', pts: 50, metric: 'foodDays', goal: 7 },
  { id: 'mat-30', icon: '📒', name: 'Matdagboksproffs', desc: 'Logga mat 30 dagar.', pts: 150, metric: 'foodDays', goal: 30 },
  { id: 'protein-7', icon: '🥩', name: 'Proteinvecka', desc: 'Nå proteinmålet 7 dagar i rad.', pts: 150, metric: 'proteinStreak', goal: 7 },
  { id: 'kock', icon: '🍳', name: 'Kocken', desc: 'Skapa ett eget recept.', pts: 30, metric: 'ownRecipes', goal: 1 }
];

const THEMES = [
  { id: 'standard', name: 'Himmelsblå', price: 0, colors: ['#1a72d6', '#e3f0fd'], bg: '#f2f7fd' },
  { id: 'mint', name: 'Mint', price: 400, colors: ['#0b7d61', '#dcf5ec'], bg: '#f1faf6' },
  { id: 'lavendel', name: 'Lavendel', price: 600, colors: ['#6a4bd6', '#eee9fd'], bg: '#f6f4fe' },
  { id: 'korall', name: 'Korall', price: 800, colors: ['#c8432f', '#fde9e5'], bg: '#fdf6f4' },
  { id: 'skog', name: 'Skog', price: 1000, colors: ['#2e7d32', '#e3f2e4'], bg: '#f3f8f3' },
  { id: 'solnedgang', name: 'Solnedgång', price: 1500, colors: ['#c2410c', '#ffe4ef'], bg: '#fff8f3' },
  { id: 'midnatt', name: 'Midnatt (mörkt)', price: 2000, colors: ['#2563d9', '#0b1220'], bg: '#0b1220', minLevel: 5, dark: true },
  { id: 'guld', name: 'Guld', price: 4000, colors: ['#8f6300', '#fbf1d6'], bg: '#fbf8ef', minLevel: 8 }
];

const AVATARS = [
  { id: 'kyckling', icon: '🐣', name: 'Kycklingen', price: 0 },
  { id: 'varg', icon: '🐺', name: 'Vargen', price: 200 },
  { id: 'rav', icon: '🦊', name: 'Räven', price: 200 },
  { id: 'bjorn', icon: '🐻', name: 'Björnen', price: 300 },
  { id: 'tiger', icon: '🐯', name: 'Tigern', price: 400 },
  { id: 'lejon', icon: '🦁', name: 'Lejonet', price: 500 },
  { id: 'gorilla', icon: '🦍', name: 'Gorillan', price: 600 },
  { id: 'haj', icon: '🦈', name: 'Hajen', price: 600 },
  { id: 'robot', icon: '🤖', name: 'Roboten', price: 800 },
  { id: 'drake', icon: '🐉', name: 'Draken', price: 1000 },
  { id: 'enhorning', icon: '🦄', name: 'Enhörningen', price: 1200 },
  { id: 'krona', icon: '👑', name: 'Kronan', price: 3000, minLevel: 10 },
  { id: 'diamant', icon: '💎', name: 'Diamanten', price: 5000, minLevel: 11 }
];

const FX = [
  { id: 'konfetti', name: 'Konfetti', price: 0, chars: null },
  { id: 'muskler', name: 'Muskelregn', price: 500, chars: ['💪'] },
  { id: 'eld', name: 'Eldregn', price: 700, chars: ['🔥'] },
  { id: 'fyrverkeri', name: 'Fyrverkeri', price: 1000, chars: ['🎆', '✨', '🎇'], burst: true },
  { id: 'guldregn', name: 'Guldregn', price: 1500, chars: ['🪙', '⭐', '✨'] }
];

const SHOP = {
  theme: THEMES,
  avatar: AVATARS,
  fx: FX
};

const shopItem = (kind, id) => (SHOP[kind] || []).find((x) => x.id === id) || null;
const owns = (kind, id) => {
  const item = shopItem(kind, id);
  return !!item && (item.price === 0 || state.rewards.purchases.some((p) => p.item === `${kind}:${id}`));
};
const equipped = (kind) => {
  const id = state.rewards.equipped[kind];
  return owns(kind, id) ? shopItem(kind, id) : SHOP[kind][0];
};
const avatarIcon = () => equipped('avatar').icon;

function weekIndex(weekStart) {
  return Math.round(weekStart / (7 * DAY_MS));
}

// Räknar fram alla poäng, medaljer och utmaningar ur historiken
function computeRewards() {
  const events = [];
  const add = (key, at, pts, icon, text, sub = '', extra = {}) => events.push({ key, at, pts, icon, text, sub, ...extra });

  const workouts = state.workouts
    .filter((w) => w.finishedAt && w.exercises.some((e) => e.sets.some((s) => s.done)))
    .sort((a, b) => a.startedAt - b.startedAt);
  const goal = state.settings.weeklyGoal;
  const bodyWeight = state.settings.bodyWeight;
  const tplIds = state.templates.map((t) => t.id);

  const badgeAt = {};
  const value = { workouts: 0, prs: 0, volume: 0, streak: 0, maxWeight: 0, bodyLift: 0, fullProgram: 0, morning: 0, night: 0, comeback: 0, foodDays: 0, proteinStreak: 0, ownRecipes: 0 };
  const bump = (metric, v, at) => {
    value[metric] = Math.max(value[metric], v);
    for (const b of BADGES) {
      if (b.metric === metric && !(b.id in badgeAt) && value[metric] >= b.goal) badgeAt[b.id] = at;
    }
  };

  const records = new Map();        // övning → { w: tyngsta vikt, reps: reps på den vikten }
  const weeks = new Map();          // måndag → { n, sets, reachedAt, tpls, prs: [], known: Set, sorted: [] }
  const weekOf = (ts) => {
    const ws = startOfWeek(ts);
    if (!weeks.has(ws)) weeks.set(ws, { ws, n: 0, sets: 0, setsAt: [], reachedAt: null, tpls: new Set(), prs: [], known: new Set(records.keys()), protein: [], food: [] });
    return weeks.get(ws);
  };
  let prevStart = null;

  for (const w of workouts) {
    const wk = weekOf(w.startedAt);
    const at = w.finishedAt;
    let sets = 0;
    let vol = 0;
    const seen = new Map();
    for (const e of w.exercises) {
      const done = e.sets.filter((s) => s.done);
      if (!done.length) continue;
      sets += done.length;
      let top = -1;
      let topReps = 0;
      for (const s of done) {
        const wt = s.weight || 0;
        const r = s.reps || 0;
        vol += wt * r;
        if (wt > top) { top = wt; topReps = r; } else if (wt === top && r > topReps) topReps = r;
      }
      const rec = records.get(e.exerciseId);
      if (rec && (top > rec.w || (top === rec.w && topReps > rec.reps))) {
        const n = (seen.get(e.exerciseId) || 0) + 1;
        seen.set(e.exerciseId, n);
        const heavier = top > rec.w;
        value.prs++;
        add(`pr:${w.id}:${e.exerciseId}:${n}`, at, heavier ? PTS.prWeight : PTS.prReps, '🏆',
          `Personbästa: ${exName(e.exerciseId)}`,
          heavier ? `${fmtNum(top)} kg (förra rekordet ${fmtNum(rec.w)} kg)` : `${topReps} reps på ${fmtNum(top)} kg`,
          { wid: w.id, pr: true, ex: e.exerciseId });
        bump('prs', value.prs, at);
        wk.prs.push({ ex: e.exerciseId, at });
      }
      if (!rec || top > rec.w || (top === rec.w && topReps > rec.reps)) records.set(e.exerciseId, { w: top, reps: topReps });
      bump('maxWeight', top, at);
      if (bodyWeight && top >= bodyWeight) bump('bodyLift', 1, at);
    }
    add(`w:${w.id}`, at, PTS.workout + Math.min(sets, PTS.maxSets) * PTS.perSet, '🏋️', `Pass: ${w.name}`,
      `${PTS.workout} för passet + ${PTS.perSet} per set (${sets} set)`, { wid: w.id });
    value.workouts++;
    bump('workouts', value.workouts, at);
    value.volume += vol;
    bump('volume', value.volume, at);
    const hour = new Date(w.startedAt).getHours();
    if (hour >= 5 && hour < 8) bump('morning', 1, at);
    if (hour >= 21 || hour < 4) bump('night', 1, at);
    if (prevStart != null && w.startedAt - prevStart >= 14 * DAY_MS) bump('comeback', 1, at);
    prevStart = w.startedAt;

    wk.n++;
    wk.sets += sets;
    wk.setsAt.push({ sets: wk.sets, at });
    if (wk.n === goal) wk.reachedAt = at;
    if (w.templateId) wk.tpls.add(w.templateId);
    if (tplIds.length >= 2 && tplIds.every((id) => wk.tpls.has(id))) bump('fullProgram', 1, at);
  }

  // Matdagboken
  const pGoal = proteinGoal();
  const kGoal = state.settings.kcalGoal;
  const today = todayKey();
  const byDay = new Map();
  for (const x of state.foodlog) {
    if (x.date > today) continue;
    if (!byDay.has(x.date)) byDay.set(x.date, []);
    byDay.get(x.date).push(x);
  }
  let foodDays = 0;
  let pStreak = 0;
  let prevDay = null;
  for (const date of [...byDay.keys()].sort()) {
    const list = byDay.get(date).sort((a, b) => a.at - b.at);
    const t = dayTotals(list);
    const at = list[list.length - 1].at;
    const wk = weekOf(dateFromKey(date));
    wk.food.push({ date, at });
    foodDays++;
    bump('foodDays', foodDays, at);
    const metP = pGoal && t.protein >= pGoal;
    if (metP) {
      add(`fp:${date}`, at, PTS.protein, '🥩', 'Proteinmålet nått', `${fmtInt(t.protein)} g protein ${fmtDayKey(date).toLowerCase()}`);
      wk.protein.push({ date, at });
      pStreak = prevDay && shiftDay(prevDay, 1) === date ? pStreak + 1 : 1;
      prevDay = date;
      bump('proteinStreak', pStreak, at);
    } else {
      pStreak = 0;
      prevDay = null;
    }
    if (kGoal && t.kcal >= kGoal * 0.9) {
      add(`fk:${date}`, at, PTS.kcal, '🍽️', 'Kalorimålet nått', `${fmtInt(t.kcal)} kcal ${fmtDayKey(date).toLowerCase()}`);
    }
  }

  const own = [...state.recipes].sort((a, b) => a.createdAt - b.createdAt);
  if (own.length) bump('ownRecipes', 1, own[0].createdAt);

  // Veckobonus och veckor i rad
  const thisWeek = startOfWeek(Date.now());
  weekOf(thisWeek); // så att veckans utmaningar alltid finns
  let streak = 0;
  let prevMet = null;
  let lastMet = null;
  for (const wk of [...weeks.values()].sort((a, b) => a.ws - b.ws)) {
    if (wk.reachedAt == null) continue;
    streak = prevMet != null && weekIndex(wk.ws) - weekIndex(prevMet) === 1 ? streak + 1 : 1;
    prevMet = wk.ws;
    lastMet = wk.ws;
    const extra = Math.min(PTS.streakMax, PTS.streakStep * (streak - 1));
    add(`wk:${toDateInput(wk.ws)}`, wk.reachedAt, PTS.week + extra, '📅', 'Veckomålet nått',
      streak > 1 ? `${goal} pass · ${streak} veckor i rad 🔥` : `${plural(goal, 'pass', 'pass')} den veckan`);
    bump('streak', streak, wk.reachedAt);
  }
  const lastWeek = thisWeek - 7 * DAY_MS;
  const streakAlive = lastMet != null && (weekIndex(lastMet) === weekIndex(thisWeek) || weekIndex(lastMet) === weekIndex(lastWeek));
  const currentStreak = streakAlive ? streak : 0;

  // Veckans utmaningar (räknas för alla veckor man varit aktiv)
  const prevSets = [];
  let current = null;
  for (const wk of [...weeks.values()].sort((a, b) => a.ws - b.ws)) {
    const list = challengesFor(wk, prevSets, pGoal);
    for (const c of list) {
      if (c.doneAt != null) add(`ch:${toDateInput(wk.ws)}:${c.id}`, c.doneAt, c.pts, '🎯', `Veckans utmaning: ${c.title}`, c.desc);
    }
    if (wk.ws === thisWeek) current = list;
    if (wk.n) prevSets.push(wk.sets);
  }

  // Medaljer
  const badges = BADGES.map((b) => ({ ...b, at: badgeAt[b.id] ?? null, value: Math.min(value[b.metric], b.goal) }));
  for (const b of badges) {
    if (b.at != null) add(`b:${b.id}`, b.at, b.pts, b.icon, `Medalj: ${b.name}`, b.desc);
  }

  events.sort((a, b) => b.at - a.at);
  const total = events.reduce((sum, e) => sum + e.pts, 0);
  const spent = state.rewards.purchases.reduce((sum, p) => sum + p.cost, 0);
  const wkNow = weeks.get(thisWeek);
  const lastWeekMet = lastMet != null && weekIndex(lastMet) === weekIndex(lastWeek);
  const nextStreak = wkNow.reachedAt != null ? currentStreak : (lastWeekMet ? streak + 1 : 1);
  return {
    events,
    total,
    spent,
    balance: Math.max(0, total - spent),
    level: levelFor(total),
    badges,
    streak: currentStreak,
    week: { n: wkNow.n, goal, met: wkNow.reachedAt != null, nextStreak, bonus: PTS.week + Math.min(PTS.streakMax, PTS.streakStep * (nextStreak - 1)) },
    challenges: current || [],
    prs: value.prs
  };
}

function challengesFor(wk, prevSets, pGoal) {
  const out = [];
  // 1. Slå personbästa i en övning du gjort förut (byts varje vecka)
  const known = [...wk.known].filter((id) => exById(id) && !exById(id).archived).sort();
  if (known.length) {
    const ex = known[weekIndex(wk.ws) % known.length];
    const hit = wk.prs.find((p) => p.ex === ex);
    out.push({ id: 'pb', icon: '🏆', title: `Slå personbästa i ${exName(ex)}`, desc: 'Tyngre vikt eller fler reps på din tyngsta vikt.', pts: 100, progress: hit ? 1 : 0, target: 1, doneAt: hit ? hit.at : null });
  } else {
    const first = wk.setsAt.length ? wk.setsAt[0].at : null;
    out.push({ id: 'pb', icon: '🏆', title: 'Logga ditt första pass', desc: 'Sedan får du en ny personbästa-utmaning varje vecka.', pts: 100, progress: first ? 1 : 0, target: 1, doneAt: first });
  }
  // 2. Antal set: minst ditt snitt de senaste fyra veckorna (avrundat uppåt till jämna 5)
  const recent = prevSets.slice(-4);
  const avg = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : 0;
  const target = Math.min(150, Math.max(30, Math.ceil(avg / 5) * 5));
  const hitSets = wk.setsAt.find((x) => x.sets >= target);
  out.push({ id: 'set', icon: '💪', title: `Gör ${target} set den här veckan`, desc: recent.length ? 'Minst lika mycket som ditt snitt de senaste veckorna.' : 'Räkna alla avbockade set.', pts: 75, progress: Math.min(wk.sets, target), target, doneAt: hitSets ? hitSets.at : null });
  // 3. Mat
  if (pGoal) {
    const days = [...wk.protein].sort((a, b) => a.at - b.at);
    out.push({ id: 'protein', icon: '🥩', title: 'Nå proteinmålet 4 dagar', desc: `Minst ${pGoal} g protein per dag i matdagboken.`, pts: 75, progress: Math.min(days.length, 4), target: 4, doneAt: days.length >= 4 ? days[3].at : null });
  } else {
    const days = [...wk.food].sort((a, b) => a.at - b.at);
    out.push({ id: 'mat', icon: '🥗', title: 'Logga mat 3 dagar', desc: 'Tryck ”Ät” på det du äter.', pts: 50, progress: Math.min(days.length, 3), target: 3, doneAt: days.length >= 3 ? days[2].at : null });
  }
  return out;
}

// Kör en ändring och visa vad den gav för poäng
function withRewards(fn) {
  const before = computeRewards();
  const result = fn();
  const after = computeRewards();
  const keys = new Set(before.events.map((e) => e.key));
  const gained = after.events.filter((e) => !keys.has(e.key));
  return { result, before, after, gained, points: gained.reduce((s, e) => s + e.pts, 0) };
}

function announceGain(r) {
  if (!r.points) return;
  const best = [...r.gained].sort((a, b) => b.pts - a.pts)[0];
  toast(`+${fmtInt(r.points)} poäng · ${best.text} ${best.icon}`);
  if (r.after.level.level > r.before.level.level) {
    pendingReward = { gained: r.gained, before: r.before, after: r.after, title: 'Ny nivå!' };
    render();
  } else {
    celebrate({ small: true });
  }
}

/* ---------- Färgtema och firande ---------- */

function applyTheme() {
  const t = equipped('theme');
  if (t.id === 'standard') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t.id;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t.bg);
  document.documentElement.style.colorScheme = t.dark ? 'dark' : 'light';
}

function celebrate({ fx = equipped('fx'), small = false } = {}) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const layer = document.createElement('div');
  layer.className = 'fx-layer';
  layer.setAttribute('aria-hidden', 'true');
  const count = small ? 26 : 70;
  const colors = ['var(--blue)', 'var(--sky)', 'var(--sky-soft-2)', '#ffc83d', '#ff7a90'];
  let html = '';
  for (let i = 0; i < count; i++) {
    const char = fx.chars ? fx.chars[i % fx.chars.length] : '';
    const style = [
      `left:${fx.burst ? 50 : Math.random() * 100}%`,
      `animation-delay:${(Math.random() * (small ? 0.25 : 0.7)).toFixed(2)}s`,
      `animation-duration:${(1.6 + Math.random() * 1.4).toFixed(2)}s`,
      `--dx:${Math.round((Math.random() - 0.5) * 90)}vw`,
      `--dy:${Math.round(-20 - Math.random() * 55)}vh`,
      `--rot:${Math.round((Math.random() - 0.5) * 900)}deg`,
      char ? `font-size:${Math.round(18 + Math.random() * 16)}px` : `background:${colors[i % colors.length]}`
    ].join(';');
    html += `<span class="${char ? 'fx-emoji' : 'fx-bit'}${fx.burst ? ' burst' : ''}" style="${style}">${char}</span>`;
  }
  layer.innerHTML = html;
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 3600);
}

// Belöningen visas efter att sidan ritats om (t.ex. när ett pass avslutats)
let pendingReward = null;

function showRewardSheet({ gained, before, after, title }) {
  const sum = gained.reduce((s, e) => s + e.pts, 0);
  const levelUp = after.level.level > before.level.level;
  const lv = after.level;
  const pct = Math.min(100, ((after.total - lv.start) / (lv.next - lv.start)) * 100);
  const list = [...gained].sort((a, b) => (b.pr === true) - (a.pr === true) || b.pts - a.pts);
  openSheet(`
    <div class="reward-sheet">
      <div class="reward-avatar">${avatarIcon()}</div>
      <h2 class="sheet-title" style="text-align:center">${esc(title || 'Snyggt jobbat!')}</h2>
      <div class="reward-big">+${fmtInt(sum)}</div>
      <div class="reward-unit">poäng</div>
      ${levelUp ? `<div class="levelup">🎉 Ny nivå: <b>Nivå ${lv.level} · ${esc(lv.title)}</b></div>` : ''}
      <ul class="event-list">
        ${list.map((e) => `<li><span class="ev-icon">${e.icon}</span><span class="ev-text"><b>${esc(e.text)}</b>${e.sub ? `<small>${esc(e.sub)}</small>` : ''}</span><span class="ev-pts">+${fmtInt(e.pts)}</span></li>`).join('')}
      </ul>
      <div class="level-line"><span>Nivå ${lv.level} · ${esc(lv.title)}</span><span>${fmtInt(after.total - lv.start)} / ${fmtInt(lv.next - lv.start)}</span></div>
      <div class="progress-line"><div style="width:${pct}%"></div></div>
      <p class="muted small" style="text-align:center;margin-top:10px">Du har ${fmtInt(after.balance)} poäng att handla för i butiken.</p>
      <div class="sheet-actions stack">
        <button class="btn btn-primary btn-lg" data-sheet-close>Fortsätt</button>
        <a class="btn btn-secondary btn-lg" href="#/poang">Till poängen</a>
      </div>
    </div>`);
  celebrate();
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
  charts.clear();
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
  } else if (p0 === 'progress' && p1) {
    tab = 'history';
    if (!exById(p1)) { location.replace('#/progress'); return; }
    viewProgressExercise(view, p1, p2 === 'pass' && activeWorkout() ? '#/workout' : '#/progress');
  } else if (p0 === 'progress') {
    tab = 'history';
    viewProgress(view);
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
  } else if (p0 === 'guide' && p1) {
    tab = 'templates';
    if (!GUIDE[p1]) { location.replace('#/guide'); return; }
    viewGuideMuscle(view, p1);
  } else if (p0 === 'guide') {
    tab = 'templates';
    viewGuide(view);
  } else if (p0 === 'mat') {
    tab = 'food';
    if (p1 === 'recept' && p2) {
      const r = recipeById(p2);
      if (!r) { location.replace('#/mat'); return; }
      if (p3 === 'redigera' && !r.builtin) viewRecipeEditor(view, r);
      else viewRecipe(view, r);
    } else if (p1 === 'nytt') {
      viewRecipeEditor(view, null);
    } else if (p1 === 'dag') {
      viewDiary(view, p2);
    } else if (p1 === 'plan') {
      viewPlan(view);
    } else if (p1 === 'inkop') {
      viewShopping(view);
    } else {
      viewRecipes(view);
    }
  } else if (p0 === 'poang') {
    tab = 'points';
    if (p1 === 'medaljer') viewBadges(view);
    else if (p1 === 'butik') viewShop(view);
    else viewPoints(view);
  } else if (p0 === 'mer') {
    tab = 'more';
    viewMore(view);
  } else {
    viewTrain(view);
  }

  document.querySelectorAll('#tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  if (charts.size) drawCharts(view);
  if (routeKey !== lastRouteKey) window.scrollTo(0, 0);
  lastRouteKey = routeKey;
  renderRestBar();
  if (p0 !== 'workout') {
    const dot = $('#points-dot');
    if (dot) dot.hidden = tab === 'points' || !unseenBadgeCount();
  }
  if (pendingReward) {
    const r = pendingReward;
    pendingReward = null;
    showRewardSheet(r);
  }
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
  const rw = showOnboarding ? null : computeRewards();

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
        <a class="level-pill" href="#/poang" aria-label="Dina poäng">
          <span class="lp-av">${avatarIcon()}</span><span>Nivå ${rw.level.level}</span><b>⚡ ${fmtInt(rw.balance)}</b>
        </a>
        <div class="hero-label">Denna vecka</div>
        <div class="hero-count">${thisWeek.length} <span>av ${plural(state.settings.weeklyGoal, 'pass', 'pass')}</span></div>
        <div class="week">
          ${WEEK_DAYS.map((d, i) => `
            <div class="week-day${i === todayIdx ? ' today' : ''}">
              <div class="week-dot${doneDays.has(i) ? ' done' : ''}">${doneDays.has(i) ? CHECK_SVG : ''}</div>${d}
            </div>`).join('')}
        </div>
        <div class="hero-goal">${esc(weekGoalText(rw))}</div>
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
    const raise = Object.fromEntries(templates.map((t) => [t.id, readyToRaise(t)]));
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
          ${raise[t.id] ? `<div class="tpl-raise">💪 Dags att höja vikten i ${plural(raise[t.id], 'övning', 'övningar')}</div>` : ''}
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
      ${currentMode === 'active' ? progressionTip(w, i) : ''}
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

// Personbästa direkt när setet bockas av (en gång per övning och pass)
const livePRs = new Set();

function bestBefore(exerciseId, excludeId) {
  let best = null;
  for (const w of state.workouts) {
    if (!w.finishedAt || w.id === excludeId) continue;
    for (const e of w.exercises) {
      if (e.exerciseId !== exerciseId) continue;
      for (const s of e.sets) {
        if (!s.done) continue;
        const wt = s.weight || 0;
        if (!best || wt > best.w) best = { w: wt, reps: s.reps || 0 };
        else if (wt === best.w && (s.reps || 0) > best.reps) best.reps = s.reps || 0;
      }
    }
  }
  return best;
}

function checkLivePR(w, i, set) {
  const entry = w.exercises[i];
  const key = w.id + ':' + entry.exerciseId;
  if (livePRs.has(key)) return;
  const best = bestBefore(entry.exerciseId, w.id);
  if (!best) return;
  const wt = set.weight || 0;
  const heavier = wt > best.w;
  if (!heavier && !(wt === best.w && (set.reps || 0) > best.reps)) return;
  livePRs.add(key);
  toast(heavier
    ? `🏆 Nytt personbästa! ${fmtNum(wt)} kg i ${exName(entry.exerciseId)} (+${PTS.prWeight})`
    : `🏆 Personbästa! ${set.reps} reps på ${fmtNum(wt)} kg (+${PTS.prReps})`);
  celebrate({ small: true });
  if (navigator.vibrate) navigator.vibrate([30, 40, 30]);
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
  let html = `<header class="page-head"><h1>Historik</h1><div class="head-stat">${plural(list.length, 'pass', 'pass')} totalt</div></header>${histTabs('pass')}`;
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
  const evs = computeRewards().events.filter((e) => e.wid === w.id);
  const pts = evs.reduce((sum, e) => sum + e.pts, 0);
  const prs = evs.filter((e) => e.pr);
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
    ${pts ? `
      <a class="card points-card" href="#/poang">
        <div class="pc-top"><b>⚡ +${fmtInt(pts)} poäng</b><span class="chevron" aria-hidden="true">›</span></div>
        ${prs.map((e) => `<div class="pc-pr">🏆 ${esc(e.text.replace('Personbästa: ', ''))} – ${esc(e.sub)}</div>`).join('')}
      </a>` : ''}
    ${entries.map((e) => `
      <section class="card">
        <div class="card-head"><h2>${esc(exName(e.exerciseId))}</h2><a class="mini-link" href="#/progress/${encodeURIComponent(e.exerciseId)}" aria-label="Progress för ${esc(exName(e.exerciseId))}">📈 Progress</a></div>
        <ol class="detail-sets">
          ${doneSets(e).map((s, j) => `<li><span class="n">${j + 1}</span><span>${esc(fmtSet(s))}</span></li>`).join('')}
        </ol>
      </section>`).join('') || '<div class="empty"><p>Inga set i det här passet.</p></div>'}
    ${w.note ? `<section class="card"><h2>Anteckning</h2><p class="note-text">${esc(w.note)}</p></section>` : ''}
    <a class="btn btn-outline btn-block" href="#/historik/${esc(w.id)}/redigera">Redigera pass</a>
    <button class="btn btn-ghost-danger btn-block" data-action="delete-workout" data-id="${esc(w.id)}">Ta bort pass</button>`;
}

/* =================================================================
   Progress – grafer per övning, personbästan, veckovolym och viktförslag
   (allt räknas fram ur historiken, inget extra sparas)
   ================================================================= */

let volMetric = 'sets';   // veckovolym: 'sets' eller 'kg'
let progMetric = 'top';   // övningsgraf: 'top', 'e1rm', 'vol', 'reps', 'total'
let progRange = 'all';    // '3m', '6m', '1y' eller 'all'

const histTabs = (active) => segmented([['pass', 'Pass', '#/historik'], ['progress', 'Progress', '#/progress']], active);
const DF_SHORT = new Intl.DateTimeFormat('sv-SE', { day: 'numeric', month: 'short' });
const DF_MON_YR = new Intl.DateTimeFormat('sv-SE', { month: 'short', year: '2-digit' });
const fmtShort = (ts) => DF_SHORT.format(new Date(ts)).replace('.', '');
const roundHalf = (n) => Math.round(n * 2) / 2;
const round2 = (n) => Math.round(n * 100) / 100;
const signed = (n, unit = '') => (n > 0 ? '+' : n < 0 ? '−' : '±') + fmtNum(Math.abs(n)) + unit;

// Uppskattat 1RM med Epleys formel (reps över 15 räknas som 15)
function e1rm(weight, reps) {
  const w = weight || 0;
  const r = Math.min(reps || 0, 15);
  if (w <= 0 || r <= 0) return 0;
  return r === 1 ? w : w * (1 + r / 30);
}

function isoWeek(ts) {
  const d = new Date(startOfDay(ts));
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7)); // torsdag samma vecka
  const jan4 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d - jan4) / DAY_MS - 3 + ((jan4.getDay() + 6) % 7)) / 7);
}

// Sammanfattning av en övning i ett pass
function sessionSummary(w, sets) {
  const s = { wid: w.id, at: w.startedAt, sets, top: 0, topReps: 0, e1rm: 0, bestSet: null, vol: 0, maxReps: 0, maxRepsW: 0, total: 0 };
  for (const x of sets) {
    const wt = x.weight || 0;
    const r = x.reps || 0;
    s.vol += wt * r;
    s.total += r;
    if (wt > s.top || (wt === s.top && r > s.topReps)) { s.top = wt; s.topReps = r; }
    const est = e1rm(wt, r);
    if (est > s.e1rm) { s.e1rm = est; s.bestSet = x; }
    if (r > s.maxReps || (r === s.maxReps && wt > s.maxRepsW)) { s.maxReps = r; s.maxRepsW = wt; }
  }
  return s;
}

// Alla avslutade pass där övningen gjordes, äldst först
function exerciseSessions(id, { excludeId = null } = {}) {
  const out = [];
  for (const w of state.workouts) {
    if (!w.finishedAt || w.id === excludeId) continue;
    const sets = [];
    for (const e of w.exercises) {
      if (e.exerciseId !== id) continue;
      for (const s of e.sets) if (s.done) sets.push(s);
    }
    if (sets.length) out.push(sessionSummary(w, sets));
  }
  return out.sort((a, b) => a.at - b.at);
}

// Samma sak för alla övningar på en gång (en genomgång av historiken)
function historyIndex() {
  const map = new Map();
  const list = state.workouts.filter((w) => w.finishedAt).sort((a, b) => a.startedAt - b.startedAt);
  for (const w of list) {
    const per = new Map();
    for (const e of w.exercises) {
      for (const s of e.sets) {
        if (!s.done) continue;
        if (!per.has(e.exerciseId)) per.set(e.exerciseId, []);
        per.get(e.exerciseId).push(s);
      }
    }
    for (const [id, sets] of per) {
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(sessionSummary(w, sets));
    }
  }
  return map;
}

const isBodyweight = (sessions) => sessions.every((s) => s.top === 0);

function exerciseRecords(sessions) {
  const r = { heavy: null, e1rm: null, reps: null, vol: null, total: null };
  for (const s of sessions) {
    if (!r.heavy || s.top > r.heavy.top || (s.top === r.heavy.top && s.topReps > r.heavy.topReps)) r.heavy = s;
    if (s.e1rm > 0 && (!r.e1rm || s.e1rm > r.e1rm.e1rm)) r.e1rm = s;
    if (!r.reps || s.maxReps > r.reps.maxReps || (s.maxReps === r.reps.maxReps && s.maxRepsW > r.reps.maxRepsW)) r.reps = s;
    if (s.vol > 0 && (!r.vol || s.vol > r.vol.vol)) r.vol = s;
    if (!r.total || s.total > r.total.total) r.total = s;
  }
  return r;
}

/* ---------- Viktförslag (dubbel progression) ---------- */

// "8–12" → { lo: 8, hi: 12 }, "10" → { lo: 10, hi: 10 }
function parseRepRange(str) {
  const s = String(str || '');
  let m = s.match(/(\d+)\s*[–—-]\s*(\d+)/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a <= b ? { lo: a, hi: b } : { lo: b, hi: a };
  }
  m = s.match(/(\d+)/);
  return m && Number(m[1]) > 0 ? { lo: Number(m[1]), hi: Number(m[1]) } : null;
}

// Rep-mål: från passet som pågår, annars från passmallen där övningen finns
function repTargetFor(exerciseId, target) {
  const own = target && parseRepRange(target.reps);
  if (own) return { sets: target.sets || null, ...own };
  for (const t of sortedTemplates()) {
    for (const it of t.items) {
      if (it.exerciseId !== exerciseId && !(it.alternates || []).includes(exerciseId)) continue;
      const r = parseRepRange(it.reps);
      if (r) return { sets: it.sets || null, ...r };
    }
  }
  return null;
}

const STEP_OPTIONS = [1, 1.25, 2, 2.5, 5, 10];

// Hur mycket vikten höjs: eget val per övning, annars gissning utifrån vikten
function weightStep(exerciseId, weight) {
  const ex = exById(exerciseId);
  if (ex && ex.step > 0) return ex.step;
  const w = weight || 0;
  const k = w / 2.5;
  if (w > 0 && Math.abs(k - Math.round(k)) > 1e-6) return Number.isInteger(w) && w % 2 === 0 ? 2 : 1;
  return 2.5;
}

const repText = (p) => (p.lo === p.hi ? `${p.hi}` : `${p.lo}–${p.hi}`);
const setsText = (n) => (n === 1 ? 'setet' : `alla ${n} set`);

// Höj när alla set på arbetsvikten når toppen av rep-intervallet
function progressionFor(exerciseId, target, history) {
  const last = history[history.length - 1];
  const range = repTargetFor(exerciseId, target);
  if (!last || !range) return null;
  const top = last.top;
  const atTop = last.sets.filter((s) => (s.weight || 0) === top);
  const reps = atTop.map((s) => s.reps || 0);
  const need = Math.max(1, Math.min(range.sets || reps.length, 20));
  const hits = reps.filter((r) => r >= range.hi).length;
  const step = weightStep(exerciseId, top);
  const p = { top, reps, need, hits, step, next: round2(top + step), lo: range.lo, hi: range.hi };
  if (hits >= need) return { kind: 'up', ...p };
  // Platå: tre pass i rad på samma vikt utan fler reps
  if (top > 0 && history.length >= 3) {
    const last3 = history.slice(-3);
    const avg = (s) => {
      const r = s.sets.filter((x) => (x.weight || 0) === top).map((x) => x.reps || 0);
      return r.reduce((a, b) => a + b, 0) / r.length;
    };
    if (last3.every((s) => s.top === top) && avg(last3[1]) <= avg(last3[0]) && avg(last3[2]) <= avg(last3[0])) {
      let deload = Math.round((top * 0.9) / step) * step;
      if (deload >= top) deload = top - step;
      return { kind: 'plateau', ...p, deload: round2(Math.max(0, deload)) };
    }
  }
  return { kind: 'build', ...p };
}

// Rad i övningskortet under passet
function progressionTip(w, i) {
  const entry = w.exercises[i];
  const p = progressionFor(entry.exerciseId, entry.target, exerciseSessions(entry.exerciseId, { excludeId: w.id }));
  if (!p) return '';
  const heaviest = Math.max(0, ...entry.sets.map((s) => s.weight || 0));
  if (heaviest > p.top) {
    const undo = entry.sets.some((s) => !s.done && (s.weight || 0) === p.next)
      ? `<button class="link-btn" data-action="undo-progression" data-ex="${i}">Ångra</button>` : '';
    return `
      <div class="ex-tip done"><span class="tip-ic" aria-hidden="true">✓</span>
        <div class="grow">Ny vikt idag: <b>${fmtNum(heaviest)} kg</b>. Sikta på <span class="nw">${repText(p)} reps</span>.</div>${undo}
      </div>`;
  }
  if (p.kind === 'up') {
    const label = p.top > 0 ? `Höj till ${fmtNum(p.next)} kg` : `Lägg på ${fmtNum(p.next)} kg`;
    return `
      <div class="ex-tip up"><span class="tip-ic" aria-hidden="true">💪</span>
        <div class="grow"><b>Dags att höja!</b> Du klarade ${p.hi} reps i ${setsText(p.need)} förra gången.</div>
        <button class="btn btn-primary btn-sm" data-action="apply-progression" data-ex="${i}" data-w="${p.next}" data-r="${p.lo}">${label}</button>
      </div>`;
  }
  if (p.kind === 'plateau') {
    return `
      <div class="ex-tip"><span class="tip-ic" aria-hidden="true">💡</span>
        <div class="grow">Samma resultat 3 pass i rad. Tips: sänk till ${fmtNum(p.deload)} kg och bygg upp igen.</div>
      </div>`;
  }
  const goal = p.top > 0 ? `Höj till ${fmtNum(p.next)} kg` : `Lägg på vikt`;
  return `
    <div class="ex-tip"><span class="tip-ic" aria-hidden="true">🎯</span>
      <div class="grow">${goal} när du klarar ${p.hi} reps i ${setsText(p.need)}. Förra: ${p.reps.join(' · ')}</div>
    </div>`;
}

// Antal övningar i ett pass som är redo för högre vikt
function readyToRaise(t) {
  let n = 0;
  for (const it of t.items) {
    const pick = pickRotation(it);
    if (!exById(pick.id)) continue;
    const p = progressionFor(pick.id, { sets: it.sets, reps: it.reps }, exerciseSessions(pick.id));
    if (p && p.kind === 'up') n++;
  }
  return n;
}

async function stepSheet(exerciseId) {
  const ex = exById(exerciseId);
  if (!ex) return false;
  const opts = STEP_OPTIONS.map((v) => ({ label: `${fmtNum(v)} kg${ex.step === v ? '  ✓' : ''}`, value: String(v) }));
  opts.push({ label: `Automatiskt${ex.step ? '' : '  ✓'}`, value: 'auto' });
  const v = await actionSheet(`Viktsteg för ${ex.name}`, opts);
  if (!v) return false;
  if (v === 'auto') delete ex.step;
  else ex.step = Number(v);
  putRec('exercises', ex);
  toast(v === 'auto' ? 'Viktsteget väljs automatiskt' : `Viktsteg: ${fmtNum(ex.step)} kg`);
  return true;
}

/* ---------- Grafer (inline SVG, ritas efter att vyn lagts in) ---------- */

const charts = new Map();
let chartSeq = 0;

function chartBox(spec) {
  const id = 'c' + (++chartSeq);
  charts.set(id, spec);
  return `<div class="chart" data-chart="${id}" tabindex="0" aria-label="${esc(spec.aria)}"><div class="chart-tip" role="status" aria-live="polite" hidden></div></div>`;
}

function niceScale(min, max, zero = false) {
  if (zero) min = Math.min(0, min);
  if (min === max) {
    const d = Math.abs(max) * 0.1 || 1;
    min = zero ? 0 : min - d;
    max += d;
  }
  const raw = (max - min) / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  let lo = Math.floor(min / step + 1e-9) * step;
  if (lo < 0 && min >= 0) lo = 0;
  const hi = Math.max(lo + step, Math.ceil(max / step - 1e-9) * step);
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(round2(v));
  return { lo, hi, ticks };
}

const fmtTick = (v) => (v >= 10000 ? fmtNum(round2(v / 1000)) + 'k' : fmtNum(v));
const textW = (s, px = 11) => String(s).length * px * 0.62;

function lineChartSvg(spec, W) {
  const pts = spec.points;
  const H = 200;
  const ys = pts.map((p) => p.y);
  const sc = niceScale(Math.min(...ys), Math.max(...ys), spec.zero);
  const tickText = sc.ticks.map(fmtTick);
  const last = pts[pts.length - 1];
  const endText = spec.fmt(last.y);
  const x0 = Math.ceil(Math.max(...tickText.map((t) => textW(t)))) + 8;
  const x1 = W - Math.ceil(textW(endText, 12)) - 14;
  const y0 = H - 26;
  const y1 = 12;
  const tMin = pts[0].x;
  const tMax = last.x;
  const sx = (t) => (tMax === tMin ? (x0 + x1) / 2 : x0 + ((t - tMin) / (tMax - tMin)) * (x1 - x0));
  const sy = (v) => y0 - ((v - sc.lo) / (sc.hi - sc.lo)) * (y0 - y1);
  const xs = pts.map((p) => round2(sx(p.x)));
  const yy = pts.map((p) => round2(sy(p.y)));

  let g = '';
  sc.ticks.forEach((v, k) => {
    const y = Math.round(sy(v)) + 0.5;
    g += `<line class="grid" x1="${x0}" x2="${x1 + 6}" y1="${y}" y2="${y}"/>`;
    g += `<text class="axis" x="${x0 - 6}" y="${y + 4}" text-anchor="end">${esc(tickText[k])}</text>`;
  });
  // Datum längs x-axeln: första, sista och ev. ett i mitten
  const spanDays = (tMax - tMin) / DAY_MS;
  const xf = (t) => (spanDays > 300 ? DF_MON_YR.format(new Date(t)).replace('.', '') : fmtShort(t));
  if (pts.length === 1) {
    g += `<text class="axis" x="${xs[0]}" y="${H - 6}" text-anchor="middle">${esc(xf(tMin))}</text>`;
  } else {
    g += `<text class="axis" x="${x0}" y="${H - 6}" text-anchor="start">${esc(xf(tMin))}</text>`;
    g += `<text class="axis" x="${x1}" y="${H - 6}" text-anchor="end">${esc(xf(tMax))}</text>`;
    if (x1 - x0 > 230 && spanDays >= 14) {
      const mid = (tMin + tMax) / 2;
      g += `<text class="axis" x="${round2(sx(mid))}" y="${H - 6}" text-anchor="middle">${esc(xf(mid))}</text>`;
    }
  }
  const d = xs.map((x, k) => `${k ? 'L' : 'M'}${x} ${yy[k]}`).join(' ');
  g += `<path class="line" d="${d}"/>`;
  const showDots = pts.length <= 40;
  xs.forEach((x, k) => {
    if (showDots || k === xs.length - 1) g += `<circle class="dot" cx="${x}" cy="${yy[k]}" r="4"/>`;
  });
  g += `<text class="end-label" x="${xs[xs.length - 1] + 9}" y="${yy[yy.length - 1] + 4}">${esc(endText)}</text>`;
  g += `<line class="xhair" x1="0" x2="0" y1="${y1 - 4}" y2="${y0}" visibility="hidden"/>`;
  g += `<circle class="hl" cx="0" cy="0" r="6" visibility="hidden"/>`;
  return { svg: `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">${g}</svg>`, xs, ys: yy, top: y1, W };
}

function barChartSvg(spec, W) {
  const pts = spec.points;
  const H = 180;
  const sc = niceScale(0, Math.max(1, ...pts.map((p) => p.y)), true);
  const tickText = sc.ticks.map(fmtTick);
  const x0 = Math.ceil(Math.max(...tickText.map((t) => textW(t)))) + 8;
  const x1 = W - 4;
  const y0 = H - 26;
  const y1 = 18;
  const n = pts.length;
  const band = (x1 - x0) / n;
  const bw = Math.min(24, band * 0.64);
  const sy = (v) => y0 - (v / sc.hi) * (y0 - y1);
  const xs = [];
  const yy = [];
  let g = '';
  sc.ticks.forEach((v, k) => {
    const y = Math.round(sy(v)) + 0.5;
    g += `<line class="grid" x1="${x0}" x2="${x1}" y1="${y}" y2="${y}"/>`;
    g += `<text class="axis" x="${x0 - 6}" y="${y + 4}" text-anchor="end">${esc(tickText[k])}</text>`;
  });
  const every = Math.max(1, Math.ceil(34 / band));
  pts.forEach((p, k) => {
    const cx = round2(x0 + band * k + band / 2);
    const top = round2(sy(p.y));
    xs.push(cx);
    yy.push(top);
    if (p.y > 0) {
      const x = round2(cx - bw / 2);
      const h = y0 - top;
      const r = Math.min(4, h, bw / 2);
      g += `<path class="bar" data-i="${k}" d="M${x} ${y0}V${round2(top + r)}Q${x} ${top} ${round2(x + r)} ${top}H${round2(x + bw - r)}Q${round2(x + bw)} ${top} ${round2(x + bw)} ${round2(top + r)}V${y0}Z"/>`;
    }
    if ((n - 1 - k) % every === 0) g += `<text class="axis" x="${cx}" y="${H - 6}" text-anchor="middle">${esc(p.label)}</text>`;
  });
  // Värdet på sista stapeln (pågående vecka)
  const lastPt = pts[n - 1];
  if (lastPt.y > 0) g += `<text class="end-label" x="${xs[n - 1]}" y="${yy[n - 1] - 6}" text-anchor="middle">${esc(spec.fmt(lastPt.y))}</text>`;
  g += `<rect class="xband" x="0" y="${y1}" width="${round2(band)}" height="${y0 - y1}" visibility="hidden"/>`;
  return { svg: `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">${g}</svg>`, xs, ys: yy, top: y1, W, band };
}

function drawCharts(root = document) {
  root.querySelectorAll('.chart[data-chart]').forEach((box) => {
    const spec = charts.get(box.dataset.chart);
    if (!spec || !spec.points.length) return;
    const W = Math.max(220, Math.floor(box.clientWidth));
    if (spec.geo && spec.geo.W === W && box.querySelector('svg')) return; // samma bredd – rita inte om
    spec.geo = spec.type === 'bar' ? barChartSvg(spec, W) : lineChartSvg(spec, W);
    spec.active = null;
    const old = box.querySelector('svg');
    if (old) old.remove();
    box.insertAdjacentHTML('afterbegin', spec.geo.svg);
    const tip = box.querySelector('.chart-tip');
    if (tip) tip.hidden = true;
  });
}

function showChartPoint(box, k) {
  const spec = charts.get(box.dataset.chart);
  if (!spec || !spec.geo || k == null) return;
  k = Math.max(0, Math.min(spec.points.length - 1, k));
  spec.active = k;
  const g = spec.geo;
  const svg = box.querySelector('svg');
  const p = spec.points[k];
  if (spec.type === 'bar') {
    svg.querySelectorAll('.bar.hover').forEach((b) => b.classList.remove('hover'));
    const bar = svg.querySelector(`.bar[data-i="${k}"]`);
    if (bar) bar.classList.add('hover');
    const xb = svg.querySelector('.xband');
    xb.setAttribute('x', round2(g.xs[k] - g.band / 2));
    xb.setAttribute('visibility', 'visible');
  } else {
    const xh = svg.querySelector('.xhair');
    xh.setAttribute('x1', g.xs[k]);
    xh.setAttribute('x2', g.xs[k]);
    xh.setAttribute('visibility', 'visible');
    const hl = svg.querySelector('.hl');
    hl.setAttribute('cx', g.xs[k]);
    hl.setAttribute('cy', g.ys[k]);
    hl.setAttribute('visibility', 'visible');
  }
  const tip = box.querySelector('.chart-tip');
  tip.textContent = '';
  const b = document.createElement('b');
  b.textContent = spec.fmt(p.y);
  tip.appendChild(b);
  for (const line of [p.title, p.sub].filter(Boolean)) {
    const s = document.createElement('span');
    s.textContent = line;
    tip.appendChild(s);
  }
  tip.hidden = false;
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  const left = Math.max(0, Math.min(g.W - tw, g.xs[k] - tw / 2));
  let top = g.ys[k] - th - 14;
  if (top < 0) top = g.ys[k] + 14;
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

function hideChartPoint(box) {
  const spec = charts.get(box.dataset.chart);
  if (spec) spec.active = null;
  const svg = box.querySelector('svg');
  if (svg) {
    svg.querySelectorAll('.xhair, .hl, .xband').forEach((x) => x.setAttribute('visibility', 'hidden'));
    svg.querySelectorAll('.bar.hover').forEach((x) => x.classList.remove('hover'));
  }
  const tip = box.querySelector('.chart-tip');
  if (tip) tip.hidden = true;
}

function chartPointer(e) {
  const box = e.target.closest && e.target.closest('.chart[data-chart]');
  if (!box) {
    if (e.type === 'pointerdown' || e.pointerType === 'mouse') {
      document.querySelectorAll('.chart[data-chart]').forEach((c) => { if (charts.get(c.dataset.chart)?.active != null) hideChartPoint(c); });
    }
    return;
  }
  if (e.type === 'pointermove' && e.pointerType !== 'mouse' && !e.buttons) return;
  const spec = charts.get(box.dataset.chart);
  const svg = box.querySelector('svg');
  if (!spec || !spec.geo || !svg) return;
  const x = e.clientX - svg.getBoundingClientRect().left;
  let best = 0;
  spec.geo.xs.forEach((gx, k) => { if (Math.abs(gx - x) < Math.abs(spec.geo.xs[best] - x)) best = k; });
  if (best !== spec.active) showChartPoint(box, best);
}

document.addEventListener('pointerdown', chartPointer);
document.addEventListener('pointermove', chartPointer);
document.addEventListener('keydown', (e) => {
  const box = e.target.classList && e.target.classList.contains('chart') ? e.target : null;
  const spec = box && charts.get(box.dataset.chart);
  if (!spec) return;
  const n = spec.points.length;
  const k = spec.active ?? n - 1;
  const moves = { ArrowLeft: k - 1, ArrowRight: k + 1, Home: 0, End: n - 1 };
  if (e.key in moves) {
    e.preventDefault();
    showChartPoint(box, moves[e.key]);
  } else if (e.key === 'Escape') {
    hideChartPoint(box);
  }
});
document.addEventListener('focusin', (e) => {
  if (e.target.classList && e.target.classList.contains('chart') && e.target.dataset.chart) {
    const spec = charts.get(e.target.dataset.chart);
    if (spec && spec.active == null && e.target.matches(':focus-visible')) showChartPoint(e.target, spec.points.length - 1);
  }
});
document.addEventListener('focusout', (e) => {
  if (e.target.classList && e.target.classList.contains('chart') && e.target.dataset.chart) hideChartPoint(e.target);
});

let chartResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(chartResizeTimer);
  chartResizeTimer = setTimeout(() => { if (charts.size) drawCharts(); }, 150);
});

function sparkline(values) {
  if (values.length < 2) return '<span class="spark" aria-hidden="true"></span>';
  const min = Math.min(...values);
  const max = Math.max(...values);
  const W = 64;
  const H = 28;
  const pad = 3;
  const sx = (k) => pad + (k / (values.length - 1)) * (W - pad * 2);
  const sy = (v) => (max === min ? H / 2 : H - pad - ((v - min) / (max - min)) * (H - pad * 2));
  const pts = values.map((v, k) => `${round2(sx(k))},${round2(sy(v))}`).join(' ');
  const lx = round2(sx(values.length - 1));
  const ly = round2(sy(values[values.length - 1]));
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"><polyline points="${pts}"/><circle cx="${lx}" cy="${ly}" r="2.6"/></svg>`;
}

function miniSeg(items, active, action) {
  return `<div class="seg-mini" role="group">${items.map(([k, label]) => `<button type="button" data-action="${action}" data-v="${k}" aria-pressed="${k === active}">${esc(label)}</button>`).join('')}</div>`;
}

/* ---------- Vy: Progress (översikt) ---------- */

function weeklyVolume() {
  const finished = finishedWorkouts();
  const cur = startOfWeek(Date.now());
  const first = finished.length ? startOfWeek(finished[finished.length - 1].startedAt) : cur;
  const since = Math.round((cur - first) / (7 * DAY_MS)) + 1;
  const count = Math.max(4, Math.min(12, since));
  const weeks = [];
  for (let k = count - 1; k >= 0; k--) {
    const d = new Date(cur);
    d.setDate(d.getDate() - 7 * k);
    weeks.push({ ws: d.getTime(), n: 0, sets: 0, vol: 0 });
  }
  const byStart = new Map(weeks.map((w) => [w.ws, w]));
  for (const w of finished) {
    const wk = byStart.get(startOfWeek(w.startedAt));
    if (!wk) continue;
    const st = workoutStats(w);
    wk.n++;
    wk.sets += st.sets;
    wk.vol += st.volume;
  }
  return weeks;
}

function viewProgress(el) {
  const finished = finishedWorkouts();
  let html = `<header class="page-head"><h1>Historik</h1><div class="head-stat">${plural(finished.length, 'pass', 'pass')} totalt</div></header>${histTabs('progress')}`;
  if (!finished.length) {
    el.innerHTML = html + `<div class="empty"><p>Här dyker grafer och personbästan upp när du har loggat några pass.</p><a class="btn btn-primary" href="#/">Starta ett pass</a></div>`;
    return;
  }

  // Veckovolym
  const weeks = weeklyVolume();
  const kg = volMetric === 'kg';
  const fmtV = (v) => (kg ? `${fmtInt(v)} kg` : `${fmtInt(v)} set`);
  const full = weeks.slice(0, -1).filter((w) => w.ws >= startOfWeek(finished[finished.length - 1].startedAt));
  const avg = full.length ? full.reduce((a, w) => a + (kg ? w.vol : w.sets), 0) / full.length : null;
  const weekEnd = (ws) => { const d = new Date(ws); d.setDate(d.getDate() + 6); return d.getTime(); };
  const points = weeks.map((w, k) => ({
    x: w.ws,
    y: kg ? Math.round(w.vol) : w.sets,
    label: k === weeks.length - 1 ? 'nu' : `v.${isoWeek(w.ws)}`,
    title: `Vecka ${isoWeek(w.ws)} · ${fmtShort(w.ws)}–${fmtShort(weekEnd(w.ws))}`,
    sub: `${plural(w.n, 'pass', 'pass')} · ${kg ? w.sets + ' set' : fmtInt(w.vol) + ' kg'}`
  }));
  html += `
    <section class="card chart-card">
      <div class="chart-head"><h2>Veckovolym</h2>${miniSeg([['sets', 'Set'], ['kg', 'Kg']], volMetric, 'vol-metric')}</div>
      <p class="chart-sub">${avg != null ? `Snitt <b>${esc(fmtV(Math.round(avg)))}</b> per vecka` : 'Första veckan'} · denna vecka <b>${esc(fmtV(points[points.length - 1].y))}</b></p>
      ${chartBox({ type: 'bar', points, fmt: fmtV, aria: `Stapeldiagram: ${kg ? 'kilo' : 'antal set'} per vecka de senaste ${weeks.length} veckorna. Siffrorna finns i tabellen under.` })}
      <details class="chart-table">
        <summary>Visa som tabell</summary>
        <table>
          <thead><tr><th>Vecka</th><th>Pass</th><th>Set</th><th>Kg</th></tr></thead>
          <tbody>${[...weeks].reverse().map((w) => `<tr><td>v. ${isoWeek(w.ws)} <span class="muted">(${esc(fmtShort(w.ws))})</span></td><td>${w.n}</td><td>${w.sets}</td><td>${fmtInt(w.vol)}</td></tr>`).join('')}</tbody>
        </table>
      </details>
    </section>`;

  html += `
    <a class="card link-card" href="#/guide">
      <span class="lc-ic" aria-hidden="true">💪</span>
      <span class="grow"><b>Set per muskelgrupp</b><span>Se vilka muskler som får för lite och vilka övningar som växer bäst</span></span>
      <span class="chevron" aria-hidden="true">›</span>
    </a>`;

  // Senaste rekorden
  const prs = computeRewards().events.filter((e) => e.pr && e.ex).sort((a, b) => b.at - a.at).slice(0, 5);
  if (prs.length) {
    html += `
      <section class="card">
        <h2>Senaste rekorden</h2>
        <div class="pr-list">
          ${prs.map((e) => `
            <a class="pr-row" href="#/progress/${encodeURIComponent(e.ex)}">
              <span class="pr-ic" aria-hidden="true">🏆</span>
              <span class="grow"><b>${esc(exName(e.ex))}</b><span>${esc(e.sub)}</span></span>
              <span class="pr-when">${esc(fmtShort(e.at))}</span>
            </a>`).join('')}
        </div>
      </section>`;
  }

  // Personbästan per övning, grupperat efter passen
  const idx = historyIndex();
  const groups = [];
  const placed = new Set();
  for (const t of sortedTemplates()) {
    const ids = [];
    for (const it of t.items) {
      for (const id of [it.exerciseId, ...(it.alternates || [])]) {
        if (idx.has(id) && !placed.has(id)) { ids.push(id); placed.add(id); }
      }
    }
    if (ids.length) groups.push([t.name, ids]);
  }
  const rest = [...idx.keys()].filter((id) => !placed.has(id)).sort((a, b) => exName(a).localeCompare(exName(b), 'sv'));
  if (rest.length) groups.push([groups.length ? 'Övriga övningar' : 'Övningar', rest]);

  html += `<h2 class="section-title">Personbästan</h2><p class="muted small list-hint">Tryck på en övning för att se graf och alla rekord.</p>`;
  for (const [name, ids] of groups) {
    html += `<h3 class="group-title">${esc(name)}</h3><div class="list-plain">${ids.map((id) => pbRow(id, idx.get(id))).join('')}</div>`;
  }
  el.innerHTML = html;
}

// "60 kg × 12, 11 · 62,5 kg × 8" (set med samma vikt i rad slås ihop)
function fmtSetsCompact(sets) {
  const parts = [];
  for (const x of sets) {
    const wt = x.weight || 0;
    const prev = parts[parts.length - 1];
    if (prev && prev.w === wt) prev.reps.push(x.reps || 0);
    else parts.push({ w: wt, reps: [x.reps || 0] });
  }
  return parts.map((g) => (g.w ? `${fmtNum(g.w)} kg × ${g.reps.join(', ')}` : `${g.reps.join(', ')} reps`)).join(' · ');
}

function pbRow(id, sessions) {
  const rec = exerciseRecords(sessions);
  const bw = isBodyweight(sessions);
  const sub = bw
    ? `Rekord ${rec.reps.maxReps} reps`
    : `PB ${fmtNum(rec.heavy.top)} kg × ${rec.heavy.topReps}${rec.e1rm ? ` · 1RM ≈ ${fmtNum(roundHalf(rec.e1rm.e1rm))} kg` : ''}`;
  const values = sessions.slice(-12).map((s) => (bw ? s.maxReps : s.e1rm || s.top));
  return `
    <a class="card pb-row" href="#/progress/${encodeURIComponent(id)}">
      <span class="grow"><span class="pb-name">${esc(exName(id))}</span><span class="pb-sub">${esc(sub)}</span></span>
      ${sparkline(values)}
      <span class="chevron" aria-hidden="true">›</span>
    </a>`;
}

/* ---------- Vy: Progress för en övning ---------- */

const PROG_METRICS = {
  top: { tab: 'Vikt', title: 'Tyngsta vikt', unit: 'kg', get: (s) => s.top, sub: (s) => `${fmtNum(s.top)} kg × ${s.topReps}` },
  e1rm: { tab: '1RM', title: 'Uppskattat 1RM', unit: 'kg', get: (s) => roundHalf(s.e1rm), sub: (s) => s.bestSet ? `Från ${fmtNum(s.bestSet.weight || 0)} kg × ${s.bestSet.reps}` : '' },
  vol: { tab: 'Volym', title: 'Volym per pass', unit: 'kg', get: (s) => Math.round(s.vol), sub: (s) => plural(s.sets.length, 'set', 'set') },
  reps: { tab: 'Reps', title: 'Flest reps i ett set', unit: 'reps', get: (s) => s.maxReps, sub: (s) => plural(s.sets.length, 'set', 'set') },
  total: { tab: 'Totalt', title: 'Totalt antal reps per pass', unit: 'reps', get: (s) => s.total, sub: (s) => plural(s.sets.length, 'set', 'set') }
};
const PROG_RANGES = [['3m', '3 mån', 91], ['6m', '6 mån', 182], ['1y', '1 år', 365], ['all', 'Allt', Infinity]];

function viewProgressExercise(el, id, back) {
  const all = exerciseSessions(id);
  const name = exName(id);
  const last = all[all.length - 1];
  let html = `
    <header class="topbar">
      <a class="icon-btn" href="${back}" aria-label="Tillbaka">‹</a>
      <div class="topbar-title">
        <div class="title">${esc(name)}</div>
        <div class="sub">${last ? `${plural(all.length, 'pass', 'pass')} · senast ${esc(fmtDay(last.at))}` : 'Inte loggad än'}</div>
      </div>
    </header>`;
  if (!all.length) {
    el.innerHTML = html + '<div class="empty"><p>Den här övningen är inte loggad än. Grafen dyker upp efter första passet.</p></div>';
    return;
  }

  const bw = isBodyweight(all);
  const keys = bw ? ['reps', 'total'] : ['top', 'e1rm', 'vol'];
  const metric = keys.includes(progMetric) ? progMetric : keys[0];
  const M = PROG_METRICS[metric];
  const span = last.at - all[0].at;
  const showRanges = span > 91 * DAY_MS;
  const range = showRanges ? PROG_RANGES.find((r) => r[0] === progRange) || PROG_RANGES[3] : PROG_RANGES[3];
  let shown = all.filter((s) => s.at >= Date.now() - range[2] * DAY_MS);
  const emptyRange = !shown.length;
  if (emptyRange) shown = all;
  const rec = exerciseRecords(all);

  // Nyckeltal
  const first = shown[0];
  const lastS = shown[shown.length - 1];
  let tiles;
  if (bw) {
    tiles = [
      [`${rec.reps.maxReps}`, 'Flest reps'],
      [`${rec.total.total}`, 'Mest reps/pass'],
      [`${all.length}`, 'Pass']
    ];
  } else {
    const delta = shown.length > 1 ? roundHalf(lastS.e1rm) - roundHalf(first.e1rm) : null;
    tiles = [
      [`${fmtNum(rec.heavy.top)} kg`, 'Tyngsta vikt'],
      [rec.e1rm ? `${fmtNum(roundHalf(rec.e1rm.e1rm))} kg` : '–', 'Uppskattat 1RM'],
      delta != null ? [signed(delta, ' kg'), `1RM sedan ${fmtShort(first.at)}`] : [`${all.length}`, 'Pass']
    ];
  }
  html += `<div class="stats">${tiles.map(([v, l]) => `<div class="stat"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('')}</div>`;

  // Nästa steg
  const p = progressionFor(id, null, all);
  const step = weightStep(id, last.top);
  const stepLink = `<button class="link-btn" data-action="set-step" data-id="${esc(id)}">Viktsteg ${fmtNum(step)} kg${exById(id) && exById(id).step ? '' : ' (auto)'} · ändra</button>`;
  let next;
  if (!p) next = `Sätt ett rep-mål för övningen i ett pass (t.ex. 8–12), så säger appen när det är dags att höja vikten.`;
  else if (p.kind === 'up') next = `<b>Höj till ${fmtNum(p.next)} kg nästa gång.</b> Du klarade ${p.hi} reps i ${setsText(p.need)} senast.`;
  else if (p.kind === 'plateau') next = `Samma resultat 3 pass i rad på ${fmtNum(p.top)} kg. Tips: sänk till <b>${fmtNum(p.deload)} kg</b> och bygg upp igen.`;
  else next = `Stanna på <b>${fmtNum(p.top)} kg</b> tills du klarar ${p.hi} reps i ${setsText(p.need)}. Senast: ${p.reps.join(' · ')}.`;
  html += `
    <section class="card next-card${p && p.kind === 'up' ? ' up' : ''}">
      <div class="next-top"><span aria-hidden="true">${p && p.kind === 'up' ? '💪' : p && p.kind === 'plateau' ? '💡' : '🎯'}</span><b>Nästa gång</b></div>
      <p>${next}</p>
      ${bw ? '' : stepLink}
    </section>`;

  // Graf
  const points = shown.map((s) => ({ x: s.at, y: M.get(s), title: cap(fmtDay(s.at)), sub: M.sub(s) }));
  const fmtV = (v) => `${fmtNum(v)} ${M.unit}`;
  html += `
    <section class="card chart-card">
      <div class="chart-head"><h2>${esc(M.title)}</h2>${keys.length > 1 ? miniSeg(keys.map((k) => [k, PROG_METRICS[k].tab]), metric, 'prog-metric') : ''}</div>
      ${showRanges ? `<div class="chips-row range-row">${PROG_RANGES.map(([k, label]) => `<button class="filter-chip${range[0] === k ? ' active' : ''}" data-action="prog-range" data-v="${k}">${label}</button>`).join('')}</div>` : ''}
      ${emptyRange ? `<p class="chart-sub">Inga pass senaste ${esc(range[1])} – visar allt.</p>` : ''}
      ${points.length === 1 ? '<p class="chart-sub">Ett pass hittills – linjen växer fram efter nästa pass.</p>' : ''}
      ${chartBox({ type: 'line', points, fmt: fmtV, aria: `Linjediagram: ${M.title.toLowerCase()} för ${name}, ${plural(points.length, 'pass', 'pass')}. Alla värden finns i listan Alla pass längre ned.` })}
      ${metric === 'e1rm' ? '<p class="chart-note">Räknas fram ur ditt bästa set med Epleys formel – ett riktmärke, inget du behöver testa.</p>' : ''}
    </section>`;

  // Rekord
  const recRow = (label, value, s) => `<div class="rec-row"><span>${esc(label)}</span><b>${esc(value)}</b><a href="#/historik/${esc(s.wid)}">${esc(fmtDay(s.at))}</a></div>`;
  const rows = bw
    ? [
        recRow('Flest reps i ett set', `${rec.reps.maxReps} reps`, rec.reps),
        recRow('Flest reps i ett pass', `${rec.total.total} reps`, rec.total)
      ]
    : [
        recRow('Tyngsta vikt', `${fmtNum(rec.heavy.top)} kg × ${rec.heavy.topReps}`, rec.heavy),
        rec.e1rm ? recRow('Bästa 1RM (uppskattat)', `${fmtNum(roundHalf(rec.e1rm.e1rm))} kg`, rec.e1rm) : '',
        recRow('Flest reps i ett set', `${rec.reps.maxReps} × ${fmtNum(rec.reps.maxRepsW)} kg`, rec.reps),
        rec.vol ? recRow('Största volym i ett pass', `${fmtInt(rec.vol.vol)} kg`, rec.vol) : ''
      ];
  html += `<section class="card"><h2>Rekord</h2><div class="rec-list">${rows.join('')}</div></section>`;

  // Alla pass (nyast först) – samma siffror som grafen, som lista
  let best = -1;
  const prAt = new Set();
  for (const s of all) {
    const v = bw ? s.maxReps : s.top;
    if (best >= 0 && v > best) prAt.add(s.wid);
    best = Math.max(best, v);
  }
  html += `<h2 class="section-title">Alla pass</h2><div class="list-plain">`;
  for (const s of [...all].reverse()) {
    const setsTxt = fmtSetsCompact(s.sets);
    html += `
      <a class="card sess-row" href="#/historik/${esc(s.wid)}">
        <div class="sess-top"><b>${esc(cap(fmtDay(s.at)))}</b>${prAt.has(s.wid) ? '<span class="pr-tag">🏆 Rekord</span>' : ''}<span class="sess-val">${bw ? `${s.total} reps` : `1RM ≈ ${fmtNum(roundHalf(s.e1rm))} kg`}</span></div>
        <div class="sess-sets">${esc(setsTxt)}</div>
      </a>`;
  }
  html += `</div>`;
  el.innerHTML = html;
}

/* =================================================================
   Övningsguide – bästa övningarna per muskelgrupp enligt forskningen
   ================================================================= */

const MUSCLES = [
  ['brost', 'Bröst'],
  ['rygg', 'Rygg'],
  ['axel-fram', 'Axlar – framsida'],
  ['axel-sida', 'Axlar – sidan'],
  ['axel-bak', 'Axlar – baksida'],
  ['biceps', 'Biceps'],
  ['triceps', 'Triceps'],
  ['framsida', 'Framsida lår'],
  ['baksida', 'Baksida lår'],
  ['sate', 'Säte'],
  ['vader', 'Vader'],
  ['mage', 'Mage']
].map(([id, name]) => ({ id, name }));
const MUSCLE_IDS = MUSCLES.map((m) => m.id);
const muscleName = (id) => (MUSCLES.find((m) => m.id === id) || { name: id }).name;
const SET_TARGET = [10, 20];   // riktmärke set per muskel och vecka
const METER_MAX = 25;

// Gissar muskelgrupp från övningens namn (första regeln som passar gäller)
const MUSCLE_RULES = [
  [/rear delt|bakre axl|reverse fly|face ?pull/, ['axel-bak']],
  [/lateral|sidolyft|side raise/, ['axel-sida']],
  [/axelpress|shoulder press|militärpress|overhead press|arnold/, ['axel-fram']],
  [/front raise|framlyft/, ['axel-fram']],
  [/dips/, ['brost', 'triceps']],
  [/triceps|pushdown|skull|fransk press|french press/, ['triceps']],
  [/bröst|bänkpress|bench|chest|flye|fly\b|pec deck|crossover|armhävning|push-?up/, ['brost']],
  [/leg curl|lårcurl|hamstring|nordic/, ['baksida']],
  [/leg extension|benspark|knäextension/, ['framsida']],
  [/vad|calf/, ['vader']],
  [/knäböj|squat|hack|benpress|leg press|utfall|lunge|bulgarian|split/, ['framsida', 'sate']],
  [/marklyft|deadlift|rdl|good morning/, ['baksida', 'sate']],
  [/hip thrust|höftlyft|glute|abduk|kickback/, ['sate']],
  [/curl/, ['biceps']],
  [/pulldown|lats|chins|pull-?up|rodd|row|pullover/, ['rygg']],
  [/crunch|mage|situp|sit-up|plank|benlyft|leg raise|ab wheel/, ['mage']]
];

function guessMuscles(name) {
  const n = lower(name);
  for (const [re, ids] of MUSCLE_RULES) if (re.test(n)) return ids;
  return [];
}

const musclesOf = (ex) => (!ex ? [] : Array.isArray(ex.muscles) ? ex.muscles : guessMuscles(ex.name));

const SOURCES = {
  chaves2020: ['Chaves m.fl. 2020', 'https://pmc.ncbi.nlm.nih.gov/articles/PMC7449336/'],
  larsen2025: ['Larsen m.fl. 2025', 'https://doi.org/10.3389/fphys.2025.1611468'],
  curl2025: ['Int J Sports Med 2025', 'https://doi.org/10.1055/a-2517-0509'],
  pedrosa2023: ['Pedrosa m.fl. 2023', 'https://pubmed.ncbi.nlm.nih.gov/36828324/'],
  zabaleta2023: ['Zabaleta-Korta m.fl. 2023', 'https://pubmed.ncbi.nlm.nih.gov/37559762/'],
  maeo2022: ['Maeo m.fl. 2022', 'https://doi.org/10.1080/17461391.2022.2100279'],
  wolf2025: ['Wolf m.fl. 2025 (översikt)', 'https://doi.org/10.1016/j.smhs.2025.03.001'],
  kinoshita2026: ['Kinoshita m.fl. 2026', 'https://doi.org/10.1249/MSS.0000000000003957'],
  larsen2024: ['Larsen m.fl. 2024', 'https://pubmed.ncbi.nlm.nih.gov/39699974/'],
  kubo2019: ['Kubo m.fl. 2019', 'https://doi.org/10.1007/s00421-019-04181-y'],
  plotkin2023: ['Plotkin m.fl. 2023', 'https://doi.org/10.3389/fphys.2023.1279170'],
  maeo2021: ['Maeo m.fl. 2021', 'https://doi.org/10.1249/MSS.0000000000002523'],
  kinoshita2023: ['Kinoshita m.fl. 2023', 'https://doi.org/10.3389/fphys.2023.1272106'],
  kassiano2023: ['Kassiano m.fl. 2023', 'https://pubmed.ncbi.nlm.nih.gov/37015016/'],
  schoenfeld2017: ['Schoenfeld m.fl. 2017 (volym)', 'https://pubmed.ncbi.nlm.nih.gov/27433992/'],
  pelland2024: ['Pelland m.fl. 2024', 'https://sportrxiv.org/index.php/server/preprint/view/460'],
  robinson2024: ['Robinson m.fl. 2024', 'https://rke.abertay.ac.uk/en/publications/exploring-the-dose-response-relationship-between-estimated-resist/'],
  load2017: ['Schoenfeld m.fl. 2017 (belastning)', 'https://pubmed.ncbi.nlm.nih.gov/28834797/']
};

const EVIDENCE = {
  3: ['●●●', 'Starkt stöd', 'Flera studier pekar åt samma håll, eller ett välgjort MRI-försök med stor och tydlig skillnad.'],
  2: ['●●○', 'Visst stöd', 'En eller ett par studier, ofta små eller på otränade.'],
  1: ['●○○', 'Beprövad praxis', 'Inga direkta jämförelser. Bygger på hur muskeln arbetar och lång erfarenhet.']
};

// name: förslag på namn om den läggs till, match: känner igen liknande övning du redan har,
// hint: visas om du redan kör en liknande övning
const GUIDE = {
  brost: {
    about: 'Stora bröstmuskeln har en övre del mot nyckelbenet och en större mittre/nedre del. Pressar på lutande bänk träffar den övre delen bättre.',
    ex: [
      { name: 'Lutande bänkpress', level: 2, sets: 3, reps: '6–10', match: /(incline|lutande).*(press)/,
        why: 'I en studie växte övre bröstet mer med lutande än med plan bänkpress, medan mitten och nedre delen växte lika mycket.',
        tip: 'Ca 30–45° lutning. Sänk vikten kontrollerat ända ned mot bröstet.', src: ['chaves2020'] },
      { name: 'Bänkpress', level: 2, sets: 3, reps: '6–10', match: /^(?!.*(incline|lutande)).*(bänkpress|bench|bröstpress|chest press)/,
        why: 'Tränar hela bröstet tungt och växte mitten och nedre delen lika bra som lutande press.',
        tip: 'Kombinera gärna med en lutande press för hela muskeln.', src: ['chaves2020'] },
      { name: 'Cable flyes', level: 1, sets: 3, reps: '10–15', match: /^(?!.*rear).*(fly|crossover|pec deck)/,
        why: 'Isolerar bröstet och belastar det i utsträckt läge, där forskningen generellt ser mer tillväxt.',
        tip: 'Låt armarna gå ut brett tills du känner sträckning i bröstet.', src: ['wolf2025'] },
      { name: 'Dips', level: 1, sets: 3, reps: '6–12', match: /dips/,
        why: 'Tränar bröst och triceps samtidigt med kroppsvikten.',
        tip: 'Luta överkroppen framåt för mer bröst.', src: [] }
    ]
  },
  rygg: {
    about: 'Latissimus ger bredd och övre ryggen ger tjocklek. Det finns nästan inga studier som jämför ryggövningar direkt, så här bygger rådet på hur musklerna arbetar.',
    ex: [
      { name: 'Lat pulldown', level: 1, sets: 3, reps: '8–12', match: /pulldown|latsdrag|chins|pull-?up/,
        why: 'Drar armarna från helt utsträckt läge ovanför huvudet, där latissimus är som längst.',
        tip: 'Låt armarna sträckas ut helt i toppen av varje rep.', src: ['wolf2025'] },
      { name: 'Sittande kabelrodd', level: 1, sets: 3, reps: '8–12', match: /rodd|row/,
        why: 'Tränar övre ryggen och latissimus.',
        tip: 'Låt skulderbladen glida fram i början av rörelsen och dra ihop dem i slutet.', src: [] },
      { name: 'Pullover i kabel', level: 1, sets: 3, reps: '10–15', match: /pullover/,
        why: 'Isolerar latissimus utan att biceps tröttnar först.',
        tip: 'Raka armar, dra från ovanför huvudet ned mot låren.', src: [] }
    ]
  },
  'axel-fram': {
    about: 'Främre axeln tränas redan mycket av alla bröstpressar. Därför behöver de flesta få extra set här, och riktmärket 10–20 set gäller inte riktigt.',
    ex: [
      { name: 'Axelpress med hantlar', level: 1, sets: 3, reps: '6–10', match: /axelpress|shoulder press|militärpress|overhead press|arnold/,
        why: 'Den vanligaste övningen för främre axeln och tränar även triceps.',
        tip: 'Sänk hantlarna ända ned till axelhöjd.', src: [] }
    ]
  },
  'axel-sida': {
    about: 'Sidan av axeln ger bredare axlar och tränas nästan bara av sidolyft, så den behöver egna set.',
    ex: [
      { name: 'Lateral raises', level: 2, sets: 3, reps: '12–20', match: /lateral|sidolyft|side raise/,
        why: 'Hantel och kabel gav lika stor tillväxt i ett försök på vana lyftare. Välj det du gillar och kan köra kontrollerat.',
        tip: 'Lyft ut åt sidan till axelhöjd, inte högre. Gå nära failure.', src: ['larsen2025'] }
    ]
  },
  'axel-bak': {
    about: 'Bakre axeln får en del jobb från rodd, men isolerade övningar gör det lättare att nå tillräckligt många set.',
    ex: [
      { name: 'Rear delt fly', level: 1, sets: 3, reps: '12–20', match: /rear delt|reverse fly|bakre axl/,
        why: 'Isolerar bakre axeln, i pec deck-maskin eller med kabel.', tip: 'Tänk att du för armarna brett bakåt, inte att du drar ihop skulderbladen.', src: [] },
      { name: 'Face pulls', level: 1, sets: 3, reps: '12–15', match: /face ?pull/,
        why: 'Tränar bakre axeln och övre ryggen samtidigt.', tip: 'Dra repet mot ansiktet med armbågarna högt.', src: [] }
    ]
  },
  biceps: {
    about: 'Biceps växer olika mycket i olika delar beroende på övning. Två studier visar att preacher curl och lutande curl kompletterar varandra.',
    ex: [
      { name: 'Preacher curl', level: 2, sets: 3, reps: '8–12', match: /preacher|scott/,
        why: 'Tyngst när armen är utsträckt. Gav mer tillväxt nära armbågen än lutande curl i en studie med 63 deltagare.',
        tip: 'Sänk vikten ända ned tills armen är nästan rak.', src: ['curl2025', 'pedrosa2023', 'zabaleta2023'] },
      { name: 'Lutande hantelcurl', level: 2, sets: 3, reps: '8–12', match: /(incline|lutande).*curl/,
        why: 'Armen bakom kroppen sträcker biceps vid axeln. Gav mer tillväxt i övre delen än preacher curl.',
        tip: 'Kör den som komplement till preacher curl för hela muskeln.', src: ['curl2025'] },
      { name: 'Hammer curls', level: 1, sets: 3, reps: '10–12', match: /hammer/,
        why: 'Neutralt grepp tränar även brachialis och underarmen.', tip: 'Håll armbågarna stilla vid sidan.', src: [] }
    ]
  },
  triceps: {
    about: 'Långa huvudet är den största delen av triceps. Det går över axelleden och sträcks mest när armen är ovanför huvudet.',
    ex: [
      { name: 'Overhead triceps extension', level: 2, sets: 3, reps: '10–12', match: /overhead (triceps|ext)|över huvudet|fransk|french/,
        why: 'I ett MRI-försök växte triceps ca 40 % mer med armen ovanför huvudet än med pushdown. Ett mindre försök såg ingen skillnad, så stödet är bra men inte säkert.',
        tip: 'Sänk långt bakom huvudet så att du känner sträckningen.', src: ['maeo2022', 'wolf2025'] },
      { name: 'Triceps pushdown', level: 1, sets: 3, reps: '10–12', match: /pushdown/,
        why: 'Bra komplement, men låt den inte stå för alla triceps-set.', tip: 'Håll armbågarna stilla mot sidan.', src: ['maeo2022'] }
    ]
  },
  framsida: {
    about: 'Framsida lår är fyra muskler. Rectus femoris går över höften och växer nästan bara av benspark. Knäböj och benpress tränar främst de tre andra.',
    ex: [
      { name: 'Leg extensions', level: 3, sets: 3, reps: '10–15', match: /leg extension|benspark|knäextension/,
        why: 'Rectus femoris växte 13 % med benspark men bara 1 % med benpress i ett MRI-försök. Med ryggstödet bakåtlutat växte den ännu mer.',
        tip: 'Luta ryggstödet bakåt om maskinen går att ställa.', src: ['kinoshita2026', 'larsen2024', 'kubo2019'] },
      { name: 'Knäböj', level: 2, sets: 3, reps: '6–10', match: /knäböj|squat/,
        why: 'Tränar lår, säte och insida lår. Djupa och halva knäböj gav lika mycket lårtillväxt, men djupa gav mer säte.',
        tip: 'Gå djupt, minst till parallellt.', src: ['kubo2019', 'plotkin2023'] },
      { name: 'Benpress', level: 2, sets: 3, reps: '8–12', match: /benpress|leg press/,
        why: 'Lika bra som benspark för de tre stora lårmusklerna och tränar dessutom säte och insida lår.',
        tip: 'Sänk djupt utan att svanken lyfter från dynan.', src: ['kinoshita2026'] }
    ]
  },
  baksida: {
    about: 'Knäböj och benpress ger mycket lite tillväxt i baksida lår, så de behöver egna övningar.',
    ex: [
      { name: 'Sittande lårcurl', level: 3, sets: 3, reps: '10–12', match: /lårcurl|leg curl|hamstring curl/,
        hint: 'Kör den sittande om gymmet har en sådan maskin.',
        why: 'MRI-försök: baksida lår växte 14 % med sittande lårcurl mot 9 % liggande. Sittande sträcker musklerna mer vid höften.',
        tip: 'Luta överkroppen lite framåt för ännu mer sträckning.', src: ['maeo2021', 'wolf2025'] },
      { name: 'Rumänska marklyft', level: 1, sets: 3, reps: '8–10', match: /rumänsk|rdl|stiff/,
        why: 'Höftfällning med nästan raka ben belastar baksida lår och säte i utsträckt läge. Vanliga marklyft tränar mer rygg och säte.',
        tip: 'Skjut höften bakåt tills du känner sträckning, rak rygg.', src: [] }
    ]
  },
  sate: {
    about: 'Stora sätesmuskeln växer bra av djupa knäböj, hip thrust och benpress.',
    ex: [
      { name: 'Djupa knäböj', level: 3, sets: 3, reps: '6–10', match: /knäböj|squat/,
        why: 'Djupa knäböj gav tre gånger så mycket sätestillväxt som halva (6,7 % mot 2,2 %), och lika mycket som hip thrust.',
        tip: 'Gå djupt, minst till parallellt.', src: ['kubo2019', 'plotkin2023'] },
      { name: 'Hip thrust', level: 2, sets: 3, reps: '8–12', match: /hip thrust|höftlyft/,
        why: 'Lika bra för sätet som knäböj, men tränar låren mindre. Bra om knäna eller ryggen inte gillar knäböj.',
        tip: 'Pausa en sekund i toppen.', src: ['plotkin2023'] },
      { name: 'Benpress', level: 2, sets: 3, reps: '8–12', match: /benpress|leg press/,
        why: 'Sätet växte 15 % med benpress i ett MRI-försök.', tip: 'Fötterna lite högre upp på plattan ger mer säte.', src: ['kinoshita2026'] },
      { name: 'Abduktormaskin', level: 1, sets: 3, reps: '12–15', match: /abduk/,
        why: 'Tränar sätets sidodel (gluteus medius).', tip: 'Luta dig gärna lite framåt.', src: [] }
    ]
  },
  vader: {
    about: 'Vaden består av gastrocnemius (den synliga) och soleus under. Gastrocnemius går över knät och tränas nästan bara med raka ben.',
    ex: [
      { name: 'Stående vadpress', level: 3, sets: 4, reps: '10–15', match: /^(?!.*(sittande|seated)).*(vad|calf)/,
        hint: 'Håll benen raka – böjda knän tränar nästan bara soleus.',
        why: 'Med raka ben växte gastrocnemius 9–12 %, sittande bara ca 1 %. Delrörelser i sträckt läge gav mer tillväxt än hela rörelsen i en annan studie.',
        tip: 'Fokusera på den nedre, sträckta delen och pausa i botten.', src: ['kinoshita2023', 'kassiano2023'] },
      { name: 'Sittande vadpress', level: 2, sets: 3, reps: '12–15', match: /(sittande|seated).*(vad|calf)/,
        why: 'Tränar främst soleus. Ett komplement, inte en ersättning för stående.', tip: 'Pausa i botten.', src: ['kinoshita2023'] }
    ]
  },
  mage: {
    about: 'Magmusklerna växer som andra muskler när de belastas tungt nog. Det finns få studier som jämför övningar.',
    ex: [
      { name: 'Crunch i maskin', level: 1, sets: 3, reps: '10–15', match: /crunch/,
        why: 'Går att belasta och öka stegvis precis som andra övningar.', tip: 'Rulla ihop ryggen, dra inte med armarna.', src: [] },
      { name: 'Hängande benlyft', level: 1, sets: 3, reps: '8–15', match: /benlyft|leg raise/,
        why: 'Tränar nedre delen av magen och höftböjarna.', tip: 'Rulla bäckenet uppåt i toppen.', src: [] }
    ]
  }
};

const PRINCIPLES = [
  ['Tillräckligt många set', 'Fler set per vecka ger mer tillväxt, men varje extra set ger lite mindre. Riktmärke: 10–20 set per muskel och vecka.', ['schoenfeld2017', 'pelland2024']],
  ['Nära failure', 'Sluta 0–5 reps från att inte orka mer. Ju närmare, desto mer tillväxt i genomsnitt.', ['robinson2024']],
  ['Reps spelar mindre roll', 'Både tunga set (6–10 reps) och lätta (15–30 reps) bygger muskler om du går nära failure.', ['load2017']],
  ['Sträckt läge', 'Använd hela rörelsen och betona läget där muskeln är som längst. Det ger oftast mer tillväxt.', ['wolf2025']]
];

const srcLinks = (ids) => ids.map((id) => `<a href="${esc(SOURCES[id][1])}" target="_blank" rel="noopener">${esc(SOURCES[id][0])}</a>`).join(', ');
const evBadge = (level) => `<span class="ev ev${level}" title="${esc(EVIDENCE[level][2])}"><span aria-hidden="true">${EVIDENCE[level][0]}</span> ${EVIDENCE[level][1]}</span>`;

// Set per vecka och muskel: snitt av loggade pass (senaste 4 veckorna), annars det som är planerat
function muscleVolume() {
  const now = Date.now();
  const finished = finishedWorkouts();
  const per = new Map();
  const add = (id, n) => per.set(id, (per.get(id) || 0) + n);
  const since = now - 28 * DAY_MS;
  const recent = finished.filter((w) => w.startedAt >= since);
  let basis;
  if (recent.length) {
    const first = finished[finished.length - 1].startedAt;
    const days = Math.min(28, Math.max(7, (now - Math.max(first, since)) / DAY_MS));
    for (const w of recent) for (const e of w.exercises) add(e.exerciseId, doneSets(e).length / (days / 7));
    // Övningar i passen som inte körts på sistone syns också (med 0 set)
    for (const t of state.templates) for (const it of t.items) add(it.exerciseId, 0);
    basis = days >= 27 ? 'Snitt av dina pass senaste 4 veckorna' : 'Snitt av dina pass hittills';
  } else {
    const tpls = sortedTemplates();
    const factor = tpls.length ? state.settings.weeklyGoal / tpls.length : 0;
    for (const t of tpls) for (const it of t.items) add(it.exerciseId, it.sets * factor);
    basis = `Planerat i dina pass (${plural(state.settings.weeklyGoal, 'pass', 'pass')} i veckan)`;
  }
  const sets = Object.fromEntries(MUSCLE_IDS.map((id) => [id, 0]));
  const byMuscle = Object.fromEntries(MUSCLE_IDS.map((id) => [id, []]));
  const unknown = [];
  for (const [id, n] of per) {
    const ex = exById(id);
    const ms = musclesOf(ex).filter((m) => m in sets);
    if (!ms.length && ex && !ex.archived) unknown.push(ex);
    for (const m of ms) { sets[m] += n; byMuscle[m].push({ ex, n }); }
  }
  return { sets, byMuscle, unknown, basis, empty: per.size === 0 };
}

const fmtSets = (n) => (n > 0 && n < 1 ? '<1' : fmtInt(n));
const mineNote = (basis) => (/^Snitt/.test(basis) ? 'Set per vecka i snitt enligt det du loggat.' : 'Set per vecka enligt dina pass.');

function meterRow(m, n) {
  const pct = (v) => Math.min(100, (v / METER_MAX) * 100);
  const low = n < SET_TARGET[0];
  return `
    <a class="meter-row" href="#/guide/${m.id}">
      <span class="m-name">${esc(m.name)}</span>
      <span class="m-track" aria-hidden="true">
        <span class="m-zone" style="left:${pct(SET_TARGET[0])}%;width:${pct(SET_TARGET[1]) - pct(SET_TARGET[0])}%"></span>
        <span class="m-fill" style="width:${pct(n)}%"></span>
      </span>
      <span class="m-val"><b>${fmtSets(n)}</b> set${low ? '<small>under 10</small>' : n > SET_TARGET[1] ? '<small>över 20</small>' : ''}</span>
      <span class="chevron" aria-hidden="true">›</span>
    </a>`;
}

function viewGuide(el) {
  const v = muscleVolume();
  el.innerHTML = `
    <header class="page-head"><h1>Pass</h1></header>
    ${passTabs('guide')}
    <section class="card guide-intro">
      <h2>Övningsguide</h2>
      <p>Vilka övningar ger mest muskeltillväxt? Här är vad studierna säger, muskel för muskel. Tryck på en muskel för de bästa övningarna.</p>
      <div class="ev-legend">${[3, 2, 1].map((l) => evBadge(l)).join('')}</div>
      <p class="muted small">Forskningen jämför sällan övningar direkt. Där studier saknas står det ”Beprövad praxis”.</p>
    </section>
    <section class="card">
      <h2>Set per vecka och muskel</h2>
      <p class="chart-sub">${esc(v.basis)}. Det ljusare fältet är riktmärket 10–20 set.</p>
      ${v.empty ? '<p class="muted">Lägg in övningar i dina pass eller logga ett pass, så räknas seten här.</p>' : ''}
      <div class="meter-list">${MUSCLES.map((m) => meterRow(m, v.sets[m.id])).join('')}</div>
      ${v.unknown.length ? `<p class="muted small">Utan muskelgrupp: ${esc(v.unknown.map((e) => e.name).join(', '))}. <a href="#/ovningar">Ange under Övningar</a>.</p>` : ''}
    </section>
    <section class="card principles">
      <h2>Det viktigaste för att växa</h2>
      <ol>
        ${PRINCIPLES.map(([t, d, s]) => `<li><b>${esc(t)}.</b> ${esc(d)} <span class="src">${srcLinks(s)}</span></li>`).join('')}
      </ol>
    </section>`;
}

// Övningar du redan har som liknar en guide-övning
function guideMatches(g) {
  return activeExercises().filter((e) => g.match.test(lower(e.name)));
}

function viewGuideMuscle(el, id) {
  const m = MUSCLES.find((x) => x.id === id);
  const g = GUIDE[id];
  const v = muscleVolume();
  const n = v.sets[id];
  const mine = v.byMuscle[id].filter((x) => x.ex && (x.n > 0 || !x.ex.archived)).sort((a, b) => b.n - a.n);
  const inTpl = new Set(state.templates.flatMap((t) => t.items.flatMap((it) => [it.exerciseId, ...(it.alternates || [])])));
  el.innerHTML = `
    <header class="topbar">
      <a class="icon-btn" href="#/guide" aria-label="Tillbaka">‹</a>
      <div class="topbar-title"><div class="title">${esc(m.name)}</div><div class="sub">${fmtSets(n)} set per vecka · riktmärke 10–20</div></div>
    </header>
    <section class="card"><p class="about">${esc(g.about)}</p></section>
    <section class="card">
      <h2>Dina övningar</h2>
      <p class="muted small" style="margin:-4px 0 6px">${mineNote(v.basis)}</p>
      ${mine.length ? `<div class="mine-list">${mine.map((x) => `<div class="mine-row"><span>${esc(x.ex.name)}</span><b>${fmtSets(x.n)} set/v</b></div>`).join('')}</div>`
        : '<p class="muted">Inga övningar för den här muskeln i dina pass än.</p>'}
      ${n < SET_TARGET[0] ? `<p class="hint">💡 Under 10 set i veckan. Fler set ger oftast mer tillväxt – lägg till ett par set eller en övning nedan.</p>` : ''}
    </section>
    <h2 class="section-title">Bästa övningarna</h2>
    ${g.ex.map((x, i) => {
      const have = guideMatches(x).filter((e) => inTpl.has(e.id));
      return `
      <section class="card guide-ex">
        <div class="ge-top"><h3>${esc(x.name)}</h3>${evBadge(x.level)}</div>
        <p>${esc(x.why)}</p>
        <p class="ge-tip">💡 ${esc(x.tip)}</p>
        ${x.src.length ? `<p class="src">Källa: ${srcLinks(x.src)}</p>` : ''}
        <div class="ge-foot">
          ${have.length
            ? `<span class="ge-have">✓ Finns i dina pass: ${esc(have.map((e) => e.name).join(', '))}</span>${x.hint ? `<span class="ge-hint">${esc(x.hint)}</span>` : ''}`
            : `<button class="btn btn-secondary btn-sm" data-action="guide-add" data-m="${esc(id)}" data-i="${i}">+ Lägg till i pass</button><span class="ge-plan">${x.sets} × ${esc(x.reps)}</span>`}
        </div>
      </section>`;
    }).join('')}`;
}

// Bocka i vilka muskler en övning tränar
function musclesSheet(ex) {
  const cur = musclesOf(ex);
  const promise = openSheet(`
    <form class="sheet-form muscle-form" novalidate>
      <h2 class="sheet-title">Muskelgrupper</h2>
      <p class="muted small" style="margin:-6px 2px 8px">${esc(ex.name)} – används för att räkna set per muskel i övningsguiden.</p>
      <div class="muscle-grid">
        ${MUSCLES.map((m) => `<label class="check-line"><input type="checkbox" name="m" value="${m.id}"${cur.includes(m.id) ? ' checked' : ''}> ${esc(m.name)}</label>`).join('')}
      </div>
      <div class="sheet-actions">
        <button type="button" class="btn btn-secondary" data-sheet-value="auto">Automatiskt</button>
        <button type="submit" class="btn btn-primary">Spara</button>
      </div>
    </form>`, { top: true });
  const form = sheetEl.querySelector('form');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    closeSheet({ muscles: [...form.querySelectorAll('input[name="m"]:checked')].map((x) => x.value) });
  });
  return promise.then((r) => {
    if (!r) return false;
    if (r === 'auto') delete ex.muscles;
    else ex.muscles = r.muscles;
    putRec('exercises', ex);
    toast(r === 'auto' ? 'Muskelgrupperna gissas från namnet' : 'Muskelgrupperna är sparade');
    return true;
  });
}

/* =================================================================
   Vy: Pass (mallar) och Övningar
   ================================================================= */

function segmented(items, active) {
  return `<div class="segmented">${items.map(([key, label, href]) => `<a href="${href}" class="${key === active ? 'active' : ''}">${label}</a>`).join('')}</div>`;
}

const passTabs = (active) => segmented([['pass', 'Pass', '#/pass'], ['ovningar', 'Övningar', '#/ovningar'], ['guide', 'Guide', '#/guide']], active);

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
    ${list.length ? '<p class="muted small" style="margin:-4px 4px 10px">Tryck på en övning för att byta namn, ändra muskelgrupp eller ta bort den.</p>' : '<div class="empty"><p>Inga övningar än.</p></div>'}
    <div class="list-plain">
      ${list.map((e) => `
        <button class="card row-card" data-action="edit-exercise" data-id="${esc(e.id)}">
          <div class="row-main">
            <div class="row-title">${esc(e.name)}</div>
            <div class="row-sub">${counts.get(e.id) ? 'Loggad ' + plural(counts.get(e.id), 'gång', 'gånger') : 'Inte loggad än'} · ${esc(musclesOf(e).map(muscleName).join(', ') || 'ingen muskelgrupp')}</div>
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
  ['dag', 'Dagbok', '#/mat/dag'],
  ['plan', 'Veckoplan', '#/mat/plan'],
  ['inkop', 'Inköp', '#/mat/inkop']
], active);

const proteinOf = (r) => (r.nutrition && r.nutrition.protein != null ? r.nutrition.protein : null);
// Protein per krona – bra mått när man vill bygga muskler billigt
const proteinPerKr = (r) => (proteinOf(r) != null && r.cost ? proteinOf(r) / r.cost : null);

function sortRecipes(list, mode = 'standard') {
  const catOrder = (c) => CATEGORIES.findIndex(([k]) => k === c);
  const byName = (a, b) => a.name.localeCompare(b.name, 'sv');
  // Saknade värden hamnar sist
  const asc = (f) => (a, b) => (f(a) == null) - (f(b) == null) || (f(a) ?? 0) - (f(b) ?? 0) || byName(a, b);
  const desc = (f) => (a, b) => (f(a) == null) - (f(b) == null) || (f(b) ?? 0) - (f(a) ?? 0) || byName(a, b);
  const cmp = {
    pris: asc((r) => r.cost),
    pkr: desc(proteinPerKr),
    protein: desc(proteinOf),
    tid: asc((r) => r.time)
  }[mode] || ((a, b) => catOrder(a.category) - catOrder(b.category) || desc(proteinOf)(a, b));
  return [...list].sort(cmp);
}

const nv = (x, unit = '') => (x == null ? '–' : fmtInt(x) + unit);

function macrosHtml(n, cost = null) {
  const costHtml = cost != null ? `<span class="macro cost"><b>${fmtInt(cost)} kr</b>/port.</span>` : '';
  if (!n) return `<div class="macros">${costHtml}<span class="macro">Näringsvärden ej angivna</span></div>`;
  return `
    <div class="macros">
      <span class="macro protein"><b>${nv(n.protein, ' g')}</b> protein</span>
      <span class="macro"><b>${nv(n.kcal)}</b> kcal</span>
      <span class="macro"><b>${nv(n.carbs, ' g')}</b> kh</span>
      <span class="macro"><b>${nv(n.fat, ' g')}</b> fett</span>
      ${costHtml}
    </div>`;
}

function filteredRecipes() {
  const q = lower(recipeQuery);
  return sortRecipes(allRecipes(), state.settings.recipeSort).filter((r) => {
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
  const ppk = proteinPerKr(r);
  return `
    <div class="card recipe-card" data-action="open-recipe" data-id="${esc(r.id)}" role="link" tabindex="0">
      <div class="r-top">
        <div class="r-name">${esc(r.name)}${isFavorite(r.id) ? ' <span class="heart" aria-label="Favorit">♥</span>' : ''}</div>
        <button class="eat-btn" data-action="eat" data-id="${esc(r.id)}" aria-label="Ät idag: ${esc(r.name)}">+ Ät</button>
      </div>
      <div class="r-meta">${esc(CATEGORY_LABEL[r.category])}${r.time ? ` · ${r.time} min` : ''} · ${plural(r.servings, 'portion', 'portioner')}${state.settings.recipeSort === 'pkr' && ppk ? ` · <b>${fmtNum(Math.round(ppk * 10) / 10)} g protein/kr</b>` : ''}</div>
      ${macrosHtml(r.nutrition, r.cost)}
      ${chips.length ? `<div class="r-tags">${chips.join('')}</div>` : ''}
    </div>`;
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
    ${dayCard(todayKey(), { link: true })}
    <input class="input" type="search" placeholder="Sök recept eller ingrediens…" data-input="recipe-search"
           value="${esc(recipeQuery)}" autocomplete="off" enterkeyhint="search" style="margin-bottom:10px">
    <label class="sort-row"><span>Sortera</span>
      <select data-change="recipe-sort">${RECIPE_SORTS.map(([k, label]) => `<option value="${k}"${state.settings.recipeSort === k ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>
    </label>
    <div class="chips-row">
      ${filters.map(([k, label]) => `<button class="filter-chip${recipeFilter === k ? ' active' : ''}" data-action="recipe-filter" data-f="${k}">${esc(label)}</button>`).join('')}
    </div>
    <div id="recipe-list">${recipeListHtml()}</div>
    <a class="btn btn-secondary btn-block btn-lg" href="#/mat/nytt">+ Skapa eget recept</a>
    <p class="muted small" style="text-align:center;margin-top:14px">${esc(safeFrom)} Näringsvärden och priser är ungefärliga och gäller per portion. Priserna är uppskattade efter lågpriskedjor (t.ex. Willys och Lidl).</p>`;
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
    ${r.cost != null ? `<div class="card cost-card"><span>💰 Ca <b>${fmtInt(r.cost)} kr</b> per portion</span><span class="muted">${fmtInt(r.cost * p)} kr för ${p} port.</span></div>` : ''}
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
    <button class="btn btn-primary btn-block btn-lg" data-action="eat" data-id="${esc(r.id)}">🍽️ Ät idag</button>
    ${inPlan
      ? `<a class="btn btn-secondary btn-block" href="#/mat/plan">✓ I veckoplanen (${plural(inPlan.portions, 'portion', 'portioner')})</a>`
      : `<button class="btn btn-secondary btn-block" data-action="plan-add" data-id="${esc(r.id)}">Lägg i veckoplanen (${plural(p, 'portion', 'portioner')})</button>`}
    ${r.builtin
      ? `<button class="btn btn-outline btn-block" data-action="recipe-copy" data-id="${esc(r.id)}">Kopiera och gör egen version</button>`
      : `<a class="btn btn-outline btn-block" href="#/mat/recept/${encodeURIComponent(r.id)}/redigera">Redigera receptet</a>
         <button class="btn btn-ghost-danger btn-block" data-action="recipe-delete" data-id="${esc(r.id)}">Ta bort receptet</button>`}`;
}

function viewRecipeEditor(el, r) {
  const isNew = !r;
  const v = r || { name: '', category: 'middag', servings: 4, time: null, tags: [], ingredients: [], steps: [], nutrition: null, cost: null };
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
      <div class="grid-2">
        <label class="field"><span>Antal portioner</span>
          <input name="servings" inputmode="numeric" value="${v.servings}" autocomplete="off">
        </label>
        <label class="field"><span>Kostnad kr/portion</span>
          <input name="cost" inputmode="decimal" value="${v.cost != null ? fmtNum(v.cost) : ''}" autocomplete="off" placeholder="valfritt">
        </label>
      </div>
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

function planCost() {
  let sum = 0;
  let known = 0;
  let missing = 0;
  for (const p of state.food.plan) {
    const r = recipeById(p.recipeId);
    if (!r) continue;
    if (r.cost != null) { sum += r.cost * p.portions; known++; } else missing++;
  }
  return { sum, known, missing };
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
  const cost = planCost();
  const shopCount = buildShoppingList().length;
  el.innerHTML = `
    <header class="page-head"><h1>Mat</h1><div class="head-stat">Veckans matlådor & måltider</div></header>
    ${foodTabs('plan')}
    ${items.length ? `
      <div class="stats">
        <div class="stat"><b>${totalPortions}</b><span>portioner</span></div>
        <div class="stat"><b>${fmtInt(protein)} g</b><span>protein totalt</span></div>
        <div class="stat"><b>${cost.known ? '~' + fmtInt(cost.sum) + ' kr' : '–'}</b><span>${cost.known && totalPortions ? `ca ${fmtInt(cost.sum / totalPortions)} kr/port.` : 'kostnad'}</span></div>
      </div>
      ${items.map(({ p, r }) => `
        <div class="card plan-item">
          <div class="grow">
            <a class="p-name" href="#/mat/recept/${encodeURIComponent(r.id)}">${esc(r.name)}</a>
            <div class="p-sub">${r.nutrition ? `${nv(r.nutrition.protein, ' g')} protein · ${nv(r.nutrition.kcal)} kcal` : esc(CATEGORY_LABEL[r.category])}${r.cost != null ? ` · ${fmtInt(r.cost)} kr` : ''} / portion</div>
            ${avoidedIn(r).length ? `<div class="p-sub" style="color:var(--danger)">⚠ Innehåller ${esc(avoidedIn(r).join(', '))}</div>` : ''}
          </div>
          <div class="stepper">
            <button data-action="plan-portions" data-id="${esc(p.id)}" data-d="-1" aria-label="Färre portioner">−</button>
            <span class="val">${p.portions}</span>
            <button data-action="plan-portions" data-id="${esc(p.id)}" data-d="1" aria-label="Fler portioner">+</button>
          </div>
          <button class="icon-btn" data-action="plan-remove" data-id="${esc(p.id)}" aria-label="Ta bort ur planen">×</button>
        </div>`).join('')}
      <p class="muted small" style="margin:2px 4px 0">${plural(items.length, 'recept', 'recept')}, totalt ca ${fmtInt(kcal)} kcal. Siffran vid varje recept är antal portioner du vill laga.${cost.missing ? ' Egna recept utan pris räknas inte in i kostnaden.' : ''}</p>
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
        <div class="kv" style="padding:0"><span><b>${checked}</b> av ${plural(items.length, 'vara', 'varor')} klara</span>${planCost().known ? `<span class="muted">ca ${fmtInt(planCost().sum)} kr</span>` : ''}</div>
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
   Vy: Matdagbok
   ================================================================= */

function macroBar(label, val, goal, unit) {
  const met = goal && val >= goal;
  const pct = goal ? Math.min(100, (val / goal) * 100) : 0;
  return `
    <div class="mbar${met ? ' met' : ''}">
      <div class="mbar-top"><span>${label}</span><span><b>${fmtInt(val)}</b>${goal ? ` / ${fmtInt(goal)}` : ''} ${unit}${met ? ' ✓' : ''}</span></div>
      ${goal ? `<div class="progress-line"><div style="width:${pct}%"></div></div>` : ''}
    </div>`;
}

function dayCard(key, { link = false, title = null } = {}) {
  const t = dayTotals(foodlogFor(key));
  const pGoal = proteinGoal();
  const kGoal = state.settings.kcalGoal;
  const missing = !pGoal ? 'Ange din vikt så får du ett proteinmål.' : !kGoal ? 'Ange ett kalorimål så ser du hur mycket du har kvar.' : '';
  return `
    <section class="card day-card">
      <div class="day-head">
        <b>${title ? esc(title) : key === todayKey() ? 'Idag' : esc(fmtDayKey(key))}</b>
        ${link ? '<a href="#/mat/dag">Matdagbok ›</a>' : '<button class="link-btn" data-action="edit-goals">Ändra mål</button>'}
      </div>
      ${macroBar('Kalorier', t.kcal, kGoal, 'kcal')}
      ${macroBar('Protein', t.protein, pGoal, 'g')}
      <div class="day-mini">
        <span><b>${fmtInt(t.carbs)} g</b> kolhydrater</span>
        <span><b>${fmtInt(t.fat)} g</b> fett</span>
        <span><b>${fmtInt(t.cost)} kr</b> mat</span>
      </div>
      ${missing ? `<p class="muted small" style="margin:8px 0 0">${missing} <button class="link-btn" data-action="edit-goals">Ange mål</button></p>` : ''}
    </section>`;
}

function foodRow(x) {
  const parts = [fmtPortions(x.portions)];
  if (x.per.protein != null) parts.push(`${fmtInt(x.per.protein * x.portions)} g protein`);
  if (x.per.kcal != null) parts.push(`${fmtInt(x.per.kcal * x.portions)} kcal`);
  return `
    <div class="food-row">
      <button class="food-main" data-action="diary-edit" data-id="${esc(x.id)}">
        <span class="f-name">${esc(x.name)}</span>
        <span class="f-sub">${esc(parts.join(' · '))}</span>
      </button>
      <button class="icon-btn" data-action="diary-remove" data-id="${esc(x.id)}" aria-label="Ta bort ${esc(x.name)}">×</button>
    </div>`;
}

function diaryHistoryHtml(current) {
  const today = todayKey();
  const days = [...new Set(state.foodlog.map((x) => x.date))].filter((d) => d <= today).sort().reverse();
  if (!days.length) return '';
  const pGoal = proteinGoal();
  const kGoal = state.settings.kcalGoal;
  const totals = days.map((d) => ({ d, t: dayTotals(foodlogFor(d)) }));
  const last7 = totals.filter((x) => x.d !== today).slice(0, 7);
  const avg = (k) => last7.reduce((s, x) => s + x.t[k], 0) / (last7.length || 1);
  return `
    <h2 class="section-title">Mathistorik</h2>
    ${last7.length ? `<p class="muted small" style="margin:-4px 4px 10px">Snitt de ${plural(last7.length, 'senaste loggade dagen', 'senaste loggade dagarna')} (utom idag): <b>${fmtInt(avg('kcal'))} kcal</b> · <b>${fmtInt(avg('protein'))} g protein</b> · ${fmtInt(avg('cost'))} kr</p>` : ''}
    <div class="card list-card">
      ${totals.slice(0, 30).map(({ d, t }) => `
        <a class="day-row${d === current ? ' current' : ''}" href="#/mat/dag/${d}">
          <span class="d-date">${esc(fmtDayKey(d))}</span>
          <span class="d-val">${fmtInt(t.kcal)} kcal${kGoal && t.kcal >= kGoal * 0.9 ? ' ✓' : ''} · ${fmtInt(t.protein)} g protein${pGoal && t.protein >= pGoal ? ' ✓' : ''}</span>
        </a>`).join('')}
    </div>`;
}

function viewDiary(el, key) {
  const today = todayKey();
  if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(key) || key > today) key = today;
  const entries = foodlogFor(key);
  const isToday = key === today;
  // "Samma som igår": senaste dagen med mat inom en vecka bakåt
  let copyFrom = null;
  if (!entries.length) {
    for (let i = 1; i <= 7 && !copyFrom; i++) {
      const d = shiftDay(key, -i);
      if (foodlogFor(d).length) copyFrom = d;
    }
  }
  el.innerHTML = `
    <header class="page-head"><h1>Mat</h1><div class="head-stat">Matdagbok</div></header>
    ${foodTabs('dag')}
    <div class="day-nav">
      <a class="icon-btn" href="#/mat/dag/${shiftDay(key, -1)}" aria-label="Föregående dag">‹</a>
      <div class="day-title">${esc(isToday ? 'Idag' : fmtDayKey(key))}<small>${esc(cap(DF_LONG.format(new Date(dateFromKey(key)))))}</small></div>
      ${isToday ? '<span class="icon-btn" aria-hidden="true"></span>' : `<a class="icon-btn" href="#/mat/dag/${shiftDay(key, 1)}" aria-label="Nästa dag">›</a>`}
    </div>
    ${dayCard(key, { title: 'Summa' })}
    ${entries.length
      ? `<div class="card list-card">${entries.map(foodRow).join('')}</div>`
      : `<div class="empty"><p>${isToday ? 'Inget loggat idag än.' : 'Inget loggat den här dagen.'} Tryck ”Ät” på ett recept, eller lägg till nedan.</p></div>`}
    <div class="grid-2" style="margin-top:12px">
      <button class="btn btn-primary" data-action="diary-add" data-date="${key}">+ Recept</button>
      <button class="btn btn-secondary" data-action="diary-custom" data-date="${key}">+ Annat</button>
    </div>
    ${copyFrom ? `<button class="btn btn-outline btn-block" data-action="diary-copy" data-from="${copyFrom}" data-date="${key}">Samma som ${esc(fmtDayKey(copyFrom).toLowerCase())} (${plural(foodlogFor(copyFrom).length, 'rätt', 'rätter')})</button>` : ''}
    ${diaryHistoryHtml(key)}`;
}

async function eatRecipe(r, date = todayKey()) {
  const n = r.nutrition;
  const opts = [0.5, 1, 1.5, 2, 3].map((p) => {
    const bits = [fmtPortions(p)];
    if (n && n.protein != null) bits.push(`${fmtInt(n.protein * p)} g protein`);
    if (n && n.kcal != null) bits.push(`${fmtInt(n.kcal * p)} kcal`);
    return { value: String(p), label: bits.join(' · ') };
  });
  const when = date === todayKey() ? 'idag' : fmtDayKey(date).toLowerCase();
  const v = await actionSheet(`Ät ${when}: ${r.name}`, opts);
  if (!v) return;
  const res = withRewards(() => addFoodEntry({ recipe: r, portions: Number(v), date }));
  rerender();
  if (res.points) {
    announceGain(res);
  } else {
    const t = dayTotals(foodlogFor(date));
    const goal = proteinGoal();
    toast(goal ? `Tillagt ✓ ${cap(when)}: ${fmtInt(t.protein)} av ${goal} g protein` : `Tillagt i matdagboken ✓`);
  }
}

function customFoodSheet() {
  const promise = openSheet(`
    <form class="sheet-form" novalidate>
      <h2 class="sheet-title">Lägg till annat</h2>
      <label class="field"><span>Vad åt du?</span>
        <input class="input" name="name" autocomplete="off" autocapitalize="sentences" maxlength="80" placeholder="t.ex. Skollunch, banan, proteinbar">
      </label>
      <div class="grid-2">
        <label class="field"><span>kcal</span><input class="input" name="kcal" inputmode="numeric" autocomplete="off"></label>
        <label class="field"><span>Protein g</span><input class="input" name="protein" inputmode="decimal" autocomplete="off"></label>
        <label class="field"><span>Kolhydrater g</span><input class="input" name="carbs" inputmode="decimal" autocomplete="off"></label>
        <label class="field"><span>Fett g</span><input class="input" name="fat" inputmode="decimal" autocomplete="off"></label>
      </div>
      <label class="field"><span>Kostnad kr (valfritt)</span><input class="input" name="cost" inputmode="decimal" autocomplete="off"></label>
      <p class="muted small">Fyll i det du vet – ungefärliga värden räcker gott.</p>
      <div class="sheet-actions">
        <button type="button" class="btn btn-secondary" data-sheet-close>Avbryt</button>
        <button type="submit" class="btn btn-primary">Lägg till</button>
      </div>
    </form>`, { top: true });
  const form = sheetEl.querySelector('form');
  const field = (n) => form.querySelector(`[name="${n}"]`);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = field('name').value.trim();
    if (!name) {
      field('name').classList.add('invalid');
      field('name').focus();
      return;
    }
    const num = (n) => {
      const v = parseNum(field(n).value);
      return v == null ? null : Math.max(0, Math.round(v));
    };
    closeSheet({ name, per: { kcal: num('kcal'), protein: num('protein'), carbs: num('carbs'), fat: num('fat') }, cost: num('cost') });
  });
  field('name').focus();
  return promise;
}

function pickRecipeToEat() {
  // Senast ätna först, sedan alla recept
  const recent = [];
  for (const x of [...state.foodlog].sort((a, b) => b.at - a.at)) {
    if (x.recipeId && !recent.includes(x.recipeId) && recipeById(x.recipeId)) recent.push(x.recipeId);
    if (recent.length >= 6) break;
  }
  return pickerSheet({
    title: 'Vad åt du?',
    placeholder: 'Sök recept…',
    create: null,
    items: () => [
      ...recent.map((id) => recipeById(id)).map((r) => ({ value: r.id, label: r.name, sub: 'Senast ätna' })),
      ...sortRecipes(allRecipes()).filter((r) => !recent.includes(r.id)).map((r) => ({
        value: r.id,
        label: r.name,
        sub: `${CATEGORY_LABEL[r.category]}${r.nutrition ? ` · ${nv(r.nutrition.protein, ' g')} protein · ${nv(r.nutrition.kcal)} kcal` : ''}`
      }))
    ]
  }).then((v) => (v && v.startsWith('id:') ? v.slice(3) : null));
}

/* =================================================================
   Vy: Poäng – översikt, medaljer och butik
   ================================================================= */

const pointsTabs = (active) => segmented([
  ['oversikt', 'Översikt', '#/poang'],
  ['medaljer', 'Medaljer', '#/poang/medaljer'],
  ['butik', 'Butik', '#/poang/butik']
], active);

const freshBadges = new Set();

function markBadgesSeen(rw) {
  const fresh = rw.badges.filter((b) => b.at != null && !state.rewards.seenBadges.includes(b.id)).map((b) => b.id);
  if (!fresh.length) return;
  fresh.forEach((id) => freshBadges.add(id));
  state.rewards.seenBadges = [...state.rewards.seenBadges, ...fresh];
  saveRewards();
}

function unseenBadgeCount() {
  if (!DB.ok) return 0;
  return computeRewards().badges.filter((b) => b.at != null && !state.rewards.seenBadges.includes(b.id)).length;
}

function profileCard(rw) {
  const lv = rw.level;
  const pct = Math.min(100, ((rw.total - lv.start) / (lv.next - lv.start)) * 100);
  return `
    <section class="hero profile">
      <div class="profile-top">
        <a class="avatar-big" href="#/poang/butik" aria-label="Byt symbol i butiken">${avatarIcon()}</a>
        <div class="grow">
          <div class="hero-label">Nivå ${lv.level}</div>
          <div class="profile-title">${esc(lv.title)}</div>
          <div class="muted small">${fmtInt(lv.next - rw.total)} poäng kvar till nivå ${lv.level + 1}</div>
        </div>
      </div>
      <div class="progress-line big"><div style="width:${pct}%"></div></div>
      <div class="profile-stats">
        <div><b>⚡ ${fmtInt(rw.balance)}</b><span>att handla för</span></div>
        <div><b>${fmtInt(rw.total)}</b><span>intjänat totalt</span></div>
        <div><b>${rw.streak ? '🔥 ' + rw.streak : '–'}</b><span>${rw.streak === 1 ? 'vecka i rad' : 'veckor i rad'}</span></div>
      </div>
    </section>`;
}

function weekGoalText(rw) {
  const wk = rw.week;
  if (wk.met) return `✓ Veckomålet är nått${rw.streak > 1 ? ` · 🔥 ${rw.streak} veckor i rad` : ''}`;
  const left = wk.goal - wk.n;
  return `${plural(left, 'pass', 'pass')} kvar till veckobonus (+${wk.bonus})${wk.nextStreak > 1 ? ` · 🔥 ${wk.nextStreak} veckor i rad` : ''}`;
}

function challengeHtml(c) {
  const pct = Math.min(100, (c.progress / c.target) * 100);
  return `
    <div class="challenge${c.doneAt != null ? ' done' : ''}">
      <span class="ch-icon">${c.icon}</span>
      <div class="grow">
        <div class="ch-title">${esc(c.title)}</div>
        <div class="ch-desc">${esc(c.desc)}${c.target > 1 ? ` · ${fmtInt(c.progress)}/${fmtInt(c.target)}` : ''}</div>
        <div class="progress-line"><div style="width:${pct}%"></div></div>
      </div>
      <span class="ch-pts">${c.doneAt != null ? '✓' : '+' + c.pts}</span>
    </div>`;
}

function eventListHtml(events) {
  return `<ul class="event-list">${events.map((e) => `
    <li>
      <span class="ev-icon">${e.icon}</span>
      <span class="ev-text"><b>${esc(e.text)}</b><small>${esc(cap(fmtDay(e.at)))}${e.sub ? ' · ' + esc(e.sub) : ''}</small></span>
      <span class="ev-pts">+${fmtInt(e.pts)}</span>
    </li>`).join('')}</ul>`;
}

function badgeTile(b) {
  const got = b.at != null;
  let sub;
  if (got) sub = `+${b.pts}`;
  else if (b.metric === 'volume') sub = `${fmtInt(b.value / 1000)} / ${fmtInt(b.goal / 1000)} ton`;
  else if (b.metric === 'maxWeight') sub = `${fmtNum(b.value)} / ${b.goal} kg`;
  else if (b.goal > 1) sub = `${fmtInt(b.value)} / ${fmtInt(b.goal)}`;
  else sub = '🔒';
  return `
    <button class="badge-tile${got ? '' : ' locked'}${freshBadges.has(b.id) ? ' fresh' : ''}" data-action="badge-info" data-id="${b.id}">
      <span class="b-icon">${b.icon}</span>
      <span class="b-name">${esc(b.name)}</span>
      <span class="b-sub">${esc(sub)}</span>
    </button>`;
}

function viewPoints(el) {
  const rw = computeRewards();
  markBadgesSeen(rw);
  const fresh = rw.badges.filter((b) => freshBadges.has(b.id));
  el.innerHTML = `
    <header class="page-head"><h1>Poäng</h1><div class="head-stat">⚡ ${fmtInt(rw.balance)}</div></header>
    ${pointsTabs('oversikt')}
    ${profileCard(rw)}
    <section class="card week-card">
      <div class="day-head"><b>Veckomål: ${rw.week.n} av ${plural(rw.week.goal, 'pass', 'pass')}</b><a href="#/mer">Ändra</a></div>
      <div class="week-pips">${Array.from({ length: rw.week.goal }, (_, i) => `<span class="pip${i < rw.week.n ? ' on' : ''}"></span>`).join('')}</div>
      <p class="muted small" style="margin:8px 0 0">${esc(weekGoalText(rw))}</p>
    </section>
    <h2 class="section-title">Veckans utmaningar</h2>
    <section class="card challenges">
      ${rw.challenges.map(challengeHtml).join('')}
      <p class="muted small" style="margin:10px 0 0">Nya utmaningar varje måndag.</p>
    </section>
    ${fresh.length ? `
      <h2 class="section-title">Nya medaljer 🎉</h2>
      <div class="badge-grid">${fresh.map(badgeTile).join('')}</div>` : ''}
    <h2 class="section-title">Senaste poängen</h2>
    ${rw.events.length
      ? `<section class="card">${eventListHtml(rw.events.slice(0, 20))}</section>`
      : '<div class="empty"><p>Inga poäng än. Kör ett pass eller logga mat så börjar det rulla in!</p></div>'}
    <details class="card how">
      <summary>Så får du poäng</summary>
      <ul>
        <li><b>${PTS.workout}</b> för varje pass + <b>${PTS.perSet}</b> per avbockat set</li>
        <li><b>${PTS.prWeight}</b> för ny tyngsta vikt i en övning, <b>${PTS.prReps}</b> för fler reps på din tyngsta vikt</li>
        <li><b>${PTS.week}</b> när du når veckomålet, +${PTS.streakStep} extra för varje vecka i rad (upp till +${PTS.streakMax})</li>
        <li><b>${PTS.protein}</b> för varje dag du når proteinmålet, <b>${PTS.kcal}</b> för kalorimålet</li>
        <li>Bonus för veckans utmaningar och för medaljer</li>
      </ul>
      <p class="muted small">Poängen räknas fram från din historik. Det du handlar för i butiken sänker inte din nivå – nivån bygger på allt du tjänat totalt.</p>
    </details>
    <a class="btn btn-primary btn-block btn-lg" href="#/poang/butik">Till butiken · ⚡ ${fmtInt(rw.balance)}</a>`;
}

function viewBadges(el) {
  const rw = computeRewards();
  markBadgesSeen(rw);
  const got = rw.badges.filter((b) => b.at != null).length;
  el.innerHTML = `
    <header class="page-head"><h1>Poäng</h1><div class="head-stat">${got} av ${rw.badges.length} medaljer</div></header>
    ${pointsTabs('medaljer')}
    <p class="muted small" style="margin:0 4px 12px">Varje medalj ger bonuspoäng. Tryck på en medalj för att se vad som krävs.</p>
    <div class="badge-grid">${rw.badges.map(badgeTile).join('')}</div>`;
}

function shopButton(kind, item, rw) {
  if (owns(kind, item.id)) {
    return equipped(kind).id === item.id
      ? '<span class="shop-state">✓ Används</span>'
      : `<button class="btn btn-secondary btn-sm" data-action="shop-equip" data-kind="${kind}" data-id="${item.id}">Använd</button>`;
  }
  if (item.minLevel && rw.level.level < item.minLevel) return `<span class="shop-state locked">🔒 Nivå ${item.minLevel}</span>`;
  return `<button class="btn ${rw.balance >= item.price ? 'btn-primary' : 'btn-outline'} btn-sm" data-action="shop-buy" data-kind="${kind}" data-id="${item.id}">⚡ ${fmtInt(item.price)}</button>`;
}

function viewShop(el) {
  const rw = computeRewards();
  el.innerHTML = `
    <header class="page-head"><h1>Poäng</h1><div class="head-stat">⚡ ${fmtInt(rw.balance)} att handla för</div></header>
    ${pointsTabs('butik')}
    <h2 class="section-title">Färgteman</h2>
    <div class="shop-grid">
      ${THEMES.map((t) => `
        <div class="shop-tile${equipped('theme').id === t.id ? ' active' : ''}">
          <span class="swatch" style="--c1:${t.colors[0]};--c2:${t.colors[1]}"></span>
          <span class="shop-name">${esc(t.name)}</span>
          ${shopButton('theme', t, rw)}
        </div>`).join('')}
    </div>
    <h2 class="section-title">Din symbol</h2>
    <p class="muted small" style="margin:-4px 4px 10px">Syns på startsidan och i poängprofilen.</p>
    <div class="shop-grid avatars">
      ${AVATARS.map((a) => `
        <div class="shop-tile${equipped('avatar').id === a.id ? ' active' : ''}">
          <span class="shop-emoji">${a.icon}</span>
          <span class="shop-name">${esc(a.name)}</span>
          ${shopButton('avatar', a, rw)}
        </div>`).join('')}
    </div>
    <h2 class="section-title">Firanden</h2>
    <p class="muted small" style="margin:-4px 4px 10px">Visas när du avslutar ett pass, slår personbästa eller går upp i nivå.</p>
    <div class="card list-card">
      ${FX.map((f) => `
        <div class="fx-row">
          <span class="grow"><b>${esc(f.name)}</b> ${f.chars ? f.chars.join('') : '🎊'}</span>
          <button class="btn btn-ghost btn-sm" data-action="fx-test" data-id="${f.id}">Testa</button>
          ${shopButton('fx', f, rw)}
        </div>`).join('')}
    </div>
    <p class="muted small" style="text-align:center;margin-top:14px">Det du köper sänker inte din nivå – nivån räknas på allt du tjänat totalt.</p>`;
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
  const counts = `${plural(finishedWorkouts().length, 'loggat pass', 'loggade pass')}, ${plural(state.templates.length, 'passmall', 'passmallar')}, ${plural(activeExercises().length, 'övning', 'övningar')}, ${plural(state.recipes.length, 'eget recept', 'egna recept')} och ${plural(new Set(state.foodlog.map((x) => x.date)).size, 'dag', 'dagar')} i matdagboken`;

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
      <h2>Träning</h2>
      <label class="field" style="margin-bottom:6px"><span>Vilotid mellan set</span>
        <select data-change="rest-setting">${restOpts}</select>
      </label>
      <p class="muted small">Vilotimern startar automatiskt när du bockar av ett set.</p>
      <label class="field" style="margin-bottom:6px"><span>Veckomål</span>
        <select data-change="weekly-goal">${[1, 2, 3, 4, 5, 6, 7].map((n) => `<option value="${n}"${s.weeklyGoal === n ? ' selected' : ''}>${plural(n, 'pass', 'pass')} per vecka</option>`).join('')}</select>
      </label>
      <p class="muted small">Når du veckomålet får du veckobonus, och extra för varje vecka i rad.</p>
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
    foodlog: state.foodlog,
    food: state.food,
    rewards: state.rewards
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
  const hasData = state.workouts.length || state.templates.length || state.exercises.length || state.recipes.length || state.foodlog.length;
  const parts = [
    plural(data.workouts.filter((w) => w.finishedAt).length, 'loggat pass', 'loggade pass'),
    plural(data.templates.length, 'passmall', 'passmallar'),
    plural(data.exercises.filter((e) => !e.archived).length, 'övning', 'övningar')
  ];
  if (data.recipes.length) parts.push(plural(data.recipes.length, 'eget recept', 'egna recept'));
  const foodDays = new Set(data.foodlog.map((x) => x.date)).size;
  if (foodDays) parts.push(plural(foodDays, 'dag', 'dagar') + ' i matdagboken');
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
  state.foodlog = data.foodlog;
  state.food = data.food;
  state.rewards = data.rewards;
  state.settings = data.settings;
  applyTheme();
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
      if (currentMode === 'active') {
        startRest(state.settings.restSeconds);
        checkLivePR(w, i, set);
      }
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
  'apply-progression': (el) => {
    const w = currentWorkout;
    const i = Number(el.dataset.ex);
    const entry = w && w.exercises[i];
    const wt = parseWeight(el.dataset.w);
    if (!entry || wt == null) return;
    const reps = parseReps(el.dataset.r);
    for (const s of entry.sets) {
      if (s.done) continue;
      s.weight = wt;
      if (reps) s.reps = reps;
    }
    saveNow('workouts', w);
    refreshCard(i);
    toast(`Ny vikt: ${fmtNum(wt)} kg 💪`);
  },
  'undo-progression': (el) => {
    const w = currentWorkout;
    const i = Number(el.dataset.ex);
    const entry = w && w.exercises[i];
    if (!entry) return;
    const prev = prevFor(w, entry);
    entry.sets.forEach((s, j) => {
      if (s.done) return;
      const p = prev ? (prev.sets[j] || prev.sets[prev.sets.length - 1]) : null;
      s.weight = p ? p.weight : null;
      s.reps = p ? p.reps : null;
    });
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
    opts.push({ label: '📈  Visa progress', value: 'progress' });
    opts.push({ label: `⚖️  Viktsteg: ${fmtNum(weightStep(entry.exerciseId, Math.max(0, ...entry.sets.map((s) => s.weight || 0))))} kg`, value: 'step' });
    opts.push({ label: '⇄  Byt till en annan övning', value: 'swap' });
    opts.push({ label: '✎  Byt namn på övningen', value: 'rename' });
    opts.push({ label: 'Ta bort övningen från passet', value: 'remove', danger: true });
    const v = await actionSheet(exName(entry.exerciseId), opts);
    if (!v || currentWorkout !== w) return;
    const hasDone = entry.sets.some((s) => s.done);
    const confirmDrop = () => (hasDone
      ? confirmSheet({ title: 'Byta övning?', text: 'Avbockade set för den här övningen i passet raderas.', ok: 'Byt övning', danger: true })
      : Promise.resolve(true));
    if (v === 'progress') {
      flushSaves();
      location.hash = `#/progress/${encodeURIComponent(entry.exerciseId)}${currentMode === 'active' ? '/pass' : ''}`;
      return;
    } else if (v === 'step') {
      if (await stepSheet(entry.exerciseId)) rerender();
      return;
    } else if (v === 'up' || v === 'down') {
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
    const res = withRewards(() => {
      // Glömt avsluta? Då räknas passet som slut strax efter sista setet.
      w.finishedAt = now - w.startedAt > 4 * 3600000 && lastDone > w.startedAt ? lastDone + 60000 : now;
      finalizeWorkout(w);
    });
    saveNow('workouts', w);
    stopRest();
    requestPersist();
    livePRs.clear();
    if (res.points) pendingReward = { gained: res.gained, before: res.before, after: res.after, title: 'Passet är sparat 💪' };
    else toast('Passet är sparat 💪');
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
      extra: `<button type="button" class="btn btn-secondary btn-block" data-sheet-value="muscles">💪 Muskelgrupper: ${esc(musclesOf(ex).map(muscleName).join(', ') || 'inga')}</button>
        <button type="button" class="btn btn-ghost-danger btn-block" data-sheet-value="delete">Ta bort övningen</button>`
    });
    if (r === 'delete') {
      await deleteExercise(ex);
      return;
    }
    if (r === 'muscles') {
      if (await musclesSheet(ex)) rerender();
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

  // Övningsguide
  'guide-add': async (el) => {
    const muscle = el.dataset.m;
    const g = GUIDE[muscle] && GUIDE[muscle].ex[Number(el.dataset.i)];
    if (!g) return;
    const tpls = sortedTemplates();
    if (!tpls.length) {
      toast('Skapa ett pass först under Pass', 'error');
      return;
    }
    const v = await actionSheet(`Lägg till ${g.name} i…`, tpls.map((t) => ({ label: t.name, value: t.id })));
    const t = v && state.templates.find((x) => x.id === v);
    if (!t) return;
    let ex = guideMatches(g)[0];
    if (!ex) {
      ex = createExercise(g.name);
      if (!musclesOf(ex).includes(muscle)) {
        ex.muscles = [...musclesOf(ex), muscle];
        putRec('exercises', ex);
      }
    }
    if (t.items.some((it) => it.exerciseId === ex.id || (it.alternates || []).includes(ex.id))) {
      toast(`${ex.name} finns redan i ${t.name}`);
      return;
    }
    t.items.push({ exerciseId: ex.id, sets: g.sets, reps: g.reps, alternates: [] });
    putRec('templates', t);
    markOnboarded();
    rerender();
    toast(`${ex.name} är tillagd i ${t.name} (${g.sets} × ${g.reps})`);
  },

  // Progress
  'vol-metric': (el) => {
    volMetric = el.dataset.v === 'kg' ? 'kg' : 'sets';
    rerender();
  },
  'prog-metric': (el) => {
    if (PROG_METRICS[el.dataset.v]) progMetric = el.dataset.v;
    rerender();
  },
  'prog-range': (el) => {
    if (PROG_RANGES.some((r) => r[0] === el.dataset.v)) progRange = el.dataset.v;
    rerender();
  },
  'set-step': async (el) => {
    if (await stepSheet(el.dataset.id)) rerender();
  },

  // Recept
  'open-recipe': (el) => {
    location.hash = `#/mat/recept/${encodeURIComponent(el.dataset.id)}`;
  },
  'eat': async (el) => {
    const r = recipeById(el.dataset.id);
    if (r) await eatRecipe(r, todayKey());
  },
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

  // Matdagbok
  'diary-add': async (el) => {
    const id = await pickRecipeToEat();
    const r = id && recipeById(id);
    if (r) await eatRecipe(r, el.dataset.date || todayKey());
  },
  'diary-custom': async (el) => {
    const v = await customFoodSheet();
    if (!v) return;
    const date = el.dataset.date || todayKey();
    const res = withRewards(() => addFoodEntry({ name: v.name, per: v.per, cost: v.cost, date }));
    rerender();
    if (res.points) announceGain(res);
    else toast('Tillagt i matdagboken ✓');
  },
  'diary-copy': (el) => {
    const from = foodlogFor(el.dataset.from);
    const date = el.dataset.date;
    if (!from.length || !date) return;
    const res = withRewards(() => {
      for (const x of from) {
        const entry = { ...x, id: uid(), date, at: date === todayKey() ? Date.now() : dateFromKey(date) + 12 * 3600000, per: { ...x.per } };
        state.foodlog.push(entry);
        putRec('foodlog', entry);
      }
    });
    rerender();
    if (res.points) announceGain(res);
    else toast(`${plural(from.length, 'rätt', 'rätter')} tillagda ✓`);
  },
  'diary-edit': async (el) => {
    const x = state.foodlog.find((f) => f.id === el.dataset.id);
    if (!x) return;
    const opts = [0.5, 1, 1.5, 2, 3]
      .filter((p) => p !== x.portions)
      .map((p) => ({ value: 'p:' + p, label: `Ändra till ${fmtPortions(p)}` }));
    if (x.recipeId && recipeById(x.recipeId)) opts.push({ value: 'open', label: 'Visa receptet' });
    opts.push({ value: 'remove', label: 'Ta bort', danger: true });
    const v = await actionSheet(`${x.name} (${fmtPortions(x.portions)})`, opts);
    if (!v) return;
    if (v === 'open') {
      location.hash = `#/mat/recept/${encodeURIComponent(x.recipeId)}`;
    } else if (v === 'remove') {
      state.foodlog = state.foodlog.filter((f) => f.id !== x.id);
      delRec('foodlog', x.id);
      rerender();
    } else if (v.startsWith('p:')) {
      const res = withRewards(() => { x.portions = Number(v.slice(2)); });
      putRec('foodlog', x);
      rerender();
      if (res.points) announceGain(res);
    }
  },
  'diary-remove': (el) => {
    const x = state.foodlog.find((f) => f.id === el.dataset.id);
    if (!x) return;
    state.foodlog = state.foodlog.filter((f) => f.id !== x.id);
    delRec('foodlog', x.id);
    rerender();
    toast(`${x.name} är borttagen`);
  },

  // Poäng och butik
  'badge-info': (el) => {
    const b = computeRewards().badges.find((x) => x.id === el.dataset.id);
    if (!b) return;
    const got = b.at != null;
    let progress = '';
    if (!got && b.goal > 1) {
      progress = b.metric === 'volume'
        ? `Du har lyft ${fmtInt(b.value / 1000)} av ${fmtInt(b.goal / 1000)} ton.`
        : b.metric === 'maxWeight' ? `Ditt tyngsta lyft: ${fmtNum(b.value)} kg.` : `Du är på ${fmtInt(b.value)} av ${fmtInt(b.goal)}.`;
    }
    openSheet(`
      <div class="badge-sheet${got ? '' : ' locked'}">
        <div class="b-icon">${b.icon}</div>
        <h2 class="sheet-title">${esc(b.name)}</h2>
        <p class="sheet-text">${esc(b.desc)}</p>
        <p class="b-status">${got ? `✓ Tagen ${esc(fmtDay(b.at))} · +${b.pts} poäng` : `${esc(progress)} Ger +${b.pts} poäng.`}</p>
      </div>
      <button class="btn btn-secondary btn-block btn-lg" data-sheet-close>Stäng</button>`);
  },
  'shop-buy': async (el) => {
    const kind = el.dataset.kind;
    const item = shopItem(kind, el.dataset.id);
    if (!item || owns(kind, item.id)) return;
    const rw = computeRewards();
    if (item.minLevel && rw.level.level < item.minLevel) {
      toast(`Låses upp på nivå ${item.minLevel}`);
      return;
    }
    if (rw.balance < item.price) {
      await confirmSheet({
        title: `${item.icon ? item.icon + ' ' : ''}${item.name}`,
        text: `Kostar ${fmtInt(item.price)} poäng. Du har ${fmtInt(rw.balance)} – det fattas ${fmtInt(item.price - rw.balance)}.\nKör ett pass eller slå ett personbästa så är du snart där!`,
        ok: 'Okej', cancel: 'Stäng'
      });
      return;
    }
    const ok = await confirmSheet({
      title: `Köpa ${item.icon ? item.icon + ' ' : ''}${item.name}?`,
      text: `Det kostar ${fmtInt(item.price)} poäng. Du har ${fmtInt(rw.balance)} poäng.`,
      ok: `Köp för ⚡ ${fmtInt(item.price)}`
    });
    if (!ok) return;
    state.rewards.purchases.push({ item: `${kind}:${item.id}`, cost: item.price, at: Date.now() });
    state.rewards.equipped[kind] = item.id;
    saveRewards();
    applyTheme();
    rerender();
    toast(`${item.name} är din! ✓`);
    celebrate({ small: kind !== 'fx' });
  },
  'shop-equip': (el) => {
    const kind = el.dataset.kind;
    const item = shopItem(kind, el.dataset.id);
    if (!item || !owns(kind, item.id)) return;
    state.rewards.equipped[kind] = item.id;
    saveRewards();
    applyTheme();
    rerender();
    toast(`${item.name} används nu ✓`);
  },
  'fx-test': (el) => {
    const fx = shopItem('fx', el.dataset.id);
    if (fx) celebrate({ fx });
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
      text: 'Alla pass, övningar, recept, matdagboken, poängen och all historik raderas från den här telefonen. Det går inte att ångra.\n\nTa en backup först om du vill kunna få tillbaka datan.',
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
    state.foodlog = [];
    state.food = emptyFood();
    state.rewards = emptyRewards();
    state.settings = { ...DEFAULT_SETTINGS, avoid: [...DEFAULT_SETTINGS.avoid] };
    applyTheme();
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
      carbs: field('carbs'), fat: field('fat'), cost: field('cost') };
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
      cost: parseNum(f.cost.value) != null ? Math.max(0, Math.round(parseNum(f.cost.value) * 10) / 10) : null,
      createdAt: existing ? existing.createdAt : Date.now()
    };
    const res = withRewards(() => {
      if (existing) Object.assign(existing, recipe);
      else state.recipes.push(recipe);
    });
    putRec('recipes', existing || recipe);
    const avoided = avoidedIn(recipe);
    if (avoided.length) toast(`Sparat – obs, innehåller ${avoided.join(', ')}`, 'error');
    else if (res.points) setTimeout(() => announceGain(res), 50);
    else toast('Receptet är sparat ✓');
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
  'recipe-sort': (el) => {
    state.settings.recipeSort = RECIPE_SORTS.some(([k]) => k === el.value) ? el.value : 'standard';
    saveSettings();
    const list = $('#recipe-list');
    if (list) list.innerHTML = recipeListHtml();
  },
  'weekly-goal': (el) => {
    state.settings.weeklyGoal = clampInt(Number(el.value), 1, 7, 3);
    saveSettings();
    toast(`Veckomål: ${plural(state.settings.weeklyGoal, 'pass', 'pass')} per vecka`);
  },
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

  applyTheme();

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

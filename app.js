"use strict";
/* Liegestütz-Liga – Liegestütze, Kniebeugen, Klimmzüge. Daten in Supabase (Tabellen liga_...). */

// ---------- Regeln ----------
const EXERCISES = {
  push:  { name: "Liegestütze", goals: [50, 100, 200], optional: false, steps: [-5, 5, 10, 25, 50] },
  squat: { name: "Kniebeugen",  goals: [20, 50, 100],  optional: true,  steps: [-5, 5, 10, 20, 25] },
  pull:  { name: "Klimmzüge",   goals: [5, 10, 20],    optional: true,  steps: [-1, 1, 2, 5, 10] },
};
const EX_KEYS = Object.keys(EXERCISES);
const LEVELS = ["Einsteiger", "Fortgeschritten", "Profi"];
const DAYS_PER_WEEK = 5;            // an 5 von 7 Tagen das Ziel schaffen (je Übung)
const lvlOf = (ex, goal) => Math.max(0, EXERCISES[ex].goals.indexOf(goal));

// ---------- Datum ----------
const pad = n => String(n).padStart(2, "0");
const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = k => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const mondayOf = d => addDays(new Date(d.getFullYear(), d.getMonth(), d.getDate()), -((d.getDay() + 6) % 7));
const todayKey = () => key(new Date());
const fmtLong = k => fromKey(k).toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" });
const fmtNum = n => n.toLocaleString("de-DE");
const $ = id => document.getElementById(id);

// ---------- Datenteil (Supabase) ----------
// Person: { id, nick, goals: {push: 100, squat: 50 | null, pull: null}, days: {push: {"2026-12-23": {n, g}}, ...} }
const CACHE_KEY = "liga-cache-v1";
const cfg = window.APP_CONFIG || {};
const sb = window.supabase && cfg.SUPABASE_URL ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } }) : null;
const emptyDays = () => ({ push: {}, squat: {}, pull: {} });
const store = {
  data: { meId: null, people: [] },
  uid: null, isAdmin: false, online: false,
  dirty: new Set(), saving: false, saveTimer: null,

  load() {   // schneller Start aus dem Zwischenspeicher, echte Daten kommen per init()
    try { const c = JSON.parse(localStorage.getItem(CACHE_KEY)); if (c && Array.isArray(c.people)) this.data = c; } catch {}
    return this.data;
  },
  cache() { try { localStorage.setItem(CACHE_KEY, JSON.stringify(this.data)); } catch {} },
  me() { return this.data.people.find(p => p.id === this.data.meId) || null; },

  async init() {
    if (!sb) throw new Error("Supabase nicht geladen");
    const { data } = await sb.auth.getSession();
    this.uid = data.session?.user?.id || null;
    if (this.uid) {
      const [mp, ad] = await Promise.all([sb.rpc("liga_my_participant"), sb.rpc("liga_is_admin")]);
      this.data.meId = mp.data || null;
      this.isAdmin = ad.data === true;
    } else this.data.meId = null;
    await this.fetchAll();
    sb.channel("liga")
      .on("postgres_changes", { event: "*", schema: "public", table: "liga_entries" }, ev => this.onEntry(ev))
      .on("postgres_changes", { event: "*", schema: "public", table: "liga_participants" }, () => this.scheduleFetch())
      .subscribe();
  },

  async fetchAll() {
    const ps = await sb.from("liga_participants").select("id,nick,goal_push,goal_squat,goal_pull");
    if (ps.error) throw ps.error;
    const rows = [];
    for (let from = 0; ; from += 1000) {           // Supabase liefert höchstens 1000 Zeilen pro Abfrage
      const r = await sb.from("liga_entries").select("participant_id,exercise,day,count,goal")
        .order("participant_id").order("exercise").order("day").range(from, from + 999);
      if (r.error) throw r.error;
      rows.push(...r.data);
      if (r.data.length < 1000) break;
    }
    const byId = new Map(ps.data.map(p => [p.id, { id: p.id, nick: p.nick, goals: { push: p.goal_push, squat: p.goal_squat, pull: p.goal_pull }, days: emptyDays() }]));
    for (const e of rows) { const p = byId.get(e.participant_id); if (p) p.days[e.exercise][e.day] = { n: e.count, g: e.goal }; }
    // eigene, noch nicht gespeicherte Änderungen behalten
    const oldMe = this.me(), newMe = byId.get(this.data.meId);
    if (oldMe && newMe) for (const d of this.dirty) { const [ex, day] = d.split("|"); if (oldMe.days[ex][day]) newMe.days[ex][day] = oldMe.days[ex][day]; }
    if (this.data.meId && !newMe) this.data.meId = null;          // von einem Admin entfernt
    this.data.people = [...byId.values()];
    this.online = true; this.cache(); onDataChanged();
  },
  scheduleFetch() { clearTimeout(this.fetchTimer); this.fetchTimer = setTimeout(() => this.fetchAll().catch(() => {}), 600); },

  onEntry(ev) {   // Live-Änderung einer einzelnen Zeile einarbeiten
    const row = ev.eventType === "DELETE" ? ev.old : ev.new;
    const p = this.data.people.find(x => x.id === row.participant_id);
    if (!p || !row.exercise || !row.day) return this.scheduleFetch();
    if (p.id === this.data.meId && this.dirty.has(row.exercise + "|" + row.day)) return;
    if (ev.eventType === "DELETE") delete p.days[row.exercise][row.day];
    else p.days[row.exercise][row.day] = { n: row.count, g: row.goal };
    this.cache(); onDataChanged();
  },

  async join(nick, goals) {
    if (!this.uid) {
      const { data, error } = await sb.auth.signInAnonymously();
      if (error) throw error;
      this.uid = data.user.id;
    }
    const { data, error } = await sb.rpc("liga_join", { p_nick: nick, p_push: goals.push, p_squat: goals.squat, p_pull: goals.pull });
    if (error) throw error;
    this.data.meId = data.id; this.dirty.clear();
    const ad = await sb.rpc("liga_is_admin"); this.isAdmin = ad.data === true;
    await this.fetchAll();
    return data.existing;
  },

  setCount(ex, day, n) {
    const me = this.me(); if (!me) return;
    const prev = me.days[ex][day];
    me.days[ex][day] = { n, g: prev?.g ?? me.goals[ex] };   // Ziel des Tages bleibt, wie es damals war
    this.dirty.add(ex + "|" + day); this.cache();
    clearTimeout(this.saveTimer); this.saveTimer = setTimeout(() => this.flush(), 700);
  },
  async flush() {
    const me = this.me(); if (!me || !this.dirty.size) return;
    if (this.saving) { this.saveTimer = setTimeout(() => this.flush(), 400); return; }
    this.saving = true;
    const keys = [...this.dirty]; this.dirty.clear();
    const rows = keys.map(k => { const [ex, day] = k.split("|"); const e = me.days[ex][day]; return { participant_id: me.id, exercise: ex, day, count: e.n, goal: e.g }; });
    const { error } = await sb.from("liga_entries").upsert(rows, { onConflict: "participant_id,exercise,day" });
    this.saving = false;
    if (error) {
      keys.forEach(k => this.dirty.add(k));
      toast("Speichern fehlgeschlagen, neuer Versuch …");
      this.saveTimer = setTimeout(() => this.flush(), 3000 + Math.random() * 2000);
    }
  },
  async setGoal(ex, goal) {
    const me = this.me(); if (!me) return;
    const { error } = await sb.from("liga_participants").update({ ["goal_" + ex]: goal }).eq("id", me.id);
    if (error) { toast("Ziel konnte nicht gespeichert werden"); return false; }
    me.goals[ex] = goal;
    const t = todayKey(), e = me.days[ex][t];
    if (goal && e) { e.g = goal; this.dirty.add(ex + "|" + t); this.flush(); }
    this.cache(); return true;
  },
  async setNick(nick) {
    const me = this.me(); if (!me) return false;
    const { error } = await sb.from("liga_participants").update({ nick }).eq("id", me.id);
    if (error) { toast(error.code === "23505" ? "Diesen Namen gibt es schon" : "Name konnte nicht gespeichert werden"); return false; }
    me.nick = nick; this.cache(); return true;
  },
  async remove(id) {
    const { error, count } = await sb.from("liga_participants").delete({ count: "exact" }).eq("id", id);
    if (error || !count) return false;
    this.data.people = this.data.people.filter(p => p.id !== id); this.cache(); return true;
  },
};

// ---------- Auswertung (je Übung) ----------
const met = e => !!e && e.n >= e.g;
function weekMet(p, ex, monday) {
  let c = 0; for (let i = 0; i < 7; i++) if (met(p.days[ex]?.[key(addDays(monday, i))])) c++;
  return c;
}
function weekStreak(p, ex) {
  let mon = mondayOf(new Date()), streak = 0;
  if (weekMet(p, ex, mon) < DAYS_PER_WEEK) mon = addDays(mon, -7);   // laufende Woche zählt erst, wenn geschafft
  while (weekMet(p, ex, mon) >= DAYS_PER_WEEK) { streak++; mon = addDays(mon, -7); }
  return streak;
}
function periodTotal(p, ex, period) {
  const t = todayKey(), y = t.slice(0, 4), m = t.slice(0, 7);
  let sum = 0;
  for (const [k, e] of Object.entries(p.days[ex] || {})) {
    if (k > t) continue;
    if (period === "day" ? k === t : period === "month" ? k.startsWith(m) : period === "year" ? k.startsWith(y) : true) sum += e.n;
  }
  return sum;
}
const PERIOD_LABEL = { day: "heute", month: "diesen Monat", year: "dieses Jahr", all: "insgesamt" };

// ---------- Zustand der Oberfläche ----------
let data = store.load();
let selected = todayKey();
let activeEx = "push";                       // Übung, die ich gerade eintrage
let boardEx = "push", period = "month", lvlFilter = "all";
let calMonth = new Date(); calMonth.setDate(1);
const joinGoals = { push: 100, squat: null, pull: null };
const undoStack = [];

const myExercises = me => EX_KEYS.filter(ex => me?.goals[ex]);
function toast(msg) {
  const el = $("toast"); el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 2200);
}

// Zielauswahl (für Beitreten und Einstellungen)
function renderGoalPicker(container, goals, onPick) {
  container.textContent = "";
  for (const ex of EX_KEYS) {
    const X = EXERCISES[ex];
    const box = document.createElement("div");
    const h = document.createElement("h3"); h.textContent = X.name + " ";
    const em = document.createElement("em"); em.textContent = X.optional ? "(optional)" : "(Pflicht)"; h.appendChild(em);
    const seg = document.createElement("div"); seg.className = "seg"; seg.setAttribute("role", "radiogroup"); seg.setAttribute("aria-label", `Tagesziel ${X.name}`);
    const opts = X.optional ? [null, ...X.goals] : X.goals;
    for (const g of opts) {
      const b = document.createElement("button"); b.type = "button"; b.setAttribute("role", "radio");
      b.dataset.lvl = g === null ? "off" : lvlOf(ex, g);
      b.setAttribute("aria-checked", String(goals[ex] === g));
      const bb = document.createElement("b"); bb.textContent = g === null ? "Aus" : g;
      const sp = document.createElement("span"); sp.textContent = g === null ? "nicht dabei" : LEVELS[lvlOf(ex, g)];
      b.append(bb, sp);
      b.onclick = () => onPick(ex, g);
      seg.appendChild(b);
    }
    box.append(h, seg); container.appendChild(box);
  }
}

// ---------- Darstellung ----------
function render() {
  const me = store.me(), t = todayKey();
  const mine = me ? myExercises(me) : ["push"];
  if (!mine.includes(activeEx)) activeEx = mine[0];
  const goals = me ? me.goals : joinGoals;
  const goal = goals[activeEx] ?? EXERCISES[activeEx].goals[1];
  document.body.dataset.lvl = lvlOf(activeEx, goal);
  $("joinCard").hidden = !!me;
  $("settings").hidden = !me;
  if (!me) renderGoalPicker($("joinGoals"), joinGoals, (ex, g) => { joinGoals[ex] = g; render(); });
  else renderGoalPicker($("setGoals"), me.goals, async (ex, g) => {
    if (me.goals[ex] === g) return;
    if (!(await store.setGoal(ex, g))) return;
    if (g) { activeEx = ex; toast(`${EXERCISES[ex].name}: Ziel ab heute ${g}`); }
    else toast(`${EXERCISES[ex].name} entfernt`);
    render();
  });

  // Übungs-Umschalter mit Tagesstand
  const tabs = $("exTabs"); tabs.textContent = ""; tabs.hidden = !me || mine.length < 2;
  for (const ex of mine) {
    const e = me?.days[ex][selected], g = e?.g ?? goals[ex];
    const b = document.createElement("button"); b.type = "button"; b.setAttribute("role", "tab");
    b.dataset.lvl = lvlOf(ex, g); b.setAttribute("aria-selected", String(ex === activeEx));
    if (met(e)) b.classList.add("met");
    const sp = document.createElement("span"); sp.textContent = EXERCISES[ex].name;
    const bb = document.createElement("b"); bb.textContent = `${e?.n ?? 0} / ${g}`;
    b.append(sp, bb); b.onclick = () => { activeEx = ex; render(); };
    tabs.appendChild(b);
  }

  // Tagesring
  const e = me?.days[activeEx][selected];
  const g = e?.g ?? goal, n = e?.n ?? 0;
  $("doneN").textContent = n;
  $("goalN").textContent = `von ${g}`;
  const C = 2 * Math.PI * 52;
  $("bar").style.strokeDashoffset = C * (1 - Math.min(1, n / g));
  $("bar").style.opacity = n > 0 ? 1 : 0;
  $("ring").classList.toggle("done", n >= g);
  $("dayLabel").textContent = (selected === t ? "Heute · " : "Nachtragen · ") + EXERCISES[activeEx].name;
  $("dayDate").textContent = fmtLong(selected);
  const st = $("dayStatus");
  if (!me) { st.textContent = "Tritt bei, um loszulegen"; st.className = "status"; }
  else if (n >= g) { st.textContent = n > g ? `Geschafft, ${n - g} extra` : "Tagesziel geschafft"; st.className = "status ok"; }
  else if (n === 0 && selected === t) { st.textContent = "Trainingstag oder Ruhetag?"; st.className = "status"; }
  else { st.textContent = `Noch ${g - n} bis zum Ziel`; st.className = "status"; }

  // Wochenleiste
  const mon = mondayOf(fromKey(selected));
  const strip = $("weekStrip"); strip.textContent = "";
  ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].forEach((w, i) => {
    const k = key(addDays(mon, i)), de = me?.days[activeEx][k];
    const s = document.createElement("span");
    if (met(de)) s.className = "done"; else if (de?.n > 0) s.className = "part";
    if (k === t) s.classList.add("today");
    s.append(document.createElement("i"), w);
    strip.appendChild(s);
  });
  const wm = me ? weekMet(me, activeEx, mon) : 0;
  $("weekNote").textContent = wm >= DAYS_PER_WEEK ? "Woche geschafft 🎉" : `${wm} von ${DAYS_PER_WEEK} Tagen in dieser Woche`;

  // Knöpfe passend zur Übung
  const quick = $("quick"); quick.textContent = "";
  for (const s of EXERCISES[activeEx].steps) {
    const b = document.createElement("button"); b.type = "button"; b.className = "add" + (s < 0 ? " minus" : "");
    b.textContent = s < 0 ? `−${-s}` : `+${s}`;
    if (s < 0) b.setAttribute("aria-label", `${-s} abziehen`);
    b.disabled = !me; b.onclick = () => add(s);
    quick.appendChild(b);
  }
  document.querySelector("#customForm button[type=submit]").disabled = !me;

  // Kennzahlen (aktive Übung)
  $("sWeek").textContent = `${me ? weekMet(me, activeEx, mondayOf(new Date())) : 0}/${DAYS_PER_WEEK}`;
  $("sStreak").textContent = me ? weekStreak(me, activeEx) : 0;
  $("sYear").textContent = fmtNum(me ? periodTotal(me, activeEx, "year") : 0);

  renderBoard();
  renderCal();
}

function renderBoard() {
  const X = EXERCISES[boardEx];
  // Übungs-Reiter
  const exTabs = $("boardEx"); exTabs.textContent = "";
  for (const ex of EX_KEYS) {
    const b = document.createElement("button"); b.setAttribute("role", "tab");
    b.textContent = EXERCISES[ex].name; b.setAttribute("aria-selected", String(ex === boardEx));
    b.onclick = () => { boardEx = ex; lvlFilter = "all"; renderBoard(); };
    exTabs.appendChild(b);
  }
  document.querySelectorAll("#periodTabs [data-period]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.period === period)));
  // Filter nach Ziel dieser Übung
  const chips = $("tierChips"); chips.textContent = "";
  [["all", "Alle"], ...X.goals.map((g, i) => [String(i), `${g}er`])].forEach(([v, label]) => {
    const b = document.createElement("button"); b.type = "button";
    if (v !== "all") { b.className = "l" + v; b.appendChild(document.createElement("i")); }
    b.append(label); b.setAttribute("aria-pressed", String(v === lvlFilter));
    b.onclick = () => { lvlFilter = v; renderBoard(); };
    chips.appendChild(b);
  });

  const t = todayKey(), thisMon = mondayOf(new Date());
  const list = data.people
    .filter(p => p.goals[boardEx] && (lvlFilter === "all" || String(lvlOf(boardEx, p.goals[boardEx])) === lvlFilter))
    .map(p => ({ p, total: periodTotal(p, boardEx, period), week: weekMet(p, boardEx, thisMon), streak: weekStreak(p, boardEx) }))
    .sort((a, b) => b.total - a.total || b.streak - a.streak || a.p.nick.localeCompare(b.p.nick));
  $("boardNote").textContent = `${list.length} ${list.length === 1 ? "Person" : "Personen"}`;
  const board = $("board"); board.textContent = "";
  if (!list.length) {
    const p = document.createElement("p"); p.className = "note";
    p.textContent = !store.online && !data.people.length ? "Die Rangliste lädt …" : lvlFilter === "all" ? `Noch niemand macht ${X.name}.` : "In dieser Stufe ist noch niemand.";
    board.appendChild(p); return;
  }
  list.forEach(({ p, total, week, streak }, i) => {
    const goal = p.goals[boardEx];
    const row = document.createElement("div");
    row.className = "p" + (p.id === data.meId ? " me" : "") + (i === 0 ? " top1" : "");
    row.dataset.lvl = lvlOf(boardEx, goal);
    const rk = document.createElement("span"); rk.className = "rk"; rk.textContent = i + 1;
    const av = document.createElement("span"); av.className = "av"; av.title = `Tagesziel ${goal} ${X.name}`; av.textContent = goal;
    const mid = document.createElement("div"); mid.style.minWidth = "0";
    const nm = document.createElement("div"); nm.className = "nm"; nm.textContent = p.nick + (p.id === data.meId ? " (du)" : "");
    const meta = document.createElement("div"); meta.className = "meta";
    meta.textContent = `Woche ${week}/${DAYS_PER_WEEK} · ${streak} ${streak === 1 ? "Woche" : "Wochen"} Serie`;
    mid.append(nm, meta);
    if (period === "day") {
      const mini = document.createElement("div"); mini.className = "mini";
      const f = document.createElement("div"); f.style.width = Math.min(100, (p.days[boardEx][t]?.n ?? 0) / goal * 100) + "%";
      mini.appendChild(f); mid.appendChild(mini);
    }
    const tot = document.createElement("span"); tot.className = "tot"; tot.textContent = fmtNum(total);
    const sm = document.createElement("small"); sm.textContent = PERIOD_LABEL[period]; tot.appendChild(sm);
    row.append(rk, av, mid, tot);
    if (store.isAdmin && p.id !== data.meId) {
      const del = document.createElement("button"); del.type = "button";
      del.className = "del" + (armedDelete === p.id ? " armed" : "");
      del.textContent = armedDelete === p.id ? "Löschen?" : "✕";
      del.setAttribute("aria-label", `${p.nick} löschen`);
      del.onclick = () => removePerson(p);
      row.appendChild(del); row.classList.add("admin");
    }
    board.appendChild(row);
  });
}

function renderCal() {
  const me = store.me(), t = todayKey();
  $("calTitle").textContent = calMonth.toLocaleDateString("de-DE", { month: "long", year: "numeric" });
  const now = new Date();
  $("calNext").disabled = calMonth.getFullYear() === now.getFullYear() && calMonth.getMonth() === now.getMonth();
  const cal = $("cal"); cal.textContent = "";
  ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].forEach(w => { const e = document.createElement("div"); e.className = "wd"; e.textContent = w; cal.appendChild(e); });
  const first = new Date(calMonth), offset = (first.getDay() + 6) % 7;
  for (let i = 0; i < offset; i++) { const e = document.createElement("div"); e.className = "d empty"; cal.appendChild(e); }
  const len = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const curGoal = (me ? me.goals : joinGoals)[activeEx] ?? EXERCISES[activeEx].goals[1];
  for (let day = 1; day <= len; day++) {
    const d = new Date(first.getFullYear(), first.getMonth(), day), k = key(d), e = me?.days[activeEx][k];
    const b = document.createElement("button"); b.type = "button"; b.className = "d";
    b.dataset.lvl = lvlOf(activeEx, e?.g ?? curGoal);
    if (k > t) { b.classList.add("future"); b.disabled = true; }
    else if (met(e)) b.classList.add("done");
    else if (e?.n > 0) b.classList.add("part");
    if (k === selected) b.classList.add("sel");
    const sn = document.createElement("span"); sn.className = "n"; sn.textContent = day;
    const sg = document.createElement("span"); sg.className = "g"; sg.textContent = e?.n ? e.n : "";
    b.append(sn, sg);
    b.setAttribute("aria-label", `${fmtLong(k)}: ${e?.n ?? 0} ${EXERCISES[activeEx].name}`);
    b.onclick = () => { if (!me) return; selected = k; render(); window.scrollTo({ top: 0, behavior: "smooth" }); };
    cal.appendChild(b);
  }
}

// ---------- Eintragen ----------
function add(n) {
  const me = store.me(); if (!me) return;
  const ex = activeEx, mon = mondayOf(fromKey(selected));
  const prev = me.days[ex][selected]?.n ?? 0;
  const next = Math.max(0, Math.min(3000, prev + n));
  if (next === prev) { toast(n < 0 ? "Schon bei 0" : "Maximum erreicht"); return; }
  undoStack.push({ ex, k: selected, prev });
  const g = me.days[ex][selected]?.g ?? me.goals[ex];
  const weekBefore = weekMet(me, ex, mon);
  store.setCount(ex, selected, next);
  const name = EXERCISES[ex].name;
  if (weekBefore < DAYS_PER_WEEK && weekMet(me, ex, mon) >= DAYS_PER_WEEK) toast(`${name}: Woche geschafft! 🎉`);
  else if (prev < g && next >= g) toast(`${name}: Tagesziel geschafft!`);
  else toast(n < 0 ? `${prev - next} abgezogen` : `+${n} ${name}`);
  render();
}
function undo() {
  const h = undoStack.pop();
  if (!h) { toast("Nichts rückgängig zu machen"); return; }
  selected = h.k; activeEx = h.ex; store.setCount(h.ex, h.k, h.prev); toast("Rückgängig gemacht"); render();
}

// ---------- Ereignisse ----------
function onDataChanged() { render(); }
$("customForm").addEventListener("submit", e => {
  e.preventDefault(); const v = parseInt($("customN").value, 10);
  if (v > 0) { add(v); $("customN").value = ""; }
});
$("undo").onclick = undo; $("undoW").onclick = undo;

let joining = false;
$("joinForm").addEventListener("submit", async e => {
  e.preventDefault();
  const nick = $("nick").value.trim().slice(0, 24); if (!nick || joining) return;
  joining = true; const btn = $("joinForm").querySelector("button[type=submit]"); btn.disabled = true;
  try {
    const existing = await store.join(nick, joinGoals);
    const me = store.me(); $("nick2").value = me?.nick ?? nick;
    selected = todayKey(); activeEx = "push"; undoStack.length = 0;
    toast(existing ? `Willkommen zurück, ${me?.nick ?? nick}!` : `Willkommen, ${nick}!`);
  } catch (err) { toast("Beitreten fehlgeschlagen" + (err?.message ? ": " + err.message : "")); }
  finally { joining = false; btn.disabled = false; render(); }
});
$("nickForm").addEventListener("submit", async e => {
  e.preventDefault();
  const nick = $("nick2").value.trim().slice(0, 24); if (!nick || nick === store.me()?.nick) return;
  if (await store.setNick(nick)) { toast("Name gespeichert"); render(); }
});
$("periodTabs").addEventListener("click", e => { const b = e.target.closest("[data-period]"); if (b) { period = b.dataset.period; renderBoard(); } });
$("calPrev").onclick = () => { calMonth.setMonth(calMonth.getMonth() - 1); renderCal(); };
$("calNext").onclick = () => { calMonth.setMonth(calMonth.getMonth() + 1); renderCal(); };

// Verwaltung: Admins können Teilnehmer löschen (zweimal tippen)
let armedDelete = null;
async function removePerson(p) {
  if (armedDelete !== p.id) {
    armedDelete = p.id; renderBoard();
    clearTimeout(removePerson.t); removePerson.t = setTimeout(() => { armedDelete = null; renderBoard(); }, 4000);
    return;
  }
  armedDelete = null; clearTimeout(removePerson.t);
  if (await store.remove(p.id)) toast(`${p.nick} gelöscht`); else toast("Löschen fehlgeschlagen");
  render();
}

if (new URLSearchParams(location.search).get("view") === "widget") document.body.classList.add("widget");
setInterval(() => { const t = todayKey(); if (t !== render.lastToday) { render.lastToday = t; selected = t; render(); } }, 60000);
render.lastToday = selected;
$("nick2").value = store.me()?.nick ?? "";
render();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

function showOffline(msg) { $("setupCard").hidden = false; $("setupText").textContent = msg; }
if (!sb) showOffline(cfg.SUPABASE_URL ? "Die Datenbank-Bibliothek konnte nicht geladen werden. Prüfe deine Internetverbindung." : "In config.js fehlen die Supabase-Zugangsdaten.");
else store.init().then(() => { $("setupCard").hidden = true; $("nick2").value = store.me()?.nick ?? ""; render(); })
  .catch(() => showOffline(store.data.people.length ? "Die Datenbank ist gerade nicht erreichbar. Du siehst den letzten gespeicherten Stand." : "Die Datenbank ist gerade nicht erreichbar."));
document.addEventListener("visibilitychange", () => { if (!document.hidden && store.online) { store.flush(); store.scheduleFetch(); } });
setInterval(() => { if (!document.hidden && store.online) store.fetchAll().catch(() => {}); }, 5 * 60000);

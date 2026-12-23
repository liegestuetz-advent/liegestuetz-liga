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
const lvlNear = (ex, g) => { const G = EXERCISES[ex].goals; return g <= G[0] ? 0 : g <= G[1] ? 1 : 2; };
const POINTS10 = { push: 10, squat: 3, pull: 30 };   // Punkte ×10: Liegestütz 1, Kniebeuge 0,3, Klimmzug 3

// ---------- Datum ----------
const pad = n => String(n).padStart(2, "0");
const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = k => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const mondayOf = d => addDays(new Date(d.getFullYear(), d.getMonth(), d.getDate()), -((d.getDay() + 6) % 7));
const todayKey = () => key(new Date());
const fmtLong = k => fromKey(k).toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" });
const fmtShort = k => fromKey(k).toLocaleDateString("de-DE", { day: "numeric", month: "numeric" });
const daysBetween = (a, b) => Math.round((fromKey(b) - fromKey(a)) / 864e5);
const fmtNum = n => n.toLocaleString("de-DE");
const $ = id => document.getElementById(id);
function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// ---------- Datenteil (Supabase) ----------
// Person: { id, nick, goals: {push: 100, squat: 50 | null, pull: null}, days: {push: {"2026-12-23": {n, g}}, ...} }
const CACHE_KEY = "liga-cache-v1";
const cfg = window.APP_CONFIG || {};
const sb = window.supabase && cfg.SUPABASE_URL ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } }) : null;
const emptyDays = () => ({ push: {}, squat: {}, pull: {} });
const store = {
  data: { meId: null, people: [], events: [], members: [] },
  uid: null, isAdmin: false, online: false,
  dirty: new Set(), saving: false, saveTimer: null,

  load() {   // schneller Start aus dem Zwischenspeicher, echte Daten kommen per init()
    try { const c = JSON.parse(localStorage.getItem(CACHE_KEY)); if (c && Array.isArray(c.people)) this.data = { events: [], members: [], ...c }; } catch {}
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
      .on("postgres_changes", { event: "*", schema: "public", table: "liga_events" }, () => this.scheduleFetch())
      .on("postgres_changes", { event: "*", schema: "public", table: "liga_event_members" }, () => this.scheduleFetch())
      .subscribe();
  },

  async fetchAll() {
    const [ps, evs, mem] = await Promise.all([
      sb.from("liga_participants").select("id,nick,goal_push,goal_squat,goal_pull"),
      sb.from("liga_events").select("id,title,description,exercise,kind,start_day,end_day,phases,target").order("start_day"),
      sb.from("liga_event_members").select("event_id,participant_id"),
    ]);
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
    if (!evs.error) this.data.events = evs.data;
    if (!mem.error) this.data.members = mem.data;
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
  async joinEvent(id) {
    const me = this.me(); if (!me) return false;
    const { error } = await sb.from("liga_event_members").insert({ event_id: id, participant_id: me.id });
    if (error && error.code !== "23505") return false;
    if (!this.data.members.some(m => m.event_id === id && m.participant_id === me.id)) this.data.members.push({ event_id: id, participant_id: me.id });
    this.cache(); return true;
  },
  async leaveEvent(id) {
    const me = this.me(); if (!me) return false;
    const { error } = await sb.from("liga_event_members").delete().eq("event_id", id).eq("participant_id", me.id);
    if (error) return false;
    this.data.members = this.data.members.filter(m => !(m.event_id === id && m.participant_id === me.id));
    this.cache(); return true;
  },
  async createEvent(row) {
    const { data, error } = await sb.from("liga_events").insert(row).select().single();
    if (error) throw error;
    this.data.events.push(data); this.cache(); return data;
  },
  async deleteEvent(id) {
    const { error, count } = await sb.from("liga_events").delete({ count: "exact" }).eq("id", id);
    if (error || !count) return false;
    this.data.events = this.data.events.filter(e => e.id !== id);
    this.data.members = this.data.members.filter(m => m.event_id !== id);
    this.cache(); return true;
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
  const t = todayKey(), y = t.slice(0, 4), m = t.slice(0, 7), wk = key(mondayOf(new Date()));
  let sum = 0;
  for (const [k, e] of Object.entries(p.days[ex] || {})) {
    if (k > t) continue;
    if (period === "day" ? k === t : period === "week" ? k >= wk : period === "month" ? k.startsWith(m) : period === "year" ? k.startsWith(y) : true) sum += e.n;
  }
  return sum;
}
const PERIOD_LABEL = { day: "heute", week: "diese Woche", month: "diesen Monat", year: "dieses Jahr", all: "insgesamt" };
const periodPoints10 = (p, period) => EX_KEYS.reduce((sum, ex) => sum + periodTotal(p, ex, period) * POINTS10[ex], 0);

// ---------- MFP der Woche (Most Fit Person) ----------
// Punkte je Woche (Mo–So). Eine Woche ist entschieden, sobald sie vorbei ist; bei Gleichstand gibt es mehrere MFPs.
let mvp = { boards: new Map(), titles: new Map(), thisMon: "", lastMon: "" };
const fmtPts = p10 => fmtNum(Math.round(p10 / 10));
function computeMvp() {
  const weeks = new Map(), monOf = new Map();
  for (const p of data.people) for (const ex of EX_KEYS) for (const [k, e] of Object.entries(p.days[ex] || {})) {
    if (!e.n) continue;
    let mk = monOf.get(k);
    if (!mk) { mk = key(mondayOf(fromKey(k))); monOf.set(k, mk); }
    let w = weeks.get(mk);
    if (!w) weeks.set(mk, w = new Map());
    w.set(p, (w.get(p) || 0) + e.n * POINTS10[ex]);
  }
  const thisMon = key(mondayOf(new Date())), boards = new Map(), titles = new Map();
  for (const [mk, w] of weeks) {
    const list = [...w].map(([p, pts10]) => ({ p, pts10 })).sort((a, b) => b.pts10 - a.pts10 || a.p.nick.localeCompare(b.p.nick));
    boards.set(mk, list);
    if (mk < thisMon && list.length) for (const x of list) if (x.pts10 === list[0].pts10) titles.set(x.p.id, (titles.get(x.p.id) || 0) + 1);
  }
  mvp = { boards, titles, thisMon, lastMon: key(addDays(fromKey(thisMon), -7)) };
}
function soleLeader() {
  const c = mvp.boards.get(mvp.thisMon) || [];
  return c[0] && (!c[1] || c[1].pts10 < c[0].pts10) ? c[0].p.id : null;
}
function crownFor(p) {
  const n = mvp.titles.get(p.id);
  if (!n) return null;
  const c = h("span", "crownb", n > 1 ? `👑${n}` : "👑"); c.title = `${n}× MFP der Woche`;
  return c;
}

// ---------- Aktionen (zeitlich begrenzt) ----------
function evGoal(ev, k) { for (const ph of ev.phases || []) if (k >= ph.from && k <= ph.to) return ph.goal; return 0; }
const evState = (ev, t) => t < ev.start_day ? "soon" : t > ev.end_day ? "done" : "live";
const isMemberOf = (ev, pid) => data.members.some(m => m.event_id === ev.id && m.participant_id === pid);
const evMembers = ev => data.people.filter(p => isMemberOf(ev, p.id));
function evStats(ev, p) {
  const t = todayKey(), days = p.days[ev.exercise] || {};
  let sum = 0, met = 0, total = 0;
  for (let d = fromKey(ev.start_day); key(d) <= ev.end_day; d = addDays(d, 1)) {
    const k = key(d), n = days[k]?.n ?? 0;
    if (k <= t) sum += n;
    if (ev.kind === "daily") { const g = evGoal(ev, k); if (g) { total++; if (k <= t && n >= g) met++; } }
  }
  return { sum, met, total };
}

// ---------- Zustand der Oberfläche ----------
let data = store.load();
let selected = todayKey();
let activeEx = "push";                       // Übung, die ich gerade eintrage
let boardEx = "points", period = "week", lvlFilter = "all";
const openEvBoards = new Set();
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
  computeMvp();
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
  // laufende Aktion mit Tageszielen für diese Übung
  const evl = $("evToday");
  const evToday = me ? data.events.find(ev => ev.kind === "daily" && ev.exercise === activeEx && evGoal(ev, selected) && isMemberOf(ev, me.id)) : null;
  evl.hidden = !evToday;
  if (evToday) {
    const eg = evGoal(evToday, selected);
    evl.textContent = `${evToday.title}: ${n} / ${eg}${n >= eg ? " ✓" : ""}`;
    evl.className = "evline" + (n >= eg ? " ok" : "");
  }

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

  renderMvp();
  renderEvents();
  renderBoard();
  renderCal();
  renderRemind();
}

function renderMvp() {
  const cur = mvp.boards.get(mvp.thisMon) || [], last = mvp.boards.get(mvp.lastMon) || [];
  $("mvpRange").textContent = `${fmtShort(mvp.thisMon)}–${fmtShort(key(addDays(fromKey(mvp.thisMon), 6)))}`;
  const lead = cur[0], leaders = lead ? cur.filter(x => x.pts10 === lead.pts10) : [];
  $("mvp").querySelector(".mvp-lead").classList.toggle("empty", !lead);
  $("mvpLabel").textContent = !lead ? "Noch offen" : leaders.length > 1 ? "Gleichstand an der Spitze" : "Führt gerade";
  $("mvpName").textContent = lead ? leaders.map(x => x.p.nick).join(" & ") : "Wer legt vor?";
  $("mvpPts").textContent = lead ? `${fmtPts(lead.pts10)} Punkte` : "Der erste Eintrag der Woche führt.";

  const me = store.me(), meEl = $("mvpMe");
  meEl.hidden = !me;
  if (me) {
    const mine = cur.find(x => x.p.id === me.id);
    if (!mine) meEl.textContent = lead ? `Du hast diese Woche noch keine Punkte – ${fmtPts(lead.pts10)} bis zur Spitze.` : "Leg los und übernimm die Führung.";
    else if (mine.pts10 === lead.pts10) {
      const second = cur.find(x => x.pts10 < lead.pts10);
      meEl.textContent = leaders.length > 1 ? `Du teilst dir Platz 1 mit ${fmtPts(mine.pts10)} Punkten.`
        : `Du führst mit ${fmtPts(mine.pts10)} Punkten${second ? `, ${fmtPts(mine.pts10 - second.pts10)} vor Platz 2` : ""}.`;
    } else {
      const rank = cur.findIndex(x => x.pts10 === mine.pts10) + 1;
      const ahead = cur.filter(x => x.pts10 > mine.pts10).pop();
      const aheadRank = cur.findIndex(x => x.pts10 === ahead.pts10) + 1;
      meEl.textContent = `Du: Platz ${rank} mit ${fmtPts(mine.pts10)} Punkten, ${fmtNum(Math.max(1, Math.round((ahead.pts10 - mine.pts10) / 10)))} hinter Platz ${aheadRank}.`;
    }
  }

  const foot = $("mvpFoot"); foot.textContent = "";
  if (last.length) {
    const w = last.filter(x => x.pts10 === last[0].pts10), sp = h("span");
    sp.append("Letzte Woche: ", h("b", "", "👑 " + w.map(x => x.p.nick).join(" & ")), ` (${fmtPts(last[0].pts10)} Punkte)`);
    foot.append(sp);
  }
  const titles = [...mvp.titles].map(([id, n]) => ({ p: data.people.find(p => p.id === id), n })).filter(x => x.p)
    .sort((a, b) => b.n - a.n || a.p.nick.localeCompare(b.p.nick));
  if (titles.length) foot.append(h("span", "", "Titel: " + titles.slice(0, 4).map(x => `${x.p.nick} ${x.n}×`).join(" · ")));
}

function renderEvents() {
  const t = todayKey(), me = store.me();
  const all = data.events.map(ev => ({ ev, st: evState(ev, t) }));
  const live = all.filter(x => x.st === "live").sort((a, b) => a.ev.end_day.localeCompare(b.ev.end_day));
  const soon = all.filter(x => x.st === "soon").sort((a, b) => a.ev.start_day.localeCompare(b.ev.start_day));
  const done = all.filter(x => x.st === "done").sort((a, b) => b.ev.end_day.localeCompare(a.ev.end_day)).slice(0, 3);
  const shown = [...live, ...soon, ...done];
  $("events").hidden = !shown.length && !store.isAdmin;
  $("evAdmin").hidden = !store.isAdmin;
  $("evNote").textContent = live.length ? `${live.length} ${live.length === 1 ? "läuft" : "laufen"}` : soon.length ? "demnächst" : "";
  const box = $("evList"); box.textContent = "";
  if (!shown.length) box.append(h("p", "note", "Noch keine Aktionen. Lege unten die erste an, z. B. den Liegestütz-Advent."));
  for (const { ev, st } of shown) box.append(eventCard(ev, st, me, t));
}

function eventCard(ev, st, me, t) {
  const X = EXERCISES[ev.exercise], members = evMembers(ev), mine = !!me && isMemberOf(ev, me.id);
  const card = h("article", "ev"); card.dataset.st = st;
  card.dataset.lvl = ev.kind === "daily" ? lvlNear(ev.exercise, evGoal(ev, st === "live" ? t : ev.end_day) || ev.phases[0]?.goal || 0) : 1;
  const left = st === "soon" ? daysBetween(t, ev.start_day) : daysBetween(t, ev.end_day) + 1;
  const pill = st === "done" ? "beendet" : st === "soon" ? (left === 1 ? "startet morgen" : `startet in ${left} Tagen`) : left === 1 ? "letzter Tag" : `läuft · noch ${left} Tage`;
  const head = h("div", "ev-head"); head.append(h("h3", "", ev.title), h("span", "pill", pill)); card.append(head);

  const meta = [`${fmtShort(ev.start_day)}–${fmtShort(ev.end_day)}`, X.name];
  if (ev.kind === "daily") {
    const gs = []; for (const ph of ev.phases) if (gs[gs.length - 1] !== ph.goal) gs.push(ph.goal);
    meta.push((gs.length > 1 ? "Tagesziel " : "jeden Tag ") + gs.join(" → "));
  } else meta.push(`${ev.kind === "team" ? "gemeinsam" : "pro Person"} ${fmtNum(ev.target)}`);
  card.append(h("p", "ev-meta", meta.join(" · ")));
  if (ev.description) card.append(h("p", "note", ev.description));

  const line = (a, b, frac) => {
    const l = h("div", "ev-line"); l.append(h("b", "", a), h("span", "", b));
    const bar = h("div", "pbar"), f = h("div"); f.style.width = Math.max(0, Math.min(100, frac * 100)) + "%"; bar.append(f);
    card.append(l, bar);
  };
  let teamSum = 0;
  if (ev.kind === "team") {
    teamSum = members.reduce((sum, p) => sum + evStats(ev, p).sum, 0);
    line(`${fmtNum(teamSum)} / ${fmtNum(ev.target)}`, `${members.length} dabei${mine ? ` · du: ${fmtNum(evStats(ev, me).sum)}` : ""}`, teamSum / ev.target);
  } else if (mine) {
    const s = evStats(ev, me);
    if (ev.kind === "daily") {
      const g = evGoal(ev, t), n = me.days[ev.exercise][t]?.n ?? 0;
      if (st === "live") line(g ? `Heute ${n} / ${g}${n >= g ? " ✓" : ""}` : "Heute frei", `${s.met} von ${s.total} Tagen geschafft`, s.met / s.total);
      else if (st === "soon") line("Du bist dabei", `${s.total} Tage`, 0);
      else line(`${s.met} von ${s.total} Tagen`, s.met === s.total ? "alle geschafft!" : `${fmtNum(s.sum)} ${X.name}`, s.met / s.total);
    } else line(`${fmtNum(s.sum)} / ${fmtNum(ev.target)}`, s.sum >= ev.target ? "Ziel erreicht!" : `${Math.floor(s.sum / ev.target * 100)} %`, s.sum / ev.target);
  }

  if (members.length) {
    const d = h("details"); d.open = openEvBoards.has(ev.id);
    d.ontoggle = () => { if (d.open) openEvBoards.add(ev.id); else openEvBoards.delete(ev.id); };
    d.append(h("summary", "", `Rangliste · ${members.length} dabei`));
    const rows = members.map(p => ({ p, s: evStats(ev, p) }))
      .sort((a, b) => (ev.kind === "daily" ? b.s.met - a.s.met : 0) || b.s.sum - a.s.sum || a.p.nick.localeCompare(b.p.nick));
    const board = h("div", "board");
    rows.forEach(({ p, s }, i) => {
      const isMe = !!me && p.id === me.id;
      const row = h("div", "p" + (isMe ? " me" : "")); row.dataset.lvl = card.dataset.lvl;
      const mid = h("div"); mid.style.minWidth = "0";
      mid.append(h("div", "nm", p.nick + (isMe ? " (du)" : "")), h("div", "meta",
        ev.kind === "daily" ? `${fmtNum(s.sum)} ${X.name}` : ev.kind === "total" ? `${Math.min(100, Math.floor(s.sum / ev.target * 100))} % vom Ziel`
          : `${Math.round(s.sum / Math.max(1, teamSum) * 100)} % vom Ganzen`));
      const tot = h("span", "tot", ev.kind === "daily" ? `${s.met}/${s.total}` : fmtNum(s.sum));
      tot.append(h("small", "", ev.kind === "daily" ? "Tage" : X.name));
      row.append(h("span", "rk", i + 1), h("span", "av", st === "done" && i === 0 ? "👑" : p.nick.slice(0, 1).toUpperCase()), mid, tot);
      board.append(row);
    });
    d.append(board); card.append(d);
  }

  const act = h("div", "ev-actions");
  if (me && !mine && st !== "done") {
    if (!me.goals[ev.exercise]) card.append(h("p", "note", `${X.name} sind bei dir noch aus. Beim Mitmachen werden sie mit ${X.goals[0]} am Tag eingeschaltet.`));
    const b = h("button", "primary", "Mitmachen");
    b.type = "button"; b.onclick = () => joinEvent(ev); act.append(b);
  }
  if (mine && st !== "done") { const b = h("button", "link", "Austreten"); b.type = "button"; b.onclick = () => leaveEvent(ev); act.append(b); }
  if (store.isAdmin) {
    const del = h("button", "del" + (armedEv === ev.id ? " armed" : ""), armedEv === ev.id ? "Wirklich löschen?" : "Aktion löschen");
    del.type = "button"; del.onclick = () => deleteEvent(ev); act.append(del);
  }
  if (act.children.length) card.append(act);
  return card;
}

function renderBoard() {
  const isPts = boardEx === "points", X = isPts ? null : EXERCISES[boardEx];
  // Reiter: Punkte oder eine Übung
  const exTabs = $("boardEx"); exTabs.textContent = "";
  for (const [ex, label] of [["points", "Punkte"], ...EX_KEYS.map(k => [k, EXERCISES[k].name])]) {
    const b = h("button", "", label); b.setAttribute("role", "tab"); b.setAttribute("aria-selected", String(ex === boardEx));
    b.onclick = () => { boardEx = ex; lvlFilter = "all"; renderBoard(); };
    exTabs.appendChild(b);
  }
  document.querySelectorAll("#periodTabs [data-period]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.period === period)));
  // Filter nach Ziel dieser Übung
  const chips = $("tierChips"); chips.textContent = ""; chips.hidden = isPts;
  if (!isPts) [["all", "Alle"], ...X.goals.map((g, i) => [String(i), `${g}er`])].forEach(([v, label]) => {
    const b = document.createElement("button"); b.type = "button";
    if (v !== "all") { b.className = "l" + v; b.appendChild(document.createElement("i")); }
    b.append(label); b.setAttribute("aria-pressed", String(v === lvlFilter));
    b.onclick = () => { lvlFilter = v; renderBoard(); };
    chips.appendChild(b);
  });

  const t = todayKey(), thisMon = mondayOf(new Date());
  const list = (isPts
    ? data.people.map(p => ({ p, total: periodPoints10(p, period) / 10, week: weekMet(p, "push", thisMon), streak: weekStreak(p, "push") }))
    : data.people
      .filter(p => p.goals[boardEx] && (lvlFilter === "all" || String(lvlOf(boardEx, p.goals[boardEx])) === lvlFilter))
      .map(p => ({ p, total: periodTotal(p, boardEx, period), week: weekMet(p, boardEx, thisMon), streak: weekStreak(p, boardEx) })))
    .sort((a, b) => b.total - a.total || b.streak - a.streak || a.p.nick.localeCompare(b.p.nick));
  $("boardNote").textContent = `${list.length} ${list.length === 1 ? "Person" : "Personen"}`;
  const board = $("board"); board.textContent = "";
  if (!list.length) {
    const p = document.createElement("p"); p.className = "note";
    p.textContent = !store.online && !data.people.length ? "Die Rangliste lädt …" : isPts ? "Noch niemand dabei." : lvlFilter === "all" ? `Noch niemand macht ${X.name}.` : "In dieser Stufe ist noch niemand.";
    board.appendChild(p); return;
  }
  list.forEach(({ p, total, week, streak }, i) => {
    const bx = isPts ? "push" : boardEx, goal = p.goals[bx];
    const row = document.createElement("div");
    row.className = "p" + (p.id === data.meId ? " me" : "") + (i === 0 ? " top1" : "");
    row.dataset.lvl = lvlOf(bx, goal);
    const rk = document.createElement("span"); rk.className = "rk"; rk.textContent = i + 1;
    const av = document.createElement("span"); av.className = "av"; av.title = `Tagesziel ${goal} ${EXERCISES[bx].name}`; av.textContent = goal;
    const mid = document.createElement("div"); mid.style.minWidth = "0";
    const nm = document.createElement("div"); nm.className = "nm"; nm.textContent = p.nick + (p.id === data.meId ? " (du)" : "");
    const crown = crownFor(p); if (crown) nm.append(crown);
    const meta = document.createElement("div"); meta.className = "meta";
    meta.textContent = isPts
      ? EX_KEYS.filter(ex => p.goals[ex] || periodTotal(p, ex, period)).map(ex => `${fmtNum(periodTotal(p, ex, period))} ${EXERCISES[ex].name}`).join(" · ")
      : `Woche ${week}/${DAYS_PER_WEEK} · ${streak} ${streak === 1 ? "Woche" : "Wochen"} Serie`;
    mid.append(nm, meta);
    if (period === "day" && !isPts) {
      const mini = document.createElement("div"); mini.className = "mini";
      const f = document.createElement("div"); f.style.width = Math.min(100, (p.days[boardEx][t]?.n ?? 0) / goal * 100) + "%";
      mini.appendChild(f); mid.appendChild(mini);
    }
    const tot = document.createElement("span"); tot.className = "tot"; tot.textContent = fmtNum(Math.round(total));
    const sm = document.createElement("small"); sm.textContent = (isPts ? "Punkte " : "") + PERIOD_LABEL[period]; tot.appendChild(sm);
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
  const weekBefore = weekMet(me, ex, mon), leadBefore = soleLeader();
  store.setCount(ex, selected, next);
  computeMvp();
  const tookLead = soleLeader() === me.id && leadBefore !== me.id && (mvp.boards.get(mvp.thisMon) || []).length > 1;
  const name = EXERCISES[ex].name;
  if (weekBefore < DAYS_PER_WEEK && weekMet(me, ex, mon) >= DAYS_PER_WEEK) toast(`${name}: Woche geschafft! 🎉`);
  else if (tookLead) toast("👑 Du übernimmst die Führung im MFP-Rennen!");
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
    pushCheck();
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

// ---------- Aktionen: mitmachen, austreten, löschen, anlegen ----------
async function joinEvent(ev) {
  const me = store.me(); if (!me) return;
  if (!me.goals[ev.exercise]) {
    const g = EXERCISES[ev.exercise].goals[0];
    if (!(await store.setGoal(ev.exercise, g))) return;
  }
  toast(await store.joinEvent(ev.id) ? `Du bist dabei: ${ev.title}` : "Mitmachen hat nicht geklappt");
  render();
}
async function leaveEvent(ev) {
  toast(await store.leaveEvent(ev.id) ? `Ausgetreten: ${ev.title}` : "Austreten hat nicht geklappt");
  render();
}
let armedEv = null;
async function deleteEvent(ev) {
  if (armedEv !== ev.id) {
    armedEv = ev.id; renderEvents();
    clearTimeout(deleteEvent.t); deleteEvent.t = setTimeout(() => { armedEv = null; renderEvents(); }, 4000);
    return;
  }
  armedEv = null; clearTimeout(deleteEvent.t);
  toast(await store.deleteEvent(ev.id) ? `„${ev.title}“ gelöscht` : "Löschen fehlgeschlagen");
  render();
}

function phaseRow(ph = {}) {
  const row = h("div", "phase");
  const f = h("input"); f.type = "date"; f.value = ph.from || ""; f.setAttribute("aria-label", "Phase von");
  const to = h("input"); to.type = "date"; to.value = ph.to || ""; to.setAttribute("aria-label", "Phase bis");
  const g = h("input"); g.type = "number"; g.min = 1; g.max = 3000; g.inputMode = "numeric"; g.placeholder = "Ziel"; g.value = ph.goal || ""; g.setAttribute("aria-label", "Tagesziel der Phase");
  const x = h("button", "ghost sm", "✕"); x.type = "button"; x.setAttribute("aria-label", "Phase entfernen"); x.onclick = () => row.remove();
  row.append(f, to, g, x);
  return row;
}
function setPhases(list) { const box = $("evPhases"); box.textContent = ""; for (const ph of list) box.append(phaseRow(ph)); }
function syncKind() { const daily = $("evKind").value === "daily"; $("evPhasesBox").hidden = !daily; $("evRangeBox").hidden = daily; }
function applyPreset(kind) {
  const now = new Date(), t = todayKey(), Y = now.getFullYear();
  const nm = new Date(Y, now.getMonth() + 1, 1), nmEnd = new Date(nm.getFullYear(), nm.getMonth() + 1, 0);
  const month = nm.toLocaleDateString("de-DE", { month: "long" });
  if (kind === "advent") {
    const y = t > `${Y}-11-20` ? Y + 1 : Y;
    $("evTitle").value = `Liegestütz-Advent ${y}`;
    $("evDesc").value = "Bis Heiligabend jeden Tag: am 21.11. 10, bis Monatsende 50, im Dezember 100 Liegestütze.";
    $("evEx").value = "push"; $("evKind").value = "daily";
    setPhases([{ from: `${y}-11-21`, to: `${y}-11-21`, goal: 10 }, { from: `${y}-11-22`, to: `${y}-11-30`, goal: 50 }, { from: `${y}-12-01`, to: `${y}-12-24`, goal: 100 }]);
  } else {
    const team = kind === "team";
    $("evTitle").value = team ? "Gemeinsam 50.000" : `${month}-Challenge`;
    $("evDesc").value = team ? `Alle zusammen: 50.000 Liegestütze im ${month}.` : `Schaffst du 3.000 Liegestütze im ${month}?`;
    $("evEx").value = "push"; $("evKind").value = team ? "team" : "total";
    $("evStart").value = key(nm); $("evEnd").value = key(nmEnd); $("evTarget").value = team ? 50000 : 3000;
  }
  syncKind();
}
document.querySelectorAll("[data-preset]").forEach(b => b.onclick = () => applyPreset(b.dataset.preset));
$("evKind").onchange = syncKind;
$("evAddPhase").onclick = () => $("evPhases").append(phaseRow());
setPhases([{}]); syncKind();
$("evForm").noValidate = true;
$("evForm").addEventListener("submit", async e => {
  e.preventDefault();
  const kind = $("evKind").value, title = $("evTitle").value.trim();
  if (!title) { toast("Titel fehlt"); return; }
  const row = { title, description: $("evDesc").value.trim() || null, exercise: $("evEx").value, kind, phases: null, target: null };
  if (kind === "daily") {
    const phases = [...$("evPhases").children].map(r => { const [f, to, g] = r.querySelectorAll("input"); return { from: f.value, to: to.value, goal: parseInt(g.value, 10) }; });
    if (!phases.length) { toast("Mindestens eine Phase anlegen"); return; }
    if (phases.some(p => !p.from || !p.to || p.to < p.from || !(p.goal >= 1 && p.goal <= 3000))) { toast("Bitte Daten und Ziele der Phasen prüfen"); return; }
    phases.sort((a, b) => a.from.localeCompare(b.from));
    for (let i = 1; i < phases.length; i++) if (phases[i].from <= phases[i - 1].to) { toast("Phasen dürfen sich nicht überschneiden"); return; }
    row.phases = phases; row.start_day = phases[0].from; row.end_day = phases[phases.length - 1].to;
  } else {
    row.start_day = $("evStart").value; row.end_day = $("evEnd").value; row.target = parseInt($("evTarget").value, 10);
    if (!row.start_day || !row.end_day || row.end_day < row.start_day) { toast("Bitte den Zeitraum prüfen"); return; }
    if (!(row.target >= 1 && row.target <= 10000000)) { toast("Bitte ein Ziel eintragen"); return; }
  }
  if (daysBetween(row.start_day, row.end_day) > 366) { toast("Eine Aktion darf höchstens ein Jahr dauern"); return; }
  const btn = $("evForm").querySelector("button[type=submit]"); btn.disabled = true;
  try {
    const ev = await store.createEvent(row);
    toast(`„${ev.title}“ angelegt`);
    $("evAdmin").open = false; $("evForm").reset(); setPhases([{}]); syncKind(); render();
  } catch (err) { toast("Anlegen fehlgeschlagen" + (err?.message ? ": " + err.message : "")); }
  finally { btn.disabled = false; }
});
$("mvpBoard").onclick = () => { boardEx = "points"; period = "week"; renderBoard(); $("board").closest(".panel").scrollIntoView({ behavior: "smooth" }); };

// ---------- Erinnerungen (Web Push) ----------
// Das Handy meldet sich beim Push-Dienst an; die Datenbank entscheidet stündlich, ob eine Erinnerung nötig ist.
const pushOk = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const pushState = { hour: null, busy: false, checked: false };
const savedHour = () => +(localStorage.getItem("liga-remind-hour") || 19);
const u8 = s => { const t = s.replace(/-/g, "+").replace(/_/g, "/"); return Uint8Array.from(atob(t + "=".repeat((4 - t.length % 4) % 4)), c => c.charCodeAt(0)); };
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function pushSub() {
  if (!pushOk()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function pushEnable(hour) {
  const perm = await Notification.requestPermission();     // muss direkt im Klick passieren (iPhone)
  if (perm !== "granted") throw new Error(perm === "denied" ? "Benachrichtigungen sind blockiert" : "Benachrichtigungen nicht erlaubt");
  const { data: pub, error } = await sb.rpc("liga_vapid_public");
  if (error || !pub) throw new Error("Erinnerungen sind auf dem Server noch nicht eingerichtet");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && sub.options?.applicationServerKey && b64(sub.options.applicationServerKey) !== pub) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: u8(pub) });
  const j = sub.toJSON();
  const r = await sb.rpc("liga_push_subscribe", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_hour: hour });
  if (r.error) throw r.error;
  pushState.hour = hour; pushState.checked = true;
  localStorage.setItem("liga-remind-hour", hour);
}
async function pushDisable() {
  const sub = await pushSub();
  if (sub) { await sb.rpc("liga_push_unsubscribe", { p_endpoint: sub.endpoint }); await sub.unsubscribe(); }
  pushState.hour = null;
}
async function pushCheck() {     // Stand vom Server holen; bei neuem Namen auf diesem Handy neu zuordnen
  if (!pushOk() || !store.me() || !store.uid) return;
  try {
    const sub = await pushSub();
    if (!sub) pushState.hour = null;
    else {
      const r = await sb.rpc("liga_push_hour", { p_endpoint: sub.endpoint });
      if (r.error) return;
      if (r.data == null && Notification.permission === "granted") await pushEnable(savedHour()).catch(() => {});
      else pushState.hour = r.data;
    }
    pushState.checked = true;
  } catch {}
  renderRemind();
}
function renderRemind() {
  const me = store.me();
  const sel = $("remindHour");
  if (!sel.options.length) for (let hh = 6; hh <= 22; hh++) sel.append(new Option(`${hh}:00 Uhr`, hh));
  const on = pushState.hour != null;
  if (!pushState.busy) sel.value = String(on ? pushState.hour : savedHour());
  let msg = "", can = true;
  if (!pushOk()) {
    can = false;
    msg = isIOS && !standalone ? "Auf dem iPhone: erst in Safari „Teilen → Zum Home-Bildschirm“, dann die Liga vom Home-Bildschirm aus öffnen (ab iOS 16.4)."
      : "Dieser Browser kann leider keine Benachrichtigungen anzeigen.";
  } else if (Notification.permission === "denied") {
    can = false; msg = "Benachrichtigungen sind für die Liga blockiert. Erlaube sie in den Einstellungen des Handys bzw. Browsers.";
  } else if (on) msg = `An: um ${pushState.hour}:00 Uhr, wenn heute noch etwas fehlt.`;
  $("remindCtl").hidden = !can;
  $("remindToggle").textContent = on ? "Ausschalten" : "Einschalten";
  $("remindTest").hidden = !on;
  $("remindState").textContent = msg; $("remindState").classList.toggle("on", on && can);
  $("remindNudge").hidden = !(me && can && pushState.checked && !on && !localStorage.getItem("liga-nudge-off"));
}
$("remindToggle").onclick = async () => {
  if (pushState.busy) return;
  pushState.busy = true; $("remindToggle").disabled = true;
  try {
    if (pushState.hour != null) { await pushDisable(); toast("Erinnerung aus"); }
    else { await pushEnable(+$("remindHour").value); toast(`Erinnerung an: ${pushState.hour}:00 Uhr`); }
  } catch (err) { toast(err?.message || "Hat nicht geklappt"); }
  finally { pushState.busy = false; $("remindToggle").disabled = false; renderRemind(); }
};
$("remindHour").onchange = async () => {
  const hh = +$("remindHour").value;
  localStorage.setItem("liga-remind-hour", hh);
  if (pushState.hour == null) return;
  try { await pushEnable(hh); toast(`Erinnerung jetzt um ${hh}:00 Uhr`); } catch (err) { toast(err?.message || "Hat nicht geklappt"); }
  renderRemind();
};
$("remindTest").onclick = async () => {
  const sub = await pushSub(); if (!sub) return;
  const { data: res, error } = await sb.functions.invoke("liga-push", { body: { test: sub.endpoint } });
  toast(!error && res?.status >= 200 && res?.status < 300 ? "Test gesendet, kommt gleich" : `Test fehlgeschlagen${res?.status ? ` (${res.status})` : ""}`);
};
$("nudgeBtn").onclick = async () => {
  try { await pushEnable(savedHour()); toast(`Erinnerung an: ${pushState.hour}:00 Uhr (änderbar unten bei den Einstellungen)`); }
  catch (err) { toast(err?.message || "Hat nicht geklappt"); }
  renderRemind();
};
$("nudgeOff").onclick = () => { localStorage.setItem("liga-nudge-off", "1"); renderRemind(); };

if (new URLSearchParams(location.search).get("view") === "widget") document.body.classList.add("widget");
setInterval(() => { const t = todayKey(); if (t !== render.lastToday) { render.lastToday = t; selected = t; render(); } }, 60000);
render.lastToday = selected;
$("nick2").value = store.me()?.nick ?? "";
render();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

function showOffline(msg) { $("setupCard").hidden = false; $("setupText").textContent = msg; }
if (!sb) showOffline(cfg.SUPABASE_URL ? "Die Datenbank-Bibliothek konnte nicht geladen werden. Prüfe deine Internetverbindung." : "In config.js fehlen die Supabase-Zugangsdaten.");
else store.init().then(() => { $("setupCard").hidden = true; $("nick2").value = store.me()?.nick ?? ""; render(); pushCheck(); })
  .catch(() => showOffline(store.data.people.length ? "Die Datenbank ist gerade nicht erreichbar. Du siehst den letzten gespeicherten Stand." : "Die Datenbank ist gerade nicht erreichbar."));
document.addEventListener("visibilitychange", () => { if (!document.hidden && store.online) { store.flush(); store.scheduleFetch(); } });
setInterval(() => { if (!document.hidden && store.online) store.fetchAll().catch(() => {}); }, 5 * 60000);

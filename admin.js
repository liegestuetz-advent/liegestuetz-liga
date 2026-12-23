// Verwaltung: Anmeldung mit Passwort (geprüft in der Datenbank, nicht hier), Themes, Aktionen.
"use strict";
const EX = { push: "Liegestütze", squat: "Kniebeugen", pull: "Klimmzüge" };
const KIND = { daily: "Tagesziele", total: "Gesamtziel pro Person", team: "Gemeinsames Ziel" };
const pad = n => String(n).padStart(2, "0");
const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = k => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const todayKey = () => key(new Date());
const fmtShort = k => fromKey(k).toLocaleDateString("de-DE", { day: "numeric", month: "numeric", year: "2-digit" });
const fmtNum = n => n.toLocaleString("de-DE");
const daysBetween = (a, b) => Math.round((fromKey(b) - fromKey(a)) / 864e5);
const $ = id => document.getElementById(id);
function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 3200); }

const cfg = window.APP_CONFIG || {};
const sb = window.supabase && cfg.SUPABASE_URL ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } }) : null;
const state = { theme: "auto", events: [], members: [], fixed: false };

// ---------- Vorlagen ----------
function easter(y) {   // Ostersonntag (gregorianisch)
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), hh = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - hh - k) % 7, m = Math.floor((a + 11 * hh + 22 * l) / 451);
  return new Date(y, Math.floor((hh + l - 7 * m + 114) / 31) - 1, ((hh + l - 7 * m + 114) % 31) + 1);
}
const nextMonday = () => { const d = new Date(); return addDays(new Date(d.getFullYear(), d.getMonth(), d.getDate()), ((8 - d.getDay()) % 7) || 7); };
const nextMonth = () => { const d = new Date(); const s = new Date(d.getFullYear(), d.getMonth() + 1, 1); return [s, new Date(s.getFullYear(), s.getMonth() + 1, 0)]; };
const monthName = d => d.toLocaleDateString("de-DE", { month: "long" });
// erstes Jahr, in dem der Starttag noch nicht vorbei ist
const upcoming = startOf => { const Y = new Date().getFullYear(); return key(startOf(Y)) >= todayKey() ? Y : Y + 1; };
function phasesFrom(start, parts) {   // parts: [[Tage, Ziel], …] → Phasen ab start
  const out = []; let d = start;
  for (const [n, goal] of parts) { out.push({ from: key(d), to: key(addDays(d, n - 1)), goal }); d = addDays(d, n); }
  return out;
}
const TEMPLATES = [
  { id: "advent", name: "🎄 Liegestütz-Advent", info: "21.11.–24.12.: 10, dann 50, im Dezember 100 am Tag", make() {
    const y = upcoming(Y => new Date(Y, 10, 21));
    return { title: `Liegestütz-Advent ${y}`, description: "Bis Heiligabend jeden Tag: am 21.11. 10, bis Monatsende 50, im Dezember 100 Liegestütze.", exercise: "push", kind: "daily",
      phases: [{ from: `${y}-11-21`, to: `${y}-11-21`, goal: 10 }, { from: `${y}-11-22`, to: `${y}-11-30`, goal: 50 }, { from: `${y}-12-01`, to: `${y}-12-24`, goal: 100 }] };
  } },
  { id: "newyear", name: "❄️ Neujahrs-Vorsatz", info: "Januar, steigernd: 30 → 50 → 70 Liegestütze am Tag", make() {
    const y = upcoming(Y => new Date(Y, 0, 1));
    return { title: `Neujahrs-Vorsatz ${y}`, description: "Starte stark ins Jahr: zehn Tage 30, dann 50, ab dem 21. Januar 70 Liegestütze am Tag.", exercise: "push", kind: "daily",
      phases: [{ from: `${y}-01-01`, to: `${y}-01-10`, goal: 30 }, { from: `${y}-01-11`, to: `${y}-01-20`, goal: 50 }, { from: `${y}-01-21`, to: `${y}-01-31`, goal: 70 }] };
  } },
  { id: "fasten", name: "🐣 Fasten-Challenge", info: "Aschermittwoch bis Ostersonntag: 40 am Tag", make() {
    const y = upcoming(Y => addDays(easter(Y), -46)), e = easter(y);
    return { title: `Fasten-Challenge ${y}`, description: "40 Tage Fastenzeit, 40 Liegestütze am Tag – bis Ostersonntag.", exercise: "push", kind: "daily",
      phases: [{ from: key(addDays(e, -46)), to: key(e), goal: 40 }] };
  } },
  { id: "ramp", name: "📈 30-Tage-Steigerung", info: "Ab nächstem Montag: jede Woche mehr, 25 → 100", make() {
    return { title: "30-Tage-Steigerung", description: "Woche 1: 25, Woche 2: 50, Woche 3: 75, danach 100 Liegestütze am Tag.", exercise: "push", kind: "daily",
      phases: phasesFrom(nextMonday(), [[7, 25], [7, 50], [7, 75], [9, 100]]) };
  } },
  { id: "month", name: "🗓️ Monats-Challenge", info: "Nächster Monat: 3.000 Liegestütze pro Person", make() {
    const [s, e] = nextMonth(), m = monthName(s);
    return { title: `${m}-Challenge`, description: `Schaffst du 3.000 Liegestütze im ${m}?`, exercise: "push", kind: "total", start_day: key(s), end_day: key(e), target: 3000 };
  } },
  { id: "team", name: "🤝 Gemeinsames Ziel", info: "Nächster Monat: alle zusammen 50.000", make() {
    const [s, e] = nextMonth(), m = monthName(s);
    return { title: "Gemeinsam 50.000", description: `Alle zusammen: 50.000 Liegestütze im ${m}.`, exercise: "push", kind: "team", start_day: key(s), end_day: key(e), target: 50000 };
  } },
  { id: "squat", name: "🦵 Kniebeugen-Woche", info: "Ab nächstem Montag 7 Tage: 100 Kniebeugen am Tag", make() {
    return { title: "Kniebeugen-Woche", description: "Eine Woche lang jeden Tag 100 Kniebeugen.", exercise: "squat", kind: "daily", phases: phasesFrom(nextMonday(), [[7, 100]]) };
  } },
  { id: "pull", name: "🏖️ Klimmzug-Sommer", info: "Juni bis August: 500 Klimmzüge pro Person", make() {
    const y = upcoming(Y => new Date(Y, 5, 1));
    return { title: `Klimmzug-Sommer ${y}`, description: "500 Klimmzüge von Juni bis Ende August.", exercise: "pull", kind: "total", start_day: `${y}-06-01`, end_day: `${y}-08-31`, target: 500 };
  } },
];

// ---------- Formular ----------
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
function fillForm(t) {
  $("evTitle").value = t.title; $("evDesc").value = t.description || ""; $("evEx").value = t.exercise; $("evKind").value = t.kind;
  if (t.kind === "daily") setPhases(t.phases);
  else { $("evStart").value = t.start_day; $("evEnd").value = t.end_day; $("evTarget").value = t.target; }
  syncKind();
}
function renderTemplates() {
  const box = $("tpls"); box.textContent = "";
  for (const t of TEMPLATES) {
    const b = h("button", "tpl"); b.type = "button"; b.dataset.tpl = t.id;
    b.append(h("b", null, t.name), h("small", null, t.info));
    b.onclick = () => { fillForm(t.make()); $("evTitle").focus(); toast("Vorlage übernommen – jetzt anpassen und anlegen"); };
    box.append(b);
  }
}
$("evKind").onchange = syncKind;
$("evAddPhase").onclick = () => $("evPhases").append(phaseRow());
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
    const { data, error } = await sb.from("liga_events").insert(row).select().single();
    if (error) throw error;
    toast(`„${data.title}“ angelegt`);
    $("evForm").reset(); setPhases([{}]); syncKind();
    await loadData();
  } catch (err) { toast("Anlegen fehlgeschlagen" + (err?.message ? ": " + err.message : "")); }
  finally { btn.disabled = false; }
});

// ---------- Themes ----------
function renderThemes() {
  const box = $("themes"); box.textContent = "";
  const opts = [["auto", "Automatisch", "nach Monat"], ["none", "Kein Theme", "schlicht"], ...LIGA_THEME_KEYS.map(k => [k, LIGA_THEMES[k].month, LIGA_THEMES[k].name])];
  for (const [k, name, sub] of opts) {
    const b = h("button", "theme"); b.type = "button"; b.setAttribute("aria-pressed", String(state.theme === k));
    const sw = h("span", "sw"), t = LIGA_THEMES[k] || (k === "auto" ? LIGA_THEMES[ligaThemeKey("auto")] : null);
    if (t) { sw.style.background = `linear-gradient(115deg,${t.a},${t.b})`; sw.textContent = k === "auto" ? "🔄 " + t.emoji : t.emoji; }
    else sw.textContent = "–";
    b.append(sw, h("b", null, name), h("small", null, sub));
    b.onclick = () => setTheme(k);
    box.append(b);
  }
  const cur = ligaThemeKey(state.theme);
  $("themeNote").textContent = cur ? `gerade: ${LIGA_THEMES[cur].emoji} ${LIGA_THEMES[cur].month}` : "kein Theme";
  applyLigaTheme(state.theme, $("season"));
}
async function setTheme(k) {
  if (k === state.theme) return;
  const { error } = await sb.rpc("liga_set_theme", { p_theme: k });
  if (error) { toast("Theme konnte nicht gesetzt werden" + (error.message ? ": " + error.message : "")); return; }
  state.theme = k; renderThemes();
  toast(k === "auto" ? "Theme wechselt jetzt automatisch jeden Monat" : k === "none" ? "Theme ausgeschaltet" : `Theme „${LIGA_THEMES[k].name}“ ist für alle aktiv`);
}

// ---------- Aktionen ----------
let armed = null;
function renderEvents() {
  const t = todayKey(), box = $("evList"); box.textContent = "";
  const evs = [...state.events].sort((a, b) => b.start_day.localeCompare(a.start_day));
  $("evCount").textContent = evs.length ? `${evs.length} insgesamt` : "";
  if (!evs.length) { box.append(h("p", "note", "Noch keine Aktionen.")); return; }
  for (const ev of evs) {
    const st = t < ev.start_day ? "startet " + fmtShort(ev.start_day) : t > ev.end_day ? "beendet" : "läuft bis " + fmtShort(ev.end_day);
    const n = state.members.filter(m => m.event_id === ev.id).length;
    const goal = ev.kind === "daily" ? (ev.phases || []).map(p => p.goal).join(" → ") + " am Tag" : `Ziel ${fmtNum(ev.target)}`;
    const row = h("div", "adm-ev"), g = h("div", "grow");
    g.append(h("b", null, ev.title), h("span", "note", `${fmtShort(ev.start_day)}–${fmtShort(ev.end_day)} · ${EX[ev.exercise]} · ${KIND[ev.kind]}, ${goal} · ${st} · ${n} dabei`));
    const del = h("button", "ghost del" + (armed === ev.id ? " armed" : ""), armed === ev.id ? "Wirklich löschen?" : "Löschen"); del.type = "button";
    del.onclick = () => deleteEvent(ev);
    row.append(g, del); box.append(row);
  }
}
async function deleteEvent(ev) {
  if (armed !== ev.id) {
    armed = ev.id; renderEvents();
    clearTimeout(deleteEvent.t); deleteEvent.t = setTimeout(() => { armed = null; renderEvents(); }, 4000);
    return;
  }
  armed = null; clearTimeout(deleteEvent.t);
  const { error, count } = await sb.from("liga_events").delete({ count: "exact" }).eq("id", ev.id);
  toast(!error && count ? `„${ev.title}“ gelöscht` : "Löschen fehlgeschlagen");
  await loadData();
}

// ---------- Anmeldung ----------
async function loadData() {
  const [evs, mem, st] = await Promise.all([
    sb.from("liga_events").select("id,title,description,exercise,kind,start_day,end_day,phases,target"),
    sb.from("liga_event_members").select("event_id"),
    sb.from("liga_settings").select("theme").eq("id", 1).maybeSingle(),
  ]);
  if (evs.error) throw evs.error;
  state.events = evs.data; state.members = mem.data || [];
  if (st.data) state.theme = st.data.theme;
  renderThemes(); renderEvents();
}
async function isAdmin() {
  const { data } = await sb.auth.getSession();
  if (!data.session) return false;
  const r = await sb.rpc("liga_is_admin");
  return r.data === true;
}
async function showAdmin() {
  $("loginCard").hidden = true; $("adminArea").hidden = false;
  state.fixed = (await sb.rpc("liga_admin_fixed")).data === true;
  $("logout").hidden = state.fixed;
  $("sessionNote").textContent = state.fixed ? "Dieses Gerät ist fest als Admin eingetragen." : "Angemeldet für 30 Tage auf diesem Gerät.";
  await loadData();
}
function showLogin() { $("adminArea").hidden = true; $("loginCard").hidden = false; $("pw").value = ""; $("pw").focus(); }

$("loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  const pw = $("pw").value, err = $("loginErr"), btn = $("loginForm").querySelector("button");
  if (!pw) return;
  btn.disabled = true; err.hidden = true;
  try {
    const { data: s } = await sb.auth.getSession();
    if (!s.session) { const { error } = await sb.auth.signInAnonymously(); if (error) throw error; }
    const { data, error } = await sb.rpc("liga_admin_login", { p_password: pw });
    if (error) throw error;
    if (data === "ok") { $("pw").value = ""; await showAdmin(); toast("Angemeldet"); return; }
    err.textContent = data === "locked" ? "Zu viele Fehlversuche. Bitte in einer Stunde nochmal." : data === "unset" ? "Es ist noch kein Passwort festgelegt." : "Falsches Passwort.";
    err.hidden = false; $("pw").select();
  } catch (x) { err.textContent = "Anmeldung fehlgeschlagen" + (x?.message ? ": " + x.message : ""); err.hidden = false; }
  finally { btn.disabled = false; }
});
$("logout").onclick = async () => { await sb.rpc("liga_admin_logout"); toast("Abgemeldet"); showLogin(); };

renderTemplates(); setPhases([{}]); syncKind();
if (!sb) { $("offline").hidden = false; $("offlineText").textContent = "Die Datenbank-Bibliothek konnte nicht geladen werden."; }
else {
  sb.from("liga_settings").select("theme").eq("id", 1).maybeSingle().then(r => { if (r.data) { state.theme = r.data.theme; applyLigaTheme(state.theme, $("season")); } });
  isAdmin().then(ok => ok ? showAdmin() : showLogin()).catch(() => { $("offline").hidden = false; showLogin(); });
}

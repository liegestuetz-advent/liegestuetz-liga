// Saisonale Themes: ein Banner oben und ein farbiger Schein im Hintergrund.
// Die Stufenfarben (Türkis/Blau/Orange) bleiben, weil sie in der Rangliste etwas bedeuten.
// Einstellung kommt aus liga_settings.theme: "auto" = Theme des aktuellen Monats, "none" = keins.
window.LIGA_THEMES = {
  jan: { month: "Januar",    name: "Neujahrs-Frost",   emoji: "❄️", line: "Neues Jahr, neue Ziele. Jeder Tag zählt ab jetzt.", a: "#1F4FB8", b: "#3C8FD6" },
  feb: { month: "Februar",   name: "Herz & Helau",     emoji: "❤️", line: "Training mit Herz – und ein paar Extra-Reps für den Fasching.", a: "#B3164F", b: "#E0475A" },
  mar: { month: "März",      name: "Frühlingserwachen", emoji: "🌱", line: "Die Tage werden länger, die Sätze auch.", a: "#2E7D4F", b: "#5E9A2C" },
  apr: { month: "April",     name: "Oster-Power",      emoji: "🐣", line: "Ostereier verdienen statt verstecken.", a: "#7A4FC4", b: "#D27A2A" },
  may: { month: "Mai",       name: "Blütezeit",        emoji: "🌸", line: "Alles blüht – du auch. Raus und los!", a: "#B83C78", b: "#8A55C8" },
  jun: { month: "Juni",      name: "Sommeranfang",     emoji: "☀️", line: "Längster Tag des Jahres: keine Ausreden.", a: "#D06A00", b: "#C9411C" },
  jul: { month: "Juli",      name: "Strandform",       emoji: "🏖️", line: "Sommer, Sonne, Liegestütze im Sand.", a: "#00839A", b: "#1E78D2" },
  aug: { month: "August",    name: "Hochsommer",       emoji: "🍉", line: "Heiß draußen, heißer im Ranking.", a: "#C93A3A", b: "#2A8F55" },
  sep: { month: "September", name: "Back to Training", emoji: "🍇", line: "Urlaub vorbei – zurück in den Rhythmus.", a: "#634892", b: "#A9417A" },
  oct: { month: "Oktober",   name: "Kürbis-Kraft",     emoji: "🎃", line: "Gruselig ist nur ein leerer Kalender.", a: "#C4541A", b: "#57388A" },
  nov: { month: "November",  name: "Grau? Egal.",      emoji: "🍂", line: "Wenn's draußen grau ist, wird drinnen trainiert.", a: "#8A5222", b: "#A86A12" },
  dec: { month: "Dezember",  name: "Advent & Winter",  emoji: "🎄", line: "Jeden Tag ein Türchen – und ein Satz mehr.", a: "#A81C1C", b: "#1B7A49" },
};
window.LIGA_THEME_KEYS = Object.keys(window.LIGA_THEMES);

// Welcher Theme-Schlüssel gilt gerade? (für "auto" der aktuelle Monat)
window.ligaThemeKey = function (setting, date = new Date()) {
  if (setting === "none") return null;
  if (setting && window.LIGA_THEMES[setting]) return setting;
  return window.LIGA_THEME_KEYS[date.getMonth()];
};

// Theme anwenden. bannerEl (optional) bekommt Emoji, Name und Spruch.
window.applyLigaTheme = function (setting, bannerEl) {
  const k = window.ligaThemeKey(setting), t = k && window.LIGA_THEMES[k], b = document.body;
  if (!t) {
    delete b.dataset.theme; b.style.removeProperty("--th-a"); b.style.removeProperty("--th-b");
    if (bannerEl) bannerEl.hidden = true;
    return null;
  }
  b.dataset.theme = k; b.style.setProperty("--th-a", t.a); b.style.setProperty("--th-b", t.b);
  if (bannerEl) {
    bannerEl.hidden = false; bannerEl.textContent = "";
    const e = document.createElement("span"); e.className = "season-emoji"; e.textContent = t.emoji; e.setAttribute("aria-hidden", "true");
    const txt = document.createElement("span"); txt.className = "season-txt";
    const n = document.createElement("b"); n.textContent = `${t.month} · ${t.name}`;
    const l = document.createElement("span"); l.textContent = t.line;
    txt.append(n, l); bannerEl.append(e, txt);
  }
  return k;
};

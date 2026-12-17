// Interface GTFS Drift Dashboard — calquée sur l'application desktop.
import JSZip from "jszip";
import * as XLSX from "xlsx";
import { initDuckDB, openFile, buildLabels, labelFor } from "./engine.js";
import { buildOverview } from "./overview.js";
import { getMeta } from "./gtfs_meta.js";
import { referentialFromWorkbook, referentialFromText, checkZones, PROBLEM_LABEL, STATUS_LABEL, zoneExportRows, ZONE_EXPORT_COLS } from "./zones.js";
import { computeDrift } from "./drift.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, kids = []) => {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of [].concat(kids)) if (k != null) n.append(k);
  return n;
};
const SEV = { critical: ["CRITIQUE", "critical"], important: ["IMPORTANT", "important"], moderate: ["NOTABLE", "moderate"], ok: ["OK", "ok"] };
const sevBadge = (s) => el("span", { className: "badge b-" + SEV[s][1] }, [el("span", { className: "dot d-" + SEV[s][1] }), SEV[s][0]]);
const num = (v) => (v == null ? "—" : Number(v).toLocaleString("fr"));
const dec = (v) => (v == null ? "—" : Number(v).toLocaleString("fr", { maximumFractionDigits: 1 }));
// Couleur du sens de variation : rouge = B a plus de lignes que A, bleu = moins, rien si égal (0 %).
const deltaCls = (a, b) => (b > a ? "delta-pos" : b < a ? "delta-neg" : "");
const deltaClsN = (v) => (v > 0 ? "delta-pos" : v < 0 ? "delta-neg" : "");

let db = null, entriesA = null, entriesB = null, labels = { a: "A", b: "B" };
// noms associés aux identifiants (colonne « Libellé »), calculés une fois par comparaison et profil
let idLabels = null, idLabelsKey = null;
async function ensureLabels() {
  const key = profileUsed;
  if (idLabels && idLabelsKey === key) return idLabels;
  if (!db) db = await initDuckDB();
  idLabels = await buildLabels(db, entriesA, entriesB, key);
  idLabelsKey = key;
  return idLabels;
}
const srcLabel = (r) => (r.source ? (r.source === "a" ? labels.a : labels.b) : "");
const msgLine = (r) => [r.type, r.niveau, srcLabel(r), r.cle || "", labelFor(r.cle, idLabels), r.valeur_a || "", r.valeur_b || "", r.note || ""];
let handle = null, drift = null, ov = null;

// ---------- sélection de fichiers ----------
function wireDrop(side) {
  const drop = $("drop" + side), input = $("file" + side);
  const set = (f) => {
    input._file = f;
    $("fname" + side).textContent = f ? "Fichier sélectionné : " + f.name : "";
    $("prompt" + side).textContent = f ? f.name : "Glisser-déposer ou choisir un fichier";
  };
  drop.addEventListener("click", () => input.click());
  input.addEventListener("change", () => set(input.files[0]));
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) { input._file = f; set(f); } });
  return () => input._file || input.files[0];
}
const getA = wireDrop("A"), getB = wireDrop("B");

async function entries(file) {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const map = new Map();
  await Promise.all(Object.values(zip.files).filter((f) => !f.dir).map(async (f) => map.set(f.name, new Uint8Array(await f.async("arraybuffer")))));
  return map;
}

// ---------- file d'attente DuckDB ----------
// Le calcul des compteurs, le détail ouvert et les exports enregistrent les mêmes fichiers dans
// DuckDB : on les exécute l'un après l'autre.
let chain = Promise.resolve();
const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

// ---------- état de la comparaison ----------
let gen = 0;                 // incrémenté à chaque comparaison (arrête les calculs en cours)
let counts = new Map();      // fichier -> { add, del, mod, other, total }
let countsDone = false;
let profileUsed = "universal", profileText = "";
let refData = null;          // référentiel zones chargé (ou null)
let zonesRes = null;         // résultat du contrôle (ou null)
let activeTab = "vue", detailFile = null, showIdentical = false;

const OTHER_TYPES = ["Clé dupliquée", "Colonne manquante", "Fichier vide"];
function summarize(c) {
  const bt = (c && c.byType) || {};
  const add = bt.Ajout || 0, del = bt.Suppression || 0, mod = bt.Modification || 0;
  const total = Object.values(bt).reduce((n, v) => n + v, 0);
  return { add, del, mod, other: total - add - del - mod, total };
}

// ---------- comparaison ----------
async function run() {
  const fa = getA(), fb = getB();
  if (!fa || !fb) { $("status").innerHTML = ""; $("status").append(el("div", { className: "statusbox", textContent: "⚠️ Choisissez les deux fichiers ZIP." })); return; }
  labels = { a: ($("labelA").value || "").trim() || fa.name.replace(/\.zip$/i, ""), b: ($("labelB").value || "").trim() || fb.name.replace(/\.zip$/i, "") };
  files = { a: fa.name, b: fb.name };
  $("run").disabled = true;
  $("status").innerHTML = ""; $("status").append(el("div", { className: "statusbox", textContent: "⏳ Lecture des fichiers et comparaison…" }));
  const t0 = performance.now();
  const my = ++gen;
  try {
    [entriesA, entriesB] = await Promise.all([entries(fa), entries(fb)]);
    await serial(async () => { if (handle) { try { await handle.close(); } catch {} handle = null; } });
    drift = null; idLabels = null; counts = new Map(); countsDone = false; detailFile = null; detailSel = null; showIdentical = false;
    zFilter = { kind: "", problem: "", status: "" }; zOpen = new Set(); if ($("tlist")) $("paneDetail").innerHTML = "";
    profileUsed = $("profile").value; profileText = $("profile").selectedOptions[0].text;
    ov = buildOverview(entriesA, entriesB);
    elapsed = ((performance.now() - t0) / 1000).toFixed(1).replace(".", ",");
    runZones();
    $("status").innerHTML = "";
    $("formPanel").classList.add("hidden"); $("cancelEdit").classList.add("hidden");
    $("results").classList.remove("hidden");
    renderSumBar(); renderTabs(); showTab("vue");
    computeCounts(my);
  } catch (e) {
    $("status").innerHTML = ""; $("status").append(el("div", { className: "statusbox", textContent: "❌ " + (e && e.message ? e.message : e) }));
  } finally { $("run").disabled = false; }
}
let files = { a: "", b: "" }, elapsed = "";

// écarts de chaque table, de la plus petite à la plus grosse ; la synthèse se remplit au fil de l'eau
async function computeCounts(my) {
  const order = [...ov.tables].sort((x, y) => (x.aRows + x.bRows) - (y.aRows + y.bRows) || (x.file < y.file ? -1 : 1));
  for (const t of order) {
    if (my !== gen) return;
    await serial(async () => {
      if (my !== gen || counts.has(t.file)) return;
      if (handle && handle.file === t.file) { counts.set(t.file, summarize(handle.counts)); return; }
      if (!db) db = await initDuckDB();
      const h = await openFile(db, entriesA, entriesB, t.file, profileUsed);
      try { counts.set(t.file, summarize(h.counts)); } finally { await h.close(); }
    });
    if (my === gen) refresh();
  }
  if (my !== gen) return;
  countsDone = true;
  refresh();
}
// redessine ce qui dépend des compteurs sans toucher au détail ouvert
function refresh() {
  renderTabs();
  if (activeTab === "vue") renderVue();
  renderTableList();
}

// ---------- barre repliée ----------
function renderSumBar() {
  const bar = $("sumBar"); bar.innerHTML = ""; bar.classList.remove("hidden");
  const cell = (k, v, s) => el("div", { className: "cell" }, [el("span", { className: "k", textContent: k }), el("span", { className: "v", textContent: v }), s ? el("span", { className: "s", textContent: s }) : null]);
  const sep = () => el("div", { className: "sep" });
  const edit = el("button", { className: "btn-sec", textContent: "Modifier la comparaison" });
  edit.addEventListener("click", () => {
    const f = $("formPanel"); const open = f.classList.contains("hidden");
    f.classList.toggle("hidden", !open); $("cancelEdit").classList.toggle("hidden", !open);
    if (open) f.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  bar.append(cell("Source A", labels.a, files.a), el("span", { className: "muted", textContent: "→", "aria-hidden": "true" }), cell("Source B", labels.b, files.b), sep(),
    cell("Profil", profileText), sep(),
    cell("Référentiel zones", refData ? `${refData.name} · ${num(refData.codes.size)} codes` : "Aucun"),
    el("div", { style: "flex:1" }),
    el("span", { className: "muted", style: "font-size:.8rem", textContent: `Comparé en ${elapsed} s` }), edit);
}
$("cancelEdit").addEventListener("click", () => { $("formPanel").classList.add("hidden"); $("cancelEdit").classList.add("hidden"); });

// ---------- onglets principaux ----------
function changedFiles() {
  return ov.tables.filter((t) => !t.inA || !t.inB || (counts.get(t.file) || {}).total > 0);
}
function renderTabs() {
  const bar = $("mtabs"); bar.innerHTML = "";
  const tab = (key, text, badge) => {
    const b = el("button", { type: "button", className: "mtab" + (activeTab === key ? " active" : "") }, [text, badge]);
    b.addEventListener("click", () => showTab(key));
    return b;
  };
  const nChanged = countsDone ? changedFiles().length : null;
  const zBadge = zonesRes ? el("span", { className: "pill " + (zonesRes.summary.newCodes ? "p-new" : "p-amb"), textContent: num(zonesRes.summary.entries) }) : null;
  bar.append(tab("vue", "Vue d'ensemble"),
    tab("detail", "Détail par table", nChanged ? el("span", { className: "pill p-vio", textContent: num(nChanged) }) : null),
    tab("zones", "Zones tarifaires", zBadge));
  // export global : toutes les tables (+ zones si un référentiel est chargé)
  const gType = el("select", { id: "gType", "aria-label": "Type d'écart exporté" });
  TYPE_OPTS.forEach(([lbl], i) => gType.append(el("option", { value: i, textContent: i ? lbl : "Tous les écarts" })));
  const gX = el("button", { className: "btn-sec", id: "gXlsx", textContent: "Excel" });
  const gC = el("button", { className: "btn-sec", id: "gCsv", textContent: "CSV" });
  const go = async (fmt) => {
    gX.disabled = gC.disabled = true;
    try { await serial(() => exportAll(TYPE_OPTS[+gType.value][1], fmt, (m) => ($("gStatus").textContent = m))); }
    catch (e) { $("gStatus").textContent = "❌ " + (e && e.message ? e.message : e); }
    finally { gX.disabled = gC.disabled = false; }
  };
  gX.addEventListener("click", () => go("xlsx"));
  gC.addEventListener("click", () => go("csv"));
  const prev = $("gStatus") ? $("gStatus").textContent : "";
  bar.append(el("div", { className: "gexp" }, [el("span", { className: "muted", style: "font-size:.85rem", textContent: "Export global (toutes les tables)" }), gType, gX, gC]));
  if (!$("gStatusRow")) $("results").insertBefore(el("div", { id: "gStatusRow", className: "muted", style: "text-align:right;margin:-8px 0 8px;font-size:.85rem" }, el("span", { id: "gStatus" })), $("paneVue"));
  $("gStatus").textContent = prev;
}
function showTab(key) {
  activeTab = key;
  for (const [k, id] of [["vue", "paneVue"], ["detail", "paneDetail"], ["zones", "paneZones"]]) $(id).classList.toggle("hidden", k !== key);
  renderTabs();
  if (key === "vue") renderVue();
  if (key === "detail") { renderDetailPane(); }
  if (key === "zones") renderZones();
}

// ---------- vue d'ensemble ----------
function kpi(n, nCls, title, sub, warm) {
  return el("div", { className: "kpi" + (warm ? " warm" : "") }, [
    el("div", { className: "top" }, [el("span", { className: "n " + nCls, textContent: n }), el("span", { className: "t", textContent: title })]),
    el("div", { className: "sub" }, sub)]);
}
function renderVue() {
  const root = $("paneVue"); root.innerHTML = "";
  const panel = el("div", { className: "panel" }); root.append(panel);
  const done = counts.size, all = ov.tables.length;
  const tot = { add: 0, del: 0, mod: 0, other: 0, total: 0 };
  for (const c of counts.values()) for (const k in tot) tot[k] += c[k];
  const changed = changedFiles();
  const structural = ov.addedFiles.length + ov.removedFiles.length;

  // statut global
  const head = el("div", { style: "display:flex;align-items:center;gap:.7rem;margin-bottom:14px;flex-wrap:wrap" });
  if (!countsDone) head.append(el("span", { id: "gstat", className: "pill p-grey", textContent: `Calcul des écarts… ${done}/${all} tables` }));
  else if (changed.length || structural) head.append(el("span", { id: "gstat", className: "pill p-vio", textContent: "● Modifié" }));
  else head.append(el("span", { id: "gstat", className: "pill p-add", textContent: "● Identique" }));
  head.append(el("span", { style: "font-weight:700;font-size:1.05rem", textContent: labels.a + " → " + labels.b }));
  panel.append(head);

  // indicateurs
  const subEcarts = [el("span", { className: tot.add ? "c-add" : "", textContent: `${num(tot.add)} ajout${tot.add > 1 ? "s" : ""}` }), " · ",
    el("span", { className: tot.del ? "c-del" : "", textContent: `${num(tot.del)} suppression${tot.del > 1 ? "s" : ""}` }), " · ",
    el("span", { className: tot.mod ? "c-vio" : "", style: tot.mod ? "font-weight:700" : "", textContent: `${num(tot.mod)} modification${tot.mod > 1 ? "s" : ""}` })];
  if (tot.other) subEcarts.push(" · ", el("span", { textContent: `${num(tot.other)} contrôle${tot.other > 1 ? "s" : ""} (clés dupliquées, colonnes)` }));
  if (!countsDone) subEcarts.push(el("span", { className: "muted", textContent: " — calcul en cours" }));
  const nCommon = ov.common.length;
  const changedCommon = changed.filter((t) => t.inA && t.inB).length;
  const nAdd = ov.addedFiles.length, nRem = ov.removedFiles.length;
  const structTxt = structural ? [nAdd ? `${nAdd} ajoutée${nAdd > 1 ? "s" : ""} dans B` : null, nRem ? `${nRem} absente${nRem > 1 ? "s" : ""} de B` : null].filter(Boolean).join(", ") : "aucune ajoutée ni retirée";
  const subTables = [`sur ${num(nCommon)} table${nCommon > 1 ? "s" : ""} commune${nCommon > 1 ? "s" : ""} · ${structTxt}`];
  let zCard;
  if (zonesRes) {
    const s = zonesRes.summary;
    zCard = kpi(num(s.entries), "c-amb", "avertissement" + (s.entries > 1 ? "s" : "") + " zones",
      [s.newCodes ? el("b", { className: "c-amb", textContent: `${s.newCodes} code${s.newCodes > 1 ? "s" : ""} nouveau${s.newCodes > 1 ? "x" : ""} dans B` }) : "aucun nouveau dans B", ` · ${s.codes} code${s.codes > 1 ? "s" : ""} à corriger`], true);
  } else {
    const link = el("a", { className: "link", textContent: "Charger un référentiel" });
    link.addEventListener("click", () => showTab("zones"));
    zCard = kpi("—", "c-zero", "zones tarifaires", ["Aucun référentiel chargé · ", link]);
  }
  panel.append(el("div", { className: "kpis" }, [
    kpi(countsDone || tot.total ? num(tot.total) : "…", tot.total ? "c-vio" : "", "écart" + (tot.total > 1 ? "s" : ""), subEcarts),
    kpi(countsDone ? num(changedCommon) : "…", changedCommon ? "c-vio" : "", "table" + (changedCommon > 1 ? "s modifiées" : " modifiée"), subTables),
    zCard]));

  // tables : modifiées d'abord (par nombre d'écarts), identiques regroupées
  const rowsChanged = [], rowsSame = [], rowsPending = [];
  for (const t of ov.tables) {
    const c = counts.get(t.file);
    if (!t.inA || !t.inB || (c && c.total > 0)) rowsChanged.push(t);
    else if (c) rowsSame.push(t);
    else rowsPending.push(t);
  }
  rowsChanged.sort((x, y) => ((counts.get(y.file) || {}).total || 0) - ((counts.get(x.file) || {}).total || 0));
  const tbl = el("table");
  tbl.append(el("thead", {}, el("tr", {}, ["Table", "Ajouts", "Suppressions", "Modifications", "Contrôles", "Δ lignes", "Statut"].map((h, i) => el("th", { className: i && i < 6 ? "num" : "", textContent: h })))));
  const tb = el("tbody");
  const n0 = (v, cls) => el("td", { className: "num " + (v ? cls : "c-zero"), style: v && cls === "c-vio" ? "font-weight:700" : "", textContent: num(v) });
  const link = (f) => { const a = el("a", { className: "link mono", textContent: f }); a.addEventListener("click", () => openTable(f)); return a; };
  const pct = (t) => t.inA && t.inB ? el("td", { className: "num " + deltaCls(t.aRows, t.bRows), textContent: (t.pctRowsChange > 0 ? "+" : "") + t.pctRowsChange + " %" }) : el("td", { className: "num muted", textContent: "—" });
  for (const t of rowsChanged) {
    const c = counts.get(t.file);
    const status = !t.inB ? el("span", { className: "pill p-del", textContent: "Absente de B" }) : !t.inA ? el("span", { className: "pill p-add", textContent: "Ajoutée dans B" }) : el("span", { className: "pill p-vio", textContent: "Modifiée" });
    tb.append(el("tr", {}, [el("td", {}, link(t.file)), ...(c ? [n0(c.add, "c-add"), n0(c.del, "c-del"), n0(c.mod, "c-vio"), n0(c.other, "")] : [el("td", { colSpan: 4, className: "muted", textContent: "calcul…" })]), pct(t), el("td", {}, status)]));
  }
  for (const t of rowsPending) tb.append(el("tr", {}, [el("td", {}, link(t.file)), el("td", { colSpan: 4, className: "muted", textContent: "calcul…" }), pct(t), el("td", {}, el("span", { className: "pill p-grey", textContent: "…" }))]));
  if (rowsSame.length) {
    if (showIdentical) {
      for (const t of rowsSame) tb.append(el("tr", {}, [el("td", {}, link(t.file)), n0(0), n0(0), n0(0), n0(0), pct(t), el("td", {}, el("span", { className: "pill p-add", textContent: "Identique" }))]));
    }
    const tog = el("a", { className: "link", textContent: showIdentical ? "masquer" : "afficher" });
    tog.addEventListener("click", () => { showIdentical = !showIdentical; renderVue(); });
    tb.append(el("tr", { style: "background:#fafbfc" }, el("td", { colSpan: 7 }, [el("span", { className: "pill p-add", textContent: "Identiques" }), "  ",
      `${rowsSame.length} table${rowsSame.length > 1 ? "s" : ""} sans écart : ${rowsSame.map((t) => t.file.replace(/\.txt$/, "")).join(", ")} · `, tog])));
  }
  tbl.append(tb); panel.append(el("div", { className: "scroll" }, tbl));

  // variations volumétriques fortes (sévérité de la dérive)
  const vol = ov.tables.filter((t) => t.severity !== "ok" && t.inA && t.inB);
  if (vol.length) {
    panel.append(el("h3", { textContent: "⚠ Variations de volume", style: "margin-top:1rem" }));
    const box = el("div", { className: "vol" });
    for (const t of vol) box.append(el("div", { className: "row " + t.severity },
      `• ${t.file} ${t.pctRowsChange > 0 ? "+" : ""}${t.pctRowsChange} % (${num(t.aRows)} → ${num(t.bRows)} lignes)`));
    panel.append(box);
  }

  // aperçu : la table la plus modifiée
  const top = rowsChanged.find((t) => t.inA && t.inB && counts.get(t.file));
  if (top) root.append(previewPanel(top.file));
}
function previewPanel(file) {
  const p = el("div", { className: "panel" });
  const go = el("a", { className: "link", style: "font-weight:600;text-decoration:none", textContent: "Voir le détail de la table →" });
  go.addEventListener("click", () => openTable(file));
  p.append(el("div", { style: "display:flex;align-items:center;gap:12px;margin-bottom:10px" }, [el("h3", { style: "margin:0" }, ["Aperçu des écarts : ", el("span", { className: "mono", textContent: file })]), el("div", { style: "flex:1" }), go]));
  const body = el("div", { className: "muted", textContent: "Chargement…" }); p.append(body);
  serial(async () => {
    if (!db) db = await initDuckDB();
    const h = handle && handle.file === file ? handle : await openFile(db, entriesA, entriesB, file, profileUsed);
    try {
      await ensureLabels();
      const { total, rows } = await h.messagesPage({}, 0, 5);
      body.className = ""; body.innerHTML = "";
      body.append(msgTable(rows.map((r) => [typePill(r.type), el("span", { className: "mono pre", textContent: r.cle || "" }), labelFor(r.cle, idLabels), el("span", { className: "mono pre", textContent: r.valeur_a || "" }), el("span", { className: "mono pre c-vio", textContent: r.valeur_b || "" })]),
        ["Type", "Clé", "Libellé", "Valeur " + labels.a, "Valeur " + labels.b]));
      if (total > rows.length) body.append(el("div", { className: "muted", style: "margin-top:6px", textContent: `5 premiers sur ${num(total)}` }));
    } finally { if (h !== handle) await h.close(); }
  }).catch((e) => { body.textContent = "❌ " + (e && e.message ? e.message : e); });
  return p;
}
function typePill(t) {
  const cls = t === "Ajout" ? "p-add" : t === "Suppression" ? "p-del" : t === "Modification" ? "p-vio" : "p-grey";
  return el("span", { className: "pill " + cls, textContent: t });
}
function msgTable(rows, headers) {
  const t = el("table");
  t.append(el("thead", {}, el("tr", {}, headers.map((x) => el("th", { textContent: x })))));
  const b = el("tbody");
  for (const r of rows) b.append(el("tr", {}, r.map((c) => el("td", {}, c))));
  t.append(b);
  return el("div", { className: "scroll" }, t);
}

// ---------- zones tarifaires ----------
async function loadReferential(file) {
  const buf = await file.arrayBuffer();
  if (/\.xlsx?$/i.test(file.name)) return referentialFromWorkbook(file.name, XLSX, XLSX.read(buf, { type: "array" }));
  return referentialFromText(file.name, new TextDecoder("utf-8").decode(buf));
}
function refSummary(r) {
  const bits = [`${num(r.codes.size)} codes lus en texte`, `${r.dup} doublon${r.dup > 1 ? "s" : ""}`];
  bits.push(r.numeric ? `⚠ ${r.numeric} code${r.numeric > 1 ? "s" : ""} au format Nombre (lus tels qu'Excel les affiche : vérifiez les zéros en tête)` : "0 code au format Nombre");
  if (r.header) bits.push(`en-tête « ${r.header} » ignoré`);
  return bits.join(" · ");
}
async function setReferential(file) {
  try {
    const r = await loadReferential(file);
    if (!r.codes.size) throw new Error("aucun code trouvé dans la première colonne de " + file.name);
    refData = r;
    $("refInfo").textContent = "✅ " + r.name + " : " + refSummary(r);
  } catch (e) {
    refData = null;
    $("refInfo").textContent = "❌ " + (e && e.message ? e.message : e);
  }
  if (ov) { runZones(); renderSumBar(); renderTabs(); if (activeTab === "vue") renderVue(); if (activeTab === "zones") renderZones(); }
}
$("refFile").addEventListener("change", () => { const f = $("refFile").files[0]; if (f) setReferential(f); });
function clearReferential() {
  refData = null; zonesRes = null; $("refFile").value = ""; $("refInfo").textContent = "";
  if (ov) { renderSumBar(); renderTabs(); renderZones(); }
}
function runZones() {
  zonesRes = refData && entriesB ? checkZones(entriesA.get("stops.txt") || null, entriesB.get("stops.txt") || null, refData) : null;
}

let zFilter = { kind: "", problem: "", status: "" }, zOpen = new Set();
function renderZones() {
  const root = $("paneZones"); root.innerHTML = "";
  const panel = el("div", { className: "panel" }); root.append(panel);
  const picker = el("input", { type: "file", accept: ".xlsx,.xls,.csv,.txt", className: "hidden" });
  picker.addEventListener("change", () => { const f = picker.files[0]; if (f) setReferential(f); });
  panel.append(picker);
  if (!refData) {
    const dz = el("div", { className: "dz" }, [el("button", { className: "btn", textContent: "Charger un référentiel" }), el("span", { className: "muted", textContent: "ou déposez le fichier ici" })]);
    dz.querySelector("button").addEventListener("click", () => picker.click());
    dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
    dz.addEventListener("dragleave", () => dz.classList.remove("over"));
    dz.addEventListener("drop", (e) => { e.preventDefault(); dz.classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) setReferential(f); });
    panel.append(el("div", { className: "empty" }, [
      el("h2", { style: "margin:0", textContent: "Contrôler les zone_id avec un référentiel" }),
      el("p", { className: "muted", style: "margin:0;max-width:640px;line-height:1.6", textContent: "Chargez la liste des zones tarifaires : un fichier .xlsx ou .csv avec les codes sur la première colonne. Les zone_id de stops.txt des deux sources sont comparés à cette liste, sans relancer la comparaison. Les codes sont lus en texte : les zéros en tête sont conservés." }),
      dz,
      el("p", { className: "muted", style: "margin:0;font-size:.85rem", textContent: "Le référentiel est optionnel. Il peut aussi être choisi avant la comparaison, dans « Modifier la comparaison »." }),
      $("refInfo").textContent.startsWith("❌") ? el("div", { className: "statusbox", textContent: $("refInfo").textContent }) : null]));
    return;
  }
  // référentiel chargé
  const change = el("button", { className: "btn-sec", textContent: "Changer de fichier" });
  change.addEventListener("click", () => picker.click());
  const rm = el("button", { className: "btn-sec", style: "color:#4b5563;border-color:#d6dde7", textContent: "Retirer" });
  rm.addEventListener("click", clearReferential);
  panel.append(el("div", { className: "refbox" }, [
    el("div", { style: "flex:1;min-width:240px" }, [el("div", { style: "font-weight:700", textContent: refData.name }), el("div", { className: "muted", style: "font-size:.85rem", textContent: refSummary(refData) })]),
    change, rm]));
  const z = zonesRes;
  const missing = [];
  if (!z.b) missing.push(`${labels.b} n'a pas de stops.txt`);
  else if (!z.b.hasZone) missing.push(`stops.txt de ${labels.b} n'a pas de colonne zone_id`);
  if (!z.a) missing.push(`${labels.a} n'a pas de stops.txt`);
  else if (!z.a.hasZone) missing.push(`stops.txt de ${labels.a} n'a pas de colonne zone_id : les statuts « déjà dans A » ne sont pas disponibles`);
  if (missing.length) panel.append(el("div", { className: "statusbox", style: "background:var(--amb-soft);border-color:var(--amb-line);color:var(--amb)", textContent: "⚠ " + missing.join(" · ") }));

  const s = z.summary;
  const bp = s.byProblem;
  const probTxt = [bp.hors ? `${bp.hors} hors référentiel` : null, bp.espace ? `${bp.espace} avec une espace en trop` : null, bp.vide ? `${bp.vide} vide${bp.vide > 1 ? "s" : ""}` : null].filter(Boolean).join(" · ") || "aucun";
  const KORD = ["Arrêt", "Gare", "Entrée", "Nœud", "Zone d'embarquement"];
  const kinds = Object.entries(s.kinds).sort((x, y) => KORD.indexOf(x[0]) - KORD.indexOf(y[0])).map(([k, n]) => `${n} ${k.toLowerCase()}${n > 1 && !k.endsWith("s") ? "s" : ""}`).join(", ");
  panel.append(el("div", { className: "kpis", style: "margin-top:16px" }, [
    kpi(num(s.codes), s.codes ? "c-amb" : "c-add", s.codes > 1 ? "codes à corriger" : "code à corriger", probTxt, s.codes > 0),
    kpi(num(s.entries), s.entries ? "c-amb" : "c-add", "entrée" + (s.entries > 1 ? "s" : "") + " de stops.txt", `sur ${num(z.b ? z.b.rows : 0)} contrôlées dans ${labels.b}${kinds ? " · " + kinds : ""}`, s.entries > 0),
    kpi(num(s.newCodes), s.newCodes ? "c-amb" : "", s.newCodes > 1 ? "nouveaux dans B" : "nouveau dans B", `absent${s.newCodes > 1 ? "s" : ""} des anomalies de ${labels.a} · ${s.fixedCodes} corrigé${s.fixedCodes > 1 ? "s" : ""} depuis ${labels.a}`, s.newCodes > 0)]));

  if (!z.groups.length) {
    panel.append(el("div", { className: "statusbox", style: "background:var(--add-bg);border-color:#bbe5c8;color:#166534", textContent: `✅ Tous les zone_id de ${labels.b} sont dans le référentiel.` }));
    return;
  }
  // filtres
  const kindsAll = [...new Set(z.groups.flatMap((g) => g.items.map((a) => a.kind)))];
  const mkSel = (key, opts) => {
    const s2 = el("select");
    for (const [v, t] of opts) s2.append(el("option", { value: v, textContent: t, selected: zFilter[key] === v }));
    s2.addEventListener("change", () => { zFilter[key] = s2.value; renderZones(); });
    return s2;
  };
  const cnt = (f) => z.groups.filter((g) => g.status !== "corrige").reduce((n, g) => n + g.items.filter(f).length, 0);
  const ngr = (f) => z.groups.filter(f).length;
  const xb = el("button", { className: "btn-sec", textContent: "Excel" }), cb = el("button", { className: "btn-sec", textContent: "CSV" });
  xb.addEventListener("click", () => exportZones("xlsx")); cb.addEventListener("click", () => exportZones("csv"));
  panel.append(el("div", { className: "toolbar" }, [
    el("div", { className: "fld" }, [el("label", { textContent: "Type d'arrêt" }), mkSel("kind", [["", `Tous (${cnt(() => true)})`], ...kindsAll.map((k) => [k, `${k}s (${cnt((a) => a.kind === k)})`])])]),
    el("div", { className: "fld" }, [el("label", { textContent: "Problème" }), mkSel("problem", [["", `Tous`], ["hors", `Hors référentiel (${ngr((g) => g.problem === "hors" && g.status !== "corrige")})`], ["espace", `Espace en trop (${ngr((g) => g.problem === "espace" && g.status !== "corrige")})`], ["vide", `Vide (${ngr((g) => g.problem === "vide" && g.status !== "corrige")})`]])]),
    el("div", { className: "fld" }, [el("label", { textContent: "Statut" }), mkSel("status", [["", "Tous"], ["nouveau", `Nouveau dans B (${ngr((g) => g.status === "nouveau")})`], ["deja", `Déjà dans A (${ngr((g) => g.status === "deja")})`], ["corrige", `Corrigé dans B (${ngr((g) => g.status === "corrige")})`]])]),
    el("div", { className: "fld sm", style: "display:flex;gap:8px;align-items:center" }, [el("span", { className: "muted", style: "font-size:.85rem;white-space:nowrap", textContent: "Exporter ces avertissements" }), xb, cb])]));

  const tbl = el("table");
  tbl.append(el("thead", {}, el("tr", {}, ["", "zone_id", "Problème", "Entrées", "Libellés", "Statut"].map((h) => el("th", { textContent: h })))));
  const tb = el("tbody");
  let shown = 0;
  for (const g of z.groups) {
    if (zFilter.problem && g.problem !== zFilter.problem) continue;
    if (zFilter.status && g.status !== zFilter.status) continue;
    const items = zFilter.kind ? g.items.filter((a) => a.kind === zFilter.kind) : g.items;
    if (!items.length) continue;
    shown++;
    const open = zOpen.has(g.zone);
    const tw = el("td", { className: "twist", textContent: open ? "▾" : "▸", title: open ? "Replier" : "Voir les arrêts" });
    const zc = el("td", { className: "mono", style: "font-weight:700" }, [g.trimmed === "" ? el("span", { className: "muted", textContent: "(vide)" }) : g.zone.trim()]);
    if (g.space) zc.append(el("span", { className: "space-mark", title: "espace en trop", textContent: "␣" }));
    const st = g.status === "nouveau" ? el("span", { className: "pill p-new", textContent: STATUS_LABEL.nouveau })
      : el("span", { className: "muted", textContent: STATUS_LABEL[g.status] + (g.status === "deja" && g.countA !== g.items.length ? ` (${g.countA} entrée${g.countA > 1 ? "s" : ""})` : "") });
    const names = g.names.slice(0, 3).join(", ") + (g.names.length > 3 ? ` … (+${g.names.length - 3})` : "");
    const tr = el("tr", { className: "click", style: g.status === "corrige" ? "opacity:.75" : "" }, [tw, zc, el("td", { textContent: PROBLEM_LABEL[g.problem] }),
      el("td", { className: "muted", textContent: g.entries }), el("td", { textContent: names }), el("td", {}, st)]);
    tr.addEventListener("click", () => { if (open) zOpen.delete(g.zone); else zOpen.add(g.zone); renderZones(); });
    tb.append(tr);
    if (open) for (const a of items) tb.append(el("tr", { className: "sub" }, [el("td"), el("td", { className: "mono", textContent: a.stop_id }), el("td"), el("td", { textContent: a.kind }), el("td", { textContent: a.stop_name }), el("td")]));
  }
  if (!shown) tb.append(el("tr", {}, el("td", { colSpan: 6, className: "muted", textContent: "Aucun avertissement pour ces filtres." })));
  tbl.append(tb); panel.append(el("div", { className: "scroll" }, tbl));
}
function exportZones(fmt) {
  const rows = zoneExportRows(zonesRes, labels);
  const base = `zones_tarifaires_${labels.a}_vs_${labels.b}`.replace(/[^\w.-]+/g, "_");
  if (fmt === "xlsx") {
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, zoneSheet(rows), "Zones tarifaires");
    XLSX.writeFile(wb, base + ".xlsx", { compression: true });
  } else download(csv([ZONE_EXPORT_COLS, ...rows]), base + ".csv");
}
function zoneSheet(rows) {
  const ws = XLSX.utils.aoa_to_sheet([ZONE_EXPORT_COLS, ...rows]);
  ws["!cols"] = [12, 18, 16, 22, 22, 36, 10].map((wch) => ({ wch }));
  ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: ZONE_EXPORT_COLS.length - 1 } }) };
  // zone_id en texte, pour garder les zéros en tête à l'ouverture
  for (let r = 1; r <= rows.length; r++) { const c = ws[XLSX.utils.encode_cell({ r, c: 0 })]; if (c) { c.t = "s"; c.z = "@"; } }
  return ws;
}

// ---------- détail par table ----------
const ANALYSES = [
  ["trips_by_route_delta", "Trajets par ligne (Δ)"], ["stop_times_by_route_delta", "Horaires par ligne (Δ)"],
  ["routes_field_diffs", "Lignes — champs modifiés"], ["stops_missing_b_not_in_a", "Arrêts B absents de A"],
  ["stops_missing_a_not_in_b", "Arrêts A absents de B"], ["stops_stats", "Stats arrêts"],
  ["calendar_stats", "Stats calendriers"], ["shapes_stats", "Stats tracés"],
];

// colonne de gauche : tables (écarts) puis analyses de dérive ; à droite, le détail
let detailSel = null; // "file:<nom>" ou "an:<clé>"
function renderDetailPane() {
  const root = $("paneDetail");
  if (!$("tlist")) {
    root.innerHTML = "";
    root.append(el("div", { className: "dlayout" }, [el("div", { className: "panel tlist", id: "tlist" }), el("div", { className: "panel", id: "detailBody" })]));
  }
  if (!detailSel) {
    const ch = changedFiles().filter((t) => t.inA && t.inB).sort((x, y) => ((counts.get(y.file) || {}).total || 0) - ((counts.get(x.file) || {}).total || 0));
    const first = ch[0] || ov.tables[0];
    if (first) detailSel = "file:" + first.file;
  }
  renderTableList();
  if (detailSel && detailSel.startsWith("an:")) renderAnalysis(detailSel.slice(3));
  else if (detailSel) openDetail(detailSel.slice(5));
}
function renderTableList() {
  const box = $("tlist"); if (!box) return;
  box.innerHTML = "";
  box.append(el("div", { className: "h", textContent: "Tables · écarts" }));
  const ord = [...ov.tables].sort((x, y) => ((counts.get(y.file) || {}).total || 0) - ((counts.get(x.file) || {}).total || 0) || (x.file < y.file ? -1 : 1));
  for (const t of ord) {
    const c = counts.get(t.file);
    const tag = !t.inB ? "absente" : !t.inA ? "ajoutée" : c ? num(c.total) : "…";
    const zero = c && c.total === 0 && t.inA && t.inB;
    const a = el("a", { className: "mono" + (detailSel === "file:" + t.file ? " sel" : "") + (zero ? " zero" : "") }, [el("span", { textContent: t.file }), el("span", { className: zero ? "c-zero" : "", style: zero ? "" : "font-weight:700", textContent: tag })]);
    a.addEventListener("click", () => { detailSel = "file:" + t.file; renderTableList(); openDetail(t.file); });
    box.append(a);
  }
  box.append(el("div", { className: "h", style: "margin-top:10px", textContent: "Analyses de dérive" }));
  for (const [k, lbl] of ANALYSES) {
    const a = el("a", { className: detailSel === "an:" + k ? "sel zero" : "", textContent: lbl });
    a.addEventListener("click", () => { detailSel = "an:" + k; renderTableList(); renderAnalysis(k); });
    box.append(a);
  }
}
function openTable(file) { detailSel = "file:" + file; showTab("detail"); window.scrollTo({ top: 0, behavior: "smooth" }); }

async function openDetail(file) {
  const body = $("detailBody"); if (!body) return;
  body.innerHTML = "";
  body.append(el("div", { className: "muted", textContent: "Calcul du diff… (le premier affichage d'une grosse table peut prendre un moment)" }));
  try {
    const h = await serial(async () => {
      if (handle && handle.file === file) return handle;
      if (handle) { try { await handle.close(); } catch {} handle = null; }
      if (!db) db = await initDuckDB();
      handle = await openFile(db, entriesA, entriesB, file, profileUsed);
      if (!counts.has(file)) counts.set(file, summarize(handle.counts));
      await ensureLabels();
      return handle;
    });
    if (detailSel !== "file:" + file) return; // une autre table a été choisie entre-temps
    renderDetail($("detailBody"), h);
  } catch (e) { body.innerHTML = ""; body.append(el("div", { className: "statusbox", textContent: "❌ " + (e && e.message ? e.message : e) })); }
}

function renderDetail(body, h) {
  body.innerHTML = "";
  const meta = getMeta(h.file);
  // carte métadonnées
  const card = el("div", { className: "metacard" });
  const cs = summarize(h.counts);
  card.append(el("div", { style: "font-weight:700;font-size:1.05rem;display:flex;align-items:center;gap:.5rem;flex-wrap:wrap" }, [el("span", { className: "mono", textContent: h.file }), el("span", { className: "chip", style: "margin-left:0", textContent: meta.label }),
    cs.total ? el("span", { className: "pill p-vio", textContent: [cs.add && `${num(cs.add)} ajout${cs.add > 1 ? "s" : ""}`, cs.del && `${num(cs.del)} suppression${cs.del > 1 ? "s" : ""}`, cs.mod && `${num(cs.mod)} modification${cs.mod > 1 ? "s" : ""}`, cs.other && `${num(cs.other)} contrôle${cs.other > 1 ? "s" : ""}`].filter(Boolean).join(" · ") }) : el("span", { className: "pill p-add", textContent: "Identique" })]));
  card.append(el("div", { className: "muted", style: "margin-top:.3rem", textContent: meta.description }));
  card.append(el("div", { className: "kv" }, [el("b", { textContent: "Clé : " }), el("span", { className: "mono chip", textContent: meta.key }),
    meta.sensitive && meta.sensitive.length ? el("span", {}, [el("b", { textContent: "   Champs sensibles : " }), el("span", { className: "mono", textContent: meta.sensitive.join(", ") })]) : null]));
  const t = ov.tables.find((x) => x.file === h.file) || {};
  card.append(el("div", { className: "kv muted" }, [
    `${labels.a} : ${num(t.aRows)} lignes   ${labels.b} : ${num(t.bRows)} lignes   `,
    t.inA && t.inB ? el("b", { className: deltaCls(t.aRows, t.bRows), textContent: (t.pctRowsChange > 0 ? "+" : "") + t.pctRowsChange + " %" }) : el("b", { textContent: t.inA ? "fichier absent de B" : "fichier ajouté" })]));
  if (h.keyDiff) {
    const k = h.keyDiff;
    const line = [el("b", { textContent: "Identifiants : " }), `${num(k.common)} communs · ${num(k.added)} ajoutés (B) · ${num(k.removed)} supprimés (A)`];
    if (k.a_collisions || k.b_collisions) line.push(el("span", { className: "delta-pos", textContent: `   collisions A:${k.a_collisions} / B:${k.b_collisions}` }));
    card.append(el("div", { className: "kv muted" }, line));
  }
  const cols = h.head.filter((m) => m.target === "column");
  if (cols.length) card.append(el("div", { className: "kv", style: "color:var(--crit-fg)" },
    cols.map((m) => (m.action === "add" ? "+ " : "− ") + "Colonne " + (m.action === "add" ? "ajoutée dans B" : "absente dans B") + " : " + m.identifier.column).join("   ")));
  card.append(el("div", { className: "interp" }, [el("b", { textContent: "À savoir : " }), meta.interpretation]));
  body.append(card);

  // onglets
  const tabs = el("div", { className: "tabs" });
  const paneE = el("div"), paneD = el("div", { className: "hidden" });
  const tE = el("div", { className: "tab active", textContent: `Écarts (${num(cs.total)})` });
  const tD = el("div", { className: "tab", textContent: "Données" });
  tE.addEventListener("click", () => { tE.classList.add("active"); tD.classList.remove("active"); paneE.classList.remove("hidden"); paneD.classList.add("hidden"); });
  tD.addEventListener("click", () => { tD.classList.add("active"); tE.classList.remove("active"); paneD.classList.remove("hidden"); paneE.classList.add("hidden"); if (!paneD._init) { paneD._init = 1; renderData(paneD, h); } });
  tabs.append(tE, tD); body.append(tabs, paneE, paneD);
  renderEcarts(paneE, h);
}

// ---------- onglet Écarts ----------
const TYPE_OPTS = [["Tous", null], ["Ajout", ["Ajout"]], ["Suppression", ["Suppression"]], ["Modification", ["Modification"]],
  ["Clés dupliquées", ["Clé dupliquée"]], ["Validation (colonnes/fichiers)", ["Colonne manquante", "Fichier vide"]]];

function renderEcarts(pane, h) {
  pane.innerHTML = "";
  pane.append(el("div", { className: "muted", style: "margin-top:.6rem", textContent:
    "Lignes ajoutées, supprimées ou modifiées (champ par champ), appariées par la clé GTFS avec la normalisation du profil." }));
  let types = null, source = null, offset = 0;
  const bar = el("div", { className: "toolbar" });
  const typeSel = el("select");
  TYPE_OPTS.forEach(([lbl], i) => typeSel.append(el("option", { value: i, textContent: lbl })));
  const srcSel = el("select");
  [["Les deux sources", ""], [labels.a, "a"], [labels.b, "b"]].forEach(([lbl, v]) => srcSel.append(el("option", { value: v, textContent: lbl })));
  const xlsBtn = el("button", { className: "btn-sec", textContent: "Excel" });
  const csvBtn = el("button", { className: "btn-sec", textContent: "CSV" });
  bar.append(el("div", { className: "fld" }, [el("label", { textContent: "Type" }), typeSel]),
    el("div", { className: "fld" }, [el("label", { textContent: "Source" }), srcSel]),
    el("div", { className: "fld sm", style: "display:flex;gap:8px;align-items:center" }, [el("span", { className: "muted", style: "font-size:.85rem;white-space:nowrap", textContent: "Exporter cette table" }), xlsBtn, csvBtn]));
  pane.append(bar);
  const summary = el("div", { style: "font-weight:600;margin:.3rem 0" });
  const tableWrap = el("div"); const pagerWrap = el("div");
  pane.append(summary, tableWrap, pagerWrap);

  const c = h.counts;
  const load = async () => {
    const { total, rows } = await serial(() => h.messagesPage({ types, source }, offset, 100));
    summary.textContent = `${h.file} : ${num(c.byType.Ajout || 0)} ajout(s), ${num(c.byType.Suppression || 0)} suppression(s), ${num(c.byType.Modification || 0)} modification(s) — ${num(total)} résultat(s) pour ce filtre`;
    tableWrap.innerHTML = ""; pagerWrap.innerHTML = "";
    const t = el("table");
    t.append(el("thead", {}, el("tr", {}, COLS_MSG.map((x) => el("th", { textContent: x })))));
    const b = el("tbody");
    for (const r of rows) b.append(el("tr", {}, [
      el("td", {}, typePill(r.type)), el("td", { textContent: r.niveau }), el("td", { textContent: r.source ? (r.source === "a" ? labels.a : labels.b) : "" }),
      el("td", { className: "mono pre", textContent: r.cle || "" }), el("td", { textContent: labelFor(r.cle, idLabels) }),
      el("td", { className: "mono pre", textContent: r.valeur_a || "" }),
      el("td", { className: "mono pre", textContent: r.valeur_b || "" }), el("td", { className: "muted", textContent: r.note || "" })]));
    t.append(b); tableWrap.append(el("div", { className: "scroll" }, t));
    pagerWrap.append(pager(total, offset, 100, (o) => { offset = o; load(); }));
  };
  typeSel.addEventListener("change", () => { types = TYPE_OPTS[+typeSel.value][1]; offset = 0; load(); });
  srcSel.addEventListener("change", () => { source = srcSel.value || null; offset = 0; load(); });
  xlsBtn.addEventListener("click", () => serial(() => exportMessages(h, { types, source }, "xlsx")));
  csvBtn.addEventListener("click", () => serial(() => exportMessages(h, { types, source }, "csv")));
  load();
}

// ---------- onglet Données ----------
function renderData(pane, h) {
  pane.innerHTML = "";
  let side = h.inA ? "a" : "b", pageSize = 100, offset = 0;
  let q = null, col = null, val = null, sortCol = null, dir = "asc";
  const top = el("div", { className: "toolbar" });
  const srcRadio = el("div", {}, [el("label", { textContent: "Source affichée" }),
    el("div", {}, [labels.a, labels.b].map((lbl, i) => {
      const id = "ds" + i;
      const r = el("input", { type: "radio", name: "dside", id, value: i === 0 ? "a" : "b", checked: (i === 0) === (side === "a") });
      r.addEventListener("change", () => { side = r.value; offset = 0; load(); });
      return el("span", { style: "margin-right:1rem" }, [r, " ", el("label", { htmlFor: id, style: "display:inline", textContent: " " + lbl })]);
    }))]);
  const sizeSel = el("select");
  [50, 100, 200].forEach((n) => sizeSel.append(el("option", { value: n, textContent: n, selected: n === 100 })));
  sizeSel.addEventListener("change", () => { pageSize = +sizeSel.value; offset = 0; load(); });
  top.append(srcRadio, el("div", { className: "fld sm" }, [el("label", { textContent: "Lignes/page" }), sizeSel]));
  pane.append(top);

  const fb = el("div", { className: "filterbar" });
  const gInput = el("input", { type: "text", placeholder: "Rechercher dans toutes les colonnes…", style: "min-width:220px" });
  const colSel = el("select", { style: "min-width:150px" });
  const valInput = el("input", { type: "text", placeholder: "Valeur…", style: "min-width:140px" });
  const sortSel = el("select", { style: "min-width:150px" });
  const dirSel = el("select"); dirSel.append(el("option", { value: "asc", textContent: "↑ Croissant" }), el("option", { value: "desc", textContent: "↓ Décroissant" }));
  const apply = el("button", { className: "btn-sec", textContent: "Appliquer" });
  const reset = el("button", { className: "btn-sec", textContent: "Réinitialiser" });
  const fillCols = () => {
    const cols = side === "a" ? h.colsA : h.colsB;
    colSel.innerHTML = ""; sortSel.innerHTML = "";
    colSel.append(el("option", { value: "", textContent: "Colonne…" }));
    sortSel.append(el("option", { value: "", textContent: "Colonne…" }));
    for (const c of cols) { colSel.append(el("option", { value: c, textContent: c })); sortSel.append(el("option", { value: c, textContent: c })); }
  };
  fb.append(el("span", { textContent: "🔍" }), gInput, el("span", { className: "muted", textContent: "Colonne" }), colSel, valInput,
    el("span", { className: "muted", textContent: "Trier par" }), sortSel, dirSel, apply, reset);
  pane.append(fb);
  const info = el("div", { style: "margin:.4rem 0" }); const tableWrap = el("div"); const pagerWrap = el("div");
  pane.append(pagerWrap, info, tableWrap);

  apply.addEventListener("click", () => { q = gInput.value.trim() || null; col = colSel.value || null; val = valInput.value.trim() || null; sortCol = sortSel.value || null; dir = dirSel.value; offset = 0; load(); });
  reset.addEventListener("click", () => { gInput.value = ""; valInput.value = ""; colSel.value = ""; sortSel.value = ""; dirSel.value = "asc"; q = col = val = sortCol = null; dir = "asc"; offset = 0; load(); });

  const load = async () => {
    fillCols();
    const { total, cols, rows } = await serial(() => h.dataPage(side, { q, col, val, sortCol, dir }, offset, pageSize));
    const pages = Math.max(1, Math.ceil(total / pageSize));
    info.innerHTML = ""; info.append(el("span", {}, [el("span", { className: "badge b-ok" }, [el("span", { className: "dot d-ok" }), "OK"]),
      ` ${h.file} — ${side === "a" ? labels.a : labels.b} — ${rows.length} lignes affichées`]));
    tableWrap.innerHTML = "";
    const t = el("table");
    t.append(el("thead", {}, el("tr", {}, cols.map((c) => el("th", { textContent: c })))));
    const b = el("tbody");
    for (const r of rows) b.append(el("tr", {}, cols.map((c) => el("td", { className: "mono", textContent: r[c] == null ? "" : String(r[c]) }))));
    t.append(b); tableWrap.append(el("div", { className: "scroll" }, t));
    pagerWrap.innerHTML = "";
    pagerWrap.append(pager(total, offset, pageSize, (o) => { offset = o; load(); }, `Page ${Math.floor(offset / pageSize) + 1} / ${num(pages)} — lignes ${num(offset + 1)} à ${num(Math.min(offset + pageSize, total))} / ${num(total)} total`));
  };
  load();
}

// ---------- analyses de dérive (depuis le sélecteur de table) ----------
async function ensureDrift() {
  if (drift) return drift;
  if (!db) db = await initDuckDB();
  drift = await computeDrift(db, entriesA, entriesB, profileUsed);
  return drift;
}
async function renderAnalysis(name) {
  const body = $("detailBody"); body.innerHTML = "";
  body.append(el("div", { className: "muted", textContent: "Calcul des analyses… (charge tous les fichiers)" }));
  try {
    const d = await ensureDrift();
    body.innerHTML = "";
    const LBL = ANALYSES.find(([k]) => k === name)[1];
    body.append(el("h3", { textContent: LBL }));
    const data = d[name];
    if (name === "stops_stats") body.append(kvTable(["", "Lignes", "Uniques (normalisés)"], [[labels.a, num(data.a_rows), num(data.a_unique)], [labels.b, num(data.b_rows), num(data.b_unique)]]));
    else if (name === "calendar_stats") body.append(kvTable(["", "calendar.txt", "calendar_dates.txt"], [[labels.a, num(data.a_calendar), num(data.a_calendar_dates)], [labels.b, num(data.b_calendar), num(data.b_calendar_dates)]]));
    else if (name === "shapes_stats") { const sh = (s) => [num(s.unique_shapes), num(s.points_total), dec(s.points_mean), dec(s.points_median), dec(s.points_p95), num(s.points_max)]; body.append(kvTable(["", "Tracés", "Points", "Moy.", "Médiane", "p95", "Max"], [[labels.a, ...sh(data.a)], [labels.b, ...sh(data.b)]])); }
    else if (name.startsWith("stops_missing")) { body.append(el("div", { className: "muted", textContent: `${data.length}${data.length === 200 ? "+ (plafonné à 200)" : ""} arrêt(s)` })); body.append(el("div", { className: "mono muted scroll", style: "padding:.6rem", textContent: data.join("   ") || "Aucun" })); }
    else if (name === "routes_field_diffs") renderGrid(body, data, ["route_id", "status", "a_short", "b_short", "a_long", "b_long", "a_type", "b_type"]);
    else renderGrid(body, data, Object.keys(data[0] || { route_id: "", a: "", b: "", delta: "" }));
  } catch (e) { body.innerHTML = ""; body.append(el("div", { className: "statusbox", textContent: "❌ " + (e && e.message ? e.message : e) })); }
}
function kvTable(headers, rows) {
  const t = el("table"); t.append(el("thead", {}, el("tr", {}, headers.map((h) => el("th", { textContent: h })))));
  const b = el("tbody"); for (const r of rows) b.append(el("tr", {}, r.map((c, i) => el("td", { className: i ? "num" : "", textContent: String(c) })))); t.append(b);
  return el("div", { className: "scroll", style: "margin:.5rem 0" }, t);
}
function renderGrid(root, arr, cols) {
  root.append(el("div", { className: "muted", textContent: `${num(arr.length)} ligne(s)` }));
  const t = el("table"); t.append(el("thead", {}, el("tr", {}, cols.map((c) => el("th", { textContent: c })))));
  const b = el("tbody");
  for (const r of arr.slice(0, 1000)) b.append(el("tr", {}, cols.map((c) => {
    let v = r[c]; if (c === "delta" && typeof v === "number") return el("td", { className: "num " + deltaClsN(v), textContent: (v > 0 ? "+" : "") + num(v) });
    return el("td", { className: typeof v === "number" ? "num" : "mono", textContent: v == null ? "" : String(v) });
  })));
  t.append(b); root.append(el("div", { className: "scroll" }, t));
  if (arr.length > 1000) root.append(el("div", { className: "muted", textContent: `(1000 premières sur ${num(arr.length)})` }));
}

// ---------- pagination ----------
function pager(total, offset, size, go, label) {
  const from = total ? offset + 1 : 0, to = Math.min(offset + size, total);
  const prev = el("button", { className: "btn-sec", textContent: "◀ Préc", disabled: offset === 0 });
  const next = el("button", { className: "btn-sec", textContent: "Suiv ▶", disabled: to >= total });
  prev.addEventListener("click", () => go(offset - size));
  next.addEventListener("click", () => go(offset + size));
  const gi = el("input", { type: "number", min: 1, placeholder: "n°" });
  const okb = el("button", { className: "btn-sec", textContent: "OK" });
  okb.addEventListener("click", () => { const p = parseInt(gi.value, 10); if (p >= 1) go((p - 1) * size); });
  return el("div", { className: "pager" }, [prev, el("span", { className: "muted", textContent: label || `${num(from)}–${num(to)} sur ${num(total)}` }), next,
    el("span", { className: "muted", textContent: "Aller à la page" }), gi, okb]);
}

// ---------- exports ----------
const COLS_MSG = ["Type", "Niveau", "Source", "Clé", "Libellé", "Valeur A", "Valeur B", "Note"];
async function exportMessages(h, filter, fmt) {
  const limit = 5000, all = [];
  let off = 0;
  const cap = fmt === "xlsx" ? 200000 : Infinity;
  while (true) {
    const { total, rows } = await h.messagesPage(filter, off, limit);
    for (const r of rows) all.push(msgLine(r));
    off += limit;
    if (off >= total || all.length >= cap) break;
  }
  if (fmt === "xlsx") {
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, msgSheet(all), "Écarts");
    XLSX.writeFile(wb, h.file.replace(/\.txt$/, "") + "_ecarts.xlsx", { compression: true });
  } else {
    download(csv([COLS_MSG, ...all]), h.file.replace(/\.txt$/, "") + "_ecarts.csv");
  }
}
// Export global : tous les fichiers.
// CSV : une colonne « Fichier » en tête, écrit par morceaux (aucune limite de taille).
// Excel : onglet « Synthèse » puis un onglet par fichier ayant des écarts. Plafond global
// (mémoire du navigateur) : fichiers traités du plus petit au plus gros, donc seul le
// plus volumineux peut être tronqué ; la synthèse l'indique.
const XLSX_GLOBAL_CAP = 300000;
const VALIDATION_TYPES = ["Clé dupliquée", "Colonne manquante", "Fichier vide"];
const XLSX_WIDTHS = [14, 10, 16, 42, 36, 36, 36, 30];

// feuille d'écarts lisible : en-tête, largeurs de colonnes, filtre automatique
function msgSheet(rows) {
  const ws = XLSX.utils.aoa_to_sheet([COLS_MSG, ...rows]);
  ws["!cols"] = XLSX_WIDTHS.map((wch) => ({ wch }));
  ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: COLS_MSG.length - 1 } }) };
  return ws;
}
// nom d'onglet Excel : 31 caractères max, sans : \ / ? * [ ], unique
function sheetName(file, used) {
  let base = file.replace(/\.txt$/, "").replace(/[:\\/?*\[\]]/g, "_").slice(0, 31) || "fichier";
  let name = base, i = 2;
  while (used.has(name.toLowerCase())) { const suf = ` (${i++})`; name = base.slice(0, 31 - suf.length) + suf; }
  used.add(name.toLowerCase());
  return name;
}

async function exportAll(types, fmt, progress) {
  const bySize = [...ov.tables].sort((x, y) => (x.aRows + x.bRows) - (y.aRows + y.bRows) || x.file.localeCompare(y.file)).map((t) => t.file);
  // le détail ouvert partage les fichiers enregistrés dans DuckDB : on le ferme pendant l'export
  if (handle) { try { await handle.close(); } catch {} handle = null; }
  if (!db) db = await initDuckDB();
  progress("Export : préparation des libellés…");
  await ensureLabels();
  const parts = fmt === "csv" ? ["\ufeff" + csvLine(["Fichier", ...COLS_MSG])] : null;
  const perFile = new Map(); // fichier -> lignes (Excel)
  const stats = new Map();   // fichier -> ligne de synthèse
  let kept = 0, truncated = false;
  try {
    for (let i = 0; i < bySize.length; i++) {
      const file = bySize[i];
      progress(`Export : ${file} (${i + 1}/${bySize.length})…`);
      const h = await openFile(db, entriesA, entriesB, file, profileUsed);
      try {
        const bt = h.counts.byType || {};
        const mineRows = [];
        let off = 0, total = 0, mine = 0;
        while (true) {
          const pg = await h.messagesPage({ types }, off, 5000);
          total = pg.total;
          for (const r of pg.rows) {
            const line = msgLine(r);
            if (parts) { parts.push(csvLine([file, ...line])); mine++; }
            else if (kept < XLSX_GLOBAL_CAP) { mineRows.push(line); kept++; mine++; }
            else truncated = true;
          }
          off += 5000;
          if (off >= total) break;
          if (!parts && kept >= XLSX_GLOBAL_CAP) { truncated = true; break; }
        }
        if (!parts && mineRows.length) perFile.set(file, mineRows);
        if (!counts.has(file)) counts.set(file, summarize(h.counts));
        stats.set(file, [file, bt.Ajout || 0, bt.Suppression || 0, bt.Modification || 0,
          VALIDATION_TYPES.reduce((n, k) => n + (bt[k] || 0), 0), total, mine]);
      } finally { await h.close(); }
    }
    // zones tarifaires (si un référentiel est chargé) : lignes à part, hors filtre « type d'écart »
    const zRows = zonesRes ? zoneExportRows(zonesRes, labels) : [];
    if (parts) for (const z of zRows) parts.push(csvLine(["stops.txt (zones tarifaires)", "Zone tarifaire", "Ligne", z[3], "stop_id = " + z[4], z[5], "", "zone_id = " + z[0], z[1] + " · " + z[2]]));
    const stamp = new Date().toISOString().slice(0, 10);
    const base = `ecarts_${labels.a}_vs_${labels.b}_${stamp}`.replace(/[^\w.-]+/g, "_");
    const files = [...stats.keys()].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    const exported = files.reduce((n, f) => n + stats.get(f)[6], 0);
    if (parts) {
      downloadParts(parts, base + ".csv");
    } else {
      const wb = XLSX.utils.book_new();
      const used = new Set(["synthèse"]);
      const syn = [["Fichier", "Onglet", "Ajouts", "Suppressions", "Modifications", "Validation", "Écarts (filtre)", "Lignes exportées"]];
      const sheets = [];
      for (const f of files) {
        const st = stats.get(f);
        const name = perFile.has(f) ? sheetName(f, used) : "";
        if (name) sheets.push([name, perFile.get(f)]);
        syn.push([f, name || "—", ...st.slice(1)]);
      }
      syn.push([]);
      syn.push([`Comparaison : ${labels.a} → ${labels.b} · profil ${profileText} · ${stamp}`]);
      syn.push(["Libellé : nom associé aux identifiants de la clé (trip_short_name, nom de ligne, stop_name, agency_name, company_name), pris dans B, ou dans A si l'objet n'existe plus dans B."]);
      if (truncated) syn.push([`⚠ Excel limité à ${XLSX_GLOBAL_CAP.toLocaleString("fr")} lignes au total : au moins un onglet est tronqué (comparer « Écarts (filtre) » et « Lignes exportées »). Utilisez l'export CSV pour tout avoir.`]);
      const wsSyn = XLSX.utils.aoa_to_sheet(syn);
      wsSyn["!cols"] = [30, 26, 12, 14, 14, 12, 16, 16].map((wch) => ({ wch }));
      XLSX.utils.book_append_sheet(wb, wsSyn, "Synthèse");
      if (zonesRes) {
        syn.push([`Zones tarifaires : ${zRows.length} entrée(s) de stops.txt hors référentiel « ${refData.name} », détail dans l'onglet « zones_tarifaires ».`]);
      }
      for (const [name, rws] of sheets) XLSX.utils.book_append_sheet(wb, msgSheet(rws), name);
      if (zonesRes) XLSX.utils.book_append_sheet(wb, zoneSheet(zRows), sheetName("zones_tarifaires", used));
      XLSX.writeFile(wb, base + ".xlsx", { compression: true });
    }
    progress(`✅ ${exported.toLocaleString("fr")} ligne(s) exportée(s) sur ${files.length} fichiers` + (zonesRes ? ` + ${zRows.length} avertissement(s) zones` : "") +
      (truncated ? ` — Excel tronqué à ${XLSX_GLOBAL_CAP.toLocaleString("fr")} lignes, utilisez le CSV pour tout avoir` : ""));
  } finally {
    if (activeTab === "detail" && detailSel && detailSel.startsWith("file:")) setTimeout(() => openDetail(detailSel.slice(5)), 0);
  }
}

const csvEsc = (v) => { const s = v == null ? "" : String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const csvLine = (r) => r.map(csvEsc).join(",") + "\n";
function csv(rows) {
  return "﻿" + rows.map((r) => r.map(csvEsc).join(",")).join("\n");
}
function download(text, name) { downloadParts([text], name); }
function downloadParts(parts, name) {
  const url = URL.createObjectURL(new Blob(parts, { type: "text/csv;charset=utf-8" }));
  const a = el("a", { href: url, download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}

$("run").addEventListener("click", run);
$("appVersion").textContent = "· v" + __APP_VERSION__;

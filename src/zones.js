// Contrôle des zones tarifaires : les zone_id de stops.txt (A et B) comparés à un
// référentiel (liste de codes) fourni par l'utilisateur. JS pur, sans DuckDB :
// testable sous Node (tests/zones.test.mjs).
//
// Tout est lu en TEXTE : « 00008855 » reste « 00008855 ». Un code est en anomalie s'il est
//   - vide,
//   - « espace en trop » : présent dans la liste une fois les espaces retirés, mais pas tel quel,
//   - « hors référentiel » : absent de la liste, même sans les espaces.
// Le statut se donne par code (valeur exacte du zone_id), en comparant B à A :
//   nouveau dans B / déjà dans A / corrigé dans B (en anomalie dans A, plus dans B).

// ---------- CSV (RFC 4180 : guillemets, "" échappé, retours à la ligne entre guillemets) ----------
export function parseCsv(input) {
  let text = typeof input === "string" ? input : new TextDecoder("utf-8").decode(input);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [], cur = "", inq = false, i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (inq) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i += 2; continue; } inq = false; i++; continue; }
      cur += c; i++; continue;
    }
    if (c === '"') { inq = true; i++; continue; }
    if (c === ",") { row.push(cur); cur = ""; i++; continue; }
    if (c === "\r" || c === "\n") {
      row.push(cur); cur = "";
      if (!(row.length === 1 && row[0] === "")) rows.push(row);
      row = [];
      i += c === "\r" && text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    cur += c; i++;
  }
  if (cur !== "" || row.length) { row.push(cur); if (!(row.length === 1 && row[0] === "")) rows.push(row); }
  const header = (rows.shift() || []).map((h) => h.replace(/^\ufeff/, "").trim());
  return { header, rows };
}

// ---------- référentiel ----------
// values : premières cellules de chaque ligne, telles que lues (texte), plus le nombre de
// cellules qui étaient au format Nombre dans Excel.
export function buildReferential(name, values, numeric = 0) {
  const vals = values.map((v) => (v == null ? "" : String(v).trim())).filter((v) => v !== "");
  // une première ligne sans aucun chiffre est un en-tête (« Code zone », « zone_id »…)
  let header = null;
  if (vals.length && !/\d/.test(vals[0])) header = vals.shift();
  const codes = new Set();
  let dup = 0;
  for (const v of vals) { if (codes.has(v)) dup++; else codes.add(v); }
  return { name, codes, total: vals.length, dup, numeric, header };
}

// Première colonne d'un CSV / TXT (séparateur ; , ou tabulation), en texte.
export function referentialFromText(name, text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const values = text.split(/\r\n|\r|\n/).map((line) => {
    let f = line.split(/[;,\t]/)[0] || "";
    f = f.trim();
    if (f.length >= 2 && f[0] === '"' && f[f.length - 1] === '"') f = f.slice(1, -1).replace(/""/g, '"');
    return f;
  });
  return buildReferential(name, values, 0);
}

// Première colonne de la première feuille d'un classeur SheetJS. Une cellule texte est prise
// telle quelle ; une cellule Nombre est prise telle qu'Excel l'affiche (format « 00000000 »
// compris) et comptée, car ses zéros en tête ont pu être perdus.
export function referentialFromWorkbook(name, XLSX, wb) {
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws || !ws["!ref"]) return buildReferential(name, [], 0);
  const range = XLSX.utils.decode_range(ws["!ref"]);
  const values = [];
  let numeric = 0;
  for (let r = range.s.r; r <= range.e.r; r++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c: range.s.c })];
    if (!cell || cell.v == null || cell.v === "") continue;
    if (cell.t === "n") { numeric++; values.push(cell.w != null ? cell.w : String(cell.v)); }
    else values.push(cell.w != null && cell.t !== "s" ? cell.w : String(cell.v));
  }
  return buildReferential(name, values, numeric);
}

// ---------- contrôle ----------
const KIND = { "": "Arrêt", "0": "Arrêt", "1": "Gare", "2": "Entrée", "3": "Nœud", "4": "Zone d'embarquement" };
export const kindOf = (lt) => KIND[(lt || "").trim()] || "Type " + lt;

export function problemOf(raw, codes) {
  const v = raw == null ? "" : String(raw);
  const t = v.trim();
  if (t === "") return "vide";
  if (codes.has(v)) return null;
  if (codes.has(t)) return "espace";
  return "hors";
}
export const PROBLEM_LABEL = { vide: "Vide", espace: "Espace en trop", hors: "Hors référentiel" };

// Anomalies d'un stops.txt (octets) ; null si le fichier est absent.
export function scanStops(bytes, codes) {
  if (!bytes) return null;
  const { header, rows } = parseCsv(bytes);
  const ix = (c) => header.indexOf(c);
  const iId = ix("stop_id"), iName = ix("stop_name"), iZone = ix("zone_id"), iLt = ix("location_type");
  const out = { rows: rows.length, hasZone: iZone >= 0, anomalies: [] };
  if (iZone < 0) return out;
  for (const r of rows) {
    const raw = r[iZone] == null ? "" : r[iZone];
    const p = problemOf(raw, codes);
    if (!p) continue;
    out.anomalies.push({
      stop_id: iId >= 0 ? r[iId] || "" : "", stop_name: iName >= 0 ? r[iName] || "" : "",
      location_type: iLt >= 0 ? r[iLt] || "" : "", kind: kindOf(iLt >= 0 ? r[iLt] : ""), zone: raw, problem: p,
    });
  }
  return out;
}

const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
function entriesLabel(items) {
  const by = new Map();
  for (const a of items) by.set(a.kind, (by.get(a.kind) || 0) + 1);
  const order = ["Arrêt", "Gare", "Entrée", "Nœud", "Zone d'embarquement"];
  return [...by.entries()].sort((x, y) => order.indexOf(x[0]) - order.indexOf(y[0]))
    .map(([k, n]) => k === "Arrêt" ? plural(n, "arrêt", "arrêts") : k === "Gare" ? plural(n, "gare", "gares") : `${n} × ${k.toLowerCase()}`)
    .join(" · ");
}

// Résultat complet : regroupé par code, avec statut B vs A.
export function checkZones(stopsA, stopsB, ref) {
  const A = scanStops(stopsA, ref.codes), B = scanStops(stopsB, ref.codes);
  const group = (scan) => {
    const m = new Map();
    if (scan) for (const a of scan.anomalies) {
      if (!m.has(a.zone)) m.set(a.zone, []);
      m.get(a.zone).push(a);
    }
    return m;
  };
  const gA = group(A), gB = group(B);
  const groups = [];
  for (const [zone, items] of gB) {
    const before = gA.get(zone);
    groups.push(makeGroup(zone, items, before ? "deja" : "nouveau", before ? before.length : 0));
  }
  for (const [zone, items] of gA) if (!gB.has(zone)) groups.push(makeGroup(zone, items, "corrige", items.length));
  const rank = { nouveau: 0, deja: 1, corrige: 2 };
  groups.sort((x, y) => rank[x.status] - rank[y.status] || y.items.length - x.items.length || (x.zone < y.zone ? -1 : 1));
  const bItems = B ? B.anomalies : [];
  const kinds = new Map();
  for (const a of bItems) kinds.set(a.kind, (kinds.get(a.kind) || 0) + 1);
  return {
    ref: { name: ref.name, total: ref.total, size: ref.codes.size, dup: ref.dup, numeric: ref.numeric, header: ref.header },
    a: A && { rows: A.rows, hasZone: A.hasZone, anomalies: A.anomalies.length },
    b: B && { rows: B.rows, hasZone: B.hasZone, anomalies: B.anomalies.length },
    groups,
    summary: {
      codes: groups.filter((g) => g.status !== "corrige").length,
      entries: bItems.length,
      byProblem: countBy(groups.filter((g) => g.status !== "corrige"), (g) => g.problem),
      newCodes: groups.filter((g) => g.status === "nouveau").length,
      fixedCodes: groups.filter((g) => g.status === "corrige").length,
      kinds: Object.fromEntries(kinds),
    },
  };
}
function countBy(arr, f) { const o = {}; for (const x of arr) o[f(x)] = (o[f(x)] || 0) + 1; return o; }
function makeGroup(zone, items, status, countA) {
  const names = [...new Set(items.map((a) => a.stop_name).filter(Boolean))];
  return {
    zone, trimmed: zone.trim(), space: zone !== zone.trim() && zone.trim() !== "",
    problem: items[0].problem, items, countA, status,
    entries: entriesLabel(items), names,
  };
}
export const STATUS_LABEL = { nouveau: "Nouveau dans B", deja: "Déjà dans A", corrige: "Corrigé dans B" };

// Lignes à plat pour les exports (une par arrêt) : anomalies de B, et celles de A corrigées dans B.
export const ZONE_EXPORT_COLS = ["zone_id", "Problème", "Statut", "Source", "stop_id", "Libellé", "Type"];
export function zoneExportRows(res, labels) {
  const out = [];
  for (const g of res.groups) {
    const src = g.status === "corrige" ? labels.a : labels.b;
    for (const a of g.items) out.push([a.zone, PROBLEM_LABEL[a.problem], STATUS_LABEL[g.status], src, a.stop_id, a.stop_name, a.kind]);
  }
  return out;
}

// Moteur de diff GTFS pour le navigateur, porté du moteur Python (DuckDB SQL).
// Produit les mêmes messages que gtfs-diff-tool (oracle de référence).
import * as duckdb from "@duckdb/duckdb-wasm";

export const GTFS_PRIMARY_KEYS = {
  "agency.txt": ["agency_id"],
  "stops.txt": ["stop_id"],
  "routes.txt": ["route_id"],
  "trips.txt": ["trip_id"],
  "stop_times.txt": ["trip_id", "stop_sequence"],
  "calendar.txt": ["service_id"],
  "calendar_dates.txt": ["service_id", "date"],
  "shapes.txt": ["shape_id", "shape_pt_sequence"],
  "frequencies.txt": ["trip_id", "start_time"],
  "transfers.txt": ["from_stop_id", "to_stop_id", "from_route_id", "to_route_id", "from_trip_id", "to_trip_id"],
  "pathways.txt": ["pathway_id"],
  "levels.txt": ["level_id"],
  "feed_info.txt": ["feed_publisher_name"],
  "translations.txt": ["table_name", "field_name", "language", "record_id", "record_sub_id", "field_value"],
  "fare_attributes.txt": ["fare_id"],
  "areas.txt": ["area_id"],
  "networks.txt": ["network_id"],
  "companies.txt": ["company_id"], // extension Pégase (liste des compagnies)
};

export const GTFS_REQUIRED_COLUMNS = {
  "agency.txt": ["agency_name", "agency_url", "agency_timezone"],
  "stops.txt": ["stop_id", "stop_name", "stop_lat", "stop_lon"],
  "routes.txt": ["route_id", "route_short_name", "route_type"],
  "trips.txt": ["route_id", "service_id", "trip_id"],
  "stop_times.txt": ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"],
  "calendar.txt": ["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"],
  "calendar_dates.txt": ["service_id", "date", "exception_type"],
  "shapes.txt": ["shape_id", "shape_pt_lat", "shape_pt_lon", "shape_pt_sequence"],
  "feed_info.txt": ["feed_publisher_name", "feed_publisher_url", "feed_lang"],
};

const DUPLICATE_NOTE = "Primary key appears several times; only the last row is compared";
const MISSING_COL_NOTE = "Column required by local expectations but missing in feed";
const EMPTY_FILE_NOTE = "File present but headers are empty or unreadable (or not found in first chunk)";

const primaryKey = (f) => GTFS_PRIMARY_KEYS[f] || null;

// Clé d'appariement, qui dépend de la normalisation (comme key_columns côté desktop) :
// quand les stop_id sont normalisés, une gare (`XC`) et son arrêt (`X`) reçoivent le même
// ID ; `location_type` les distingue dans stops.txt.
export function keyColumns(file, normalizers) {
  const pk = primaryKey(file);
  if (pk && file === "stops.txt" && normalizers && normalizers.stop_id) return [...pk, "location_type"];
  return pk;
}
// location_type absent ou vide = '0' (arrêt), comme dans la spécification
const locationTypeSql = (col) => `COALESCE(NULLIF(${col}, ''), '0')`;
const keyExprsFor = (pk) => (cols) => pk.map((k) =>
  k === "location_type" ? (cols.includes(k) ? locationTypeSql(q(k)) : "'0'") : (cols.includes(k) ? q(k) : "''"));

// ---- helpers SQL (ports exacts du Python) ----
const q = (n) => '"' + n.replaceAll('"', '""') + '"';
const lit = (v) => "'" + String(v).replaceAll("'", "''") + "'";
const sqlNormId = (col) => {
  const cast = `CAST(${col} AS VARCHAR)`;
  const s1 = `regexp_replace(${cast}, '^([A-Z]{2,5}:){1,4}', '')`;
  const s2 = `regexp_replace(${s1}, '^[A-Za-z]{2,5}::[A-Za-z]{2,5}:', '')`;
  return `regexp_replace(${s2}, '^::', '')`;
};
const sqlNormStopId = (col) => `regexp_replace(${sqlNormId(col)}, 'C$', '')`;

export const PROFILES = {
  universal: {},
  zou_scolaire: { route_id: sqlNormId, stop_id: sqlNormStopId, trip_id: sqlNormId, service_id: sqlNormId },
};

// Tables à clé métier simple (key_diff / collisions), comme compute.KEY_TABLES.
const KEY_META = {
  "agency.txt": "agency_id", "routes.txt": "route_id", "trips.txt": "trip_id",
  "stops.txt": "stop_id", "calendar.txt": "service_id", "companies.txt": "company_id",
};

export function uniqueNames(headers) {
  const seen = new Map(); const out = [];
  headers.forEach((h, i) => {
    let name = h || `column${i}`;
    if (seen.has(name)) { const n = seen.get(name) + 1; seen.set(name, n); name = `${name}_${n}`; }
    else seen.set(name, 0);
    out.push(name);
  });
  return out;
}

// Première ligne d'un CSV (en-têtes), BOM et espaces retirés ; [] si vide.
export function readHeader(bytes) {
  if (!bytes || bytes.length === 0) return [];
  let text = new TextDecoder("utf-8").decode(bytes);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const fields = []; let cur = ""; let inq = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inq) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inq = false; }
      else cur += c;
    } else if (c === '"') inq = true;
    else if (c === ",") { fields.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") break;
    else cur += c;
  }
  fields.push(cur);
  const cols = fields.map((f) => f.replace(/^﻿/, "").trim());
  return cols.length === 1 && cols[0] === "" ? [] : cols;
}

export const readCsvSQL = (reg, cols) =>
  `read_csv(${lit(reg)}, header=true, auto_detect=false, columns={${cols.map((c) => `${lit(c)}: 'VARCHAR'`).join(", ")}}, ` +
  `delim=',', quote='"', escape='"', null_padding=true, ignore_errors=true, parallel=false)`;


function validationMessages(file, headers, feed) {
  const required = GTFS_REQUIRED_COLUMNS[file];
  if (!required) return [];
  const base = { category: "validation", file, feed };
  if (headers.length === 0)
    return [{ ...base, action: "empty_or_unreadable_file", target: "file", identifier: { filename: file }, note: EMPTY_FILE_NOTE }];
  return required.filter((c) => !headers.includes(c)).map((c) => ({
    ...base, action: "missing_required_column", target: "column", identifier: { column: c }, note: MISSING_COL_NOTE,
  }));
}

function headMessages(file, inA, inB, colsA, colsB) {
  const msgs = [];
  if (inA !== inB)
    msgs.push({ category: "diff", file, action: inB ? "add" : "delete", target: "file", identifier: { filename: file } });
  if (inB) {
    const setA = new Set(colsA), setB = new Set(colsB);
    for (const c of [...colsB].filter((x) => !setA.has(x)).sort())
      msgs.push({ category: "diff", file, action: "add", target: "column", identifier: { column: c } });
    for (const c of [...colsA].filter((x) => !setB.has(x)).sort())
      msgs.push({ category: "diff", file, action: "delete", target: "column", identifier: { column: c } });
  }
  return msgs;
}

async function exec(con, sql) {
  try { return await con.query(sql); }
  catch (e) { e.message = e.message + "\n--SQL--\n" + sql; throw e; }
}

async function rows(con, sql) {
  const res = await exec(con, sql);
  return res.toArray().map((r) => r.toJSON());
}

async function loadSide(db, con, table, reg, bytes, headers, keyExprs, nKeys, normalizers) {
  if (!bytes || headers.length === 0) {
    const keys = Array.from({ length: nKeys }, (_, i) => `''::VARCHAR AS __k${i}`).join(", ");
    await exec(con, `CREATE TEMP TABLE ${table} AS SELECT ${keys ? keys + ", " : ""}0::BIGINT AS __rn WHERE false`);
    return [];
  }
  const cols = uniqueNames(headers);
  await db.dropFile(reg).catch(() => {});
  // Copie : registerFileBuffer transfère/détache l'ArrayBuffer, ce qui viderait
  // les octets partagés (réouverture du même fichier, autres passes).
  await db.registerFileBuffer(reg, bytes.slice());
  const proj = cols.map((c) => `COALESCE(${normalizers[c] ? normalizers[c](q(c)) : q(c)}, '') AS ${q(c)}`).join(", ");
  const allNull = cols.map((c) => `${q(c)} IS NULL`).join(" AND ");
  await con.query(
    `CREATE TEMP TABLE ${table}_raw AS SELECT ${proj}, row_number() OVER () AS __rn ` +
    `FROM (SELECT * FROM ${readCsvSQL(reg, cols)} WHERE NOT (${allNull}))`
  );
  const ke = keyExprs(cols);
  const keys = ke.map((e, i) => `${e} AS __k${i}`).join(", ");
  await exec(con, `CREATE TEMP TABLE ${table} AS SELECT *${keys ? ", " + keys : ""} FROM ${table}_raw`);
  await exec(con, `DROP TABLE ${table}_raw`);
  return cols;
}

// Les objets JSON (identifier / initial_value / new_value) sont assemblés en JS
// à partir de colonnes brutes : ce build DuckDB-WASM n'expose pas json_object/to_json
// de façon fiable (« function signature mismatch »).
const diffMsg = (file, action, identifier, initial, nv) => {
  const m = { category: "diff", file, action, target: "row", identifier };
  if (initial !== undefined) m.initial_value = initial;
  if (nv !== undefined) m.new_value = nv;
  return m;
};

export async function diffFile(db, con, file, bytesA, bytesB, normalizers) {
  const inA = !!bytesA, inB = !!bytesB;
  const headA = inA ? readHeader(bytesA) : [];
  const headB = inB ? readHeader(bytesB) : [];
  const pk = keyColumns(file, normalizers);
  for (const t of ["ta", "tb", "ta_d", "tb_d"]) await exec(con, `DROP TABLE IF EXISTS ${t}`);

  const out = [];
  let colsA = [], colsB = [];
  if (inB) {
    let keyExprs, nKeys;
    if (pk) { keyExprs = keyExprsFor(pk); nKeys = pk.length; }
    else { keyExprs = () => []; nKeys = 0; }
    const safe = file.replace(/[^A-Za-z0-9]/g, "_");
    colsA = await loadSide(db, con, "ta", `a__${safe}.csv`, inA ? bytesA : null, headA, keyExprs, nKeys, normalizers);
    colsB = await loadSide(db, con, "tb", `b__${safe}.csv`, bytesB, headB, keyExprs, nKeys, normalizers);
    const identFromKeys = (r) => Object.fromEntries(pk.map((k, i) => [k, r["k" + i]]));

    if (pk) {
      const kcols = pk.map((_, i) => `__k${i}`);
      const kSel = (t) => pk.map((_, i) => `${t}.__k${i} AS "k${i}"`).join(", ");
      const joinOn = kcols.map((k) => `a.${k} = b.${k}`).join(" AND ");
      const byKeys = kcols.join(", ");
      for (const [side, feed] of [["ta", "a"], ["tb", "b"]]) {
        const dup = await rows(con,
          `SELECT ${pk.map((_, i) => `__k${i} AS "k${i}"`).join(", ")} ` +
          `FROM ${side} GROUP BY ${byKeys} HAVING COUNT(*) > 1`);
        for (const r of dup)
          out.push({ category: "validation", file, action: "duplicate_key", target: "row",
                     feed, identifier: identFromKeys(r), note: DUPLICATE_NOTE });
      }
      for (const side of ["ta", "tb"])
        await exec(con, `CREATE TEMP TABLE ${side}_d AS SELECT * FROM ${side} QUALIFY row_number() OVER (PARTITION BY ${byKeys} ORDER BY __rn DESC) = 1`);

      const del = await rows(con,
        `SELECT ${kSel("a")} FROM ta_d a WHERE NOT EXISTS (SELECT 1 FROM tb_d b WHERE ${joinOn})`);
      for (const r of del) out.push(diffMsg(file, "delete", identFromKeys(r)));

      const addSel = colsB.map((c, i) => `b.${q(c)} AS "v${i}"`).join(", ");
      const add = await rows(con,
        `SELECT ${kSel("b")}${colsB.length ? ", " + addSel : ""} FROM tb_d b ` +
        `WHERE NOT EXISTS (SELECT 1 FROM ta_d a WHERE ${joinOn})`);
      for (const r of add) {
        const nv = Object.fromEntries(colsB.map((c, i) => [c, r["v" + i]]));
        out.push(diffMsg(file, "add", identFromKeys(r), undefined, nv));
      }

      if (colsB.length) {
        const aExpr = (c) => (colsA.includes(c) ? `a.${q(c)}` : "''");
        const cmpSel = colsB.map((c, i) => `${aExpr(c)} AS "a${i}", b.${q(c)} AS "b${i}"`).join(", ");
        const where = colsB.map((c) => `${aExpr(c)} <> b.${q(c)}`).join(" OR ");
        const upd = await rows(con,
          `SELECT ${kSel("a")}, ${cmpSel} FROM ta_d a JOIN tb_d b ON ${joinOn} WHERE ${where}`);
        for (const r of upd) {
          const initial = {}, nv = {};
          colsB.forEach((c, i) => { if (r["a" + i] !== r["b" + i]) { initial[c] = r["a" + i]; nv[c] = r["b" + i]; } });
          if (Object.keys(nv).length)
            out.push(diffMsg(file, "update", identFromKeys(r), initial, nv));
        }
      }
    } else {
      // Fichier sans clé connue : ligne entière, dédupliquée (SET de lignes distinctes).
      const sameCols = colsA.length > 0 && colsA.length === colsB.length && colsA.every((c) => colsB.includes(c));
      const sortedA = [...colsA].sort(), sortedB = [...colsB].sort();
      const distinct = (side, other, cols) => {
        const sel = cols.map((c) => q(c)).join(", ");
        return `SELECT DISTINCT ${sel} FROM ${side}` + (other ? ` EXCEPT SELECT ${sel} FROM ${other}` : "");
      };
      const rowObj = (cols) => (r) => Object.fromEntries(cols.map((c) => [c, r[c]]));
      if (colsA.length) {
        const del = await rows(con, distinct("ta", sameCols ? "tb" : null, sortedA));
        for (const r of del) out.push(diffMsg(file, "delete", rowObj(sortedA)(r)));
      }
      if (colsB.length) {
        const add = await rows(con, distinct("tb", sameCols ? "ta" : null, sortedB));
        for (const r of add) { const o = rowObj(sortedB)(r); out.push(diffMsg(file, "add", o, undefined, o)); }
      }
    }
  }
  const head = headMessages(file, inA, inB, headA, headB);
  const val = [...(inA ? validationMessages(file, headA, "a") : []), ...(inB ? validationMessages(file, headB, "b") : [])];
  return [...head, ...out, ...val];
}

export async function initDuckDB(assetDir) {
  // Mode autonome (double-clic, file://) : bundle embarqué via globalThis.__GTFS_BUNDLE__
  // { mainModule: <data: URL wasm>, mainWorker: <blob: URL worker> }.
  const custom = globalThis.__GTFS_BUNDLE__;
  if (custom) {
    const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(custom.mainWorker));
    await db.instantiate(custom.mainModule);
    return db;
  }
  const D = new URL(assetDir || "./assets/duckdb/", location.href).href;
  const bundles = {
    mvp: { mainModule: D + "duckdb-mvp.wasm", mainWorker: D + "duckdb-browser-mvp.worker.js" },
    eh: { mainModule: D + "duckdb-eh.wasm", mainWorker: D + "duckdb-browser-eh.worker.js" },
  };
  const b = await duckdb.selectBundle(bundles);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(b.mainWorker));
  await db.instantiate(b.mainModule, b.pthreadWorker);
  return db;
}

// Ouvre un fichier : charge une fois, matérialise chaque catégorie en table DuckDB
// (avec un numéro de ligne __n), expose compteurs et pagination à la demande.
// Les relations SQL sont identiques à diffFile (validé) : la correction en découle.
export async function openFile(db, aEntries, bEntries, file, profileName = "universal") {
  const normalizers = PROFILES[profileName] || {};
  const bytesA = aEntries.get(file) || null, bytesB = bEntries.get(file) || null;
  const inA = !!bytesA, inB = !!bytesB;
  const headA = inA ? readHeader(bytesA) : [];
  const headB = inB ? readHeader(bytesB) : [];
  const pk = keyColumns(file, normalizers);
  const safe = file.replace(/[^A-Za-z0-9]/g, "_");
  const con = await db.connect();
  await con.query("SET preserve_insertion_order=true");

  let colsA = [], colsB = [];
  const matTables = [];
  if (inB) {
    let keyExprs, nKeys;
    if (pk) { keyExprs = keyExprsFor(pk); nKeys = pk.length; }
    else { keyExprs = () => []; nKeys = 0; }
    colsA = await loadSide(db, con, "ta", `a__${safe}.csv`, inA ? bytesA : null, headA, keyExprs, nKeys, normalizers);
    colsB = await loadSide(db, con, "tb", `b__${safe}.csv`, bytesB, headB, keyExprs, nKeys, normalizers);
    if (pk)
      for (const s of ["ta", "tb"])
        await exec(con, `CREATE TEMP TABLE ${s}_d AS SELECT * FROM ${s} QUALIFY row_number() OVER (PARTITION BY ${pk.map((_, i) => `__k${i}`).join(", ")} ORDER BY __rn DESC) = 1`);
  }

  const head = headMessages(file, inA, inB, headA, headB);
  const validation = [...(inA ? validationMessages(file, headA, "a") : []), ...(inB ? validationMessages(file, headB, "b") : [])];

  // key_diff : diff par identifiant métier (porté de compute._build_key_diffs),
  // avec collisions = IDs normalisés regroupant plusieurs IDs bruts (fusion par le profil).
  let keyDiff = null;
  const kc = KEY_META[file];
  if (kc && inA && inB && colsA.includes(kc) && colsB.includes(kc)) {
    const normExpr = normalizers[kc] ? normalizers[kc](q(kc)) : q(kc);
    // lecture comme le diff : lignes entièrement vides ignorées
    const rd = (side, cols) => `(SELECT * FROM ${readCsvSQL(`${side}__${safe}.csv`, cols)} WHERE NOT (${cols.map((c) => `${q(c)} IS NULL`).join(" AND ")}))`;
    const readA = rd("a", colsA), readB = rd("b", colsB);
    // stops.txt normalisé : l'identité d'un arrêt inclut son location_type (gare ≠ arrêt)
    const kind = (cols) => (file === "stops.txt" && normalizers.stop_id
      ? (cols.includes("location_type") ? locationTypeSql(q("location_type")) : "'0'") : "''");
    const kA = kind(colsA), kB = kind(colsB);
    const one = async (sql) => Number((await rows(con, sql))[0].n);
    await exec(con, `CREATE TEMP TABLE ka AS SELECT DISTINCT ${normExpr} AS k, ${kA} AS kind FROM ${readA}`);
    await exec(con, `CREATE TEMP TABLE kb AS SELECT DISTINCT ${normExpr} AS k, ${kB} AS kind FROM ${readB}`);
    const removed = await one(`SELECT COUNT(*) AS n FROM (SELECT k, kind FROM ka EXCEPT SELECT k, kind FROM kb)`);
    const added = await one(`SELECT COUNT(*) AS n FROM (SELECT k, kind FROM kb EXCEPT SELECT k, kind FROM ka)`);
    const common = await one(`SELECT COUNT(*) AS n FROM (SELECT k, kind FROM ka INTERSECT SELECT k, kind FROM kb)`);
    let a_collisions = 0, b_collisions = 0;
    if (normalizers[kc]) {
      a_collisions = await one(`SELECT COUNT(*) AS n FROM (SELECT ${normExpr} AS k, ${kA} AS kind FROM ${readA} GROUP BY ALL HAVING COUNT(DISTINCT ${q(kc)}) > 1)`);
      b_collisions = await one(`SELECT COUNT(*) AS n FROM (SELECT ${normExpr} AS k, ${kB} AS kind FROM ${readB} GROUP BY ALL HAVING COUNT(DISTINCT ${q(kc)}) > 1)`);
    }
    await exec(con, "DROP TABLE IF EXISTS ka"); await exec(con, "DROP TABLE IF EXISTS kb");
    keyDiff = { key: kc, added, removed, common, a_collisions, b_collisions };
  }

  // Définition de chaque catégorie paginable : relation SQL, colonnes à ramener, assembleur JS.
  const defs = {};
  if (inB && pk) {
    const kByIdx = pk.map((_, i) => `__k${i}`);
    const kSel = (t) => pk.map((_, i) => `${t}.__k${i} AS "k${i}"`);
    const joinOn = kByIdx.map((k) => `a.${k} = b.${k}`).join(" AND ");
    const keyOrder = pk.map((_, i) => `"k${i}"`).join(", ");
    const identFromKeys = (r) => Object.fromEntries(pk.map((k, i) => [k, r["k" + i]]));

    defs.delete = {
      select: kSel("a").join(", "),
      from: `FROM ta_d a WHERE NOT EXISTS (SELECT 1 FROM tb_d b WHERE ${joinOn})`,
      order: keyOrder,
      make: (r) => diffMsg(file, "delete", identFromKeys(r)),
    };
    defs.add = {
      select: [...kSel("b"), ...colsB.map((c, i) => `b.${q(c)} AS "v${i}"`)].join(", "),
      from: `FROM tb_d b WHERE NOT EXISTS (SELECT 1 FROM ta_d a WHERE ${joinOn})`,
      order: keyOrder,
      make: (r) => diffMsg(file, "add", identFromKeys(r), undefined, Object.fromEntries(colsB.map((c, i) => [c, r["v" + i]]))),
    };
    if (colsB.length) {
      const aExpr = (c) => (colsA.includes(c) ? `a.${q(c)}` : "''");
      defs.update = {
        select: [...kSel("a"), ...colsB.flatMap((c, i) => [`${aExpr(c)} AS "a${i}"`, `b.${q(c)} AS "b${i}"`])].join(", "),
        from: `FROM ta_d a JOIN tb_d b ON ${joinOn} WHERE ${colsB.map((c) => `${aExpr(c)} <> b.${q(c)}`).join(" OR ")}`,
        order: keyOrder,
        make: (r) => {
          const initial = {}, nv = {};
          colsB.forEach((c, i) => { if (r["a" + i] !== r["b" + i]) { initial[c] = r["a" + i]; nv[c] = r["b" + i]; } });
          return diffMsg(file, "update", identFromKeys(r), initial, nv);
        },
      };
    }
    for (const [action, feed, tbl] of [["duplicate_a", "a", "ta"], ["duplicate_b", "b", "tb"]])
      defs[action] = {
        select: pk.map((_, i) => `__k${i} AS "k${i}"`).join(", "),
        from: `FROM ${tbl} GROUP BY ${kByIdx.join(", ")} HAVING COUNT(*) > 1`,
        order: keyOrder,
        make: (r) => ({ category: "validation", file, action: "duplicate_key", target: "row", feed, identifier: identFromKeys(r), note: DUPLICATE_NOTE }),
      };
  } else if (inB && !pk) {
    const sameCols = colsA.length > 0 && colsA.length === colsB.length && colsA.every((c) => colsB.includes(c));
    const sortedA = [...colsA].sort(), sortedB = [...colsB].sort();
    const distinct = (side, other, cols) => {
      const sel = cols.map((c) => q(c)).join(", ");
      return `(SELECT DISTINCT ${sel} FROM ${side}${other ? ` EXCEPT SELECT ${sel} FROM ${other}` : ""})`;
    };
    const rowObj = (cols) => (r) => Object.fromEntries(cols.map((c, i) => [c, r["d" + i]]));
    if (colsA.length)
      defs.delete = {
        select: sortedA.map((c, i) => `${q(c)} AS "d${i}"`).join(", "),
        from: `FROM ${distinct("ta", sameCols ? "tb" : null, sortedA)}`,
        order: sortedA.map((_, i) => `"d${i}"`).join(", "),
        make: (r) => diffMsg(file, "delete", rowObj(sortedA)(r)),
      };
    if (colsB.length)
      defs.add = {
        select: sortedB.map((c, i) => `${q(c)} AS "d${i}"`).join(", "),
        from: `FROM ${distinct("tb", sameCols ? "ta" : null, sortedB)}`,
        order: sortedB.map((_, i) => `"d${i}"`).join(", "),
        make: (r) => { const o = rowObj(sortedB)(r); return diffMsg(file, "add", o, undefined, o); },
      };
  }

  // Matérialise chaque catégorie (table m_<action> + __n) et récupère les compteurs.
  const counts = { delete: 0, add: 0, update: 0, duplicate_a: 0, duplicate_b: 0 };
  for (const [action, d] of Object.entries(defs)) {
    const t = `m_${action}`;
    await exec(con, `CREATE TEMP TABLE ${t} AS SELECT ${d.select}, row_number() OVER (ORDER BY ${d.order}) AS __n ${d.from}`);
    matTables.push(t);
    counts[action] = Number((await rows(con, `SELECT COUNT(*) AS n FROM ${t}`))[0].n);
  }
  // compteurs issus des messages JS (structure + validation colonnes/fichier)
  counts.file = head.filter((m) => m.target === "file").length;
  counts.columns_added = head.filter((m) => m.target === "column" && m.action === "add").length;
  counts.columns_removed = head.filter((m) => m.target === "column" && m.action === "delete").length;
  counts.validation_cols = validation.length;

  // ---- table unifiée `messages` (colonnes de l'onglet Écarts : Type|Niveau|Source|Clé|Valeur A|Valeur B|Note) ----
  const sortedA = [...colsA].sort(), sortedB = [...colsB].sort();
  const cleKeyed = pk ? `concat_ws(chr(10), ${pk.map((k, i) => `${lit(k + " = ")} || COALESCE("k${i}",'')`).join(", ")})` : "NULL";
  const rowStr = (cols, pfx) => cols.length
    ? `concat_ws(chr(10), ${cols.map((c, i) => `${lit(c + " = ")} || COALESCE("${pfx}${i}",'')`).join(", ")})` : "NULL";
  const changedStr = (side) => colsB.length
    ? `concat_ws(chr(10), ${colsB.map((c, i) => `CASE WHEN "a${i}" <> "b${i}" THEN ${lit(c + " = ")} || "${side}${i}" END`).join(", ")})` : "NULL";
  await exec(con, `CREATE TEMP TABLE messages (grp INT, sub BIGINT, type VARCHAR, niveau VARCHAR, source VARCHAR, cle VARCHAR, valeur_a VARCHAR, valeur_b VARCHAR, note VARCHAR)`);
  const ins = async (sql) => exec(con, `INSERT INTO messages ${sql}`);
  if (matTables.includes("m_delete"))
    await ins(`SELECT 2, __n, 'Suppression','Ligne',NULL, ${pk ? cleKeyed : rowStr(sortedA, "d")}, NULL, NULL, NULL FROM m_delete`);
  if (matTables.includes("m_add"))
    await ins(`SELECT 3, __n, 'Ajout','Ligne',NULL, ${pk ? cleKeyed : rowStr(sortedB, "d")}, NULL, ${pk ? rowStr(colsB, "v") : "NULL"}, NULL FROM m_add`);
  if (matTables.includes("m_update"))
    await ins(`SELECT 4, __n, 'Modification','Ligne',NULL, ${cleKeyed}, ${changedStr("a")}, ${changedStr("b")}, NULL FROM m_update`);
  for (const [t, feed] of [["m_duplicate_a", "a"], ["m_duplicate_b", "b"]])
    if (matTables.includes(t))
      await ins(`SELECT 5, __n, 'Clé dupliquée','Ligne',${lit(feed)}, ${cleKeyed}, NULL, NULL, ${lit(DUPLICATE_NOTE)} FROM ${t}`);
  // structure (fichier/colonnes) + validation colonnes : insérés depuis JS
  const vrows = [];
  let sub = 0;
  for (const m of head) if (m.target === "file")
    vrows.push([0, sub++, m.action === "add" ? "Ajout" : "Suppression", "Fichier", null, "filename = " + m.identifier.filename, null, null, null]);
  sub = 0;
  for (const m of head) if (m.target === "column")
    vrows.push([1, sub++, m.action === "add" ? "Ajout" : "Suppression", "Colonne", null, "column = " + m.identifier.column, null, null, null]);
  sub = 0;
  for (const m of validation)
    vrows.push(m.action === "empty_or_unreadable_file"
      ? [6, sub++, "Fichier vide", "Fichier", m.feed, "filename = " + m.identifier.filename, null, null, m.note]
      : [6, sub++, "Colonne manquante", "Colonne", m.feed, "column = " + m.identifier.column, null, null, m.note]);
  if (vrows.length) {
    const esc = (v) => (v == null ? "NULL" : lit(v));
    await exec(con, `INSERT INTO messages VALUES ${vrows.map((r) => `(${r[0]},${r[1]},${esc(r[2])},${esc(r[3])},${esc(r[4])},${esc(r[5])},${esc(r[6])},${esc(r[7])},${esc(r[8])})`).join(", ")}`);
  }
  matTables.push("messages");
  counts.total = Number((await rows(con, `SELECT COUNT(*) AS n FROM messages`))[0].n);
  counts.byType = {};
  for (const r of await rows(con, `SELECT type, COUNT(*) AS n FROM messages GROUP BY type`)) counts.byType[r.type] = Number(r.n);

  // ---- données brutes (onglet Données), matérialisées à la demande par source ----
  const dataLoaded = {};
  const ensureData = async (side) => {
    if (dataLoaded[side]) return;
    const cols = side === "a" ? colsA : colsB;
    await exec(con, `CREATE TEMP TABLE data_${side} AS SELECT * FROM ${readCsvSQL(`${side}__${safe}.csv`, cols)}`);
    matTables.push(`data_${side}`); dataLoaded[side] = true;
  };
  const likeWhere = (cols, q, col, val) => {
    const parts = [];
    if (q) parts.push(`(${cols.map((c) => `"${c}" ILIKE ${lit("%" + q + "%")}`).join(" OR ")})`);
    if (col && val) parts.push(`"${col}" ILIKE ${lit("%" + val + "%")}`);
    return parts.length ? "WHERE " + parts.join(" AND ") : "";
  };

  return {
    file, inA, inB, pk, colsA, colsB, head, validation, counts, keyDiff,
    async page(action, offset = 0, limit = 50) {
      const d = defs[action];
      if (!d) return [];
      const rs = await rows(con, `SELECT * FROM m_${action} WHERE __n > ${offset} AND __n <= ${offset + limit} ORDER BY __n`);
      return rs.map(d.make);
    },
    // onglet Écarts : page filtrée de la table unifiée (types = libellés, source = a/b)
    async messagesPage({ types = null, source = null } = {}, offset = 0, limit = 100) {
      const w = [];
      if (types && types.length) w.push(`type IN (${types.map(lit).join(", ")})`);
      if (source) w.push(`source = ${lit(source)}`);
      const where = w.length ? "WHERE " + w.join(" AND ") : "";
      const total = Number((await rows(con, `SELECT COUNT(*) AS n FROM messages ${where}`))[0].n);
      const rs = await rows(con, `SELECT type, niveau, source, cle, valeur_a, valeur_b, note FROM messages ${where} ORDER BY grp, sub LIMIT ${limit} OFFSET ${offset}`);
      return { total, rows: rs };
    },
    // onglet Données : page brute d'une source avec recherche/colonne/tri
    async dataPage(side, { q = null, col = null, val = null, sortCol = null, dir = "asc" } = {}, offset = 0, limit = 100) {
      await ensureData(side);
      const cols = side === "a" ? colsA : colsB;
      const where = likeWhere(cols, q, col, val);
      const order = sortCol ? `ORDER BY "${sortCol}" ${dir === "desc" ? "DESC" : "ASC"}` : "";
      const total = Number((await rows(con, `SELECT COUNT(*) AS n FROM data_${side} ${where}`))[0].n);
      const rs = await rows(con, `SELECT * FROM data_${side} ${where} ${order} LIMIT ${limit} OFFSET ${offset}`);
      return { total, cols, rows: rs };
    },
    async close() {
      for (const t of [...matTables, "ta", "tb", "ta_d", "tb_d"]) await exec(con, `DROP TABLE IF EXISTS ${t}`);
      for (const r of [`a__${safe}.csv`, `b__${safe}.csv`]) await db.dropFile(r).catch(() => {});
      await con.close();
    },
  };
}

// aEntries / bEntries : Map<nomFichier, Uint8Array>. Renvoie les messages par fichier.
export async function diffAll(db, aEntries, bEntries, profileName = "universal") {
  const normalizers = PROFILES[profileName] || {};
  const con = await db.connect();
  try {
    await con.query("SET preserve_insertion_order=true");
    const files = [...new Set([...aEntries.keys(), ...bEntries.keys()])].filter((f) => f.endsWith(".txt")).sort();
    const byFile = {};
    for (const f of files)
      byFile[f] = await diffFile(db, con, f, aEntries.get(f) || null, bEntries.get(f) || null, normalizers);
    return byFile;
  } finally {
    await con.close();
  }
}

// ---------- Libellés des identifiants ----------
// Nom lisible associé à un identifiant (ex. trip_id → trip_short_name), pour la colonne
// « Libellé ». Les identifiants sont normalisés selon le profil, comme les clés du diff.
// Source B prioritaire (semaine la plus récente), A en repli (ex. ligne supprimée).
const LABEL_SOURCES = [
  { kind: "trip", file: "trips.txt", id: "trip_id", cols: ["trip_short_name", "trip_headsign"],
    make: (r) => r.trip_short_name || r.trip_headsign || "" },
  { kind: "route", file: "routes.txt", id: "route_id", cols: ["route_short_name", "route_long_name"],
    make: (r) => {
      const s = (r.route_short_name || "").trim(), l = (r.route_long_name || "").trim();
      return s && l && l.startsWith(s) ? l : [s, l].filter(Boolean).join(" · ");
    } },
  { kind: "stop", file: "stops.txt", id: "stop_id", cols: ["stop_name"], make: (r) => r.stop_name || "" },
  { kind: "agency", file: "agency.txt", id: "agency_id", cols: ["agency_name"], make: (r) => r.agency_name || "" },
  { kind: "company", file: "companies.txt", id: "company_id", cols: ["company_name"], make: (r) => r.company_name || "" },
];

export async function buildLabels(db, aEntries, bEntries, profileName = "universal") {
  const norm = PROFILES[profileName] || {};
  const labels = Object.fromEntries(LABEL_SOURCES.map((s) => [s.kind, new Map()]));
  const con = await db.connect();
  try {
    for (const [side, entries] of [["a", aEntries], ["b", bEntries]]) {
      for (const src of LABEL_SOURCES) {
        const bytes = entries.get(src.file);
        if (!bytes) continue;
        const cols = uniqueNames(readHeader(bytes));
        const want = src.cols.filter((c) => cols.includes(c));
        if (!cols.includes(src.id) || !want.length) continue;
        const reg = `lbl_${side}__${src.file.replace(/[^A-Za-z0-9]/g, "_")}`;
        await db.dropFile(reg).catch(() => {});
        await db.registerFileBuffer(reg, bytes.slice());
        try {
          const idExpr = norm[src.id] ? norm[src.id](q(src.id)) : q(src.id);
          const rs = await rows(con, `SELECT ${idExpr} AS k, ${q(src.id)} AS raw, ${want.map((c) => q(c)).join(", ")} FROM ${readCsvSQL(reg, cols)} WHERE ${q(src.id)} IS NOT NULL`);
          const m = labels[src.kind];
          for (const r of rs) {
            const label = String(src.make(r) || "").trim();
            if (!label) continue;
            // B passe après A : il l'emporte. ID brut enregistré aussi : certaines colonnes
            // (from_stop_id de transfers…) ne sont pas normalisées par le profil.
            if (r.raw != null) m.set(String(r.raw), label);
            if (r.k != null) m.set(String(r.k), label);
          }
        } finally { await db.dropFile(reg).catch(() => {}); }
      }
    }
  } finally { await con.close(); }
  return labels;
}

// Libellé d'une clé rendue « col = valeur » (une ligne par colonne) : nom de chaque
// identifiant connu (trip_id, route_id, stop_id, agency_id, company_id, from_/to_…).
const LABEL_COL = /^(?:from_|to_)?(trip|route|stop|agency|company)_id$/;
export function labelFor(cle, labels) {
  if (!cle || !labels) return "";
  const out = [];
  for (const line of String(cle).split("\n")) {
    const i = line.indexOf(" = ");
    if (i < 0) continue;
    const m = LABEL_COL.exec(line.slice(0, i));
    if (!m) continue;
    const name = labels[m[1]] && labels[m[1]].get(line.slice(i + 3));
    if (name && !out.includes(name)) out.push(name);
  }
  return out.join(" / ");
}

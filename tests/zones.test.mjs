// Contrôle des zones : node tests/zones.test.mjs <référentiel.xlsx> <stopsA.txt> <stopsB.txt>
// Affiche le résultat en JSON (comparé à une vérification Python indépendante).
import fs from "node:fs";
import * as XLSX from "xlsx";
import { referentialFromWorkbook, referentialFromText, checkZones, parseCsv, problemOf } from "../src/zones.js";

const [refPath, aPath, bPath] = process.argv.slice(2);
if (!refPath) {
  // tests unitaires
  const assert = (c, m) => { if (!c) { console.error("ÉCHEC", m); process.exit(1); } };
  const codes = new Set(["00512000", "00000533"]);
  assert(problemOf("00512000", codes) === null, "valide");
  assert(problemOf("00000533 ", codes) === "espace", "espace");
  assert(problemOf(" 00000533", codes) === "espace", "espace devant");
  assert(problemOf("000", codes) === "hors", "hors");
  assert(problemOf("", codes) === "vide" && problemOf("  ", codes) === "vide", "vide");
  assert(problemOf("512000", codes) === "hors", "zéros perdus = hors");
  const p = parseCsv('a,b,"c,d"\r\n1,"x ""y""",\n2,"multi\nligne",z\n');
  assert(JSON.stringify(p.header) === '["a","b","c,d"]', "en-tête");
  assert(p.rows.length === 2 && p.rows[0][1] === 'x "y"' && p.rows[0][2] === "" && p.rows[1][1] === "multi\nligne", "lignes");
  const r = referentialFromText("t.csv", "Code zone;libellé\n00512000;A\n\"00000533\";B\n00512000;C\n\n");
  assert(r.header === "Code zone" && r.codes.size === 2 && r.dup === 1 && r.total === 3, "référentiel csv");
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([["zone"], ["00512000"], [8855]]);
  ws["A3"].z = "00000000";
  XLSX.utils.book_append_sheet(wb, ws, "x");
  const back = XLSX.read(XLSX.write(wb, { type: "array", bookType: "xlsx" }), { type: "array" });
  const rx = referentialFromWorkbook("t.xlsx", XLSX, back);
  assert(rx.numeric === 1 && rx.codes.has("00008855") && rx.codes.has("00512000"), "nombre formaté 00000000 : " + [...rx.codes]);
  const stA = "stop_id,stop_name,zone_id,location_type\nS1,Gare,00512000,1\nS2,RN,00000533 ,0\nS3,Port,999,0\n";
  const stB = "stop_id,stop_name,zone_id,location_type\nS1,Gare,00512000,1\nS2,RN,00000533 ,0\nS4,Plage,777,0\nS5,Vide,,0\n";
  const res = checkZones(Buffer.from(stA), Buffer.from(stB), { name: "t", codes, total: 2, dup: 0, numeric: 0 });
  const st = Object.fromEntries(res.groups.map((g) => [JSON.stringify(g.zone), g.status]));
  assert(st['"777"'] === "nouveau" && st['""'] === "nouveau" && st['"00000533 "'] === "deja" && st['"999"'] === "corrige", "statuts " + JSON.stringify(st));
  assert(res.summary.codes === 3 && res.summary.entries === 3 && res.summary.newCodes === 2 && res.summary.fixedCodes === 1, "résumé");
  const noZone = checkZones(Buffer.from("stop_id,stop_name\nS1,A\n"), null, { name: "t", codes, total: 2 });
  assert(noZone.a.hasZone === false && noZone.b === null && noZone.groups.length === 0, "sans colonne / sans fichier");
  console.log("zones : tests unitaires OK");
  process.exit(0);
}
const buf = fs.readFileSync(refPath);
const ref = /\.xlsx?$/i.test(refPath) ? referentialFromWorkbook(refPath, XLSX, XLSX.read(buf, { type: "buffer" })) : referentialFromText(refPath, buf.toString("utf8"));
const res = checkZones(fs.readFileSync(aPath), fs.readFileSync(bPath), ref);
console.log(JSON.stringify({ ref: res.ref, a: res.a, b: res.b, summary: res.summary,
  groups: res.groups.map((g) => ({ zone: g.zone, status: g.status, problem: g.problem, n: g.items.length, countA: g.countA,
    stops: g.items.map((a) => [a.stop_id, a.location_type, a.stop_name]).sort() })) }));

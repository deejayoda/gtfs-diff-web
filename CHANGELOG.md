# Changelog

Versions de la version web (`gtfs-diff.html`). Le numéro vient de `package.json`
et s'affiche dans l'en-tête de l'outil.

## 1.2.1 — 2026-12-11

### Corrigé
- Profil `ZOU ! scolaire` : une gare (`XC`) et son arrêt (`X`) ne sont plus
  fusionnés. Un changement sur la gare passait inaperçu. Dans `stops.txt`, la clé
  est désormais `stop_id` + `location_type` (écarts et vue d'ensemble).

## 1.2.0 — 2026-12-09

### Ajouté
- **Export global des écarts** (vue d'ensemble) : un seul fichier avec les écarts de
  toutes les tables, colonne « Fichier » en tête, filtrable par type d'écart
  (ex. uniquement les modifications). Retour des utilisateurs.
  - **CSV** : complet, quelle que soit la taille.
  - **Excel** : onglet « Synthèse » (compteurs par fichier) + onglet « Écarts »,
    plafonné à 300 000 lignes ; les fichiers sont traités du plus petit au plus
    gros, donc seul le plus volumineux peut être tronqué, et la synthèse l'indique.

### Corrigé
- **Fichier double-clic, profil ZOU ! scolaire** : la comparaison plantait sur
  `stops.txt` (« Parser Error »). Le script de build corrompait l'expression qui
  retire le suffixe `C` des arrêts en l'injectant dans le HTML. La version
  hébergée et le profil Universel n'étaient pas touchés. Le build vérifie désormais
  que le code injecté est intact.

### Modifié
- Les CSV (par fichier et global) commencent par un BOM UTF-8 : les accents
  s'affichent correctement à l'ouverture dans Excel.

## 1.1.0 — 2026-11-23

### Corrigé
- `companies.txt` (extension Pégase) est apparié par `company_id` : modifier un
  champ (ex. `company_name`) apparaît comme **modification**, plus comme
  suppression + ajout. Retour des utilisateurs.
- Colonne « Δ lignes » : le `0 %` n'est plus coloré. La couleur indique seulement
  le sens de la variation (rouge = plus de lignes dans B, bleu = moins).

### Ajouté
- Numéro de version dans l'en-tête.

## 1.0.0 — 2026-11-04

Première version diffusée, à parité avec l'outil desktop :
- fichier unique `gtfs-diff.html`, ouvert par double-clic, hors ligne ;
- vue d'ensemble, détail par table (onglets **Écarts** et **Données**, export
  Excel/CSV), analyses de dérive ;
- profils `universel` et `ZOU ! scolaire` ;
- moteur validé contre le moteur Python de référence.

# Changelog

Versions de la version web (`gtfs-diff.html`). Le numéro vient de `package.json`
et s'affiche dans l'en-tête de l'outil.

## 1.4.0 — 2026-12-17

Nouvelle interface et contrôle des zones tarifaires (retours des utilisateurs du 15/12).
La version desktop sera alignée dans sa prochaine version.

### Corrigé
- **La vue d'ensemble pouvait afficher « OK » alors que des valeurs avaient changé.**
  Elle ne regardait que la structure (nombre de lignes, colonnes, identifiants). Exemple :
  un `stop_name` et un `zone_id` modifiés dans `stops.txt` donnaient « OK » et « 0 table
  impactée ». Désormais, les écarts de chaque table sont calculés juste après la
  comparaison (une dizaine de secondes sur un gros flux ZOU) et la synthèse s'appuie dessus.

### Ajouté
- **Synthèse basée sur les écarts** : statut Modifié / Identique ; trois indicateurs
  (écarts avec ajouts · suppressions · modifications, tables modifiées, avertissements
  zones) ; tableau des tables avec leurs compteurs, tables identiques regroupées ;
  aperçu des premiers écarts de la table la plus modifiée.
- **Onglet « Zones tarifaires »** : contrôle des `zone_id` de `stops.txt` (A et B)
  contre un référentiel optionnel (.xlsx ou .csv, codes sur la première colonne, lus en
  texte), chargé avant ou après la comparaison. Avertissements : hors référentiel, espace
  en trop, vide. Une ligne par code à corriger, dépliable par arrêt ; statut nouveau dans
  B / déjà dans A / corrigé dans B ; filtres (type d'arrêt, problème, statut) ; exports
  Excel / CSV ; onglet `zones_tarifaires` dans l'export global.
- **Nouvelle mise en page** : le formulaire se replie en une barre après la comparaison
  (« Modifier la comparaison » le rouvre) ; trois onglets (Vue d'ensemble, Détail par
  table, Zones tarifaires) ; export global à droite des onglets ; dans le détail, une
  liste unique des tables avec leur nombre d'écarts, et les analyses de dérive dessous.

### Modifié
- Une couleur = un sens : bleu action, vert ajout, rouge suppression, violet
  modification, orange avertissement zones (orange plein : nouveau dans B).
- La pastille « Région Sud · ZOU » n'a plus l'aspect d'un bouton.

## 1.3.1 — 2026-12-15

Mise à jour des dépendances, sans changement de fonctionnement.

### Sécurité
- SheetJS (`xlsx`) 0.18.5 → 0.20.3, version corrigée distribuée par SheetJS
  (cdn.sheetjs.com ; npm n'est plus mis à jour) : avis GHSA-4r6h-8v6p-xvw6 et
  GHSA-5pgg-2g8v-p4x9. L'outil n'était pas exposé : ces failles concernent la
  lecture de fichiers Excel, l'outil ne fait qu'en écrire.
- esbuild 0.24 → 0.28 : avis GHSA-67mh-4wv8-2f99 (serveur de développement,
  non utilisé ici).

### Retiré
- `_ts_out.txt`, fichier de test committé par erreur.

## 1.3.0 — 2026-12-15

Mêmes fonctions que la version desktop 1.3.0 (`GTFSDiffTool.exe`).

### Ajouté
- **Colonne « Libellé »** à côté de la clé, partout : onglet Écarts, exports par
  fichier, export global. Nom associé aux identifiants de la clé :
  `trip_id` → `trip_short_name` (ou `trip_headsign`), `route_id` → numéro · nom de
  ligne, `stop_id` → `stop_name`, `agency_id` → `agency_name`,
  `company_id` → `company_name`, y compris `from_` / `to_`. Nom pris dans la source
  B, ou A si l'objet a été supprimé. Retour des utilisateurs.
- **Export global Excel : un onglet par fichier** (au lieu d'un onglet « Écarts »
  unique), après l'onglet « Synthèse » qui donne le nom de chaque onglet. Toujours
  300 000 lignes au total au plus, seul le plus gros fichier est tronqué.
  Retour des utilisateurs.

### Modifié
- Fichiers Excel compressés : l'export global d'un gros flux passe d'environ
  170 Mo à 44 Mo.

### Corrigé
- Profil `ZOU ! scolaire` : une gare (`XC`) et son arrêt (`X`) ne sont plus
  fusionnés ; dans `stops.txt`, la clé est `stop_id` + `location_type`. Même
  correction que la version desktop (identités des arrêts dans l'analyse de dérive
  et le bloc Identifiants comprises).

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

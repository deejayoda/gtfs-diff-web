# Guide utilisateur — Comparaison de flux GTFS

Cet outil compare **deux flux GTFS** (une source **A** et une source **B**) et met en évidence tout ce qui a changé : fichiers, colonnes, lignes ajoutées / supprimées / modifiées, et une analyse de dérive par ligne. Il existe en deux versions qui affichent **exactement les mêmes résultats** :

- **Version desktop** : l'application Windows `GTFSDiffTool.exe`.
- **Version web** : un fichier `gtfs-diff.html` qui s'ouvre dans le navigateur.

> **Version 1.4.0.** Ce guide décrit la nouvelle interface (barre repliée, onglets, synthèse basée sur les écarts, zones tarifaires). Elle est disponible dans la version web ; la version desktop sera alignée dans sa prochaine version.

> **Confidentialité.** Dans les deux cas, la comparaison se fait **sur votre poste**. Aucun fichier n'est envoyé sur Internet.

---

## 1. Quelle version utiliser ?

| | Version desktop (.exe) | Version web (.html) |
|---|---|---|
| Installation | Aucune, mais l'exécutable peut être bloqué par l'antivirus (CrowdStrike) | Aucune |
| Lancement | Double-clic sur `GTFSDiffTool.exe` | Double-clic sur `gtfs-diff.html` |
| Fonctionne hors ligne | Oui | Oui |
| Navigateur requis | Non | Edge ou Chrome (récent) |
| Fichier à distribuer | L'exécutable | Un seul fichier HTML (~48 Mo) |

Si l'exécutable est bloqué sur votre poste, **utilisez la version web** : c'est un simple fichier à ouvrir, sans installation ni connexion.

---

## 2. Démarrer

### Version desktop
Double-cliquez sur `GTFSDiffTool.exe`. L'application s'ouvre dans sa propre fenêtre.

### Version web
1. Enregistrez le fichier `gtfs-diff.html` où vous voulez (par ex. votre bureau).
2. Double-cliquez dessus : il s'ouvre dans votre navigateur par défaut.
3. L'ouverture prend quelques secondes la première fois (l'outil se charge entièrement), puis tout est instantané.

---

## 3. Lancer une comparaison

1. **Source A** et **Source B** : pour chacune, glissez-déposez un fichier ZIP GTFS, ou cliquez pour le choisir.
2. **Libellé** (facultatif) : un nom lisible pour chaque source (sinon le nom du fichier est utilisé). Pratique pour s'y retrouver, par ex. « Pégase2 » et « SIBR ».
3. **Profil de comparaison** :
   - **🌐 Universel (standard GTFS)** : compare les identifiants tels quels, sans transformation.
   - **🚌 ZOU ! scolaire** : normalise les identifiants avant comparaison (retire les préfixes type `ZOS:` / `CFP:` et le suffixe `C` des arrêts). À utiliser pour comparer deux systèmes qui nomment les mêmes objets différemment (par ex. Pégase2/Chouette vs Pégase3/SIBR).
4. **Référentiel zones tarifaires** (facultatif) : la liste des codes de zones tarifaires, en `.xlsx` ou `.csv`, codes sur la première colonne. Voir §7. Vous pouvez aussi le charger plus tard, depuis l'onglet **Zones tarifaires**.
5. Cliquez sur **Lancer la comparaison**.

Le formulaire se replie alors en une **barre** qui rappelle la comparaison : libellé et nom de fichier de chaque source, profil, référentiel, durée. **Modifier la comparaison** rouvre le formulaire (changer un fichier, le profil ou le référentiel, puis relancer) ; **Annuler** le referme.

> **Quel profil choisir ?** Si vous comparez deux exports du **même** réseau produits par **deux systèmes différents**, prenez **ZOU ! scolaire** : sans cela, des identifiants pourtant équivalents apparaîtront comme « supprimés d'un côté / ajoutés de l'autre » au lieu de « modifiés ».

---

## 4. Les trois onglets

Sous la barre, trois onglets : **Vue d'ensemble**, **Détail par table** (avec le nombre de tables modifiées) et **Zones tarifaires** (avec le nombre d'avertissements, sur fond orange plein s'il y en a de nouveaux dans B). À droite, l'**export global**.

### Code couleur
Une couleur a un seul sens dans toute l'interface : **bleu** = bouton ou lien, **vert** = ajout (ou « identique »), **rouge** = suppression, **violet** = modification, **orange** = avertissement zones tarifaires (orange plein = nouveau dans B).

## 5. La vue d'ensemble

Juste après la comparaison, l'outil calcule les écarts de **chaque table**, de la plus petite à la plus grosse : la synthèse se remplit au fil de l'eau (« Calcul des écarts… 7/13 tables »). Sur un gros flux ZOU, comptez une dizaine de secondes.

- **Statut global** : **Modifié** dès qu'une table a au moins un écart (ou qu'un fichier est ajouté / retiré), **Identique** sinon.
- **Trois indicateurs** :
  - *Écarts* : le total, avec sa répartition ajouts · suppressions · modifications (et les contrôles : clés dupliquées, colonnes manquantes, fichiers vides).
  - *Tables modifiées* : parmi les tables communes, plus les tables ajoutées ou absentes de B.
  - *Zones tarifaires* : le nombre d'avertissements, dont les nouveaux dans B, si un référentiel est chargé.
- **Tableau des tables** : les tables modifiées d'abord, triées par nombre d'écarts, avec les ajouts, suppressions, modifications, contrôles, la variation du nombre de lignes et le statut. Les tables **identiques** sont regroupées sur une ligne (**afficher** pour les voir). Cliquez sur un nom de table pour ouvrir son détail.
- **Variations de volume** : les tables dont le nombre de lignes varie fortement (voir la sévérité ci-dessous).
- **Aperçu des écarts** : les 5 premiers écarts de la table la plus modifiée.

> Avant la 1.4.0, la vue d'ensemble ne regardait que la structure (nombre de lignes, colonnes, identifiants) : une table dont seules des **valeurs** avaient changé restait « OK ». Ce n'est plus le cas.

### Export global
À droite des onglets, **Export global (toutes les tables)** produit un seul fichier avec les écarts de **toutes** les tables, avec la colonne **Libellé** :

- **Type d'écart** : tous, ou seulement les ajouts, suppressions, modifications, clés dupliquées, contrôles de validation.
- **Excel** : un onglet **Synthèse** (nombre d'écarts par fichier et par type, et nom de l'onglet correspondant), puis **un onglet par fichier** ayant des écarts (`stops`, `trips`, `routes`…), et un onglet **zones_tarifaires** si un référentiel est chargé. Excel est limité à 300 000 lignes au total : sur de très gros flux (ex. `shapes.txt` à plus d'un million d'écarts), seul l'onglet du plus gros fichier est tronqué et la Synthèse l'indique (comparer « Écarts (filtre) » et « Lignes exportées »). Dans ce cas, utilisez le CSV.
- **CSV** : un seul tableau, colonne **Fichier** en tête, complet quelle que soit la taille (avec les avertissements zones en fin de fichier).

### Comprendre la sévérité des variations de volume
| Niveau | Signification |
|---|---|
| 🔴 **CRITIQUE** | Variation ≥ 30 %, ou fichier présent d'un seul côté, ou fichier vide d'un côté |
| 🟠 **IMPORTANT** | Variation ≥ 10 % |
| 🟡 **NOTABLE** | Variation ≥ 5 %, ou un écart de colonnes |

---

## 6. Le détail par table

À gauche, la **liste des tables** avec leur nombre d'écarts (les plus modifiées en haut), puis les **analyses de dérive**. Cliquez sur une table pour afficher à droite :

- Une **carte descriptive** : nom et rôle du fichier, nombre d'écarts, **clé** GTFS, **champs sensibles**, volumétrie A/B, écart de colonnes, et un encadré **À savoir** qui explique ce qu'un écart signifie pour ce fichier.
- Le bloc **Identifiants** (pour les fichiers à clé simple) : nombre d'IDs communs, ajoutés (B), supprimés (A), et éventuellement des **collisions** (voir §9).
- Deux onglets : **Écarts** et **Données**.

### Onglet « Écarts »
La liste des différences ligne à ligne, appariées par la **clé GTFS** :

- Colonnes : **Type** (Ajout / Suppression / Modification…), **Niveau** (Ligne / Colonne / Fichier), **Source** (A ou B pour les contrôles), **Clé**, **Libellé**, **Valeur A**, **Valeur B**, **Note**.
- **Libellé** : le nom qui correspond aux identifiants de la clé, pour reconnaître la ligne sans connaître les IDs par cœur :

  | Identifiant | Libellé affiché |
  |---|---|
  | `trip_id` | `trip_short_name` (à défaut `trip_headsign`) |
  | `route_id` | numéro · nom de la ligne (`route_short_name` · `route_long_name`) |
  | `stop_id` | `stop_name` |
  | `agency_id` | `agency_name` |
  | `company_id` | `company_name` |

  Valable aussi pour `from_stop_id` / `to_stop_id` (transfers.txt), etc. ; plusieurs noms sont séparés par « / ». Le nom vient de la source **B**, ou de **A** si l'objet a été supprimé. Vide quand la clé ne contient aucun de ces identifiants (ex. `shapes.txt`, `calendar_dates.txt`) ou que le nom n'est pas renseigné. Pour `stop_times.txt`, la clé est `trip_id` + `stop_sequence` : le libellé est celui du trip.
- **Filtres** : par **Type** et par **Source**.
- **Exporter cette table** : boutons **Excel** et **CSV** (l'export respecte les filtres en cours).
- **Pagination** en bas (Précédent / Suivant / aller à une page).

Une **modification** signifie que la ligne existe des deux côtés (même clé) mais qu'un ou plusieurs champs ont changé : seuls les champs modifiés sont affichés, avec l'ancienne (A) et la nouvelle (B) valeur.

### Onglet « Données »
Le contenu **brut** d'un fichier, tel quel :

- **Source affichée** : basculez entre A et B.
- **Recherche globale**, filtre par **colonne**, **tri** croissant/décroissant.
- **Lignes par page** et pagination (aller à une page).

### Analyses de dérive
Sous la liste des tables, des vues synthétiques :

- **Trajets par ligne** : combien de trajets (`trips`) chaque ligne gagne ou perd entre A et B.
- **Horaires par ligne** : idem pour les `stop_times`.
- **Arrêts présents d'un seul côté** : les arrêts de A absents de B, et inversement.
- **Stats arrêts / calendriers / tracés** : volumétrie et statistiques (nombre de points de tracé, moyenne, médiane, etc.).
- **Lignes — champs modifiés** : les lignes (`routes`) dont un champ a changé (nom, type…).

---

## 7. Zones tarifaires

Ce contrôle vérifie que chaque `zone_id` de `stops.txt` figure dans la **liste officielle des zones tarifaires**. Il est **facultatif** : sans référentiel, l'onglet explique simplement comment en charger un.

**Le référentiel** : un fichier `.xlsx` (première feuille) ou `.csv` / `.txt` (séparateur `;`, `,` ou tabulation), avec les codes sur la **première colonne**. Une première ligne sans chiffre (« Code zone ») est ignorée comme en-tête. Chargez-le dans le formulaire, ou après la comparaison dans l'onglet **Zones tarifaires** (bouton ou glisser-déposer) : le contrôle se fait aussitôt, sans relancer la comparaison. **Changer de fichier** et **Retirer** sont dans l'onglet.

**Tout est lu en texte** : `00008855` reste `00008855`. Sous le nom du fichier, l'outil indique ce qu'il a compris (nombre de codes, doublons). Si des codes sont au **format Nombre** dans Excel, il le signale : ils sont lus tels qu'Excel les affiche, mais si la colonne a été réenregistrée sans le format `00000000`, les zéros en tête sont perdus et ces codes ne correspondront plus. Gardez la colonne au format **Texte**.

**Ce qui est signalé** (un simple avertissement, rien n'est bloquant) :

| Problème | Exemple |
|---|---|
| **Hors référentiel** | `00422600` n'est pas dans la liste |
| **Espace en trop** | `"00000533 "` : le code existe, mais avec une espace en fin (marquée ␣) |
| **Vide** | `zone_id` non renseigné |

Tous les types d'arrêt sont contrôlés (arrêts, gares…) ; le filtre **Type d'arrêt** permet de n'en garder qu'un.

**Une ligne par code à corriger** (car on corrige un code, pas un arrêt), avec le nombre d'arrêts et de gares concernés et leurs noms. Cliquez sur la ligne pour voir chaque `stop_id`. Le **statut** compare B à A :

- **Nouveau dans B** (orange plein) : ce code n'était pas en anomalie dans A. C'est le plus important pour une comparaison d'une semaine sur l'autre.
- **Déjà dans A** : l'anomalie existait déjà (entre parenthèses, le nombre d'entrées dans A s'il a changé).
- **Corrigé dans B** : le code était en anomalie dans A et ne l'est plus.

**Exporter ces avertissements** (Excel ou CSV) donne une ligne par arrêt : `zone_id`, problème, statut, source, `stop_id`, libellé, type. Le `zone_id` est écrit en texte (zéros et espaces conservés).

---

## 8. Comment les lignes sont appariées

- Les lignes sont rapprochées par la **clé primaire de la spécification GTFS** (ex. `stop_times.txt` : `trip_id` + `stop_sequence`). Un changement de `stop_id` à une séquence donnée est donc une **modification**, pas une suppression + un ajout.
- Les fichiers **sans clé connue** sont comparés **ligne entière** (ajouts / suppressions uniquement).
- Une **clé présente plusieurs fois** dans un fichier est signalée (« clé dupliquée ») ; seule la dernière occurrence est comparée.

---

## 9. Cas ZOU : normalisation et collisions

Quand vous comparez deux systèmes (ex. **Pégase2/Chouette** en A et **Pégase3/SIBR** en B) :

- Les identifiants n'ont pas la même forme (`ZOS:1007457` d'un côté, un identifiant différent de l'autre). Le profil **ZOU ! scolaire** retire les préfixes/suffixes pour rapprocher ce qui est comparable.
- Une **collision** apparaît quand la normalisation fait correspondre **plusieurs identifiants bruts distincts** à un même identifiant normalisé. C'est un signal utile : il indique que deux objets différents deviennent indistinguables une fois normalisés (à vérifier au cas par cas).
- Si, même après normalisation, presque tout apparaît en « ajouté / supprimé » sans « modifié », c'est généralement que les **deux flux ne décrivent pas le même périmètre**, ou que leurs **systèmes d'identifiants sont incompatibles** (aucune normalisation ne peut alors les rapprocher).

---

## 10. Questions fréquentes

**Rien ne part sur Internet ?**
Non. Tout le calcul se fait sur votre poste, hors ligne.

**La version web met du temps à s'ouvrir / à afficher une grosse table.**
C'est normal : le fichier embarque tout le moteur de calcul, et certains fichiers (ex. `shapes.txt`, plusieurs millions de lignes) sont volumineux. Le premier affichage peut prendre quelques secondes ; ensuite c'est fluide. L'affichage est paginé, jamais chargé d'un seul bloc.

**Quel navigateur pour la version web ?**
Edge ou Chrome récents. (Non testé sur Firefox.)

**L'exécutable est bloqué par l'antivirus.**
Utilisez la version web : c'est un simple fichier HTML, sans lien externe. La validation de l'exécutable reste du ressort de votre équipe sécurité.

**Les deux versions donnent-elles les mêmes chiffres ?**
Oui. Le moteur de la version web a été vérifié pour produire exactement les mêmes résultats que la version desktop.

---

*Outil interne — Comparaison de flux GTFS · Région Sud / ZOU !*

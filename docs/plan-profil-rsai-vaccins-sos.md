# Plan & réalisation — Profil RSAI, avis, vaccins et simulation SOS

Date : 27/11/2026

## 1. Simulation de l'expiration SOS (sans attendre 5 h)

- Routes admin/développeur :
  - `POST /api/sos/:sosId/simuler` : `heuresRestantes` (0–5), `scansUtilises` (0–5), `expirer`.
  - `POST /api/sos/:sosId/simuler-expiration` : expire immédiatement.
- Le QR redevient public après expiration ; un rôle non admin/dev reçoit `403`.
- Interface dossier enfant : boutons « Remettre à 5 h », « Remplir 5 scans », « Simuler l'expiration ».
- Test d'intégration : `integration-sos-simulation-temps` (aucune attente réelle).
- Consigne QA mise à jour dans `.opencode/agents/qa-sos-urgence.md`.
- Concurrence : transaction sérialisable avec 3 tentatives, refus journalisés (`sos_scan_refuse`).
- Retrait du consentement `acces_urgence_qr` : fermeture immédiate des fenêtres ouvertes (`sosClotures`).
- Les fenêtres `sans_partage` sont clôturées par un nouveau SOS.
- Démo : plus de faux partage QR sans consentement parental.
- Simulation : ne supprime jamais les traces réelles ; désactivée en production sauf `SOS_SIMULATION_ENABLED=true`.
- L'outil migrations du développeur fonctionne en ESM (`fileURLToPath(import.meta.url)`), et le superadmin n'est plus traité comme développeur.

## 2. Avis conditionnés à une mission effectuée et terminée

- Une mission terminée = affectation commencée, non révoquée, avec `dateFin` passée ou `statut = terminee`.
- Crèche → RSAI : `POST /api/rsai/:rsaiId/avis`, refus `403` sans mission terminée.
- RSAI → crèche : `POST /api/etablissements/:etablissementId/avis-rsai`, même règle.
- Admin : bouton « Terminer » sur une affectation et champ Statut (`active`, `terminee`, `revoquee`).
- Les boutons « Noter » sont désactivés tant que la mission n'est pas terminée.

## 3. RSAI de la même région et fiche complète

- Modèle `User` enrichi : adresse, code postal, ville, région, secteur, latitude/longitude, présentation, expérience, langues, disponibilités.
- `GET /api/rsai/alentours` (crèche) : RSAI de la même région, triées par distance.
- `GET /api/rsai/:rsaiId` : fiche complète + missions terminées + note + avis + éligibilité à la notation.
- Fiche web `/fiche-rsai/:rsaiId` : avatar, état civil, coordonnées, localisation, présentation, expérience, langues, disponibilités, missions et avis.
- Région déduite du code postal si elle n'est pas renseignée (`src/lib/geo.js`).

## 4. Référentiel vaccinal

- Migration `20261127150000_profils_rsai_vaccins_reference` :
  - table `VaccinReference` (nationale si `etablissementId = null`) ;
  - socle national initial : 7 obligatoires + 5 recommandés.
- Admin : `/admin/vaccins` pour gérer le socle national.
- Crèche : `/vaccins-obligatoires` pour ajouter/modifier ses propres vaccins, sans toucher au national ni aux autres crèches.
- Inscription : `/enfants/nouveau` affiche les vaccins obligatoires/recommandés de la crèche.
- Dossier enfant : carnet dynamique avec statut par vaccin et bilan obligatoires/recommandés.
- `GET /api/vaccins-reference/enfant/:enfantId` calcule le statut à partir du carnet réel.

## 5. Outils techniques réservés au développeur

- Suppression du panneau migrations du tableau de bord admin.
- « Routes manquantes » retiré du menu de tous les rôles sauf Développeur.
- `/migrations` et `/routes-manquantes` redirigent tout autre rôle.
- `devMigrations` documenté uniquement pour le rôle `dev`.

## 6. Vérifications

- `node --check` sur le backend, `prisma validate`, `prisma migrate diff` sans dérive.
- Web : `tsc`, Vitest, build.
- Mobile : `tsc`, Jest, export web, E2E Playwright.
- Pôle Test : suites `static`, `api`, `integration`, `web`, `pwa`, `mobile`.
- Tests d'intégration ajoutés : simulation SOS, proximité/fiche/avis RSAI, vaccins national/local/enfant.

## 7. Limites

- Caméra, GPS réel, biométrie, notifications push et installation PWA native nécessitent un appareil physique.
- Les RSAI importées sans adresse n'ont pas de région tant que l'administration ne complète pas leur fiche.
- Le dépôt mobile n'a pas de remote Git configuré : le front poussé est le web (`KIDS_MED_V3`) et le back (`kidsmed-backend-final`).

# Runbook de mise en production et retour arrière

Date : 27/11/2026 · Périmètre : API `backendKids` (Render) et web `KidsMedia` (Vercel/Lovable).

## Avant le déploiement

1. Vérifier que la recette complète est GO :
   ```bash
   node scripts/pole-test/run-all.mjs
   ```
2. Faire une sauvegarde PostgreSQL logique :
   ```bash
   pg_dump "$DATABASE_URL" --format=custom --file="kidsmed-$(date +%Y%m%d-%H%M).dump"
   ```
3. Relever les SHA déployés :
   ```bash
   git -C kidsmed-backend-final rev-parse HEAD
   git -C KIDS_MED_V3 rev-parse HEAD
   ```

## Déploiement

- Backend : `git push` sur `main` du dépôt `backendKids`. Render exécute
  `npm install && npm run build && npm run import:partenaires` puis `npm start`.
  `npm run build` applique `prisma migrate deploy`.
- Web : `git push` sur `main` du dépôt `KidsMedia`. Vercel/Lovable reconstruit
  l'application TanStack Start.
- Les migrations sont additives (colonnes nullable, nouvelle table
  `VaccinReference`). L'ancien code reste compatible avec la base migrée.

## Vérifications après déploiement

```bash
curl -fsS https://backendkids.onrender.com/api/health
node scripts/pole-test/run-all.mjs --suite=api --api-url https://backendkids.onrender.com/api
```

Contrôles manuels minimaux :

1. `/admin/vaccins` : ajouter puis désactiver un vaccin, vérifier le journal.
2. `/rsai-annuaire` avec une crèche : RSAI de la région puis fiches « région non
   renseignée » ; compléter une fiche RSAI importée.
3. `/vaccins-obligatoires` avec une crèche : ajout local invisible pour une autre crèche.
4. Dossier enfant : carnet vaccinal dynamique et bilan.
5. SOS : simulation uniquement si `SOS_SIMULATION_ENABLED=true` sur un
   environnement de test ; en production publique, la simulation doit répondre 403.

## Retour arrière

1. Web : redéployer le SHA précédent depuis Vercel/Lovable (`47f35f4` avant cette livraison).
2. API : redéployer le SHA précédent depuis Render (`f21085e` avant cette livraison).
3. Les migrations étant additives, l'ancien code peut fonctionner sans restauration.
4. En cas de corruption de données uniquement :
   ```bash
   pg_restore --clean --if-exists --dbname="$DATABASE_URL" kidsmed-YYYYMMDD-HHMM.dump
   ```
   Cette opération supprime les données créées après la sauvegarde (SOS, avis,
   vaccins). Elle doit être validée par la direction et tracée.
5. Désactiver immédiatement une simulation problématique :
   `SOS_SIMULATION_ENABLED=false` puis redéploiement/redémarrage Render.

## Support et astreinte

- Incident applicatif : ouvrir un ticket depuis l'espace **Support** (`/dev/support`
  ou le bouton ticket), avec la page, le rôle, l'heure et l'identifiant concerné.
- Incident de sécurité ou de données de santé : alerter immédiatement le
  responsable technique et le référent santé, puis désactiver la fonction
  concernée (variable d'environnement) sans attendre la correction.
- Les numéros d'astreinte et les noms des responsables sont tenus dans le
  registre d'exploitation de l'organisation, hors dépôt Git.
- Les journaux utiles sont `/admin/logs`, `/dev/erreurs` et la console Render.

## Limites connues

- Les comptes RSAI importés n'ont pas d'adresse : l'annuaire les affiche en
  « région non renseignée » jusqu'à complétion par l'administration.
- Caméra, GPS réel, biométrie, notifications push et installation PWA native
  nécessitent un appareil physique et du HTTPS.
- Le dépôt `App-Mobile` n'a pas de remote Git configuré.

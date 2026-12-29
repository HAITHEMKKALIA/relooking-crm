# Déploiement Belvédère CRM

## Environnement

- Projet Manus WebDev : backend Node.js/Express, base MySQL gérée.
- Visibilité du site réglée sur `owner` ; l’application conserve sa connexion CRM obligatoire.
- Secrets `RELOOKING_ADMIN_PASSWORD` et `RELOOKING_SESSION_SECRET` fournis via l’interface protégée. Ne jamais les ajouter aux fichiers du projet.
- Les exports sources contenant des données CRM sont exclus de Git et de l’image conteneur (`.gitignore`, `.dockerignore`). Le serveur ne sert que ses ressources explicitement autorisées.

## Import exécuté

Le snapshot `database/managed-export.json` et le journal de trésorerie `data/cash-ledger.json` ont été chargés dans la base MySQL gérée. Contrôles de volume :

- 1 058 clients ; 123 services ; 11 898 rendez-vous ; 862 factures.
- 3 186 lignes de facture ; 2 377 paiements.
- 1 388 mouvements de trésorerie ; 365 avances ; 517 dépenses.
- Les soldes du 14/12/2026 correspondent aux valeurs attendues par l’import : caisse 3 453,473 DT ; banque 2 199,615 DT.

L’archive indiquait 1 593 lignes de facture et 317 paiements dans son snapshot, mais décrivait aussi une divergence après migrations/importations (3 186 lignes et 2 377 paiements observées précédemment). Aucune ligne n’a été supprimée ou fusionnée. Une réconciliation métier reste requise avant tout nettoyage ; conserver toutes les lignes est intentionnel.

## Vérifications effectuées

- `npm run check` et `npm test` réussis.
- `/api/health` répond 200 avec persistance `managed-mysql`.
- Connexion admin et session testées avec succès ; les routes métier répondent 401 sans session.
- `/app.html` redirige sans session ; un export JSON privé répond 404.
- Le contrôle transactionnel du journal de trésorerie a réussi.

## Données de restauration

Les fichiers source ignorés ne sont pas distribués avec le dépôt ou l’image publiée. Pour restaurer une autre base, utiliser de nouveau l’archive ZIP originale et les scripts `database/import-managed-database.js` et `database/import-cash-ledger.js`, puis vérifier les soldes. Ne pas relancer une importation à l’aveugle sur la base en service.

## Autorisations par employé

- Catalogue unique dans `permissions.js` (serveur et navigateur). Colonne `perms_json` ajoutée automatiquement à `relooking_auth_users` au démarrage.
- Sans valeur enregistrée, chaque nouvelle autorisation hérite de l'ancien comportement (ex. « Liste des factures » suit « Edition de facture »), donc aucun employé existant ne perd d'accès à la mise à jour.
- Contrôle appliqué côté serveur (routes `/api/business/*`) et côté interface (menus, écrans, boutons). Les écrans d'administration restent réservés aux administrateurs.

## Comptes employés (login / mot de passe) persistants

- Avec la base MySQL (`DATABASE_URL`), les comptes sont dans `relooking_auth_users` : ils sont partagés par tous les appareils.
- Sans base MySQL (mode fichier), les comptes sont maintenant sauvegardés dans `data/.runtime-users.json` (mots de passe sous forme de hachage, droits `600`). Création, modification, changement de mot de passe et suppression d'un employé y sont écrits immédiatement ; ils sont relus au démarrage, donc plus besoin de les ressaisir.
- Tous les appareils qui ouvrent l'application via le **même serveur** voient la même liste. Pour déplacer le serveur sur une autre machine, copier ce fichier (`data/.runtime-users.json`) avec `data/.runtime-auth.json` ; dans Docker, monter le dossier `data/` comme volume. Un autre emplacement peut être choisi avec `RELOOKING_USERS_FILE`.
- Ces fichiers sont volontairement exclus de Git et de l'image Docker : ne pas les publier.

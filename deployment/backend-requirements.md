# Relooking CRM — contrat de backend à publier

## Objectif

Construire et enregistrer une version publiable du **backend Node.js/Express existant**, sans créer ni modifier d’interface utilisateur. Le frontend local existe déjà et son apparence doit rester strictement inchangée.

Les fichiers source joints sont la référence d’implémentation. Les réutiliser autant que possible, notamment `server.js`, `business.js`, `cash.js`, `permissions.js`, les règles métier et les scripts de restauration. Ne pas joindre ni demander de secrets dans le chat.

## Exécution et persistance

- Node.js >= 20, Express, `mysql2`, `compression`.
- Démarrage : `npm start`, écoute sur `PORT` et `0.0.0.0`.
- Persistance MySQL durable et gérée, avec `DATABASE_URL` injecté par le mécanisme de configuration de la plateforme.
- Ne jamais utiliser le fallback fichier, `localStorage` ou une mémoire volatile en production.
- Créer le schéma au démarrage avec `ensureSchema` et `ensureBusinessSchema`, comme dans les sources.
- Conserver les tables `relooking_auth_users`, `relooking_state`, `relooking_official`, `crm_*` et toutes les migrations existantes.
- Prévoir l’utilisation ultérieure, depuis la machine locale, des scripts `database/import-managed-database.js` et `database/import-cash-ledger.js` contre la base vide. Ne pas inventer de données de démonstration.
- Secrets requis, configurés uniquement via le mécanisme prévu par la plateforme : `RELOOKING_ADMIN_PASSWORD`, `RELOOKING_SESSION_SECRET`. Ne jamais afficher leurs valeurs.
- `RELOOKING_PUBLIC_ACCESS=false` obligatoire : la visibilité publique de l’hébergement ne doit jamais désactiver l’authentification applicative.

## Contrat HTTP à préserver

Le document `architecture.md` joint cartographie les routes. Conserver exactement les chemins, méthodes, champs et enveloppes JSON utilisés par les sources.

- Santé : `GET /api/health` → `{ ok, ready, persistence: "managed-mysql" }`.
- Authentification : `POST /api/auth/login`, `GET /api/auth/session`, `POST /api/auth/logout`.
- RH/admin : `GET|POST /api/auth/users`, `PUT|DELETE /api/auth/users/:id`, `PUT /api/auth/users/:id/password`.
- Référentiels : employés, provenances et données officielles.
- État générique : `GET /api/state`, `PUT|DELETE /api/state/:key`.
- CRM : clients et historique, services, rendez-vous, factures et paiements, dépenses, suivis, statistiques.
- Trésorerie : toutes les routes `/api/business/cash/*` et `/api/business/advances*` décrites dans les sources.
- Toute route `/api/*` inconnue répond 404 JSON.

## Authentification, rôles et autorisations

- Login + mot de passe, hash `scrypt` persistant ; ne jamais renvoyer les hash.
- Le login retourne `{ user, token }` et place aussi le cookie de session existant.
- Le frontend transmet `Authorization: Bearer <token>` ; ce mode doit fonctionner sur toutes les routes protégées.
- Les comptes sont administrés dans la liste RH ; rôles admin/employé, permissions Planning, Facturation, Graphiques, Vente en ligne et permissions détaillées de `permissions.js`.
- Toutes les routes métier exigent une session ; les routes d’administration exigent le rôle admin ; les permissions fines sont appliquées côté serveur.
- Sans session : 401 JSON. Sans droit : 403 JSON. Ne pas exposer publiquement les données CRM malgré l’hébergement public.

## CORS pour le frontend séparé

- Autoriser les origines du frontend local `http://localhost:7100` et `http://127.0.0.1:7100` et, pour cette API publique à jeton, permettre l’origine du frontend statique final via configuration.
- Gérer OPTIONS et les en-têtes `Content-Type, Authorization` ; méthodes `GET,POST,PUT,DELETE,OPTIONS`.
- Ne pas utiliser `credentials: include` côté client séparé : le jeton Bearer est le mécanisme principal.
- Si une origine dynamique est configurée, ne pas renvoyer `Access-Control-Allow-Credentials` avec un joker.

## Vérifications avant enregistrement de version

1. `npm run check` et tests métier fournis ; si le test `permissions.test.js` échoue, vérifier d’abord qu’il teste seulement les middlewares alors que la règle de modification de facture se trouve dans le handler final. Ne pas affaiblir une autorisation pour faire passer ce test.
2. `GET /api/health` répond 200 avec MySQL durable.
3. Accès anonyme à `/api/business/clients` et `/api/auth/users` refusé 401.
4. Login admin réel avec secret configuré, puis `GET /api/auth/users` réussit et retourne les comptes sans hash.
5. Création RH avec login + mot de passe >= 8 caractères, login réussi, lecture RH admin réussie, accès non admin refusé, suppression uniquement du compte de test.
6. Une opération métier réelle sur une base isolée ou vide : créer un client de test, le relire, puis supprimer uniquement ce client ; tester aussi une entrée invalide.
7. Vérifier OPTIONS et chaque méthode HTTP utilisée par le client.
8. Enregistrer une version publiable et retourner l’ID de version, les routes, les noms de configuration et toute limitation réelle. Ne pas prétendre avoir publié : la publication sera effectuée et vérifiée localement ensuite.

## Ce qui ne doit pas être fait

- Ne pas recréer l’UI, ne pas modifier `app.html`, `index.html`, `tresorerie.html` ou `theme.css`.
- Ne pas publier de données CRM dans le code, les logs ou une route anonyme.
- Ne pas embarquer `.env`, fichiers de session, identifiants, exports de clients ou snapshots privés dans le chat ou le frontend.
- Ne pas remplacer MySQL par une fausse persistance ou un mock.

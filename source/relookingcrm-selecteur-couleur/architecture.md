# Architecture — Relooking CRM

## Application

Application Node.js/Express conservant l’interface CRM d’origine. Le serveur utilise MySQL pour les utilisateurs, les clients, les prestations, le planning, la facturation, les paiements, les dépenses et les fiches de suivi. Le conteneur écoute sur `PORT` (3000 par défaut) et expose `/api/health`.

Les tables `crm_expenses` et `crm_client_followups` complètent le schéma initial. Les routes `/api/business/clients/:id/history` et `/api/business/stats/result` agrègent respectivement l’historique client et le résultat financier. La couche navigateur `business-client.js` synchronise les écrans avec ces routes et migre les anciennes données locales sans supprimer les données en cas d’échec.

## Développement et production

- `npm run dev` démarre l’aperçu de développement et transmet les arguments `--host` et `--port`. Sans aucune configuration, cet aperçu utilise le fallback fichier, écoute sur `127.0.0.1` et affiche clairement qu’il ne s’agit pas d’une validation MySQL.
- `npm start` démarre le serveur de production. Docker conserve `RELOOKING_PUBLIC_ACCESS=false` par défaut et exige les secrets applicatifs.

## Sécurité

En production privée, `DATABASE_URL`, `RELOOKING_ADMIN_PASSWORD` et `RELOOKING_SESSION_SECRET` sont injectés par l’environnement et ne sont pas stockés dans le code. Les routes métier exigent une session et appliquent les permissions Planning, Facturation et Graphiques. Les anciennes clés d’état métier génériques sont exclues des lectures et leurs écritures retournent HTTP 410.

Le mode `RELOOKING_PUBLIC_ACCESS=true` reste réservé à une publication anonyme explicitement choisie : il attribue alors les opérations à l’utilisateur synthétique `public` et ne doit pas être utilisé pour exposer des données CRM réelles sans évaluation préalable.

## Interface et PWA

L’apparence et la structure des écrans sont conservées. Les modifications et suppressions ne sont confirmées dans l’interface qu’après réponse positive du serveur. Le service worker `/sw.js` utilise un cache versionné, ne met pas en cache les API ni `business-client.js` et privilégie le réseau pour les navigations.

## Trésorerie (migration 7)

Le journal `crm_cash_movements` est la seule source des soldes : chaque ligne est signée (+ entrée, − sortie) et appartient à un compte (`crm_cash_accounts` : caisse = espèces, banque = carte, virement, chèque). Solde d'un compte à une date = solde d'ouverture + somme des lignes non annulées datées jusque-là.

- Tables : `crm_cash_accounts`, `crm_cash_movements`, `crm_advances`, `crm_advance_applications`, `crm_expense_categories`, `crm_cheque_banks`; colonnes `crm_expenses.movement_id` et `crm_cash_closures.counted_cash / theoretical_cash / gap_amount`.
- Code : `cash.js` (migration + routes), `cash-rules.js` (règles pures), `cash-ledger.js` (transformation du classeur), `database/import-cash-ledger.js` (reprise), `tresorerie.html` (écran téléphone, onglet TRÉSORERIE de l'application).
- Routes `/api/business/` : `GET /cash/summary`, `GET|POST /cash/movements`, `PUT|DELETE /cash/movements/:id`, `POST /cash/transfers`, `GET|POST /advances`, `POST /advances/:id/apply`, `POST /advances/:id/refund`, `GET /cash/reconciliation`, `POST /cash/close`, `POST /cash/opening`, `GET /cash/categories`, `GET /cash/export`. Droit Facturation pour la lecture et la saisie ; annulation, remboursement, clôture et soldes d'ouverture réservés à l'administrateur.
- Routes existantes modifiées : `POST /invoices/:id/payments` crée le mouvement (le mode « Avance » y est refusé, il passe par `/advances/:id/apply`) ; `POST|PUT|DELETE /expenses` créent, modifient et annulent le mouvement lié ; `GET /stats/result` lit le journal dès qu'il contient des lignes : les avances clients sont des encaissements inclus à la date de réception, même avant imputation ; les virements internes, apports/retraits associés et remboursements d'avance restent hors résultat.
- Une avance client crée un encaissement réel, inclus dans les recettes de trésorerie dès sa réception. Son solde restant = montant reçu − imputations − remboursements ; l'imputation sur facture crée un paiement sans mouvement d'argent et ne doit donc jamais recompter la recette.

## Solde financier client

- L'historique serveur de chaque cliente calcule, à l'instant de la requête, les encaissements à partir des mouvements de trésorerie non annulés (`client_payment` + `client_advance`) moins les factures émises/validées (`issued`, `partially_paid`, `paid`). Les tables `crm_payments` et `crm_cash_movements` ne sont pas additionnées ensemble : le journal est la source des encaissements.
- Le positif est un crédit client à imputer, zéro un solde équilibré, le négatif un reste à payer. Les avances appliquées sont déjà dans le journal comme encaissement; la facture reste comptée en consommation, sans second encaissement.
- Les rendez-vous « Présent » sont affichés séparément comme séances à valoriser/rapprocher. Le catalogue a des prix à 0 DT et les rendez-vous n'ont pas de relation structurée aux factures; ils sont donc exclus du solde plutôt que valorisés au tarif actuel ou déduits deux fois.
- L'historique client renvoie séparément des candidates de fiches actives pouvant se ressembler et des mouvements entrants sans `client_id` dont le libellé peut correspondre à la cliente. Les suggestions sont informatives, à valider par une personne; elles ne modifient aucun rattachement ni solde et ne fusionnent aucune fiche.

## Cartographie des routes (audit de cohérence)

**Pages** : `/` (app ou connexion selon la session), `/app.html`, `/tresorerie` (`/tresorerie.html`). Navigation interne de l'app : routes par hash (`/app.html#lf`, `#dpa`, `#cj`…). L'onglet TRÉSORERIE de l'app ouvre `/tresorerie`, dont le lien « ← CRM » revient à `/app.html`.

**Fichiers publics (liste blanche)** : `/theme.css`, `/manifest.webmanifest`, `/icon-192.png`, `/icon-512.png`, `/sw.js`, `/business-client.js`, `/manus-routes.json`. Tout autre fichier de l'archive (`database/`, `tests/`, `*.sql`, `*.xlsx`, documentation) n'est jamais servi. Un chemin avec extension inconnu répond 404 ; un chemin sans extension renvoie l'application.

**API** : toute route `/api/*` inconnue répond `404 {"error":"not_found"}` en JSON.

| Domaine | Routes |
|---|---|
| Santé / session | `GET /api/health`, `POST /api/auth/login`, `GET /api/auth/session`, `POST /api/auth/logout` |
| Utilisateurs (admin) | `GET|POST /api/auth/users`, `PUT|DELETE /api/auth/users/:id`, `PUT /api/auth/users/:id/password` |
| Référentiels | `GET /api/business/employees`, `GET|POST|PUT|DELETE /api/business/provenances[/:id]`, `GET /api/official` |
| État générique | `GET /api/state`, `PUT|DELETE /api/state/:key` (clés métier migrées : HTTP 410) |
| Clients | `GET|POST /clients`, `GET|PUT|DELETE /clients/:id`, `GET /clients/:id/history` |
| Prestations / planning | `GET|POST /services`, `PUT /services/:id`, `GET|POST /appointments`, `PUT|DELETE /appointments/:id` |
| Facturation | `GET|POST /invoices`, `POST /invoices/:id/payments`, **`PUT /invoices/by-number/:number`** (pont écran Factures → base) |
| Dépenses / suivi / stats | `GET|POST /expenses`, `PUT|DELETE /expenses/:id`, `GET /follow-ups`, `PUT|DELETE /follow-ups/:rowKey`, `GET /stats/result`, `GET /stats/turnover` |
| Trésorerie | voir la section « Trésorerie (migration 7) » |

### Flux de cohérence Factures ↔ Trésorerie

L'écran Factures conserve son état local (`relooking_factures_v1`) pour l'affichage, mais chaque enregistrement (correction, copie, avoir) appelle `PUT /api/business/invoices/by-number/:numéro` via `RelookingBusiness.syncInvoice`. Le serveur, en une transaction : crée ou met à jour `crm_invoices` et ses lignes, rattache le client (nom + prénom uniques), puis, si le montant versé a augmenté, crée le paiement `crm_payments` et son mouvement `client_payment` dans le journal de trésorerie (caisse ou banque selon le mode). Le rejeu d'un même enregistrement ne crée aucun doublon. Une diminution du montant versé n'est pas appliquée automatiquement : la réponse contient `payment_decrease_requires_cash_correction` et l'écran invite à corriger le mouvement dans Trésorerie.

### Modes de paiement

Vocabulaire unique côté serveur (`cash-rules.normalizeMethod`) : espèces → caisse ; carte / **TPE** / virement / chèque → banque. L'écran Dépenses (Espèce, Chèque, TPE, Virement) et l'écran Trésorerie (Carte bancaire) sont réconciliés par `business-client.js` (`frontMode`).

### Points connus, hors de cette passe

- Routes présentes mais non appelées par l'interface : `POST /cash/opening`, `GET /invoices`, `POST /invoices`, `PUT|DELETE /clients/:id`, `GET /stats/turnover`.
- Onglets sans écran (BON, MARKETING, MESSAGERIE, « Liste des devis », « Deviser », « Mode d'emploi ») : ils affichent maintenant « n'est pas encore disponible » au lieu de ne rien faire.
- Montants : les tables CRM passent en `DECIMAL(12,3)` (migration 8, appliquée au prochain démarrage sur MySQL) comme la trésorerie ; sauvegarder la base avant de déployer.
- Le jeton de session n'est plus placé dans l'URL après la connexion (cookie + stockage local).
- Restent : `app.html` monolithique (4,4 Mo), double copie des factures (navigateur + base), style propre à `tresorerie.html`.


## Parcours clients, suivi et Provenances

- `crm-workflows.js` améliore le formulaire client, la liste clients et le suivi, et ajoute la recherche Provenances. Il est servi comme ressource JavaScript dédiée par Express; `/sw.js` l’exclut du cache.
- `business-client.js` envoie fiabilité/vaccination lors d’une création et tient son état de suivi à jour après sauvegarde.
- La migration 10 ajoute sans rétroremplissage `crm_clients.reliability` et `crm_clients.vaccination`. `PUT /api/business/provenances/:id` renomme dans une transaction la provenance et ses références exactes dans `crm_clients.origin` et dans les payloads JSON de `crm_client_followups`.
- Les tests purs sont dans `tests/crm-workflows.test.js`. `tests/crm-api-isolated.js` vérifie migration, authentification, création de fiche/test, champs persistés et renommage uniquement via `manus-webdev-test` sur une base éphémère.
- Le contenu applicatif demeure derrière l’authentification même lorsque la visibilité du site publié est publique; le serveur garde `RELOOKING_PUBLIC_ACCESS=false` par défaut et les API métier exigent une session.

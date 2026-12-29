# Backend Relooking — synchronisation rapide, temps réel léger et suppression RDV admin-only

Base actuelle publiée : version `1a2b008f-24b2-8539-8000-0000e099e26d` (chat `1a2a245e-9642-8f4a-8000-0919cd62cfcf`). Travaille sur le code de cette version. Ne reconstruis pas l'interface. Ne change ni URL publique, ni visibilité, ni auth, ni CORS. Ne modifie aucune donnée réelle pendant les tests : schémas jetables créés puis détruits et marqueurs `TEST-SYNCDEL-*` nettoyés.

## Diagnostic mesuré en production (lecture seule)

- `GET /api/business/appointments` sans filtre : 12 067 lignes, 18 728 432 octets, ~4,1 s.
- `GET /api/business/clients?limit=500` est toujours plafonné à 100 lignes (~428 Ko, ~1 s par page). Le frontend fait 11 pages séquentielles.
- `GET /api/business/appointments?from=2026-12-25&to=2026-12-26` retourne actuellement des lignes complètes lourdes.
- La suppression RDV actuelle appelle `DELETE /api/business/appointments/:id`, qui est seulement une annulation logique. Il faut une vraie suppression physique admin-only, sans toucher client, facture, paiement, avoir ou trésorerie.

## 1. Lectures rapides sans rupture

### Clients

`GET /api/business/clients` :
- accepter `limit` jusqu'à **500** (valeur par défaut et comportement pour limit=100 conservés) ; `offset` conservé ; tri stable déterministe existant conservé ; `active=1` comme actuellement.
- ajouter `total` (nombre total des clients actifs pour les mêmes filtres) dans la réponse, en plus de `items`.
- paramètre `lite=1` : retirer uniquement les gros champs JSON inutiles à la liste, notamment `official_payload`, `official_payload_json` et équivalents volumineux. Conserver tous les champs simples utilisés par le frontend : `id`, `source_ref`, `official_uid`, `kind`, `civility`, `last_name`, `first_name`, `email`, `phone`, `mobile`, `other_phone`, `origin`, `address`, `postal_code`, `city`, `country`, `notes`, `created_at`, `updated_at`, `sms_accepted`, `newsletter_accepted`, `reliability`, etc. (retirer seulement les payloads JSON, pas ces champs).

### Rendez-vous

`GET /api/business/appointments` :
- conserver `from` et `to` (inclusifs sur DATE(starts_at)), `ownOnly` et les droits actuels.
- ajouter le filtre exact optionnel `sourceRef` sur `a.source_ref` (paramétré SQL).
- paramètre `lite=1` : conserver les mêmes champs plats/joints actuellement utilisés par le planning (`a.*` utile, `last_name`, `first_name`, `service_name`, `duration_minutes`, `sessions`, `invoice_id`, `invoice_number`, `invoice_total_ttc`, `invoice_paid_ttc`, `invoice_status`, montants avance / état paiement existants, `notes`), mais omettre les colonnes de gros payloads JSON comme `official_payload` et `official_payload_json`. Ne casse aucune clé existante non payload.

Nouvelle route **`GET /api/business/appointments/hidden-refs`** (déclarée AVANT `/api/business/appointments/:id` pour ne pas être capturée comme id) :
- permission `planning` (même logique de rôle/droit existante que la lecture planning).
- réponse `{ items: [source_ref, ...], refs: [mêmes valeurs] }` (doublons dédupliqués).
- inclure :
  1. toutes les `source_ref` des lignes de `crm_appointment_deletions` (table tombeau ci-dessous) ;
  2. toutes les `source_ref` non vides des rendez-vous legacy dont `source_ref LIKE 'RDV:%'` et qui sont déjà masqués dans la logique actuelle du frontend : `notes LIKE '[CRM_META]%'` ou statut annulé (reprendre exactement les valeurs de statut annulé reconnues par le système, au minimum `'cancelled'`, `'Annulation'`, `'Annulé'`, `'annulé'`).
- Cette liste permet au frontend de masquer les RDV supprimés physiquement qui existeraient encore dans le vieux tableau statique `DB.RDV` embarqué, même après rechargement complet du navigateur.

Nouvelle route **`GET /api/business/appointments/:id`** :
- permission et périmètre identiques à la lecture planning (`ownOnly` respecté).
- retourne directement l'objet de la ligne enrichie avec les mêmes jointures et champs que `GET /appointments` (client noms, service_name, invoice_*, montants avance et état paiement), 404 `appointment_not_found` si absente, hors périmètre 403/404 cohérent avec le système.

## 2. Révisions légères pour synchronisation quasi temps réel

Nouvelle route **`GET /api/business/sync-status`** (auth requise, anonyme 401) :
- réponse rapide, cible < 300 ms hors latence réseau, sans télécharger les tables :
  `{ serverTime: ISO, resources: { clients: {version, count}, appointments: {version, count}, invoices: {version, count}, expenses: {version, count}, cash: {version, count} } }`.
- `version` chaîne calculée de manière déterministe à partir de `COUNT(*)`, `MAX(id)` et du maximum d'horodatage disponible (`updated_at` si présent, sinon `created_at`), de sorte qu'un INSERT, UPDATE, DELETE ou soft-delete modifie la version.
- tables : clients actifs pour `clients` (et/ou total pour détecter active=0 : choisir une requête qui change aussi lors du soft-delete), `crm_appointments`, `crm_invoices`, table des dépenses métier, `crm_cash_movements`. Inspecter les vrais noms de colonnes avant d'écrire les requêtes. Ne renvoyer aucune donnée personnelle.

## 3. Annulation logique et suppression physique clairement séparées

### Annulation logique (conserve le RDV barré)

Nouvelle route **`POST /api/business/appointments/:id/cancel`** :
- mêmes gardes que l'annulation RDV existante (`planning` + `planning_cancel` et périmètre employé), réponse de la ligne mise à jour enrichie (ou objet ligne complet compatible mapAppointment).
- met le statut `cancelled` sans supprimer la ligne.

La route `DELETE /api/business/appointments/:id` existante peut rester pour compatibilité et tests historiques (annulation logique). La route `/permanent` existante limitée aux `LOCAL:` annulés reste inchangée pour préserver ses anciens tests.

### Suppression physique RDV (admin uniquement)

Nouvelle route **`POST /api/business/appointments/:id/delete-permanent`** :
- **`admin` uniquement** (rôle administrateur, jamais la simple permission `planning_cancel`, `planning`, `clients_edit` ou `invoices_edit`). Anonyme 401, employé même avec toutes les permissions 403.
- corps obligatoire `{ "sourceRef": "<source_ref exacte de la ligne>" }` ; absent/différent -> 400/409 sans écriture. ID inexistant -> 404.
- migration additive idempotente : table `crm_appointment_deletions` (`source_ref` clé primaire longueur adaptée >=80, `deleted_by`, `deleted_at`) et index utile si nécessaire.
- en une transaction : vérifier ID + source_ref avec verrou ligne, insérer la `source_ref` dans `crm_appointment_deletions` (idempotent via INSERT IGNORE/upsert), supprimer uniquement les relations propres à ce RDV nécessaires à la suppression SQL (tables de liaison RDV, jamais les factures elles-mêmes) puis `DELETE` physique dans `crm_appointment_deletions` ? Non : conserver la tombe `crm_appointment_deletions` et faire le `DELETE` physique dans `crm_appointments` avec `WHERE id=? AND source_ref=?`, affectedRows=1 exigé sinon rollback.
- ne jamais supprimer/modifier le client, la facture, les lignes/paiements de facture, les avoirs ou les mouvements de caisse. Préserver strictement les totaux de factures et de trésorerie.
- réponse 200 `{ ok: true, id, sourceRef, deleted: true }`.
- après réponse : la ligne n'existe plus en base, `GET /appointments/:id` -> 404, sa `source_ref` figure dans `/appointments/hidden-refs`. Un deuxième appel identique -> 404 sans effet sur les autres données.

## 4. Interdiction de suppression des clients et factures par les employés

- Vérifier que `DELETE /api/business/clients/:id` est bien `admin` uniquement : anonyme 401, tout employé 403 même avec `clients_edit=true`, client réel ou synthétique non touché. Ne pas affaiblir.
- Ajouter explicitement `DELETE /api/business/invoices/:id` :
  - employé (même `invoices_edit=true`, `billing=true`) -> **403 avant toute lecture ou écriture** ;
  - admin -> réponse 409 `invoice_physical_delete_disabled` sans aucune écriture (la comptabilité ne se supprime pas physiquement via cette route ; `test-cleanup` admin existant reste inchangé).
- Les routes existantes `invoices/:id/test-cleanup` doivent rester strictement admin. Vérifier que les PUT facture ne permettent pas à un non-admin de passer une facture à `status='cancelled'`, `cancel=true` ou `delete=true` : ajouter ce rejet 403 sans modifier les corrections normales autorisées par `invoices_edit`. Les avoirs normaux restent régis par leur contrat actuel.

## 5. Tests obligatoires avant sauvegarde

Suite dédiée sur schéma jetable avec un admin et un employé ayant toutes les permissions (`planning_cancel`, `billing`, `invoices_edit`, `clients_edit`) :
1. Auth : anonyme 401 sur toutes les nouvelles routes ; sync-status aussi 401 anonyme.
2. `clients?limit=500&lite=1` : retourne jusqu'à 500 lignes (tester avec >100 et idéalement >300 lignes jetables ou preuve du plafond), `total` exact, aucun `official_payload`, champs simples présents, ordre stable. Comportement `limit=100` toujours OK.
3. `appointments?from&to&lite=1` ne retourne que la plage, taille nettement réduite sans `official_payload`, champs planning présents. `sourceRef` filtre exact. `GET /appointments/:id` enrichi et 404 après suppression. `/hidden-refs` n'est pas capturée comme `:id`.
4. `sync-status` : version change après INSERT, UPDATE, soft-delete et DELETE physique d'un RDV ; requêtes légères (mesurer compter les lignes du corps).
5. Suppression physique : admin avec sourceRef correct -> 200, ligne absente SQL, tomb présent, `/hidden-refs` la contient. Seconde suppression -> 404. Facture liée, client, paiement et caisse strictement identiques.
6. Refus : sourceRef absent/faux -> aucune suppression ; employé toutes permissions sur `/delete-permanent` -> 403 et ligne toujours présente ; même chose sur `DELETE /appointments/:id/permanent` et vérifier les gardes existantes. L'annulation logique `POST /:id/cancel` reste possible selon `planning_cancel` et ne supprime pas la ligne.
7. Clients/factures : employé toutes permissions reçoit 403 sur `DELETE /clients/:id`, `DELETE /invoices/:id`, `DELETE /invoices/:id/test-cleanup`, et sur PUT facture tentant `status='cancelled'`. Aucune donnée n'est modifiée. Admin `DELETE /invoices/:id` -> 409 sans suppression. Nettoyage des données jetables fait uniquement par les mécanismes de test sûrs.
8. `npm run check`, `npm test` et toutes les suites de régression existantes (client-sync, invoice, cleanup, planning-payment, planning-reconcile, cash-cleanup) passent, en adaptant uniquement les assertions qui contrediraient directement les nouvelles règles explicites.

Sauvegarde une nouvelle version publiable sans la publier. Retourne `version_id`, fichiers modifiés, résultats réels des tests et exemples de réponses (sans secrets). L'agent local publiera et vérifiera le service public existant.

# Relooking CRM — extension additive Clients / RDV / Factures

## Contexte et limites impératives

Travailler dans le backend existant, sans reconstruire le frontend et sans changer les routes actuelles. Le service est déjà publié publiquement avec authentification applicative ; ne pas changer sa visibilité.

Objectif : importer de façon rejouable les fiches officielles, leurs rendez-vous et leurs liens factures avec des UID officiels stables. Les exemples ci-dessous sont synthétiques : aucune donnée personnelle réelle n'est jointe à ce document.

INTERDIT :
- ne modifier ni appeler les routes, tables, fonctions ou recalculs de trésorerie ;
- ne créer, modifier, annuler ou supprimer aucun mouvement de caisse/banque/avance pendant les imports ;
- ne modifier les montants, paiements, lignes ou historiques des factures pendant ces imports ;
- ne supprimer ni désactiver les clients/rendez-vous locaux absents d'un lot officiel ;
- ne pas toucher au comportement du planning personnalisé ;
- ne pas utiliser le nom + téléphone comme identifiant universel ;
- ne pas créer de doublon lors d'une seconde exécution du même lot.

Conserver toutes les API et les données existantes. Migration additive et rejouable uniquement.

## Authentification et CORS

Réutiliser le Bearer JWT applicatif existant et les droits admin. Les deux routes d'import sont `admin` uniquement : 401 sans jeton, 403 pour un non-admin. Conserver les origines CORS actuellement autorisées, dont `https://sfwoy3gc7xxme.kimi.page` et les origines locales déjà configurées.

## 1. Schéma client additif

Ajouter à `crm_clients` les colonnes manquantes, sans supprimer les anciennes :

- `official_uid BIGINT UNSIGNED NULL` + index unique ;
- `mobile VARCHAR(60) NULL` ;
- `mobile_country_code VARCHAR(20) NULL` ;
- `mobile_territory VARCHAR(120) NULL` ;
- `other_phone VARCHAR(60) NULL` ;
- `age_range VARCHAR(120) NULL` ;
- `satisfaction INT NULL` ;
- `accounting_code VARCHAR(120) NULL` ;
- `constraint_text TEXT NULL` ;
- `loyalty_points DECIMAL(12,3) NULL` ;
- `employee_name VARCHAR(160) NULL` ;
- `sms_accepted TINYINT(1) NULL` ;
- `newsletter_accepted TINYINT(1) NULL` ;
- `total_revenue_collected DECIMAL(14,3) NULL` ;
- `official_payload_json LONGTEXT NULL` (exchanges, fiche suivi, statistiques et valeurs brutes officielles).

Utiliser les colonnes existantes pour `kind`, `civility`, noms, adresse, CP, ville, pays, email, téléphone, provenance, notes, date de naissance, fiabilité et vaccination. Les valeurs vides, `false` et zéro officielles doivent être importées comme telles, pas ignorées par un `COALESCE` général.

Le payload officiel conserve au minimum :
- `exchanges`: tableau des dates/commentaires/actions ;
- `followup`: id, âge, taille, activité, envie de mincir, objectifs taille/poids/silhouette/peau ;
- `statistics`: titre et cinq indicateurs officiels ;
- `origin`, `ageRange`, `employee`, `mobileTerritory`, `reliability`, `vaccination` avec leurs ID/libellés bruts.

## 2. Schéma rendez-vous additif

Ajouter à `crm_appointments` :

- `official_event_id BIGINT UNSIGNED NULL` + index unique ;
- `official_invoice_uid BIGINT UNSIGNED NULL` ;
- `invoice_id BIGINT UNSIGNED NULL` + FK vers `crm_invoices(id)` `ON DELETE SET NULL` ;
- `session_index INT NULL` (`NULL` pour `nc`) ;
- `session_total INT NULL` ;
- `official_payload_json LONGTEXT NULL`.

Ne pas changer les anciennes colonnes `source_ref`, `client_id`, `service_id`, horaires, statut, cabine et notes sauf pour l'enregistrement officiel explicitement correspondant au lot.

## 3. Import des clients et rattachement des factures

`POST /api/business/clients/official-sync`

Corps :

```json
{
  "items": [
    {
      "officialUid": 900000000001,
      "legacySourceRef": "CL:1",
      "matchExistingId": null,
      "kind": "Client",
      "civility": "Mme",
      "lastName": "TEST-CLIENT-SYNC-EXEMPLE",
      "firstName": "Synthétique",
      "email": "test@example.invalid",
      "phone": "00000000",
      "mobile": "00000000",
      "mobileCountryCode": "216",
      "mobileTerritory": {"id": "TN", "label": "Tunisie"},
      "otherPhone": "",
      "origin": {"id": "0", "label": "Test"},
      "address": "Adresse synthétique",
      "postalCode": "1000",
      "city": "Tunis",
      "country": "TUNISIE",
      "ageRange": {"id": "0", "label": "Non définit"},
      "birthday": "",
      "reliability": {"value": "0", "label": "Non défini"},
      "vaccination": {"value": "0", "label": "Non défini"},
      "satisfaction": 0,
      "accountingCode": "",
      "constraint": "",
      "loyaltyPoints": 0,
      "employee": {"id": "0", "label": ""},
      "comments": "TEST-CLIENT-SYNC-EXEMPLE",
      "smsAccepted": false,
      "newsletterAccepted": false,
      "totalRevenueCollected": 0,
      "exchanges": [],
      "followup": {},
      "statistics": {"title": "Statistiques 2026", "items": []},
      "invoiceOfficialUids": []
    }
  ],
  "finalize": false,
  "expectedCount": null
}
```

Ordre de correspondance strict :
1. `official_uid` existant ;
2. `legacySourceRef` existant, en vérifiant que son identité correspond à celle du lot ;
3. `matchExistingId`, uniquement si la ligne existe et que nom + prénom + téléphone correspondent exactement après trim/casse ; sinon 409 explicite ;
4. sinon insertion avec `source_ref='OFFICIAL_CLIENT:<uid>'`.

Ne jamais changer le `source_ref` d'une ligne existante. Ne jamais choisir arbitrairement une fiche parmi des homonymes.

Pour chaque `invoiceOfficialUids` :
- retrouver `crm_invoices.source_ref='OFF:<uid>'` ;
- mettre à jour uniquement `client_id` vers la fiche synchronisée ;
- ne toucher à aucun montant/statut/paiement/ligne ;
- si l'UID est inconnu, retourner une erreur de validation du lot, sans modifier la trésorerie.

Transaction par lot. Réponse : `{ok, received, created, updated, invoiceLinks, totalOfficialClients}`. Avec `finalize=true`, vérifier `expectedCount=1060` et le nombre exact de clients ayant un `official_uid`; en cas de divergence, 409 et aucun faux succès.

## 4. Import des rendez-vous et liens bidirectionnels

`POST /api/business/appointments/official-sync`

Corps :

```json
{
  "items": [
    {
      "officialEventId": 900000000001,
      "legacySourceRef": "RDV:1",
      "clientOfficialUid": 900000000001,
      "service": "Prestation synthétique",
      "employee": "Employé Test",
      "date": "2026-12-24",
      "startTime": "10:00",
      "endTime": "11:00",
      "status": "Présent",
      "room": "Cabine Test",
      "comment": "Commentaire synthétique",
      "sessionIndex": 2,
      "sessionTotal": 20,
      "invoiceOfficialUid": null,
      "invoiceNumber": null,
      "officialPayload": {"billingState": "", "subscriptionId": null, "activityId": null, "rawCells": []}
    }
  ],
  "finalize": false,
  "expectedCount": null
}
```

Correspondance stricte :
1. `official_event_id` existant ;
2. `source_ref='OFFICIAL_EVENT:<eventId>'` ou ancienne forme `OFFICIAL:RDV:<eventId>` ;
3. `legacySourceRef` existant ;
4. sinon insertion avec `source_ref='OFFICIAL_EVENT:<eventId>'`.

Pour une ligne existante, conserver son `source_ref`. Rattacher `client_id` via `crm_clients.official_uid`. Retrouver ou créer la prestation par libellé normalisé trim/casse, sans doublon. Enregistrer horaires, employé, statut officiel, cabine et commentaire.

Lien facture : si `invoiceOfficialUid` est présent, retrouver `crm_invoices.source_ref='OFF:<uid>'`, renseigner `official_invoice_uid` et `invoice_id`. Vérifier que le numéro fourni correspond. Si aucun lien, mettre les deux à NULL. Ne jamais recalculer les séances depuis une approximation : enregistrer exactement `sessionIndex` et `sessionTotal`, y compris `NULL/<total>` pour `nc/<total>`.

Pour l'affichage existant, les notes peuvent contenir le bloc `[CRM_META]` avec `client`, `type='Rendez-vous'`, `presta`, `fac`, `facn`, puis le commentaire et le compteur. Les colonnes structurées restent la source de vérité.

Réponse : `{ok, received, created, updated, invoiceLinks, totalOfficialAppointments}`. Avec `finalize=true`, vérifier le nombre total officiel communiqué. Transaction par lot, idempotence et absence de suppression hors lot.

## 5. Contrats de lecture à enrichir sans rupture

- `GET /api/business/clients?limit=100&offset=...` : retourner aussi toutes les nouvelles colonnes et `official_uid` ; accepter le payload JSON sous `official_payload` correctement décodé.
- `GET /api/business/clients/:id` : mêmes champs.
- `GET /api/business/clients/:id/history` :
  - conserver la réponse actuelle ;
  - inclure le payload officiel complet dans `client` ;
  - dans chaque rendez-vous, inclure `official_event_id`, `official_invoice_uid`, `invoice_id`, `invoice_number`, `invoice_source_ref`, `session_index`, `session_total`, `service_name`, `employee_name`, horaires, cabine, statut et commentaire ;
  - dans chaque facture, inclure `official_uid` en plus des champs actuels ;
  - ajouter `officialRevenueCollected` sans changer `balance` ni `balancePolicy`.
- `GET /api/business/appointments` : joindre le numéro de facture et retourner les mêmes champs de lien/compteurs, pour permettre la navigation depuis le planning et une facture.

## 6. Nettoyage strictement ciblé des tests

Ajouter si nécessaire `DELETE /api/business/test-data/:marker`, admin uniquement. Le marqueur doit commencer par `TEST-CLIENT-SYNC-`. Ne supprimer que :
- le client dont `comments` ou `notes` contient exactement ce marqueur ;
- ses rendez-vous dont `source_ref` commence par `TEST-CLIENT-SYNC-` ou dont l'UID de test appartient à la plage synthétique `900000000000` et plus ;
- refuser la suppression si des factures ou mouvements de caisse non synthétiques sont liés.

Retourner les compteurs supprimés et confirmer l'absence du marqueur à la relecture. Ne jamais généraliser cette route à d'autres données.

## 7. Tests obligatoires avant sauvegarde de version

Utiliser exclusivement des marqueurs synthétiques, aucune donnée réelle :

1. 401 sur import sans jeton et 403 non-admin.
2. Import client synthétique, seconde exécution identique : aucun doublon, zéro/false/chaîne vide conservés.
3. Import RDV synthétique lié au client, compteur `2/20`, puis variante `nc/20` ; aucun doublon.
4. Relecture liste + détail + historique : champs et liens présents.
5. Entrée invalide : client officiel inconnu pour le RDV, ou `matchExistingId` incohérent : 400/409 et rollback du lot.
6. Comparer le résumé de caisse avant/après tous ces tests : strictement identique.
7. Nettoyer le marqueur et vérifier qu'il ne reste aucune ligne de test.

Sauvegarder ensuite une version publiable. Retourner la version, les migrations, les routes et les résultats de tests. Ne pas publier depuis le chat : l'agent local publiera et vérifiera la version retournée.

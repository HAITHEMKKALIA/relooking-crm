# Correctif backend planning — réconciliation officielle ciblée (26/12/2026)

Le backend actuel publié est v19 (`1a2aeef7-f3d2-873c-8000-00006ac2b816`), chat `1a2a245e-9642-8f4a-8000-0919cd62cfcf`. Ne reconstruis pas l'interface et ne modifie aucun autre contrat existant.

## Problème réel constaté

L'import officiel par `POST /api/business/appointments/official-sync` met à jour ou crée les lignes du lot, mais ne retire pas les anciennes lignes officielles qui ont été déplacées ou supprimées dans l'application originale.

Exemple vérifié le 26/12/2026 :
- l'original contient uniquement les événements officiels 13934, 13922 et 13923 ;
- la base publique contient encore 13925 (déplacé au 30/12/2026 dans l'original) et 13926 (dont la fiche officielle redirige vers `/planning/index/index` avec « Cette planification n'est plus référencée »).

## Nouvelle route additive

`POST /api/business/appointments/official-reconcile`

- Accès `admin` uniquement ; anonyme 401, non-admin 403, aucun changement CORS ou authentification.
- Corps JSON : `{ "date": "YYYY-MM-DD", "items": [ ...mêmes objets que official-sync... ], "expectedOfficialEventIds": [entiers uniques] }`.
- `date` obligatoire au format calendaire réel. `expectedOfficialEventIds` obligatoire, même si tableau vide ; les IDs doivent être des entiers positifs uniques. Les IDs de `items` doivent correspondre exactement au contenu de `expectedOfficialEventIds` (même ensemble), sinon 400/409 sans écriture.
- En une transaction : appliquer exactement l'upsert métier existant de `official-sync` aux `items` (mêmes validations, liens client/facture, métadonnées, sessions, commentaires, idempotence).
- Puis ne retirer que les anciennes lignes de la MÊME date `date` qui sont officielles (`official_event_id IS NOT NULL` ou `source_ref LIKE 'OFFICIAL_EVENT:%'` ou `source_ref LIKE 'OFFICIAL:RDV:%'`) et dont l'identifiant officiel n'est pas dans `expectedOfficialEventIds`.
- Ne jamais supprimer une ligne locale (`LOCAL:`, `RDV:` numérique ou autre), un client, une facture, un paiement, un avoir ou un mouvement de caisse. Si la suppression d'une ligne RDV exige seulement la suppression d'un lien propre à ce RDV (table de liaison facture-RDV par exemple), supprimer uniquement ce lien dans la même transaction. Vérifier les relations avant de choisir l'implémentation.
- Réponse 201 : `{ ok: true, date, received, created, updated, invoiceLinks, removed, removedOfficialEventIds }`. `removed` correspond exactement à la longueur de `removedOfficialEventIds`.
- Aucun mouvement de trésorerie et aucun `paid_ttc` ne doit changer.

## Tests obligatoires avant sauvegarde

Ajouter une suite dédiée sur schéma jetable (créé puis détruit), sans toucher aux données réelles :
1. 401 anonyme et 403 non-admin.
2. Validation des dates, IDs invalides, doublons et différence entre `items` et `expectedOfficialEventIds` : aucune écriture.
3. Sur une date de test : présente une ligne officielle ancienne A absente du nouveau lot, une ligne officielle B déjà présente mais déplacée par upsert, une nouvelle officielle C et une ligne locale L. Le résultat garde B et C, retire A, conserve strictement L.
4. Ligne officielle déplacée d'abord vers une autre date via l'import de cette autre date, puis réconciliation de l'ancienne date : pas de doublon et pas de suppression de sa nouvelle occurrence.
5. Idempotence au second appel.
6. Factures, paiements, avoirs et caisse identiques avant/après, hors liens strictement RDV le cas échéant.
7. Toute la suite de tests existante doit passer.

Sauvegarde une nouvelle version publiable et retourne son `version_id`, le résumé des fichiers modifiés et les résultats réels des tests. Ne publie pas toi-même : l'agent local publiera et vérifiera le service public existant sans changer son URL ni sa visibilité.

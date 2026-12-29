# Correctif ciblé — enregistrement des factures avec FLOA 3X

## Constat reproductible sur la version publiée

Depuis l’écran existant `Facturer`, une facture avec :

- client actif existant ;
- employé existant ;
- une prestation de 40 DT et le droit de timbre de 1 DT ;
- `paidTtc: 41` ;
- `method: "FLOA 3X"` ;
- `isNew: true` ;

appelle `PUT /api/business/invoices/by-number/:number` et reçoit :

```json
HTTP 400
{"error":"unknown_payment_method","method":"FLOA 3X"}
```

Le même parcours avec `Espèce` et un montant nul aboutit à HTTP 201. Le bouton et le contrat de l’interface fonctionnent donc ; le défaut est la non-reconnaissance serveur d’un mode pourtant proposé par l’interface.

## Modification demandée

- Conserver strictement tous les chemins, schémas de requête/réponse, droits, données et modules existants.
- Faire accepter le libellé `FLOA 3X` par la normalisation des modes de règlement, avec les mêmes règles comptables que la carte bancaire/TPE (compte carte/banque), tout en conservant le libellé métier `FLOA 3X` dans les informations de la facture et du règlement.
- Ne pas transformer le libellé affiché en `TPE` : seule la normalisation comptable interne doit être partagée avec la carte.
- Conserver les autres modes existants et les rejets des valeurs réellement inconnues.
- Ne modifier ni le frontend, ni le visuel, ni l’infrastructure `managed-mysql` / TiDB, ni la Trésorerie hors prise en charge de ce règlement.

## Recette obligatoire

1. Tests unitaires de normalisation : `FLOA 3X`, variantes raisonnables de casse/espaces, `Espèce`, `Chèque`, `Chèque différé`, `TPE`, et une valeur inconnue qui doit rester refusée.
2. Parcours API synthétique : création d’une facture `TEST-FACTURE-*` avec `FLOA 3X`, total 41 DT et paiement 41 DT ; vérifier la persistance de la facture, du paiement et du mouvement comptable, le statut soldé et l’absence de doublon lors d’un rejeu.
3. Relire les données par les routes existantes et vérifier que le libellé métier `FLOA 3X` est conservé.
4. Supprimer exclusivement les données synthétiques avec le mécanisme `test-cleanup` existant et confirmer leur absence, y compris les mouvements liés.
5. Exécuter les contrôles syntaxiques et les suites de régression existantes.
6. Sauvegarder une nouvelle version publiable et retourner son ID, les tests effectivement exécutés et le résultat du nettoyage. Ne pas publier : la publication et la vérification publique seront faites localement.

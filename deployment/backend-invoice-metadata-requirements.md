# Complément backend ciblé — métadonnées des factures

Backend Relooking existant. Conserver le schéma, l’interface, les routes et les données sans autre modification. Ce complément s’ajoute au correctif de nettoyage et de permissions déjà demandé.

La route `PUT /api/business/invoices/by-number/:number` reçoit déjà `note` et `method`, mais sa création et sa mise à jour ne les enregistrent pas dans `crm_invoices`.

## Correction demandée

Utiliser exclusivement les colonnes existantes :

- `internal_comment` : valeur nettoyée de `note`, limitée à 255 caractères, `NULL` si vide.
- `payment_mode` : valeur nettoyée de `method`, limitée à 40 caractères, `NULL` si vide.

Lors d’un INSERT comme d’un UPDATE par numéro, enregistrer ces deux valeurs dans la même transaction que la facture. Ne pas utiliser ces champs pour créer un paiement lorsque `paidTtc` est nul. Conserver les contrôles `billing`, `isNew` et `invoices_edit` déjà demandés.

Exemples de valeurs métier à pouvoir conserver : commentaire `pas d'avance` et mode `Aucun`, sans encaissement.

## Vérifications

- Création avec `isNew:true`, `note` et `method` : les deux champs sont relus par `GET /api/business/invoices?full=1`.
- Modification autorisée : les deux champs sont mis à jour sans dupliquer les paiements.
- Valeurs vides : `NULL`, pas d’erreur.
- Dépassement de longueur : troncation aux limites des colonnes.
- Aucun changement de schéma, aucun changement visuel.

Intégrer ce complément à la même nouvelle version publiable que le correctif précédent, exécuter les tests et retourner l’ID de version. Ne pas publier : l’agent local publiera et vérifiera la version.

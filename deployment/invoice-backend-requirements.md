# Module Factures — extension backend à intégrer au service existant

## Contexte et limites

Conserver l’application Express, l’authentification, les permissions, les routes et les montants de trésorerie existants. Ne pas recréer le frontend. Ne pas modifier les modules Planning, Trésorerie, RH ou leurs données. Ne pas créer de mouvements de caisse lors de l’import officiel : les règlements historiques sont importés dans `crm_payments`, sans rejouer la trésorerie.

Base de production : TiDB compatible MySQL, persistance réelle. CORS existant à conserver pour `https://sfwoy3gc7xxme.kimi.page` et les origines locales déjà configurées. Le backend reste publié publiquement, mais toutes les routes métier restent protégées par l’authentification applicative.

## 1. Schéma additif, rejouable

Ajouter une migration version 11 (ou suivante) sans supprimer les tables existantes.

Sur `crm_invoices` :
- `official_uid BIGINT UNSIGNED NULL UNIQUE` ;
- `modified_on DATE NULL` ;
- `official_status VARCHAR(40) NULL` ;
- `global_discount DECIMAL(12,3) NOT NULL DEFAULT 0` ;
- `discount_total DECIMAL(12,3) NOT NULL DEFAULT 0` ;
- `credit_total DECIMAL(12,3) NOT NULL DEFAULT 0` ;
- `totals_json LONGTEXT NULL` ;
- `payment_totals_json LONGTEXT NULL` ;
- `pdf_comment TEXT NULL`.

Sur `crm_invoice_items` :
- `source_ref VARCHAR(100) NULL UNIQUE` ;
- `position INT NOT NULL DEFAULT 1` ;
- `sessions_count DECIMAL(10,2) NOT NULL DEFAULT 1` ;
- `discount_text VARCHAR(80) NULL` ;
- `unit_price_ht DECIMAL(12,3) NOT NULL DEFAULT 0` ;
- `line_total_ttc DECIMAL(12,3) NOT NULL DEFAULT 0`.

Nouvelles tables avec FK `invoice_id` vers `crm_invoices` et suppression en cascade :
- `crm_invoice_sessions` : `id`, `source_ref UNIQUE`, `invoice_id`, `position`, `session_number`, `label`, `starts_at DATETIME NULL`, `starts_at_label`, `room`, timestamps ;
- `crm_invoice_history` : `id`, `source_ref UNIQUE`, `invoice_id`, `kind ENUM('invoice','payment')` ou VARCHAR équivalent, `position`, `payload_json LONGTEXT`, `created_at` ;
- `crm_invoice_vouchers` : structure additive pour les lignes déjà présentes dans le détail, sans créer de fonctionnalité du module Bon ;
- `crm_invoice_credits` : `id`, `invoice_id`, `credit_date`, `amount_ttc`, `credit_type`, `comment`, `created_by`, `created_at`.

Les importations doivent être idempotentes par `source_ref` / `official_uid`.

## 2. Lecture complète des factures

Étendre uniquement la réponse de :

`GET /api/business/invoices?full=1`

Permissions actuelles obligatoires (`billing` ou `invoices_list`). Ne jamais rendre cette route anonyme.

Conserver tous les champs actuels et ajouter pour chaque facture :
- `official_uid`, `modified_on`, `official_status`, `global_discount`, `discount_total`, `credit_total`, `pdf_comment` ;
- `totals` et `paymentTotals`, tableaux de lignes officielles conservés sous forme de tableaux de cellules ;
- `payments`, toutes les lignes de `crm_payments`, triées par date puis identifiant ;
- `sessions`, avec `position`, `session_number`, `label`, `starts_at`, `starts_at_label`, `room` ;
- `invoiceHistory` et `paymentHistory`, lignes de cellules dans leur ordre officiel ;
- `vouchers`, sans exposer d’autre donnée du module Bon ;
- dans `lines`, conserver les champs actuels et ajouter `position`, `sessions_count`, `discount_text`, `unit_price_ht`, `line_total_ttc`, `tax_rate`.

La réponse doit inclure les factures soldées, non soldées et annulées. Le client se charge de leur présentation selon `official_status`.

## 3. Import officiel sécurisé

Ajouter :

`POST /api/business/invoices/official-sync`

Accès : administrateur uniquement. Corps JSON :

```json
{
  "items": [
    {
      "officialUid": 930,
      "number": "882",
      "sourceRef": "OFF:930",
      "statusLabel": "Soldée",
      "issuedAt": "2026-11-12",
      "modifiedAt": "2026-12-16",
      "employeeName": "FAT Fat",
      "client": {"civility":"Mlle","lastName":"MAAMER","firstName":"Lilya","phone":"99365959"},
      "paymentMode": "Mixte",
      "totalTtc": 700,
      "paidTtc": 700,
      "remainingTtc": 0,
      "internalComment": "1ere avance",
      "subtotalHt": 588.24,
      "taxAmount": 111.76,
      "globalDiscount": 0,
      "discountTotal": 0,
      "creditTotal": 0,
      "lines": [{"position":1,"label":"Minceur - pack tonification 1 mois promo","sessions":14,"quantity":1,"discountText":"-","taxRate":19,"unitPriceHt":588.24,"totalTtc":700,"unitPriceTtc":700}],
      "totals": [["Total commande","700,00 DT"]],
      "paymentTotals": [["Reste à payer","0,00 DT"]],
      "payments": [{"position":1,"label":"Facture 882 - Règlement n° 1","method":"Espèce","paidAt":"2026-11-12","paidAtLabel":"12/11/2026","amountTtc":200}],
      "sessions": [{"position":1,"sessionNumber":1,"label":"Pack tonification 1 mois promo","startsAt":"2026-11-13 08:45:00","startsAtLabel":"13/11/2026 - 08:45","room":"Depil / radio fréquence/ cavitation"}],
      "vouchers": [],
      "invoiceHistory": [["FAT Fat","12 Nov. 2026 12:25:10","500,00 DT"]],
      "paymentHistory": []
    }
  ],
  "finalize": false,
  "expectedCount": 869
}
```

Traitement :
- 1 à 25 factures par appel, transaction par lot ;
- upsert de la facture par `official_uid`, puis par `invoice_number` pour migrer les anciennes lignes `LF:` / `FRONT:` sans doublon ;
- affecter `source_ref='OFF:<uid>'` et `official_uid` ;
- associer un client existant actif par nom + prénom normalisés ; ne créer un client que s’il est réellement absent ;
- remplacer les lignes, paiements, séances et historiques de cette facture par les valeurs du lot ;
- pour les anciens paiements importés `KM:` / `BK:` / `NS:` rattachés à cette facture, les supprimer dans `crm_payments` afin d’éviter les doublons, mais ne jamais modifier `crm_cash_movements` ;
- insérer les paiements officiels avec `source_ref='OFF:<uid>:P:<position>'`, date, mode, montant et libellé exacts, sans appel à `cash.recordPaymentMovement` ;
- `paid_ttc` = somme des paiements officiels ; statut technique cohérent avec le solde, tout en conservant `official_status` ;
- aucun montant synthétique pour compléter une facture ;
- réponse : nombres de factures, lignes, paiements, séances et historiques enregistrés.

Si `finalize=true` : vérifier que le nombre de factures `OFF:` est exactement `expectedCount`, sinon répondre 409 et ne rien supprimer. Ne jamais supprimer les factures `FRONT:` ou d’autres données non visées.

Accès non authentifié : 401. Employé non administrateur : 403. Lot vide ou trop grand : 400.

## 4. Édition, historique et avoirs réels

Conserver les routes actuelles et leur contrat.

Étendre `PUT /api/business/invoices/by-number/:number` pour accepter facultativement :
- `pdfComment`, `justification` ;
- pour chaque ligne : `sessions`, `discountText`, `unitPriceHt`, `lineTotalTtc` ;
- sauvegarder ces champs et ajouter une ligne `crm_invoice_history` de type `invoice` contenant auteur, date, reste à payer et justification ;
- exiger une justification non vide pour la modification d’une facture existante, comme dans l’écran officiel ;
- conserver les règles de permissions actuelles et le comportement de trésorerie des nouveaux encaissements.

Ajouter :

`POST /api/business/invoices/:id/credits`

Accès authentifié avec `billing` et `invoices_edit`. Valider `amountTtc > 0`, `comment` obligatoire et montant inférieur ou égal au reste disponible. Enregistrer l’avoir, incrémenter `credit_total`, ajouter l’historique. Ne pas fabriquer de remboursement de caisse.

Ajouter :

`GET /api/business/invoices/credits`

Même lecture que les factures, retour `{items:[...]}` trié par date décroissante.

## 5. Nettoyage exclusif des tests synthétiques

Ajouter :

`DELETE /api/business/invoices/:id/test-cleanup`

Administrateur uniquement. Refuser sauf si la facture porte `internal_comment` commençant par `TEST-FACTURE-` et `source_ref` commençant par `FRONT:` ou `TEST:`. Dans une transaction : anonymiser/annuler uniquement les mouvements liés à ce test selon les règles existantes, supprimer la facture et ses données en cascade, répondre `{ok:true,id}`. Vérifier ensuite qu’un GET par numéro ne la retrouve plus. Aucun autre enregistrement ne peut être supprimé par cette route.

## 6. Tests obligatoires avant sauvegarde de version

- migrations rejouables sans doublon ;
- GET complet interdit sans session et interdit à un employé sans droit ;
- import d’un jeu synthétique représentatif : deux lignes, deux règlements, deux séances et deux historiques ; relire et vérifier chaque champ ; rejouer le même import et vérifier l’absence de doublons ;
- modification avec ligne ajoutée/supprimée et justification ; vérifier l’historique ;
- création d’un avoir valide et rejet d’un avoir sans commentaire ;
- création d’une facture `TEST-FACTURE-*`, paiement, avoir, lecture, suppression par la route de nettoyage, confirmation de suppression ;
- exécuter les tests backend déjà présents et vérifier que les totaux de trésorerie et les routes existantes ne changent pas pendant l’import.

Sauvegarder une version publiable dans le chat Kimix existant. Retourner l’ID de version, les migrations, routes et résultats de tests. Ne pas publier depuis le chat : la publication et la vérification seront effectuées localement.

# Relooking CRM — état de paiement du symbole € au planning

## Contexte et limites

Travailler dans le MÊME backend existant et sauvegarder une nouvelle version publiable. Ne pas reconstruire de frontend. Le backend est déjà public et protégé par l’authentification applicative : conserver exactement sa visibilité, ses routes, ses comptes, ses autorisations, CORS et la base TiDB/MySQL existante.

Modification strictement additive de `GET /api/business/appointments`, protégée par la permission `planning` actuelle. Aucun changement de schéma n’est nécessaire. Ne modifier aucune donnée réelle. Ne toucher à aucune route d’écriture, aux montants, aux paiements, aux factures, aux avances, aux mouvements de caisse, aux clôtures ni aux soldes. Ne pas changer les autres endpoints.

Le frontend conservera son visuel et appliquera ces trois états :
- rouge : aucune facture valide liée et aucune avance disponible, ou facture valide liée sans paiement et sans avance disponible ;
- orange : une avance disponible existe, ou un paiement de facture supérieur à zéro mais strictement inférieur à 100 % du total TTC ;
- vert : paiement de facture supérieur ou égal à 100 % du total TTC, donc uniquement lorsque la facture est totalement réglée.

Les factures `draft` et `cancelled` ne comptent pas comme factures valides. Une facture gratuite (`total_ttc=0`) avec statut `paid` est verte. Les avoirs ne sont pas additionnés aux paiements pour cette règle. Une avance disponible ne passe jamais le vert à orange : le vert obtenu par paiement total est prioritaire.

## Contrat de lecture à conserver et enrichir

Conserver tous les champs actuellement retournés pour chaque rendez-vous, notamment `invoice_number`, `invoice_source_ref`, `official_event_id`, `official_invoice_uid`, `invoice_id`, `session_index`, `session_total`, identité client et prestation.

Ajouter pour chaque ligne :
- `invoice_total_ttc` : nombre ou `null` si aucune facture valide liée ;
- `invoice_paid_ttc` : nombre ou `null` si aucune facture valide liée ;
- `invoice_status` : statut existant ou `null` ;
- `client_advance_remaining_ttc` : nombre, zéro si aucune avance disponible ;
- `planning_payment_state` : exactement `red`, `orange` ou `green`, calculé selon la règle ci-dessus.

Exemple de champ ajouté, entièrement synthétique :

```json
{
  "invoice_number": "TEST-PLANNING-100",
  "invoice_total_ttc": 200,
  "invoice_paid_ttc": 200,
  "invoice_status": "paid",
  "client_advance_remaining_ttc": 0,
  "planning_payment_state": "green"
}
```

## Résolution des factures liées

La requête actuelle joint déjà `crm_invoices i ON i.id=a.invoice_id`. Ajouter les montants et le statut de cette jointure.

Certains rendez-vous locaux historiques n’ont pas `invoice_id`, mais leurs `notes` commencent par `[CRM_META]` suivi d’un JSON contenant `facn`. Pour ces lignes seulement, résoudre en lecture le numéro `facn` vers la facture existante et retourner les mêmes champs. Ne réécrire pas les notes et ne renseigne pas `invoice_id` en base. Utiliser une deuxième lecture groupée par numéros ou une jointure sûre, sans requête par rendez-vous.

Si plusieurs liens candidats existent, la colonne structurée `a.invoice_id` est prioritaire. Ne jamais choisir une facture par nom de client. Ne jamais créer de lien sur une simple ressemblance.

## Avance disponible

Calculer en lecture seule, par `crm_advances.client_id`, le reste des avances non annulées (`status IN ('open','partial')`) :

`amount - SUM(crm_advance_applications.amount) - remboursements non annulés`

Les remboursements sont les mouvements `crm_cash_movements` avec `kind='refund'`, `voided_at IS NULL` et le même `advance_id`, dont les montants négatifs sont retranchés comme dans `cash.js`. Borner chaque reste à zéro minimum. Utiliser une jointure agrégée ou une lecture groupée : pas de requête par rendez-vous. Ne jamais modifier `crm_advances.status` et ne jamais appeler `refreshAdvance` pour cette lecture.

## Tests obligatoires

Utiliser exclusivement un schéma jetable et des marqueurs synthétiques `TEST-PLANNING-EURO-*`, puis tout nettoyer. Ne pas utiliser les clients, factures ou avances réels.

Vérifier au minimum :
1. 401 sans jeton et conservation de la permission planning / du filtre employé actuel.
2. Aucun lien + aucune avance => rouge, montants de facture `null`, avance `0`.
3. Aucun lien + avance disponible => orange.
4. Facture 200, paiement 0 => rouge.
5. Facture 200, paiement 50 => orange.
6. Facture 200, paiement 100 => orange malgré 50 % réglés.
7. Facture 200, paiement 150 => orange malgré plus de 50 % réglés.
8. Facture 200, paiement 199,999 => orange.
9. Facture 200, paiement 200 => vert.
10. Facture 200, paiement 200 + avance disponible => vert (priorité du vert).
11. Facture liée uniquement par `[CRM_META]` / `facn` => mêmes montants et même état, sans mise à jour de `invoice_id` ni des notes.
12. Facture gratuite avec statut `paid` => vert.
13. Facture draft/cancelled => ignorée.
14. Avance entièrement appliquée ou remboursée => reste zéro, donc pas d’orange pour cette seule raison.
15. Relecture après nettoyage : aucun marqueur de test restant.

Exécuter aussi les tests backend existants pertinents et vérifier `GET /api/health`. Sauvegarder une version publiable et retourner son `version_id`, les champs ajoutés et les résultats réels des tests. Ne pas publier depuis le chat : l’agent local publiera et vérifiera.

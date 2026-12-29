# Correctif backend v13 — import officiel Factures

La v12 est publiée et le contrôle réel confirme 869 factures, 1 604 lignes, 2 007 règlements et 8 749 séances. Le diff champ par champ a toutefois révélé trois cas limites à corriger. Ne modifier ni Planning, ni Trésorerie, ni RH. Ne créer aucun mouvement de caisse pendant `official-sync`.

## 1. Règlements historiques négatifs

Certaines factures officielles contiennent des lignes de règlement négatives correspondant à des corrections historiques. `official-sync` les remplace actuellement par zéro, ce qui fausse aussi `paid_ttc`.

Corriger uniquement `POST /api/business/invoices/official-sync` pour :
- accepter les montants négatifs finis présents dans le lot officiel ;
- les insérer avec leur signe exact dans `crm_payments.amount_ttc` ;
- calculer `paid_ttc` comme somme algébrique de tous les règlements officiels, y compris négatifs ;
- conserver le statut officiel séparé et ne jamais appeler `cash.recordPaymentMovement` ni modifier `crm_cash_movements` ;
- ne pas ouvrir ce comportement aux routes de paiement ordinaires : un encaissement utilisateur reste strictement positif.

Exemple synthétique de test : règlements de 400 et -100 => `paid_ttc=300`, deux lignes conservées, aucun mouvement de caisse nouveau.

## 2. Précision des prix unitaires

`crm_invoice_items.unit_price_ttc` arrondit actuellement à trois décimales. Deux lignes officielles ont une division de ligne nécessitant quatre décimales. Faire une migration additive et rejouable vers une précision suffisante (`DECIMAL(14,6)` ou équivalent) pour `unit_price_ttc`, sans modifier les autres montants ni les valeurs des autres tables. Réimporter ensuite la valeur exacte du lot.

Tester avec une valeur synthétique à quatre décimales et vérifier sa relecture exacte. Les valeurs affichées `line_total_ttc`, `unit_price_ht`, totaux et règlements ne doivent pas changer.

## 3. Téléphone client manquant

Lors de l’association à un client existant, si le lot officiel contient un téléphone non vide et que le téléphone existant est vide ou NULL, renseigner ce téléphone. Ne jamais effacer un téléphone existant lorsque le lot est vide. Ne pas créer de doublon client.

## Validation obligatoire

- rejouer deux fois le même lot synthétique contenant un règlement négatif et un prix à quatre décimales ; vérifier absence de doublons et montants exacts ;
- vérifier que les totaux de trésorerie avant/après sont strictement inchangés ;
- conserver tous les contrôles d’authentification, rôles, nettoyage `TEST-FACTURE-*` et routes v12 ;
- exécuter les tests existants et sauvegarder une nouvelle version publiable ;
- retourner l’ID de version et les résultats. Ne pas publier depuis le chat.

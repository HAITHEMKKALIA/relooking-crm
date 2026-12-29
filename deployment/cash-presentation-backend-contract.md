# Correctif Trésorerie — présentation des règlements

Contexte : backend Node/Express existant de Relooking CRM, déjà déployé publiquement avec authentification applicative. Ne pas reconstruire le frontend, ne pas changer les routes, les montants, les soldes, la visibilité, la base ou les données réelles.

## Fichiers fournis

- `cash.js` : version complète à intégrer, avec enrichissement de `GET /api/business/cash/movements`.
- `cash-presentation.js` : nouveau module pur, à placer au même niveau que `cash.js`.
- `cash-presentation.test.js` : nouveau test synthétique, à placer dans `tests/`.

## Comportement attendu

1. Les descriptions techniques `OFFICIAL:SYNC:2026-12-22:891:TPE` et `OFFICIAL:SYNC:INVOICE:882:PAYMENT:3` ne doivent plus apparaître comme libellés métier.
2. Extraire le numéro de facture, charger la facture et ses lignes, puis ajouter seulement `displayKind` et `displayDescription` dans la réponse. Conserver `description`, `kind`, `amount`, les soldes et toutes les écritures persistées sans changement.
3. Une facture partielle : chaque versement est présenté comme `client_advance` / « Avance sur facture n° … — prestation ».
4. Plusieurs versements sur une facture soldée : les versements précédents restent des avances ; celui qui atteint le total est `client_payment` / « Solde de la facture n° … — prestation ».
5. Une description humaine saisie manuellement est conservée. Les dépenses et avances libres sont inchangées.
6. Exemples réels à vérifier après publication : mouvement 31394 = avance sur facture 891, prestation BF pack1 ; mouvement 31398 = solde de la facture 882, prestation pack tonification 1 mois promo. Ne pas modifier ces mouvements.

## Validation demandée

- Intégrer les fichiers sans modifier le contrat API existant.
- Ajouter le test au script de tests si le projet distant possède un script équivalent.
- Exécuter `node --check cash.js`, `node --check cash-presentation.js`, `node tests/cash-presentation.test.js` et les tests backend existants pertinents.
- Sauvegarder une nouvelle version publiable dans ce même chat.
- Retourner l’ID exact de la version, les fichiers changés et les résultats réels des tests.
- Ne pas publier : la publication et les vérifications sur l’URL déployée seront faites localement ensuite.

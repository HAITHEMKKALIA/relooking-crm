# Relooking CRM — suppression physique contrôlée de mouvements annulés

## Contexte et limites impératives

Travailler dans le backend Relooking CRM existant, sans reconstruire le frontend et sans modifier son visuel. Ajouter uniquement une route d'administration permettant à l'agent local de supprimer physiquement des mouvements de trésorerie déjà annulés, après correspondance exacte d'une empreinte.

Ne supprimer aucune donnée réelle depuis le chat. Ne pas réinitialiser, migrer, vider ou repeupler la base. Ne toucher ni aux comptes RH, ni aux clients, ni aux factures, ni aux rendez-vous, ni aux autres mouvements. Conserver à l'identique la route logique existante `DELETE /api/business/cash/movements/:id`.

## Route à ajouter

```text
DELETE /api/business/cash/movements/:id/permanent?date=YYYY-MM-DD&amount=41&method=espece
```

- Authentification Bearer obligatoire et garde `admin` existante, comme pour la suppression logique.
- Paramètres `date`, `amount`, `method` tous obligatoires. Montant positif, précision monétaire à 0,001 DT ; méthode normalisée avec les utilitaires existants.
- Ouvrir une transaction et charger le mouvement par ID avec `SELECT ... FOR UPDATE`.
- Si l'ID n'existe pas : HTTP `404`, corps `{"error":"movement_not_found"}`.
- Exiger impérativement `voided_at IS NOT NULL` et `kind='client_payment'`. Sinon HTTP `409`, corps `{"error":"movement_cleanup_mismatch"}`.
- Vérifier exactement l'ID, `operation_date=date`, `amount=amount`, `method=method`. Toute différence : HTTP `409 movement_cleanup_mismatch`, sans modification.
- Refuser toute relation résiduelle : `payment_id`, `invoice_id`, `advance_id`, `expense_id` ou `transfer_group` non nul. Si `payment_id` est renseigné, vérifier aussi qu'aucune ligne correspondante ne subsiste dans `crm_payments`. Tout lien ou paiement résiduel : HTTP `409 movement_cleanup_mismatch`, sans modification.
- Supprimer physiquement uniquement cette ligne, dans la même transaction, avec un `DELETE` dont le `WHERE` répète toutes les conditions de sécurité (`id`, date, montant, méthode, kind, voided_at non nul et relations nulles). Exiger `affectedRows=1` ; sinon annuler et répondre `409 movement_cleanup_mismatch`.
- Succès : HTTP `200`, corps `{"ok":true,"id":<id>}`.
- Erreur de persistance inattendue : rollback, HTTP `503`, corps `{"error":"movement_cleanup_failed"}`. Ne pas exposer de détail SQL ou de secret.
- Conserver les réponses d'authentification/autorisation existantes (anonyme refusé, non-admin refusé).

## Tests obligatoires

Ajouter une suite utilisant uniquement des marqueurs synthétiques et une base jetable. Ne jamais cibler les données de production. Couvrir au minimum :

1. Appel anonyme refusé.
2. Appel authentifié non-admin refusé.
3. Empreinte erronée sur un mouvement annulé : `409`, ligne toujours présente.
4. Mouvement actif : `409`, ligne toujours présente.
5. Mouvement d'un autre `kind` : `409`, ligne toujours présente.
6. Paiement ou relation résiduelle : `409`, ligne toujours présente.
7. Cas admin valide sur un mouvement synthétique annulé, de kind `client_payment`, sans relation : `200`, ligne physiquement absente ensuite.
8. Deuxième appel sur le même ID : `404`.
9. Régression : la suppression logique existante continue d'annuler et de traiter ses relations comme auparavant.
10. Les soldes calculés restent inchangés par la suppression physique d'une ligne déjà annulée.

Nettoyer exclusivement les données synthétiques créées par les tests. Exécuter les vérifications syntaxiques, la nouvelle suite et les suites de régression existantes.

## Livraison attendue du chat

Enregistrer une nouvelle version publiable du même site/backend. Retourner son `version_id`, le chemin de la route, les tests exécutés et leurs résultats. Ne pas publier : l'agent local publiera ensuite explicitement en `public`, puis effectuera les contrôles et suppressions ciblés depuis cette machine.

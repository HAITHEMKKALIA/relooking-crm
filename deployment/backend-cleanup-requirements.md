# Correctif backend ciblé — nettoyage de rendez-vous locaux annulés

## Contexte

Backend existant de l’application Relooking CRM. Ne pas reconstruire le frontend, ne pas modifier l’interface, les données métier, le schéma de base ou le moteur TiDB/MySQL. Conserver toutes les routes et tous les contrôles existants.

Ajouter uniquement une route d’administration permettant de supprimer physiquement un rendez-vous de test local déjà annulé. La route DELETE existante `/api/business/appointments/:id` doit continuer à faire une annulation logique, sans changement.

## Contrat à ajouter

`DELETE /api/business/appointments/:id/permanent?sourceRef=LOCAL%3A...`

Authentification obligatoire et rôle `admin` obligatoire.

Comportement transactionnel ou vérifications équivalentes :

1. Exiger un paramètre `sourceRef` non vide commençant exactement par `LOCAL:` ; sinon `400 { "error": "local_source_ref_required" }`.
2. Charger le rendez-vous par son ID. S’il est absent : `404 { "error": "appointment_not_found" }`.
3. Exiger simultanément que la référence en base soit strictement égale à `sourceRef` et que le statut soit `cancelled`. Sinon : `409 { "error": "appointment_cleanup_mismatch" }`.
4. Supprimer physiquement uniquement cette ligne, avec ID, `source_ref` et statut `cancelled` dans la clause WHERE.
5. Répondre `200 { "ok": true, "id": <id> }`.
6. Ne jamais permettre la suppression d’un rendez-vous `RDV:`, `OFFICIAL:`, d’un rendez-vous planifié ou d’un enregistrement dont la référence ne correspond pas.
7. En cas d’erreur persistance : `503 { "error": "appointment_cleanup_failed" }`, sans exposer de secret ni de requête sensible.

## Contrôle d’accès facturation à aligner

Pour `PUT /api/business/invoices/by-number/:number`, conserver la création avec `billing` lorsque le corps contient explicitement `isNew: true`. Pour toute modification (`isNew` absent ou faux), appliquer le middleware `invoices_edit` avant le handler métier. Ne pas affaiblir le contrôle existant du numéro de facture ni la vérification du client.

## Tests d’acceptation

- Sans authentification : refus.
- Utilisateur non administrateur : `403`.
- Administrateur avec `sourceRef` absent ou non `LOCAL:` : `400`.
- Référence différente de celle en base : `409`, aucune suppression.
- Rendez-vous non annulé : `409`, aucune suppression.
- Rendez-vous `LOCAL:` annulé et référence exacte : suppression de cette seule ligne, puis lecture impossible.
- La route DELETE historique continue à passer un rendez-vous autorisé à `cancelled`.
- Le test de permissions refuse la modification de facture sans `invoices_edit`, accepte la création explicite avec `isNew: true` et le droit `billing`.

Ne supprimer aucune donnée réelle pendant les tests : créer un marqueur synthétique unique, vérifier son cycle, puis ne supprimer que ce marqueur. Enregistrer une nouvelle version publiable et retourner son ID. Ne pas publier : l’agent local publiera et vérifiera la version.

# Complément backend ciblé — reprise de chèques officiels sans références exposées

Backend Relooking existant. Conserver l’interface, le schéma TiDB/MySQL, les routes et toutes les règles de saisie actuelles. Ce complément suit les correctifs déjà intégrés dans la version `1a2a3262-50c2-84f1-8000-0000cc527175`.

## Constat source

L’application officielle expose les montants, dates et modes de deux règlements, mais ni la banque ni le numéro des chèques, y compris dans son écran de correction. Il ne faut inventer aucune valeur. Les colonnes `cheque_bank` et `cheque_number` doivent rester `NULL` pour ces deux reprises.

## Exception strictement bornée

Uniquement pour `POST /api/business/cash/movements`, autoriser l’absence de banque et de numéro si **toutes** les conditions suivantes sont réunies :

- utilisateur authentifié avec le rôle `admin` ;
- corps contenant explicitement `officialImport: true` ;
- `kind: "client_payment"` et méthode normalisée `cheque` ;
- client relationnel existant (`clientId` positif), sans `invoiceId` de rattachement ;
- `chequeBank` et `chequeNumber` tous deux vides/absents ;
- description non vide correspondant exactement au motif `^OFFICIAL:SYNC:[A-Z0-9:_-]+$`.

Conserver la détection des doublons génériques. Ne pas ajouter de banque fictive, de numéro fictif, de paiement `crm_payments`, ni modifier `paid_ttc` des factures. Le mouvement doit utiliser les colonnes existantes avec `cheque_bank=NULL` et `cheque_number=NULL`.

Toute autre création ou modification de chèque, y compris les avances et les autres routes, continue d’exiger une banque non vide et un numéro de exactement 7 chiffres. Un corps avec `officialImport:true` qui ne remplit pas toutes les conditions ne bénéficie d’aucune exception.

## Tests d’acceptation

- Cas complet ci-dessus : création réussie, montant et date exacts, aucun paiement de facture ajouté, références bancaires `NULL`.
- Même corps sans rôle admin : refus.
- `officialImport` absent/faux, mauvais `kind`, `invoiceId` présent, description non conforme ou une seule référence bancaire fournie : validation habituelle, aucune exception.
- Chèque ordinaire sans banque ou avec numéro différent de 7 chiffres : toujours refusé.
- Chèque ordinaire valide : comportement inchangé.
- Aucun changement visuel ou de schéma, aucune donnée réelle modifiée par les tests ; utiliser un schéma jetable et nettoyer tout marqueur synthétique.

Intégrer ce complément aux correctifs précédents, exécuter toutes les régressions et enregistrer une nouvelle version publiable unique. Retourner son ID. Ne pas publier : l’agent local publiera et vérifiera.

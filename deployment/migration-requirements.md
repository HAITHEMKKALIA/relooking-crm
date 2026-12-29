# Extension backend — migration complète signée, sans secret dans le chat

Conserver la version 1 et ajouter uniquement un canal technique de restauration. Ne créer aucune UI et ne modifier aucune route métier existante.

## Objectif

Permettre à l’agent local d’envoyer directement au backend publié le snapshot MySQL privé de 20 tables (environ 14 Mio), sans transmettre ce snapshot, `DATABASE_URL`, un mot de passe administrateur ou une clé privée dans ce chat.

La clé publique RSA jointe `migration-public.pem` n’est pas secrète. La clé privée correspondante reste sur la machine locale et ne sera jamais jointe.

## Route à ajouter

`POST /api/migration/import` et `POST /api/migration/import?dryRun=1`.

- Corps : JSON brut du snapshot `{ exportedAt, tables, order }`, limite 25 Mio.
- Lire le corps brut avant tout parseur JSON afin de vérifier son empreinte exacte.
- En-têtes obligatoires :
  - `X-Migration-Timestamp` : Unix en secondes, écart maximal 5 minutes avec le serveur.
  - `X-Migration-Nonce` : 32 à 128 caractères hexadécimaux.
  - `X-Migration-Signature` : signature RSA-SHA256 encodée en base64.
- Message signé exact, encodé UTF-8 :
  `POST\n<req.originalUrl>\n<timestamp>\n<nonce>\n<sha256_hex_du_corps_brut>`
- Vérifier la signature avec la clé publique jointe, configurée par `RELOOKING_MIGRATION_PUBLIC_KEY` ou intégrée comme donnée publique non secrète.
- Signature absente/invalide ou timestamp expiré : 401 JSON, sans fuite d’information.
- Nonce déjà utilisé : 409 JSON. Persister les nonces dans une table technique avec verrouillage/contrainte unique pour empêcher tout rejeu concurrent.
- Méthode différente : 404 ou 405 JSON. Aucune route GET de migration et aucune lecture publique des données.

## Protections de restauration

- Aucune authentification anonyme implicite et `RELOOKING_PUBLIC_ACCESS` reste false ; seule la signature autorise cette route technique.
- Refuser toute restauration si une table métier contient déjà des données : clients, services, rendez-vous, factures, lignes, paiements, dépenses, suivis, avances, mouvements, états ou données officielles.
- Les seules tables initialement non vides autorisées sont les données de schéma/référence : `crm_migrations`, `relooking_auth_users`, `crm_provenances`, `crm_cash_accounts`, `crm_expense_categories`, `crm_cheque_banks`.
- Ne pas rejouer `crm_migrations` : les migrations 1 à 10 sont déjà appliquées.
- Pour les comptes et référentiels initialement créés par le schéma, remplacer les lignes par celles du snapshot (`REPLACE` ou transaction équivalente). Les hash RH du snapshot doivent être conservés sans être affichés.
- Toutes les autres tables doivent être vides avant insertion.
- Valider les noms de tables/colonnes contre une liste blanche stricte et les types JSON ; aucune SQL dynamique non contrôlée.
- Désactiver les contraintes FK seulement dans la transaction/session de restauration, puis les réactiver.
- Une seule transaction pour les données ; rollback complet en cas d’erreur.
- `dryRun=1` : valider et insérer puis rollback des données ; le nonce peut être conservé séparément pour tester le refus de rejeu.
- Après import réel, toute seconde tentative est refusée parce que la base métier n’est plus vide.

## Volumes attendus du snapshot local

Le contrat doit accepter les 20 tables et vérifier chaque comptage après insertion. Le snapshot local actuel contient notamment : 1 058 clients, 123 services, 11 978 rendez-vous, 867 factures, 1 598 lignes, 2 065 paiements, 1 388 mouvements, 365 avances, 517 dépenses et 6 comptes RH. Ne pas créer ces données dans le chat : elles seront envoyées directement à l’API publiée par la machine locale.

Réponse réussie : `{ ok: true, dryRun: boolean, counts: { ... } }`, sans lignes de données ni hash.

## Tests à effectuer avant d’enregistrer la version 2

1. Corps non signé ou mauvaise signature → 401.
2. Timestamp expiré → 401.
3. Signature valide avec nonce → acceptation ; réutilisation du nonce → 409.
4. `dryRun=1` avec petit snapshot synthétique valide → comptages corrects puis aucune donnée métier conservée.
5. Tentative sur base métier non vide → refus sans modification.
6. Vérifier que les 29 contrôles HTTP de la version 1 passent toujours.
7. Laisser la base réelle finale vide de données métier et prête pour l’import local signé.
8. Enregistrer une nouvelle version publiable et retourner son véritable `version_id` (ID d’app/version, pas seulement le hash git), la route et les en-têtes. Ne pas publier depuis le chat.

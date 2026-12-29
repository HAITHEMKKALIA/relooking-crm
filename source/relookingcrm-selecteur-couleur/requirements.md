# Requirements — Relooking CRM

- Importer et conserver l’application fournie dans `DOC-20261212-WA0007.zip`.
- Conserver les fonctionnalités CRM existantes : clients, rendez-vous, employés, prestations, facturation/caisse, statistiques et exports.
- Publier l’application avec une URL accessible en ligne et conserver le contrôle d’accès par authentification.
- Protéger l’administration, la trésorerie et les fonctions RH par les rôles applicatifs stockés en base.
- Conserver les logins et les hashes de mots de passe des comptes administrateur et employés dans MySQL ; les redémarrages et réimports ne doivent jamais les réinitialiser.
- Utiliser une persistance gérée afin que les données et les comptes ne dépendent pas du système de fichiers éphémère du conteneur.
- Ne jamais embarquer de mot de passe administrateur ou de clé de session en clair dans le dépôt.

- Les avances clients sont des fonds déjà encaissés : elles entrent dans les encaissements et le résultat de trésorerie à leur date de réception, même si elles ne sont pas encore rattachées à une facture/prestation. L’imputation ultérieure ne génère pas de nouvel encaissement.

- Dans la fiche client, calculer en temps réel le solde de rapprochement = encaissements réels (règlements + avances) − factures émises/validées. Positif = reste à imputer; nul = équilibré; négatif = montant restant dû. Exclure les mouvements annulés et les factures brouillon/annulées.
- Ne pas compter deux fois une prestation déjà facturée. Les séances « Présent » sans tarif historique ni rattachement facture fiable sont présentées à part comme non valorisées/à vérifier et ne diminuent pas le solde calculé.
- Les rapprochements entre fiches clientes et entre mouvements entrants sans cliente, fondés sur des noms identiques ou ressemblants, sont des suggestions à valider par une personne. Sans validation explicite, ils ne modifient ni les rattachements ni le solde; aucune fusion ou affectation automatique.
- Dans Trésorerie → Dépense, proposer les huit rubriques du fichier fournisseur comme catégories. Le champ Fournisseur / prestataire doit filtrer ses choix selon la rubrique sélectionnée, plutôt que d’afficher la liste complète. Conserver la saisie libre et préserver lors de l’édition des anciennes dépenses leurs catégories et fournisseurs déjà enregistrés.
- Dans Facturer, charger les fiches clientes actives de l’API CRM et permettre d’en sélectionner une avec son identifiant serveur (pas seulement par nom), en reprenant ses coordonnées; charger aussi les employés disponibles depuis l’API CRM et permettre leur sélection. Permettre de rechercher et d’ajouter des produits du catalogue ainsi que des prestations, saisir les quantités, remises et montant versé, sélectionner le mode de paiement, inclure un droit de timbre fixe de 1 DT au TTC sans l’ajouter à la base TVA, recalculer les montants HT/TVA et le reste à payer, et faire fonctionner les actions offrir, enregistrer et annuler.
- L’enregistrement d’une nouvelle facture doit conserver ses lignes et ses totaux dans les listes locales du CRM et les synchroniser vers les factures et encaissements serveur; un échec serveur doit être signalé clairement sans masquer l’enregistrement local.


## Parcours clients, suivi et Provenances

- L’horloge de la barre d’outils utilise l’horloge de l’appareil et formate chaque instant au fuseau `Africa/Tunis`.
- Le formulaire Créer un client rend sélectionnables la civilité, la fiabilité et la vaccination; ces champs sont persistés par l’API CRM.
- La liste des clients permet de rechercher et filtrer par action de suivi, provenance, type et période de création. Les actions disponibles sont : Toutes les actions, À relancer, RDV confirmé, Terminé, Message vocal, Appel en absence, SMS envoyé, Email envoyé, Pas venu RDV, Pas intéressé, Contact erroné, Ne répond plus, Ne répond jamais.
- Le suivi propose les types « Échange client » et « Contact formulaire », avec des calendriers natifs pour les filtres « prochain contact à partir du » et « jusqu’au ».
- La gestion des Provenances comprend une recherche et une navigation vers/depuis la liste des clients. Renommer une provenance met à jour les références exactes des fiches clientes et suivis persistés, puis recharge les vues/formulaires.
- La publication publique ne désactive pas l’authentification du CRM : les API et fiches clients restent protégées par la session applicative.

# Revue — Reprise contrôlée de C et deux passages à minuit UTC (2026-12-25)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de l’accord humain.

- Le [modèle](paper-stop-rollover.md) sépare admission pure, calcul C et persistance. Le couple décision/branche est indispensable : un livre plat ou un solde identique ne suffit pas pour autoriser une reprise.
- L’exception temporelle, limitée au premier pas après une vente vérifiée, ne doit pas devenir un paramètre libre du rejeu. Conserver les tests historiques SOL et la garde ordinaire.
- La réouverture UTC existe déjà. Vérifier son ancrage et les quatre contributions avant admission, sans nouvelle formule. Une trajectoire plate ne distingue pas tous les mauvais ancrages : la variante à marque variable et le règlement d’une limite à minuit sont nécessaires.
- Le parcours long porte sur la double sortie seulement. Les autres branches autorisées vérifient le redémarrage immédiat. Les limites synthétiques sont des cas distincts, pas des ordres prétendument trouvés dans P2.1q.
- La comparaison directe/reprise doit inclure opérations, état du risque et journal, pas seulement le solde final. L’essai ne démontre ni disponibilité continue, ni rentabilité, ni reprise générique de tout portefeuille.

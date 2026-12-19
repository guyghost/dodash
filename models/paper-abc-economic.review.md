# Revue — Rejeu économique A/B/C sans interception de l’allocateur (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [modèle](paper-abc-economic.md) après validation humaine.

- Le [miroir](../packages/backtest/scripts/parity-replay.ts) appelle le moteur mono-produit, qui possède déjà une option de protection consommée au règlement, pendant la position et lors de l’ouverture immédiate. Ne pas ajouter un second calcul ATR ni modifier `atrAdaptiveMode`.
- Réutiliser le veto pur et le résultat neutre réel de l’allocateur. L’allocateur partagé, le moteur multi-produit indépendant et les chemins d’exécution de l’agent ne doivent pas changer. Aucun argument libre de configuration de campagne. L’oracle Vitest reste intact.
- Les empreintes historiques incluent les sources du miroir. Ne pas réécrire les archives : comparer les traces économiques et les champs stables, expliquer la dérive du code. Le rejeu complet repose sur les indicateurs SWI-Prolog locaux ; une sonde Cloudflare doit tester les fonctions réelles sur cas déterministes, et non simuler des performances.
- Cette étape ne satisfait pas à elle seule la fidélité d’une campagne continue. Conserver les contrats du journal synthétique et la validation future des états par bras. Une campagne réelle de simulation et toute prise de risque restent exclues.

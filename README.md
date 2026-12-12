# Grok Bot Trading Desk

Desk de trading memecoin Solana. L'interface est en français. Le mode **papier** est actif par défaut, avec un livre simulé de 30 $. Le mode réel est construit et reste éteint tant qu'on ne l'arme pas.

## Coûts

Chaque ordre, papier ou réel, paie :

- le frais de pool DexScreener s'il est indiqué (label ou `feeBps`), sinon le défaut réglable (0,5 %, plage 0,1 %–2 %)
- l'impact de prix, estimé par la taille face à la liquidité, ou pris sur la cotation Jupiter (`priceImpactPct`) quand elle répond
- les frais Solana (base + priorité, en lamports) convertis en dollars avec le prix du SOL
- un frais de plateforme, à 0 par défaut

Le fill d'achat est au-dessus du mid, le fill de vente en dessous. Ces coûts entrent dans le prix de revient, le P&L, le taux de gain, l'équité (valorisée à la sortie) et les seuils. Un take-profit ne part que si le gain **net** atteint le palier. Un aller-retour dont le coût dépasse le plafond (3 % par défaut), ou dont l'impact dépasse le slippage, est ignoré. En réel, la cotation Jupiter est relue juste avant l'envoi et le même plafond s'applique.

Les frais de chaque trade sont dans le journal. Le total est sous l'équité.

## Secrets

À poser dans les secrets de l'app, jamais dans le dépôt :

- `WALLET_PRIVATE_KEY` — clé secrète Solana en base58. Le processus ne la journalise pas, ne l'affiche pas et ne la renvoie pas. Seuls l'adresse publique et les soldes SOL / USDC apparaissent.
- `SOLANA_RPC_URL` — URL HTTPS du RPC.

Le réel exige en plus : l'interrupteur dans les réglages, le plafond de capital (30 $ par défaut) et une approbation manuelle de chaque ordre. L'approbation automatique existe et reste éteinte. L'arrêt d'urgence stoppe le bot sans fermer les positions.

## Render

Service web Node 22, plan gratuit, région Francfort. Le blueprint est `render.yaml`.

- Build : `npm ci && npm run build`
- Start : `npm start` (écoute `0.0.0.0` et `PORT`)
- Santé : `GET /healthz` (200 immédiat). Le ping garde ensuite vivant un cycle papier s'il est dû.
- Cycle : `GET /api/cron` n'exige aucun en-tête. Il attend la fin du scan papier et écrit une ligne `[tick] scanned=N eligible=M` dans les logs du service.
- `TRADING_MODE=paper` garde le mode réel éteint
- `START_EQUITY` (défaut 10000) fixe le capital papier. Au premier démarrage après cette version, le cash Postgres est remis à ce montant une seule fois ; l'historique des trades reste.
- `DATABASE_URL` est optionnel. S'il est présent, le livre est dans Postgres (`pg`, tables créées au démarrage). Sinon il est dans `.data/desk.json`, que le disque gratuit de Render efface à chaque redémarrage.

Ne pas définir `WALLET_PRIVATE_KEY` ni `SOLANA_RPC_URL` sur ce service.

## Limites

Chaque cycle lit les profils DexScreener les plus récents, puis une seule page de paires pour ces mints. Si DexScreener refuse (limite de débit), le cycle retombe sur les pools Solana tendance de GeckoTerminal. RugCheck ne porte que sur les meilleurs éligibles. Beaucoup de memecoins récents sortent en PRUDENCE ou BLOQUÉ, et seuls les VALIDÉ sont tradés. Jupiter lite a aussi un quota.

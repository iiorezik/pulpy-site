# Pulpy Visual — сайт (Cloudflare Workers)

- `public/index.html` — сайт
- `src/worker.js` — сервер (аккаунты, заказы, оплата ЮMoney, скачивание)
- `wrangler.jsonc` — настройки; в нём нужно вставить ID базы D1

После деплоя открой `https://ТВОЙ-САЙТ.workers.dev/api/health` — там видно, что настроено.
Переменные (Settings → Variables and Secrets): YM_WALLET, YM_SECRET (Secret), SITE_URL, DOWNLOAD_URL.

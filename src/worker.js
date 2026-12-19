// Pulpy Visual — бэкенд (Cloudflare Pages Functions + D1).
// Переменные окружения: YM_WALLET, YM_SECRET, SITE_URL, DOWNLOAD_URL. Привязка D1: DB.
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const rnd = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const PLANS = { month: { price: 100, title: "Pulpy Visual — 30 дней" }, lifetime: { price: 500, title: "Pulpy Visual — навсегда" } };
const DAY30 = 30 * 24 * 3600 * 1000;
const json = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", ...h } });
const err = (m, s = 400) => json({ error: m }, s);

let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE NOT NULL,email TEXT NOT NULL,pass TEXT NOT NULL,until INTEGER DEFAULT 0,lifetime INTEGER DEFAULT 0,created INTEGER,lkey TEXT,hwid TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid INTEGER NOT NULL,exp INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,uid INTEGER NOT NULL,plan TEXT NOT NULL,price INTEGER NOT NULL,status TEXT DEFAULT 'new',op TEXT,created INTEGER)")
  ]);
  // Для базы, созданной до появления лицензий: добавляем колонки, если их ещё нет.
  for (const sql of ["ALTER TABLE users ADD COLUMN lkey TEXT", "ALTER TABLE users ADD COLUMN hwid TEXT"]) {
    try { await db.prepare(sql).run(); } catch (e) { /* колонка уже есть */ }
  }
  try { await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_lkey ON users(lkey)").run(); } catch (e) {}
  ready = true;
}

function genKey() {
  const g = () => hex(crypto.getRandomValues(new Uint8Array(3))).toUpperCase();
  return `PULPY-${g()}-${g()}-${g()}`;
}
async function hashPass(pass, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const key = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256));
}
const sha256 = async s => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const cookie = (req, n) => { const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|; )" + n + "=([^;]+)")); return m ? m[1] : null; };

async function authed(env, req) {
  const t = cookie(req, "pv_sess");
  if (!t) return null;
  return env.DB.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id=s.uid WHERE s.token=? AND s.exp>?").bind(await sha256(t), Date.now()).first();
}
async function newSession(env, uid) {
  const token = rnd(32), exp = Date.now() + DAY30;
  await env.DB.prepare("INSERT INTO sessions(token,uid,exp) VALUES(?,?,?)").bind(await sha256(token), uid, exp).run();
  return `pv_sess=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${DAY30 / 1000}`;
}
const pubUser = u => ({
  name: u.name, email: u.email, key: u.lkey, hwid: !!u.hwid,
  sub: { status: u.lifetime ? "lifetime" : u.until > Date.now() ? "active" : "none", until: u.until }
});

export async function onRequest(ctx) {
  try {
    return await handle(ctx);
  } catch (e) {
    return err("Ошибка сервера: " + (e && e.message ? e.message : e), 500);
  }
}

async function handle({ request, env }) {
  const route = new URL(request.url).pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");

  // Проверка настроек: открой https://твой-сайт/api/health
  if (route === "health") {
    const out = { functions: true, db_bound: !!env.DB, db_ready: false, YM_WALLET: !!env.YM_WALLET, YM_SECRET: !!env.YM_SECRET, SITE_URL: !!env.SITE_URL, DOWNLOAD_URL: !!env.DOWNLOAD_URL };
    if (env.DB) {
      try { await init(env.DB); await env.DB.prepare("SELECT 1").first(); out.db_ready = true; }
      catch (e) { out.db_error = String(e && e.message || e); }
    }
    return json(out);
  }

  if (!env.DB) return err("База данных D1 не привязана: в настройках проекта добавь D1 с именем переменной DB и сделай новый деплой", 500);
  try { await init(env.DB); } catch (e) { return err("Не удалось подготовить базу: " + (e && e.message || e), 500); }
  const post = request.method === "POST";

  // --- вебхук ЮMoney ---
  if (route === "yoomoney" && post) {
    const f = await request.formData();
    const g = k => String(f.get(k) || "");
    const base = [g("notification_type"), g("operation_id"), g("amount"), g("currency"), g("datetime"), g("sender"), g("codepro"), env.YM_SECRET || "", g("label")].join("&");
    const sig = hex(await crypto.subtle.digest("SHA-1", enc.encode(base)));
    if (!env.YM_SECRET || sig !== g("sha1_hash").toLowerCase() || g("codepro") === "true") return new Response("bad signature", { status: 400 });

    const o = await env.DB.prepare("SELECT * FROM orders WHERE id=?").bind(g("label")).first();
    if (!o || o.status === "paid") return new Response("ok");
    const paid = parseFloat(g("withdraw_amount") || g("amount"));
    if (g("currency") !== "643" || !(paid >= o.price - 0.01)) return new Response("ok");

    const r = await env.DB.prepare("UPDATE orders SET status='paid',op=? WHERE id=? AND status!='paid'").bind(g("operation_id"), o.id).run();
    if (r.meta.changes === 1) {
      if (o.plan === "lifetime") await env.DB.prepare("UPDATE users SET lifetime=1 WHERE id=?").bind(o.uid).run();
      else await env.DB.prepare("UPDATE users SET until=MAX(until,?)+? WHERE id=?").bind(Date.now(), DAY30, o.uid).run();
    }
    return new Response("ok");
  }

  if (post && !(request.headers.get("content-type") || "").includes("application/json")) return err("Неверный запрос");
  const body = post ? await request.json().catch(() => ({})) : {};

  // --- лицензия: сюда стучится сам игровой мод (без куки), key + hwid ---
  if (route === "license" && post) {
    const key = String(body.key || "").trim().toUpperCase();
    const hwid = String(body.hwid || "").trim();
    if (!key || !hwid || hwid.length > 128) return json({ ok: false, error: "Некорректный запрос" });
    const u = await env.DB.prepare("SELECT * FROM users WHERE lkey=?").bind(key).first();
    if (!u) return json({ ok: false, error: "Неверный ключ" });
    if (!u.hwid) {
      await env.DB.prepare("UPDATE users SET hwid=? WHERE id=?").bind(hwid, u.id).run();
    } else if (u.hwid !== hwid) {
      return json({ ok: false, error: "Ключ уже активирован на другом устройстве. Сбросьте привязку в личном кабинете на сайте." });
    }
    const status = u.lifetime ? "lifetime" : u.until > Date.now() ? "active" : "none";
    if (status === "none") return json({ ok: false, error: "Подписка не активна. Оформи её на сайте." });
    return json({ ok: true, status, until: u.until });
  }


  if (route === "register" && post) {
    const name = String(body.name || ""), email = String(body.email || ""), pass = String(body.password || "");
    if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) return err("Ник: 3–16 символов, латиница, цифры и _");
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 100) return err("Введите корректный email");
    if (pass.length < 6 || pass.length > 100) return err("Пароль: от 6 до 100 символов");
    if (await env.DB.prepare("SELECT id FROM users WHERE name=? COLLATE NOCASE").bind(name).first()) return err("Такой ник уже занят");
    const salt = rnd(16), lkey = genKey();
    const res = await env.DB.prepare("INSERT INTO users(name,email,pass,created,lkey) VALUES(?,?,?,?,?)").bind(name, email, salt + ":" + await hashPass(pass, salt), Date.now(), lkey).run();
    return json({ ok: true }, 200, { "set-cookie": await newSession(env, res.meta.last_row_id) });
  }

  if (route === "login" && post) {
    const u = await env.DB.prepare("SELECT * FROM users WHERE name=? COLLATE NOCASE").bind(String(body.name || "")).first();
    if (!u) return err("Неверный ник или пароль", 401);
    const [salt, h] = u.pass.split(":");
    if (await hashPass(String(body.password || ""), salt) !== h) return err("Неверный ник или пароль", 401);
    if (!u.lkey) await env.DB.prepare("UPDATE users SET lkey=? WHERE id=?").bind(genKey(), u.id).run();
    return json({ ok: true }, 200, { "set-cookie": await newSession(env, u.id) });
  }

  if (route === "logout" && post) {
    const t = cookie(request, "pv_sess");
    if (t) await env.DB.prepare("DELETE FROM sessions WHERE token=?").bind(await sha256(t)).run();
    return json({ ok: true }, 200, { "set-cookie": "pv_sess=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0" });
  }

  const u = await authed(env, request);
  if (!u) return err("Не авторизован", 401);

  if (route === "me") {
    let uu = u;
    if (!uu.lkey) {
      await env.DB.prepare("UPDATE users SET lkey=? WHERE id=? AND lkey IS NULL").bind(genKey(), uu.id).run();
      uu = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(uu.id).first();
    }
    return json({ user: pubUser(uu) });
  }

  if (route === "reset-hwid" && post) {
    await env.DB.prepare("UPDATE users SET hwid=NULL WHERE id=?").bind(u.id).run();
    return json({ ok: true });
  }

  if (route === "order" && post) {
    const plan = PLANS[body.plan];
    if (!plan) return err("Неизвестный тариф");
    if (!env.YM_WALLET || !env.SITE_URL) return err("Оплата ещё не настроена владельцем сайта", 500);
    const id = rnd(8);
    await env.DB.prepare("INSERT INTO orders(id,uid,plan,price,created) VALUES(?,?,?,?,?)").bind(id, u.id, body.plan, plan.price, Date.now()).run();
    const mk = type => "https://yoomoney.ru/quickpay/confirm?" + new URLSearchParams({
      receiver: env.YM_WALLET, "quickpay-form": "button", paymentType: type, sum: String(plan.price),
      label: id, targets: plan.title, successURL: env.SITE_URL + "/?paid=1"
    });
    return json({ ok: true, price: plan.price, urlCard: mk("AC"), urlWallet: mk("PC") });
  }

  if (route === "download") {
    const st = pubUser(u).sub.status;
    if (st === "none") return err("Нужна активная подписка", 403);
    if (!env.DOWNLOAD_URL) return err("Ссылка на мод ещё не настроена", 404);
    return Response.redirect(env.DOWNLOAD_URL, 302);
  }

  return err("Не найдено", 404);
}

// Точка входа Worker: /api/* обрабатывает сервер, всё остальное отдаёт сайт из папки public.
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/")) return onRequest({ request, env });
    return env.ASSETS.fetch(request);
  }
};

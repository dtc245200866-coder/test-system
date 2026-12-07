// Backend — vừa phục vụ tĩnh frontend/, vừa cung cấp API xác thực + lưu dữ liệu.
// Chạy:  node backend/server.js   (cần DATABASE_URL — Neon Postgres)
//
// API:
//   POST /api/signup  {email, password}            -> {token, userId, email}
//   POST /api/login   {email, password}            -> {token, userId, email}
//   POST /api/logout  (Bearer token)
//   GET  /api/me      (Bearer token)               -> {userId, email}
//   GET  /api/data    (Bearer token)               -> {data: array|null}
//   PUT  /api/data    (Bearer token) {data: array} -> {ok:true}
//   GET  /api/health                              -> {ok, db}
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");

const ROOT = path.join(__dirname, "..", "frontend");
const PORT = parseInt(process.env.PORT || "8080", 10);
const DATABASE_URL = process.env.DATABASE_URL || "";
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
const TOKEN_TTL_DAYS = 30;
const MAX_BODY = 5 * 1024 * 1024; // 5 MB
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 10;
const authAttempts = new Map();
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 phút
const oauthStates = new Map();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

const isLocalDb = /localhost|127\.0\.0\.1|::1/i.test(DATABASE_URL);
const pool = DATABASE_URL
  ? new Pool({ connectionString: DATABASE_URL, ssl: isLocalDb ? false : { rejectUnauthorized: true } })
  : null;
if (pool) {
  pool.on("error", function (err) { console.error("Lỗi kết nối database:", err.message); });
}

/* ---------------- Mật khẩu & phiên ---------------- */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return salt + ":" + hash;
}
function verifyPassword(password, stored) {
  try {
    const parts = String(stored).split(":");
    if (parts.length !== 2) return false;
    const target = Buffer.from(parts[1], "hex");
    const check = crypto.scryptSync(password, parts[0], 64);
    return check.length === target.length && crypto.timingSafeEqual(check, target);
  } catch (e) { return false; }
}
function newToken() { return crypto.randomBytes(32).toString("hex"); }
function hashToken(token) { return crypto.createHash("sha256").update(token).digest("hex"); }

/* ---------------- Tiện ích Google OAuth ---------------- */
function baseUrl(req) {
  if (process.env.APP_URL) {
    return process.env.APP_URL.replace(/\/+$/, "");
  }

  const proto = String(
    req.headers["x-forwarded-proto"] || "http"
  ).split(",")[0].trim();

  const host = req.headers["host"] || ("localhost:" + PORT);

  return proto + "://" + host;
}
function httpsJson(url, opts) {
  opts = opts || {};
  return new Promise(function (resolve, reject) {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method: opts.method || "GET",
      headers: opts.headers || {}
    }, function (res) {
      let data = "";
      res.on("data", function (c) { data += c; });
      res.on("end", function () {
        let json = {};
        try { json = data ? JSON.parse(data) : {}; } catch (e) { return reject(new Error("Phản hồi không hợp lệ từ Google.")); }
        if (res.statusCode >= 400) return reject(new Error(json.error_description || json.error || ("Google HTTP " + res.statusCode)));
        resolve(json);
      });
    });
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

/* ---------------- Migrate (tạo bảng nếu chưa có) ---------------- */
async function migrate() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id uuid PRIMARY KEY,
      email text UNIQUE NOT NULL,
      password_hash text,
      google_id text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_data (
      user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      data jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  // Di trú cho database đã tồn tại từ trước khi có đăng nhập Google
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id text");
  await pool.query("ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS users_google_id_uniq ON users(google_id)");
}

/* ---------------- Tiện ích HTTP ---------------- */
function setSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
}
function rateLimitAuth(req, res) {
  const key = req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const bucket = authAttempts.get(key) || { count: 0, resetAt: now + AUTH_WINDOW_MS };
  if (now >= bucket.resetAt) { bucket.count = 0; bucket.resetAt = now + AUTH_WINDOW_MS; }
  bucket.count++;
  authAttempts.set(key, bucket);
  if (bucket.count > AUTH_MAX_ATTEMPTS) {
    res.setHeader("Retry-After", String(Math.ceil((bucket.resetAt - now) / 1000)));
    sendJson(res, 429, { error: "Quá nhiều lần thử. Vui lòng thử lại sau." });
    return false;
  }
  return true;
}
function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}
function readJson(req) {
  return new Promise(function (resolve, reject) {
    let raw = "";
    let size = 0;
    let tooLarge = false;
    req.on("data", function (chunk) {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        raw = "";
        reject(new Error("Payload quá lớn"));
        return;
      }
      raw += chunk;
    });
    req.on("end", function () {
      if (tooLarge) return;
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch (e) { reject(new Error("JSON không hợp lệ")); }
    });
    req.on("error", reject);
  });
}
function bearerToken(req) {
  const h = req.headers["authorization"] || "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1] : null;
}
async function userFromRequest(req) {
  const token = bearerToken(req);
  if (!token || !pool) return null;
  const { rows } = await pool.query(
    "SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()",
    [hashToken(token)]
  );
  return rows[0] || null;
}
async function issueSession(res, userId, email) {
  const token = newToken();
  const expires = new Date(Date.now() + TOKEN_TTL_DAYS * 24 * 3600 * 1000);
  await pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)",
    [hashToken(token), userId, expires.toISOString()]);
  return sendJson(res, 200, { token: token, userId: userId, email: email });
}

/* ---------------- Xử lý API ---------------- */
async function handleApi(req, res, urlPath) {
  const method = req.method;

  if (urlPath === "/api/health") {
    let dbOk = false;
    if (pool) { try { await pool.query("SELECT 1"); dbOk = true; } catch (e) { /* DB chưa sẵn sàng */ } }
    return sendJson(res, dbOk ? 200 : 503, { ok: dbOk, db: dbOk });
  }

  // Đăng nhập bằng Google (OAuth 2.0) — bước 1: chuyển hướng tới Google
  if (method === "GET" && urlPath === "/api/auth/google") {
    if (!GOOGLE_CLIENT_ID) return sendJson(res, 503, { error: "Chưa cấu hình GOOGLE_CLIENT_ID trên máy chủ." });
    const state = crypto.randomBytes(16).toString("hex");
    oauthStates.set(state, Date.now() + OAUTH_STATE_TTL_MS);
    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: baseUrl(req) + "/api/auth/google/callback",
      response_type: "code",
      scope: "openid email profile",
      state: state,
      prompt: "select_account"
    });
    res.writeHead(302, { Location: "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString() });
    res.end();
    return;
  }

  // Đăng nhập bằng Google — bước 2: Google gọi về callback với code
  if (method === "GET" && urlPath === "/api/auth/google/callback") {
    const q = new URL(req.url || "/", "http://localhost").searchParams;
    const error = q.get("error");
    const code = q.get("code");
    const state = q.get("state");

    if (error) {
      const msg = error === "access_denied" ? "Bạn đã huỷ đăng nhập Google." : ("Lỗi Google: " + error);
      res.writeHead(302, { Location: "/?oauth_error=" + encodeURIComponent(msg) });
      res.end();
      return;
    }
    const stateExp = oauthStates.get(state || "");
    oauthStates.delete(state || "");
    if (!code || !state || !stateExp || Date.now() > stateExp) {
      res.writeHead(302, { Location: "/?oauth_error=" + encodeURIComponent("Phiên đăng nhập không hợp lệ, vui lòng thử lại.") });
      res.end();
      return;
    }
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !pool) {
      res.writeHead(302, { Location: "/?oauth_error=" + encodeURIComponent("Chưa cấu hình Google OAuth trên máy chủ.") });
      res.end();
      return;
    }

    try {
      const tokenRes = await httpsJson("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code: code,
          client_id: GOOGLE_CLIENT_ID,
          client_secret: GOOGLE_CLIENT_SECRET,
          redirect_uri: baseUrl(req) + "/api/auth/google/callback",
          grant_type: "authorization_code"
        }).toString()
      });
      if (!tokenRes.access_token) throw new Error("Không nhận được access token từ Google.");
      const info = await httpsJson("https://www.googleapis.com/oauth2/v2/userinfo", {
        headers: { "Authorization": "Bearer " + tokenRes.access_token }
      });
      const googleId = String(info.sub || info.id || "").trim();
      const email = String(info.email || "").trim().toLowerCase();
      if (!googleId || !email) throw new Error("Không lấy được thông tin tài khoản Google.");

      let user = (await pool.query("SELECT * FROM users WHERE google_id = $1", [googleId])).rows[0];
      if (!user) {
        user = (await pool.query("SELECT * FROM users WHERE email = $1", [email])).rows[0];
        if (user && !user.google_id) {
          await pool.query("UPDATE users SET google_id = $1 WHERE id = $2", [googleId, user.id]);
        }
      }
      if (!user) {
        const id = crypto.randomUUID();
        await pool.query("INSERT INTO users (id, email, password_hash, google_id) VALUES ($1, $2, NULL, $3)",
          [id, email, googleId]);
        user = { id: id, email: email };
      }

      const token = newToken();
      const expires = new Date(Date.now() + TOKEN_TTL_DAYS * 24 * 3600 * 1000);
      await pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)",
        [hashToken(token), user.id, expires.toISOString()]);
      res.writeHead(302, { Location: "/?token=" + encodeURIComponent(token) });
      res.end();
    } catch (e) {
      console.error("Lỗi Google OAuth:", e.message);
      res.writeHead(302, { Location: "/?oauth_error=" + encodeURIComponent(e.message || "Đăng nhập Google thất bại.") });
      res.end();
    }
    return;
  }

  // Đăng ký / đăng nhập (không cần token)
  if (method === "POST" && (urlPath === "/api/signup" || urlPath === "/api/login")) {
    if (!rateLimitAuth(req, res)) return;
    const body = await readJson(req);
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (!email || !password) return sendJson(res, 400, { error: "Vui lòng nhập email và mật khẩu." });
    if (password.length < 6) return sendJson(res, 400, { error: "Mật khẩu tối thiểu 6 ký tự." });
    if (!pool) return sendJson(res, 503, { error: "Chưa cấu hình DATABASE_URL trên máy chủ." });
    try {
      if (urlPath === "/api/signup") {
        const id = crypto.randomUUID();
        await pool.query("INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)",
          [id, email, hashPassword(password)]);
        return await issueSession(res, id, email);
      } else {
        const { rows } = await pool.query("SELECT * FROM users WHERE email = $1", [email]);
        const user = rows[0];
        if (!user || !verifyPassword(password, user.password_hash))
          return sendJson(res, 401, { error: "Email hoặc mật khẩu không đúng." });
        return await issueSession(res, user.id, user.email);
      }
    } catch (e) {
      if (e.code === "23505") return sendJson(res, 409, { error: "Email này đã được đăng ký." });
      console.error("Lỗi auth:", e.message);
      return sendJson(res, 500, { error: "Lỗi máy chủ." });
    }
  }

  // Các route còn lại cần đăng nhập
  const user = await userFromRequest(req);
  if (!user) return sendJson(res, 401, { error: "Chưa đăng nhập hoặc phiên đã hết hạn." });

  if (method === "POST" && urlPath === "/api/logout") {
    const token = bearerToken(req);
    if (token) await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
    return sendJson(res, 200, { ok: true });
  }

  if (method === "GET" && urlPath === "/api/me") {
    return sendJson(res, 200, { userId: user.id, email: user.email });
  }

  if (method === "GET" && urlPath === "/api/data") {
    const { rows } = await pool.query("SELECT data FROM app_data WHERE user_id = $1", [user.id]);
    return sendJson(res, 200, { data: rows[0] ? rows[0].data : null });
  }

  if (method === "PUT" && urlPath === "/api/data") {
    const body = await readJson(req);
    if (!Array.isArray(body.data)) return sendJson(res, 400, { error: "Dữ liệu không hợp lệ." });
    await pool.query(
      "INSERT INTO app_data (user_id, data, updated_at) VALUES ($1, $2, now()) " +
      "ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()",
      [user.id, JSON.stringify(body.data)]
    );
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: "Không tìm thấy." });
}

/* ---------------- Phục vụ tĩnh ---------------- */
function serveStatic(req, res, urlPath) {
  if (urlPath === "/") urlPath = "/index.html";
  const filePath = path.normalize(path.join(ROOT, urlPath));
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }
  fs.readFile(filePath, function (err, data) {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("404 Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream" });
    res.end(data);
  });
}

const server = http.createServer(function (req, res) {
  setSecurityHeaders(res);
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
  try {
    const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
    if (urlPath === "/api" || urlPath.startsWith("/api/")) {
      handleApi(req, res, urlPath).catch(function (e) {
        console.error("Lỗi API:", e.message);
        if (!res.headersSent) sendJson(res, 500, { error: "Lỗi máy chủ." });
      });
      return;
    }
    serveStatic(req, res, urlPath);
  } catch (e) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad request");
  }
});


setInterval(function () {
  const now = Date.now();
  for (const [key, bucket] of authAttempts) if (now >= bucket.resetAt) authAttempts.delete(key);
  for (const [key, exp] of oauthStates) if (now >= exp) oauthStates.delete(key);
}, AUTH_WINDOW_MS).unref();

migrate().then(function () {
  console.log(pool
    ? "Database sẵn sàng (PostgreSQL)."
    : "Chưa đặt DATABASE_URL — API sẽ báo lỗi, chỉ phục vụ tĩnh.");
  if (pool) {
    pool.query("DELETE FROM sessions WHERE expires_at <= now()").catch(function (e) {
      console.error("Không dọn được phiên hết hạn:", e.message);
    });
  }
  server.listen(PORT, "0.0.0.0", function () {
    console.log("=== Máy chủ Tạo Câu Hỏi Và Ôn tập đang chạy ===");
    console.log("Listening on port " + PORT);
  });
}).catch(function (e) {
  console.error("Không khởi động được database:", e.message);
  process.exit(1);
});

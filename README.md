# Tạo Câu Hỏi Và Ôn Tập

Ứng dụng web ôn tập nhiều môn học: trắc nghiệm một đáp án, nhiều đáp án, đúng/sai, kéo thả; quản lý câu hỏi, import tài liệu, chấm điểm, làm lại câu sai và lưu lịch sử.

## Công nghệ

- Frontend: HTML, CSS, JavaScript thuần.
- Backend: Node.js HTTP server.
- Database: PostgreSQL (Render Postgres khi deploy).
- Dev server: Vite.
- APK: Android WebView build thủ công.

## Deploy lên Render (khuyến nghị)

1. Đẩy toàn bộ mã nguồn lên GitHub, giữ `render.yaml` ở thư mục gốc.
2. Trên Render chọn **New → Blueprint**, kết nối repository và chọn branch cần deploy.
3. Render đọc Blueprint và tạo Web Service cùng PostgreSQL. Kiểm tra chi phí database trước khi xác nhận.
4. Blueprint liên kết `DATABASE_URL` với connection string nội bộ của PostgreSQL; không cần tự chép mật khẩu vào mã nguồn.
5. Sau khi deploy, kiểm tra `https://<service>.onrender.com/api/health`. Kết quả mong đợi: HTTP 200 và `{"ok":true,"db":true}`.

`render.yaml` sử dụng Web Service Free (có thể ngủ khi không hoạt động) và PostgreSQL `basic-256mb` (gói trả phí, database không tự hết hạn sau 30 ngày như gói Free). Nếu đổi database sang Free, hãy lưu ý database Free Render hết hạn sau 30 ngày và không có backup.

## Chạy local

Yêu cầu Node.js 22.12.0+.

```bash
npm ci
```

Chạy backend (có thể đặt `DATABASE_URL` trỏ tới PostgreSQL local hoặc database của bạn):

```bash
npm start
```

Backend mặc định chạy ở `http://localhost:8080` và phục vụ cả frontend lẫn API.

Để phát triển giao diện với Vite, mở terminal thứ hai:

```bash
npm run dev
```

Vite chạy ở `http://localhost:5173` và proxy các request `/api` về backend `localhost:8080`.

## Database và tài khoản

- Schema `users`, `sessions`, `app_data` được tạo tự động khi backend khởi động và kết nối PostgreSQL thành công.
- Mỗi tài khoản có dữ liệu riêng trong PostgreSQL.
- Dữ liệu local chưa đăng nhập vẫn lưu trong trình duyệt.
- Không lưu dữ liệu người dùng vào filesystem của Render Web Service vì filesystem mặc định là tạm thời.
- Không commit `DATABASE_URL`, mật khẩu, token hoặc file `.env`.

## Đăng nhập bằng Google (OAuth 2.0)

Backend hỗ trợ đăng nhập bằng tài khoản Google. Cần tạo thông tin xác thực tại Google Cloud:

1. Vào https://console.cloud.google.com → tạo (hoặc chọn) một Project.
2. **APIs & Services → OAuth consent screen**: User Type `External`, điền tên app + email hỗ trợ, thêm scope `openid`, `email`, `profile`, rồi thêm **Test users** (email Google của bạn) để được phép đăng nhập khi app còn ở trạng thái Testing.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**, Application type **Web application**.
4. Thêm **Authorized redirect URIs** (thêm đủ cả 2 dòng):
   - `http://localhost:8080/api/auth/google/callback` (chạy local)
   - `https://<tên-service>.onrender.com/api/auth/google/callback` (production)
5. Lấy **Client ID** và **Client secret**, đặt vào biến môi trường khi chạy backend:

   ```bash
   GOOGLE_CLIENT_ID="..." GOOGLE_CLIENT_SECRET="..." npm start
   ```

   Trên PowerShell:

   ```powershell
   $env:GOOGLE_CLIENT_ID = "..."
   $env:GOOGLE_CLIENT_SECRET = "..."
   npm start
   ```

Trên Render, thêm 2 biến `GOOGLE_CLIENT_ID` và `GOOGLE_CLIENT_SECRET` vào **Web Service → Environment**.

Lưu ý: redirect URI được backend tự tính theo host của request nên không cần sửa code khi chuyển giữa local và production. Khi test đăng nhập Google ở local, hãy mở `http://localhost:8080` trực tiếp (không qua Vite :5173) để luồng chuyển hướng hoạt động cùng origin.

## Kiểm tra

```bash
npm test
node --check backend/server.js
```

## Build một file HTML

```bash
npm run build
```

Kết quả tạo tại `dist/app-single.html`. Đây là artifact build, không commit lên Git.

## Build APK Android

Yêu cầu JDK 17+, Android SDK có platform 34 và build-tools (aapt2, zipalign, d8, apksigner). Đặt `ANDROID_HOME` hoặc `ANDROID_SDK_ROOT`.

Trong Git Bash:

```bash
node tools/build-single.js
cp dist/app-single.html tools/apk-build/app/assets/index.html
bash tools/apk-build/build-apk.sh
```

File APK xuất ra `dist/OnThiCNXHKH.apk`.

## Thư mục chính

- `frontend/` — giao diện và câu hỏi mẫu.
- `backend/server.js` — API và static server.
- `render.yaml` — cấu hình Render Web Service + PostgreSQL.
- `tools/build-single.js` — gộp frontend thành HTML đơn.
- `tools/apk-build/` — mã nguồn wrapper Android.
2. Khởi động lại

Mở 3 terminal riêng (vì mỗi lệnh chạy nền giữ terminal):

# Terminal 1 — database
docker compose up -d db

# Terminal 2 — backend (cổng 8080)
DATABASE_URL="postgres://test_system_user:local_dev_password@localhost:5433/test_system" npm start

# Terminal 3 — Vite (cổng 5173)
npm run dev

Nếu dùng PowerShell cho lệnh backend, thay bằng:
$env:DATABASE_URL = "postgres://test_system_user:local_dev_password@localhost:5433/test_system"
npm start

3. Kiểm tra sau khi khởi động

curl http://localhost:8080/api/health   # mong đợi {"ok":true,"db":true}
curl http://localhost:5173/             # frontend dev

Lưu ý quan trọng

- docker compose down không xóa dữ liệu (giữ volume). Chỉ khi muốn xóa sạch DB mới dùng docker compose down -v.
- Cổng DB giờ là 5433 (vì 5432 bị Postgres native của Windows chiếm) — đừng quên khi đặt DATABASE_URL.

---

Hiện backend, Vite và database tôi đang chạy thử vẫn còn hoạt động. Bạn muốn tôi tắt chúng ngay bây giờ, hay để nguyên cho bạn test trên trình duyệt tại http://localhost:5173?
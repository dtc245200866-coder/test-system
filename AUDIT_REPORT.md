# Báo cáo rà soát kỹ thuật — test-system

## Phạm vi

Rà soát mã nguồn trong bản ZIP được cung cấp: frontend, backend, dữ liệu câu hỏi, cấu hình triển khai, build HTML đơn và quy trình build APK. Đã chạy kiểm tra cú pháp JavaScript bằng `node --check`; chưa chạy kiểm thử tích hợp với PostgreSQL/Render, trình duyệt thực tế hoặc thiết bị Android.

## Kết quả kiểm tra

- JavaScript syntax: `backend/server.js`, `frontend/js/app.js`, `frontend/js/questions.js`, `frontend/js/import.js`, `tools/build-single.js` đều hợp lệ sau chỉnh sửa.
- Ngân hàng mẫu: 5 môn, 57 câu; không phát hiện ID câu hỏi trùng. Có 40 câu mcq, 13 multi, 3 đúng/sai và 1 kéo thả.
- Các câu đúng/sai và kéo thả dùng `statements`/`pairs`, không dùng `options`/`answer` kiểu mcq; vì vậy kiểm tra đáp án cần theo schema từng loại, không thể đánh dấu chúng là lỗi chỉ vì thiếu `options`.
- Chưa có script/test suite tự động (`npm test`) trong dự án gốc.

## Vấn đề đã sửa trong bản dọn dẹp

1. **Rò dữ liệu giữa tài khoản trên cùng trình duyệt:** khi tài khoản mới chưa có dữ liệu cloud, frontend có thể đọc key localStorage cũ dùng chung và đẩy dữ liệu đó lên tài khoản mới. Đã giới hạn migrate key cũ dùng chung chỉ ở trạng thái chưa đăng nhập; dữ liệu của user đăng nhập đọc theo key riêng.
2. **CORS mở toàn bộ origin:** bỏ header `Access-Control-Allow-Origin: *`; ứng dụng dùng frontend và API cùng origin.
3. **Health check báo xanh dù DB không kết nối:** `/api/health` hiện trả HTTP 503 khi DB không sẵn sàng.
4. **Thiếu giới hạn thử auth:** thêm giới hạn theo IP 10 lần/15 phút và `Retry-After`.
5. **Hardening HTTP:** thêm security headers, chỉ cho phép GET/HEAD với static files, giới hạn body 5 MB và trả 413 khi payload quá lớn.
6. **TLS database:** bật xác minh chứng chỉ cho PostgreSQL từ xa; localhost không dùng SSL.
7. **Khởi động backend trước khi migration hoàn tất:** chuyển `server.listen` vào sau migration; nếu DB lỗi thì không khởi động service.
8. **Build APK hardcode đường dẫn máy Windows:** chuyển sang tìm project root tương đối và dùng Android SDK qua `ANDROID_HOME`/`ANDROID_SDK_ROOT`.

## Đã loại bỏ khỏi ZIP sạch

- `.git/` (lịch sử Git không cần thiết khi chia sẻ source; nên clone repo gốc nếu cần lịch sử).
- `node_modules/` (cài lại bằng `npm install`).
- `dist/` (HTML/APK build sẵn).
- `tools/apk-build/sdk/` và `tools/apk-build/build/` (SDK nhị phân, APK/DEX và debug keystore; dùng Android SDK cài trên máy).
- Bản website cũ trùng lặp trong `source/legacy/`, dữ liệu OCR trung gian, model OCR cục bộ.
- `supabase/schema.sql` cũ có `DROP TABLE ... CASCADE`, không còn phù hợp với backend PostgreSQL trực tiếp và có nguy cơ xóa dữ liệu nếu chạy nhầm.
- Render Blueprint là cấu hình triển khai duy nhất trong bản hiện tại.

## Cập nhật triển khai Render

- `render.yaml` tạo Node Web Service và Render PostgreSQL cùng region Singapore, liên kết `DATABASE_URL` bằng `fromDatabase`.
- Web Service dùng Free; PostgreSQL dùng `basic-256mb` trả phí để tránh giới hạn hết hạn 30 ngày của Free Postgres.
- Đã sửa handler HTTP gọi hàm CORS không tồn tại; ứng dụng cùng origin nên dùng security headers, không bật CORS wildcard.
- Đã bỏ các lệnh triển khai static-site không còn dùng; Render phục vụ frontend và API từ cùng Web Service.

## Khuyến nghị còn lại trước khi public

- Thêm test tự động cho auth, phân quyền, CRUD dữ liệu, từng dạng câu hỏi và import.
- Cân nhắc xác minh email, reset mật khẩu và chính sách mật khẩu mạnh.
- Đưa rate limit sang Redis/proxy nếu chạy nhiều instance; rate limit hiện tại chỉ ở bộ nhớ từng process.
- Thêm timeout/abort cho API frontend và thông báo rõ khi cloud save thất bại; hiện lỗi lưu cloud có thể bị bỏ qua.
- Kiểm tra UX xử lý xung đột khi cùng tài khoản sửa dữ liệu từ nhiều thiết bị (hiện cơ chế ghi toàn bộ JSON có thể ghi đè).
- Cân nhắc CSP phù hợp; import dùng thư viện CDN nên cần whitelist nguồn tin cậy.
- Rà soát tính chính xác học thuật của đáp án câu hỏi bằng giáo trình/giảng viên; kiểm tra kỹ thuật không xác nhận nội dung đúng về mặt học thuật.

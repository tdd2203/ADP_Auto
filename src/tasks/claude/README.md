# src/tasks/claude — làm mới cookie và đăng nhập lại

Mở từng profile theo lịch, vào trang để biết còn đăng nhập không; profile nào mất đăng nhập thì tự đăng nhập lại qua link xác minh trong email. Vùng này gồm `src/tasks/claude/` (`cookie-store.js`, `email-client.js`), `src/tasks/claude/login.js`, và script `scripts/tasks/claude/cookie-refresh.mjs`.

> *README này viết 2026-11-15 bằng cách đọc mã của vùng. Mốc đo (2026-11-15) dẫn lại từ chú thích trong mã — do phiên giữ vùng đo; phiên viết README không chạy lại. Phần đăng nhập thật trên claude.ai qua hộp thư API thì chính mã cũng ghi là chưa chạy đủ.*

## Chạy — `scripts/tasks/claude/cookie-refresh.mjs`

```bash
# Chặng 1: chỉ kiểm còn đăng nhập không
node scripts/tasks/claude/cookie-refresh.mjs --site claude.ai --all
node scripts/tasks/claude/cookie-refresh.mjs --site claude.ai --profile jXXXX [--profile jYYYY]
node scripts/tasks/claude/cookie-refresh.mjs --site claude.ai --group "Tên nhóm"

# Chặng 2: mất đăng nhập thì tự đăng nhập lại (cần EMAIL_API_KEY trong .env)
node scripts/tasks/claude/cookie-refresh.mjs --site claude.ai --profile jXXXX --login --email me@domain.org
```

Cờ: `--show` hiện cửa sổ (mặc định ẩn), `--dry` chỉ liệt kê profile. `--login` bắt buộc kèm `--email`. Mở profile với `proxy_detection = 1`, `last_opened_tabs = 0`: tab đầu giữ trang khởi động của AdsPower (`start.adspower.net`) để thấy proxy đang dùng; `proxy_detection = 0` làm tab đầu thành `about:blank` (đo 2026-12-01, profile thử, chạy ẩn).

Mỗi profile: mở → vào trang kiểm đăng nhập → (nếu mất và có `--login`) đăng nhập lại → **luôn** `closeAndConfirm`. Kết thúc in bảng đếm theo trạng thái: `ok`, `unknown`, `logged-out`, `logged-in`, `login-failed`, `logged-out-no-handler`, `error`. Thoát mã 1 nếu có profile cần chú ý.

> **claude.ai dùng hạn phiên tuyệt đối** (khoảng 1 tháng từ lúc đăng nhập); **vào trang không gia hạn** (đo 2026-11-15). Nên chặng 1 là để **xác nhận phiên còn sống**, không phải để kéo dài phiên. `sessionKey` chỉ đổi khi đăng nhập mới.

## Lưu toàn bộ cookie claude.ai — `cookie-store.js`

Mỗi lần kiểm/đăng nhập, đọc cookie hiện tại qua CDP và **xuất toàn bộ cookie claude.ai** (chủ dự án tự quyết cách dùng). Đổi-mới phát hiện qua **chữ ký cookie phiên** — gồm `sessionKey` *và* `sessionKeyV3` (claude.ai cấp thêm từ ~11/2026) — nên không bỏ sót lần đăng nhập mới dù claude.ai dựa vào cookie nào; cookie xoay vòng (`__cf_bm`, `sessionBinding`…) không làm ghi lại thừa. Vì hạn phiên tuyệt đối, cookie phiên chỉ đổi khi đăng nhập mới.

- Ảnh chụp: `data/cookies/<profile_id>.json` (git-ignored) — `profileId`, `savedAt`, `sessionKey`(+`Expires`), `sessionKeyV3`(+`Expires`), `sessionSignature`, `claudeCookieCount`, `cookieCount`, `cookies` (đủ mọi domain), và `email` nếu có.
- Xuất text một dòng mỗi tài khoản: `data/cookies/sessions.txt`, dạng `email------<JSON mảng toàn bộ cookie claude.ai>` (`SESSION_SEP = "------"`). `upsertSessionLine` chèn/thay dòng theo tiền tố email.
- `syncSessionCookies` trả `{ status, claudeCookieCount }` với `status`: `saved-new` · `updated` · `unchanged` · `no-session` (không thấy cookie claude.ai = coi như đã đăng xuất).

## Đăng nhập lại — `src/tasks/claude/login.js`

Chỉ claude.ai hiện có handler (`SITE_LOGINS`). Luồng `loginClaudeAi`:

1. Gõ email **kiểu người** (`Input.dispatchKeyEvent`, trễ 80–220ms mỗi phím), đọc lại ô để chắc đúng, thử tối đa 3 lần nếu mất focus — **không bao giờ gửi nhầm email**.
2. **Lấy mốc `since`** (`Date.now() − 5s`) ngay trước khi bấm "Continue with email" / "Tiếp tục bằng email" (trang có thể đổi ngôn ngữ), để chặng chờ email chỉ nhận thư đến **từ đây về sau** — kể cả khi captcha làm chậm vài phút.
3. **Captcha**: chỉ nhận captcha hCaptcha *thật sự hiện* (iframe `frame=challenge` nhìn thấy và trong khung nhìn), bỏ qua iframe ẩn của chế độ invisible. hCaptcha của claude.ai là enterprise, dịch vụ giải tự động từ chối → **người giải tay** trong cửa sổ AdsPower, chờ tối đa 180 giây.
4. Chờ email xác minh qua **long-poll `/messages/latest`** (`waitForMagicLink` → `mail.latestMessage`), lọc `sender_contains=anthropic` + `link_host=claude.ai` + `link_path=/magic-link` (chỉ `link_host` thôi sẽ dính thư quảng cáo `claude.ai/design`). Lấy link từ `message.links[0].url` (hoặc `login_url`). Nếu thư đã tới lúc đang giải captcha thì trả về ngay; lỗi mạng/5xx thì thử lại tới hết hạn chờ, không làm hỏng cả lượt.
5. Mở link trong **tab mới** của cùng profile (tránh hộp thoại "Leave site?" làm treo điều hướng cùng tab). Link chỉ mở trong trình duyệt AdsPower, **không** mở trên trang của máy chủ mail; **không in link ra log** (phần sau `#` là token dùng một lần).
6. Kiểm lại captcha ở tab mới, rồi xem có vào được trang đã đăng nhập không.

## Hộp thư tạm — `email-client.js`

Client mỏng cho API temp-mail `mail.magicskill.org` (Node 24, không dependency). Cấu hình `.env`: `EMAIL_API_KEY` (bắt buộc), `EMAIL_API_BASE` (tùy chọn). Hàm: `domains`, `listMailboxes`, `createMailbox`, `deleteMailbox`, `getMessages`, `getMessage`, `getOtp` (long-poll `wait`, lọc `sender_contains`), và `latestMessage` (thư mới nhất khớp bộ lọc `since`/`sender_contains`/`link_host`/`link_path`, long-poll `wait` 0–180s; trả `{ email, found, server_time, message }`). Mọi request đều có timeout (`AbortSignal.timeout`, mặc định 30s; `latestMessage` dùng `wait + 15s`) để một request treo không treo cả lượt đăng nhập. Key gửi qua header `Authorization: Bearer`.

## File

| File | Việc |
|---|---|
| `cookie-store.js` | đọc cookie qua CDP; lưu ảnh chụp đầy đủ (đổi-mới theo `sessionKey`/`sessionKeyV3`); `sessions.txt` (`email------<JSON cookie claude.ai>`) |
| `email-client.js` | client API hộp thư tạm (`mail.magicskill.org`) |
| `../session/login.js` | handler đăng nhập claude.ai: gõ email, chờ captcha tay, mở link xác minh |
| `../../../scripts/tasks/claude/cookie-refresh.mjs` | chạy theo lịch: kiểm/làm mới, đăng nhập lại khi mất phiên |

## Bí mật và an toàn

- `sessionKey`, cookie và `sessions.txt` nằm trong `data/cookies/` (đã git-ignore qua `data/`) — **không in ra chat** (luật 2). `EMAIL_API_KEY` chỉ trong `.env`.
- Link xác minh chỉ mở trong trình duyệt của profile, không mở trên trang máy chủ mail.
- `closeAndConfirm` luôn chạy ở cuối mỗi profile, kể cả khi lỗi.

## Đã thử / chưa thử (theo chú thích trong mã)

- **Đo 2026-11-15**: claude.ai dùng hạn phiên tuyệt đối, vào trang không gia hạn → nền tảng của cách lưu theo `sessionKey`.
- **Chưa chạy đủ**: đăng nhập lại **thật** trên claude.ai qua hộp thư API cần một profile thật đang mất đăng nhập (xem mục "Chưa thử" trong [../ui/README.md](../../ui/README.md)). Captcha hình của claude.ai phải có người trực giải tay — không tự động được.

# src/session — chuyển một profile sang profile mới (và lùi lại)

Lấy toàn bộ dữ liệu giữ đăng nhập của một profile ra **bundle**, rồi dựng một profile **mới** chạy như profile cũ; hoặc xóa profile (retire) và đem lại sau (restore). Vùng này gồm `src/session/` (trừ `login.js`) và CLI `src/cli/`.

> **Ranh giới vùng.** `src/session/login.js` thuộc vùng *Tự động đăng nhập khi cookie hết hạn* (xem [../refresh/README.md](../refresh/README.md)), không thuộc vùng này, dù nằm chung thư mục.
>
> *README này viết 2026-11-15 bằng cách đọc mã của vùng. Các mốc đo (2026-11-14, 2026-11-15) dẫn lại từ chú thích trong chính mã nguồn — do phiên giữ vùng đo; phiên viết README không chạy lại.*

## Ba lớp dữ liệu (theo CLAUDE.md)

Một bundle chứa tối đa ba lớp, dừng ở lớp đầu đủ giữ đăng nhập:

1. **Cookie** — `get-profile-cookies` để xuất, `create-browser` tham số `cookie` để nạp. AdsPower trả mọi cookie với `session:true` và hạn +365 ngày, nên `cookies.js` giữ `expires` làm hạn khi nạp, nếu không cookie đăng nhập biến thành cookie phiên và mất khi đóng.
2. **User-Agent + proxy** — đọc từ profile cũ, ghim UA vào `fingerprint_config.ua`, giữ proxy. `fingerprint_config` **API không đọc lại được** (chỉ `ua` đọc lại qua `get-profile-ua`), nên nhiễu canvas/WebGL/audio của profile mới là seed mới. Lớp này còn có thể kèm **đo fingerprint trong trình duyệt** (`export --measure`): chép được WebGL vendor/renderer, CPU, RAM; không chép được seed nhiễu và `platformVersion`.
3. **localStorage, IndexedDB, …** — API không có lệnh xuất. `retire` sao lưu **nguyên thư mục dữ liệu trình duyệt** (`cache.js`) rồi chép lại khi restore. Đây là lớp 3 trên thực tế.

## CLI `src/cli` — `node src/cli/index.js <lệnh>`

Cổng và key đọc từ `.env` (`ADS_PORT`, `ADS_API_KEY`). Mặc định mở ẩn (`ADS_HEADLESS`), `--show` để hiện cửa sổ. Kết quả **không bao giờ chứa giá trị cookie, mật khẩu proxy hay API key**.

| Lệnh | Việc | Cờ |
|---|---|---|
| `export <profile_id>` | Lưu cookie + UA + proxy (+ fingerprint nếu `--measure`) vào `data/bundles/`. Chỉ đọc, trừ lần `--measure` mở/đóng profile một lần | `--measure` `--show` `--out <file>` |
| `inspect <bundle.json>` | Tóm tắt một bundle, không lộ bí mật; kiểm luật 7 lại theo cài đặt nhân hiện tại | `--site <host>` |
| `import <bundle.json>` | Luôn dựng profile **mới** từ bundle | `--test` `--name N` `--group G` |
| `retire <profile_id> --yes` | Export + sao lưu thư mục dữ liệu, **rồi xóa** profile (vào thùng rác 30 ngày). Thiếu `--yes` thì từ chối | `--no-measure` `--no-cache` `--show` |
| `restore <bundle.json>` | Đem lại: thử **thùng rác trước** (cùng profile, fingerprint y hệt), hết hạn thì dựng lại từ bundle | `--recreate` `--test` `--name N` `--group G` `--no-cache` |
| `verify <profile_id> --site <host>` | Mở profile, kiểm còn đăng nhập không. Báo **tên** cookie và mã HTTP, không báo giá trị | `--show` `--headless` |

`--test` dùng proxy thử dùng chung (`ADS_TEST_PROXY_IDS`), không bao giờ lấy proxy của profile thật.

## retire → restore

- **retire** (`lifecycle.js`): ghi hết ra đĩa **trước khi** xóa; `deleted_at` đóng dấu sau khi xóa. Từ chối nếu luật 7 không dựng lại được (xem dưới), và không xóa khi profile đang mở. Đây là xóa profile **thật** — người gọi phải có xác nhận của chủ dự án (luật 1).
- **restore** (`lifecycle.js`): nếu profile còn trong thùng rác → `restore-recycle-bin` (giữ nguyên `profile_id`, fingerprint y hệt) rồi chép lại thư mục dữ liệu. Nếu đã hết 30 ngày (hoặc `--recreate`) → `importBundle` dựng profile mới; thiếu bản sao lưu cache thì localStorage/IndexedDB không về (đã bị `delete-browser` xóa).

## Luật 7 — bản Chrome khi dựng lại (`kernelCheck` trong `export.js`)

Profile dựng lại dùng **đúng bản của profile gốc**: UA = nhân = bản đã chạy profile đó (đọc `Last Version` trong thư mục cache). Không thay bằng bản khác, không "latest", không bốc theo tỉ lệ như profile mới. So theo **số major** (build trong UA và build của nhân vốn luôn khác nhau). Xung đột (UA khác `Last Version`, bản không có trong cài đặt nhân, hoặc chưa tải) là `problem` → `import`/`restore --recreate` từ chối bundle, `retire` không xóa. Đo 2026-11-14 (TEST): nhân 155 dựng lại cho profile từng chạy 157 làm **mất localStorage/IndexedDB**.

## Dựng lại được gì, không được gì

Giống: cookie, UA, proxy, và — khi có `--measure` — WebGL vendor/renderer, `hardwareConcurrency`, `deviceMemory`. Không chép được (seed/giá trị mới sau khi dựng lại, `fingerprint.js`): seed nhiễu canvas, ảnh WebGL, audio; danh sách giọng đọc; `userAgentData.platformVersion` (không có trường API, suy từ UA). Chỉ **khôi phục từ thùng rác** mới cho fingerprint y hệt. Kết quả đo đầu-cuối đầy đủ: mục *"Kết quả chạy đầu-cuối"* trong [../adspower/README.md](../adspower/README.md).

## File

| File | Việc |
|---|---|
| `index.js` | gom export của vùng |
| `export.js` | đọc cookie/UA/proxy thành bundle; `kernelCheck`, `allowedKernels`, `engineVersionOf` (luật 7) |
| `import.js` | dựng profile mới từ bundle; `checkStoredCookies` so cookie đã lưu với cookie gửi (chỉ khóa `domain\|path\|name`) |
| `lifecycle.js` | `retireProfile` (lưu hết rồi xóa) và `restoreProfile` (thùng rác trước, hết hạn thì dựng lại) |
| `recycle.js` | tra và lấy lại từ thùng rác (`get-recycle-bin-list`, `restore-recycle-bin`); 30 ngày |
| `cache.js` | sao lưu / chép lại thư mục dữ liệu trình duyệt; bỏ các thư mục cache Chrome tự dựng |
| `fingerprint.js` | đo fingerprint trong trình duyệt → `fingerprint_config`, kèm danh sách thứ không chép được |
| `cookies.js` | đổi định dạng cookie export ↔ import; tóm tắt theo domain (không giá trị) |
| `verify.js` | mở profile, đo còn đăng nhập không; claude.ai = `/api/organizations` ra 200 |
| `bundle.js` | định dạng bundle, đọc/ghi `data/bundles/` (mode 0o600) |

## Bí mật và an toàn

- Bundle chứa cookie đăng nhập và mật khẩu proxy → nằm trong `data/bundles/` (đã git-ignore), **không in ra**. `inspect`/`export` chỉ in tóm tắt, không có giá trị cookie.
- `checkStoredCookies`, `summarizeCookies`, `verify` chỉ báo **tên/khóa** cookie, không bao giờ báo giá trị.
- `retire` xóa profile thật → cần xác nhận của chủ dự án cho đúng profile đó (luật 1). CLI bắt `--yes`.

## Đã thử / chưa thử (theo chú thích trong mã)

- **Đã đo** (2026-11-14, profile TEST): thùng rác giữ nguyên `profile_id` + fingerprint 21/21, nhưng mất localStorage/IndexedDB khi delete+restore; chép lại thư mục cache thì cả hai về. Luồng đầu-cuối 300→182 cookie khớp nguyên vẹn (xem README adspower).
- **Chưa thử**: mọi thao tác trên **profile thật** (các số trên từ profile TEST); `platformVersion` và WebGL renderer của profile nguồn **không đọc được qua API**, chỉ biết khi mở profile nguồn đo trong trang — chưa làm.

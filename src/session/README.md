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
| `import <bundle.json>` | Luôn dựng profile **mới** từ bundle | `--test` `--name N` `--group G` `--no-languages` |
| `retire <profile_id> --yes` | Export (đo fingerprint, đọc số nhiễu) + sao lưu thư mục dữ liệu, đọc lại cả hai, **rồi xóa** profile (vào thùng rác 30 ngày). Thiếu `--yes` thì từ chối; `--no-measure` / `--no-cache` bị từ chối | `--show` |
| `restore <bundle.json>` | Đem lại: thử **thùng rác trước** (cùng profile, fingerprint y hệt), hết hạn thì dựng lại từ bundle | `--recreate` `--test` `--name N` `--group G` `--no-cache` `--no-languages` |
| `verify <profile_id> --site <host>` | Mở profile, kiểm còn đăng nhập không. Báo **tên** cookie và mã HTTP, không báo giá trị | `--show` `--headless` |
| `country <profile_id>` | Mở profile, đọc **nước exit của proxy** từ múi giờ; không ghi gì. `--apply` thì ghim `navigator.languages` sạch theo nước | `--apply` |

`--test` dùng proxy thử dùng chung (`ADS_TEST_PROXY_IDS`), không bao giờ lấy proxy của profile thật.
`--no-languages`: giữ nguyên `navigator.languages` mặc định của AdsPower (mặc định `import`/`restore --recreate` dọn fr-FR, xem dưới).

## retire → restore

- **retire** (`lifecycle.js`) là **cửa duy nhất** xóa profile thật (luật 1, chủ dự án duyệt 2026-11-15): chạy theo lệnh, không hỏi lại từng lần, nên nó chỉ xóa khi đường quay lại đã nằm trên đĩa và đã được kiểm. Thứ tự: export có đo fingerprint và đọc bốn số nhiễu → sao lưu thư mục dữ liệu → lưu bundle → `checkRetireBundle` đọc lại từ đĩa → xóa → đóng dấu `deleted_at` và `retire_check`. `checkRetireBundle` đòi:
  - bundle đọc lại được, đúng `profile_id`;
  - cookie trong bundle **đúng bằng** cookie AdsPower đang giữ (so khóa và giá trị, không in giá trị);
  - luật 7 không có `problem` và nhân đã tải; `Last Version` đã ghi;
  - có proxy; fingerprint đã đo; đủ bốn số nhiễu (`canvas_id`, `webgl_image_id`, `audio_id`, `client_rects_id`);
  - bản sao lưu cache đọc lại được, đủ số file và byte như bundle ghi, và **từng file** khớp nội dung với thư mục gốc (trừ các thư mục cache Chrome tự dựng); `Last Version` trong bản sao lưu bằng bản đã ghi.

  Bước nào trượt thì ném `RetireRefused` (`Retire of <id> stopped, nothing was deleted: ...`) và **không xóa**; người gọi dừng và báo, không tìm đường xóa khác. Profile đang mở thì không xóa (kiểm trước khi export, trước khi sao lưu và ngay trước khi xóa). Lệnh xóa gửi kèm `{ retire: { bundleFile } }` để lớp bọc biết lệnh xóa đến từ đây.
- **restore** (`lifecycle.js`): nếu profile còn trong thùng rác → `restore-recycle-bin` (giữ nguyên `profile_id`, fingerprint y hệt) rồi chép lại thư mục dữ liệu. Nếu đã hết 30 ngày (hoặc `--recreate`) → `importBundle` dựng profile mới (đặt chế độ audio theo gốc, ghi số nhiễu), mở mồi một lần, rồi chép thư mục dữ liệu trừ file trình khởi chạy (xem dưới). Thiếu bản sao lưu cache thì localStorage/IndexedDB không về (đã bị `delete-browser` xóa).

## navigator.languages sạch theo nước exit proxy (`proxy-country.js`, `timezones.js`)

Profile tạo-bằng-API trên proxy không khai nước bị AdsPower chèn **fr-FR** vào `navigator.languages`
(vd proxy VN: `vi-VN,vi,fr-FR,fr,en-US,en`) — fr-FR không khớp IP lẫn múi giờ, là tín hiệu bot (phiên API
đo 2026-12-01). Vùng API (`createProfile(params,{country})` → `writeLanguages` → `languagesForCountry`) đã
dọn được khi **biết nước**; phần còn thiếu là **dò nước exit của proxy không khai nước**, làm ở vùng này.

- **Tín hiệu: múi giờ, không phải dịch vụ IP-geo.** AdsPower đặt múi giờ của profile theo IP exit của proxy
  (`automatic_timezone:'1'`; phiên API đo proxy VN → `Intl ...timeZone = "Asia/Saigon"`). Dịch vụ IP-geo
  miễn phí (ipwho.is, ipapi.co) bị **giới hạn tốc độ nặng** trong đo của họ. Nên đọc **múi giờ trong profile
  đang mở** (qua proxy) rồi tra bảng **offline** `timezones.js` ra nước — không gọi mạng, không rate-limit,
  không gì rời máy. IP-geo chỉ là fallback **tắt mặc định** (bật bằng env `ADS_GEO_ENDPOINTS` /
  `ADS_IPINFO_TOKEN`); khi bật thì fetch **từ trong profile** (đi qua proxy), `credentials:'omit'`, không
  kèm dữ liệu người dùng. Riêng tư (luật [[no-host-info-proxy-mandatory]]): chỉ thấy IP proxy, không lộ máy thật.
- **Cache theo proxy** (`data/proxy-country-cache.json`, đã git-ignore): khóa là **hash không chứa mật khẩu**
  của proxy; có TTL 7 ngày (proxy xoay thì dò lại). Dò một lần cho mỗi proxy.
- **Nối vào flow:** `importBundle` (import / restore --recreate) sau khi tạo → mở ẩn một lần → dò nước →
  `writeLanguages` danh sách sạch. **Fail-safe**: lỗi dò/ghi chỉ ghi vào `languagePin` của kết quả, không ném
  (profile đã tạo, có thể là tài khoản thật). Nước không có trong `COUNTRY_LANGUAGES` (18 nước) → để nguyên
  mặc định, không đoán. `restore` đường **thùng rác** không đụng (giữ fingerprint y hệt); đường **dựng lại có
  cache** dọn **sau khi** chép cache xong, để không phá công thức mồi/chép của `cache.js`.
- `options.country` chỉ ghim ở `createProfile` cho profile **mới** (không nêu bản nhân); `importBundle` nêu bản
  nhân (luật 7) nên dùng `writeLanguages` trực tiếp sau khi tạo.

> **Trạng thái E2E (2026-12-01): ĐẠT đầu-cuối.** Unit-test 36/36. E2E đo trên **1 profile TEST- thật**
> (Chrome 155, ẩn, VN test proxy) — phiên API chạy chéo-worktree bằng CLI nhánh này + `.env` của họ
> (worktree này không có key/test proxy nên không tự chạy được). Profile TEST- đã xóa sau khi đo; không in
> key/cookie. `src/adspower` không bị đụng; chạy đúng `src/cli` nhánh `claude/proxy-country-lookup-b56ce6`.
>
> | Bước | `navigator.languages` | timezone |
> |---|---|---|
> | BEFORE (proxy không khai country) | `vi-VN,vi,`**`fr-FR,fr,`**`en-US,en` | Asia/Saigon |
> | `country <id> --apply` in ra | `{country:'VN', source:'timezone', applied:true, languages:['vi-VN','vi','en-US','en']}` | |
> | AFTER | `vi-VN,vi,en-US,en` (**hết fr-FR**) | Asia/Saigon |

## Luật 7 — bản Chrome khi dựng lại (`kernelCheck` trong `export.js`)

Profile dựng lại dùng **đúng bản của profile gốc**: UA = nhân = bản đã chạy profile đó (đọc `Last Version` trong thư mục cache). Không thay bằng bản khác, không "latest", không bốc theo tỉ lệ như profile mới. So theo **số major** (build trong UA và build của nhân vốn luôn khác nhau). Xung đột (UA khác `Last Version`, bản không có trong cài đặt nhân, hoặc chưa tải) là `problem` → `import`/`restore --recreate` từ chối bundle, `retire` không xóa. Đo 2026-11-14 (TEST): nhân 155 dựng lại cho profile từng chạy 157 làm **mất localStorage/IndexedDB**.

## Dựng lại được gì, không được gì

Giống: cookie, UA, proxy, và — khi có `--measure` — WebGL vendor/renderer, `hardwareConcurrency`, `deviceMemory`, cùng bốn số nhiễu (`bundle.noise`, đọc bằng `ads.readNoiseSeeds` khi đo, ghi bằng `ads.writeNoiseSeeds` ngay sau khi tạo). Không chép được: danh sách giọng đọc; `userAgentData.platformVersion` (không có trường API, suy từ UA). **Khôi phục từ thùng rác** cho fingerprint y hệt.

**Dựng lại giữ được cả số nhiễu lẫn thư mục dữ liệu** nhờ một lần "mở mồi" (`restoreProfile` → `restoreCacheIntoNew` trong `cache.js`):
1. tạo profile, ghi số nhiễu;
2. mở một lần (ẩn, không tab) khi chưa có thư mục dữ liệu, để AdsPower tự dựng thư mục của profile mới;
3. xóa những gì lần mở đó ghi, trừ file của trình khởi chạy AdsPower;
4. chép bản sao lưu vào, **trừ** file trình khởi chạy của gốc (`isLauncherFile`): `<hex32>`, `<hex32>_Other`, `<hex32>.ico`, `sf_*.txt`, `*_updated_time`, `lockfile`, `DevToolsActivePort`, `BrowserMessage`. Theo phiên API, đây là các file StaticConfig / DynamicConfig / WebGLFP / CookiesFile / CustomIcon mà AdsPower ghi mỗi lần mở.

Đo 2026-11-15 (TEST, Chrome 156, ẩn, proxy thử, nhiễu audio bật): bản dựng lại khớp gốc ở canvas, ảnh WebGL, audio, WebGL, CPU, RAM, màn hình và font; bốn số nhiễu khớp; localStorage ghi ở gốc còn nguyên; cookie đủ. Chỉ lệch `uaData` (platformVersion) và danh sách giọng đọc. Mới đo một lần, trên một bản nhân, ở chế độ ẩn.

Các cách đã thử trước khi ra cách trên (mỗi dòng là một profile thử dựng lại từ cùng một gói):

| Cách dựng lại | canvas | ảnh WebGL | audio* |
|---|---|---|---|
| ghi số nhiễu, **không** chép thư mục dữ liệu (đo 3 lần mở) | khớp | khớp | khớp |
| ghi số nhiễu, chép thư mục trước lần mở đầu (cách cũ) | **lệch** | **lệch** | khớp |
| ghi số nhiễu, chỉ tạo `Default/` rỗng hoặc chỉ chép `Last Version` | **lệch** | **lệch** | khớp |
| mở một lần, giữ file riêng của AdsPower (tên dạng hex, `sf_*`, `*_updated_time`), chép phần còn lại | khớp | khớp | **lệch** |

\* Profile gốc của các lần thử này **tắt nhiễu audio** (không có `audio_id`). Khi tắt, mọi profile có cùng một hash audio, nên "khớp" ở cột này không chứng minh gì. Dòng cuối "lệch" là vì profile dựng lại bị bật audio theo mặc định mới của `createProfile`; giờ `importBundle` đặt `audio: '0'` cho trường hợp này.

**Chế độ nhiễu audio** (phiên API và phiên nhiễu đo 2026-11-15): profile chỉ có `audio_id` khi được tạo với `audio: '1'`, không phụ thuộc bản nhân. `createProfile` giờ mặc định `audio: '1'`. Vì vậy `importBundle` đặt `audio` theo gốc (`audioModeForSeeds`): gốc có `audio_id` thì `'1'` rồi ghi số; gốc không có thì `'0'`, nếu không bản dựng lại sẽ có nhiễu audio mà gốc không có. Chỉ audio được suy như vậy; với canvas / ảnh WebGL / ClientRects, "số null = tắt chế độ" chưa đo. `compare` ghi audio vào `weak` khi gốc tắt audio. Hash ClientRects giống nhau ở mọi profile, nên `client_rects_id` vẫn chưa chứng minh có tác dụng. Kết quả đo đầu-cuối đầy đủ: mục *"Kết quả chạy đầu-cuối"* trong [../adspower/README.md](../adspower/README.md).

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
| `proxy-country.js` | dò nước exit proxy (múi giờ trong profile đang mở → nước; IP-geo là fallback tắt mặc định), cache theo proxy, và `cleanLanguagesForProfile` ghim `navigator.languages` sạch |
| `timezones.js` | bảng offline IANA múi giờ → nước ISO-2 (đủ 18 nước có danh sách ngôn ngữ, cùng nhiều nước proxy phổ biến) |
| `bundle.js` | định dạng bundle, đọc/ghi `data/bundles/` (mode 0o600) |

## Bí mật và an toàn

- Bundle chứa cookie đăng nhập và mật khẩu proxy → nằm trong `data/bundles/` (đã git-ignore), **không in ra**. `inspect`/`export` chỉ in tóm tắt, không có giá trị cookie.
- `checkStoredCookies`, `summarizeCookies`, `verify` chỉ báo **tên/khóa** cookie, không bao giờ báo giá trị.
- `retire` là cửa duy nhất xóa profile thật (luật 1); nó tự kiểm gói và bản sao lưu trước khi xóa. CLI vẫn bắt `--yes`. Khi thử code: chỉ dùng profile `TEST-`.

## Đã thử / chưa thử (theo chú thích trong mã)

- **Đã đo** (2026-11-14, profile TEST): thùng rác giữ nguyên `profile_id` + fingerprint 21/21, nhưng mất localStorage/IndexedDB khi delete+restore; chép lại thư mục cache thì cả hai về. Luồng đầu-cuối 300→182 cookie khớp nguyên vẹn (xem README adspower).
- **Chưa thử**: mọi thao tác trên **profile thật** (các số trên từ profile TEST); `platformVersion` và WebGL renderer của profile nguồn **không đọc được qua API**, chỉ biết khi mở profile nguồn đo trong trang — chưa làm.

# src/browser/session — chuyển một profile sang profile mới (và lùi lại)

Lấy toàn bộ dữ liệu giữ đăng nhập của một profile ra **bundle**, rồi dựng một profile **mới** chạy như profile cũ; hoặc xóa profile (retire) và đem lại sau (restore). Vùng này gồm `src/browser/session/` và CLI `src/cli/`.

> **Ranh giới vùng.** `src/tasks/claude/login.js` thuộc vùng *Tự động đăng nhập khi cookie hết hạn* (xem [../../tasks/claude/README.md](../../tasks/claude/README.md)), không thuộc vùng này.
>
> *README này viết 2026-11-15 bằng cách đọc mã của vùng. Các mốc đo (2026-11-14, 2026-11-15) dẫn lại từ chú thích trong chính mã nguồn — do phiên giữ vùng đo; phiên viết README không chạy lại.*

## Ba lớp dữ liệu (theo CLAUDE.md)

Một bundle chứa tối đa ba lớp, dừng ở lớp đầu đủ giữ đăng nhập:

1. **Cookie** — `get-profile-cookies` để xuất, `create-browser` tham số `cookie` để nạp. AdsPower trả mọi cookie với `session:true` và hạn +365 ngày, nên `cookies.js` giữ `expires` làm hạn khi nạp, nếu không cookie đăng nhập biến thành cookie phiên và mất khi đóng.
2. **User-Agent + proxy** — đọc từ profile cũ, ghim UA vào `fingerprint_config.ua`, giữ proxy. `fingerprint_config` **API không đọc lại được** (chỉ `ua` đọc lại qua `get-profile-ua`), nên nhiễu canvas/WebGL/audio của profile mới là seed mới. Lớp này còn có thể kèm **đo fingerprint trong trình duyệt** (`export --measure`): chép được WebGL vendor/renderer, CPU, RAM, bốn số nhiễu, và `client_hints` (uaData: platformVersion, architecture…) — `client_hints` chỉ ghi được khi wrapper có `ads.writeClientHints`. Không chép được danh sách giọng đọc.
3. **localStorage, IndexedDB, …** — API không có lệnh xuất. `retire` sao lưu **nguyên thư mục dữ liệu trình duyệt** (`cache.js`) rồi chép lại khi restore. Đây là lớp 3 trên thực tế.

## CLI `src/cli` — `node src/cli/index.js <lệnh>`

Cổng và key đọc từ `.env` (`ADS_PORT`, `ADS_API_KEY`). Mặc định mở ẩn (`ADS_HEADLESS`), `--show` để hiện cửa sổ. Kết quả **không bao giờ chứa giá trị cookie, mật khẩu proxy hay API key**.

| Lệnh | Việc | Cờ |
|---|---|---|
| `export <profile_id>` | Lưu cookie + UA + proxy (+ fingerprint nếu `--measure`) vào `data/bundles/`. Chỉ đọc, trừ lần `--measure` mở/đóng profile một lần | `--measure` `--show` `--out <file>` |
| `inspect <bundle.json>` | Tóm tắt một bundle, không lộ bí mật; kiểm luật 7 lại theo cài đặt nhân hiện tại | `--site <host>` |
| `import <bundle.json>` | Luôn dựng profile **mới** từ bundle. **macOS: chỉ nhận bundle đã đo** (`export --measure` hoặc `retire`); bundle chưa đo bị từ chối (`UNMEASURED_BUNDLE`) trước khi tạo gì, kể cả khi `restore` phải dựng lại | `--test` `--name N` `--group G` |
| `retire <profile_id> --yes` | Export (đo fingerprint, đọc số nhiễu) + sao lưu thư mục dữ liệu, đọc lại cả hai, **rồi xóa** profile (vào thùng rác 30 ngày). Thiếu `--yes` thì từ chối; `--no-measure` / `--no-cache` bị từ chối | `--show` |
| `restore <bundle.json>` | Đem lại: thử **thùng rác trước** (cùng profile, fingerprint y hệt), hết hạn thì dựng lại từ bundle | `--recreate` `--test` `--name N` `--group G` `--no-cache` |
| `verify <profile_id> --site <host>` | Mở profile, kiểm còn đăng nhập không. Báo **tên** cookie và mã HTTP, không báo giá trị | `--show` `--headless` |

`--test` dùng proxy thử dùng chung (`ADS_TEST_PROXY_IDS`), không bao giờ lấy proxy của profile thật.

## retire → restore

- **retire** (`lifecycle.js`) là **cửa duy nhất** xóa profile thật (luật 1, chủ dự án duyệt 2026-11-15): chạy theo lệnh, không hỏi lại từng lần, nên nó chỉ xóa khi đường quay lại đã nằm trên đĩa và đã được kiểm. Thứ tự: export có đo fingerprint và đọc bốn số nhiễu → sao lưu thư mục dữ liệu → lưu bundle → `checkRetireBundle` đọc lại từ đĩa → xóa → đóng dấu `deleted_at` và `retire_check`. `checkRetireBundle` đòi:
  - bundle đọc lại được, đúng `profile_id`;
  - cookie trong bundle **đúng bằng** cookie AdsPower đang giữ (so khóa và giá trị, không in giá trị);
  - luật 7 không có `problem` và nhân đã tải; `Last Version` đã ghi;
  - có proxy; fingerprint đã đo; đủ bốn số nhiễu (`canvas_id`, `webgl_image_id`, `audio_id`, `client_rects_id`);
  - bản sao lưu cache đọc lại được, đủ số file và byte như bundle ghi, và **từng file** khớp nội dung với thư mục gốc (trừ các thư mục cache Chrome tự dựng); `Last Version` trong bản sao lưu bằng bản đã ghi.

  Bước nào trượt thì ném `RetireRefused` (`Retire of <id> stopped, nothing was deleted: ...`) và **không xóa**; người gọi dừng và báo, không tìm đường xóa khác. Profile đang mở thì không xóa (kiểm trước khi export, trước khi sao lưu và ngay trước khi xóa). Lệnh xóa gửi kèm `{ retire: { bundleFile } }` để lớp bọc biết lệnh xóa đến từ đây.
- **restore** (`lifecycle.js`): nếu profile còn trong thùng rác → `restore-recycle-bin` (giữ nguyên `profile_id`, fingerprint y hệt) rồi chép lại thư mục dữ liệu. Nếu đã hết 30 ngày (hoặc `--recreate`) → `importBundle` dựng profile mới (đặt chế độ audio theo gốc, ghi số nhiễu), mở mồi một lần, rồi chép thư mục dữ liệu trừ file trình khởi chạy (xem dưới). Thiếu bản sao lưu cache thì localStorage/IndexedDB không về (đã bị `delete-browser` xóa).

## Luật 7 — bản Chrome khi dựng lại (`kernelCheck` trong `export.js`)

Profile dựng lại dùng **đúng bản của profile gốc**: UA = nhân = bản đã chạy profile đó (đọc `Last Version` trong thư mục cache). Không thay bằng bản khác, không "latest", không bốc theo tỉ lệ như profile mới. So theo **số major** (build trong UA và build của nhân vốn luôn khác nhau). Xung đột (UA khác `Last Version`, bản không có trong cài đặt nhân, hoặc chưa tải) là `problem` → `import`/`restore --recreate` từ chối bundle, `retire` không xóa. Đo 2026-11-14 (TEST): nhân 155 dựng lại cho profile từng chạy 157 làm **mất localStorage/IndexedDB**.

## Dựng lại được gì, không được gì

Giống: cookie, UA, proxy, và — khi có `--measure` — WebGL vendor/renderer, `hardwareConcurrency`, `deviceMemory`, cùng bốn số nhiễu (`bundle.noise`, đọc bằng `ads.readNoiseSeeds` khi đo, ghi bằng `ads.writeNoiseSeeds` ngay sau khi tạo). Không chép được: danh sách giọng đọc (AdsPower cấp ngẫu nhiên cho từng profile; phiên noise đo: không ghi được qua update — 5 dạng — lẫn create). **Khôi phục từ thùng rác** cho fingerprint y hệt.

**Cài đặt khởi chạy (`settings.js`, từ 2026-12-02).** `export --measure` và `retire` đọc thêm từ tham số khởi chạy của profile đang mở (`ads.readBrowserProcess(id, { settings: true })`): `screen_resolution`, hai `launch_args` màn hình, ngôn ngữ, `webrtc`, `speech_switch`, `media_devices`, MAC, tên máy; lưu ở `bundle.settings`, ghi lại khi dựng. Không đọc được thì export vẫn lưu (ghi vào `gaps`), còn `retire` từ chối. `export` không kèm `--measure` thì không có phần này.
- Không bao giờ ghi "theo máy thật" (MAC, tên máy, thiết bị media, màn hình, webrtc `local`): để mặc định AdsPower và nêu trong `gaps`. Nhiễu không thuộc nhóm này: nó theo số nhiễu của gốc, kể cả tắt (từ 2026-12-07, vì profile mới trên macOS được tạo không nhiễu canvas / ảnh WebGL / ClientRects, chủ dự án 2026-12-06). Ngoại lệ: `speech_switch '0'` (giá trị chủ dự án chốt cho profile mới) vẫn được ghi khi dữ liệu khởi chạy đọc được MAC hoặc tên máy.
- Nhiễu của bản dựng lại phải đúng như gốc, từng mục, trên mọi hệ điều hành (`gate.js` `sameNoise`, từ 2026-12-07): gốc có số thì cùng số, gốc không có thì không được có; số gói không ghi thì luật này không so (các kiểm nhiễu sẵn có của cổng vẫn áp). Giá trị số không in ra.
- Cổng profile dựng lại trên Mac (vòng 6, 2026-12-03; luật ở `src/platform/gate-rules.js`, `rebuiltChecks`): `osVersion` đòi đúng `platformVersion` mà gói đo ở profile gốc (gói không ghi mục này: giữ cận dưới của chip). Màn hình so với `screen` gốc đã báo (khi đo ẩn và màn không phải bốc lại). Gốc ghim `screen_resolution` không có `--screen-info`: không đòi thanh menu, màn của preset hay P3; `launchArgs` đòi tiến trình không có `--screen-info` và đủ các cờ màn hình gốc đã lưu. Hệ số tỉ lệ trên tiến trình phải đúng bằng gốc đã lưu (kể cả không có). Gốc đo ở cửa sổ hiện hoặc không ghi `screen`: so cỡ ghim và `dpr` (hệ số đã lưu, không có thì 1), không so vùng khả dụng và độ sâu màu. Vòng 7 (2026-12-03): hệ số tỉ lệ s khác 1 trên gốc ghim thì trang báo `screen` = cỡ ghim / s và CSS != JS (đo s = 1.5 và 2) — cổng đòi đúng như vậy. Cửa sổ (`outer`/`inner`) phải bằng đúng 4 số gốc đã đo (không so được thì `outer` = `--window-size` đã lưu, không có thì cỡ ghim); gốc ghim lưu `--window-size` riêng không kèm hệ số được dựng lại đúng cỡ đó. Gốc `--screen-info`: vị trí cửa sổ, color profile đã lưu và hệ số tỉ lệ trên tiến trình phải đúng. Không đọc được cờ màn hình nào trên tiến trình: `launchArgs` trượt, báo "unreadable".
- Không chép được: nhãn thiết bị media, địa chỉ WebRTC nội bộ, `launch_args` khác các cờ màn hình (`--force-device-scale-factor`, `--window-size`; trên Mac `--screen-info`, `--window-size`, `--window-position`, `--force-color-profile`), ngôn ngữ giao diện riêng, giọng đọc khi `speech_switch` là `'1'`.
- Danh sách đúng bằng `vi-VN,vi,fr-FR,fr,en-US,en` (mẫu AdsPower tự chèn) được ghi thành `vi-VN,vi,en-US,en` (chủ dự án 2026-12-02); danh sách khác giữ nguyên. `compare` đòi danh sách đã bỏ `fr-FR` (nên profile dựng lại trước thay đổi này, còn `fr-FR`, sẽ bị báo lệch); khôi phục từ thùng rác thì đòi đúng danh sách gốc; phiếu đối chiếu trên dashboard vẫn báo lệch dòng Ngôn ngữ.
- Gói cũ (không có `settings`): có đo thì lấy lại đủ 12 mức số nhân và danh sách ngôn ngữ đã đo; phần còn lại mất, `restore` liệt kê.
- Nghiệm thu 2026-12-02 (TEST, Chrome 155, ẩn, `retire` → dựng lại, mỗi ca một lần): mặc định mới và ca 10 nhân 52/54, 0 lệch (trước 49 và 48); 12 nhân + media / MAC / tên máy tự đặt 52 (trước 48); 24 nhân + webrtc tắt 51 (trước 48); 20 nhân + tắt nhiễu canvas 50, 1 lệch là ảnh WebGL (trước 46, 4 lệch). Profile kiểu cũ nhân 155 và 156: 51, 0 lệch. Chưa đo: cửa sổ hiện, 157, profile thật, macOS.

**uaData / client hints.** UA ghim thì AdsPower suy `platformVersion` từ chuỗi UA (Windows ra 10.0.0 dù gốc là 15.0.0). Phiên noise đo 2026-11-15 (TEST, Chrome 156, ẩn, một cặp): ghi `fingerprint_config.client_hints` lấy từ uaData đã đo của gốc, sau khi tạo, thì toàn bộ uaData của profile mới bằng gốc. Code ở đây:
- `export --measure` lưu `bundle.fingerprint.client_hints` = { platform, platform_version, architecture, model, mobile, wow64, bitness } (`clientHintsFromMeasurement`; boolean thành '1'/'0'). Trường probe không trả thì bỏ và ghi vào `fingerprint.gaps` — hiện là `wow64`, vì probe chưa xin nó (đã nhờ phiên API thêm).
- `importBundle` ghi chúng ngay sau khi tạo, trước lần mở đầu, bằng `ads.writeClientHints`. Wrapper chưa có hàm đó thì vẫn dựng lại, kết quả có `clientHints: {written:false}` và `fingerprintGaps` ghi rõ; CLI cảnh báo.
- `compare`: khi đã ghi client hints, `uaData` vào nhóm phải khớp (lệch là `unexpected`). So theo từng khóa, chỉ trên các khóa số đo gốc có: gói đo trước khi probe xin `wow64` không bị báo lệch vì bản dựng lại có thêm `wow64` (các khóa đó nằm trong `notMeasuredAtExport`).
- Ghi bằng `ads.writeClientHints` (phiên API): API bắt buộc platform, platform_version, architecture, model, mobile; ghi là thay cả bộ (khóa không gửi về mặc định: wow64 0, bitness 64). Ánh xạ uaData → client_hints dùng `clientHintsFromUaData` của wrapper.
- Đã chạy thật một lần (phiên noise, 2026-11-15, profile thật #16 theo yêu cầu chủ dự án, nhân 157, ẩn, `export --measure` → `import --test`): gói có 6 trường (đủ, trừ `wow64`), `mobile` có sẵn trong uaData; import báo `clientHints.written: false` vì wrapper chưa có `writeClientHints`. Kiểm offline 20/20 (gồm kiểm hints qua `clientHintsForWrite` thật).
- Giọng đọc: profile UA Windows được 3 giọng Microsoft ngẫu nhiên, không ghi được; profile UA macOS #16 thì danh sách giọng **khớp** (67 giọng, một profile). `compare` không coi giọng đọc là phải khớp, nhưng khớp thì vẫn hiện là khớp.

**Dựng lại giữ được cả số nhiễu lẫn thư mục dữ liệu** nhờ một lần "mở mồi" (`restoreProfile` → `restoreCacheIntoNew` trong `cache.js`):
1. tạo profile, ghi số nhiễu;
2. mở một lần (ẩn, không tab) khi chưa có thư mục dữ liệu, để AdsPower tự dựng thư mục của profile mới;
3. xóa những gì lần mở đó ghi, trừ file của trình khởi chạy AdsPower;
4. chép bản sao lưu vào, **trừ** file trình khởi chạy của gốc (`isLauncherFile`): `<hex32>`, `<hex32>_Other`, `<hex32>.ico`, `sf_*.txt`, `*_updated_time`, `lockfile`, `DevToolsActivePort`, `BrowserMessage`. Theo phiên API, đây là các file StaticConfig / DynamicConfig / WebGLFP / CookiesFile / CustomIcon mà AdsPower ghi mỗi lần mở.

Đo 2026-11-15 (TEST, Chrome 156, ẩn, proxy thử, nhiễu audio bật): bản dựng lại khớp gốc ở canvas, ảnh WebGL, audio, WebGL, CPU, RAM, màn hình và font; bốn số nhiễu khớp; localStorage ghi ở gốc còn nguyên; cookie đủ. Chỉ lệch `uaData` (platformVersion) và danh sách giọng đọc. (Lần đo này chưa ghi client hints.)

**Nghiệm thu 2026-11-15** (theo phiên điều phối; TEST, proxy thử, mỗi nhân một lần): gốc có nhiễu audio bật, một cookie, localStorage và IndexedDB trên example.com → `retire` → `restoreProfile --recreate --test` (số nhiễu + client hints + mở mồi + thư mục dữ liệu) → `fidelityReport` của src/ui → mở bản dựng lại đọc localStorage / IndexedDB trong trang và so bốn số nhiễu.

| Lần | Mục tính | Khớp | Lệch | Đã biết | localStorage / IndexedDB trong trang | Bốn số nhiễu |
|---|---|---|---|---|---|---|
| Chrome 155, hiện cửa sổ | 54 | 51 | 0 | 3 | còn / còn | bằng gốc |
| Chrome 156, ẩn | 54 | 51 | 0 | 3 | còn / còn | bằng gốc |
| Chrome 157, ẩn | 54 | 51 | 0 | 3 | còn / còn | bằng gốc |

Ba mục "đã biết" giống nhau ở cả ba lần: profile ID và ghi chú (dựng lại là profile mới, ghi nguồn vào ghi chú), giọng đọc (UA Windows: 3 giọng Microsoft ngẫu nhiên). Khớp cả `uaData.platformVersion` (15.0.0 = 15.0.0), canvas, ảnh WebGL, audio, font, màn hình, cửa sổ, 10 khóa uaData, 5 mục cookie, 5 mục thư mục dữ liệu. Không tính: hạn cookie (AdsPower trả bây giờ + 365 ngày), clientRects (giống nhau trên mọi profile). Chưa đo: profile thật, máy / GPU khác, 156 và 157 hiện cửa sổ.

Các cách đã thử trước khi ra cách trên (mỗi dòng là một profile thử dựng lại từ cùng một gói):

| Cách dựng lại | canvas | ảnh WebGL | audio* |
|---|---|---|---|
| ghi số nhiễu, **không** chép thư mục dữ liệu (đo 3 lần mở) | khớp | khớp | khớp |
| ghi số nhiễu, chép thư mục trước lần mở đầu (cách cũ) | **lệch** | **lệch** | khớp |
| ghi số nhiễu, chỉ tạo `Default/` rỗng hoặc chỉ chép `Last Version` | **lệch** | **lệch** | khớp |
| mở một lần, giữ file riêng của AdsPower (tên dạng hex, `sf_*`, `*_updated_time`), chép phần còn lại | khớp | khớp | **lệch** |

\* Profile gốc của các lần thử này **tắt nhiễu audio** (không có `audio_id`). Khi tắt, mọi profile có cùng một hash audio, nên "khớp" ở cột này không chứng minh gì. Dòng cuối "lệch" là vì profile dựng lại bị bật audio theo mặc định mới của `createProfile`; giờ `importBundle` đặt `audio: '0'` cho trường hợp này.

**Chế độ nhiễu audio** (phiên API và phiên nhiễu đo 2026-11-15): profile chỉ có `audio_id` khi được tạo với `audio: '1'`, không phụ thuộc bản nhân. `createProfile` giờ mặc định `audio: '1'`. Vì vậy `importBundle` đặt `audio` theo gốc (`audioModeForSeeds`): gốc có `audio_id` thì `'1'` rồi ghi số; gốc không có thì `'0'`, nếu không bản dựng lại sẽ có nhiễu audio mà gốc không có. Canvas / ảnh WebGL / ClientRects theo cùng cách (`noiseModesForSeeds`): số null (đã đo 2026-12-02, 155: nghĩa là chạy không có nhiễu đó) thì dựng lại với `'0'`, có số thì `'1'` rồi ghi số. Trước 2026-12-07 ba mục này để mặc định AdsPower (bật), nên bản dựng lại của gốc tắt nhiễu ra canvas và ảnh WebGL khác (đo trên 155 và 158). Gốc tắt nhiễu thì cả gốc lẫn bản dựng lại cho thấy canvas / WebGL của chính máy đang chạy. `compare` ghi audio, canvas, ảnh WebGL vào `weak` khi gốc tắt nhiễu của đúng trường đó (số nhiễu không dùng được thì không ghi trường nào). Hash ClientRects giống nhau ở mọi profile, nên `client_rects_id` vẫn chưa chứng minh có tác dụng. Kết quả đo đầu-cuối đầy đủ: mục *"Kết quả chạy đầu-cuối"* trong [../adspower/README.md](../adspower/README.md).

## File

| File | Việc |
|---|---|
| `index.js` | gom export của vùng |
| `export.js` | đọc cookie/UA/proxy thành bundle; `kernelCheck`, `allowedKernels`, `engineVersionOf` (luật 7) |
| `import.js` | dựng profile mới từ bundle; `checkStoredCookies` so cookie đã lưu với cookie gửi (chỉ khóa `domain\|path\|name`) |
| `lifecycle.js` | `retireProfile` (lưu hết rồi xóa) và `restoreProfile` (thùng rác trước, hết hạn thì dựng lại) |
| `recycle.js` | tra và lấy lại từ thùng rác (`get-recycle-bin-list`, `restore-recycle-bin`); 30 ngày |
| `cache.js` | sao lưu / chép lại thư mục dữ liệu trình duyệt; bỏ các thư mục cache Chrome tự dựng |
| `settings.js` | tham số khởi chạy → cài đặt cần dựng lại (hàm thuần) |
| `fingerprint.js` | đo fingerprint trong trình duyệt → `fingerprint_config`, kèm danh sách thứ không chép được |
| `cookies.js` | đổi định dạng cookie export ↔ import; tóm tắt theo domain (không giá trị) |
| `verify.js` | mở profile, đo còn đăng nhập không; claude.ai = `/api/organizations` ra 200 |
| `bundle.js` | định dạng bundle, đọc/ghi `data/bundles/` (mode 0o600) |

## Bí mật và an toàn

- Bundle chứa cookie đăng nhập và mật khẩu proxy → nằm trong `data/bundles/` (đã git-ignore), **không in ra**. `inspect`/`export` chỉ in tóm tắt, không có giá trị cookie.
- `checkStoredCookies`, `summarizeCookies`, `verify` chỉ báo **tên/khóa** cookie, không bao giờ báo giá trị.
- `retire` là cửa duy nhất xóa profile thật (luật 1); nó tự kiểm gói và bản sao lưu trước khi xóa. CLI vẫn bắt `--yes`. Khi thử code: chỉ dùng profile `TEST-`.

## Đã thử / chưa thử (theo chú thích trong mã)

- **Đã đo** (2026-11-14, profile TEST): thùng rác giữ nguyên `profile_id` + fingerprint 21/21, nhưng mất localStorage/IndexedDB khi delete+restore; chép lại thư mục cache thì cả hai về. Luồng đầu-cuối 300→182 cookie khớp nguyên vẹn (xem README adspower).
- **Chưa thử**: mọi thao tác trên **profile thật** (các số trên từ profile TEST); `platformVersion` và WebGL renderer của profile nguồn **không đọc được qua API**, chỉ biết khi mở profile nguồn đo trong trang — chưa làm.

# src/adspower — lớp bọc CLI `ads`

Lớp bọc mỏng quanh CLI `ads` (npm `adspower-browser` 2.1.5, cài toàn máy) để code khác trong dự án gọi AdsPower Local API mà không tự viết HTTP client. Viết cho Node 24, ESM, không cần dependency.

## Cài đặt

1. AdsPower đang chạy và đã bật Local API (AdsPower → Automation → API).
2. Chép `.env.example` thành `.env` rồi điền:
   - `ADS_PORT`: cổng hiển thị trên màn hình API của AdsPower. Cổng có thể đổi. Ngày 2026-11-14 nó từng là 50326, sau đó quay về 50325 (mặc định), nên luôn kiểm tra lại.
   - `ADS_API_KEY`: API key trên cùng màn hình đó. Khi thiếu key, mọi lệnh trừ `status` đều trả "Require api-key".
3. Chạy `node scripts/adspower-inventory.mjs` để kiểm tra (chỉ đọc).

## Chế độ ẩn (mặc định)

`openProfile()` và `withProfile()` mở profile ở chế độ **ẩn** (`headless: '1'`), không bật cửa sổ. Muốn thấy cửa sổ thì:

- đặt `ADS_HEADLESS=0` trong `.env` hoặc trong biến môi trường (áp dụng cho cả tiến trình), hoặc
- `new AdsPower({ headless: '0' })`, hoặc
- truyền cho từng lần mở: `openProfile(id, { headless: '0' })` (tham số truyền vào luôn thắng mặc định), hoặc
- với script: thêm cờ `--show` (`npm run ads:smoke -- --show`, `npm run ads:e2e -- --show`).

Đo 2026-11-14 (smoke, chế độ ẩn): mở, CDP và đóng đều chạy bình thường. UA không có "HeadlessChrome", `webdriver` = false, có 5 plugin. Ngôn ngữ, múi giờ, CPU, RAM và thiết bị media giống khi hiện cửa sổ. **Khác: màn hình báo `800×600`, DPR 1** (cửa sổ `762×571`, vùng trang `762×484`), trong khi profile cùng cấu hình mặc định khi hiện cửa sổ báo `2304×1440`, DPR 1.25. Phiên cookie đã so trên **cùng một profile TEST**: chế độ ẩn và hiện cửa sổ khác nhau **3/21 trường**, gồm `screen` (800×600 so với 2304×1440), `window` và hash `clientRects`. WebGL, CPU và RAM giống nhau. Vì vậy, khi đo fingerprint của profile, hay khi kiểm đăng nhập trên trang thật mà màn hình có ý nghĩa, nên hiện cửa sổ. Bước đo fingerprint trong export của phiên cookie vẫn hiện cửa sổ vì lý do này.

## Proxy cho profile thử (bắt buộc)

Chủ dự án yêu cầu (2026-11-14): không thử bằng IP thật của máy.

- **Không còn mặc định "không proxy".** `createProfile()` bắt buộc có `proxyid` hoặc `user_proxy_config`. Muốn không dùng proxy thì phải ghi rõ `{ proxy_soft: 'no_proxy' }`, và cách này **bị từ chối với mọi profile có tên bắt đầu bằng `TEST`**.
- **Proxy thử** nằm trong `.env`: `ADS_TEST_PROXY_IDS=13,12`. Đây là id của proxy đã lưu trong AdsPower và chưa gắn với profile nào; chỉ có id, không có thông tin đăng nhập. Khi tạo profile thử, dùng `ads.createProfile({ name, ...ads.testProxy() })`. Nếu biến này trống, `testProxy()` ném lỗi, nên bài thử không bao giờ tự quay về IP thật.
- **Tìm proxy trống**: `npm run ads:proxies` (chỉ đọc). Lệnh đối chiếu `get-proxy-list` với `user_proxy_config` của mọi profile theo `host:port`, cộng thêm `profile_count` mà API trả. Chỉ in id, loại và tình trạng sử dụng; không in user/password.
- **Không tạo, sửa hay xóa proxy nào**, và không dùng proxy của profile thật cho profile thử.
- Smoke có bước **"exit IP is not this machine IP"**: so IP mà trình duyệt dùng để ra ngoài với IP của máy (cùng hỏi `api.ipify.org`). Trùng nhau thì FAIL. Script không in địa chỉ IP nào.
- Đo 2026-11-14: có 13 proxy đã lưu, 10 proxy trống. Smoke qua proxy `13`: PASS, IP ra ngoài khác IP của máy. Loại proxy là `http`. API không trả quốc gia, và `ip_country` của AdsPower để trống khi tắt `proxy_detection`; quốc gia chưa đo.

## Cách gọi

```js
import { AdsPower } from '../adspower/index.js'; // hoặc 'adspower-auto/adspower'

const ads = new AdsPower();                 // đọc .env
await ads.status();                         // true | false

const profiles = await ads.listProfiles({ group_id: '0' }); // tự lấy hết các trang
const { ws } = await ads.openProfile(id, { headless: '0' });
// Puppeteer:  puppeteer.connect({ browserWSEndpoint: ws })
// Playwright: chromium.connectOverCDP(ws)
await ads.closeProfile(id);

// Mở, chạy, luôn đóng:
await ads.withProfile(id, async ({ ws }) => { /* ... */ });
```

| Hàm | Lệnh CLI | Trả về |
|---|---|---|
| `status()` | `check-status` | `true`/`false` (không cần key) |
| `listProfiles(filters?)` | `get-browser-list` | mảng profile, gom đủ mọi trang (200 mỗi trang) |
| `listGroups(filters?)` | `get-group-list` | mảng nhóm, gom đủ mọi trang (100 mỗi trang) |
| `getProfile(id)` | `get-browser-list` | 1 profile hoặc `null` |
| `createProfile(params)` | `create-browser` | `{ profile_id, profile_no }`; mặc định `group_id: "0"`; **bắt buộc** `proxyid` hoặc `user_proxy_config`; profile `TEST*` không có proxy bị từ chối |
| `testProxy(i?)` | — | `{ proxyid }` lấy từ `ADS_TEST_PROXY_IDS`; ném lỗi khi trống |
| `updateProfile(id, fields)` | `update-browser` | dữ liệu API |
| `openProfile(id, opts?)` | `open-browser` | `{ ws, selenium, debugPort, webdriver, raw }`; mặc định mở ẩn (`ADS_HEADLESS`) |
| `closeProfile(id)` | `close-browser` | dữ liệu API |
| `getActive(id)` | `get-browser-active` | `{ active, raw }` |
| `closeAndConfirm(id, { timeoutMs? })` | close + `get-browser-active` | `{ alreadyClosed, waitedMs }`; chờ tới khi Inactive (tối đa 15 s), quá hạn thì ném lỗi kèm `profileId` |
| `withProfile(id, fn, opts?)` | open → fn → `closeAndConfirm` | kết quả của `fn`. `fn` lỗi thì ném lại đúng lỗi đó; nếu lúc đó đóng cũng lỗi thì in `console.warn` và gắn vào `err.closeError`. `fn` chạy xong mà không đóng được thì ném lỗi đóng |
| `getCookies(id)` | `get-profile-cookies` | mảng cookie AdsPower đang lưu (không cần mở trình duyệt) |
| `getUA(ids)` / `getUAString(id)` | `get-profile-ua` | dữ liệu thô / chuỗi UA |
| `getProfileConfig(id)` | list + UA | `{ profile, fingerprint_config, user_proxy_config, ua }`; trường nào API không trả thì là `null` |
| `deleteProfiles(ids)` | `delete-browser` | **không có chốt an toàn**: profile vào thùng rác 30 ngày |
| `deleteTestProfiles(ids)` | list + `delete-browser` | chỉ xóa profile có tên bắt đầu bằng `TEST-auto-xoa-duoc`, gặp profile khác thì từ chối cả lô |
| `call(command, params)` | bất kỳ | gọi thẳng một lệnh `ads` qua hàng đợi |

Lỗi API ném ra `AdsCliError`, với `err.apiMessage` là thông điệp gốc của AdsPower.

**Ai đang dùng lớp bọc** (đổi chữ ký hàm nào thì báo phiên đó):
- `src/session/`, `src/cli/` (phiên cookie): `getProfileConfig`, `getCookies`, `getUAString`, `createProfile`, `testProxy`, `withProfile`, `closeAndConfirm`, `deleteTestProfiles`, `PROJECT_ROOT`, `TEST_PREFIX`, `cdp.js`.
- `src/ui/` (phiên giao diện, `npm run ui`, 127.0.0.1:8790): `status`, `listProfiles`, `listGroups`, `getProfile`, `call('get-opened-browser')` (đọc `list[].user_id`), `openProfile`, `closeAndConfirm`, `getActive`, `deleteProfiles`, `testProxy`. Dashboard dùng một đối tượng `AdsPower` duy nhất, nên hàng đợi giới hạn tốc độ áp dụng cho nó.

## Những điều cần biết (đọc từ mã nguồn CLI và đo trên máy)

- **CLI luôn thoát với mã 0**, kể cả khi lỗi. Kết quả in ra stdout (JSON của `response.data.data`), lỗi in ra stderr. `runner.js` dựa vào điều này: stdout có nội dung thì là thành công, không có thì đọc stderr làm lỗi. Dòng "Executing command: …, params: {}" bị bỏ đi; JSON được cắt từ **dòng** đầu tiên bắt đầu bằng `{` hoặc `[`, không phải từ ký tự `{` đầu tiên.
- **`get-browser-list` trả về bí mật ở dạng chữ thường**: `user_proxy_config.proxy_user`/`proxy_password`, và cả `password`/`fakey` của tài khoản. Không ghi kết quả list thô ra log hay file nằm trong git. Dữ liệu profile để trong `data/` (đã có trong `.gitignore`).
- **Không đọc lại được `fingerprint_config`** (đo trên API thật ngày 2026-11-14 bằng `npm run ads:fields`): `get-browser-list` trả về `category_id, created_time, fakey, fbcc_proxy_acc_id, group_id, group_name, ip, ip_country, ipchecker, last_open_time, name, password, platform, platform_account, profile_id, profile_no, profile_tags, remark, user_proxy_config, username`, không có `fingerprint_config`. Trong 38 trường của `fingerprint_config`, chỉ **`ua`** đọc lại được (qua `get-profile-ua`, mỗi item có `profile_id, profile_no, ua`). Proxy đọc được qua `user_proxy_config` (`proxy_soft, proxy_type, proxy_host, proxy_port, proxy_user, proxy_password, proxy_url`). `get-browser-active` chỉ trả `status`.
- **Cookie**: API trả về `{ cookies: "<chuỗi JSON>" }`. `getCookies()` đã parse sẵn thành mảng; mỗi cookie có các trường `domain, expires, httpOnly, name, path, sameSite, secure, session, value`.
- **Thời gian đo** (chuỗi thử 2026-11-14, không proxy): tạo 1,4 s, mở 2,0 s, chạy JS qua CDP 0,08 s, đóng 2,2 s, xóa 3,4 s; cả chuỗi khoảng 15 s. Profile bị xóa nằm trong thùng rác (`get-recycle-bin-list`).
- `create-browser` của CLI dùng schema `strict`: trường lạ bị từ chối (ví dụ `launch_args` chỉ có ở `update-browser`). Trường `cookie` thì được nhận. Khi thiếu `fingerprint_config`, CLI tự điền `{ browser_kernel_config: { version: "latest", type: "chrome" } }`. Phiên cookie đo 2026-11-14:
  - Profile tạo theo mặc định chạy kernel "latest" (Chrome 157) nhưng UA ngẫu nhiên lại ghi Chrome 155, tức kernel và UA không khớp nhau.
  - Tạo lại với `ua_auto` thì kernel bị hạ xuống Chrome 155 và mất dữ liệu cache; giữ "latest" thì cache còn.
  - Phiên bản kernel thật mà một profile đang dùng đọc được ở file `<thư mục cache của profile>/Last Version` (chỉ đọc).
- **Key truyền qua biến môi trường `API_KEY`**, không qua `--api-key`, để key không lộ trong danh sách tiến trình. Khi có `--port`, CLI vẫn đọc `API_KEY` từ env (đã thử: key sai cho ra "API Key mismatch").
- **Mỗi lệnh chạy một tiến trình Node mới**, tốn khoảng 1 s. Ba lệnh list liên tiếp mất 3,9 s.
- **Tham số đi qua stdin, không qua dòng lệnh.** Windows giới hạn một dòng lệnh ở 32.767 ký tự. Một cookie tốn khoảng 340 ký tự sau khi được quote, nên import chỉ chứa được khoảng 90 cookie (đã đo `ENAMETOOLONG` với tham số 40.000 ký tự). `cli-launcher.cjs` đọc JSON từ stdin, gán `process.argv` rồi `require` đúng CLI `ads`. Mã CLI không đổi. Đã thử `create-browser` với 300 cookie.
- **Hàng đợi giới hạn tốc độ** (`limiter.js`) chạy lần lượt từng lệnh: các lệnh cách nhau ít nhất 200 ms (5 req/s), còn list/nhóm/cookies/download-kernel cách nhau ít nhất 1100 ms. Hàng đợi chỉ có hiệu lực **trong một tiến trình**: hai script chạy song song thì mỗi cái có hàng đợi riêng.
- Gặp lỗi "too many request" thì tự thử lại tối đa 2 lần.
- **`create-browser` của CLI tự thêm** `fingerprint_config.random_ua.ua_system_version = ["Windows 11"]` (theo OS máy này) khi trường đó trống. Profile tạo qua lớp bọc vì vậy không giống hệt cấu hình bạn truyền vào.
- Một số lỗi khiến CLI muốn hỏi y/n: `open-browser` khi kernel chưa tải, `close-browser` khi profile chưa mở. Khi không có TTY, CLI bỏ qua câu hỏi (nên không tự tải kernel, không tự đóng profile khác) nhưng in cảnh báo ra **stdout**. Vì vậy runner coi stderr là lỗi bất cứ khi nào stdout không có JSON. Đã thử: `closeProfile('id-không-có')` ném `Profile is not open`.
- **`repeat_config` không truyền được qua CLI**: schema của CLI chỉ nhận chuỗi `"0"|"2"|"3"|"4"`, còn API v2 trả lỗi `repeat_config must be an array` (phiên cookie đo 2026-11-14). Bỏ trường này đi thì API dùng mặc định (cho phép trùng).
- **Cookie qua AdsPower** (đo 2026-11-14): `get-profile-cookies` trả **mọi** cookie với `session: true` và `expires` = bây giờ + 365 ngày, nên hạn thật bị mất (cookie hạn 2 ngày hay cookie phiên đều ra +365 ngày). `sameSite` dùng định dạng extension: `lax`/`strict`/`no_restriction`/`unspecified`. Khi trình duyệt chạy, nó có thêm 2 cookie `.adspower.net` không nằm trong kho lưu, nên bỏ chúng ra khi so số lượng.
- **`close-browser` trả về trước khi profile thật sự đóng.** Đo 2026-11-14: hỏi `get-browser-active` ngay sau khi đóng có lần vẫn ra `Active` (1/5 lần smoke). Thời gian tới khi Inactive dao động từ khoảng 1,4 s đến khoảng 5 s. Vì vậy, muốn đọc cookie, mở lại hay xóa ngay sau khi đóng thì dùng `closeAndConfirm()` thay cho `closeProfile()`.
- **`ua` và `random_ua`** (đo 2026-11-14 trên profile TEST, UA nguồn là macOS + Chrome 157.0.8103.27):
  - Có `ua` thì API bỏ qua `random_ua`. CLI vẫn gửi `random_ua` lên, nhưng kết quả giống hệt khi chỉ có `ua`: `platformVersion` ra 10.15.7 chứ không theo `ua_system_version`.
  - Chỉ dùng `random_ua` (`ua_version: ["157"]`, `ua_system_version: ["Mac OS X 13"]`) thì `platformVersion` ra 13.6.5, đúng dòng 13 nhưng số phụ ngẫu nhiên, và bản build Chrome ngẫu nhiên (157.0.8103.15).
  - `ua_version` với bản build đầy đủ (`"157.0.8103.27"`) bị từ chối: "Cannot find the UA matching system and version".
  - Không cách nào kể trên ghim đúng cùng lúc cả `platformVersion` lẫn bản build Chrome của nguồn.
- **Thùng rác** (phiên cookie đo 2026-11-14): `restore-recycle-bin` giữ nguyên `profile_id` và fingerprint (21/21 trường đo được), nhưng **mất localStorage/IndexedDB**, vì `delete-browser` xóa thư mục `C:\.ADSPOWER_GLOBAL\cache\<id>_<suffix>`. `get-recycle-bin-list` trả `{ list, page, limit }`; mỗi item có `delete_time` (giây). Profile nằm trong thùng rác 30 ngày.
- **Giới hạn số profile của gói** (phiên giao diện đo 2026-11-15, profile TEST qua proxy thử, đã dọn sạch):
  - Máy này được tối đa **22 profile**. Lần `create-browser` thứ 23 bị từ chối: "If the number of imported accounts exceeds the limit of 22, please delete some accounts and try again". Dashboard đọc giới hạn này từ `UI_PROFILE_LIMIT`.
  - Profile trong thùng rác **không** chiếm chỗ: đang 22/22, xóa một profile thì tạo được profile mới.
  - `restore-recycle-bin` khi đang 22/22 bị từ chối ("after restoration the number of profiles exceeds the package limit"). Còn chỗ trống thì chạy được.
  - Khôi phục rồi xóa lại (không mở) thì profile giữ nguyên `profile_id`, còn `delete_time` chuyển sang lần xóa thứ hai, tức hạn 30 ngày tính lại từ đầu (TEST #70).
  - Hệ quả: chạy thử nhiều profile cùng lúc có thể chạm giới hạn và chặn tạo profile thật; chỗ trống đọc được bằng `listProfiles().length` so với `UI_PROFILE_LIMIT`.
- **Chrome giới hạn số cookie cho mỗi domain**: 300 cookie trên một domain thì chỉ 178 vào được trình duyệt. 300 cookie chia cho 3 domain thì vào đủ 300 và lưu lại đủ sau khi đóng.

## Tiện ích phụ

- `cdp.js`: client CDP tối thiểu, dùng WebSocket có sẵn của Node 24. `evaluateInNewTab(ws, expr, { url })` mở tab mới, chờ trang tải xong, chạy JS, rồi đóng tab. Đủ để đọc dữ liệu trong trang. Thao tác thật (bấm, điền form) nên dùng Puppeteer hoặc Playwright.
- `fingerprint-probe.js` (không bắt buộc; việc đo fingerprint trong trình duyệt thuộc phiên cookie, phiên đó dùng hay bỏ tùy ý): biểu thức `FINGERPRINT_PROBE` đọc những gì website thấy được: UA, userAgentData, ngôn ngữ, màn hình, múi giờ, và hash của canvas, webgl, webgl image, audio, font, clientRects, mediaDevices, voices. Chạy được qua Playwright `page.evaluate(FINGERPRINT_PROBE)` hoặc `evaluateInNewTab`. Nên đo trên trang https, vì `about:blank` không phải secure context nên sẽ thiếu userAgentData, deviceMemory và mediaDevices. Probe đã thử trên Edge headless (chưa thử trên AdsPower): hai lần đo trên cùng trình duyệt cho kết quả giống hệt.

## Scripts (`scripts/`)

| Lệnh | Việc |
|---|---|
| `npm run ads:inventory` | đếm profile và nhóm, chỉ đọc |
| `npm run ads:smoke` | tạo profile thử → mở → chạy JS qua CDP → đóng → xóa |
| `npm run ads:e2e -- [--bulk=300]` | chạy đầu-cuối luồng chuyển profile của phiên cookie (`src/cli` export → xóa → import → verify) trên profile TEST, so cookie qua từng chặng và so fingerprint nguồn với bản dựng lại. Báo cáo không chứa giá trị cookie, lưu ở `out/` |
| `npm run ads:fields -- [profile_id]` | chỉ đọc: liệt kê trường API trả về cho một profile (tên và kiểu, không in giá trị), và cho biết trường nào của `fingerprint_config` đọc lại được, trường nào chỉ ghi được |

## Kết quả chạy đầu-cuối (2026-11-14, `npm run ads:e2e`, chỉ profile TEST, không proxy; chạy trước khi có luật proxy, nay script dùng `ADS_TEST_PROXY_IDS`)

Luồng: tạo nguồn S (300 cookie giả, thêm 6 cookie chọn sẵn thuộc tính qua CDP) → `src/cli export` → xóa S → `src/cli import --test` → R → `src/cli verify R --site example.com` → mở R để đo → xóa R.

- **Cookie**: kho của S có 182 → bundle 182 → kho của R 182. Thiếu 0, thừa 0, khác giá trị 0, khác `httpOnly`/`secure`/`sameSite` 0. Cookie host-only, cookie có path `/sub`, và cookie có giá trị dài 3.000 ký tự đều qua nguyên vẹn. `verify` của phiên cookie thấy đủ 5 cookie `example.com` lúc khởi động.
- **Hạn cookie**: mọi cookie của R thành persistent +365 ngày, kể cả cookie vốn là cookie phiên hay hạn 2 ngày (vì AdsPower không giữ hạn thật lúc export).
- **UA**: R giống S.
- **Fingerprint S → R**: giống nhau ở `hardwareConcurrency`, `deviceMemory`, `screen`, `timezone`, `languages`, `fonts`, `audio`, `clientRects`. **Khác** ở:
  - `uaData.platformVersion`: 15.0 (Windows 11) → 10.0 (Windows 10), dù chuỗi UA giống hệt. S được tạo qua CLI nên bị tự thêm `random_ua.ua_system_version = ["Windows 11"]`; R có `ua` cố định nên `random_ua` bị bỏ qua.
  - WebGL renderer: đổi sang một model GPU khác (tên GPU ngẫu nhiên mới).
  - Hash của canvas, webgl image, voices: nhiễu mới.
- Với profile thật, `platformVersion` và WebGL renderer của nguồn **không đọc được qua API**. Chỉ biết được bằng cách mở profile nguồn và đo trong trang. Việc này chưa thử.

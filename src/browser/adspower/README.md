# src/browser/adspower — lớp bọc CLI `ads`

Lớp bọc mỏng quanh CLI `ads` (npm `adspower-browser` 2.1.5, cài toàn máy) để code khác trong dự án gọi AdsPower Local API mà không tự viết HTTP client. Viết cho Node 24, ESM, không cần dependency.

## Cài đặt

1. AdsPower đang chạy và đã bật Local API (AdsPower → Automation → API).
2. Chép `.env.example` thành `.env` rồi điền:
   - `ADS_PORT`: cổng hiển thị trên màn hình API của AdsPower. Cổng có thể đổi. Ngày 2026-11-14 nó từng là 50326, sau đó quay về 50325 (mặc định), nên luôn kiểm tra lại.
   - `ADS_API_KEY`: API key của tài khoản **thật/production** ("key 502"). Khi thiếu key, mọi lệnh thật trừ `status` đều trả "Require api-key".
   - `ADS_TEST_API_KEY`: API key của tài khoản **TEST** ("key 52") — tài khoản chạy profile `TEST-`. Dùng một tài khoản thì để trống.
   - `ADS_DEFAULT_ACCOUNT` (`real` | `test`, mặc định `real`): tài khoản mà `new AdsPower()` dùng cho các lệnh **không phân loại** (list/mở/đọc). Để `test` khi tài khoản TEST đang đăng nhập; đổi sang `real` khi chạy production. Xem mục "Hai tài khoản, một cổng".
3. Chạy `node scripts/browser/adspower-inventory.mjs` để kiểm tra (chỉ đọc).

## Chế độ ẩn (mặc định)

`openProfile()` và `withProfile()` mở profile ở chế độ **ẩn** (`headless: '1'`), không bật cửa sổ. Muốn thấy cửa sổ thì:

- đặt `ADS_HEADLESS=0` trong `.env` hoặc trong biến môi trường (áp dụng cho cả tiến trình), hoặc
- `new AdsPower({ headless: '0' })`, hoặc
- truyền cho từng lần mở: `openProfile(id, { headless: '0' })` (tham số truyền vào luôn thắng mặc định), hoặc
- với script: thêm cờ `--show` (`npm run ads:smoke -- --show`, `npm run ads:e2e -- --show`).

Đo 2026-11-14 (smoke, chế độ ẩn): mở, CDP và đóng đều chạy bình thường. UA không có "HeadlessChrome", `webdriver` = false, có 5 plugin. Ngôn ngữ, múi giờ, CPU, RAM và thiết bị media giống khi hiện cửa sổ. **Khác: màn hình báo `800×600`, DPR 1** (cửa sổ `762×571`, vùng trang `762×484`), trong khi profile cùng cấu hình mặc định khi hiện cửa sổ báo `2304×1440`, DPR 1.25. Phiên cookie đã so trên **cùng một profile TEST**: chế độ ẩn và hiện cửa sổ khác nhau **3/21 trường**, gồm `screen` (800×600 so với 2304×1440), `window` và hash `clientRects`. WebGL, CPU và RAM giống nhau. Vì vậy, khi đo fingerprint của profile, hay khi kiểm đăng nhập trên trang thật mà màn hình có ý nghĩa, nên hiện cửa sổ. Bước đo fingerprint trong export của phiên cookie vẫn hiện cửa sổ vì lý do này.

## Hai tài khoản AdsPower, một cổng

Chủ dự án chạy **hai tài khoản AdsPower**, cùng một cổng Local API (50325), mỗi tài khoản một API key, **chỉ một tài khoản đăng nhập mỗi lúc** (đổi tài khoản trong app thì key của tài khoản kia trả "API Key mismatch"). Phân biệt bằng **key/tài khoản, không bằng cổng** (bộ nhớ `two-api-keys-same-port`).

- **Hai key trong `.env`**: `ADS_API_KEY` = tài khoản thật ("key 502"), `ADS_TEST_API_KEY` = tài khoản TEST ("key 52"). `config.js` đọc cả hai (`cfg.apiKey`, `cfg.testApiKey`).
- **Lớp bọc chọn key theo thao tác**, không theo cổng:
  - `createProfile` tên bắt đầu `TEST` → tài khoản TEST; tên khác → tài khoản thật.
  - `deleteProfiles` không `retire` (chỉ `TEST-`) và `deleteTestProfiles` → TEST; `deleteProfiles({ retire })` (profile thật) → thật.
  - Các lệnh **không phân loại** (list, open, read, write, cookies, UA…) dùng **tài khoản mặc định của instance**: `new AdsPower()` lấy từ `ADS_DEFAULT_ACCOUNT` (mặc định `real`); `new AdsPower({ account: 'test' })` ép TEST. Script `TEST-` nên tạo instance `{ account: 'test' }`, hoặc đặt `ADS_DEFAULT_ACCOUNT=test`.
- **Kiểm tài khoản đang đăng nhập trước khi đổi gì**: trước mỗi create/delete, lớp bọc gọi `assertAccount(account)` — một lệnh keyed (`get-opened-browser`) với key của tài khoản cần. Code 0 → đúng tài khoản; "API Key mismatch" → ném lỗi rõ ("switch to the … account in AdsPower, then retry"). Key rỗng → ném lỗi nêu tên biến env.
- `activeAccount()` (chỉ đọc): thử lần lượt key thật rồi key TEST, trả `'real'` / `'test'` / `null` (không key nào đáp).
- **Trạng thái hiện tại** (đo 2026-12-01): tài khoản TEST đang đăng nhập; `ADS_API_KEY` để trống (chưa có "key 502"), `ADS_TEST_API_KEY` = key cũ `ac82…`, `ADS_DEFAULT_ACCOUNT=test`. Vì vậy mọi flow thật sẽ ném "ADS_API_KEY is empty" tới khi chủ dự án điền key thật và đổi `ADS_DEFAULT_ACCOUNT=real`. Luồng TEST (profile `TEST-`, proxy thử) chạy bình thường. Chưa đo được đường "API Key mismatch" vì chưa có key thật để bật tài khoản thật.

## Proxy cho profile thử (bắt buộc)

Chủ dự án yêu cầu (2026-11-14): không thử bằng IP thật của máy.

- **Không còn mặc định "không proxy".** `createProfile()` bắt buộc có `proxyid` hoặc `user_proxy_config`. Muốn không dùng proxy thì phải ghi rõ `{ proxy_soft: 'no_proxy' }`, và cách này **bị từ chối với mọi profile có tên bắt đầu bằng `TEST`**.
- **Proxy thử** nằm trong `.env`: `ADS_TEST_PROXY_IDS=13,12`. Đây là id của proxy đã lưu trong AdsPower và chưa gắn với profile nào; chỉ có id, không có thông tin đăng nhập. Khi tạo profile thử, dùng `ads.createProfile({ name, ...ads.testProxy() })`. Nếu biến này trống, `testProxy()` ném lỗi, nên bài thử không bao giờ tự quay về IP thật.
- **Tìm proxy trống**: `npm run ads:proxies` (chỉ đọc). Lệnh đối chiếu `get-proxy-list` với `user_proxy_config` của mọi profile theo `host:port`, cộng thêm `profile_count` mà API trả. Chỉ in id, loại và tình trạng sử dụng; không in user/password.
- **Không tạo, sửa hay xóa proxy nào**, và không dùng proxy của profile thật cho profile thử.
- Smoke có bước **"exit IP is not this machine IP"**: so IP mà trình duyệt dùng để ra ngoài với IP của máy (cùng hỏi `api.ipify.org`). Trùng nhau thì FAIL. Script không in địa chỉ IP nào.
- Đo 2026-11-14: có 13 proxy đã lưu, 10 proxy trống. Smoke qua proxy `13`: PASS, IP ra ngoài khác IP của máy. Loại proxy là `http`. API không trả quốc gia, và `ip_country` của AdsPower để trống khi tắt `proxy_detection`; quốc gia chưa đo.

## Phiên bản Chrome khi tạo profile (luật 7)

Chủ dự án yêu cầu (2026-11-15): bản Chrome trong UA phải bằng bản nhân, và chỉ dùng các bản trong danh sách bản nhân kèm tỉ lệ. `createProfile()` tự ép điều này; người gọi không cần tự ghép UA với nhân. `updateProfile()` từ chối mọi `fingerprint_config` (xem bên dưới).

**Cách ghim nhân.** CLI 2.1.5 (bản mới nhất trên npm, kiểm 2026-11-15) chỉ nhận `browser_kernel_config.version` tới Chrome 144, cộng thêm `ua_auto` và `latest`, nên **không gửi được số 155/156/157**. Vì vậy lớp bọc luôn gửi `ua_auto` (AdsPower chạy nhân cùng bản với UA) và ghim bản của UA: giữ `ua` nếu người gọi đưa, hoặc đặt `random_ua.ua_version = ["<bản>"]`. Lớp bọc không bao giờ gửi `latest`, và lời gọi nào nhờ "latest" thì bị từ chối.

**Danh sách và tỉ lệ** nằm trong `data/kernel-settings.json` (git-ignored, mỗi máy một danh sách vì nhân tải về theo máy). Chưa lưu lần nào thì dùng mặc định **chỉ 155** (155 tỉ lệ 1; 156 và 157 tỉ lệ 0; chủ dự án 2026-12-01). Đọc bằng `getKernelSettings()`, ghi bằng `saveKernelSettings({ versions })`; dashboard là nơi sửa, không sửa tay. Quy tắc khi lưu:
- Mỗi bản phải có trong `get-kernel-list` và **phải ghi trọng số**: số nguyên từ 0 trở lên. Thêm bản mới mà không đặt tỉ lệ thì không lưu được.
- **Trọng số 0**: bản vẫn nằm trong danh sách, nên gói có bản đó vẫn tạo lại được (nếu nhân đã tải), nhưng profile mới không bao giờ nhận bản này.
- Bản có trọng số lớn hơn 0 phải **đã tải về**.
- Tổng trọng số phải lớn hơn 0.
- Lưu một danh sách khác thì sổ đếm tính lại từ đầu.

**Cách chọn bản cho profile mới: ngẫu nhiên, bám tỉ lệ.** Chủ dự án chọn cách này ngày 2026-11-15, trả lời trực tiếp ở phiên API. Thay cho cách cũ là khối 10 với thứ tự cố định:
- Thứ tự bản là ngẫu nhiên, không có khối nào lặp lại.
- Sau n profile mới, một bản chỉ được bốc khi còn thiếu so với phần của nó (tỉ lệ × (n+1) − số đã có > 0). Bản càng thiếu nhiều thì càng dễ được bốc.
- Nhờ vậy, ở bất kỳ thời điểm nào, không bản nào lệch quá khoảng 1,5 profile so với tỉ lệ. Hễ tỉ lệ nhân với số profile ra số nguyên thì số đếm khớp đúng: với 5:3:2, cứ đủ 10 là ra 5/3/2, đủ 20 là 10/6/4.
- Cách bốc độc lập 50/30/20 bị loại. Mô phỏng 10.000 lần thì chỉ 8,5% số lần 10 profile ra đúng 5/3/2, có lần không có 156 nào.
- Mã: `shareStatus` / `pickByShare` trong `kernel.js`.

**Vì sao đếm bằng sổ có khóa, không đếm profile đang có.** Cách đếm số profile hiện có theo từng bản rồi chọn bản đang thiếu nhất bị loại vì bốn lý do:
1. Cách đó lẫn cả profile tạo lại từ gói, profile TEST và profile tạo tay. Như vậy bản của profile mới sẽ bị lịch sử khôi phục chi phối, trái với luật 7.
2. Xóa một profile thì số đếm tụt, và các lần chọn sau lệch theo.
3. File `Last Version` chỉ có sau lần mở đầu tiên.
4. Đọc UA của mọi profile tốn nhiều lệnh: `get-profile-ua` chỉ nhận 10 profile mỗi lần, còn lệnh list bị giới hạn 1 lần mỗi giây.

Sổ `data/kernel-ledger.jsonl` có khóa thì giữ tỉ lệ đúng như trên, vẫn còn sau khi khởi động lại, và dùng chung cho mọi tiến trình. Đổi lại, sổ không đếm profile tạo ngoài lớp bọc.

**Bản nào được dùng:**

| Lời gọi `createProfile` | Bản dùng | Ghi vào sổ đếm |
|---|---|---|
| Có nêu bản qua `fingerprint_config.browser_kernel_config.version` (vd. `'156'`), `fingerprint_config.ua` (bản lấy từ `Chrome/<n>`), hoặc `random_ua.ua_version: ['156']`. Nêu nhiều chỗ thì phải giống nhau | đúng bản đó; phải nằm trong danh sách và đã tải, nếu không thì ném lỗi (luật 7: dừng và hỏi, không tự đổi bản). Đây là đường của **tạo lại từ gói** | không |
| Không nêu bản (profile mới) | **bốc ngẫu nhiên, bám tỉ lệ** (xem trên), ví dụ thật: `157,155,157,156,157,156,155,156,157,157` | có, ghi vào `data/kernel-ledger.jsonl` |
| Không nêu bản, tên bắt đầu bằng `TEST` | bốc theo cùng cách | không |

- Bốc bản và ghi sổ diễn ra dưới **một khóa file** (`data/kernel-ledger.jsonl.lock`) dùng chung cho mọi tiến trình: dashboard, CLI của phiên cookie, script. Vì vậy hai nơi cùng tạo profile vẫn giữ đúng tỉ lệ. Khóa bị bỏ lại quá 3 phút (tiến trình chết giữa chừng) thì được lấy lại.
- Sổ chỉ đếm profile tạo qua lớp bọc. Profile tạo tay trong ứng dụng AdsPower không được đếm.
- Lỗi về phiên bản là `KernelVersionError` có `err.code`: `MISMATCH` (UA và nhân lệch, thông điệp kèm hai số), `NOT_IN_LIST`, `NOT_DOWNLOADED`, `LATEST`, `NOT_CHROME`, `UA_NO_CHROME`, `MANY_UA_VERSIONS`, `NO_VERSION`, `UPDATE_FINGERPRINT_UNSUPPORTED`; khi lưu danh sách thêm `EMPTY`, `BAD_VERSION`, `DUPLICATE`, `BAD_WEIGHT` (thiếu, âm hoặc không nguyên), `ZERO_TOTAL` (mọi trọng số đều 0), `NOT_LISTED`. Có `err.version` khi lỗi gắn với một bản. Mọi lỗi đều ném **trước khi** tạo profile.
- **`updateProfile()` từ chối `fingerprint_config`** (mã `UPDATE_FINGERPRINT_UNSUPPORTED`). Đo 2026-11-15 trên profile TEST: qua CLI, không cách nào sửa trường này mà vẫn giữ luật 7 với Chrome 155–157:
  - Thiếu `browser_kernel_config` thì CLI tự điền `latest`, đổi nhân của profile.
  - Schema của CLI chặn số 155–157.
  - `ua_auto` thì lệnh update của API từ chối: "browser_kernel_config->version value error, value must be one of ua_auto or latest or 157 or 156 … or 92". Lệnh create thì vẫn nhận `ua_auto`.
  - Muốn chép số nhiễu thì dùng `writeNoiseSeeds`, client hints thì `writeClientHints`. Muốn đổi trường khác của fingerprint thì tạo lại profile.
  - Sửa tên, ghi chú, nhóm, proxy hay cookie vẫn chạy như cũ.
- Kiểm nhân đã tải bằng `get-kernel-list` (lưu tạm 10 phút, chưa thấy thì hỏi lại một lần). Lớp bọc không tự tải nhân. `get-kernel-list` có thể trả một bản hai lần (đo 2026-11-15: Chrome 152 có hai dòng). `chromeKernels()` trả nguyên như vậy, nên muốn hiển thị thì tự lọc trùng.
- **Profile TEST được nhận diện bằng tên bắt đầu đúng chữ hoa `TEST`** (có phân biệt hoa thường). Cách này có chủ ý: email thật viết thường kiểu `testuser@…` thì không bị coi là TEST, nên vẫn được ghi vào sổ đếm và vẫn bị chặn khi tạo không proxy. Profile thử phải đặt tên với tiền tố viết hoa `TEST`; dashboard đã làm vậy.

**Đo 2026-11-15** (`npm run ads:kernels`, 3 profile TEST, chạy ẩn, proxy thử 13/12, tạo xong xóa ngay, sổ đếm không bị đụng). Với từng bản, sáu chỗ đọc đều ra cùng một bản: `chrome_version` của lớp bọc, UA mà AdsPower lưu (`get-profile-ua`), `navigator.userAgent`, `userAgentData.fullVersionList`, CDP `Browser.getVersion`, và file `Last Version`:

| Bản | UA trong trình duyệt | `fullVersionList` (Google Chrome) | `Last Version` = CDP |
|---|---|---|---|
| 157 | `Chrome/157.0.0.0` | 157.0.8103.15 | 157.0.8103.15 |
| 156 | `Chrome/156.0.0.0` | 156.0.8078.74 | 156.0.8078.36 |
| 155 | `Chrome/155.0.0.0` | 155.0.8059.39 | 155.0.8059.40 |

Bản chính khớp ở cả ba. **Số build trong `fullVersionList` có thể khác build của nhân** (156 và 155 ở trên): build ghi trong UA ngẫu nhiên lấy từ kho UA của AdsPower, không phải build thật của nhân.

## Profile mới: một cỗ máy ăn khớp và cổng kiểm

Gộp từ hai nhánh `claude/zen-cerf-db348b` và `claude/verify-gate-os` (2026-12-02). Chỉ áp cho **profile mới** (không nêu bản Chrome). Đường tạo lại từ gói không bị đụng. Giá trị người gọi đặt trong `fingerprint_config` luôn thắng.

| Trường | Windows | Mac (đo 2026-12-03, xem "Máy Mac" bên dưới; chỗ nào khác thì theo mục đó) | Lý do |
|---|---|---|---|
| GPU, số nhân, RAM (Windows 8; Mac 16 / 32) | một trong 5 máy Intel gen-12lp (`hardware-presets.js`; 5 máy card rời giữ trong danh sách với tỉ lệ 0, xem "Năng lực GPU") | một trong 14 máy chip Apple (`src/platform/mac-presets.js`) | một máy thật, không bốc rời |
| `screen_resolution` | ghim theo kiểu máy, kèm `launch_args` lưu vào profile | `none` | chủ dự án 2026-12-01 |
| `webrtc` | `forward` | `forward` | chủ dự án 2026-12-01 |
| `canvas`, `webgl_image`, `client_rects`, `audio` | `1` | `1` | không lộ hash của máy thật |
| `speech_switch` | `0` | `0` | danh sách thay thế không có giọng local (đo: 22 giọng, 0 local) |
| `media_devices`, `mac_address_config.model`, `device_name_switch` | `1` | `1` | **tạm**, chủ dự án chưa chốt |
| `fonts`, `automatic_timezone`, `location_switch` / `location`, `do_not_track` | `['all']`, `1`, `1` / `ask`, `default` | như Windows (chưa đo) | gửi rõ, không dựa mặc định của AdsPower; đo 2026-12-02 trên Windows, ẩn: trang thấy y như khi không gửi (`adspower-explicit-fields.mjs`) |
| ngôn ngữ | một trong các danh sách của `country` (xoay vòng), hoặc `languages` người gọi đưa | như Windows | không biết nước thì **từ chối tạo** (`COUNTRY_UNKNOWN`), không để AdsPower tự chèn `fr-FR` |

- **Số nhân AdsPower nhận**: 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 32, 64 (14 bị API từ chối). `CPU_VALUES` trong `hardware-presets.js`.
- **`launch_args`** (`screenLaunchArgs`): `--force-device-scale-factor=1` và `--window-size` nhỏ hơn màn. `create-browser` không nhận trường này nên lưu bằng `update-browser` ngay sau khi tạo. Bước lưu này và bước ghi ngôn ngữ là nội bộ của `createProfile`, không làm profile mất trạng thái "rỗng vừa tạo". Bước nào hỏng thì `createProfile` ném lỗi kèm `err.profile`.
- **Nước của proxy** người gọi phải đưa: danh sách proxy của AdsPower không có trường nước. Nước không có trong bảng (`COUNTRY_LANGUAGES`, ví dụ `sg`) thì đưa `languages`.
- **Xoay danh sách ngôn ngữ** (`COUNTRY_LANGUAGE_LISTS`): lô đánh số dòng theo từng nước trên cả file mẫu, trước khi cắt `--offset` / `--limit`, nên chạy tiếp vẫn ra đúng danh sách cũ. `createProfile` không có `languageVariant` thì chọn theo tên profile (cùng tên, cùng danh sách). Dựng lại từ gói giữ danh sách của profile gốc, không bốc lại.
- **Lập kế hoạch lô** (`generateHardwarePlan`): giữ tỉ lệ trọng số, hai profile liền nhau không cùng máy; lô 1 profile vẫn bốc ngẫu nhiên.

### Cổng kiểm (`fingerprint-verify.js`, luật theo hệ điều hành ở `src/platform/gate-rules.js`)

Đo trên trang `http://localhost:<cổng>` do tool tự dựng (`probe-server.js`), không gọi ra ngoài. Không có chế độ kiểm thiếu: không có số đo thì trượt.

| Kiểm | Windows | Mac |
|---|---|---|
| Phiên bản | nhân (CDP `Browser.getVersion`) = UA = UA-CH = bản lúc tạo, và bản đó có tỉ lệ > 0 trong cài đặt (luật 7) | như Windows |
| Kiến trúc, tên và bản hệ điều hành | x86 / 64, `Windows` / `Win32`, `platformVersion` 1-10 hoặc >= 13 | arm / 64, `macOS` / `MacIntel`, >= bản đầu tiên của chip |
| Số nhân, RAM, WebGL | = máy mẫu | = máy mẫu (chứa tên chip) |
| WebGPU | hãng và kiến trúc = máy mẫu | hãng = apple |
| Năng lực GPU (`gpuCaps`) | subgroup min / max của WebGPU và `MAX_VERTEX_UNIFORM_VECTORS` của WebGL = của hãng máy mẫu (`GPU_FAMILY_CAPS`) | chỉ khi máy mẫu có `gpu_caps` |
| Màn hình | CSS = JS, cửa sổ nằm trong vùng dùng được, cỡ = cỡ ghim, dpr 1; ẩn và hiện như nhau | ẩn: CSS = JS; hiện: thêm cửa sổ vừa màn, `availTop` > 0 |
| `launch_args` | đọc lại từ tiến trình trình duyệt, phải đúng cái đã lưu (mở không truyền) | không dùng |
| Canvas ổn định | chỉ báo (GPU-2D dao động kể cả khi tắt nhiễu) | loại |
| Audio, giọng, font | hai lần bằng nhau; >= 1 giọng local; font Windows, không có font riêng của Mac | audio như Windows; khác 67 giọng; font ngược lại |
| Ngôn ngữ | đúng từng chữ danh sách đã ghi; thông báo nêu ngôn ngữ lạ | như Windows |
| Múi giờ | thuộc nước của proxy, độ lệch của `Date` đúng với múi giờ đó; không biết nước thì chỉ báo phần nước | như Windows |
| Không trùng thiết bị | số nhiễu canvas / audio | hash canvas / giá trị audio |

`GATE_PROBE` tách khỏi `FINGERPRINT_PROBE`: `compareFingerprints` so mọi khóa của `FINGERPRINT_PROBE`, thêm khóa là làm lệch gói cũ. Cổng đọc kiến trúc, bản hệ điều hành từ chuỗi `uaData` có sẵn.

### Tạo cả lô (`npm run ads:batch`)

```
node scripts/browser/adspower-batch-create.mjs <mẫu.xlsx|.csv|.tsv> "<nhóm>" ["ghi chú nhóm"] [tùy chọn]
  --dry-run   --limit N   --offset M   --concurrency N (8, không vượt số chỗ trống)
  --max-retries N (10)   --noise-mode batch|clean   --country vn   --languages a,b,...
  --no-verify   --headed   --allow-duplicate-names   --report <đường dẫn>
```

1. Tạo **rỗng** (`createProfile(..., { fresh: true })`): không cookie, mật khẩu, 2FA, tabs, platform, username.
2. Mở ẩn, đo, đóng. Cổng trượt: `deleteFreshProfiles` xóa thẳng rồi tạo lại. Cổng qua: lúc này mới ghi dữ liệu.
3. Dòng không proxy, hoặc không biết nước mà không có `--languages`: dừng cả lô trước khi tạo gì.
4. Tên đã có trong nhóm chỉ coi là xong khi mọi profile mang tên đó có bản ghi `ok` trong báo cáo (so theo mã); còn lại in `INCOMPLETE`, không tự xóa.

`deleteFreshProfiles` chỉ xóa profile do chính tiến trình này tạo rỗng, chưa ai ghi gì vào (`updateProfile`, `writeLanguages`, `writeNoiseSeeds`, `writeClientHints`), chưa mở lần nào ngoài lần mở của cổng, và còn đúng tên lúc tạo. Thiếu một điều kiện thì từ chối cả lô (`DELETE_REFUSED`).

| Mã thoát | Nghĩa |
|---|---|
| 0 | xong hết |
| 2 | có dòng thất bại, ghi dữ liệu thất bại, hoặc còn profile trượt cổng chưa xóa được |
| 3 | dừng sớm (hết chỗ trống, 6 lần lỗi liên tiếp mà chưa cái nào qua) hoặc có `INCOMPLETE` |

### Số đo trên máy Windows này (Chrome 155, ẩn, profile `TEST-`, proxy thử VN)

File số đo trong `out/` (git bỏ qua).

| Máy mẫu | WebGPU đo được | Nguồn |
|---|---|---|
| Iris Xe, 8 nhân | intel / gen-12lp | `gate-measure-20261201-170951`, `create-verified-hidden-20261201-170156` |
| RTX 3060, 8 nhân | nvidia / ampere | như trên, và `create-verified-hidden-20261201-170025` |
| RTX 4060, 16 nhân | nvidia / lovelace | như trên |
| RTX 4060 Ti, 16 nhân | nvidia / lovelace | `gate-measure-20261201-170951`, `create-verified-hidden-20261201-170025` |
| RTX 4060 Laptop, 16 nhân | nvidia / lovelace | `gate-measure-20261201-170951`, `batch-e2e/20261201-171035` |
| RX 7600, 16 nhân | amd / rdna-3 | `gate-measure-20261201-170951`, `create-verified-hidden-20261201-170025` |
| Iris Xe Alder Lake-P 16 nhân, Iris Xe Raptor Lake-U 12, UHD 770 Alder Lake-S 12, UHD 770 Raptor Lake-S 20 | intel / gen-12lp | `gpu-surface-ads-20261202-110305`, `create-verified-hidden-20261202-110702` |

### Năng lực GPU: chỉ nhãn được đổi (đo 2026-12-02)

SunBrowser 155 chỉ thay hai thứ của WebGPU: `adapter.info.vendor` và `architecture` (`chrome.dll` có đúng hai khóa `GPUAdapterInfo.vendor`, `GPUAdapterInfo.architecture`). Subgroup, features, limits, WGSL, định dạng canvas và mọi tham số WebGL ngoài hai chuỗi unmasked là của card thật (Intel Arc 140T). AdsPower ghi `SUPPORTED_EXTENSIONS: []` vào file WebGLFP: danh sách extension cũng là của máy. CLI không có trường nào khác cho GPU (`webgl_config` chỉ có `unmasked_vendor`, `unmasked_renderer`, `webgpu`).

| Đo trên 19 profile `TEST-` | Kết quả |
|---|---|
| 6 máy mẫu cũ, mỗi máy một profile | subgroup 8 / 32, `MAX_VERTEX_UNIFORM_VECTORS` 4096, 20 features, limits như nhau: của Intel. RTX phải là 4095 (mã nguồn ANGLE) và subgroup 32 / 32 (suy từ wave 32 của NVIDIA, chưa có bản đo công khai); RX 7600 subgroup 32 / 64 (suy từ RDNA, chưa có bản đo công khai) |
| `webgpu_switch` 0 | `--disable-features=WebGPU`: có `navigator.gpu`, `requestAdapter()` trả `null` |
| `webgpu_switch` 2 | intel / xe-lpg (máy thật), kể cả khi WebGL nói RTX 3060 |
| `webgl` 0 | WebGL lộ đúng `Intel(R) Arc(TM) 140T GPU (16GB)` |
| `webgl` 3 | GTX 1650 / turing, năng lực vẫn của Intel |
| `gpu` 2 (tắt tăng tốc phần cứng) | không có adapter WebGPU, WebGL vẫn chuỗi NVIDIA nhưng `MAX_SAMPLES` 16 và thiếu `EXT_disjoint_timer_query` |

Vì vậy trên máy Intel này, profile mới chỉ bốc máy Intel gen-12lp; `gpuCaps` loại profile nào có năng lực GPU khác hãng máy mẫu (đối chứng: RTX 4060 Ti trượt đúng `gpuCaps subgroup=8/32 webglVertexUniforms=4096 != nvidia 32/32 4095`). Máy có card NVIDIA / AMD thật thì phải đổi tỉ lệ; chưa đo. Dựng lại từ gói: `gpuCaps` được đo và in ra với giá trị thật nhưng không tính là trượt (gói cũ không ghi các giá trị này; nguồn NVIDIA / AMD trên máy này vốn đã mang số của Intel). Script đo: `node scripts/browser/adspower-gpu-surface.mjs [--only a,b]` đo các trường hợp trên, `node scripts/browser/adspower-gpu-surface-chrome.mjs [--headless]` đo Chrome thật bằng profile tạm rỗng.

| Trường hợp | Kết quả đo |
|---|---|
| Ghim màn + `launch_args` lưu sẵn, mở ẩn không truyền | màn = cỡ ghim, dpr 1, CSS = JS, hai tham số có trên tiến trình |
| Như trên, **hiện** cửa sổ | nhánh zen-cerf đo 2026-12-01: ăn khớp ở 1920x1080 và 2560x1440 (`npm run ads:screen`); bản gộp **chưa chạy** (luật 1: thử code thì mở ẩn) |
| Sau khi ghi tabs / cookie / tài khoản bằng `update-browser`, mở lại | vẫn qua cổng, nhân 155, ngôn ngữ và số nhiễu không đổi (e2e S6e) |
| Đối chứng tắt nhiễu | canvas `8468886dca6f`, ảnh WebGL `17d6e4c12eae83 / c602084b2ac54`; không profile bật nhiễu nào trùng |

Chưa đo (đoạn này viết trên máy Windows; số đo trên Mac ở mục "Máy Mac"): nhiều profile một đợt (máy chỉ còn 1 chỗ trống); profile thật; máy / GPU khác; mở từ giao diện AdsPower. Đường dựng lại từ gói (`src/browser/session/`) chưa chép các cài đặt mới (`screen_resolution`, `launch_args`, `webrtc`, `speech_switch`, `media_devices`, số nhân ngoài 2/4/6/8/16/32).

### Máy Mac (đo 2026-12-03, Apple M4 Max, Chrome 155, ẩn, profile `TEST-`; số liệu `out/score/round-02/`)

| Việc | Cách làm | Đo được |
|---|---|---|
| Preset | Chỉ bốc preset đúng chip GPU của máy (`hostGpuChip`, `system_profiler`); các preset khác tỉ lệ 0 | trên máy này còn một preset: `mac_m4_max_16c` |
| User-Agent | Ghim đúng bản đầy đủ của nhân (đọc từ thư mục nhân AdsPower) | `fullVersionList` = `uaFullVersion` = nhân; UA trang thấy vẫn `155.0.0.0` |
| `client_hints` | Ghi đủ 7 khóa sau khi tạo (`arm`, `64`, `macOS`, bản macOS của preset) | 6/6 trang thấy `arm` và đúng `platform_version` đã ghi |
| Màn hình khi ẩn | `screen_resolution` `none` + `launch_args` lưu trên profile: `--screen-info` (pixel vật lý), `--window-size`, `--window-position`, `--force-color-profile=display-p3-d65` | 6/6 trang thấy đúng cỡ, dpr 2, menu bar, cửa sổ nằm trong vùng trống |
| Số nhiễu | `HOST_TRAITS.mac.seeds` bật; cổng đòi có số và không trùng cả số lẫn hash | 6/6 đọc được |
| Cổng kiểm | thêm so bản đầy đủ, `hostGpu`, màn hình đúng máy của preset (800x600 luôn trượt), `launchArgs` | 26 kiểm, 6/6 đạt 26/26 |

AdsPower trên Mac: `screen_resolution` ghim cho đúng cỡ nhưng dpr 1; `--force-device-scale-factor=2` chia nhỏ màn hình.

Cửa sổ hiện (đo 2026-12-03, `measure-visible.mjs`): trang thấy màn hình thật của máy như Chrome thật, cửa sổ đúng cỡ và vị trí đã lưu; `--screen-info` không tác dụng. Cổng đòi màn hình trùng một màn hình của máy (`hostDisplays`: cỡ và dpr). Cùng một profile vì vậy báo màn hình và hash `clientRects` khác nhau giữa ẩn và hiện.

Chưa đo: tác dụng của `--force-color-profile` trên cửa sổ hiện (màn hình máy này vốn đã p3); đọc màn hình Retina; `dynamic-range: high` vẫn `false`; chip khác M4 Max; cỡ màn hình và `colorDepth` lấy theo thông số công bố, chưa đo trên máy thật. Dựng lại từ gói không đo (`export` không `--measure`): trên macOS bị từ chối từ vòng 4.

Dựng lại từ gói (đo 2026-12-03, `out/score/round-03/`): bốn cờ `--screen-info`, `--window-size`, `--window-position`, `--force-color-profile` được chép, `screen_resolution` `none` (AdsPower tự thêm `--force-color-profile=srgb` đứng trước, nên đọc lần xuất hiện cuối). Gói macOS có đo mà thiếu cờ màn hình thì được bốc một màn của đúng chip (lặp lại được). Cổng trên Mac không còn bỏ qua `screen` / `launchArgs`.

**Mac để bàn: cỡ màn, ẩn và hiện (vòng 9, đo 2026-12-03, Mac Studio ba màn; `out/score/round-09/`).** Mac Studio có 6 cỡ màn rời dpr 1, tỉ lệ **suy ra**: 2560x1440 30, 3840x2160 25, 1920x1080 25, 3440x1440 10, 1920x1200 5, 2560x1080 5 (chủ dự án muốn nhiều cỡ). Chỉ hai cỡ đầu đo trên màn thật; bốn cỡ sau lấy menu bar 30, độ sâu màu 24 của hai màn đã đo, khai sRGB. Profile mới khai đúng **số màn** máy đang cắm (`src/platform/macos.js` `hostMonitors`, đọc AppKit lúc tạo) trong `--screen-info` nhiều khối, và `--blink-settings=hideScrollbars=false` khi máy hiện thanh cuộn thường (AdsPower thêm `--hide-scrollbars` khi ẩn). Cỡ bốc trùng một màn của máy: khai y nguyên các màn của máy (cả tên màn), cửa sổ trên màn đó, ẩn và hiện cùng một màn hình. Cỡ máy không có: nó thế chỗ màn chính (không tên), màn khác giữ nguyên; khi hiện cửa sổ trang thấy màn thật, tức **lệch cỡ màn và vùng trống so với lúc ẩn (đã biết)**. Cổng gộp vào mục `screen` (`oneMachine`). Máy có màn dpr khác 1, MacBook, Windows: không đổi. Màn Retina (dpr 2) không đưa vào: chưa đo menu bar / vùng trống. **Ngôn ngữ giao diện (cùng vòng):** khi hiện AdsPower truyền `-AppleLanguages (X)`, khi ẩn chỉ `--lang=X`, nên bản ẩn đọc giọng đứng đầu và tên font theo ngôn ngữ của máy. Profile Mac mới lưu thêm hai đối số `-AppleLanguages`, `(X)` (bảng `MAC_UI_LANGUAGES`, đo cho 18 ngôn ngữ đứng đầu); ngôn ngữ ngoài bảng thì không lưu. Đổi ngôn ngữ profile sau khi tạo thì phải sửa cả hai đối số này. **Vòng 10 (đo 2026-12-03, `out/score/round-10/`):** khi hiện AdsPower **thay** đối số đã lưu bằng giá trị của nó, nên không chọn được giá trị cho bản hiện (muốn ẩn = hiện thì bản ẩn lưu đúng giá trị đó). AdsPower lấy ngôn ngữ giao diện là thẻ đầu tiên trong **cả danh sách** mà nó có giao diện: danh sách `en-PH` để `fil` trước `en-US` ra trình duyệt tiếng Filipino (giọng đứng đầu tiếng Ả Rập); danh sách PH nay để `en-US` trước `fil`. Cổng: mục `languages` còn đòi locale, giọng đọc mặc định và câu báo lỗi biểu mẫu đúng của một máy đặt ngôn ngữ đứng đầu (`macUiExpectation`) (ngôn ngữ đứng đầu chưa đo: chỉ còn đòi locale), ẩn và hiện, ở profile mới của máy để bàn.

**Bảng ngôn ngữ theo nước (vòng 11, đo 2026-12-04, `out/score/round-11/`).** AdsPower sửa một số danh sách khai báo trước khi trang thấy: ở các danh sách đã đo, nó thêm `en-US` vào `en-GB,en` và thêm `en-GB` vào danh sách có `en-AU` / `en-CA` / `en-IN` / `en-PH` mà thiếu nó (quy luật chung là **suy ra**); Chrome 158 thật giữ nguyên cả 11 danh sách từng trượt, nên cổng đánh trượt là đúng. AU và IN nay mở đầu bằng `en-GB,en-US,en`, CA và PH bằng `en-US,en` (mặc định của Chrome thật cho Mac đặt các tiếng Anh đó), GB biến thể hai là `en-US,en,en-GB`. Thêm danh sách mới thì phải đo qua cổng trước. Đã lưu lựa chọn danh sách cũ trong cài đặt thì phải chọn lại.

Tên múi giờ (đo 2026-12-03): Chrome thật 158 và profile Chrome 155 đều báo `Asia/Saigon`; BrowserScan trừ 10% ở cả hai. Chủ dự án chấp nhận, không phải lỗi.

### `deviceMemory` (đo 2026-12-03, Apple M4 Max 64 GB; số liệu `out/score/round-04/`)

- Chrome thật 155.0.8059.39 (Chrome for Testing) và 158.0.8127.91 trên máy này báo **32** (ẩn và hiện cửa sổ, cả trong Worker). Chromium 155 làm tròn RAM về lũy thừa 2 (hòa thì lấy dưới) và kẹp desktop trong 2..32.
- `fingerprint_config.device_memory` qua CLI `ads` trên nhân 155: bỏ trống → trang báo 8; `default` → 32; `2`,`4`,`8`,`16`,`32` → đúng số đó; `6` → 4. Tài liệu CLI chỉ liệt kê `default/2/4/6/8`.
- Preset Mac: chip Max / Ultra `32`, chip khác `16` (chỉ M4 Max được đo trên máy thật). Cổng `memory` của profile mới lấy giá trị từ preset; của profile dựng lại trên Mac thì đòi đúng giá trị của nguồn. Dựng lại trên Mac chép cả `16`, `32`.
- Preset Windows giữ `8`: chưa đo Chrome 155 thật trên Windows.
- Profile Mac tạo trước thay đổi này vẫn báo 8.

## Số nhiễu canvas / ảnh WebGL / audio / ClientRects

Mỗi profile có bốn số nguyên quyết định nhiễu: `canvas_id`, `webgl_image_id`, `audio_id`, `client_rects_id`. API không trả bốn số này. Phiên "Canvas/WebGL/audio noise" đã tìm ra cách đọc và cách ghi (đo 2026-11-15).

- **Đọc (`readNoiseSeeds`)**: AdsPower truyền fingerprint cho trình duyệt qua tham số khởi động `--extended-parameters`. Đó là base64 của một JSON, viết bằng bảng chữ cái đã hoán vị. Hàm đọc dòng lệnh của tiến trình `SunBrowser.exe` chính của profile (Win32_Process qua PowerShell), giải mã, rồi **chỉ trả bốn số**. JSON đó còn chứa user và password của proxy ở dạng chữ thường, nên dòng lệnh và JSON không bao giờ được in, trả về hay lưu lại.
- **Ghi (`writeNoiseSeeds`)**: CLI `ads` bỏ các trường `fingerprint_config` mà nó không biết, còn `create-browser` nhận bốn trường này rồi bỏ qua. Vì vậy phải tạo profile trước, rồi ghi bằng `POST /api/v2/browser-profile/update`, gọi **thẳng** Local API. Đây là ngoại lệ của luật "không tự viết client HTTP": chủ dự án duyệt 2026-11-15 (trả lời trực tiếp ở phiên API), và đã ghi trong `CLAUDE.md`. Ngoại lệ gồm bốn số nhiễu, `client_hints` (mục dưới) và ba trường ngôn ngữ (`language`/`language_switch`/`page_language_switch`, mục "Ngôn ngữ"); cả ba đi qua cùng một hàm nội bộ `#directFingerprintUpdate` (keyed theo tài khoản của instance). Lệnh vẫn đi qua hàng đợi giới hạn tốc độ. Key gửi trong header `Authorization`, chỉ tới `127.0.0.1`. Thân lệnh chỉ gồm `profile_id` và bốn số, không có `browser_kernel_config`, nên nhân và UA giữ nguyên.
- **AdsPower còn đặt fingerprint vào file trong thư mục dữ liệu.** Đo 2026-11-15 (Chrome 156, profile TEST, chỉ đọc tên khóa, kích thước và tên file, không đọc nội dung):
  - `--extended-parameters` có 28 khóa. Năm khóa trong đó là đường dẫn tới file mà AdsPower ghi vào thư mục dữ liệu của profile mỗi lần mở:
    - `WebGLFP` → `<hex32>_Other` (255 byte);
    - `StaticConfig` → `<hex32>` (19.940 byte);
    - `DynamicConfig` → `<hex32>` (848 byte);
    - `CookiesFile` → `<hex32>` (373 byte);
    - `CustomIcon` → `<hex32>.ico`.
  - Tên file đổi sau mỗi lần mở.
  - `AudioFp` chỉ có khi profile tạo với `audio: '1'`. Không có khóa nhiễu audio nào khác.
  - Hệ quả: khi chép thư mục dữ liệu từ profile khác sang, các file này cũng bị chép theo. Phiên cookie đo được rằng thư mục có sẵn trước lần mở đầu (dù rỗng) thì canvas và ảnh WebGL bị lệch.
  - Cách làm đúng (phiên cookie đo 2026-11-15, Chrome 156, chạy ẩn, profile TEST):
    1. Tạo profile mới rồi ghi số nhiễu.
    2. **Mở một lần khi chưa có thư mục dữ liệu**, rồi đóng.
    3. Chép bản sao lưu vào, **trừ các file khởi chạy**: `<hex32>*`, `*_Other`, `*.ico`, `sf_*`, `*_updated_time`, `lockfile`, `DevToolsActivePort`, `BrowserMessage`.
  - Làm như vậy thì bốn số nhiễu, canvas, ảnh WebGL và audio đều khớp, và localStorage vẫn còn. Code nằm ở `isLauncherFile` / `restoreCacheIntoNew` trong `src/browser/session/cache.js`.
- **Quy trình chép từ profile gốc**:
  1. `readNoiseSeeds(nguồn)`.
  2. `createProfile(...)` với cùng bản Chrome.
  3. `writeNoiseSeeds(mới, seeds)`.
  4. Mở profile mới.

**Đo 2026-11-15** (`npm run ads:noise`). Mỗi lần chạy dùng 3 profile TEST cùng bản Chrome, qua proxy thử 13/12, xong thì xóa:
- **S**: profile nguồn.
- **C**: profile đối chứng, không ghi gì.
- **R**: tạo mới, rồi ghi số nhiễu của S.

Một hash "**có khác**" nghĩa là C khác S, tức số nhiễu có tác dụng. "**Chép được**" nghĩa là R giống S. Hash nào không khác giữa các profile thì không chứng minh được gì.

| Lần chạy | Số nhiễu R = S | canvas | ảnh WebGL | audio | clientRects |
|---|---|---|---|---|---|
| Chrome 155, ẩn | có | có khác, **chép được** | có khác, **chép được** | cả 3 giống nhau | cả 3 giống nhau |
| Chrome 157, **hiện cửa sổ** | có | có khác, **chép được** | có khác, **chép được** | cả 3 giống nhau | cả 3 giống nhau |
| Chrome 157, ẩn, **`audio: '1'` mặc định** (sau khi sửa `createProfile`) | có | có khác, **chép được** | có khác, **chép được** | có khác, **chép được** (S 122.4989…, C 123.7672…) | cả 3 giống nhau |
| Chrome 157, ẩn (chạy trước, chưa có C) | có | R = S | R = S | R = S | R = S |
| Chrome 156, ẩn (phiên noise) | có | R = S | R = S | R = S | — |

- **Canvas và ảnh WebGL chép đúng ở cả ba bản 155, 156, 157 và ở cả hai chế độ.**
- **Audio phụ thuộc cài đặt `fingerprint_config.audio` lúc tạo, không phụ thuộc bản Chrome.** Phiên noise đo lại với Chrome 156: có `audio: '1'` thì có `audio_id` và audio chép được; không có thì giống 155 và 157. Profile tạo **không có** `audio: '1'` thì không có `audio_id`, và mọi profile ra cùng hash audio 124.04347776696522.
  - Vì vậy, từ 2026-11-15 **`createProfile` mặc định thêm `audio: '1'`** (chủ dự án chọn, trả lời trực tiếp ở phiên API). Muốn tắt thì truyền `audio: '0'`.
  - Tạo lại từ gói: nếu số nhiễu audio của nguồn là `null` (nguồn tắt audio), thì truyền `audio: '0'` để giữ đúng như nguồn.
  - `audio_id` cũng có thể âm (phiên noise gặp −852).
- **ClientRects**: hash giống nhau ở cả ba profile, kể cả khi hiện cửa sổ (1ebf2001966fbb). Phiên noise thử thêm `client_rects: '1'` ở chế độ ẩn, kết quả vẫn giống nhau. Chưa chứng minh được `client_rects_id` có tác dụng.
- `client_rects_id` có thể **âm** (đã gặp −938 và −2894), nên hàm ghi nhận số nguyên có dấu.
- Chưa đo: Chrome 155 ở chế độ hiện cửa sổ, máy khác.

## Client hints (uaData: platformVersion, architecture…)

`navigator.userAgentData.getHighEntropyValues()` của profile lấy từ `fingerprint_config.client_hints`. API không trả trường này, CLI `ads` bỏ nó. Không ghi thì profile dựng lại có `platformVersion` khác gốc.

- **Ghi (`writeClientHints(id, hints)`)**: cùng đường gọi thẳng `POST /api/v2/browser-profile/update` như số nhiễu (chủ dự án thêm `client_hints` vào ngoại lệ 2026-11-15, đã ghi trong `CLAUDE.md`). Thân lệnh chỉ gồm `profile_id` và `fingerprint_config.client_hints`. Có hiệu lực từ lần mở sau.
- `hints` gồm các khóa `platform`, `platform_version`, `architecture`, `model`, `mobile` (`'0'`/`'1'`), `wow64` (`'0'`/`'1'`), `bitness`, đều là chuỗi. `true`/`false` và số 32/64 được đổi sang chuỗi. Khóa `undefined`/`null` bị bỏ; khóa lạ bị từ chối (kể cả `ua_full_version`: phiên noise đo thấy không có tác dụng).
- **Năm khóa bắt buộc**: `platform`, `platform_version`, `architecture`, `model`, `mobile` (`REQUIRED_CLIENT_HINTS`). Thiếu khóa nào thì API trả "client_hints must have <khóa> field"; hàm từ chối trước, nêu hết các khóa thiếu. Chỉ `wow64` và `bitness` được bỏ. Chuỗi rỗng được nhận cho `model`, `architecture`, `bitness`.
- **Ghi là thay cả bộ, không gộp**: khóa không gửi không giữ giá trị lần ghi trước. Vì vậy luôn gửi đủ bảy khóa khi có.
- `clientHintsFromUaData(uaData)` đổi `uaData` mà probe đo được (object hoặc chuỗi JSON) sang đầu vào của `writeClientHints`.
- **Probe đo thêm `wow64`** (2026-11-15). Gói làm trước ngày này có `uaData` thiếu `wow64`: ghi thì bỏ `wow64` (API nhận), còn khi đối chiếu, chuỗi `uaData` của profile dựng lại có thêm khóa `wow64` mà gốc không có.
- Đọc từ máy: không làm. `uaData` của gốc đã có trong số đo fingerprint của gói. File `StaticConfig` trong thư mục dữ liệu có chứa client hints, nhưng cũng chứa user/password proxy và khóa ở dạng rõ.

**Đo 2026-11-15** (`npm run ads:hints`, Chrome 157, ẩn, một profile TEST qua proxy thử 13, xong thì xóa):

| Bước | Ghi | Trang thấy (platform / platform_version / architecture / model / mobile / wow64 / bitness) | UA, fullVersionList, số nhiễu |
|---|---|---|---|
| A | (chưa ghi) | Windows / 15.0.0 / x86 / "" / 0 / 0 / 64 | — |
| B | đủ 7 khóa, đổi 6 khóa | Windows / **19.0.0** / **arm** / **TestModel** / **1** / **1** / **32**: cả 7 khóa đúng như ghi | không đổi |
| C | chỉ 5 khóa bắt buộc, platform_version 17.0.0 | Windows / **17.0.0** / arm / TestModel / 1 / **0** / **64** | không đổi |
| D | đủ 7 khóa = giá trị của A | toàn bộ chuỗi `uaData` (gồm brands, fullVersionList) **bằng A** | không đổi |

- Bước C: `wow64` và `bitness` không gửi thì về `0` / `64`, trùng giá trị của A, nên chưa phân biệt được đó là mặc định hay giá trị ban đầu của profile.
- Dò khóa bắt buộc (cùng ngày, Chrome 157, chỉ gọi API, không mở): thiếu `platform`, `platform_version`, `architecture`, `model` hay `mobile` thì bị từ chối; thiếu `wow64` hay `bitness` thì nhận.
- Phiên noise đo trước đó (Chrome 156, ẩn): ghi `platform_version` 15.0.0 và 19.0.0 thì trang thấy đúng.
- Chưa đo: Chrome 155; hiện cửa sổ; máy khác; dựng lại từ gói thật (phiên noise sẽ chạy nghiệm thu 155/156/157).

## Ngôn ngữ (`fr-FR` leak)

`navigator.languages` của profile lấy từ `fingerprint_config.language` (mảng), `language_switch` và `page_language_switch`. CLI `ads` **bỏ ba trường này lúc create** (đo 2026-12-01), nên profile Windows mới tạo qua proxy VN bị AdsPower chèn `fr-FR`.

- **Ghi (`writeLanguages(id, { language, language_switch, page_language_switch })`)**: cùng đường gọi thẳng `POST /api/v2/browser-profile/update` như số nhiễu và client hints (chủ dự án thêm ba trường ngôn ngữ vào ngoại lệ 2026-12-01, đã ghi trong `CLAUDE.md`). Thân lệnh chỉ gồm `profile_id` và các trường ngôn ngữ đã cho, không có `browser_kernel_config`, nên nhân và UA giữ nguyên. Có hiệu lực từ lần mở sau.
- **Khóa đúng là `language`** (số ít), giá trị là **mảng** `["vi-VN","vi","en-US","en"]`; gửi `languages` (số nhiều) bị API bỏ qua (đo 2026-12-01). `language_switch` / `page_language_switch` là chuỗi `"0"`/`"1"` (`true`/`false` được đổi sang chuỗi). Trường `undefined`/`null` bị bỏ; khóa lạ bị từ chối; rỗng thì ném lỗi. Mảng `language` phải là tag BCP-47 hợp lệ, bỏ trùng, tối đa 20 tag. Code: `languagesForWrite` trong `languages.js`.
- `language_switch: '1'` = khớp ngôn ngữ theo IP (AdsPower chèn `fr-FR`). Đặt `language_switch: '0'` cùng một danh sách cố định để thay bằng danh sách sạch.

**Đo 2026-12-01** (`npm run ads:lang`, Chrome 155, ẩn, một profile TEST qua proxy VN, xong thì xóa; PASS):

| Bước | Ghi | `navigator.languages` | `fr-*`? |
|---|---|---|---|
| A | (mặc định sau create, CLI bỏ trường ngôn ngữ) | `vi-VN,vi,fr-FR,fr,en-US,en` | **có** |
| B | `language_switch: '1'` (khớp theo IP) | `vi-VN,vi,fr-FR,fr,en-US,en` | **có** |
| C | `language: ['vi-VN','vi','en-US','en']`, `language_switch: '0'`, `page_language_switch: '1'` | `vi-VN,vi,en-US,en` | **không** |

- `fr-FR` lộ **ngay ở mặc định** (A), không chỉ khi `language_switch:'1'`: tức AdsPower bật khớp-theo-IP sẵn. Danh sách cố định với `language_switch:'0'` (C) xóa sạch.
- Ghi `language` **không đụng** nhân/UA: Chrome major vẫn 155, `platform` vẫn `Win32`.
- Chưa đo: Chrome 156/157; hiện cửa sổ; proxy nước khác; profile thật; header `Accept-Language` (probe chỉ đọc `navigator.languages`).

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
| `createProfile(params, options?)` | (`get-kernel-list`) + `create-browser` | `{ profile_id, profile_no, chrome_version, kernel_pick, hardware_preset, host_os, screen_resolution, launch_args, languages, fingerprint_config }`; `kernel_pick` là `named`, `quota` hoặc `quota-test`; sáu trường cuối là `null` ở đường tạo lại từ gói. Mặc định `group_id: "0"`; **bắt buộc** `proxyid` hoặc `user_proxy_config`; profile `TEST*` không có proxy bị từ chối; bản Chrome theo luật 7. Profile mới: `options = { country \| languages (bắt buộc một trong hai), preset?, fresh? }`, xem mục "Profile mới" |
| `newProfileVersions()` | — (đọc file) | các bản Chrome luật 7 cho profile mới (tỉ lệ > 0) |
| `deleteFreshProfiles(ids)` / `isFresh(id)` | list + `delete-browser` | xóa thẳng profile tiến trình này vừa tạo rỗng mà trượt cổng; thiếu điều kiện thì `DELETE_REFUSED` |
| `ensureGroup(tên)` | `get-group-list` (+ `create-group`) | `{ group_id, created }` |
| `readBrowserProcess(id)` | đọc tiến trình | `{ seeds, switches: { scaleFactor, windowSize } }` của profile đang mở (Windows) |
| `testProxy(i?)` | — | `{ proxyid }` lấy từ `ADS_TEST_PROXY_IDS`; ném lỗi khi trống |
| `updateProfile(id, fields)` | `update-browser` | dữ liệu API; có `fingerprint_config` thì ném lỗi `UPDATE_FINGERPRINT_UNSUPPORTED` |
| `readNoiseSeeds(id, { open? })` | `get-browser-active` + đọc tiến trình | `{ canvas_id, webgl_image_id, audio_id, client_rects_id }`, mỗi trường là số hoặc `null`; profile phải đang mở trên máy này, trừ khi truyền `open: true` (khi đó mở ẩn, đọc, rồi đóng). Chỉ chạy trên Windows |
| `writeNoiseSeeds(id, seeds)` | **gọi thẳng** `POST /api/v2/browser-profile/update` | dữ liệu API; chỉ gửi bốn số nhiễu (trường `null` thì bỏ qua), không gửi gì khác; có hiệu lực từ lần mở sau |
| `writeClientHints(id, hints)` | **gọi thẳng** `POST /api/v2/browser-profile/update` | dữ liệu API; chỉ gửi `client_hints`. Bắt buộc `platform`, `platform_version`, `architecture`, `model`, `mobile`; `wow64`, `bitness` được bỏ. Ghi là thay cả bộ. Có hiệu lực từ lần mở sau |
| `writeLanguages(id, { language, language_switch, page_language_switch })` | **gọi thẳng** `POST /api/v2/browser-profile/update` | dữ liệu API; chỉ gửi ba trường ngôn ngữ (xem mục "Ngôn ngữ"). `language` là mảng tag; `language_switch`/`page_language_switch` là `"0"`/`"1"`. Sửa rò rỉ `fr-FR`. Có hiệu lực từ lần mở sau |
| `assertAccount(account)` | `get-opened-browser` (keyed) | ném lỗi nếu `account` (`'real'`/`'test'`) **không** phải tài khoản đang đăng nhập (hoặc key rỗng). Mỗi create/delete tự gọi trước khi đổi gì |
| `activeAccount()` | `get-opened-browser` (keyed) | `'real'` / `'test'` / `null`: thử lần lượt key thật rồi key TEST, tài khoản nào đáp code 0 |
| `clientHintsFromUaData(uaData)` | (không gọi API) | đầu vào cho `writeClientHints` từ `uaData` của probe |
| `getKernelSettings()` | — (đọc file) | `{ versions: [{ version, weight }], updated_at, is_default }` |
| `saveKernelSettings({ versions })` | `get-kernel-list` | danh sách đã lưu; sai thì ném `KernelVersionError` có `.code` |
| `kernelQuotaStatus()` | — (đọc file) | `{ versions, counted, used, share, chances }`: `counted` là số profile mới đã ghi sổ từ lần lưu danh sách gần nhất; `used` là số theo từng bản; `share` là tỉ lệ đặt (0..1); `chances` là xác suất của từng bản ở lần bốc tiếp theo (0..1), chỉ liệt kê bản có thể ra. Không còn `next`, vì bản chỉ biết lúc tạo |
| `chromeKernels({ refresh? })` | `get-kernel-list` | danh sách nhân Chrome `{ kernel_type, kernel, is_downloaded }` (lưu tạm 10 phút) |
| `assertChromeKernelDownloaded(version)` | `get-kernel-list` | không trả gì; nhân chưa tải thì ném `KernelVersionError` mã `NOT_DOWNLOADED` (chưa thấy thì hỏi lại một lần trước khi ném) |
| `openProfile(id, opts?)` | `open-browser` | `{ ws, selenium, debugPort, webdriver, raw }`; mặc định mở ẩn (`ADS_HEADLESS`) |
| `closeProfile(id)` | `close-browser` | dữ liệu API |
| `getActive(id)` | `get-browser-active` | `{ active, raw }` |
| `closeAndConfirm(id, { timeoutMs? })` | close + `get-browser-active` | `{ alreadyClosed, waitedMs }`; chờ tới khi Inactive (tối đa 15 s), quá hạn thì ném lỗi kèm `profileId` |
| `withProfile(id, fn, opts?)` | open → fn → `closeAndConfirm` | kết quả của `fn`. `fn` lỗi thì ném lại đúng lỗi đó; nếu lúc đó đóng cũng lỗi thì in `console.warn` và gắn vào `err.closeError`. `fn` chạy xong mà không đóng được thì ném lỗi đóng |
| `getCookies(id)` | `get-profile-cookies` | mảng cookie AdsPower đang lưu (không cần mở trình duyệt) |
| `getUA(ids)` / `getUAString(id)` | `get-profile-ua` | dữ liệu thô / chuỗi UA |
| `getProfileConfig(id)` | list + UA | `{ profile, fingerprint_config, user_proxy_config, ua }`; trường nào API không trả thì là `null` |
| `deleteProfiles(ids, { retire? })` | list + `delete-browser` | profile vào thùng rác 30 ngày. **Luật 1**: không có `retire` thì chỉ xóa profile tên bắt đầu bằng `TEST-` (gặp id khác hoặc không tìm thấy thì từ chối cả lô). `retire: { bundleFile }` chỉ dành cho luồng retire (`src/browser/session/lifecycle.js`): đúng một id, và lớp bọc tự kiểm file gói nằm trong `data/bundles/`, là gói của chính profile đó, chưa từng dùng để xóa (chưa có `deleted_at`), và có thư mục sao lưu dữ liệu trên đĩa. Từ chối thì ném lỗi `err.code = 'DELETE_REFUSED'` trước khi xóa |
| `deleteTestProfiles(ids)` | list + `delete-browser` | chỉ xóa profile có tên bắt đầu bằng `TEST-auto-xoa-duoc`, gặp profile khác thì từ chối cả lô (`DELETE_REFUSED`) |
| `call(command, params, { account? })` | bất kỳ | gọi thẳng một lệnh `ads` qua hàng đợi, với key của `account` (mặc định tài khoản của instance) |

Lỗi API ném ra `AdsCliError`, với `err.apiMessage` là thông điệp gốc của AdsPower.

**Ai đang dùng lớp bọc** (đổi chữ ký hàm nào thì báo phiên đó):
- `src/browser/session/`, `src/cli/` (phiên cookie): `getProfileConfig`, `getCookies`, `getUAString`, `createProfile` (đọc `chrome_version`, `kernel_pick`; CLI của họ báo lỗi khi `kernel_pick` khác `'named'`), `getKernelSettings().versions[].version`, `assertChromeKernelDownloaded`, `readNoiseSeeds`, `writeNoiseSeeds`, `writeClientHints` (import.js), `clientHintsFromUaData` + `CLIENT_HINT_FIELDS` (fingerprint.js, import thẳng từ `client-hints.js`), `deleteProfiles(…, { retire: { bundleFile } })` (lifecycle.js), `testProxy`, `withProfile`, `closeAndConfirm`, `deleteTestProfiles`, `PROJECT_ROOT`, `TEST_PREFIX`, `cdp.js`.
- `src/ui/` (phiên giao diện, `npm run ui`, 127.0.0.1:8790): `status`, `listProfiles`, `listGroups`, `getProfile`, `call('get-opened-browser')` (đọc `list[].user_id`), `openProfile`, `closeAndConfirm`, `getActive`, `deleteTestProfiles` (nút xóa của dashboard chỉ dành cho profile TEST), `testProxy`, `createProfile` (không nêu bản, để lớp bọc bốc theo tỉ lệ; **cần `UI_NEW_PROFILE_COUNTRY` trong `.env`** để biết nước của proxy, thiếu thì nút tạo báo lỗi), `getKernelSettings`, `saveKernelSettings`, `kernelQuotaStatus`, `chromeKernels`, `REQUIRED_CLIENT_HINTS` (bundles.js: gói có đủ năm khóa thì dựng lại ghi được client hints), có hay không có `writeClientHints` (qua `canWriteClientHints`). Dashboard dùng một đối tượng `AdsPower` duy nhất, nên hàng đợi giới hạn tốc độ áp dụng cho nó.

**Đổi 2026-12-01 (hai key, một cổng — xem mục "Hai tài khoản").** Tương thích ngược: các chữ ký cũ không đổi, chỉ thêm tùy chọn `{ account }` ở cuối (`call`, `listProfiles`, `chromeKernels`, `assertChromeKernelDownloaded`). Nhưng hành vi đổi theo tài khoản:
- `new AdsPower()` nay mặc định dùng tài khoản của `ADS_DEFAULT_ACCOUNT` (hiện là `test`). Phiên giao diện (`src/ui`) tạo `new AdsPower()` nên **sẽ chạy trên tài khoản TEST** tới khi đổi `ADS_DEFAULT_ACCOUNT=real` và điền `ADS_API_KEY` thật. Muốn ép rõ thì `new AdsPower({ account: 'test' | 'real' })`.
- `createProfile`, `deleteProfiles`, `deleteTestProfiles` nay tự gọi `assertAccount` trước khi đổi gì: nếu tài khoản cần (TEST cho `TEST`, thật cho còn lại) **không** phải tài khoản đang đăng nhập, hoặc key của nó rỗng, thì **ném lỗi rõ** trước khi tạo/xóa. Mỗi create/delete tốn thêm một lệnh keyed `get-opened-browser`.
- Script `TEST-` (ads:noise/hints/kernels/smoke/e2e/lang) nên tạo instance `{ account: 'test' }` (ads:lang đã làm vậy) hoặc dựa vào `ADS_DEFAULT_ACCOUNT=test`.

## Những điều cần biết (đọc từ mã nguồn CLI và đo trên máy)

- **CLI luôn thoát với mã 0**, kể cả khi lỗi. Kết quả in ra stdout (JSON của `response.data.data`), lỗi in ra stderr. `runner.js` dựa vào điều này: stdout có nội dung thì là thành công, không có thì đọc stderr làm lỗi. Dòng "Executing command: …, params: {}" bị bỏ đi; JSON được cắt từ **dòng** đầu tiên bắt đầu bằng `{` hoặc `[`, không phải từ ký tự `{` đầu tiên.
- **`get-browser-list` trả về bí mật ở dạng chữ thường**: `user_proxy_config.proxy_user`/`proxy_password`, và cả `password`/`fakey` của tài khoản. Không ghi kết quả list thô ra log hay file nằm trong git. Dữ liệu profile để trong `data/` (đã có trong `.gitignore`).
- **Không đọc lại được `fingerprint_config`** (đo trên API thật ngày 2026-11-14 bằng `npm run ads:fields`): `get-browser-list` trả về `category_id, created_time, fakey, fbcc_proxy_acc_id, group_id, group_name, ip, ip_country, ipchecker, last_open_time, name, password, platform, platform_account, profile_id, profile_no, profile_tags, remark, user_proxy_config, username`, không có `fingerprint_config`. Trong 38 trường của `fingerprint_config`, chỉ **`ua`** đọc lại được (qua `get-profile-ua`, mỗi item có `profile_id, profile_no, ua`). Proxy đọc được qua `user_proxy_config` (`proxy_soft, proxy_type, proxy_host, proxy_port, proxy_user, proxy_password, proxy_url`). `get-browser-active` chỉ trả `status`.
- **Cookie**: API trả về `{ cookies: "<chuỗi JSON>" }`. `getCookies()` đã parse sẵn thành mảng; mỗi cookie có các trường `domain, expires, httpOnly, name, path, sameSite, secure, session, value`.
- **Thời gian đo** (chuỗi thử 2026-11-14, không proxy): tạo 1,4 s, mở 2,0 s, chạy JS qua CDP 0,08 s, đóng 2,2 s, xóa 3,4 s; cả chuỗi khoảng 15 s. Profile bị xóa nằm trong thùng rác (`get-recycle-bin-list`).
- `create-browser` của CLI dùng schema `strict`: trường lạ bị từ chối (ví dụ `launch_args` chỉ có ở `update-browser`). Trường `cookie` thì được nhận. Khi thiếu `fingerprint_config`, hoặc có `fingerprint_config` mà thiếu `browser_kernel_config` (với cả `update-browser`), CLI tự điền `{ browser_kernel_config: { version: "latest", type: "chrome" } }`. Từ 2026-11-15 lớp bọc luôn gửi `ua_auto` (xem mục luật 7). Phiên cookie đo 2026-11-14:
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
- `fingerprint-probe.js` (không bắt buộc; việc đo fingerprint trong trình duyệt thuộc phiên cookie, phiên đó dùng hay bỏ tùy ý): biểu thức `FINGERPRINT_PROBE` đọc những gì website thấy được: UA, userAgentData (kể cả `wow64` từ 2026-11-15), ngôn ngữ, màn hình, múi giờ, và hash của canvas, webgl, webgl image, audio, font, clientRects, mediaDevices, voices. Chạy được qua Playwright `page.evaluate(FINGERPRINT_PROBE)` hoặc `evaluateInNewTab`. Nên đo trên trang https, vì `about:blank` không phải secure context nên sẽ thiếu userAgentData, deviceMemory và mediaDevices. Probe đã thử trên Edge headless (chưa thử trên AdsPower): hai lần đo trên cùng trình duyệt cho kết quả giống hệt.

## Scripts (`scripts/`)

| Lệnh | Việc |
|---|---|
| `npm run ads:inventory` | đếm profile và nhóm, chỉ đọc |
| `npm run ads:smoke` | tạo profile thử → mở → chạy JS qua CDP → đóng → xóa |
| `npm run ads:e2e -- [--bulk=300]` | chạy đầu-cuối luồng chuyển profile của phiên cookie (`src/cli` export → xóa → import → verify) trên profile TEST, so cookie qua từng chặng và so fingerprint nguồn với bản dựng lại. Báo cáo không chứa giá trị cookie, lưu ở `out/` |
| `npm run ads:kernels -- [--versions=155,156]` | với mỗi bản trong danh sách nhân: tạo 1 profile TEST (nêu bản, không ghi sổ đếm), mở ẩn qua proxy thử, kiểm UA, `fullVersionList`, CDP và `Last Version` cùng bản, rồi xóa. Báo cáo lưu ở `out/` |
| `npm run ads:quota -- [--runs=10,20] [--trials=10000] [--mix=157:5,156:3,155:2]` | không gọi API, không tạo profile, không đụng sổ thật: mô phỏng cách bốc bản cho profile mới (danh sách đã lưu, hoặc `--mix`). In một dãy ví dụ, rồi chạy lặp `--trials` lần để kiểm: số đếm khớp đúng khi tỉ lệ nhân số profile ra số nguyên, không lúc nào lệch từ 2 profile trở lên, và thứ tự có thay đổi. Đo 2026-11-15: 10 profile ra 5/3/2 trong 100% số lần (421 thứ tự khác nhau), 20 profile ra 10/6/4 trong 100%, lệch lớn nhất 1,5 |
| `npm run ads:noise -- [--version=155] [--show] [--probe-update]` | tạo 3 profile TEST cùng bản Chrome: S (nguồn), C (đối chứng), R (ghi số nhiễu của S). Mở từng cái để đọc số nhiễu và hash canvas / ảnh WebGL / audio / clientRects. Với mỗi hash, báo nó có khác giữa các profile không (C so với S) và có chép được không (R so với S). Xong thì xóa cả ba. `--probe-update` thử thêm `updateProfile` với `fingerprint_config`. Báo cáo lưu ở `out/` |
| `npm run ads:hints -- [--version=155] [--show]` | một profile TEST, bốn lần mở: A đo `uaData` gốc; B ghi đủ 7 khóa (đổi 6) và kiểm từng khóa; C ghi 5 khóa bắt buộc, ghi nhận `wow64`/`bitness` thành gì; D ghi lại giá trị A và kiểm cả chuỗi `uaData` bằng A. Lần nào cũng kiểm UA, fullVersionList, số nhiễu không đổi. Xong thì xóa. Báo cáo lưu ở `out/` |
| `npm run ads:lang -- [--version=155] [--show]` | một profile TEST (tài khoản TEST, proxy VN), ba lần mở: A đo `navigator.languages` mặc định; B ghi `language_switch:'1'` (khớp theo IP) → đo lại; C ghi danh sách sạch `['vi-VN','vi','en-US','en']` + `language_switch:'0'` → đo lại. PASS khi C đúng danh sách và không còn `fr-*`, UA/nhân không đổi. Xong thì xóa. Báo cáo lưu ở `out/` |
| `npm run ads:verify -- [--count 3] [--plan key,key] [--country vn]` | tạo rỗng → kiểm bằng cổng đầy đủ → xóa thẳng → cái tiếp, kèm một profile đối chứng tắt nhiễu |
| `npm run ads:batch` / `npm run ads:batch-e2e -- [--show]` | tạo cả lô từ file mẫu / thử đầu-cuối luồng đó; hai bước hiện cửa sổ (S6d, S13) chỉ chạy khi có `--show` |
| `npm run ads:gate-measure -- [--only a,b]` | đo từng cài đặt, một profile mỗi ca; ca nào phải qua hay phải trượt cổng thì kiểm luôn |
| `npm run ads:presets -- [--country=VN]` | một máy mẫu và danh sách ngôn ngữ, so với cái trang thấy |
| `npm run ads:screen` | **hiện cửa sổ**: `launch_args` lưu sẵn / truyền lúc mở / gỡ ra |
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

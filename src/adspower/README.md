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

## Phiên bản Chrome khi tạo profile (luật 7)

Chủ dự án yêu cầu (2026-11-15): bản Chrome trong UA phải bằng bản nhân, và chỉ dùng các bản trong danh sách bản nhân kèm tỉ lệ. `createProfile()` tự ép điều này; người gọi không cần tự ghép UA với nhân. `updateProfile()` từ chối mọi `fingerprint_config` (xem bên dưới).

**Cách ghim nhân.** CLI 2.1.5 (bản mới nhất trên npm, kiểm 2026-11-15) chỉ nhận `browser_kernel_config.version` tới Chrome 144, cộng thêm `ua_auto` và `latest`, nên **không gửi được số 155/156/157**. Vì vậy lớp bọc luôn gửi `ua_auto` (AdsPower chạy nhân cùng bản với UA) và ghim bản của UA: giữ `ua` nếu người gọi đưa, hoặc đặt `random_ua.ua_version = ["<bản>"]`. Lớp bọc không bao giờ gửi `latest`, và lời gọi nào nhờ "latest" thì bị từ chối.

**Danh sách và tỉ lệ** nằm trong `data/kernel-settings.json` (git-ignored, mỗi máy một danh sách vì nhân tải về theo máy). Chưa lưu lần nào thì dùng mặc định **157 : 156 : 155 = 5 : 3 : 2**. Đọc bằng `getKernelSettings()`, ghi bằng `saveKernelSettings({ versions })`; dashboard là nơi sửa, không sửa tay. Quy tắc khi lưu:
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
  - Muốn chép số nhiễu thì dùng `writeNoiseSeeds`. Muốn đổi trường khác của fingerprint thì tạo lại profile.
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

## Cấu hình phần cứng đồng bộ cho profile mới (hardware presets)

`createProfile` chỉ cho **profile mới** (không nêu bản Chrome) tự bốc **một cỗ máy Windows đồng bộ** rồi ghim cả bộ vào `fingerprint_config`: GPU (`webgl` + `webgl_config`), số nhân CPU (`hardware_concurrency`) và RAM (`device_memory`) đi cùng nhau. Trước đây AdsPower bốc GPU và số nhân **độc lập**, nên profile ra những cặp vô lý.

- **Vì sao.** Đo 2026-12-01 (3 profile TEST, Chrome 155, ẩn, proxy VN): một profile mới ra `hardwareConcurrency=4` + WebGL `NVIDIA GeForce RTX 2070` — máy có RTX 2070 không bao giờ chỉ 4 nhân. AdsPower cũng bốc tên GPU ngẫu nhiên theo từng profile (không lộ GPU thật của máy).
- **Bảng mẫu** ở `hardware-presets.js` (`WINDOWS_PRESETS`). Mỗi mẫu: GPU ↔ số nhân hợp lý, `device_memory` luôn `"8"` (W3C chặn trên ở 8), `hardware_concurrency` nằm trong `{2,4,6,8,16,32}` (ràng buộc của CLI; **12 — 6 nhân 12 luồng, phổ biến nhất — không gửi được**, nên desktop phổ thông dùng 8). Chuỗi renderer theo đúng định dạng hai chuỗi AdsPower sinh ra đã đo (RTX 2070 `0x00001F14`, Intel Arc 140T `0x00007D51`): `ANGLE (<vendor>, <model> (0x<8 hex>) Direct3D11 vs_5_0 ps_5_0, D3D11)`.
- **Cách bốc** (`pickPreset`): ngẫu nhiên có trọng số, **độc lập từng profile** — cố ý KHÔNG cân bằng theo tỉ lệ như bản nhân (một tỉ lệ cố định giữa các profile tự nó thành dấu vết). Trọng số chỉ nghiêng về máy phổ biến (laptop GPU tích hợp).
- **Người gọi luôn thắng.** Trường nào người gọi đã đặt trong `fingerprint_config` thì giữ nguyên; preset chỉ điền trường còn trống. Đường **tạo lại từ gói** (có nêu bản) giữ đúng phần cứng của nguồn và **không bị đụng tới**. Preset không bao giờ đặt nhân/UA (luật 7 nguyên vẹn).
- `createProfile` trả thêm `hardware_preset` = khóa mẫu đã bốc (`null` ở đường tạo lại từ gói).

**Đo 2026-12-01** (`node scripts/adspower-hardware-presets.mjs`, profile TEST, ẩn, proxy thử 13, tạo xong xóa ngay — sổ đếm không bị đụng vì `quota-test`). Trình duyệt thấy đúng bộ preset đã bốc, nguyên văn cả mã thiết bị:

| Preset | nhân (đo) | WebGL renderer (đo = preset, nguyên văn) |
|---|---|---|
| `amd_rx_6600` | 8 | `ANGLE (AMD, AMD Radeon RX 6600 (0x000073FF) Direct3D11 vs_5_0 ps_5_0, D3D11)` |
| `mid_rtx_3060` | 8 | `ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002503) Direct3D11 vs_5_0 ps_5_0, D3D11)` |
| `office_intel_uhd` | 4 | `ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)` |
| `mainstream_iris_xe` | 8 | `ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)` |
| `high_rtx_4070` | 16 | `ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 (0x00002786) ...)` — **chưa bốc trúng khi đo** (trọng số 1), cùng định dạng đã chứng minh |

- `deviceMemory` luôn ra `8`, `webgl vendor` luôn khớp (`Google Inc. (AMD/Intel/NVIDIA)`).
- **Mã thiết bị (hex).** Hai chuỗi RTX 2070 / Arc 140T là do AdsPower sinh (đã đo, dùng lại được). Hex của 5 mẫu trên lấy từ cơ sở dữ liệu PCI công khai, **chưa đo riêng từ AdsPower trên máy này**; nhưng 4/5 mẫu đã qua đo ở trên, trình duyệt trả lại **nguyên văn** chuỗi ta đặt (kể cả AMD, định dạng ít chắc nhất). Chuỗi của RTX 4070 chưa bốc trúng khi đo nhưng dùng đúng định dạng và mã AD104 thật `0x2786`.

### Language pin — bỏ `fr-FR` (chủ dự án duyệt 2026-12-01: "Fix fr-FR qua API")

Đo 2026-12-01: `navigator.languages` trên proxy VN bị chèn `fr-FR,fr` (không khớp IP/múi giờ). `createProfile(params, { country: 'VN' })` (hoặc `{ languages: [...] }`) nay ghim một mảng ngôn ngữ sạch theo quốc gia, **tùy chọn, mặc định tắt**: không truyền `country`/`languages` thì các trường ngôn ngữ để nguyên như AdsPower (không đoán theo proxy).

**Cách chạy.** CLI `ads` không ghim được ngôn ngữ lúc create (đo: pin qua create không có tác dụng), nên mảng sạch được ghi **sau khi create, trước lần mở đầu** bằng `writeLanguages` — **gọi thẳng Local API** `POST /api/v2/browser-profile/update`, đúng mẫu `writeNoiseSeeds` đã được duyệt. `createProfile` tự gọi `writeLanguages` ở đường profile mới khi có `country`/`languages`. Ngoại lệ gọi thẳng Local API trong `CLAUDE.md` (hiện chỉ ghi cho số nhiễu) nay còn dùng cho các trường ngôn ngữ — cần cập nhật ghi chú đó (phiên điều phối giữ `CLAUDE.md`).

**Gotcha đã đo.** Trường của AdsPower là **`language`** (số ít), không phải `languages` (số nhiều, tên thuộc tính JS). Gửi `languages` thì API bỏ qua (ra `en-US,en`). `languageFields` nhận tham số `languages` cho dễ đọc nhưng xuất khóa `language`. Bật `language_switch: '0'` (không suy ngôn ngữ theo IP) là thứ chặn `fr-FR`.

**Đo 2026-12-01** (2 profile TEST VN, ẩn, proxy thử, tạo xong xóa ngay), trước/sau:

| | `navigator.languages` |
|---|---|
| Trước (không pin) | `vi-VN,vi,fr-FR,fr,en-US,en` |
| Sau (`{ country: 'VN' }`) | `vi-VN,vi,en-US,en` — **sạch, hết `fr-FR`** |

**Câu hỏi còn mở.** Lấy quốc gia của proxy lúc tạo một cách đáng tin: `createProfile` không được truyền vào, và API không trả quốc gia khi tắt `proxy_detection`. Vì vậy pin chỉ nhận `country`/`languages` do người gọi truyền; tự suy từ IP ra ngoài của proxy cần một bước tra cứu nữa (ngoài phạm vi). Bảng `COUNTRY_LANGUAGES` hiện có: VN, US, GB, CA, AU, FR, DE, ES, IT, NL, JP, KR, TH, ID, PH, BR, RU, IN.

## Profile mới "sạch" + cổng verify (Windows)

Chưng cất PHƯƠNG PHÁP từ một bộ script batch tham khảo (viết cho host Apple Silicon Mac), rồi áp **preset Windows** cho host này. Copy cách làm, **không copy giá trị Apple** (canvas của guide chỉ tất định trên Apple Silicon; trên Windows GPU-2D đọc canvas **không tất định** kể cả Chrome thật — đã đo — nên KHÔNG phải tín hiệu bắt bot ở đây).

**Mặc định của profile mới (chủ dự án chốt "config E", 2026-12-01: "tôi cần bật nhiễu, không thể dùng dữ liệu máy thật").** Chỉ áp cho **profile mới** (không nêu bản Chrome); đường tạo lại từ gói giữ nguyên cấu hình nguồn. Người gọi đặt gì thì giữ nấy.
- **Nhiễu BẬT**: `canvas`, `webgl_image`, `client_rects`, `audio` đều mặc định `'1'` — mỗi profile có số nhiễu riêng, nên hash canvas/ảnh WebGL/audio **không bằng** hash máy thật.
- **`webrtc: 'forward'`** (giá trị của baseline tham khảo đã chứng minh, và luật dự án): ứng viên WebRTC công khai là IP ra ngoài của proxy, không lộ IP máy, mà vẫn có ứng viên (khác `'disabled'` — không ứng viên nào, tự nó là dấu vết). Nhánh trước từng dùng `'proxy'`; cả hai đều giấu IP máy, `'forward'` khớp baseline.
- **`screen_resolution`** ghim theo form của preset (laptop/desktop), nên mở ẩn không ra `800×600` mặc định (dấu vết headless).
- timezone/geo theo IP là **mặc định của Local API** (đo: `automatic_timezone`/`location_switch` → Asia/Saigon/Hà Nội trên proxy VN), language sạch qua `writeLanguages` (bỏ `fr-FR`).

**Kế hoạch batch chống trùng liền kề (`generateHardwarePlan`).** Khác `pickPreset` (bốc độc lập từng profile), hàm này lập kế hoạch cho **cả một lô** tạo liền nhau: giữ đúng tỉ lệ trọng số của lô (largest-remainder) **và** đảm bảo **không hai profile liền nhau cùng một cỗ máy** (GPU+nhân) — một tương quan chéo profile dễ bị bắt. Thuần, nhận `random` để test tất định.

**Cổng verify Windows (`fingerprint-verify.js`), chưng cất từ `validateProbe` của script tham khảo, sửa cho Windows:**

| Kiểm | Apple (tham khảo) | **Windows (ở đây)** |
|---|---|---|
| architecture | `=== 'arm'`, diệt `x86` | **`=== 'x86'` + bitness `'64'`** — máy Windows x64 thật báo đúng vậy; `arm`/32-bit mới là roll xấu cần diệt |
| determinism canvas | `diff1b===0` & `sameUrl` | **BỎ** (GPU-2D Windows không tất định kể cả Chrome thật — đã đo) |
| webgpu | `=== 'apple'` | **BỎ** (không check apple) |
| nhân / RAM / renderer | khớp SKU | giữ: `hardware_concurrency===preset`, `device_memory===8`, WebGL renderer === GPU đã khai |
| chống trùng | hash canvas/audio probe | **dedup theo SỐ NHIỄU** (`canvas_id`/`audio_id` — ổn định mỗi profile; hash probe wobble vì GPU-2D) |

Chrome major phải `=== 155` (luật 7). Profile fail (vd roll `x86`→khác) bị **xóa rồi tạo lại** tới `--retries`.

**Chứng minh "sạch + không trùng" KHÔNG cần Chrome thật** (luật chủ dự án): tạo thêm 1 profile đối chứng **nhiễu TẮT** (`canvas/webgl_image = 0`) — trên máy này nó ra đúng hash canvas/ảnh WebGL **máy thật** (đã đo). Mọi profile nhiễu-BẬT phải khác nó.

**Đo thật 2026-12-01** (`node scripts/adspower-create-verified.mjs --count 3 --retries 3`, host win32, ẩn, proxy thử, Chrome 155, tạo→probe→verify→xóa tuần tự vì chỉ 1 chỗ trống; tất cả PASS):

| # | preset | arch | nhân | RAM | WebGL renderer (đo) | canvas_id | audio_id | hash canvas |
|---|---|---|---|---|---|---|---|---|
| ĐC | (nhiễu TẮT = máy thật) | x86/64 | — | — | — | — | — | `8468886dca6f` |
| 1 | `office_intel_uhd` | x86/64 | 4 | 8 | Intel(R) UHD Graphics 620 | 9389 | −486 | `d03362016d9` |
| 2 | `mainstream_iris_xe` | x86/64 | 8 | 8 | Intel(R) Iris(R) Xe Graphics | 5568 | 80 | `1cfc2db6009` |
| 3 | `mid_rtx_3060` | x86/64 | 8 | 8 | NVIDIA GeForce RTX 3060 | 1547 | 1776 | `4af628c733d` |

- Kế hoạch (chống trùng liền kề): `office_intel_uhd → mainstream_iris_xe → mid_rtx_3060` (3 máy khác nhau).
- **GPU↔nhân hợp lý** (UHD 620 4 nhân, Iris Xe 8 nhân, RTX 3060 8 nhân), `device_memory` luôn 8 (không ra 16/32 của máy thật), renderer đo **nguyên văn** = preset.
- **Chống trùng**: `canvas_id` và `audio_id` **đều khác nhau** (không hai profile trùng số nhiễu); hash canvas/ảnh WebGL cũng khác nhau và **không cái nào bằng hash đối chứng (máy thật)**.
- Calibration (`--count 1`): xác nhận Windows báo `architecture='x86'`, `bitness='64'` — nên **gate `architecture!=='x86'` kiểu Apple sẽ loại nhầm MỌI profile Windows hợp lệ**; cổng này gate đúng chiều Windows.
- Lần chạy này cả 3 PASS ngay lần đầu (AdsPower không roll xấu), nên đường **xóa+tạo lại** được bao bởi unit test (`node --test`), chưa kích hoạt live.

## Tạo hàng loạt có cổng kiểm, tự nhận Windows / Mac (`npm run ads:batch`)

Nguồn: bộ hướng dẫn "AdsPower脚本" (2026-11-30, viết cho Mac chip Apple). Mọi mục của hướng dẫn đã được làm ở đây; mục nào khác giữa hai hệ điều hành thì tách riêng. **Phần Windows đo trên máy này 2026-12-01. Phần Mac chỉ có unit test, chưa chạy trên máy Mac nào.**

```
node scripts/adspower-batch-create.mjs <mẫu.xlsx|.csv|.tsv> "<nhóm>" ["ghi chú nhóm"] [tùy chọn]
  --dry-run   --limit N   --offset M   --concurrency N (mặc định 8, không vượt số chỗ trống)
  --max-retries N (10)   --noise-mode batch|clean   --country vn   --no-verify   --headed
  --allow-duplicate-names   --report <đường dẫn> (mặc định out/batch/<tên mẫu>.report.json)
```

### Nhận diện máy khi chạy (`host-os.js`)

| Máy đang chạy | Profile được tạo | Bảng máy mẫu |
|---|---|---|
| Windows x64 | PC Windows (`architecture` x86, 64-bit) | 5 máy (`WINDOWS_PRESETS`) |
| macOS chip Apple (arm64) | Mac chip Apple (`architecture` arm) | 14 máy (`MAC_PRESETS`) |
| Khác (Mac Intel, Windows ARM, Linux) | từ chối, lỗi `UNSUPPORTED_HOST` | không có |

Không có tùy chọn chọn hệ điều hành bằng tay (`--os` chỉ dùng với `--dry-run`). Lý do, đo 2026-12-01: tạo profile "Mac M3" trên máy Windows này ra `architecture` x86, màn hình 800x600, có cả font Windows lẫn font Mac, giọng đọc Microsoft.

### Thứ tự mỗi profile (thứ tự này là điều kiện để được xóa thẳng)

1. Tạo **rỗng**: không cookie, mật khẩu, 2FA, tabs, platform, username (`createProfile(..., { fresh: true })`).
2. Mở ẩn, đo trên `http://localhost:<cổng>` (trang do tool tự dựng, không gọi ra ngoài), đóng.
3. Cổng kiểm theo hệ điều hành của máy.
4. Trượt: `deleteFreshProfiles` xóa thẳng rồi tạo lại (tối đa `--max-retries`). Qua: lúc này mới ghi tabs / cookie / tài khoản.

`deleteFreshProfiles` chỉ xóa profile mà **chính tiến trình này** vừa tạo rỗng và chưa ghi gì vào; gặp profile khác, profile đã `updateProfile`, profile đã được mở bằng lệnh mở nào khác ngoài lần mở của cổng, hay profile bị đổi tên thì từ chối cả lô (`DELETE_REFUSED`). Profile trượt cổng mà xóa không được thì ghi `leftover`, dòng đó không tạo lại (tránh hai profile trùng tên). Với `--headed`, cửa sổ kiểm hiện ra vài giây và profile vẫn được coi là rỗng: đừng gõ gì vào cửa sổ đó. Tool khởi động lại thì danh sách đó trống, profile còn sót không bị xóa ở đây.

### Mặc định của profile mới (`new-profile-defaults.js`)

| Trường | Windows | Mac | Lý do |
|---|---|---|---|
| GPU, số nhân, RAM 8, WebGPU | theo máy mẫu | theo máy mẫu | một máy thật |
| Phiên bản hệ điều hành | CLI tự điền theo máy | danh sách macOS của chip | chip và macOS phải khớp |
| `screen_resolution` | `none` | `none` | xem bảng màn hình bên dưới |
| `webrtc` | `forward` | `forward` | chủ dự án 2026-12-01 |
| `canvas`, `webgl_image`, `client_rects`, `audio` | 1 | 1 | bật nhiễu |
| `speech_switch` | 0 | 0 | xem bảng giọng đọc |
| `media_devices`, `mac_address_config.model`, `device_name_switch` | 1 | 1 | theo hướng dẫn |

### Cổng kiểm (`fingerprint-verify.js`)

| Kiểm | Windows | Mac |
|---|---|---|
| Phiên bản | UA = UA-CH = nhân | như Windows |
| Kiến trúc | x86 / 64 | arm / 64 |
| Tên hệ điều hành | `Windows`, `Win32`, `Windows NT 10.0` | `macOS`, `MacIntel`, `Macintosh` |
| Bản hệ điều hành | `platformVersion` 1-10 (Win 10) hoặc >= 13 (Win 11) | >= bản macOS đầu tiên của chip |
| Số nhân, RAM | = máy mẫu, = 8 | như Windows |
| GPU WebGL | đúng chuỗi D3D11 của máy mẫu | chứa đúng tên chip |
| GPU WebGL (hãng) | đúng chuỗi hãng của máy mẫu | như Windows |
| GPU WebGPU | hãng = hãng của máy mẫu; kiến trúc khớp ở 3 máy đã đo | hãng = apple |
| Màn hình | CSS = JS, cửa sổ nằm trong màn hình, kích thước và tỉ lệ = màn hình máy | mở ẩn: chỉ CSS = JS (như hướng dẫn gốc); hiện cửa sổ: thêm cửa sổ nằm trong màn hình và `availTop` > 0 |
| Canvas ổn định | **chỉ báo, không loại** | **loại** nếu `diff1b` khác 0 hoặc `sameUrl` sai |
| Audio ổn định | hai lần ra bằng nhau | như Windows |
| Giọng đọc | có ít nhất 1 giọng cục bộ | khác 67 giọng |
| Font | có font Windows, không có font riêng của Mac | ngược lại |
| Ngôn ngữ | đúng danh sách đã ghim khi dòng có mã nước; không có mã nước thì chỉ báo | như Windows |
| Không trùng thiết bị | theo số nhiễu canvas / audio | theo hash canvas / giá trị audio |

### Số đo trên máy Windows này (2026-12-01, Chrome 155, profile `TEST-`, `npm run ads:gate-measure`)

Màn hình máy: 2880x1800, phóng 125 % (2304x1440 điểm CSS).

| `screen_resolution` | Mở | Trang thấy | CSS = JS | Cửa sổ vừa màn hình | Kết luận |
|---|---|---|---|---|---|
| ghim `1920_1080` | ẩn | 1920x1080, tỉ lệ 1 | có | có | khớp |
| ghim `1920_1080` | **hiện** | 1536x864, tỉ lệ 1.25 | **không** | **không** (1906) | lộ 3 chỗ |
| `random` | hiện | 1228x691 | không | không | lộ |
| `none` | hiện | 2304x1440, tỉ lệ 1.25 | có | có | khớp |
| `none` | ẩn | 800x600 | có | không | màn hình mặc định của chế độ ẩn |
| `none` + `--screen-info` | ẩn | 2304x1440, tỉ lệ 1.25 | có | có | khớp, giống lúc hiện |

Vì vậy profile mới dùng `none`, và mỗi lần mở ẩn tool truyền `--screen-info` của màn hình máy (`host-screen.js`). Cái giá: mọi profile trên máy này báo cùng kích thước màn hình của máy. **Phiên khác mở ẩn profile mới mà không truyền tham số này sẽ ra 800x600.**

| Giọng đọc | Số giọng | Giọng cục bộ | Ba giọng Microsoft |
|---|---|---|---|
| `speech_switch` 1 hoặc không đặt (6 profile) | 22 | 0 | mỗi profile một bộ khác (Zhiwei/Zofia/Zuri, Sapna/Shruti/Siti, ...) |
| `speech_switch` 0 (13 profile) | 22 | 3 | David / Mark / Zira (giọng thật của máy) |

| Máy mẫu | WebGPU hãng / kiến trúc | Khớp WebGL |
|---|---|---|
| Intel Iris Xe | intel / gen-12lp | có |
| NVIDIA RTX 3060 | nvidia / ampere | có |
| AMD RX 6600 | amd / rdna-2 | có |
| Iris Xe + `webgpu_switch` 2 ("thật") | intel / xe-lpg | không: lộ GPU thật của máy |

| Số đo khác | Giá trị |
|---|---|
| Canvas đọc lại, bật nhiễu (18 profile, ẩn và hiện) | `diff1b` 4, `sameUrl` sai |
| Canvas đọc lại, **tắt** nhiễu (1 profile) | `diff1b` 4, `sameUrl` sai, `decodedDiff` 0 |
| Audio hai lần liên tiếp (19 profile) | bằng nhau cả 19 |
| Số nhân AdsPower nhận | 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 32, 64 (đo 10, 12, 24 ra đúng; 14 bị từ chối) |
| Tabs ghi bằng `update-browser` | mở hiện: ra đủ 2 tab; mở ẩn: không mở tab nào (ghi lúc tạo cũng vậy) |
| `media_devices` / MAC / tên máy | API nhận; trang vẫn thấy 1 mic, 1 loa, 1 camera; MAC và tên máy không đọc được từ trang |

### Chạy lại sau khi bị ngắt

Tạo profile có hai pha (tạo rỗng, rồi kiểm và ghi dữ liệu), nên tên đã có trong nhóm chỉ được coi là xong khi **mọi profile mang tên đó** đều có bản ghi `ok` trong báo cáo (so theo mã profile, vì tên có thể bị dùng lại). Còn lại thì in `INCOMPLETE`, không bỏ qua im lặng và không tự xóa (danh sách profile rỗng mất khi tool khởi động lại): người dùng kiểm rồi `retire` hoặc làm nốt bằng tay.

| Mã thoát | Nghĩa |
|---|---|
| 0 | xong hết |
| 2 | có dòng thất bại, ghi dữ liệu thất bại (`fill_failed`), hoặc còn profile trượt cổng chưa xóa được (`leftover`) |
| 3 | dừng sớm (hết chỗ trống, hoặc 6 lần lỗi tạo / mở / trượt cổng liên tiếp mà chưa cái nào qua) hoặc có `INCOMPLETE` |

### Giới hạn đã biết về độ khớp

- Màn hình, tỉ lệ phóng và thanh tác vụ là của máy đang chạy, giống nhau ở mọi profile, không theo máy mẫu (máy bàn RTX cũng báo màn hình laptop này).
- Giọng đọc là giọng của máy (David / Mark / Zira) với mọi nước.
- Kiến trúc WebGPU chỉ kiểm ở 3 máy mẫu đã đo (Iris Xe, RTX 3060, RX 6600); UHD 620 và RTX 4070 chưa đo.
- Múi giờ và số thiết bị media chỉ ghi vào báo cáo, không kiểm.
- RTX 3060 và RX 6600 vẫn để 8 luồng (đặt từ lúc tưởng không dùng được 12).

### Thử đầu-cuối (`npm run ads:batch-e2e`)

Chạy trên profile `TEST-`, cần 1 chỗ trống, tự xóa hết. Để lại một nhóm rỗng `TEST-batch-e2e` (CLI không có lệnh xóa nhóm). Các bước: chạy khô, kế hoạch cho hệ kia, từ chối tạo máy hệ kia, dòng không proxy, chế độ `clean`, tạo + kiểm + ghi dữ liệu, đọc lại cookie và tab, hết chỗ trống, chạy lại bỏ qua tên đã có, ép trượt cổng để xóa thẳng và tạo lại, mẫu `.xlsx`, `--no-verify`, `--headed`, chốt xóa.

### Chưa đo

- Mọi thứ trên máy Mac (bảng máy Mac và cột Mac của cổng lấy từ hướng dẫn gốc).
- Chạy song song nhiều profile một đợt: máy này chỉ còn 1 chỗ trống nên mỗi đợt 1 profile.
- Profile thật: mọi lần chạy đều dùng profile `TEST-`.
- Máy Windows có nhiều màn hình khác độ phân giải (`readHostScreen` sẽ báo lỗi thay vì đoán).

## Số nhiễu canvas / ảnh WebGL / audio / ClientRects

Mỗi profile có bốn số nguyên quyết định nhiễu: `canvas_id`, `webgl_image_id`, `audio_id`, `client_rects_id`. API không trả bốn số này. Phiên "Canvas/WebGL/audio noise" đã tìm ra cách đọc và cách ghi (đo 2026-11-15).

- **Đọc (`readNoiseSeeds`)**: AdsPower truyền fingerprint cho trình duyệt qua tham số khởi động `--extended-parameters`. Đó là base64 của một JSON, viết bằng bảng chữ cái đã hoán vị. Hàm đọc dòng lệnh của tiến trình `SunBrowser.exe` chính của profile (Win32_Process qua PowerShell), giải mã, rồi **chỉ trả bốn số**. JSON đó còn chứa user và password của proxy ở dạng chữ thường, nên dòng lệnh và JSON không bao giờ được in, trả về hay lưu lại.
- **Ghi (`writeNoiseSeeds`)**: CLI `ads` bỏ các trường `fingerprint_config` mà nó không biết, còn `create-browser` nhận bốn trường này rồi bỏ qua. Vì vậy phải tạo profile trước, rồi ghi bằng `POST /api/v2/browser-profile/update`, gọi **thẳng** Local API. Đây là **ngoại lệ duy nhất** của luật "không tự viết client HTTP": chủ dự án duyệt 2026-11-15 (trả lời trực tiếp ở phiên API), và đã ghi trong `CLAUDE.md`. Lệnh vẫn đi qua hàng đợi giới hạn tốc độ. Key gửi trong header `Authorization`, chỉ tới `127.0.0.1`. Thân lệnh chỉ gồm `profile_id` và bốn số, không có `browser_kernel_config`, nên nhân và UA giữ nguyên.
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
  - Làm như vậy thì bốn số nhiễu, canvas, ảnh WebGL và audio đều khớp, và localStorage vẫn còn. Code nằm ở `isLauncherFile` / `restoreCacheIntoNew` trong `src/session/cache.js`.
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
| `createProfile(params, options?)` | (`get-kernel-list`) + `create-browser` | `{ profile_id, profile_no, chrome_version, kernel_pick, hardware_preset }`, với `kernel_pick` là `named`, `quota` hoặc `quota-test` và `hardware_preset` là khóa preset đã bốc (`null` ở đường tạo lại từ gói); mặc định `group_id: "0"`; **bắt buộc** `proxyid` hoặc `user_proxy_config`; profile `TEST*` không có proxy bị từ chối; bản Chrome theo luật 7 (xem mục trên). **Profile mới** (không nêu bản) tự ghim **preset phần cứng đồng bộ**, **nhiễu BẬT** (`canvas`/`webgl_image`/`client_rects`/`audio = '1'`, config E), `webrtc: 'forward'`, `screen_resolution` theo form — người gọi đặt gì thì giữ nấy (xem "Profile mới sạch"). `options = { preset?, country?, languages?, autoLanguageFromProxy? }`: `preset` ép một cỗ máy cụ thể (từ `generateHardwarePlan`); language pin ghi bằng `writeLanguages` sau create |
| `testProxy(i?)` | — | `{ proxyid }` lấy từ `ADS_TEST_PROXY_IDS`; ném lỗi khi trống |
| `updateProfile(id, fields)` | `update-browser` | dữ liệu API; có `fingerprint_config` thì ném lỗi `UPDATE_FINGERPRINT_UNSUPPORTED` |
| `readNoiseSeeds(id, { open? })` | `get-browser-active` + đọc tiến trình | `{ canvas_id, webgl_image_id, audio_id, client_rects_id }`, mỗi trường là số hoặc `null`; profile phải đang mở trên máy này, trừ khi truyền `open: true` (khi đó mở ẩn, đọc, rồi đóng). Chỉ chạy trên Windows |
| `writeNoiseSeeds(id, seeds)` | **gọi thẳng** `POST /api/v2/browser-profile/update` | dữ liệu API; chỉ gửi bốn số nhiễu (trường `null` thì bỏ qua), không gửi gì khác; có hiệu lực từ lần mở sau |
| `writeLanguages(id, { languages, language_switch?, page_language_switch? })` | **gọi thẳng** `POST /api/v2/browser-profile/update` | ghi mảng ngôn ngữ sạch (bỏ `fr-FR`); gọi **sau create, trước lần mở đầu**; trường API gửi là `language` (số ít); kiểm tham số trước, sai thì ném lỗi; có hiệu lực từ lần mở sau |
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
| `deleteProfiles(ids, { retire? })` | list + `delete-browser` | profile vào thùng rác 30 ngày. **Luật 1**: không có `retire` thì chỉ xóa profile tên bắt đầu bằng `TEST-` (gặp id khác hoặc không tìm thấy thì từ chối cả lô). `retire: { bundleFile }` chỉ dành cho luồng retire (`src/session/lifecycle.js`): đúng một id, và lớp bọc tự kiểm file gói nằm trong `data/bundles/`, là gói của chính profile đó, chưa từng dùng để xóa (chưa có `deleted_at`), và có thư mục sao lưu dữ liệu trên đĩa. Từ chối thì ném lỗi `err.code = 'DELETE_REFUSED'` trước khi xóa |
| `deleteTestProfiles(ids)` | list + `delete-browser` | chỉ xóa profile có tên bắt đầu bằng `TEST-auto-xoa-duoc`, gặp profile khác thì từ chối cả lô (`DELETE_REFUSED`) |
| `call(command, params)` | bất kỳ | gọi thẳng một lệnh `ads` qua hàng đợi |

Lỗi API ném ra `AdsCliError`, với `err.apiMessage` là thông điệp gốc của AdsPower.

**Ai đang dùng lớp bọc** (đổi chữ ký hàm nào thì báo phiên đó):
- `src/session/`, `src/cli/` (phiên cookie): `getProfileConfig`, `getCookies`, `getUAString`, `createProfile` (đọc `chrome_version`, `kernel_pick`; CLI của họ báo lỗi khi `kernel_pick` khác `'named'`), `getKernelSettings().versions[].version`, `assertChromeKernelDownloaded`, `readNoiseSeeds`, `writeNoiseSeeds`, `deleteProfiles(…, { retire: { bundleFile } })` (lifecycle.js), `testProxy`, `withProfile`, `closeAndConfirm`, `deleteTestProfiles`, `PROJECT_ROOT`, `TEST_PREFIX`, `cdp.js`.
- `src/ui/` (phiên giao diện, `npm run ui`, 127.0.0.1:8790): `status`, `listProfiles`, `listGroups`, `getProfile`, `call('get-opened-browser')` (đọc `list[].user_id`), `openProfile`, `closeAndConfirm`, `getActive`, `deleteTestProfiles` (nút xóa của dashboard chỉ dành cho profile TEST), `testProxy`, `createProfile` (không nêu bản, để lớp bọc bốc theo tỉ lệ), `getKernelSettings`, `saveKernelSettings`, `kernelQuotaStatus`, `chromeKernels`. Dashboard dùng một đối tượng `AdsPower` duy nhất, nên hàng đợi giới hạn tốc độ áp dụng cho nó.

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
- `fingerprint-probe.js` (không bắt buộc; việc đo fingerprint trong trình duyệt thuộc phiên cookie, phiên đó dùng hay bỏ tùy ý): biểu thức `FINGERPRINT_PROBE` đọc những gì website thấy được: UA, userAgentData, ngôn ngữ, màn hình, múi giờ, và hash của canvas, webgl, webgl image, audio, font, clientRects, mediaDevices, voices. Ngoài `uaData` (chuỗi JSON), probe còn trả riêng `architecture`, `bitness`, `uaPlatform`, `uaPlatformVersion`, `uaFullVersion` (cổng verify Windows đọc trực tiếp). Chạy được qua Playwright `page.evaluate(FINGERPRINT_PROBE)` hoặc `evaluateInNewTab`. Nên đo trên trang https, vì `about:blank` không phải secure context nên sẽ thiếu userAgentData, deviceMemory và mediaDevices. Probe đã thử trên Edge headless (chưa thử trên AdsPower): hai lần đo trên cùng trình duyệt cho kết quả giống hệt.

## Scripts (`scripts/`)

| Lệnh | Việc |
|---|---|
| `npm run ads:inventory` | đếm profile và nhóm, chỉ đọc |
| `npm run ads:smoke` | tạo profile thử → mở → chạy JS qua CDP → đóng → xóa |
| `npm run ads:e2e -- [--bulk=300]` | chạy đầu-cuối luồng chuyển profile của phiên cookie (`src/cli` export → xóa → import → verify) trên profile TEST, so cookie qua từng chặng và so fingerprint nguồn với bản dựng lại. Báo cáo không chứa giá trị cookie, lưu ở `out/` |
| `npm run ads:kernels -- [--versions=155,156]` | với mỗi bản trong danh sách nhân: tạo 1 profile TEST (nêu bản, không ghi sổ đếm), mở ẩn qua proxy thử, kiểm UA, `fullVersionList`, CDP và `Last Version` cùng bản, rồi xóa. Báo cáo lưu ở `out/` |
| `npm run ads:quota -- [--runs=10,20] [--trials=10000] [--mix=157:5,156:3,155:2]` | không gọi API, không tạo profile, không đụng sổ thật: mô phỏng cách bốc bản cho profile mới (danh sách đã lưu, hoặc `--mix`). In một dãy ví dụ, rồi chạy lặp `--trials` lần để kiểm: số đếm khớp đúng khi tỉ lệ nhân số profile ra số nguyên, không lúc nào lệch từ 2 profile trở lên, và thứ tự có thay đổi. Đo 2026-11-15: 10 profile ra 5/3/2 trong 100% số lần (421 thứ tự khác nhau), 20 profile ra 10/6/4 trong 100%, lệch lớn nhất 1,5 |
| `npm run ads:noise -- [--version=157] [--show] [--probe-update]` | tạo 3 profile TEST cùng bản Chrome: S (nguồn), C (đối chứng), R (ghi số nhiễu của S). Mở từng cái để đọc số nhiễu và hash canvas / ảnh WebGL / audio / clientRects. Với mỗi hash, báo nó có khác giữa các profile không (C so với S) và có chép được không (R so với S). Xong thì xóa cả ba. `--probe-update` thử thêm `updateProfile` với `fingerprint_config`. Báo cáo lưu ở `out/` |
| `npm run ads:fields -- [profile_id]` | chỉ đọc: liệt kê trường API trả về cho một profile (tên và kiểu, không in giá trị), và cho biết trường nào của `fingerprint_config` đọc lại được, trường nào chỉ ghi được |
| `npm run ads:presets -- [--show] [--country=VN]` | đo preset phần cứng (nhân + WebGL renderer khớp preset đã bốc) và, với `--country`, language pin trước/sau (bỏ `fr-FR`). Tạo từng profile TEST một, probe, rồi xóa ngay (chỉ chiếm 1 chỗ một lúc). Không in IP/cookie |
| `npm run ads:verify -- [--count=3] [--retries=3] [--show] [--keep] [--arch=x86] [--bitness=64]` | **cổng verify Windows**: lập kế hoạch `generateHardwarePlan` (chống trùng liền kề), tạo từng profile TEST (preset ép, Chrome 155, nhiễu BẬT, ẩn, proxy thử, không tab), probe qua CDP + đọc số nhiễu, chạy cổng verify (arch x86/64, nhân/RAM/renderer khớp, số nhiễu đủ và không trùng); fail thì xóa+tạo lại tới `--retries`. Thêm 1 profile đối chứng nhiễu-TẮT để lấy hash máy thật. In BẢNG đo, báo cáo ở `out/`. Tuần tự (chỉ cần 1 chỗ trống) |
| `npm test` | `node --test`: kiểm thử đơn vị thuần (không cần AdsPower) cho bảng preset, bộ bốc, kế hoạch batch và cổng verify (`src/adspower/hardware-presets.test.js`, `fingerprint-verify.test.js`) — 36 test |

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

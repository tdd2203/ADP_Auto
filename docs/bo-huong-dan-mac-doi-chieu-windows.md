# Bộ hướng dẫn "AdsPower脚本" (Mac) đối chiếu với máy Windows của dự án

Lập 2026-12-01, viết lại cùng ngày sau khi đối chiếu từng dòng với code. Phiên nào cần áp dụng bộ hướng dẫn thì đọc file này trước, đừng bê nguyên giá trị của Mac sang Windows.

## 0. Ký hiệu và nguồn

| Ký hiệu | Là gì |
|---|---|
| **G** | `2026-11-30-adspower-fingerprint-captcha-root-cause-and-batch-guide.md` (G:88 = dòng 88) |
| **S** | `adspower-batch-create.js` |
| **R** | `README.en.md` |
| **Z** | Nhánh `claude/zen-cerf-db348b`, HEAD `726bc9e`. Code của Z **đã commit**; `out/` của Z (3 file số đo) thì git bỏ qua |
| **V** | Nhánh `claude/verify-gate-os`, worktree `.claude/worktrees/verify-gate-os`, gồm cả phần chưa commit |
| **V\*** | Phần của V **chưa commit** (sửa dở hoặc untracked): chỉ có trên đĩa của worktree đó. Code của V thuộc nền thì ghi "(nền)" |
| **nền** | Code ở commit `879d5d7`, cả Z lẫn V cùng có, **đã commit** |
| **[repo]** | Số đo có file trong repo chứng minh (dẫn kèm). Số của ngày 2026-12-01, phiên viết tài liệu **không đo lại** |
| **[ghi chép]** | Ghi chép phiên 2026-12-01, **chưa đo lại**, không có file nào trong repo chứng minh |

- Bộ gốc nằm ở `C:\Users\Asus\Downloads\Telegram Desktop\AdsPower脚本\`, đo trên **Mac Apple Silicon, màn Retina 2×**. Máy dự án: **Windows 11, 2880x1800 ở 125% (2304x1440 điểm CSS), GPU Intel Arc**.
- `config.json` của bộ gốc chứa API key thật: không mở, không chép, không in (Luật 2).
- Script gốc gọi Local API bằng `fetch`. Dự án gọi qua CLI `ads`, trừ ngoại lệ ghi ở mục Môi trường của `CLAUDE.md`.
- Đường dẫn code dưới đây tính từ gốc worktree của nhánh (`src/adspower/...`). Trên `master` thư mục này đã dời sang `src/browser/adspower/`, xem mục 1.

## 1. Quan hệ các nhánh, cái gì chưa commit

```
edf1711 ─ fefbee2 ─ 1e113e9 ─ 879d5d7 ─ d9a5c4c ─ 726bc9e   Z
   │                   │         └ (chưa commit)             V*
   │                   └ aaf8077                             proxy-country-lookup
   └ 0f4b846 ─ 1478e34 ─ 1c4418f ─ 4a7d7e9 ─ a6a7f04         master
```

| Nhánh | HEAD | So với `master` `a6a7f04` | Nội dung |
|---|---|---|---|
| Z | `726bc9e` | 5 commit riêng, thiếu 5 | nền + `d9a5c4c` (ghim màn, `launch_args`, `ads:screen`) + `726bc9e` (preset tầm trung) |
| V | `879d5d7` | 3 commit riêng, thiếu 5 | HEAD chỉ là nền, là tổ tiên của Z. Phần còn lại là V\* |
| `claude/api-fp-audit-294424`, `claude/hw-presets-e3edc2` | `1e113e9` | đã nằm trong lịch sử Z và V | preset đời đầu, sửa `fr-FR` |
| `claude/proxy-country-lookup-b56ce6` | `aaf8077` | chưa gộp vào nhánh nào | dò nước từ múi giờ của profile đang mở, `src/session/proxy-country.js` |

Phần chưa commit của V (mất worktree là mất):

| Loại | File |
|---|---|
| Sửa dở (7) | `CLAUDE.md`, `package.json`, `scripts/adspower-create-verified.mjs`, `src/adspower/README.md`, `fingerprint-verify.js`, `hardware-presets.js`, `index.js` (cùng thư mục `src/adspower/`) |
| Untracked (12) | `scripts/adspower-batch-create.mjs`, `adspower-batch-e2e.mjs`, `adspower-gate-measure.mjs`, `adspower-tabs-check.mjs`; `src/adspower/batch-create.js`, `gate-probe.js`, `host-os.js`, `host-screen.js`, `new-profile-defaults.js`, `os-gate.test.js`, `probe-server.js`, `template.js` |
| Git bỏ qua | `out/` của V: 5 file `gate-measure-*.json`, `gate-measure-run1.log`, 7 log `batch-e2e-run*.log`, 7 thư mục `batch-e2e/<giờ>/`; mất là mất nguồn [repo]. `out/` của Z: 2 file `create-verified-*`, 1 file `screen-coherence-*` |

**`master` đã đổi sau khi hai nhánh tách ra** (xem lúc viết, 2026-12-01):

| Thay đổi | Hệ quả khi gộp |
|---|---|
| Commit `0f4b846` thêm `client-hints.js`, `languages.js`, `writeLanguages` riêng, nhân mặc định 155:1 / 156:0 / 157:0 | Cùng tên `writeLanguages` nhưng khác tham số: `master` nhận `{ language: [...] }`, Z và V nhận `{ languages: [...] }` |
| Commit `1478e34` dời `src/adspower/` → `src/browser/adspower/`, `src/session/` → `src/browser/session/`, `src/refresh/` → `src/tasks/claude/`, script theo cùng cách | File mới của Z và V\* phải dời theo. `CLAUDE.md` quy định "hệ điều hành chỉ rẽ nhánh trong `platform/`", trong khi V\* rẽ nhánh ngay trong `src/adspower/` |
| Commit `a6a7f04` tạo `src/platform/` (`index.js`, `windows.js`, `macos.js`) và sửa `config.js`, `noise.js` trong `src/browser/adspower/`, `cache.js` trong `src/browser/session/` | `host-os.js`, `host-screen.js` và bảng preset Mac của V\* phải dời vào `src/platform/`. Thử gộp lại sau commit này (2026-12-01): danh sách xung đột ở mục 5 không đổi |

## 2. Cái gì giữ, cái gì đổi

Cột "Dự án làm gì" ghi rõ nhánh. "Cả hai" = Z và V đều có. Nền và Z đã commit; **V\* chưa commit**.

### 2.1 Trình duyệt, máy, màn hình

| Mục | Bộ gốc (Mac) | Đo trên Windows này | Dự án làm gì |
|---|---|---|---|
| Nhân Chrome | Chỉ 155 (G:88) | 2 profile nhân 158 bị trang xác minh (một cái chủ dự án không nêu tên captcha); 155 cùng proxy lúc qua lúc không. Chưa tách được yếu tố "profile mới" [ghi chép] | Cả hai: lấy từ `data/kernel-settings.json` = 155:1 / 156:0 / 157:0 (giống nhau ở gốc, Z, V). Giữ 155 vì Luật 7, **không** vì lỗi canvas của bộ gốc |
| UA = nhân | Bắt buộc (G:89) | `gate-measure-*`: đều 155. Nhưng `create-verified-hidden-20261201-101317` (worktree Z): **156**, vẫn đạt [repo] | Cả hai, cổng `version`: so với bản **được bốc**, **không ép 155** (`expected.chrome: 155` trong báo cáo là chữ ghi cứng, `create-verified.mjs` Z:49, V:50). Z so UA (`fingerprint-verify.js:97-98`); V\* so thêm UA-CH (`:126-130`) |
| Kiến trúc | `arm`, gặp `x86` thì xóa (G:90, S:1056) | `x86` / `64` [repo: README Z:196] | Cả hai **đảo lại**: nhận `x86` + `64` (Z `:100-101`, V\* `:132-135`). V\* cho máy Mac vẫn đòi `arm` |
| Bản hệ điều hành | macOS ≥ bản đầu của chip (S:1059) | Windows 11 báo `15.0.0` [repo: `batch-e2e-run7.log` S6] | Z: không kiểm. V\*: `platformVersion` 1–10 hoặc ≥ 13 (`:144-152`) |
| Giả hệ điều hành khác máy | Cấm (G:59, G:90) | UA Mac trên máy này: `arch x86`, có cả font Windows lẫn font Mac (Menlo, Monaco…), giọng Microsoft [repo: ca `mac_on_this_host`] | Z: không chặn, chỉ in cảnh báo (`create-verified.mjs:87`). V\*: `createProfile` ném lỗi khi **preset** khác hệ máy (`index.js:263-265`), `host-os.js` từ chối máy lạ. Người gọi tự truyền UA Mac kèm preset Windows thì **vẫn lọt** |
| `deviceMemory` | S luôn 8; G:91 cho 4 ở vài máy cũ; trên 8 "không thể có" (G:55) | Profile đặt 8 ra 8 [repo: `gate-measure-*`]. "Chromium 156 thường báo 32": [ghi chép], **không có nguồn trong repo** | Cả hai: preset `'8'`, cổng đòi bằng 8 (Z `:107`, V\* `:158`). Schema CLI chỉ liệt kê `default/2/4/6/8` |
| Số nhân | Đi theo chip; API không nhận 14 (G:175) | API nhận `2,3,4,6,8,10,12,16,20,24,32,64`; tạo qua CLI với 10, 12, 24 ra đúng; 14 bị API từ chối [repo: `gate-measure-20261201-110720.json`, `-110800.json`] | Z: `CPU_VALUES` 6 giá trị (`hardware-presets.js:33`). V\*: 12 giá trị (`:34`). V\* đúng với số đo, xem mục 5 |
| Bộ phần cứng | 14 mẫu Mac, bốc cả bộ (S:58-157) | AdsPower tự bốc thì ra RTX 2070 + 4 nhân [repo: README Z:97] | Cả hai bốc **cả bộ**. Z: 6 mẫu tầm trung (Iris Xe 8, RTX 4060 Laptop 16, RTX 3060 8, RTX 4060 16, RTX 4060 Ti 16, RX 7600 16; `:85-113`). V: **bảng cũ** 5 mẫu (nền; UHD 620 4 nhân, Iris Xe, RTX 3060, RTX 4070, RX 6600; `:86-109`) + 14 mẫu Mac (V\*, `:151-166`) |
| WebGL | `webgl '2'`, chip Apple (G:94) | Renderer trang thấy = preset, nguyên văn, ở 4 mẫu của bảng cũ [repo: README Z:105-110] | Cả hai: `webgl '2'` + `webgl_config`. Mẫu mới của Z (4060, 4060 Ti, 4060 Laptop, RX 7600): **chưa thấy số đo** renderer |
| WebGPU | `webgpu_switch '1'` (S:717) | Không đặt khóa này: WebGPU tự đi theo WebGL (intel/gen-12lp, nvidia/ampere, amd/rdna-2). Đặt `'1'`: như vậy. Đặt `'2'`: lộ `xe-lpg` của máy thật [repo: `gate-measure-*`] | Preset **Windows** của cả hai nhánh **không đặt** khóa này. Chỉ preset **Mac** của V\* đặt `'1'` (`:141`). Cổng WebGPU chỉ có ở V\* (`:170-175`) |
| `screen_resolution` | `none` (G:92) | Xem 2.4 | Z: **ghim** theo preset (`index.js:252`) và lưu `launch_args` vào profile (`:256`, `:304`). V\*: **`none`** (`new-profile-defaults.js:50`), lúc cổng mở ẩn thì thêm `--screen-info` (`host-screen.js:58`), không lưu vào profile |
| Cỡ cửa sổ | Mở ẩn: 6 cỡ, 1200x880 tới 1400x940 (S:960-967) | Z, có `launch_args`: cửa sổ 1136x640 và 1980x1116, nằm trong màn [repo: `screen-coherence-20261201-112433.json` ở worktree Z] | Z: 60 / 66 / 72 / 78% của màn đã ghim, dùng cho cửa sổ **hiện** (`:274`). V\*: 6 cỡ của bộ gốc, lọc theo màn máy, chỉ lúc **ẩn** (`batch-create.js:24-38`) |

### 2.2 Nhiễu, giọng đọc, ngôn ngữ, mạng

| Mục | Bộ gốc (Mac) | Đo trên Windows này | Dự án làm gì |
|---|---|---|---|
| Canvas ổn định | 155: `diff1b 0 / sameUrl true`; 156+: lệch (G:24-31) | 155: `diff1b 4 / false` ở 19/19 profile (18 bật nhiễu, 1 tắt) [repo: `gate-measure-*`]. 156 và Chromium 156 thường cũng vậy; `--disable-accelerated-2d-canvas` thì ra `0 / true`, nên nguyên nhân nhiều khả năng là tăng tốc 2D bằng GPU [ghi chép] | Z: **bỏ** cổng (`fingerprint-verify.js:22-24`). V\*: đo và **báo, không loại** trên Windows; **loại** trên Mac (`:192-196`) |
| Nhiễu canvas / ảnh WebGL | Lô nhỏ `0`, lô lớn `1` (G:179, S:690) | `1`: `decodedDiff` 22–32. `0`: `decodedDiff` 0 [repo: `gate-measure-*`]. Tắt thì mọi profile cùng hash của máy thật [ghi chép; profile đối chứng tắt nhiễu ra `8468886dca6f` cả hai lần, repo: `create-verified-*` của Z] | Cả hai **bật** (chủ dự án 2026-12-01). Z `index.js:268-269`, V\* `new-profile-defaults.js:52-53`. V\* từ chối `--noise-mode clean` trên Windows |
| Nhiễu audio | `1` (G:178) | Hai lần dựng bằng nhau, 19/19 [repo: `gate-measure-*`] | Cả hai bật (`index.js`, mặc định `audio '1'`). Cổng "audio tất định" chỉ có ở V\* (`:198`) |
| Nhiễu clientRects | G:181 nói `0`; S:692 bật cho 1/3 profile | Hash giống nhau ở mọi profile dù bật [repo: README nền, mục số nhiễu] | Cả hai bật; chưa chứng minh có tác dụng |
| Giọng đọc | `speech_switch '0'` (G:93) | Không đặt hoặc `1`: 22 giọng, 0 giọng local (6 profile). `0`: 22 giọng, 3 local là David / Mark / Zira của máy (13 profile) [repo: `gate-measure-*` cho số giọng; README V:253-254 cho cách nhóm, JSON không ghi `speech_switch` và chỉ 2/13 ca đặt rõ `0`] | Z: **không đặt** (tức 0 giọng local). V\*: `'0'` (`new-profile-defaults.js:55`) + cổng "có ít nhất 1 giọng local" (`:203-206`) |
| Media, MAC, tên máy | `media_devices '1'`, `mac_address_config.model '1'`, `device_name_switch '1'` (S:723-728) | API nhận; trang vẫn thấy 1 mic, 1 loa, 1 camera [repo: ca `devices`] | Z: **không đặt**. V\*: đặt cả ba (`:56-58`) |
| Font | `fonts ["all"]` (G:97) | Không có font riêng của Mac trên profile Windows [repo: `gate-measure-*`] | Không nhánh nào đặt `fonts`. V\* có cổng font (`:208-210`), Z không |
| Ngôn ngữ | Theo IP, hoặc danh sách theo nước (S:735-741) | Theo IP trên proxy VN: `vi-VN,vi,fr-FR,fr,en-US,en`. Có ghim: `vi-VN,vi,en-US,en` [repo: README Z:151-154, `batch-e2e-run7.log`] | Không ghim cứng `vi-VN`: cả hai dùng **bảng 18 nước** `COUNTRY_LANGUAGES`, ghi bằng `writeLanguages` sau khi tạo. `createProfile` (nền) tự lấy nước từ `proxyid`. `ads:batch` (V\*) **tắt** việc tự lấy, chỉ theo cột `countrycode` hoặc `--country` (`adspower-batch-create.mjs:121`). Không biết nước thì để nguyên, có thể còn `fr-FR` |
| WebRTC | `forward` (G:96) | `forward` và `proxy` đều chỉ lộ IP của proxy [ghi chép] | Cả hai `forward` (Z `index.js:262`, V\* `:51`). Chủ dự án chốt 2026-12-01 |
| Múi giờ, vị trí | Đặt `automatic_timezone`, `location_switch` = `'1'`, `location 'ask'` (S:704-706) | Không đặt gì vẫn ra `Asia/Saigon` trên proxy VN [repo: `gate-measure-*`]. Vị trí: theo README Z:166, chưa thấy file đo | **Không nhánh nào đặt**; cả hai dựa vào mặc định của AdsPower. V\* chỉ ghi múi giờ vào báo cáo, không kiểm |
| `do_not_track` | `default` (S:731) | chưa đo | Không nhánh nào đặt |

### 2.3 Quy trình tạo

| Mục | Bộ gốc | Dự án làm gì |
|---|---|---|
| Tạo cả lô từ file mẫu | `.xlsx/.csv/.tsv`, nhóm tự tạo | Z: **không có**. V\*: `npm run ads:batch` |
| Thứ tự | Tạo không `tabs` nhưng **đã ghi cookie, mật khẩu** (S:1519-1530) → kiểm → ghi `tabs` | V\*: tạo **rỗng** → kiểm trên `localhost` → qua cổng mới ghi cookie, mật khẩu, 2FA, tabs (`batch-create.js:4-10`). `--no-verify` thì ghi ngay. Tab chỉ mở khi hiện cửa sổ [repo: README V\*:269] |
| Trang để kiểm | `localhost` tự dựng (S:1492) | Z `ads:verify`, `ads:screen`: **`https://example.com/`**, có gọi ra ngoài (`create-verified.mjs:67`). V\*: `localhost` (`probe-server.js`), cả `ads:verify` lẫn `ads:batch` |
| Xóa cái trượt | Một lệnh xóa cả đợt (S:1642) | Z: `deleteTestProfiles`, chỉ profile thử `TEST-auto-xoa-duoc…`. V\* `ads:batch`: `deleteFreshProfiles` (`index.js:440`), xóa từng cái |
| Chống trùng thiết bị | So **hash** canvas + audio (S:1092-1102) | Cả hai so **hai** số nhiễu `canvas_id` và `audio_id` (Z `:120-121`, V\* `:237-238`), vì hash canvas đổi theo mỗi lần đọc. Cổng đòi **có** 3 số (`canvas_id`, `webgl_image_id`, `audio_id`). Trên Mac, V\* so hash |
| Tốc độ | Đợt 8, 200 ms giữa lệnh ghi (S:27-29) | Z `ads:verify`: **tuần tự**. V\* `ads:batch`: **đợt 8**, bị giới hạn bởi số chỗ trống (22 profile). Đã chạy thật mới chỉ 1 profile mỗi đợt; chạy song song **chưa đo** |
| Giới hạn tốc độ | list / cookies / download-kernel 1150 ms, còn lại 200 ms | Cả hai: hàng đợi trong `limiter.js`, 1 lệnh / lần, lệnh chậm 1100 ms. Giới hạn tính **theo từng tiến trình**: hai tiến trình cùng chạy có thể vượt Luật 3 |
| Nhịp mở | Không mở nhiều profile mới cùng IP trong 10 giây (G:240) | Không nhánh nào có code. Chủ dự án quan sát: profile mới tìm Google ngay thì bị xác minh, mở vài trang trước thì không [ghi chép] |

### 2.4 Màn hình, số đo của hai nhánh

| `screen_resolution` | Tham số mở | Cửa sổ | JS `screen` | dpr | CSS = JS | Cửa sổ vừa màn | Nguồn |
|---|---|---|---|---|---|---|---|
| ghim `1920_1080` | không | ẩn | 1920x1080 | 1 | có | có | V\* `gate-measure-20261201-105947` |
| ghim `1920_1080` | không | **hiện** | 1536x864 | 1.25 | **không** | **không** (1906) | V\* `-112152`, Z `screen-coherence` |
| ghim `1920_1080` | `launch_args` của Z, truyền hoặc lưu sẵn | **hiện** | 1920x1080 | 1 | có | có | Z `screen-coherence-20261201-112433` |
| ghim `2560_1440` | `launch_args` của Z | **hiện** | 2560x1440 | 1 | có | có | như trên |
| `random` | không | hiện | 1228x691 | 1.25 | không | không | V\* `-112152` |
| `none` | không | hiện | 2304x1440 (màn máy thật) | 1.25 | có | có | V\* `-112152` |
| `none` | `--window-size=1280,900` | ẩn | 800x600 | 1 | có | không | V\* `-110720` |
| `none` | `--screen-info={2304x1440 …}` (điểm CSS, **sai đơn vị**) | ẩn | 1844x1152 | 1.25 | có | có | V\* `-112307` |
| `none` | `--screen-info` theo pixel thật (`host-screen.js`) | ẩn | 2304x1440 | 1.25 | có (suy ra) | có (suy ra) | V\* `batch-e2e/20261201-151741`: báo cáo chỉ ghi màn và dpr, hai cột "có" suy từ việc cổng cho qua |

- File ở cột Nguồn nằm trong `out/` của từng worktree, git bỏ qua.
- Giá phải trả: Z báo dpr 1 và màn khác máy thật; V\* báo đúng màn máy thật, giống nhau ở mọi profile. Profile của V mở ẩn ở luồng khác mà không truyền `--screen-info` thì ra 800x600.
- Chưa đo: mở từ giao diện AdsPower; `--force-device-scale-factor` có bị trang phát hiện theo cách khác không.

### 2.5 Trạng thái kiểm thử

| | Z | V |
|---|---|---|
| Unit test `node --test src/adspower/*.test.js` (chạy lại lúc viết) | 42/42 qua | 56/56 qua |
| Chạy thật tạo + kiểm | `ads:verify` 1/1 (10:12 UTC, Chrome **156**) và 3/3 (10:14 UTC, Chrome 155), đều **với bảng preset cũ**, trước hai commit riêng của Z | `ads:batch-e2e` 18/18 ở lần 4, 5, 7; lần 1–3 có mục trượt (15/16, 15/18, 17/18); lần 6 hỏng vì mất DNS |
| Profile thật | chưa | chưa |
| Trên Mac | chưa | chưa (chỉ unit test) |

## 3. Kết quả captcha: bộ gốc không lặp lại được ở đây

Cả mục này là [ghi chép].

| Phép thử | Bộ gốc | Trên máy này |
|---|---|---|
| Cấu hình chuẩn + nhân 155 | 4/4 qua | hCaptcha: 6/6 profile AdsPower bị ra hình, bất kể cấu hình, proxy hay IP nhà. Google: lúc qua lúc không |
| Mở trang tìm kiếm bằng CDP | — | Báo quá tay: 8/8 bị `/sorry` qua proxy, trong khi dùng tay qua cùng proxy nhiều lần không bị. Không dùng phép thử này để loại proxy hay cấu hình |

Không cấu hình nào được coi là bảo đảm qua captcha.

## 4. Mục của bộ gốc, nhánh nào chưa có

| Mục bộ gốc | Nguồn | Z | V\* |
|---|---|---|---|
| Cổng bản hệ điều hành | S:1059 | **chưa** | có, đổi sang bản Windows |
| Cổng audio tất định | S:1084 | **chưa** | có |
| Cổng hãng WebGPU | S:1071 | **bỏ có chủ đích** | có, so hãng với preset; kiến trúc chỉ so ở 3 mẫu đã đo |
| Cổng giọng đọc khác 67 | S:1087 | **chưa** | có; trên Windows đổi thành "≥ 1 giọng local" |
| Cổng tên hệ điều hành, font, ngôn ngữ (bộ gốc không có) | — | **chưa** | có |
| Cổng UA-CH cùng bản | S:1052-1053 | **chưa** | có |
| Xoay 1–4 danh sách ngôn ngữ mỗi nước | S:160-185, S:738 | **chưa**, mỗi nước một danh sách | **chưa**, như Z |
| Nước `sg` | S:177 | **chưa** có trong bảng | **chưa**: `ads:batch --country sg` không ghim gì, chỉ báo |
| Cổng CSS = JS | S:1075-1080 | có hàm `screenCoherenceFails`, nhưng `ads:verify --show` **không gọi tới** (không truyền `headless`, `create-verified.mjs:123`); chỉ `ads:screen` dùng | có, cả ẩn lẫn hiện |
| Cổng `availTop > 0` khi hiện | S:1077 | không áp dụng cho Windows (đo `availTop` 0) | chỉ áp cho Mac |
| Media, MAC, tên máy | S:723-728 | **chưa** | có |
| `fonts ["all"]`, `do_not_track`, múi giờ, vị trí | S:704-731 | **chưa** đặt | **chưa** đặt |
| Đọc file mẫu, tự tạo nhóm | S:829 | **chưa** | có |
| Dòng không có proxy | S:536 cho `no_proxy` | `createProfile` cho qua nếu người gọi ghi rõ `no_proxy` và tên không bắt đầu bằng `TEST` | `ads:batch` **từ chối** (`template.js:174-179`); gọi thẳng `createProfile` (nền) thì như Z |
| Chạy tiếp bằng báo cáo | S:1372-1407, theo **tên** | **chưa** | có, theo **mã profile**; dở dang thì in `INCOMPLETE`, không tự xóa |
| Số lần thử lại | G:250 ghi 5–6; S:1229 mặc định 10 | `--retries` 3 (tối đa 4 lần) | `--max-retries` 10 (tối đa **11** lần; script gốc tối đa 10) |
| Chờ khi bị giới hạn tốc độ | S:798-808: 5 lần, 600 ms × n | gọi lại 2 lần, 1500 ms × n (`index.js:80`) | như Z (nền; `index.js:90`) |
| `--concurrency` / `--noise-mode` / `--country` / `--dry-run` / `--no-verify` / `--offset` / `--limit` / `--headed` / `--report` / `--allow-duplicate-names` | R:98-110 | **chưa** (chỉ `--count --retries --show --keep --arch --bitness`) | có cả |
| `--write-interval-ms`, `--kernel`, `--lang-mode`, `-c` | R:97-103 | **chưa** | **chưa**; nhịp theo `limiter.js`, nhân theo Luật 7 |
| Dừng khi trượt liên tiếp | không có | không | có thêm: 6 lần mà chưa cái nào qua |
| Chặn máy ngủ | R:81 `caffeinate` | không | không |
| Ngắt quãng giữa các lần mở | G:240 | **chưa** | **chưa** |

Thêm về V\*:
- `ads:verify` của V\* **không chạy đủ cổng**: nó gọi `verifyWindowsProfile` không kèm `GATE_PROBE` (lời gọi này là nền), nên không kiểm màn, giọng, WebGPU, font, ngôn ngữ. Cổng đủ chỉ nằm trong `ads:batch`. Nó cũng không truyền `--screen-info`, nên profile `none` mở ẩn theo đó sẽ báo 800x600 mà vẫn qua (suy từ code và bảng 2.4, chưa chạy).
- `ads:batch` chống trùng **chỉ trong cùng một file báo cáo**; không so với profile đã có sẵn.

Chỗ bộ gốc tự mâu thuẫn, đừng lấy làm chuẩn:

| Chỗ | Một bên | Bên kia |
|---|---|---|
| Số nhân 14 | G:175 "API không nhận 14" | G:193, G:194, G:197 vẫn liệt kê 14 |
| Trọng số mẫu máy | G:192-198: M4 20, M4 Pro 20, M4 Max 10, M3 15… | S:58-157: 16, 18, 14, 13…; S có thêm M1; M2 Ultra có ở G:175 nhưng không ở bảng G:192-198 |
| clientRects | G:181, G:220 mặc định `0` | S:692 bật cho 1/3 profile ở chế độ mặc định |
| `decodedDiff` | G:256 đòi bằng 0 khi `canvas=0` | S không đo và không kiểm |
| Số lần thử lại | G:250 ghi 5–6; phần trợ giúp S:1268 ghi 6 | S:1229 và R:104 là 10 |
| Tỉ lệ ra `x86` | G:200: 30–40% | R:120, S:1262: khoảng 30% |
| `useFallbackSys` | S:1517 truyền vào | `buildFingerprintConfig` (S:686-744) không dùng |
| So tên chip | — | S:1068 dùng `includes('Apple M4')`, nên "M4 Pro" cũng qua. V\* đã sửa (thêm dấu phẩy, `:163`) |

## 5. Z và V mâu thuẫn nhau (việc gộp)

| # | Điểm | Z | V\* | Ghi chú cho người gộp |
|---|---|---|---|---|
| 1 | Màn hình | ghim + `launch_args` lưu sẵn | `none` + `--screen-info` lúc cổng mở ẩn | Chờ chủ dự án, mục 7 |
| 2 | Cổng màn | đòi `dpr == 1` | đòi `dpr` = của máy (1.25) khi `none` | Ngược nhau; đi theo lựa chọn ở 1 |
| 3 | Bảng preset Windows | tầm trung, 6 mẫu | cũ (nền, đã commit), 5 mẫu, có UHD 620 4 nhân và RTX 4070 | Lấy Z (chủ dự án: "máy tầm trung thôi") |
| 4 | Khóa preset | `ultrabook_iris_xe`, `desktop_rtx3060`… | `mainstream_iris_xe`, `mid_rtx_3060`, `amd_rx_6600`… (nền) | `gate-measure.mjs:20,36,37` và `os-gate.test.js:91` của V\* tìm theo khóa cũ: lấy bảng Z thì **gate-measure hỏng ngay khi chạy** |
| 5 | Trường `os`, `gpu_vendor`, `gpu_arch` trong preset | không có | có, cổng WebGPU cần | Bảng Z phải thêm ba trường. `gpu_arch` của RTX 4060 / 4060 Ti / 4060 Laptop và RX 7600 **chưa đo** |
| 6 | `CPU_VALUES` | 6 giá trị | 12 giá trị | Lấy V\*: số đo chạy qua CLI ra 10/12/24. Enum của CLI 2.1.5 (`cli/index.js:2472`) chỉ dùng để in trợ giúp, `create-browser` nhận JSON qua `JSON.parse` (`:3151`) mà không kiểm theo enum |
| 7 | Bốc mẫu cho lô 1 profile | `generateHardwarePlan(1)` **luôn ra một mẫu** (phần lẻ lớn nhất đứng đầu, `:167-169`) | đã sửa, bốc theo phần lẻ (`:232-247`) | Lấy V\* |
| 8 | `speech_switch`, media, MAC, tên máy | không đặt | đặt | Giọng: mục 7, quyết định 2. Media, MAC, tên máy: quyết định 6 |
| 9 | Cổng kiểm | `verifyWindowsProfile` (nền + màn), ít mục | `verifyProfile` theo hệ điều hành, nhiều mục | Lấy V\* làm khung, màn theo 1 |
| 10 | Nơi đo màn hình | thêm `dpr`, `availW/H`, `outerW/H`, `cssDevice`, `cssScreenMatch` vào `FINGERPRINT_PROBE` | để riêng trong `GATE_PROBE` | Lấy V\*: `compareFingerprints` so **mọi** khóa của `FINGERPRINT_PROBE`, nên khóa mới của Z làm gói cũ bị đếm thêm trường khác |
| 11 | Trang kiểm | `example.com` | `localhost` | Lấy V\* |
| 12 | Xóa cái trượt | `deleteTestProfiles` | thêm `deleteFreshProfiles` | Cần câu chữ Luật 1, mục 7 |
| 13 | Ngôn ngữ trong lô | không có lô; `createProfile` tự lấy nước theo `proxyid` | `ads:batch` tắt việc tự lấy | Mục 7, quyết định 7. `aaf8077` là cách thứ ba (theo múi giờ) |
| 14 | Máy được phép | chỉ preset Windows, không chặn | Windows x64 và Mac arm64, máy khác bị từ chối | Bố cục mới muốn phần này nằm trong `platform/` |
| 15 | Kết quả `createProfile` | trả `screen_resolution`, `launch_args` | trả `host_os`, `fingerprint_config` | Gộp cả hai |
| 16 | README | nói bỏ cổng WebGPU, màn ghim | giữ đoạn cũ (nền) "12 không gửi được" (`:98`) và "màn ghim" (`:140`) cạnh đoạn mới nói ngược lại (`:210`, `:268`) | Git tự gộp được README nhưng **nội dung chọi nhau**, phải sửa tay |
| 17 | **Bẫy khi gộp** | `createProfile` lưu `launch_args` bằng `updateProfile` (`index.js:302-304`) | `updateProfile` xóa profile khỏi sổ "rỗng" (`#fresh`) | Giữ cả hai thì mọi profile mới thôi được coi là rỗng, `deleteFreshProfiles` từ chối, cái nào trượt cổng cũng thành `LEFTOVER`. Suy từ code, chưa chạy |

Thử gộp trên bản chép tạm (không đụng repo):

| Gộp | Kết quả |
|---|---|
| Z + V\* (`git merge-file`, gốc `879d5d7`) | Xung đột ở `index.js` 7 chỗ, `fingerprint-verify.js` 3, `hardware-presets.js` 2, `package.json` 1. `CLAUDE.md`, README, `create-verified.mjs`: tự gộp được |
| Z + `master` `a6a7f04` (`git merge-tree`) | Xung đột nội dung: `package.json`, và README, `fingerprint-probe.js`, `index.js` trong `src/browser/adspower/`. Xung đột vị trí (phải dời theo): `fingerprint-verify.js`, `hardware-presets.js` và file test của hai file đó |
| V (HEAD) + `master` `a6a7f04` | Đúng các file đó |
| V\* + `master` `a6a7f04` | **Chưa thử** |

`kernel-settings.js` ở Z và V vẫn ghi mặc định 157:5 / 156:3 / 155:2, `master` ghi 155:1 / 156:0 / 157:0. Không nhánh nào sửa file này so với gốc chung, nên gộp sẽ ra bản của `master`. Trước khi gộp, worktree nào mất `data/kernel-settings.json` sẽ quay về 5:3:2.

**Đường dựng lại từ gói chưa theo kịp profile mới** (cả `master`, Z, V): `configFromMeasurement` trong `session/fingerprint.js` chỉ chép WebGL, số nhân, RAM (`master` chép thêm client hints; Z và V thì không). Code trong `session/` không nhắc tới `screen_resolution`, `launch_args`, `webrtc`, `speech_switch`, `media_devices`; bảng số nhân ở đó vẫn là 6 giá trị. Suy ra profile dựng lại mất các cài đặt này và mất số nhân 10 / 12 / 24. **Chưa chạy thử.**

## 6. Câu trong `CLAUDE.md` (gốc) lệch với code hoặc số đo

Chỉ là đề xuất cho chủ dự án. Phiên này không sửa `CLAUDE.md`. File đó hay được phiên khác sửa, nên dẫn theo câu chứ không theo số dòng.

| Câu hiện có | Lệch ở đâu | Đề xuất |
|---|---|---|
| "`hardwareConcurrency` ngoài 2/4/6/8/16/32 (CLI không nhận)" | Đo: qua CLI 10, 12, 24 tạo được; API từ chối 14 (mục 2.1) | Sửa thành 12 số API nhận (thông báo lỗi còn kể `random`, `default`); sửa cả `CPU_VALUES` trong `session/fingerprint.js` |
| Luật 1: xóa thẳng chỉ cho `TEST-` | V\* xóa thẳng profile vừa tạo trượt cổng. `CLAUDE.md` **trong worktree V** đã có câu cho phép (chưa commit), gốc thì không | Chủ dự án duyệt câu chữ, mục 7 |
| Luật 1: "khi thử code … chế độ ẩn" | `ads:screen` (Z), `ads:verify --show`, `ads:batch --headed`, bước S13 của `ads:batch-e2e` mở cửa sổ hiện. Lỗi màn hình chỉ thấy khi hiện | Thêm ngoại lệ: được hiện cửa sổ khi đo màn hình, vẫn chỉ `TEST-` |
| Luật 7: "profile tạo mới chỉ dùng Chrome 155" | Đúng với `data/kernel-settings.json` ở cả ba nơi. Mặc định trong code của Z và V vẫn 5:3:2; cổng `version` không ép 155 (đã có lần ra 156 mà vẫn đạt) | Không cần sửa luật; xử lý khi gộp |
| Luật 3: 5 request/giây | `limiter.js` chỉ giới hạn trong một tiến trình | Ghi rõ: không chạy hai lệnh nặng cùng lúc |
| Bố cục thư mục: "hệ điều hành chỉ rẽ nhánh trong `platform/`" | V\* đặt `host-os.js`, `host-screen.js`, bảng Mac trong `src/adspower/` | Dời khi gộp |
| Ngoại lệ gọi thẳng API: "chỉ trong `src/browser/adspower/`", chỉ các trường đã kể | Trường: Z, V và `master` đúng phạm vi. Vị trí: Z và V còn ở `src/adspower/` | Hết lệch khi dời thư mục |
| "Sửa `fingerprint_config` … qua update bị từ chối, trừ bốn số nhiễu và `client_hints`" | Mục Môi trường của chính `CLAUDE.md` và `writeLanguages` cho ghi thêm ba trường ngôn ngữ | Thêm ba trường đó vào câu này |
| "ba giọng đọc Microsoft … máy chủ AdsPower cấp ngẫu nhiên; 7 cách ghi đều không đổi" | Tạo với `speech_switch` `0` ra cố định David / Mark / Zira của máy [repo: `gate-measure-*`] | Ghi thêm: đúng khi `speech_switch` không đặt hoặc `1` |

## 7. Việc chờ chủ dự án quyết

1. **Màn hình:** ghim + `launch_args` (Z, dpr 1, khác màn máy thật) hay `none` (V, đúng màn máy thật, mọi profile giống nhau)?
2. **Giọng đọc:** `speech_switch '0'` (3 giọng của máy thật) hay để AdsPower thay (0 giọng local, trang có thể nhận ra)?
3. **Luật 1:** có ghi vào `CLAUDE.md` gốc việc xóa thẳng profile rỗng vừa trượt cổng không? Ghi chép phiên: chủ dự án đã nói "xóa luôn" 2026-12-01.
4. **Commit phần V\*:** hiện chỉ có trên đĩa; có cho commit trên nhánh của nó trước khi gộp không?
5. **`deviceMemory`:** giữ 8, hay cho đo lại một profile `TEST-` với giá trị lớn hơn 8?
6. **Media, MAC, tên máy:** đặt `1` như bộ gốc (V) hay để mặc định (Z)? Đo: số thiết bị trang thấy không đổi. Trang không đọc được MAC và tên máy: theo README V:270, chưa thấy phép đo.
7. **Ngôn ngữ:** nước lấy theo `proxyid`, theo múi giờ (`aaf8077`), hay chỉ khi người gọi nêu?
8. **Luật 1, cửa sổ hiện:** cho profile `TEST-` hiện cửa sổ khi đo màn hình không?
9. **`CLAUDE.md`, số nhân:** duyệt câu đề xuất ở mục 6 không?
10. **`CLAUDE.md`, Luật 3:** thêm câu "không chạy hai lệnh nặng cùng lúc" không?
11. **`CLAUDE.md`, trường ngôn ngữ ghi được qua update:** duyệt câu đề xuất không?
12. **`CLAUDE.md`, giọng đọc:** duyệt câu đề xuất không?

## 8. Chưa đo

- Đường Mac của `ads:batch` (chủ dự án tự chạy trên Mac).
- Máy Windows ở tỉ lệ 100%, nhiều màn hình, máy / GPU khác.
- Preset tầm trung của Z qua cổng kiểm (lần `ads:screen` đã ghi dùng `ultrabook_iris_xe` và `desktop_rtx4060ti` để đo màn, chạy trước `726bc9e`).
- `ads:batch` với hơn 1 profile mỗi đợt; `ads:batch` trên profile thật.
- `device_memory` lớn hơn 8. Schema CLI không liệt kê, nhưng schema không được kiểm lúc chạy (mục 5, dòng 6), nên chưa biết API nhận hay không.
- `retire` → dựng lại một profile mới của Z hoặc V.
- hCaptcha trên nhân 158; profile dùng lâu ngày so với profile mới.

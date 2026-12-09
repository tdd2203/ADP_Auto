# Bảng chấm thông số trình duyệt

Lập 2026-12-03 bởi phiên điều phối. Dùng để chấm mỗi vòng đo profile mới: phiên đo ghi số thô vào `out/score/round-NN/`, phiên điều phối chấm theo bảng này, rồi mở phiên sửa cho mục mất nhiều điểm nhất. Người đo không tự chấm.

**Trạng thái:** trọng số và mục "ngoài cổng" là đề xuất của phiên điều phối, chủ dự án chưa duyệt. Chưa có vòng nào được chấm.

## 1. "Lý tưởng" nghĩa là gì

Một thông số đạt lý tưởng khi thỏa cả ba, theo thứ tự ưu tiên:

1. **Khớp máy thật:** giá trị trang web thấy bằng đúng giá trị mà Chrome thật cùng phiên bản in ra trên một máy thật thuộc loại profile khai (nguồn đối chiếu: `scripts/browser/adspower-gpu-surface-chrome.mjs` chạy trên Chrome thật của máy này).
2. **Nhất quán nội bộ:** các thông số của cùng một profile không cãi nhau (UA ↔ `uaData` ↔ nhân; chip ↔ số nhân ↔ bản macOS; màn hình ↔ cửa sổ ↔ DPR; IP proxy ↔ múi giờ ↔ ngôn ngữ).
3. **Ổn định và riêng:** đọc hai lần ra cùng giá trị; hai profile khác nhau không trùng danh tính canvas / audio.

## 2. Các mục chấm

Điểm mỗi mục: đạt = trọng số, trượt = 0, không đo được = 0 và ghi "chưa đo" (không tính là đạt). Điểm vòng = tổng điểm / tổng trọng số của các mục đo được, kèm số mục chưa đo.

### 2.1 Trong cổng kiểm (`verifyProfile`, `src/browser/adspower/fingerprint-verify.js`)

| Mục | Lý tưởng trên Mac (`src/platform/gate-rules.js`) | Trọng số |
|---|---|---|
| `version` | Chrome trong UA = nhân = bản được phép (155) | 3 |
| `arch`, `bitness` | `arm` / `64` | 3 |
| `osIdentity` | `macOS` / `MacIntel`, UA `Macintosh; Intel Mac OS X` | 3 |
| `osVersion` | không cũ hơn bản macOS đầu tiên của chip | 2 |
| `cores`, `memory` | số nhân của preset; `deviceMemory` theo preset (Mac chip Max / Ultra: 32, đo vòng 4 bằng Chrome 155 thật; trước vòng 4 cổng đòi 8) | 2 |
| `renderer`, `glVendor` | WebGL renderer chứa đúng chip của preset | 3 |
| `webgpu` | có adapter, hãng Apple, kiến trúc khớp | 3 |
| `gpuCaps` | giới hạn GPU bằng máy thật cùng chip (Mac: chưa bắt buộc) | 2 |
| `screen` | CSS = JS, cửa sổ nằm trong màn, có thanh menu khi hiện | 3 |
| `launchArgs` | Mac: chưa bắt buộc | 1 |
| `canvasStable` | hai lần đọc giống nhau từng byte | 3 |
| `audioStable` | hai lần đọc giống nhau | 2 |
| `voices` | có giọng đọc, khác đúng 67 (danh sách giả của AdsPower) | 2 |
| `fonts` | có font riêng của Mac, không có font riêng của Windows | 2 |
| `languages` | đúng danh sách đã gửi, không rò `fr-FR` | 3 |
| `timezone`, `timezoneOffset` | múi giờ thuộc nước của proxy, offset khớp | 3 |
| `dedupCanvas`, `dedupAudio` | không trùng profile khác trong đợt | 2 |

### 2.2 Ngoài cổng (đề xuất, chưa có code đo)

| Mục | Lý tưởng | Trọng số | Ghi chú |
|---|---|---|---|
| Khớp Chrome thật | mọi giá trị probe không thuộc nhiễu bằng Chrome thật cùng máy | 3 | cần `reference-chrome.json` của vòng |
| Dấu vết tự động hóa | `navigator.webdriver` sai, không lộ biến CDP / Playwright | 3 | chưa có probe |
| WebRTC | không lộ IP thật của máy | 3 | README có bước so IP ra ngoài; WebRTC chưa đo |
| Trang chấm bên ngoài | không có cờ nào chỉ xuất hiện ở profile AdsPower mà Chrome thật cùng máy không bị | 2 | chủ dự án duyệt 2026-12-03; so với Chrome thật chạy cùng trang |

## 3. Vòng lặp

1. **Đo** — một phiên, chỉ profile `TEST-`, ẩn, proxy thử, không sửa code; ghi `profiles.json`, `reference-chrome.json`, `REPORT.md`.
2. **Chấm** — phiên điều phối tính điểm theo mục 2, ghi một hàng vào mục 4.
3. **Rút nguyên nhân** — mỗi mục trượt một dòng: lỗi code của dự án / giới hạn của AdsPower / cổng kiểm sai (luật lấy từ tài liệu tham chiếu, chưa đo) / chưa đo được.
4. **Sửa** — một phiên cho mỗi vùng file (bảng vùng trong `CLAUDE.md`), mỗi lần chỉ một phiên ghi một vùng.
5. **Đo lại** — cùng script, cùng số profile, để so được với vòng trước.

Mỗi lúc chỉ một phiên gọi Local API (luật 3: giới hạn tốc độ tính theo máy, hàng đợi của tool chỉ đếm trong một tiến trình).

Khảo sát nhiều file thì dùng bộ chạy REFL của magicskill (`python3 "/Volumes/SS 2TB/Project/magicskill/magic-agentboard/platform/run-script.py"`), chỉ in phần cô đọng.

## 4. Sổ điểm

| Vòng | Ngày | Số profile | Điểm | Mục chưa đo | Mục trượt nặng nhất | Nguồn số |
|---|---|---|---|---|---|---|
| 1 | 2026-12-03 | 6 (2 lần × 3, ẩn, Chrome 155) | cổng như đang viết: 231/234 = 98,7%; chấm chặt: 213/234 = 91,0% | `gpuCaps`, `launchArgs`, 4 mục ngoài cổng, chế độ hiện cửa sổ | `screen` (6/6 profile) | `out/score/round-01/REPORT.md` |
| 2 | 2026-12-03 | 6 ẩn + 3 hiện cửa sổ, Chrome 155, cả chín `mac_m4_max_16c` | ẩn: 252/252 = 100% (17 nhóm mục, trọng số 42, có thêm `gpuCaps` và `launchArgs`); hiện: cổng 26/26 ở 3/3 | tách múi giờ proxy với máy; WebRTC và trang ngoài đang đo; khớp Chrome thật ngoài phần GPU | không mục nào trượt trong cổng; còn mở ở mục "Sau vòng 2" | `out/score/round-02/REPORT.md` |

Cách tính vòng 2: cổng nay chạy 26 mã mỗi profile (vòng 1: 18) và đã siết: so bản Chrome đầy đủ với nhân, bắt kích thước màn hình, chip máy, ba số nhiễu, trùng lặp ra kết quả mọi lần. Chạy cổng mới trên số đo vòng 1 thì cả 6 profile trượt. Phiên điều phối đối chiếu lại: `npm test` 197/197, `profiles.json` 6 × 26 kiểm, 0 trượt, màn hình 1512x982 (4) và 1728x1117 (2) ở dpr 2.

### Sau vòng 2: còn mở

| # | Mục | Hiện trạng | Vùng file |
|---|---|---|---|
| 1 | Dựng lại từ gói trên Mac | theo đọc mã, profile dựng lại có thể báo 800x600 khi ẩn mà vẫn đạt cổng; chưa đo | `src/browser/session/` |
| 2 | Một profile, hai màn hình | ẩn báo màn MacBook của preset, hiện báo màn hình thật của máy (3840x2160, dpr 1, giống Chrome thật) | cần chủ dự án chọn |
| 3 | Một cấu hình phần cứng | mọi profile mới trên máy này đều là M4 Max 16 nhân; khác nhau ở canvas, ảnh WebGL, audio, màn hình, bản macOS, ngôn ngữ | cần chủ dự án chọn |
| 4 | 8 / 419 khóa GPU khác Chrome thật | WebGPU features 23 so với 25, WebGL2 extensions 36 so với 37; Chrome thật là 158, profile là 155, chưa tách được nguyên nhân | chưa đo |
| 5 | Múi giờ | vẫn chưa tách được proxy với máy | cần proxy ở múi giờ khác |
| 6 | Windows | chưa chạy gì trên Windows sau khi sửa; chỉ có test ghim luật Windows còn đạt | chưa đo |

### Vòng 2: WebRTC và trang chấm bên ngoài (3 profile: 2 ẩn, 1 hiện; đối chứng Chrome thật 158)

| Mục | Profile AdsPower | Chrome thật cùng máy | Chấm |
|---|---|---|---|
| WebRTC: địa chỉ trùng IP thật của máy | 0 ở 3/3 | 2 (không proxy) | đạt |
| BrowserLeaks WebRTC | No Leak 3/3 | No Leak | đạt |
| CreepJS | 25% like headless, 0% headless | 25% / 33% | đạt (không tệ hơn Chrome thật) |
| Pixelscan | consistent, no masking, no automation, no proxy | inconsistent, automation (do cách đo) | đạt |
| bot.sannysoft.com | 0 mục failed | 1 (do cách đo) | đạt |
| BrowserScan | 90%, trừ 10% "Different time zones" (`Asia/Saigon` so với `Asia/Ho_Chi_Minh` theo IP) | 75%; mục múi giờ không đọc được | trượt một mục |

Điểm hai mục ngoài cổng: WebRTC 3/3; trang chấm bên ngoài: một cờ ở BrowserScan (3/3 profile), **chủ dự án quyết 2026-12-03 không tính là lỗi** ("múi giờ như vậy là đúng mà"): `Asia/Saigon` giữ nguyên, không đổi tên múi giờ. Vòng 3 chỉ đo Chrome thật báo tên gì và có bị cùng cờ không, để có bằng chứng. Kết luận "không còn cờ nào khác" còn yếu: lượt đối chứng chỉ lưu dòng khớp từ khóa. Cột Chrome thật bị cờ tự động hóa vì được điều khiển qua cổng gỡ lỗi.

### Vòng 3 (2026-12-03): dựng lại từ gói trên Mac, múi giờ (chỉ đo), đối chứng toàn văn

Nguồn: `out/score/round-03/REPORT.md`. Phiên điều phối chạy lại `npm test`: 207/207; `timezones.js` không có thay đổi nào so với commit.

| Mục | Trước | Sau |
|---|---|---|
| Profile dựng lại từ gói trên Mac | tái hiện được: báo 800x600 khi ẩn mà cổng vẫn đạt 22/22 | đo thật `retire` → dựng lại trên profile `TEST-`: 23/23 kiểm bắt buộc đạt, màn 1728x1117 dpr 2 bằng nguồn, 23/23 trường khớp nguồn, localStorage còn, cookie 2/2 |
| Cổng profile mới trên code cuối | 26/26 (vòng 2) | 24/24 ở 2/2 (đo lẻ nên không có 2 kiểm trùng lặp) |
| Múi giờ | BrowserScan trừ 10% | Chrome thật 158 trên máy này cũng báo `Asia/Saigon` và cũng bị trừ 10%: không phải lỗi của profile, đúng như chủ dự án nói; không sửa gì |
| Trang chấm, so toàn văn với Chrome thật (lái không bật `webdriver`) | kết luận yếu | không cờ trừ điểm nào chỉ có ở profile; BrowserScan profile 90%, Chrome thật 80% |

Còn mở sau vòng 3:

| # | Mục | Hiện trạng |
|---|---|---|
| 1 | `deviceMemory` | Chrome thật 158 trên máy này báo 32, profile báo 8 và cổng đang đòi 8; chưa đo Chrome 155 thật báo gì |
| 2 | Gói không đo (`export` không `--measure` → `import`) trên Mac | profile ra 800x600, `x86`, 4 nhân; cổng trả "not-measured", không báo đạt; cần chủ dự án quyết có từ chối `import` loại gói này không |
| 3 | Windows | ba vòng sửa chưa chạy trên Windows lần nào; chỉ có test ghim hành vi |
| 4 | Dashboard | chưa in `rebuildGaps`; đếm thêm 2 kiểm trùng lặp |
| 5 | Chưa đo | profile dựng lại ở chế độ hiện cửa sổ; gói macOS cũ trên AdsPower thật; khôi phục từ thùng rác trên Mac |

### Vòng 4 (2026-12-03): `deviceMemory`, gói chưa đo trên Mac

Nguồn: `out/score/round-04/REPORT.md`. Phiên điều phối chạy lại `npm test` lúc phiên vòng 4 chốt: 217/218, test trượt là `src/ui/new-profile-gate.test.js` (nạp gói chưa đo, nay bị từ chối đúng thiết kế); đã cho phép phiên vòng 4 sửa đúng một dòng dữ liệu mẫu của test đó.

| Mục | Trước | Sau |
|---|---|---|
| `deviceMemory` profile Mac mới (M4 Max) | 8; cổng đòi 8 | 32 ở 3/3, bằng Chrome 155 thật (155.0.8059.39, tải từ Chrome for Testing) và Chrome 158 thật trên máy này |
| Cổng profile mới | 24/24 (2 profile) | 26/26 ở 3/3, gồm 2 kiểm trùng lặp |
| Gói chưa đo trên Mac | tạo profile 800x600, `x86`, 4 nhân | `import` và `restore --recreate` từ chối trước khi tạo (đo thật: số profile không đổi) |
| Cổng profile dựng lại trên Mac | đạt cả khi `deviceMemory` khác nguồn (lỗi do chính vòng này, người rà soát bắt) | đòi đúng giá trị của nguồn; đo thật 23/23 |
| Trang chấm (1 profile) | BrowserScan 90% | 90%, không dòng phán quyết mới ở BrowserScan, Pixelscan, CreepJS |

Còn mở sau vòng 4:

| # | Mục | Hiện trạng |
|---|---|---|
| 1 | Windows `deviceMemory` | preset Windows vẫn 8; theo nguồn Chromium 155 desktop kẹp ở 32, nên 8 có thể sai trên máy từ 12 GB; chưa đo trên Windows |
| 2 | Preset Mac ngoài M4 Max | giá trị 16 / 32 là suy ra từ cấu hình RAM đã bán, chưa đo trên máy thật |
| 3 | Profile Mac tạo trước vòng 4 | vẫn báo 8; dựng lại từ gói chép đúng 8 theo nguồn |
| 4 | Dashboard | ô "Đo fingerprint" mặc định tắt và `saveBaseline` khi profile đang mở tạo ra gói mà trên Mac không nạp được; lời từ chối bằng tiếng Anh, chỉ lệnh CLI; chưa chạy dashboard |
| 5 | Cổng dựng lại trên Mac | `osVersion` chưa đòi đúng bản macOS của nguồn; nguồn ghim `screen_resolution` không có `--screen-info` có thể trượt oan; đều từ đọc mã, chưa chạy |
| 6 | Bản Chrome 155 tải về | 554 MB trong thư mục tạm của phiên vòng 4, chủ dự án xóa khi muốn |

Cách tính vòng 1: 15 nhóm mục trong cổng đo được, tổng trọng số 39 mỗi profile, 6 profile = 234. Cổng như đang viết chỉ trượt `arch` ở 1 profile (-3). Chấm chặt trừ thêm `screen` ở cả 6 profile (-18), vì cổng Mac nhận mọi kích thước màn hình còn bảng này thì không. Phiên điều phối đã đối chiếu lại với `profiles.json` và `profiles-run1-proxies-13-12-9.json`: 18 kiểm mỗi profile, 1 kiểm trượt, màn hình 800x600 ở 6/6.

### Vòng 1: mục trượt và nguyên nhân

| # | Mục | Số đo | Nguyên nhân (nhãn) | Hướng sửa |
|---|---|---|---|---|
| 1 | `screen` | 6/6 profile ẩn báo màn 800x600, dpr 1, cửa sổ 1200x880 đến 1280x900 lớn hơn màn | cổng kiểm sai (luật Mac nhận mọi kích thước) + lỗi code (không ghim màn hình trên Mac) | ghim độ phân giải của một máy Mac thật theo preset, cổng Mac bắt kích thước |
| 2 | `arch` | 1/6 profile báo `x86` trên preset chip Apple | lỗi code: `createProfile` không ghi `client_hints`, AdsPower tự cấp | ghi đủ 7 khóa `client_hints` sau khi tạo (ngoại lệ đã duyệt trong `CLAUDE.md`) |
| 3 | `version` (bản đầy đủ) | 6/6: `fullVersionList` 155.0.8059.39 đến .85, nhân thật 155.0.8059.40; cổng chỉ so số lớn | cổng kiểm lỏng; chưa biết ghi được không | đo xem ghim được bản đầy đủ không, cổng so cả bản đầy đủ nếu được |
| 4 | Khớp Chrome thật (GPU) | preset M3 Max, M4 Pro mang nguyên năng lực M4 Max của máy, chỉ đổi nhãn; 8 đến 10 / 419 khóa khác Chrome thật 158 | giới hạn của AdsPower (chỉ đổi nhãn) | trên máy này chỉ bốc preset cùng chip với máy (như luật Windows "chỉ bốc máy Intel gen-12lp") |
| 5 | `timezone` | đạt, nhưng múi giờ proxy trùng múi giờ máy nên không tách được | chưa đo được | cần một proxy ở nước khác múi giờ, hoặc tra nước của IP |

Chế độ hiện cửa sổ: chủ dự án cho phép thử trên profile `TEST-` ngày 2026-12-03 (đã ghi vào luật 1 của `CLAUDE.md`); vòng 2 đo thêm 3 profile hiện cửa sổ. WebRTC và trang chấm bên ngoài: chủ dự án cho phép đo ngày 2026-12-03 ("cho phép đo WebRTC và trang chấm bên ngoài luôn"), trên profile `TEST-` qua proxy thử; vòng 2 đo sau khi xong phần sửa, chỉ đọc kết quả (CreepJS, BrowserLeaks, Pixelscan, BrowserScan, Sannysoft; danh sách trang do phiên điều phối chọn), không đăng nhập, không giải CAPTCHA, không ghi địa chỉ IP nào ra file.

## Vòng 5: dashboard trên Mac (2026-12-03)

Số thô: `out/score/round-05/REPORT.md`. Người chấm: người rà soát độc lập Sonnet 5.5 của phiên vòng 5 (3 lượt); phiên điều phối chạy lại `npm test`.

| Mục | Trước | Sau |
|---|---|---|
| Xuất từ dashboard với tùy chọn mặc định | gói không đo, máy này từ chối nạp | luôn đo trên máy cần gói đã đo |
| Lời từ chối gói không đo | tiếng Anh, chỉ lệnh CLI | tiếng Việt, kèm cách làm |
| Tạo `TEST-` qua dashboard | chưa chạy | cổng 26/26 |
| Xuất → retire → khôi phục thành profile mới | chưa chạy | 52/54 khớp (2 mục đã biết), cổng 24/24 |
| Nạp cùng gói thành profile mới | chưa chạy | 23/23 kiểm bắt buộc; màn hình và `deviceMemory` bằng nguồn |
| `npm test` | 218/218 | 237/237 (phiên điều phối chạy lại) |

Chưa chạy: Windows, profile thật, login thật; khoảng chờ 6 giờ chỉ có test đơn vị. Còn mở: nút Tạo profile cần `UI_NEW_PROFILE_COUNTRY` trong `.env`. Code vòng 5 chưa commit.

**Đã khép (chủ dự án xác nhận 2026-12-03, "Tôi đã xóa"):** profile thật 25 → 15 trong lúc vòng 5 chạy. Log AdsPower (`out/score/round-05/deletions-adspower-log.txt`) ghi `deleteCacheById` lúc 12:55:01 (11 mã) và 12:55:26 (1 mã) không có dòng `[local API]: UserDeleteHandler request` đi kèm; mọi lệnh xóa qua Local API trong log đều có dòng đó. Chủ dự án tự xóa 10 profile đó trong app AdsPower; không khôi phục. Số profile thật hiện là 15.

## Vòng 6: hai lỗ của cổng dựng lại trên Mac (2026-12-03)

Số thô: `out/score/round-06/REPORT.md`, patch `round6.diff`. Người chấm: người rà soát độc lập Sonnet 5.5 của phiên vòng 6 (2 lượt, PASS); phiên điều phối chạy lại `npm test` (293/293, cây gồm cả sửa đổi chưa commit của phiên UI).

| Lỗ (dòng 5 "Còn mở sau vòng 4") | Code cũ, đo trên `TEST-` | Sau sửa |
|---|---|---|
| (a) cổng không đòi đúng bản macOS của nguồn | bản dựng lại ghi `26.2.0`, gốc `15.7.1`: đạt 24/24 (sai) | cùng phép thử: trượt 23/24 ở `osVersion`; bản dựng lại trung thực 23/23 |
| (b) gốc ghim `screen_resolution`, không `--screen-info` | bản dựng lại trung thực trượt 21/23 (oan) | 23/23, 23/23 trường khớp; thêm `--screen-info` thì trượt 22/24 |
| Profile mới | 26/26 | 26/26 |

Còn mở sau vòng 6: gốc ghim có hệ số tỉ lệ khác 1 (chỉ giả lập, nhiều khả năng vẫn trượt); cỡ cửa sổ trong gói chưa được so; tiến trình báo mọi switch `null` vẫn qua `launchArgs` khi gốc không lưu cờ; Windows có cùng lỗ (a), chưa sửa vì chưa chạy được trên Windows. Profile thật 15 → 15, `TEST-` còn 0. Code vòng 6 chưa commit.

## Vòng 7: độ chân thực của profile MỚI trên Mac (2026-12-03)

Chủ dự án đặt ưu tiên (2026-12-03): "trước tiên cái tôi quan tâm hơn cả là việc tạo profile thật là chân thực trước đã". Số thô: `out/score/round-07/REPORT.md`, patch `round7.diff`. Bảng 24 mục, tổng trọng số 55, do phiên vòng 7 đặt (chủ dự án chưa duyệt trọng số); người rà soát độc lập Sonnet 5.5 hai lượt; phiên điều phối chạy lại `npm test` 305/305 trên cây làm việc.

| | Trước | Sau |
|---|---|---|
| Điểm 6 profile `TEST-` mới so với Chrome thật (CfT 155.0.8059.39, Chrome 158) | 43/55 = 78,2% | 45/55 = 81,8% |
| Cổng profile mới | 26/26 ở 6/6 | 26/26 ở 6/6 |
| Thành viên `navigator` (CfT 155: 71) | 84 (đấu giá quảng cáo, `browsingTopics`, `XSLTProcessor`) | 71 |
| Trang chấm: CreepJS / Pixelscan / BrowserScan / sannysoft | 31% like headless · consistent · 90% · 0 failed | như trước; không cờ nào chỉ có ở profile |

Đã sửa: profile Mac mới lưu thêm cờ `--disable-blink-features=AdInterestGroupAPI,Fledge,TopicsAPI,TopicsDocumentAPI,TopicsXHR,XSLT`; cổng `launchArgs` đòi cờ này khi profile lưu nó.

Còn trượt (10/55), xếp theo mức dễ bị phát hiện:

| # | Mục | Sửa được? |
|---|---|---|
| 1 | MacBook không có mic / camera (`enumerateDevices` chỉ `audiooutput`) | không bằng tham số; AdsPower lấy thiết bị của máy chủ. Cắm webcam + mic thật: chưa đo |
| 2 | Nhiễu canvas phát hiện được; hash canvas / audio không giống máy cùng đời | không sửa: chủ dự án quyết 2026-12-03 "Giữ nhiễu" (tắt nhiễu thì mọi profile cùng hash máy thật) |
| 3 | Mọi profile một cấu hình (M4 Max, 16 nhân, 32 GB, 2 cỡ màn) | một phần (thêm Mac Studio + màn ngoài); chưa đo màn ngoài |
| 4 | Ẩn và hiện cửa sổ báo hai màn hình khác nhau | không (`--screen-info` chỉ tác dụng khi ẩn) |
| 5 | Không profile nào ở macOS 27 | được; cần sửa cả test của phiên UI (`create-preview.test.js`) |

Phần cổng dựng lại làm dở trước khi đổi hướng: `out/score/round-07/rebuild-gate-wip.diff`, chưa rà soát, chưa commit. Chưa đo: Chrome 155 bản thương hiệu; MacBook thật; thanh cảnh báo cờ lạ chưa xem bằng mắt (đo `outer − inner` 87 có và không cờ). Profile thật 15 → 15, `TEST-` còn 0.

Quyết định của chủ dự án (2026-12-03, "vậy cứ tạm thời khai theo chip máy"): profile mới tiếp tục chỉ khai chip của máy chủ. Chưa đo: bảng năng lực GPU của các chip Apple khác đời có giống máy này không (cần Chrome thật trên một Mac chip khác); font cài thêm ngoài danh sách 71 tên có lộ không.

## Vòng 8: đội máy Mac mới bớt đồng loạt, thêm macOS 27 (2026-12-03)

Số thô: `out/score/round-08/REPORT.md`, `fleet.json`, `score.txt`, patch `round8.diff`. Người chấm: người rà soát độc lập Sonnet 5.5 của phiên vòng 8 (PASS); phiên điều phối chạy lại `npm test` (383/383 cây làm việc), thử áp patch lên `HEAD`, và đếm lại `fleet.json` bằng REFL (8 profile, 8/8 cổng 26/26, 2 preset chia 4/4).

Phát hiện: máy chủ là **Mac Studio** (Mac16,9, M4 Max 16 nhân, 64 GB, ba màn ngoài), không phải MacBook.

| Đo trên 8 profile `TEST-` mới | Vòng 7 (6 profile) | Vòng 8 |
|---|---|---|
| Điểm bảng 24 mục | 45/55 | 46/55 |
| Cổng profile mới | 6/6 đạt 26/26 | 8/8 đạt 26/26 |
| Kiểu máy | 1 (MacBook Pro M4 Max) | 2 (MacBook Pro 4, Mac Studio 4) |
| Cỡ màn | 2 | 4 (1512x982@2, 1728x1117@2, 2560x1440@1, 3840x2160@1) |
| Bản macOS | 5, không cái nào 27 | 6; 5/8 profile ở macOS 27 |
| Chip / số nhân / bộ nhớ | 1 / 1 / 1 | 1 / 1 / 1 (14 nhân API từ chối; mọi M4 Max ≥ 32 GB) |
| Mic / camera hợp với máy khai | 0/6 | 4/8 (Mac Studio không có là đúng; 4 MacBook vẫn trượt) |

Đã thêm: preset `mac_studio_m4_max_16c` (chỉ khai macOS 27, màn ngoài 3840x2160 và 2560x1440 dpr 1 đo từ Chrome thật máy này), `MAC_PLATFORM_VERSIONS[27]`, bốc máy bám tỉ lệ MacBook : Studio = 70 : 30. Tỉ lệ macOS 15 / 26 / 27 là suy ra, không có số liệu. Còn trượt: mic / camera ở profile MacBook; nhiễu canvas (chủ dự án giữ); ẩn ≠ hiện (Studio màn 4K thì chỉ còn lệch `isExtended` và thanh cuộn); 3/8 profile chưa ở macOS 27 (đúng theo tỉ lệ đã chọn). Code vòng 8 chưa commit.

Quyết định của chủ dự án (2026-12-03, "Chỉ Mac Studio"): profile Mac mới trên máy này chỉ khai Mac Studio; MacBook giữ trong bảng với tỉ lệ 0. Phiên vòng 8 đang sửa và đo lại; số đo ghi sau.

### Vòng 8, phần "Chỉ Mac Studio" (đo lại 2026-12-03)

Số thô: `out/score/round-08/REPORT.md` mục 9, `studio.json`, `score-studio.txt`. Người rà soát độc lập Sonnet 5.5 PASS; phiên điều phối chạy lại `npm test` (416/416 cây làm việc; `HEAD` + `round8.diff`: 265 test, 264 đạt, 1 bỏ qua, 0 trượt).

| 8 profile `TEST-` mới | 70 : 30 | Chỉ Mac Studio |
|---|---|---|
| Điểm bảng 24 mục | 46/55 | 48/55 = 87,3% |
| Cổng 26/26 | 8/8 | 8/8 |
| Mic / camera hợp máy khai (dòng 11) | 4/8 | 8/8 |
| Cỡ màn / bản macOS / `availHeight` / cỡ cửa sổ | 4 / 6 / 5 / 8 | 2 / 2 / 4 / 8 |
| Bản macOS lớn | 26 và 27 | chỉ 27 |

Loại máy chủ đọc từ macOS (`hostFormFactor()` trong `src/platform/macos.js`); máy để bàn chỉ bốc hàng để bàn cùng chip, hàng khác giữ trọng số 0. Cái phải trả: mọi profile Mac mới ở đây là Mac Studio macOS 27 (thanh menu màn ngoài chỉ đo được trên 27). Còn trượt: nhiễu canvas (giữ theo quyết định), hash không như máy cùng đời, đa dạng đội máy, ẩn ≠ hiện (profile 4K không Dock chỉ còn lệch `isExtended` và thanh cuộn). Tỉ lệ màn 60 : 40, bản 27.x 60 : 25 : 15, Dock, cửa sổ đều là suy ra.

## Vòng 9: ẩn / hiện, font của máy, chấm lại độc lập (2026-12-03)

Số thô: `out/score/round-09/REPORT.md`, `fleet.json`, `score.txt`, `regrade/REGRADE.md`, patch `round9.diff`. Người chấm: grader độc lập Sonnet 5.5 của phiên vòng 9 (3 lượt, PASS) và một người chấm lại bảng 24 mục từ JSON thô; phiên điều phối chạy lại `npm test` (559/559 cây làm việc) và thử áp patch lên `HEAD` (`d67c136`).

Chủ dự án (2026-12-03): "cỡ màn hình thích màn hình nào mà chẳng được ?", "hợp lý về thông số màn hình là được mà ?" → Mac Studio khai nhiều cỡ màn, chỉ cần các số nhất quán.

| 8 profile `TEST-` mới | Vòng 8 (chỉ Mac Studio) | Vòng 9 |
|---|---|---|
| Cổng ẩn 26/26 / cổng khi hiện 24/24 | 8/8 / – | 8/8 / 8/8 |
| Cỡ màn | 2 | 5 trong 8 profile (bảng có 6: 2560x1440, 3840x2160 đo trên màn thật; 1920x1080, 3440x1440, 1920x1200, 2560x1080 suy ra) |
| `isExtended` và thanh cuộn ẩn = hiện | 0/8 | 8/8 |
| Mọi số đo không cần quyền ẩn = hiện (dòng 23) | 0/8 | 3/8 |
| Điểm 24 mục | 48/55 | 48/55 (cận trên); 40/55 nếu chỉ tính cái chứng minh được |

Phát hiện:
1. Font người dùng tự cài `MF Serif Viet` (`~/Library/Fonts`) thấy được ở mọi profile và ở Chrome thật, không cần quyền; AdsPower `fonts` không chặn được (đo 3 cách đặt). Chờ chủ dự án: gỡ / dời font, hoặc chạy AdsPower dưới tài khoản macOS riêng (chưa đo).
2. Ngôn ngữ hệ thống của máy (`vi-VN`) lộ qua giọng đọc đứng đầu khi ẩn (`Linh`) ở profile khai `en-US`; khi hiện là `Samantha`. Chưa sửa.
3. Người chấm lại: dòng 16 chỉ chứng minh nước proxy ở 2/8 (`ip_country` AdsPower trả null), dòng 19 chỉ đo 2 profile, dòng 23 là 3/8 chứ không phải 4/8. Trọng số còn chưa ai duyệt; người chấm đề nghị đổi (gộp 20 + 21, bỏ 24, tăng 22 và 4).
4. Dòng thiếu trong bảng: font tự cài, ngôn ngữ máy qua giọng đọc, tên màn thật giống nhau ở mọi profile (sau quyền `window-management`), `isExtended` true ở cả 8, gamut khi hiện.

Không nhận: màn dpr 2 (Studio Display 5K…), chưa có số đo thanh menu. Code vòng 9 chưa commit.

Còn mở, ngoài ưu tiên hiện tại (phiên "UI điều phối" báo 2026-12-03): dựng lại profile thật từ gói giữ nguyên proxy gốc (`src/browser/session/import.js`, nhánh không `--test`: `user_proxy_config: bundle.config.user_proxy_config`) và không kiểm proxy đó còn trống không. Dashboard nay tự gán proxy trống cho profile mới, nên proxy gốc có thể đã bị profile mới lấy trong lúc profile cũ nằm ngoài AdsPower → hai profile chung một proxy. Phiên điều phối đã đọc code và thấy đúng là không có bước kiểm; chưa chạy, chưa có test. Hướng sửa được đề nghị: trước khi dựng lại kiểm proxy gốc còn trống, đang bị dùng thì dừng và hỏi, không tự đổi proxy.

## Vòng 10: ngôn ngữ hệ thống của máy không lộ qua profile mới (2026-12-03)

Số thô: `out/score/round-10/REPORT.md`, patch `round10.diff`. Người chấm: agent độc lập Sonnet 5.5 của phiên vòng 10 (3 lượt, PASS 19/19); phiên điều phối chạy lại `npm test` (708/708 cây làm việc) và thử áp patch lên `HEAD` (`2bafc39`).

| | Kết quả |
|---|---|
| Lỗi nêu ở vòng 9 (giọng `Linh` ở profile `en-US` khi ẩn) | không còn tái hiện: đã được sửa trong vòng 9 (lưu `-AppleLanguages` cùng profile), đo lại 3 profile, ẩn = hiện ở mọi mục |
| 16 profile `TEST-` mới (hai đợt 8) | cổng ẩn 16/16 đạt 26/26; cổng khi hiện 16/16 đạt 24/24 |
| Mục mới "ngôn ngữ máy chủ không lộ" | 16/16 |
| 18 ngôn ngữ đứng đầu × 20 danh sách so với Chrome thật cùng ngôn ngữ (giọng, câu báo lỗi, ô biểu mẫu, font mặc định) | 18/20 trước sửa, 20/20 sau sửa (`en-PH` bị ghim giao diện Filipino) |
| Cổng thật trên mọi danh sách của bảng quốc gia (ẩn) | 39/50 đạt |
| Dòng 23 (ẩn = hiện, không cần quyền) | 1/8 và 5/8; trần là số profile bốc trúng cỡ màn máy có, không đổi do bản sửa |

Cổng nay kiểm thêm: `Intl` locale cùng ngôn ngữ chính, giọng mặc định và câu báo lỗi đúng với ngôn ngữ đứng đầu, ẩn và hiện.

Còn mở:
1. **11/50 danh sách quốc gia trượt cổng** vì AdsPower chèn thêm thẻ (`en-GB` hoặc `en-US`) vào `navigator.languages`: mọi danh sách CA, hai AU, ba IN, hai PH, một GB. Proxy AU, CA, IN hiện không tạo được profile đạt cổng. Có từ trước vòng 10.
2. `Intl` locale do AdsPower đặt (`fr-FR` thay vì `fr`; `en-AU` / `en-CA` / `en-IN` định dạng khác Chrome thật); hai đối số đã thử không đổi được.
3. Profile `en-*` hiện ô ngày Day/Month/Year theo vùng của máy chủ.
4. Profile thật 15 → 16 trong lúc đo: profile thứ 16 do dashboard tạo ("Tạo nhanh từ dashboard"), không phải vòng 10.
5. Một đợt đo hiện cửa sổ có dấu hiệu người chạm vào cửa sổ (suy ra), làm lệch 3 số đo; đợt 2 không bị.
Code vòng 10 chưa commit.

## Vòng 11: mọi danh sách ngôn ngữ theo nước phải ra profile đạt cổng (2026-12-04)

Số thô: `out/score/round-11/REPORT.md`, `gate50.json`, patch `round11.diff`. Người chấm: grader độc lập Sonnet 5.5 của phiên vòng 11 (2 lượt); phiên điều phối chạy lại `npm test` (752/752 cây làm việc) và thử áp patch lên `HEAD` (`f357c2d`). Chỉ chạy ẩn, không mở cửa sổ hiện.

| | Trước | Sau |
|---|---|---|
| Cổng thật (ẩn) trên 50 danh sách của bảng quốc gia | 39/50 | 50/50, mỗi danh sách 24/24 |
| 8 profile `TEST-` mới | – | cổng ẩn 8/8 đạt 26/26; ngôn ngữ máy chủ không lộ 8/8 |
| `Intl` (ngày, tiền) như Chrome thật: AU / IN / CA | 0/2, 0/3, 0/3 | 2/2, 3/3, 3/3 |
| Giọng mặc định như Chrome thật: AU / IN | 2/2, 3/3 | 0/2, 0/3 (`Daniel/en-GB`; đánh đổi đã đo) |

Nguyên nhân: AdsPower nở danh sách khai (thêm `en-GB` khi có `en-AU/CA/IN/PH` mà thiếu `en-GB`; thêm `en-US` ở vài danh sách); Chrome 158 thật đặt cùng danh sách thì giữ nguyên 21/21. Sửa: đổi 12 vị trí của bảng sang danh sách AdsPower giữ nguyên và trùng mặc định Chrome thật của Mac nước đó (AU, IN → `en-GB,en-US,en`; CA, PH → `en-US,en`) hoặc mặc định cộng một ngôn ngữ người dùng thêm. Cổng không nới.

Còn mở: giọng mặc định AU / IN; chuỗi `Intl` locale của `fr-FR`, `de-DE`, `es-ES`, `it-IT`; `navigator.language` của CA / PH / IN / AU không còn mang mã nước. Chưa chạy: cửa sổ hiện cho các danh sách mới; proxy ngoài VN (50 danh sách đều đo qua proxy thử VN); trang chấm bên ngoài. Profile thật 17 → 17 (dashboard đã tạo thêm trước vòng này), `TEST-` còn 0. Code vòng 11 chưa commit.

## Vòng 12: profile mới nhìn từ mạng, và giá trị lấy từ máy chủ (2026-12-04)

Số thô: `out/score/round-12/REPORT.md`. Người chấm: agent độc lập Sonnet 5.5 của phiên vòng 12 (lượt 1 FAIL 26/33, lượt 2 PASS 14/15, lượt 3 PASS 6/6). Chỉ chạy ẩn. Không sửa code: `round12.diff` rỗng. Đối chứng: Chrome for Testing 155.0.8059.39 (chủ dự án cho tải lại, "Có, cho tải") và Chrome 158 đã cài (chủ dự án: "có thể đối chứng cả 158"), cùng proxy thử.

| | Kết quả |
|---|---|
| TLS ClientHello (JA3 / JA4, cipher, nhóm có khóa hậu lượng tử, extension), HTTP/2 SETTINGS, thứ tự header, `sec-ch-ua*` | profile = Chrome 158 ở 16/16 profile; hai bản Chrome thật khác nhau ở 3 chỗ, profile theo 158 |
| Cổng thật, ẩn, hai lượt 8 profile | 8/8 và 8/8 đạt 26/26 |
| 206 số đọc không cần quyền | 196 giống nhau ở cả 8 profile; so với Chrome 158 trên máy này khác 2 |

Chỗ còn lệch hoặc nối các profile với máy này:
1. **Dấu TCP là của máy chủ proxy**, trình duyệt không đổi được; ba proxy thử cho cùng một dấu. Chưa đo proxy thật nào.
2. Font tự cài `MF Serif Viet` (như vòng 9): chờ chủ dự án gỡ.
3. Tên màn hình thật (`XG2730D-4K`, `ARZOPA`) giống nhau ở 8/8 profile, chỉ đọc được sau quyền `window-management`.
4. Sáng / tối theo máy: mọi profile đổi cùng lúc với máy. Có cờ ghim được; chờ chủ dự án quyết.
5. `LanguageDetector.availability()` = `unavailable` ở 16/16 profile, hai Chrome thật trả `downloadable`: dấu riêng của nhân AdsPower, chưa tìm ra nguyên nhân.
6. Nhãn thiết bị âm thanh rỗng sau khi cấp quyền mic (Chrome thật có nhãn): chưa tìm nguyên nhân.
7. AdsPower mở profile với `--proxy-bypass-list` gồm ba tên miền của AdsPower: các tên đó đi thẳng từ IP máy (đọc tham số, chưa đo lưu lượng).

Số profile: vòng 12 đếm 16 profile thật ở mọi lượt (vòng 11 ghi 17); vòng 12 không đụng profile thật; vì sao còn 16 chưa điều tra. Script `clean.mjs` / profile `TEST-auto…` mà phiên API thấy không phải của vòng 12.

## Vòng 13: ba số đọc riêng của nhân / cách mở AdsPower (2026-12-04)

Số thô: `out/score/round-13/REPORT.md`. Người chấm: agent độc lập Sonnet 5.5 của phiên vòng 13 (2 lượt). Chỉ chạy ẩn. Không sửa code: `round13.diff` rỗng (0 byte, phiên điều phối kiểm). 8 profile `TEST-` mới: cổng ẩn 8/8 đạt 26/26.

| Mục | Đo được | Sửa? |
|---|---|---|
| `LanguageDetector.availability()` = `unavailable` (Chrome thật: `downloadable`) | 8/8 profile; không cờ nào tái hiện trên Chrome thật | không; nguyên nhân suy ra là trong nhân AdsPower |
| Nhãn thiết bị âm thanh rỗng sau quyền mic | do `media_devices` `1` / `2`; đặt `0` thì giống Chrome thật từng chữ nhưng mọi profile cùng đưa tên màn hình của máy (`ARZOPA`, `XG2730D-4K`). `deviceId` / `groupId`: 0 giá trị dùng chung giữa các profile ở mọi cài đặt | đánh đổi, chờ chủ dự án chọn; mặc định giữ `1` |
| `--proxy-bypass-list` (`download.`, `start.`, `sys.adspower.net`) | mở kiểu mặc định: trang khởi động và `sys.adspower.net/conf` đi thẳng từ IP máy; mở kiểu của cổng (`ip_tab` 0, `proxy_detection` 0): 0 request đi thẳng. **Script của trang bất kỳ ép được trình duyệt gọi thẳng ba tên miền đó** (`fetch`, `<img>`, `WebSocket`); trang bên thứ ba không đọc được IP máy ở các URL đã thử. Launch arg lưu chỉ nối thêm, không bỏ được | không |
| Cờ AdsPower khác | không giá trị đã đo nào đổi vì cờ; thiếu header `x-browser-*` và `chrome.runtime` của Chrome thương hiệu trên host Google; rAF đầu tiên chậm hơn (26–33 ms so 4–7 ms), chưa rõ nguyên nhân | không có cờ |

Việc nối tiếp, chưa làm: (1) trang khởi động gọi API ứng dụng AdsPower ở cổng 20725 trên địa chỉ máy, chưa thử một trang bên thứ ba có gọi / đọc được không; (2) mỗi điều hướng gửi một request `browserext.adspower.net/.../phishing_sites/check` qua proxy, nội dung chưa đọc; (3) chủ dự án chọn `media_devices`; (4) chủ dự án quyết có mở profile không trang khởi động AdsPower.

Số profile thật, có đối chiếu danh sách mã: 16 đầu vòng, 17 cuối vòng, 0 mất, 1 thêm (`k1jpmbhm`, tạo 19:30:35Z, không phải của vòng 13).
Thử thêm ở phiên vòng 12 (chủ dự án giao trực tiếp): ghim sáng / tối bằng cờ khởi chạy tạo mâu thuẫn header; ghi cài đặt giao diện Chrome thì nhất quán, cổng 24/24 trên `TEST-`; chưa sửa code.

## Vòng 14: trang web trong profile biết/gọi được gì ở máy qua AdsPower (2026-12-04)

Số thô: `out/score/round-14/REPORT.md`, patch `round14.diff`. Người chấm: agent độc lập Sonnet 5.5 của phiên vòng 14 (2 lượt, PASS; lượt 1 tìm 9 lỗi báo cáo, đã sửa). Chỉ chạy ẩn. Phiên điều phối chạy lại `npm test` (865/865 cây làm việc; `HEAD` + patch: 299 test, 298 đạt, 1 bỏ qua, 0 trượt), áp patch lên `HEAD` sạch.

Ba câu trả lời phần A (trang bên thứ ba mở trong profile):
1. **Biết AdsPower đang chạy trên máy: CÓ, dễ.** `fetch` tới `127.0.0.1:20725` phân biệt được cổng mở/đóng qua thời gian và loại lỗi, không cần cookie.
2. **Đọc dữ liệu profile/máy: CÓ, nhưng chỉ từ gốc `localhost`/`127.0.0.1` (mọi cổng) hoặc chính các tên miền AdsPower; KHÔNG từ trang Internet công khai thường.** CORS cổng 20725 cho mọi cổng localhost đọc `GET /api/getBrowserInfo?id=<profile_id>` → 44 trường gồm cả cấu hình proxy (host, user, password), IP, nước.
3. **Kích hoạt hành động: chưa xác lập (dừng theo luật).** Cổng 20725 có `POST /api/update` trong whitelist 22 route không cần token; chỉ đo được preflight `OPTIONS` thành công từ gốc localhost, không gửi POST thật.

**Bị động quan trọng:** nhân SunBrowser của AdsPower KHÔNG chặn request loopback/LAN từ gốc công khai theo Local Network Access của Chrome (Chrome 158 và CfT 155 chặn hẳn). Nên một trang công khai mở trong profile có thể dò các máy chủ loopback/LAN khác trên máy (server dev, máy in, router). Có cờ `launch_args` chặn được nhưng phá trang khởi động AdsPower → không bật mặc định, để chủ dự án tự thêm nếu muốn.

Phần B — `phishing_sites/check`: extension "AdsPower Assistant" gửi `POST` **mảng hostname** (không phải URL đầy đủ, không có id trong thân) qua proxy mỗi lần điều hướng; nhưng cookie `BROWSER_ID` (= profile id) vẫn gắn, nên tên miền AdsPower vẫn biết profile. Tắt được qua `chrome.storage.local` của extension (6→0), không có đường API chính thức.

Phần C–D — **đã sửa (patch, chưa commit):** `exportProfile`, `compareWithBundle`, `verifyProfile` (trong `src/browser/session/`) nay mở với `{ip_tab:0, proxy_detection:0}` nên không tải trang khởi động → request đi thẳng từ IP máy giảm về 0 (trước: 5–7 request/lần). Đường mở cho người dùng xem (`actions.open`, login-runner, cookie-refresh, proxy-country) cố ý giữ trang khởi động. 4 profile mới vẫn qua cổng 26/26. Profile thật 17 → 17, 0 mất 0 thêm (đối chiếu id), `TEST-` còn 0.

Chủ dự án quyết: (1) có thêm cờ LNA tùy chọn chặn dò loopback không; (2) CORS mọi-cổng-localhost của cổng 20725 nằm trong ứng dụng AdsPower, không sửa từ phía tool; (3) có cần đường ghi tắt `phishing_sites/check` không.

## Vòng 15: thử bù header `x-browser-*` của Google Chrome bằng extension (2026-12-04)

Số thô: `out/score/round-15/REPORT.md`. Người chấm: agent độc lập Sonnet 5.5 của phiên vòng 15 (2 lượt, 41/45, đã sửa). Chỉ chạy ẩn. Không sửa code, không patch. Chủ dự án hỏi "nếu AdsPower không làm được thì tôi tự thêm vào được không?" → "Có, chạy thử".

**Kết luận: KHÔNG thêm gì.** Thêm được (extension nạp được bằng `--load-extension`, trang thử không thấy nó, cổng vẫn 26/26), nhưng không thêm cho giống được:
1. cả 5 header `x-browser-*` nằm sai vị trí trên dây ở mọi request (so Chrome 158: 85/85 lệch vị trí);
2. `x-sec-ch-ua-not-a-border` đổi giá trị mỗi 5 phút, rule tĩnh gửi giá trị cũ;
3. chế độ ẩn danh và vài host Google không được rule phủ.
Một request mang header đúng tên nhưng sai chỗ và giá trị cũ dễ lộ hơn là thiếu header (thiếu thì trông như Chromium / Chrome for Testing). Không header nào đạt hạng (a) "thêm được và không phân biệt được". `x-browser-validation` suy ra được từ UA (chạy Chrome 158 thật với UA 155), nhưng vẫn vướng vị trí; Chrome 155 có thương hiệu không có trên máy để xác nhận bộ 155, và không tìm được nguồn Google chính thức cho bộ cài macOS 155 cũ.

**Sửa lại số của vòng 13 (đo kỹ hơn):** trên `www.google.com`, profile THIẾU `chrome.runtime` và `x-client-data` chỉ ở LẦN MỞ ĐẦU có mạng; lần mở 2, 3 thì có, và component `admccjkm…` trả lời y như Chrome 158. Vậy khoảng cách trên host Google nhỏ hơn vòng 13 ghi. Còn thật sự thiếu: `meet.google.com` Hangouts component (`cpu.getInfo`, `nkeimhog…`) mà cả Chrome 158 lẫn CfT 155 đều có; `x-chrome-id-consistency-request`. Profile thật 17 → 17 (đối chiếu id), `TEST-` còn 0, không upload extension nào lên tài khoản.

## Vòng 16: nhân AdsPower 158 so với 155 (profile mới, Mac) (2026-12-04)

Số thô: `out/score/round-16/REPORT.md`, patch `round16.diff` (chỉ áp nếu chuyển 158, mặc định vẫn 155). Người chấm: agent độc lập Sonnet 5.5 của phiên vòng 16 (2 lượt). Chỉ chạy ẩn. Chủ dự án hỏi "chrome ads 158 hay 155 tốt hơn, giống thật hơn" và duyệt tải nhân 158 + thêm vào danh sách tỉ lệ 0 ("Có, cho tải 158"). Nhân 158 build 158.0.8127.37 đã có sẵn trên máy (không phải tải mới); `data/kernel-settings.json` nay 155:1, 156:0, 157:0, 158:0; profile mới vẫn chỉ 155.

**Kết luận: số đo KHÔNG cho thấy 158 giống Chrome thật hơn 155. Khuyến nghị giữ 155.**

| | 155 | 158 |
|---|---|---|
| TLS / HTTP/2 / header (tập, thứ tự) | trùng Chrome 158 và CfT, 6/6 | trùng, 6/6 |
| Trang chấm ngoài (2 profile/nhân) | — | giống hệt 155 |
| `Summarizer` / `LanguageModel` | `downloadable` như Chrome 158, 6/6 | **`unavailable` 6/6** (Chrome 158 thật: `downloadable`) → 158 KÉM hơn |
| Cổng mới, ẩn | 6/6 đạt 26/26 | 6/6 đạt 25/26 (`canvasStable` trượt giả: Chrome 158 thật cũng bất ổn canvas mặc định; cần `willReadFrequently:true`, patch làm cổng yếu đi, chưa chạy cổng đầy đủ với patch) |
| Chuẩn tốt nhất trên máy | CfT 155 (KHÔNG thương hiệu) | Chrome 158 đã cài (thương hiệu) → 158 kiểm được KỸ hơn, không phải THẬT hơn |

Lý lẽ duy nhất nghiêng về 158 là **tuổi bản** (số công khai bên ngoài, chưa kiểm phương pháp, không có riêng macOS): Chromium Dash Stable Mac — 159 ra 02/12, 158 ra 04/11, 155 ra ~15/10; hôm nay 155 cách bản mới nhất 4 bản lớn, 158 cách 1. Việc người dùng thật tự cập nhật không đo được trên máy này.

`LanguageDetector` `unavailable` (vòng 13) cũng còn trên 158 (nhân AdsPower). Chưa chạy: `retire` → dựng lại trên 158, cửa sổ hiện trên 158, Chrome 155 bản thương hiệu, cổng đầy đủ với `round16.diff`. Chuyển sang 158 (nếu chủ dự án muốn) cần: áp `round16.diff` (`src/browser/adspower/gate-probe.js`, làm cổng canvas yếu đi — cân nhắc), đặt tỉ lệ 155:0/158:1 trên dashboard, chấp nhận thụt lùi `Summarizer`/`LanguageModel`, đo lại `retire`/hiện cửa sổ. Profile thật 17 → 17 (đối chiếu id), `TEST-` còn 0.

Việc chờ làm — ghim sáng / tối cho profile tạo mới (phiên vòng 12 báo 2026-12-04: chủ dự án trả lời «Áp dụng» ở phiên đó cho câu «Có áp cách ghi cài đặt giao diện cho profile tạo mới không?»; phiên điều phối không thấy lời này trực tiếp). Cách làm đã đo trên `TEST-` (`out/score/round-12/REPORT.md` mục 10–12, `trial-day.mjs`, `trial-window.mjs`): ghi `browser.theme.color_scheme` và `color_scheme2` (1 sáng, 2 tối) vào `Default/Preferences` của thư mục dữ liệu, lúc profile đã đóng và SAU khi đạt cổng (ghi rồi thì không còn xóa thẳng được theo luật 1); thư mục lấy bằng `findCacheDir`; đọc lại Preferences sau khi ghi vì cổng không kiểm mục này. KHÔNG dùng cờ `--blink-settings=preferredColorScheme` (header vẫn theo máy, cổng `screen` trượt). Dựng lại / khôi phục không bốc lại. Tỉ lệ: phiên vòng 12 báo chủ dự án trả lời «luôn để sáng nếu để tối thì sẽ tuỳ chỉnh riêngt» → mọi profile tạo mới ghi giá trị 1 (sáng), không bốc ngẫu nhiên; tối chỉ khi chỉnh riêng từng profile (chưa rõ "chỉnh riêng" là tự đổi trong Chrome hay cần tùy chọn trong tool: chưa được yêu cầu, không tự thêm). Dựng lại không được ghi đè cài đặt đã theo bản sao thư mục. Đã đo: ép sáng trên máy tối 2/2 (ẩn). Chưa đo: hộp thoại cài đặt của Chrome, người dùng tự đổi giao diện, `retire` profile thật, Windows. Chưa giao cho phiên nào.

## Vòng 17: trang thật đối xử với profile mới thế nào, so với Chrome thật (2026-12-04)

Số thô: `out/score/round-17/REPORT.md`; dựng lại bảng: `node out/score/round-17/table.mjs 1 2 --proxy` (phiên điều phối đã chạy lại, khớp báo cáo từng ô). Không sửa code. Chấm độc lập (Sonnet 5.5 của phiên vòng 17): vòng 1 đạt 51/62 (số đếm và bảng 39/40; lỗi chủ yếu ở câu kết luận nói quá), vòng 2 đạt 16/19, ba lỗi câu chữ còn lại đã sửa và không chấm lại. Lý do có vòng này: chủ dự án nói điểm trang chấm chưa đủ cơ sở, nên đo kết quả trên trang đích. Chỉ chạy ẩn, không đăng nhập, không bấm hay giải CAPTCHA, 3 proxy thử VN, một buổi chiều.

Bốn nhánh: A = profile `TEST-` mới nhân 155 (3 profile, cổng ẩn 26/26); B = Chrome 158 đã cài; C = Chrome for Testing 155; D = Chrome 158 không proxy. B, C, D là headless đã che chữ `HeadlessChrome` trong User-Agent (mất client hint độ chính xác cao), **không phải Chrome như người dùng thấy**. A, B, C cùng IP ra ở từng proxy.

**Kết luận: không thấy trang nào đối xử với profile mới tệ hơn cả hai chuẩn Chrome quá một lượt. Đây không phải bằng chứng "bằng nhau"** (mỗi ô tối đa 6 lượt = 3 IP × 2 đợt; 6/6 so 6/6 không loại được chênh lệch vài chục phần trăm).

| Trang (hệ bảo vệ) | A profile | B Chrome 158 | C CfT 155 | D không proxy |
|---|---|---|---|---|
| Google search | **0/4** | **2/4** | 0/4 | 4/4 |
| YouTube | 6/6 | 6/6 | 6/6 | 4/4 |
| reCAPTCHA v3 (điểm 0,9) | 6/6 | 6/6 | 6/6 | 4/4 |
| Stack Overflow (Cloudflare, tự qua) | 6/6 | 6/6 | 6/6 | 4/4 |
| Turnstile managed (có token) | 0/3 | 0/3 | 0/3 | 0/2 |
| Etsy (DataDome) | 4/5 | 4/5 | 4/5 | 4/4 |
| Walmart (HUMAN) | 5/6 | 5/6 | 6/6 | 4/4 |
| realestate.com.au (Kasada) | 6/6 | 6/6 | 6/6 | 4/4 |
| Home Depot (Akamai) | 0/3 | 0/3 | 0/3 | 0/2 |
| Amazon | 6/6 | 6/6 | 6/6 | 4/4 |
| Reddit | 3/5 | 4/5 | 4/5 | 4/4 |

- **Google là chênh lệch duy nhất chưa giải thích:** hai lượt được của B đều ở proxy 1 (B 2/2, A 0/2, C 0/2). Kết luận: không biết (2 so 0 trên một IP không đủ để nói A kém B; A và C cùng chạm sàn nên cũng không biết A có bằng C). Giả thuyết chưa thử: header `x-browser-*` (vòng 15), bản 158 so 155, hoặc ngẫu nhiên.
- **IP ra có vẻ ảnh hưởng, nhưng chưa tách được:** cùng Chrome 158, Google 4/4 không proxy và 2/4 qua proxy (chênh cùng cỡ với chênh "không biết" ở trên; nhánh không proxy còn khác giờ chạy và cờ WebRTC). Proxy 0 bị Google, Etsy, Reddit từ chối ở cả ba nhánh (một lượt mỗi nhánh), sau lượt thăm dò `HeadlessChrome` của chính vòng này trên IP đó.
- **Chưa đo được:** Turnstile và Akamai (mọi nhánh ẩn đều trượt, kể cả IP máy).
- Cách lái bằng CDP không đổi kết quả ở Etsy và Reddit (16 lượt), nhưng hai trang này không cho kết quả lẫn lộn.
- YouTube, reCAPTCHA v3 demo, Amazon không từ chối cả trình duyệt tự xưng `HeadlessChrome` ⇒ ba hàng này không phân biệt được gì.

Việc đáng làm kế (cần chủ dự án đồng ý): đo lại ở **cửa sổ hiện** (B, C không cần che User-Agent; 1 đợt = 11 lượt mở, khoảng 1 giờ); Google trên proxy chưa bị gắn cờ; tài khoản đã đăng nhập; proxy nước khác.

Profile thật 16 → 15 (đối chiếu id): mất `k1jgiael`, `delete_time` 15:42:02 +07, đang trong thùng rác AdsPower. Không do vòng 17 (lệnh xóa duy nhất của vòng chạy khoảng 17:58 với 3 id `TEST-`). Dashboard 8790 không có việc xóa nào cho id này (`data/ui/state.json`, 15 việc gần nhất); thư mục dữ liệu của nó không còn; `data/bundles` không có gói. **Ai xóa: chưa biết.** `TEST-score17` còn 0.

### Vòng 17b: nhân AdsPower 158 so với Google Chrome 158 trên trang đích (2026-12-04)

Chủ dự án yêu cầu: «đo thêm nhân 158 của ads so với chrome 158 google». Số thô: `out/score/round-17/REPORT-17b.md`, `out/score/round-17b/` (phiên điều phối chạy lại `table.mjs`, khớp từng ô). Ba nhánh cùng IP ra, cùng 11 trang, hai đợt (20:04–21:17 +07), chạy ẩn và tắt tiếng: A155 và A158 = profile `TEST-` mới nhân AdsPower 155.0.8059.40 / 158.0.8127.37 (3 cặp, khác nhau chỉ ở nhân; cổng ẩn 26/26 và 25/26 với trượt giả canvas đã biết); B = Google Chrome 158.0.8127.108 đã cài (headless, che User-Agent). Chấm độc lập (Sonnet 5.5 của phiên vòng 17): đạt 49/54 (số liệu 36/37), sáu lỗi câu chữ đã sửa, không chấm lại.

| Trang | A155 | A158 | B Chrome 158 |
|---|---|---|---|
| Google search | 0/2 | 0/2 | 0/2 |
| YouTube | 5/6 | 6/6 | 6/6 |
| Walmart | 5/6 | 6/6 | 6/6 |
| reCAPTCHA v3, Stack Overflow, Etsy, realestate.com.au, Amazon, Reddit | 6/6 mỗi trang | 6/6 | 6/6 |
| Turnstile, Home Depot | 0/1 mỗi trang | 0/1 | 0/1 |

- **A158 so với Chrome 158:** cùng loại kết quả ở 52/52 cặp lượt (48 cùng được, 4 cùng bị từ chối). Không trang nào tách được hai bên; không phải bằng chứng được đối xử như nhau.
- **A158 so với A155:** khác 2/52 cặp, cả hai trong cùng một lượt mở (đợt 2, proxy 2, A155 đi cuối) nên không độc lập. Không kết luận được 158 hơn 155.
- **Google:** không biết; cả ba bị `/sorry`, kể cả Chrome 158 (chiều cùng ngày nó được 2/4).
- **Header:** trên document Google / YouTube chỉ Chrome 158 gửi `x-browser-*` (22/22; A155 0/23, A158 0/21). Lên nhân 158 không bù được. `x-client-data` có ở profile từ đợt 2 (cả hai nhân).

Khuyến nghị giữ 155 của vòng 16 không đổi: vòng này không đưa thêm lý do nào để chuyển. Profile thật 15 → 15 (đối chiếu id), `TEST-` còn 0, `data/kernel-settings.json` không đổi.

### Vòng 17c: hCaptcha và Turnstile, chủ dự án tự bấm ô ở cửa sổ hiện (2026-12-05)

Số thô: `out/score/round-17c/REPORT-REAL.md`, `real-2026-12-05T14-36-07/results.json` (phiên điều phối đếm lại từ `rows`, khớp). 18 cửa sổ hiện, tắt tiếng, 3 proxy thử × 2 lượt, 27 lần bấm của chủ dự án; script chỉ quan sát, không gửi chuột hay phím. Lúc ghi mục này bản báo cáo còn đang được agent độc lập chấm.

| Ô | A155 | A158 | B Google Chrome 158 |
|---|---|---|---|
| hCaptcha (trang demo của NopeCHA, sitekey cố định): bấm xong bị đưa thử thách | 3/3 | 3/3 | 3/3 |
| Turnstile managed (`peet.ws`): bấm xong có token | 6/6 | 6/6 | 6/6 |

- Turnstile: lần đầu đo được; cả ba qua sau một lần bấm. Số lượt nhỏ, không phải bằng chứng bằng nhau.
- hCaptcha: trang không phân biệt được ba nhánh. **Đối chứng của chủ dự án (2026-12-05, một lượt, Chrome dùng hằng ngày, không proxy, không CDP): cũng "Bị thử thách".** ⇒ trang / sitekey này đưa thử thách cả cho Chrome thật trên IP nhà; kết quả không nói gì về fingerprint của profile. Chủ dự án nêu: «hcaptcha chỉ có finger tốt thì mới k có xác minh» — muốn đo điều đó cần một trang hCaptcha mà Chrome thật của chủ dự án qua không bị thử thách.
- Một lượt A155 không chắc (khung thử thách lóe rồi có token sau khoảng 4 s). Khoảng 5 phút đầu chồng giờ với đợt đo của phiên vòng 16 trên cùng proxy (`NOTE-overlap.md`).
- Profile thật 16 → 16 (đối chiếu id), `TEST-` còn 0.

Phiên vòng 16, cùng ngày, theo lời chủ dự án nói trong phiên đó («tôi muốn có cái nhìn khác quan hơn tiếp tục test đi»): đo lại 155 so với 158 trên 11 trang đích (`out/score/round-16s/`), 0/50 cặp khác; gộp với vòng 17b là 2/102, không phát hiện khác biệt. Phiên điều phối chưa đối chiếu số này.

## Vòng 18: profile tạo mới luôn giao diện sáng (2026-12-05)

Số thô: `out/score/round-18/REPORT.md`, patch `round18.diff` (11 file, CHƯA commit; đụng `src/ui/actions.js` của phiên giao diện, 14 dòng). Lời chủ dự án: «luôn để sáng nếu để tối thì sẽ tuỳ chỉnh riêngt», «tạo thử 1 profile sau khi đã hoàn thiện hết đi. update hết đi sau đó tôi sẽ kiểm tra thử xem xem». Chấm độc lập (Sonnet 5.5 của phiên vòng 12): 7/11 chưa đạt → 11/11 → lượt cuối 10/11, lỗi câu chữ đã sửa. Phiên điều phối đọc báo cáo, chưa chạy lại `npm test` (phiên con báo 1301/1301 trên cây làm việc).

- Code: sau khi cổng đạt và profile đã đóng, ghi `browser.theme.color_scheme` / `color_scheme2` = 1 vào `Default/Preferences` (`src/browser/adspower/appearance.js`, `setNewProfileAppearance`); chỉ cho profile tiến trình vừa tạo rỗng; dựng lại / khôi phục không gọi.
- Đo, máy đang Dark, ẩn: 3 profile `TEST-` qua đường «Tạo profile» của dashboard, cổng 26/26, trang thấy sáng sau 2 lần mở; cổng chạy lại sau khi ghi 24/24 (profile thứ tư); profile chỉnh tối bằng tay giữ tối sau `retire` → dựng lại. Chưa đo cửa sổ hiện.
- Dashboard 8790 đang chạy (khởi động 20:17) dùng code cũ: profile tạo từ đó chưa được đặt sáng cho tới khi khởi động lại — chờ chủ dự án.
- Profile để chủ dự án tự kiểm: `TEST-chu-du-an-kiem-2026-12-05` (#1228), nhân 155, proxy thử 16, cổng 26/26, sáng, đang đóng, để nguyên. Không profile thật nào mất; #1225 là profile chủ dự án tự tạo qua dashboard.

Chủ dự án báo 2026-12-05: #1225 «bị captcha» — «hcaptcha, lúc đăng ký tài khoản, đăng nhập mới luôn»; và «tôi đoán các nền tảng biết cách mà chúng ta sử dụng proxy trên chrome». Trang nào, proxy nào: chưa biết. Đề xuất chưa được trả lời: vòng đo "proxy lộ ra những gì" (loại IP, dấu TCP, độ trễ, rò DNS).

## Vòng 19: profile mới chỉ khai một màn, 2K hoặc 4K (2026-12-05)

Số thô: `out/score/round-19/REPORT.md`, patch `round19.diff` (15 file, CHƯA commit). Lời chủ dự án: «không nhất thiết phải khai đến 3 màn, có thể là 1 màn 2k hoặc 4k là được.» Chấm độc lập (Sonnet 5.5 của phiên vòng 9): 3 lượt, lượt cuối đạt. Phiên điều phối đọc báo cáo, chưa chạy lại test (phiên con: `HEAD` sạch + patch 1221 đạt / 0 trượt / 2 bỏ qua; cây làm việc 1319/1321, 2 trượt ở `src/ui/` do phiên khác đang sửa).

- Đổi: profile mới khai 1 màn tại (0,0), bốc bám tỉ lệ 1 : 1 giữa 2560×1440 và 3840×2160, dpr 1 (giả định: 4K dpr 1 như màn của máy này; phương án dpr 2 "trông như 1920×1080" chưa có đối chứng Chrome thật). Bốn cỡ cũ chỉ còn để dựng lại gói cũ. Cổng đòi đúng một màn; profile ba màn tạo trước vòng này sẽ trượt nếu bị chấm lại như profile mới.
- Đo ẩn, 4 profile `TEST-`: cổng 26/26 cả bốn; `isExtended` false, `availLeft` 0, dpr 1, `matchMedia` khớp; Chrome 158 thật headless cùng `--screen-info` cho cùng dạng.
- **Cửa sổ hiện CHƯA ĐO, và là chỗ yếu:** `--screen-info` chỉ có tác dụng khi ẩn. Mở hiện trên máy 3 màn này, trang gần như chắc thấy `isExtended` true và cỡ màn thật (profile khai 2K sẽ thấy 3840×2160) — suy ra từ vòng 9. Tức khai một màn chỉ đúng khi chạy ẩn; ẩn = hiện của vòng 9 mất. Đợt đo đề xuất: 4 cửa sổ, khoảng 4 phút, chờ chủ dự án cho phép.
- 18 profile không phải của vòng giữ nguyên id (#1225, #1228 không đụng); `TEST-` của vòng còn 0.

**Quyết định của chủ dự án (2026-12-06):** «ngẫu nhiên đi. cái tôi cần là thông số hợp lệ còn màn hình như nào mà chẳng đọcw miễn là nó tốt tốt ngang thông tin thiết bị rồi». Giữ cả 2K và 4K, bốc ngẫu nhiên đều (`pickOf(preset.screens)` trên `EXTERNAL_SCREENS` trong `src/platform/mac-presets.js`); không đổi code. Thước đo từ đây: thông số hợp lệ và khớp thiết bị đã khai, không phải cỡ màn cụ thể.

**Đối chứng hCaptcha của chủ dự án (2026-12-05):** Chrome thường ngày, IP nhà, bị thử thách trên trang demo và cả năm trang ứng viên (6/6). Trang demo không đo được fingerprint; dừng hướng đo bằng trang demo.

### Vòng 19, đợt cửa sổ hiện (2026-12-05; chủ dự án: «Có, chạy»)

`out/score/round-19/shown.json`, REPORT.md mục 5. 2 profile `TEST-` (2K, 4K) qua cổng ẩn 24/24, mỗi cái mở hiện 3 lần, 6/6 tắt tiếng. Chấm độc lập: đạt 4/6, số đo khớp file thô, sáu điểm câu chữ đã sửa và không chấm lại.

- `isExtended` true 6/6 khi hiện (khi ẩn: false). Máy ba màn lộ ở mọi lượt hiện.
- Profile khai 2K mở như đã lưu: trang thấy 3840×2160 (màn chính thật), vùng trống 2130 (khai 1340). Chuyển xuống màn 2560×1440 thì đúng cỡ nhưng `availTop` 2190.
- Profile khai 4K mở như đã lưu trên màn chính: cỡ, vùng trống, `availLeft` / `availTop`, p3 đúng như khai; chỉ `isExtended` khác (profile đo khai Dock 0).
- Gamut theo cờ đã lưu, không theo màn. Tham số đã lưu còn nguyên khi mở hiện. Cổng khi hiện 24/24 ở hai lượt như đã lưu (cổng chấp nhận `isExtended` và cỡ màn của máy khi hiện).
- Hệ quả: khai một màn chỉ đúng khi chạy ẩn; mở hiện trên máy này thì 4K trên màn chính lệch ít nhất. Phương án chờ chủ dự án: chỉ bốc 4K; hoặc đặt cửa sổ profile 2K sang màn 2560×1440 khi mở hiện; `isExtended` chỉ hết khi máy cắm một màn (suy ra).
- 18 profile khác giữ nguyên id, `TEST-` của vòng còn 0.

## Vòng 20: tắt nhiễu canvas / ảnh WebGL trên Mac, và chống trùng thiết bị (2026-12-06)

Chủ dự án yêu cầu kiểm kỹ hai dòng của bảng đối chiếu với bộ gốc "AdsPower脚本". Số thô: `out/score/round-20/raw.json`, `REPORT.md` (agent Sonnet 5.5 đo; phiên điều phối đọc lại `raw.json`). Không sửa code. 5 profile `TEST-`, ẩn, lần lượt, preset `mac_studio_m4_max_16c`, nhân 155.0.8059.40; profile không phải của vòng: 18 trước, 18 sau; `TEST-` của vòng còn 0.

| | Bật nhiễu (2 profile) | Tắt canvas, ảnh WebGL, clientRects (3 profile) |
|---|---|---|
| Hash canvas / ảnh WebGL | khác nhau, khác hash khi tắt | 3/3 cùng một cặp hash (của máy) |
| `diff1b` / `sameUrl` / `decodedDiff` | 0 / true / 24 và 22 | 0 / true / 0 |
| Số nhiễu `canvas_id`, `webgl_image_id` | có | không có |
| `audio_id`, giá trị audio | có, 5/5 khác nhau | có, khác nhau |
| Cổng `ads:batch --noise-mode clean` (`noise: false`) | – | 3/3 đạt 22/22 |
| Cổng dashboard (`noise: true`, `src/ui/new-profile-gate.js:48`) | 2/2 đạt 26/26 | 3/3 trượt 23/26: `noiseOff(canvas_id)`, `noiseOff(webgl_image_id)`, `noCanvasSeed` |

- Hash clientRects giống nhau ở cả 5 profile, bật hay tắt.
- Đối chiếu bộ gốc: script gốc mặc định `--noise-mode batch` (bật), `clean` cho lô ≤ 10; dự án cùng mặc định và có `clean` trên macOS. Khác: clientRects (gốc bật 1/3 ở `batch`, dự án bật tất cả); dashboard không tạo được profile tắt nhiễu (cổng loại).
- Chống trùng: gốc so hash canvas (chỉ `batch`) và giá trị audio, nạp lại từ báo cáo cũ. Dự án trên Mac so hash canvas + `canvas_id` (bỏ qua khi tắt nhiễu) và giá trị audio + `audio_id`; `ads:batch` nạp lại từ báo cáo (`seenFromReport`), dashboard so với các profile đã qua cổng còn tồn tại (`seenIdentities`). Trên Windows chỉ so số nhiễu vì hash canvas dao động.
- Giới hạn: mẫu nhỏ, một preset, một nhân, chỉ ẩn; không đối chứng Chrome thật. `--mute-audio`: bảng tham số đọc lại của vòng này không liệt kê cờ đó; vòng 20b đọc dòng lệnh tiến trình thật, có ở 5/5.

### Vòng 20b: đo lại bằng đúng phép đo của bộ gốc, nhiều chip (2026-12-06)

Chủ dự án đưa ảnh chụp báo cáo của bộ gốc (`adspower-20261201-1545.adspower-report.json`, 5 cửa sổ, 5 chip, 5 hash canvas khác nhau) và hỏi vì sao bên họ khác nhau. File báo cáo đó không có trên máy này, nên chế độ nhiễu của lần chạy ấy không đọc được (trường `noiseMode` ở đầu file); mặc định của bộ gốc là `batch` (`config.example.json`, README.en dòng 100). Số thô: `out/score/round-20/like-for-like.json`, `REPORT.md` mục "Round 20b" (agent Sonnet 5.5 đo; phiên điều phối đọc lại JSON). Phép đo: đoạn canvas và audio của `CDP_PROBE_EXPR` trong script gốc, giữ nguyên; hash = SHA-256 của `toDataURL()`, 16 ký tự đầu. 5 profile `TEST-`, ẩn, lần lượt, nhân 155.0.8059.40; profile khác: 18 trước, 18 sau; `TEST-` của vòng còn 0.

| Profile | Chip trang thấy / macOS | Nhiễu | SHA-256 canvas (phép đo gốc) | Audio (phép đo gốc) |
|---|---|---|---|---|
| ON-A | Apple M4 Max / 27.2.1 | bật | `ae01f45bfdd6fb9c` | 172.6293950974 |
| ON-B | Apple M4 Pro / 15.5.0 | bật | `1a59618eca67d082` | 172.7832635082 |
| OFF-A | Apple M4 Max / 27.2.1 | tắt | `f438be281143d1ee` | 172.8437334065 |
| OFF-B | Apple M4 Pro / 26.2.0 | tắt | `f438be281143d1ee` | 172.9093378956 |
| OFF-C | Apple M3 / 26.0.1 | tắt | `f438be281143d1ee` | 173.0447914691 |

- Tắt nhiễu: 3/3 cùng một SHA-256 dù ba chip và ba bản macOS khác nhau; chip khai không tự làm đổi hash canvas. Bật nhiễu: 2/2 khác nhau và khác hash khi tắt. Vậy 5 hash khác nhau trong ảnh của bộ gốc khớp với chế độ bật nhiễu.
- `diff1b` 0 và `sameUrl` true ở 5/5; audio hai lần đọc bằng nhau ở 5/5, 5 giá trị khác nhau; giá trị audio của probe dự án bằng của phép đo gốc ở 5/5 (cùng công thức). Hash canvas của dự án (hình 280×60, hàm băm riêng) không so được giá trị với SHA-256 của bộ gốc, chỉ so được trùng / khác.
- Cổng: preset M4 Pro và M3 trượt đúng một mục `hostGpu` (chip khai khác chip máy M4 Max), không thử lại; preset Mac Studio đạt 26/26 (bật) và 22/22 (tắt).
- Giới hạn: 5 profile, một lần chạy, chỉ ẩn, một nhân, một máy; không đối chứng Chrome thật; ở nhóm bật nhiễu hai profile khác cả chip lẫn số nhiễu nên không tách được hai yếu tố; chưa chạy chip M3 Pro và M4 10 nhân có trong ảnh.

### Đối chiếu với bộ gốc "AdsPower脚本", bản soát lại (2026-12-06)

Bảng đối chiếu đầu tiên của phiên điều phối (cùng ngày, chỉ trong chat) lập từ bản hướng dẫn mà chưa đọc script và README, sai ít nhất hai dòng (nhiễu canvas ghi "khác", bộ máy ghi "giống"). Chủ dự án yêu cầu soát lại. Bản soát: `out/score/round-20/doi-chieu-bo-goc.md` (agent Sonnet 5.5 đọc hết bản hướng dẫn G, script S, README R và code dự án, 81 dòng kèm số dòng nguồn; phiên điều phối kiểm lại với S các dòng: cổng `mem !== 8`, bản macOS của từng chip, `maxRetries` 10, `ua_auto`). Chỉ đọc, không đo.

- Kết luận theo dòng: giống 24, khác 20, dự án chặt hơn 15, bộ gốc không có 14, giống S khác G 4, giống G khác S 2, dự án thiếu 2.
- Khác về thông số trang web thấy: macOS (dự án 27.x; S 14/15/26), chip (dự án chỉ chip của máy; S 14 mẫu), `device_memory` (dự án 32; S 8 và cổng S đòi đúng 8), clientRects (dự án mọi profile; S 1/3), màn khi ẩn (dự án một màn ngoài 2K/4K), ngôn ngữ (dự án danh sách tường minh; S mặc định theo IP), UA (dự án ghim bản đầy đủ của nhân; S `random_ua`), `x86` (dự án ghi client hints; S xóa rồi tạo lại).
- Giống S, khác G: nhiễu canvas và ảnh WebGL (bật). Giống G, khác S: danh sách ngôn ngữ VN, kiểm `decodedDiff` khi tắt nhiễu.
- Dự án thiếu: chống hai profile kề nhau cùng máy (vô tác dụng khi chỉ một preset); dashboard không tự tạo lại sau khi xóa profile trượt cổng. Quy tắc giãn 10 giây của G: cả S lẫn dự án không có code.
- Bộ gốc tự mâu thuẫn 11 chỗ (mục 4 của file), ví dụ G lấy `canvas 0` làm mẫu còn S mặc định bật; G khuyên ngôn ngữ theo IP nhưng tự ghi AdsPower chèn `fr-FR`.

## Vòng 21: canvas khi tắt nhiễu so với Chrome thật (2026-12-06)

Agent Sonnet 5.5 đo (`node out/score/round-21/measure.mjs`), phiên điều phối đọc lại `raw.json`. Chỉ chạy ẩn, tắt tiếng. Số thô: `out/score/round-21/`.

| Trình duyệt | Bản | Canvas phép thử bộ gốc | Canvas của dự án | Ảnh WebGL |
|---|---|---|---|---|
| `TEST-` tắt nhiễu, nhân 155, ×3 | 155.0.8059.40 | `f438be281143d1ee` 3/3 | `1a05235648416` 3/3 | `1d2e3e74ecb197 / fd1d29857ac79` |
| `TEST-` bật nhiễu, nhân 155 | 155.0.8059.40 | `f67a617ebfe12537` | `37f25253b99b9` | `152a34441f310a / 154bb1b21832d` |
| `TEST-` tắt nhiễu, nhân 158 (không preset, WebGL khai Intel HD 615) | 158.0.8127.37 | `f438be281143d1ee` | `17f24bf73f5c5d` | `1d2e3e74ecb197 / fd1d29857ac79` |
| Chrome 158 đã cài, không cửa sổ, 4 lần (2 mặc định, 2 `--use-angle=metal`) | 158 | `f438be281143d1ee` 4/4 | `17f24bf73f5c5d` 4/4 | `1d2e3e74ecb197 / fd1d29857ac79` |

- Chrome thật không cửa sổ dùng `ANGLE Metal Renderer: Apple M4 Max`, không phải SwiftShader; dpr 1 ở mọi dòng.
- Nhân 158 tắt nhiễu = Chrome 158 thật ở cả ba hash.
- Nhân 155 tắt nhiễu = Chrome 158 thật ở canvas phép thử bộ gốc và ảnh WebGL; khác ở canvas của dự án (hình 280×60). Nhân 158 của AdsPower ra đúng hash của Chrome 158 thật ở hình này, nên khác biệt đi theo bản Chrome; chưa chứng minh vì thiếu Chrome 155 thật.
- Bật nhiễu khác Chrome 158 thật 15/8000 điểm ảnh, lệch kênh tối đa 1, ở mép trái chữ (x 2–6, y 5–14).
- CHƯA ĐO: Chrome 155 thật (bản Chrome for Testing 155 của vòng 12 không còn trên máy, tải lại cần chủ dự án cho phép); Chrome thật có cửa sổ; máy khác.
- Profile không phải của agent 18 → 18; 5 profile `TEST-r21-…` đã xóa, còn 0.

## Vòng 22: trang web có tự phát hiện được nhiễu không (2026-12-06)

Agent Sonnet 5.5 đo (`node out/score/round-22/measure.mjs`), phiên điều phối đọc lại `raw.json`. 3 profile `TEST-` bật nhiễu (N1–N3), 1 tắt nhiễu canvas / ảnh WebGL / khung chữ (F), Chrome 158 thật không cửa sổ (R). Nhân 155, preset `mac_studio_m4_max_16c`, ẩn, tắt tiếng.

| Phép thử | Bật nhiễu | Tắt nhiễu | Chrome 158 thật | Tự phát hiện được |
|---|---|---|---|---|
| Tô màu trơn rồi đọc lại (27 trường hợp) | 0 điểm lệch | 0 | 0 | không |
| Bốn đường đọc, hình nền đặc | giống nhau | giống nhau | giống nhau | không |
| Bốn đường đọc, hình nền trong suốt + chữ bán trong suốt | `getImageData` lệch PNG 13 / 10 / 9 điểm, lệch kênh tối đa 5, x 2–6, y 5–15 | 0 điểm | 9 điểm, lệch tối đa 1 | **có**, với ngưỡng lệch ≥ 2 |
| Vẽ 5 lần + tải lại trang | giống nhau | giống nhau | giống nhau | không |
| Trang chính / OffscreenCanvas / Worker / iframe | giống nhau | giống nhau | giống nhau | không |
| `putImageData` rồi đọc lại (1024 điểm đặc) | 0 kênh đổi | 0 | 0 | không |
| 13 hàm còn là hàm gốc; descriptor, `name`, `length` | như R | như R | chuẩn | không |
| WebGL xóa màu trơn; vẽ cảnh hai lần | đúng màu; hai lần giống nhau | như R | chuẩn | không |
| Audio hai lần; im lặng | giống nhau; 0 mẫu khác 0 | giống nhau | giống nhau | không |
| Khung chữ (div 100,5 px) | đúng số đã đặt, lệch 0 so với F và R | như R | chuẩn | không |

- Nhiễu khung chữ không hiện ra ở phép thử nào (N = F = R, lệch 0).
- F vẫn bật nhiễu audio.
- CHƯA ĐO: WebGL `readPixels` so với `toDataURL`; WebGL2; WebGL trong worker; AnalyserNode; dò qua stack lỗi / thời gian; Chrome 155 thật; có cửa sổ; preset / hệ điều hành khác; hơn 3 số nhiễu; hình khác ngoài hai hình đã vẽ.
- Profile không phải của agent 18 → 18; 4 profile `TEST-r22-…` đã xóa, còn 0.

## Vòng 23: nhiễu lộ ở đâu, đo kỹ (2026-12-06)

Agent Sonnet 5.5 đo (`node out/score/round-23/measure.mjs && node out/score/round-23/analyse.mjs`), phiên điều phối đọc lại `analysis.txt`. N1–N3: nhân 155 bật nhiễu; F: nhân 155 tắt; N158 / F158: nhân 158 bật / tắt; R: Chrome 158 thật không cửa sổ. Ẩn, tắt tiếng.

**Sửa vòng 22:** "`getImageData` lệch PNG tới 5" là do cách giải mã PNG của vòng 22 (đọc lại qua canvas nên nhiễu bị cộng hai lần), không phải hai đường đọc lệch nhau. Giải mã PNG bằng JS thuần (kiểm trên R và F: 0 điểm lệch) thì ở nhân 155 mọi đường đọc khớp nhau; nhiễu được chèn như nhau ở `getImageData`, `toDataURL`, `toBlob` (16 điểm, lệch 1 so với F).

| Phép thử tự phát hiện (không cần hash chuẩn) | N1 / N2 / N3 | N158 | F, F158, R |
|---|---|---|---|
| Canvas 2D: xuất PNG → vẽ lại lên canvas → đọc, so với điểm ảnh của chính PNG (nền trong suốt + một `fillText` màu đặc) | 12/3, 12/5, 10/3 (điểm / lệch tối đa) | 10/3 | 0/0 |
| WebGL và WebGL2: `readPixels` so với PNG của cùng canvas, alpha 1,0 | 1 điểm, lệch 202 / 198 / 203 | chưa đọc lại | 0/0 |
| WebGL trong Worker | như trang chính | chưa đọc lại | 0/0 |

- Canvas 2D không lộ khi: nền đặc hoặc `alpha:false`; hình không có chữ; chỉ có chữ alpha 0,5; tắt nhiễu. Lộ ở mọi cỡ đã thử (16×16 đến 500×200), cả `willReadFrequently`, OffscreenCanvas. Ngưỡng cần ≥ 2 vì R và F158 tự lệch 1 ở một số đường.
- Ổn định: 69/69 trường hợp giống nhau khi lặp và sau tải lại. Mỗi profile lệch một tập con khác của cùng các điểm mép chữ (Jaccard 0,47–0,83).
- WebGL: PNG của canvas WebGL giống nhau ở mọi profile bật nhiễu (`c245c66789e6`), chỉ `readPixels` bị đổi, ở đúng một điểm (x = 0, hàng dưới cùng).
- Nhân 158: lệch 15 điểm / 1 đơn vị giữa `getImageData` trước và sau khi xuất có ở R, F158, N158; F (155) là 0/0 → khác biệt 155 so với 158, không phải nhiễu.
- Thời gian: `toDataURL` không phân biệt được bật / tắt; `getImageData` chênh 3–4 µs mỗi lần gọi, không ổn định giữa các lượt, dưới độ phân giải đồng hồ 0,1 ms.
- Không dùng làm phép thử: `display-p3` (R và F cũng lệch 1594 điểm), JPEG / WebP (sai số codec trên R tới 255).
- CHƯA ĐO: tương quan với `canvas_id`; AnalyserNode sống; có cửa sổ; nhân 156 / 157; preset và hệ điều hành khác; đo thời gian xen kẽ.
- Profile không phải của agent 18 → 18; profile `TEST-r23-…` còn 0.

## Vòng 24: mức nhiễu trung gian (2026-12-06)

Agent Sonnet 5.5 đo (`node out/score/round-24/measure.mjs && node out/score/round-24/analyse.mjs`; thêm `exp-webgl.mjs`), phiên điều phối đọc lại `analysis.txt`. M1–M3: canvas + audio bật, webgl_image + client_rects tắt; N1: bật hết; F1: tắt canvas / webgl_image / client_rects; R: Chrome 158 thật không cửa sổ. Nhân 155, preset `mac_studio_m4_max_16c`, ẩn, tắt tiếng.

| Phép đo | M1 / M2 / M3 | N1 | F1 | R |
|---|---|---|---|---|
| Số nhiễu có mặt (canvas, webgl_image, audio, client_rects) | có, không, có, không | có cả bốn | chỉ audio | — |
| Hash canvas | 3 giá trị khác nhau | riêng | `f438be…` | `f438be…` |
| Ảnh WebGL, phần `readPixels` | `1d2e3e74ecb197` ×3, bằng F1 và R | `5c0c6a…` | `1d2e3e…` | `1d2e3e…` |
| Ảnh WebGL, phần `toDataURL` (sau một lần xuất 2D) | 3 giá trị khác nhau, khác F1 / R | riêng | `fd1d29…` | `fd1d29…` |
| Audio | 3 giá trị khác nhau | riêng | riêng | — |
| Canvas 2D: PNG so với đọc lại (nền trong suốt + chữ đặc) | 14/5, 9/3, 12/5 | 11/5 | 0/0 | 0/0 |
| WebGL / WebGL2 `readPixels` so với PNG, tab mới | 0/0 | 1/198; 15/253 | 0/0 | 0/0 |
| Như trên, sau một lần `toDataURL` 2D trong tab, cảnh alpha 0,5 | 15/1, 12/1, 17/1 | 15/253 | 0/0 | 0/0 |
| Như trên, cảnh alpha 1,0; và trong Worker | 0/0 | 1/198; 1/253 | 0/0 | 0/0 |
| Chín phép thử vòng 22 | nhất quán | nhất quán | nhất quán | nhất quán |
| Cổng, `noise: true` | 25/26, trượt `noiseOff(webgl_image_id)` | 26/26 | 23/26 | — |
| Cổng, `noise: false` | 21/22, trượt `canvasStable` | 21/22 | 22/22 | — |

- Mức trung gian có hiệu lực: chỉ còn `canvas_id` và `audio_id`.
- Phép WebGL lộ mạnh (1 điểm lệch ~200) biến mất ở M. Còn lại: phép canvas 2D như N, và một chỗ mới yếu hơn: sau khi tab đã `toDataURL` một canvas 2D, PNG của canvas WebGL có điểm bán trong suốt bị nhiễu canvas đổi 1 đơn vị (12–19 điểm), `readPixels` thì sạch; R và F1 là 0. Cảnh đặc không bị.
- Luật "trung gian" nếu dùng: nhận `webgl_image_id` vắng khi `canvas_id` có; đường `noise: true` chỉ vướng đúng một mục đó.
- CHƯA ĐO: nhân 158, preset khác, có cửa sổ, thời gian; chỗ nhiễu sau xuất 2D có ở N không (N đã nhiễu ở `readPixels`).
- Profile không phải của agent 18 → 18; `TEST-r24-…` còn 0.

## Vòng 25: ba mức nhiễu, thử sống qua cổng dashboard; mặc định macOS = Tắt (2026-12-06)

Quyết định: chủ dự án «cái nào hợp lý cảm thấy đứng đắn thì làm…» và «Dưới 10 tài khoản» (mỗi nền tảng). Ba mức trong `src/browser/adspower/noise-modes.js`: `clean` (Tắt, MẶC ĐỊNH macOS: canvas / webgl_image / client_rects tắt, audio bật), `middle` (canvas + audio bật), `batch` (bật hết; mặc định Windows, không đổi). Thay quyết «Giữ nhiễu». Bằng mẫu "lô ≤ 10" của bản hướng dẫn gốc.

Agent Sonnet 5.5 thử (`node out/score/round-25/measure.mjs`), phiên điều phối đọc lại `raw.json` và tự đếm profile. Tạo theo dạng lệnh của dashboard, chạy `runNewProfileGate` của `src/ui/new-profile-gate.js` (không qua HTTP, không bấm hộp Tạo). Lúc thử mặc định còn là `middle`.

| Profile `TEST-` | Mức cổng đọc | Số nhiễu có mặt | Cổng |
|---|---|---|---|
| middle ×2 | middle | canvas, audio | 27/27 |
| không truyền mục nhiễu ×1 | middle | canvas, audio | 27/27 |
| batch ×2 | batch | cả bốn | 26/26 |
| clean ×2 | clean | chỉ audio | 22/22 |
| tổ hợp lạ (0/1/0), `created` giả | không nhận | — | từ chối "Mức nhiễu của profile không rõ", không mở profile |

- Chống trùng xuyên 7 profile: không trùng nhầm; `clean` chỉ lưu audio + `audio_id`, hai profile `clean` đều được nhận.
- CHƯA CHỨNG MINH: `--mute-audio` (truyền qua `openArgs` nhưng không đọc lại được ở 7/7); `data/ui/state.json` không bị tiến trình thử ghi (không lấy hash trước; các hàm đã gọi không ghi file).
- Agent xóa 7 profile `TEST-r25-…` bằng `delete-browser` trực tiếp vì `deleteTestProfiles` chỉ nhận tên `TEST-auto-xoa-duoc…`. Profile khác 18 → 18 (tôi đếm lại: 18, không còn `r25`).
- CHƯA THỬ: mặc định `clean` end-to-end trên profile sống sau khi đổi (đã có test tự động); bấm qua hộp Tạo; có cửa sổ; Windows.
- Lỗ có từ trước ở `src/browser/session/` (chưa sửa, vùng phiên khác): `noiseGaps` còn lời cũ; sau khi mặc định là `clean`, gốc `clean` dựng lại đúng là `clean`.

## Sau vòng 25: nhiễu bật / tắt theo từng mục; chấm theo tổ hợp (2026-12-07)

Lời chủ dự án: «Lôi UI khi thao tác, nó chỉ tắt thôi chứ không phải không cho bật lại. đừng có hard code»; «nhiễu trung gian không khả thi»; «tự mà phân tích đúng sai,». Qua phiên giao diện (không gõ ở phiên điều phối): «mức nhiều k cần thể hiện ở đây đâu, cứ dể trong cài đặt».

- Cổng nhận mọi tổ hợp của ba mục canvas / ảnh WebGL / khung chữ trên macOS (`judge({ noiseFields })`, `noiseFieldsOf`, `noiseSeedChecks` trong `src/browser/adspower/`); tổ hợp ngoài ba tổ hợp đã đo (000, 100, 111) được tạo nhưng mang nhãn "chưa đo". Windows vẫn chỉ nhận 111.
- Cài đặt › Cấu hình profile: ba mục bật / tắt và lưu được; mặc định macOS 000. Hộp Tạo bỏ thẻ "Mức nhiễu", dùng giá trị đã lưu (vùng `src/ui/`, phiên giao diện làm).
- Xét "trung gian" (100) theo số đo vòng 23–25: tạo được và qua cổng (27/27 ×3); tốt hơn 111 ở mọi phép đã đo; vẫn tự phát hiện được (canvas 2D 9–14 điểm, lệch tới 5; PNG của canvas WebGL 12–19 điểm lệch 1 sau một lần xuất 2D); 000 là tổ hợp duy nhất về 0 ở mọi phép. Kết luận: dùng được, không phải lựa chọn tốt nhất khi dưới 10 tài khoản mỗi nền tảng.
- Lời chấm trong `setting-options.js` theo đó: ảnh WebGL tắt cạnh canvas bật = "rủi ro" (còn chỗ lộ nhẹ); cạnh canvas tắt = "hợp lý" (như Chrome thật); khung chữ tắt = "hợp lý" (nhiễu này không hiện ra ở phép thử nào). Không ghi "canvas riêng mà ảnh WebGL chung là không có ở máy thật": câu đó sai (hai thứ phụ thuộc phần khác nhau của máy).
- Nhãn "Danh sách ngôn ngữ rút" đổi thành "Ngôn ngữ được rút" (giới hạn nhãn 5 từ).
- Test (phiên điều phối tự chạy 2026-12-07): 1402/1402 trước khi đổi lời chấm; sau khi đổi 1401/1402, dòng trượt là `src/ui/noise-levels.test.js:287` còn ghim "hợp lý" cho tổ hợp 100, đã nhắn phiên giao diện sửa.
- Dashboard 8790 được nạp lại lúc 23:46:05 ngày 2026-12-06 (giờ máy), không phải do phiên điều phối hay phiên giao diện; nó đang chạy bản code của thời điểm đó (mặc định Tắt, ba mục nhiễu còn khóa).

**Thử sống qua đường tạo của dashboard (2026-12-07).** Agent Sonnet của phiên giao diện đo; phiên điều phối đọc báo cáo, tự chạy test và tự đếm profile. Bản dashboard riêng cổng 8791 chạy từ bản chép cây code với `data/` trống; lưu ba mục nhiễu qua Cài đặt rồi gửi đúng request "Tạo nhanh"; profile `TEST-ui-…`, ẩn, Chrome 155, proxy thử.

| Cài đặt (canvas / ảnh WebGL / khung chữ) | Trường tạo ra (+ audio) | Cổng | Nhãn |
|---|---|---|---|
| 000 | 0/0/0/1 | 22/22 | đã đo |
| 100 | 1/0/0/1 | 27/27 | đã đo; lưu phải xác nhận rủi ro |
| 010 | 0/1/0/1 | 26/26 | chưa đo; vẫn tạo và chấm, không bị từ chối |

- Phiên điều phối tự kiểm: test 1402/1402; AdsPower liệt kê 19 profile = 18 không phải `TEST-` + `TEST-chu-du-an-kiem-2026-12-05`, `TEST-ui-…` còn 0; `data/ui/state.json` thật sửa lần cuối 01:26:46, trước lượt thử.
- Cả ba dòng kết thúc với cảnh báo "CHƯA đặt giao diện sáng". Đọc code: `setNewProfileAppearance` tìm thư mục dữ liệu của profile dưới `ADS_CACHE_DIR`, mà bản chép đặt biến này về một thư mục giả để cô lập → nhiều khả năng do cách dựng bản thử. CHƯA ĐO trên bản thật.
- `--mute-audio` không có trong `src/`: đường cổng chạy ẩn, không có cờ tắt tiếng; trang dò là trang `localhost` của dự án. Các vòng đo trước truyền cờ này từ script trong `out/`.
- CHƯA THỬ: bấm tay trong hộp Tạo của trang (đã gửi đúng request của trang); 8790 thật; các tổ hợp 001, 011, 101, 110, 111 qua đường này; có cửa sổ; Windows. Kiểm số nhiễu đều tay (000 chưa kiểm "không có số nhiễu thừa", 111 chưa kiểm `client_rects_id`) chưa làm.
- Dashboard 8790 nạp lại 2026-12-07 11:08:24 (giờ máy) theo lời chủ dự án «Có, nạp lại», một lần, bằng `launchctl kickstart -k`; trước đó test 1402/1402 và 0 việc đang chạy. Sau nạp lại, `/api/new-profile?country=VN` trả ba mục nhiễu `editable: true`, giá trị hiện tại 0/0/0, nhãn "Nhiễu ảnh WebGL" và "Ngôn ngữ được rút"; snapshot đọc được 19 profile.

## Vòng 26: profile mặc định mới so với Chrome thật (2026-12-07)

Lời chủ dự án: «đối chiếu với trình duyệt thật đi». Phiên Sonnet "Vòng 26" đo (`node out/score/round-26/measure.mjs`, `verify.mjs`, `score.py`, `analyse.py`); phiên điều phối đọc lại `REPORT.md`, `score.txt`, `analysis.txt`, soi hash trong `raw.json` và tự đếm profile. P1–P3: tạo theo đúng đường quick-create của dashboard, mặc định (canvas / webgl_image / client_rects tắt, audio bật), nhân 155.0.8059.40, preset `mac_studio_m4_max_16c`, màn 2K; C158: cùng đường, nhân 158.0.8127.37 (file tỉ lệ tạm, `data/kernel-settings.json` không đụng); R: Chrome 158.0.8127.108 thật, `--headless=new`, ×2. Ẩn, tắt tiếng, proxy thử, chỉ trang `localhost`.

| | P1 / P2 / P3 (155) | C158 | Ghi chú |
|---|---|---|---|
| Cổng dự án | 22/22 ×3 | 21/22 (`canvasInstability`) | R cũng đo đúng `diff1b=14`: cổng hiệu chỉnh cho 155 |
| Bảng 55 điểm so với R | 45/55 ×3 | 48/55 | mục 19 và 23 không đo, tính là trượt; trên phần đã đo: 45/51 và 48/51 |
| Mục trượt | 6 (GPU, 3đ), 21 (1đ), 22 (2đ) | 21, 22 | 6 hết ở C158 → do 155 so với 158 |
| Ảnh WebGL, khung chữ | giống R | giống R | `1d2e3e74ecb197`, `df3878ffc2332` |
| Canvas | `1a05235648416`, khác R (`17f24bf73f5c5d`) | giống R | khác biệt 155 so với 158, không phải nhiễu |

- Mọi khác biệt so với R xếp được vào: (a) chủ ý (ngôn ngữ theo nước proxy, màn khai báo, `platformVersion` bốc trong danh sách, tắt Topics API, R chạy ẩn nên có `HeadlessChrome` và màn 800x600); (b) nhân 155 so với 158, hết khi dùng nhân 158 (canvas, giải mã ảnh, WebGL2 extensions 36/37, WebGPU features 23/25, 7 tên `window` + `navigator.install`); (d) nhiễu audio bật.
- **Một mục chưa giải thích (c):** `queryLocalFonts` ở profile vi-VN (P1, P2) trả tên đầy đủ khác R ở 48 mặt chữ (kiểu `Galvji-Bold` thay vì `Galvji Bold`); profile en-US (P3, C158) thì 48 mặt đó giống R. Giả thuyết chưa thử: Chrome thật dùng danh sách ngôn ngữ hệ thống (vi, fr, en), profile chỉ truyền một ngôn ngữ.
- Mục 22 (2đ) vẫn trượt như vòng 7–9: mọi profile một kiểu máy (1 preset, 16 nhân, 32 GB), theo quyết «Chỉ Mac Studio».
- Điểm không so thẳng với 45/55 (vòng 7) và 48/55 (vòng 9): đối chứng lần này là Chrome 158 thật chạy ẩn; mục màn hình chấm "đúng khai báo".
- CHƯA ĐO: Chrome 155 thật; Chrome thật có cửa sổ (màn, gam màu); mục 19 (trang chấm ngoài), 23 (ẩn so với hiện); profile vi-VN trên nhân 158; nguyên nhân mục font.
- Profile khác 19 → 19 trong lúc đo; `TEST-r26-…` còn 0 (5 profile đã xóa bằng `delete-browser` qua lớp bọc). Phiên điều phối đếm sau đó: 20 = 19 không phải `TEST-` + `TEST-chu-du-an-kiem-2026-12-05`; profile thứ 19 xuất hiện giữa hai lượt chạy, không phải của phiên đo.

## Vòng 27: tên đầy đủ font ở profile tiếng Việt (2026-12-07)

Lời chủ dự án: «Có, mở vòng kế». Phiên Sonnet "Vòng 27" đo (`node out/score/round-27/real.mjs <tmp>`, `profiles.mjs`, `languages.mjs <tmp>`, `analyse.py`), có người chấm độc lập của phiên đó; phiên điều phối đọc lại `REPORT.md`, `analysis.txt` và tự đếm profile. Ẩn, tắt tiếng, proxy thử, chỉ trang `localhost`; Chrome 158.0.8127.108 thật, nhân 155 và 158.

| Thử | Số mặt chữ khác `fullName` so với Chrome thật (danh sách ngôn ngữ của máy) |
|---|---|
| Chrome thật, không tham số (×2) | 0, 0 |
| Chrome thật `-AppleLanguages (vi)` | 48; danh sách tên trùng profile mặc định từng tên |
| Chrome thật `(vi,en-US)`, `(vi,en)`, danh sách của máy `(vi-VN,en-VN,zh-Hans-VN)` | 0 |
| Chrome thật `(en-US)` | 9; trùng profile `en-US` từng tên |
| Chrome thật `--lang=vi`, `--accept-lang=vi` | 0 |
| Profile `vi` mặc định, nhân 155 và 158 | 48 và 48 |
| Profile `vi` với `(vi,en-US)` đã lưu, nhân 155 và 158 | 0 và 0 |
| Profile `vi`, thêm `(vi,en-US)` chỉ lúc mở | 48 (tiến trình vẫn nhận `(vi)`) |

- **Nguyên nhân (đã chứng minh):** profile mới chạy với `-AppleLanguages (vi)`, một ngôn ngữ, không có tiếng Anh dự phòng; mặt chữ không có tên tiếng Việt thì lấy tên dạng khác. Không phải do nhân, không phải dấu riêng của AdsPower: Chrome thật với cùng tham số cho đúng các tên đó. Tức profile đang giống một máy Mac chỉ đặt một ngôn ngữ, không giống máy này (có tiếng Anh đứng sau).
- Ngôn ngữ khác cũng vậy (đo trên Chrome thật, `(X)` so với `(X,en-US)`): de, es, fr, id, it, ko, nl, pt-BR, ru, th khác 48; ja 45; en-AU/CA/GB/IN 0.
- `(vi,en-US)` trên profile `vi` đứng đầu: `navigator.languages`, `Accept-Language`, `Intl`, câu báo lỗi ô nhập, giọng mặc định không đổi. Trên profile `en-US` đứng đầu thì KHÔNG dùng được (giọng và câu báo lỗi thành tiếng Việt).
- Cổng với `(vi,en-US)`: 21/22, trượt `launchArgs` (cổng đòi đúng `(vi)` và không đọc được giá trị có dấu phẩy).
- Độ lộ: `queryLocalFonts` cần quyền (`prompt`). Không có quyền: 106 tên thử qua `local()` và canvas cho kết quả giống nhau giữa Chrome thật và mọi profile.
- Chỗ phải sửa nếu làm (chưa sửa): `src/platform/mac-presets.js` `macUiLanguageArgs`; đọc giá trị có dấu phẩy ở `src/browser/adspower/noise.js` `screenSwitches` và `create-preview.js` `shownLaunchArgs`; mục `launchArgs` của `fingerprint-verify.js` và `src/browser/session/settings.js:116`.
- CHƯA ĐO: hiện cửa sổ (vòng 10: AdsPower thay `-AppleLanguages` đã lưu bằng giá trị của nó, nên sửa có thể chỉ có tác dụng khi ẩn và làm ẩn khác hiện); profile ngôn ngữ ngoài vi / en-US; kênh không cần quyền khác; 9 mặt của profile `en-US`.
- Profile `TEST-r27-…` còn 0; phiên điều phối đếm: 20 = 19 không phải `TEST-` + `TEST-chu-du-an-kiem-2026-12-05`.

**Vòng 27b: hiện cửa sổ (2026-12-07).** Lời chủ dự án: «Có, đo hiện cửa sổ». Cùng phiên Sonnet đo, có người chấm riêng; phiên điều phối đọc lại mục 27b của `out/score/round-27/REPORT.md` (số thô `raw-visible.json`) và tự đếm profile. Profile `vi-VN,vi,en-US,en`, tắt tiếng, proxy thử; mốc so là Chrome thật chạy ẩn.

| Trạng thái | `-AppleLanguages` tiến trình nhận | Mặt chữ khác, nhân 155 / 158 |
|---|---|---|
| a. lưu `(vi)`, ẩn | `(vi)` | 48 / 48 |
| b. lưu `(vi)`, hiện | `(vi)` | 48 / 48 |
| c. lưu `(vi,en-US)`, ẩn | `(vi,en-US)` | 0 / 0 |
| d. lưu `(vi,en-US)`, hiện | `(vi)` (AdsPower tự đặt) | 48 / 48 |

- Khi hiện cửa sổ AdsPower tự đặt `-AppleLanguages (vi)`, bỏ qua giá trị đã lưu và giá trị thêm lúc mở (đã thử: lưu ở đầu danh sách, không lưu gì, thêm lúc mở). `page_language_switch = "0"` cho `(en-US)` nhưng làm giọng và câu báo lỗi thành tiếng Anh trên profile tiếng Việt: tệ hơn.
- Nếu sửa `macUiLanguageArgs`: ẩn 0, hiện 48 → ẩn hết bằng hiện. Hiện trạng: ẩn = hiện (48 = 48).
- **Quyết của phiên điều phối: không sửa.** Hiện trạng là cấu hình có thật (máy Mac một ngôn ngữ), chỉ thấy khi trang được cấp quyền đọc font, và nhất quán giữa ẩn và hiện.
- CHƯA ĐO: mở từ nút trong app AdsPower (đo qua Local API); profile ngôn ngữ khác; đổi `language` / `language_switch` kèm tham số lúc mở; độ lộ không cần quyền khi hiện.
- Số lần hiện cửa sổ: 9 trên nhân 155, 2 trên nhân 158. `TEST-r27-…` còn 0; phiên điều phối đếm: 20 = 19 không phải `TEST-` + `TEST-chu-du-an-kiem-2026-12-05`.

## Vòng 28: profile nhân 158 so với Chrome 158 thật (2026-12-07)

Lời chủ dự án: «sử dụng nhân 158 đo với 158 đi». Phiên Sonnet "Vòng 26" đo (`out/score/round-28/measure.mjs`, `reopen.mjs`, `score.py`, `analyse.py`), người chấm riêng của phiên đó chấm hai vòng; phiên điều phối đọc lại `REPORT.md`, `score.txt` và tự đếm profile. P1–P3: đường quick-create mặc định, nhân 158.0.8127.37 (file tỉ lệ tạm; `data/kernel-settings.json` không đụng), ngôn ngữ `vi-VN,vi,en-US,en` / `vi-VN,vi` / `en-US,en,vi-VN,vi`; R: Chrome 158.0.8127.108 thật `--headless=new` ×2. Ẩn, tắt tiếng, proxy thử, chỉ `localhost`.

| | P1 / P2 / P3 (158) | Vòng 26 (155) |
|---|---|---|
| Bảng 55 điểm | 48/55 ×3 (48/51 trên phần đã đo) | 45/55 ×3 (45/51) |
| Mục trượt | 21 (audio, 1đ), 22 (một kiểu máy, 2đ) | thêm mục 6 (GPU, 3đ) |
| Canvas, ảnh WebGL, khung chữ, bề mặt GPU | bằng R ở cả ba | canvas và GPU khác R |
| Cổng dự án | 21/22 ×3, trượt `canvasInstability(diff1b=14)`; R cũng đo đúng số đó | 22/22 ×3 |
| Mục lệch chưa giải thích | 0 | 1 (font vi, nay đã giải thích ở vòng 27) |

- Còn khác R, đều có lý do: bản vá .37 so với .108; ngôn ngữ theo nước proxy; màn khai báo; `platformVersion` bốc trong danh sách; tắt Topics API; tên font theo `-AppleLanguages` một ngôn ngữ (48 mặt ở profile vi, 9 ở en-US, bằng R chạy cùng tham số); nhiễu audio; WebRTC và `connection` đi qua proxy.
- Bề mặt API đổi theo số lần mở (mất 4 API Fenced Frame, thêm `navigator.globalPrivacyControl` = false từ lần mở thứ 2): R giữ thư mục dữ liệu cũng đổi y như vậy qua 5 lần mở (`reopen.json`). Nguyên nhân (suy ra: variations seed) chưa chứng minh. P1 mất API nhưng không có thuộc tính mới: tổ hợp này chưa thấy ở R.
- Cổng dự án hiệu chỉnh cho 155: nếu dùng 158 cho profile thật thì mục `canvasInstability` phải chỉnh theo nhân (chưa làm).
- CHƯA ĐO: hiện cửa sổ; mục 19, 23; nhân AdsPower đúng bản vá .108 (máy chỉ có .37); nhân 155 mở 5 lần; dựng lại từ gói trên 158.
- `TEST-r28-…` còn 0; phiên điều phối đếm: 20 = 19 không phải `TEST-` + `TEST-chu-du-an-kiem-2026-12-05`.

## Vòng 29: chuẩn bị nhân 158 cho profile mới (2026-12-07)

Lời chủ dự án: «Có, chuẩn bị 158» (trả lời câu hỏi chuẩn bị gồm chỉnh cổng, đo hiện cửa sổ, thử dựng lại từ gói). Phiên Sonnet "Vòng 29" làm, người chấm riêng 40/43 rồi sửa 7 lỗi; phiên điều phối tự chạy test (1422/1422), đọc `out/score/round-29/REPORT.md`, đọc `MAC_CANVAS_READ_SHIFT` và `noiseModesForSeeds`, tự đếm profile. Tỉ lệ nhân KHÔNG đổi; profile mới vẫn 155. Chưa commit, 8790 chưa nạp lại.

- **Cổng theo nhân** (`src/platform/gate-rules.js` `MAC_CANVAS_READ_SHIFT`, `fingerprint-verify.js` `canvasStable`, `gate-probe.js`, 3 test mới trong `os-gate.test.js`): nhân không có trong bảng (155, 156, 157) giữ luật cũ; 158 phải đúng như Chrome 158 thật đo trên máy này (lần đọc `getImageData` đầu lệch 14 byte / 1 đơn vị, các lần sau trùng). Sống: 158 mặc định 22/22 ×3; 155 mặc định 22/22 ×1; profile bật nhiễu trên 158 và 155 nếu chấm như tắt nhiễu thì trượt `canvasStable` (21/22), tức nhiễu vẫn bị phân biệt.
- **Ẩn so với hiện, 158** (2 profile, 2 cửa sổ, 16 và 18 giây): khác ở `isExtended` (false / true), danh sách màn (1 / 3 màn thật), profile khai 2K thấy màn 3840×2160 thật khi hiện; như 155 ở vòng 19. Cổng 22/22 ở cả 6 lượt. Khi hiện, profile khai 2K thấy màn 4K nhưng không P3 (cổng chỉ xét gam màu khi ẩn).
- **Retire → dựng lại từ gói, 158 và đối chứng 155:** chạy được; đúng nhân gốc (158.0.8127.37 / 155.0.8059.40); cookie, localStorage, IndexedDB còn; cổng bản dựng lại đạt; phiếu 54 mục: 49 khớp, 1 lệch (tên, do script), 4 "đã biết" (`profile_id`, ghi chú, canvas, ảnh WebGL).
- **LỖI tìm ra (không riêng 158):** profile gốc tắt nhiễu canvas / ảnh WebGL / khung chữ (mặc định hiện tại) khi dựng lại bị BẬT cả ba: `noiseModesForSeeds` (`src/browser/session/settings.js:229`) cố ý bỏ trống ba mục khi gốc không có số nhiễu, nên mặc định của AdsPower (bật) được áp; hash canvas và ảnh WebGL của bản dựng lại khác gốc. Phiếu đối chiếu xếp là "đã biết", cổng dựng lại vẫn đạt. **Đính chính:** ghi chú trước đây của phiên điều phối "gốc `clean` dựng lại đúng là `clean`" là SAI (đọc code, chưa đo); số đo vòng này bác bỏ. Chưa sửa (vùng `src/browser/session/`).
- Để chuyển sang 158 còn: nạp lại 8790; chủ dự án đặt tỉ lệ (155: 0, 158: 1) trên dashboard; `setting-options.js:77` chỉ có dự báo điểm cho 155; luật 7 trong `CLAUDE.md` cần câu cho phép 158 làm bản của profile mới.
- CHƯA ĐO: Chrome 155 thật; máy / macOS khác (bước 14 / 1 đo trên máy này; khác thì profile 158 trượt cổng chứ không lọt); kéo cửa sổ sang màn 2K; dựng lại trên profile thật.
- Dọn: `TEST-r29-…` còn 0; 11 profile thử của vòng này nằm trong thùng rác AdsPower (không dọn); gói và bản chép trong `data/` do vòng này tạo đã gỡ. Phiên điều phối đếm: 20 = 19 không phải `TEST-` + `TEST-chu-du-an-kiem-2026-12-05`.

**Vòng 29b: sửa lỗi dựng lại bật nhiễu (2026-12-07).** Phiên Sonnet "Vòng 29" sửa và thử sống; phiên điều phối tự chạy test (1423/1423), đọc `noiseModesForSeeds` sau sửa và mục 29b của `out/score/round-29/REPORT.md` (số thô `raw-29b.json`), tự đếm profile. Chưa commit.

- Sửa: `noiseModesForSeeds` (`src/browser/session/settings.js`) đặt '0' khi số nhiễu của gốc là null, '1' khi có số; gói cũ không ghi `seeds` giữ như trước. `noiseGaps` bỏ (`lifecycle.js`, `index.js`); chữ trong `import.js`, `README.md` sửa theo; `settings.test.js` sửa 1, thêm 1 test. Phiên điều phối chỉ giao sửa `settings.js`; phiên đó sửa rộng hơn và ghi căn cứ là lời chủ dự án gõ trong chính phiên đó («Có, sửa ở đây»), phiên điều phối không thấy trực tiếp lời này.

| Retire → dựng lại, ẩn | 158 mặc định | 155 mặc định | 155 canvas bật (100) |
|---|---|---|---|
| Hash canvas, ảnh WebGL so với gốc | giống | giống | giống |
| Số nhiễu khi mở (gốc = bản dựng lại) | audio | audio | canvas, audio |
| Phiếu đối chiếu | 51/54 khớp, 1 lệch (tên, do script), 2 đã biết | như trái | như trái |
| `compare` của CLI | 23/23 | 23/23 | 23/23 |
| localStorage / IndexedDB / cookie | còn | còn | còn |

- Còn lại: `src/ui/fidelity.js:29-30`, `:46` vẫn xếp lệch canvas / ảnh WebGL là "đã biết" (đã nhắn phiên giao diện); `src/browser/session/gate.js` chấm mọi bản dựng lại như bật đủ nhiễu (`noise: true`), nên lỗi cùng loại tái diễn thì cổng dựng lại không bắt được (chưa sửa).
- CHƯA ĐO: Windows (chỉ đọc code và một test tạm 19/19); gốc bật cả bốn nhiễu sau sửa; các tổ hợp khác; khôi phục qua dashboard; profile thật.
- `TEST-r29-…` còn 0; phiên điều phối đếm: 20 = 19 không phải `TEST-` + `TEST-chu-du-an-kiem-2026-12-05`.

**Sau vòng 29b: phiếu đối chiếu trên dashboard (2026-12-07).** Phiên giao diện sửa `src/ui/fidelity.js` (có agent Sonnet chấm riêng); phiên điều phối tự chạy test: 1439/1439. Chưa commit, 8790 chưa nạp lại, chưa thử trên AdsPower.

- Gốc tắt nhiễu (số nhiễu null): canvas / ảnh WebGL lệch sau khi dựng lại là lệch thật ("Gốc tắt nhiễu: phải khớp"); khớp thì chỉ ghi là thông tin, không tính vào số khớp ("Khớp nhưng chứng minh ít…"), vì vòng 21, 26, 28 đo: tắt nhiễu thì mọi profile cùng nhân trên máy này ra cùng hash (3 đến 5 profile, một preset; preset / GPU khác chưa đo).
- Gói có số nhiễu nhưng số hỏng: dashboard tính là lệch thật, như `compareFingerprints` của công cụ.
- Còn lệch giữa hai lớp (chưa sửa): `weakFieldsForSeeds` phía `src/browser/session/` chỉ đánh dấu audio, nên đối chiếu bằng CLI vẫn tính canvas / ảnh WebGL khớp là khớp khi gốc tắt nhiễu; hàm đó còn đánh dấu audio yếu cả khi số hỏng. Chưa có test cho tổng và kết luận qua `fidelityReport`.

**Vòng 29c: cổng dựng lại so nhiễu với gốc; CLI thống nhất với dashboard (2026-12-07).** Phiên Sonnet "Vòng 29" sửa, người chấm riêng 3 vòng (6/6 ở vòng cuối); phiên điều phối tự chạy test (1441/1441), đọc mục 29c của `out/score/round-29/REPORT.md` và `sameNoise` trong `src/browser/session/gate.js`. Chưa commit, 8790 chưa nạp lại.

- Cổng dựng lại (`src/browser/session/gate.js` `sameNoise`): với mỗi số nhiễu gói có ghi, bản dựng lại phải có đúng số đó, hoặc đúng là không có nếu gốc không có; thay cho dòng kiểm cũ viết cho profile bật đủ nhiễu. Một luật cho mọi hệ điều hành; số gói không ghi thì giữ dòng cũ. Phiên đó ghi căn cứ thêm là lời chủ dự án gõ trong chính phiên đó («cần phải xem xetd như nào là hơph lý đừng có như này»); phiên điều phối không thấy trực tiếp.
- Thử sống, 155 mặc định, ẩn: bản dựng lại đúng đạt 24/24 (`restore`) và 25/25 (`compare`); đưa cho cổng bản sao gói bị sửa trong bộ nhớ (gốc không có audio / gốc có số audio khác) thì trượt `noise:audio_id`; `compare` của CLI 23/23; phiếu 49/52 khớp, 1 lệch (tên, do script), 2 đã biết. Trường hợp lỗi thật (bật thêm ba nhiễu) chỉ có test đơn vị.
- `weakFieldsForSeeds` (`src/browser/session/fingerprint.js`): thêm `canvas`, `webglImage` khi gốc không có số; số nhiễu hỏng thì không đánh dấu yếu trường nào. Chỉ test đơn vị.
- Khác đề nghị ban đầu: `canvasStable` của bản dựng lại vẫn không đòi `decodedDiff` 0. Chú thích ở `src/ui/fidelity.js:74-75` nay lỗi thời (vùng phiên giao diện).
- CHƯA ĐO: Windows (test tạm 22/22); nhân 158 sau 29c; dựng lại profile thật; khôi phục qua dashboard.
- Dashboard 8790 nạp lại lần hai 2026-12-07 theo lời chủ dự án «Có, nạp lại» (sau vòng 29c), một lần, bằng `launchctl kickstart -k`; trước đó test 1441/1441, chờ việc "Xóa profile #1329" của chủ dự án xong rồi mới nạp (0 việc đang chạy lúc nạp).

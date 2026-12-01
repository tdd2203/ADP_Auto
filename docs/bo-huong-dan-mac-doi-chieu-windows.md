# Bộ hướng dẫn "AdsPower脚本" (Mac) đối chiếu với máy Windows của dự án

Lập 2026-12-01 bởi phiên điều phối. Mục đích: phiên nào cần áp dụng bộ hướng dẫn thì đọc file này trước, để không bê nguyên giá trị của Mac sang Windows.

## Nguồn

- Bộ gốc: `C:\Users\Asus\Downloads\Telegram Desktop\AdsPower脚本\` gồm `README.md`, `README.en.md`, `2026-11-30-adspower-fingerprint-captcha-root-cause-and-batch-guide.md`, `adspower-batch-create.js`, `config.example.json`, `config.json`.
- Bộ gốc đo trên **Mac Apple Silicon, màn Retina 2×**. Máy dự án: **Windows 11, 2880x1800 ở 125%, GPU Intel Arc**.
- `config.json` của bộ gốc chứa một API key thật. Không chép file đó vào repo, không in key (Luật 2).
- Script gốc tự gọi Local API bằng `fetch`. Dự án không làm vậy: gọi qua CLI `ads`, trừ các ngoại lệ ghi ở mục Môi trường của `CLAUDE.md`.
- Số liệu cột "Đo trên Windows" lấy từ ghi chép của các phiên ngày 2026-12-01 (profile `TEST-`, phần lớn Chrome 155). Phiên điều phối **không đo lại**.

## Cái gì giữ, cái gì đổi

| Mục | Bộ gốc nói (Mac) | Đo trên máy Windows này | Dự án áp dụng |
|---|---|---|---|
| Nhân Chrome | Chỉ 155; 156/157/158 đọc canvas không ổn định | 155 và 156 cho cùng kết quả canvas (xem dòng dưới). Thử tay: 2 profile nhân 158 bị Google xác minh, 155 cùng proxy qua được; chưa tách được yếu tố "profile mới" | Giữ 155 cho profile mới (Luật 7). Lý do là kết quả thử tay, **không phải** lỗi canvas của bộ gốc |
| Canvas ổn định (`diff1b`, `sameUrl`) | 155: `0 / true`; 156+: lệch | `diff1b=4, sameUrl=false` trên mọi profile 155 và 156, kể cả Chromium 156 thường. Bật `--disable-accelerated-2d-canvas` thì `0 / true` → nguyên nhân là tăng tốc 2D bằng GPU | **Bỏ** cổng kiểm này trên Windows |
| UA và nhân cùng bản | Bắt buộc | — | Giữ (Luật 7) |
| Kiến trúc | `architecture === "arm"`, gặp `x86` thì xóa tạo lại | Profile Windows x64 hợp lệ báo `architecture='x86'`, `bitness='64'` | Cổng **đảo lại**: nhận `x86` + `64`, loại `arm` / 32-bit |
| `deviceMemory` | Luôn 8; trên 8 "không thể có ở Chrome thật" | Chromium 156 thường trên máy này báo **32** | Vẫn đặt 8 cho profile. Câu "trên 8 không thể có" đã lỗi thời, xem mục Mâu thuẫn |
| `screen_resolution` | `none` | Hiện cửa sổ + giá trị tự đặt: JS `screen` 1536x864 trong khi CSS 1920x1080, cửa sổ rộng hơn màn. `none`: khớp nhưng bằng đúng màn thật (2304x1440, dpr 1.25). Ẩn + `none`: 800x600 | Hai nhánh làm hai cách, xem mục Mâu thuẫn |
| Giọng đọc | `speech_switch: "0"` (199 giọng thật của macOS) | Để trống hoặc `1`: 22 giọng, 0 giọng local. `0`: 3 giọng Microsoft local (David / Mark / Zira) | Mặc định `0`. Giá trị này theo máy thật |
| WebGL / WebGPU | Tự đặt chip Apple, `webgpu_switch: "1"` | WebGPU đi theo preset WebGL (intel/gen-12lp, nvidia/ampere, amd/rdna-2). `webgpu_switch` 2 làm lộ GPU máy thật | Tự đặt GPU Windows theo preset, `webgpu_switch` 1 |
| Bộ phần cứng | 14 mẫu Mac M1–M4, bốc cả bộ chip + số nhân + bản macOS | API nhận `hardware_concurrency` 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 32, 64; từ chối 14 | `WINDOWS_PRESETS` tầm trung (RTX 3060 / 4060 / 4060 Ti, RX 7600, Iris Xe; 8–16 nhân), bốc **cả bộ** |
| Nhiễu canvas / ảnh WebGL | Lô nhỏ tắt, lô lớn bật | `canvas 1`: `toDataURL` lệch `getImageData` 22–31 kênh. `canvas 0`: lệch 0 nhưng mọi profile cùng hash của máy thật | **Bật** (chủ dự án 2026-12-01: không dùng dữ liệu máy thật) |
| Nhiễu audio | `1`, ổn định | Ổn định | Bật |
| Nhiễu clientRects | `0` mặc định | Hash giống nhau trên mọi profile dù bật | Bật; chưa chứng minh có tác dụng |
| Ngôn ngữ | Theo IP, hoặc tự đặt theo nước | Theo IP với proxy VN chèn thêm `fr-FR` | Ghim `vi-VN,vi,en-US,en` bằng update thẳng trường `language` |
| WebRTC | `forward` | `forward` và `proxy` đều chỉ lộ IP ra của proxy | `forward` (chủ dự án 2026-12-01) |
| Múi giờ, vị trí | Theo IP | Profile tạo bằng API đã theo IP sẵn | Giữ |
| Giả hệ điều hành khác máy | Cấm (Mac giả Windows lộ font, giọng, `availTop`) | UA macOS trên máy này: còn 6/6 font Windows, giọng Microsoft, `availTop` 0 | Cấm; profile mới dùng UA Windows |
| Quy trình lô | Tạo không `tabs` → mở ẩn kiểm trên `localhost` → xóa cái trượt → ghi `tabs` | Tab khởi động chỉ mở khi hiện cửa sổ; mở ẩn không tải | Đã chuyển sang `npm run ads:batch` (nhánh `claude/verify-gate-os`) |
| Chống trùng thiết bị | So hash canvas / audio toàn lô | Hash canvas đổi theo mỗi lần đọc | So **bốn số nhiễu** của profile, không so hash |
| Tốc độ | 8 luồng, 200 ms giữa lệnh ghi | Hạn mức 22 profile, thường chỉ 1 chỗ trống | Chạy tuần tự, theo Luật 3 |
| Nhịp mở | Không mở nhiều profile mới qua cùng IP trong 10 giây | Chủ dự án quan sát: profile mới tìm Google ngay thì bị xác minh, mở vài trang trước thì không | Chưa đưa vào code |

## Kết quả captcha: bộ gốc không lặp lại được ở đây

| Phép thử | Bộ gốc | Trên máy này |
|---|---|---|
| Cấu hình chuẩn + nhân 155 | 4/4 qua | hCaptcha: 6/6 profile AdsPower bị ra hình, bất kể cấu hình, proxy hay IP nhà. Google: lúc qua lúc không |
| Mở trang tìm kiếm bằng CDP | — | Báo quá tay: 8/8 bị `/sorry` qua proxy trong khi dùng tay qua cùng proxy nhiều lần không bị. Không dùng phép thử này để loại proxy hay cấu hình |

Không cấu hình nào được coi là bảo đảm qua captcha.

## Mâu thuẫn và việc chờ chủ dự án quyết

1. **Màn hình.** Nhánh `claude/zen-cerf-db348b` ghim độ phân giải và lưu `launch_args` (`--force-device-scale-factor=1` + `--window-size`) vào profile. Nhánh `claude/verify-gate-os` dùng `none` (lộ đúng màn máy thật) và thêm `--screen-info` khi mở ẩn. Hai cách không gộp được; cần chọn một.
2. **`deviceMemory`.** Một ghi chép nói 8 là trần cứng của Chromium, ghi chép khác đo Chromium 156 thường báo 32. Cần đo lại trên một profile AdsPower với `device_memory` lớn hơn 8 trước khi sửa câu chữ ở nơi khác.
3. **Xóa profile vừa tạo bị trượt cổng.** Chủ dự án bảo "xóa luôn" (2026-12-01) và nhánh `verify-gate-os` có `deleteFreshProfiles`. Luật 1 hiện chỉ cho xóa thẳng profile `TEST-`. Cần chủ dự án duyệt câu chữ mới cho Luật 1.
4. **Số nhân CPU.** `CLAUDE.md` ghi "`hardwareConcurrency` ngoài 2/4/6/8/16/32 (CLI không nhận)". Đo qua API cho danh sách rộng hơn (bảng trên). Chưa rõ CLI `ads` có còn chặn không.
5. **`speech_switch 0` và `screen_resolution none`** đều theo máy thật, ngược với nguyên tắc không dùng dữ liệu máy thật; giá trị che lại thì bị phát hiện được. Chưa quyết.

## Chưa đo

- Đường Mac của `ads:batch` (chủ dự án tự chạy trên Mac).
- Máy Windows ở tỉ lệ 100%, máy / GPU khác.
- hCaptcha trên nhân 158; profile đã dùng lâu ngày so với profile mới.

## Code nằm ở đâu

| Nhánh | Nội dung | Trạng thái |
|---|---|---|
| `claude/zen-cerf-db348b` | Preset Windows, cổng kiểm Windows (`npm run ads:verify`), nhiễu bật mặc định, ghim màn + `launch_args` | Commit cục bộ, chưa gộp vào `master` |
| `claude/verify-gate-os` | Lô theo hệ điều hành (`ads:batch`, `ads:batch-e2e`, `ads:gate-measure`), màn `none` | Có phần chưa commit |
| `claude/api-fp-audit-294424`, `claude/hw-presets-e3edc2` | Sửa `fr-FR`, preset đời đầu | Đã nằm trong lịch sử `zen-cerf-db348b` |
| `claude/proxy-country-lookup-b56ce6` | Dò nước của IP ra proxy | Chưa gộp |

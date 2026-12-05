# AdsPower_Auto

Tool tự động hóa AdsPower: xuất toàn bộ dữ liệu cần thiết của một profile, xóa profile, tạo profile mới rồi nạp dữ liệu vào để profile mới chạy như profile cũ (các tài khoản vẫn đăng nhập).

## Môi trường

- Node 24, ESM. Điều khiển profile đang mở bằng Playwright nối vào địa chỉ ws.
- Cổng AdsPower Local API **không cố định**: đo 2026-11-14 thấy 50326 lúc đầu, rồi 50325 sau khi AdsPower khởi động lại. Kiểm `/status` trước khi chạy, đừng ghi cứng cổng trong code.
- Gọi API qua CLI `ads` (gói `adspower-browser`, cài toàn máy). Mọi lệnh kèm `--port <cổng>`; key truyền qua biến môi trường `API_KEY`, không đặt trên dòng lệnh (để key không hiện trong tham số tiến trình).
- Tài liệu lệnh: `.claude/skills/adspower-browser/SKILL.md` và `references/`.
- Cổng và key đọc từ `.env` (`ADS_PORT`, `ADS_API_KEY`). Không tự viết client HTTP gọi API. **Một ngoại lệ** (chủ dự án duyệt 2026-11-15): ghi bốn số nhiễu của profile (`fingerprint_config.canvas_id`, `webgl_image_id`, `audio_id`, `client_rects_id`) và `fingerprint_config.client_hints` (thêm cùng ngày, chỉ trường này) bằng `POST /api/v2/browser-profile/update` được gọi thẳng Local API, vì CLI `ads` bỏ các trường `fingerprint_config` nó không biết. Chỉ trong `src/browser/adspower/`, chỉ cho lệnh này, chỉ các trường vừa kể, và đi qua hàng đợi giới hạn tốc độ. Mở rộng cùng điều kiện (chủ dự án duyệt 2026-12-01): cũng được ghi `fingerprint_config.language` (số ít; gửi `languages` số nhiều bị API bỏ qua, đo 2026-12-01), `language_switch` và `page_language_switch` bằng `POST /api/v2/browser-profile/update` gọi thẳng Local API để sửa rò rỉ ngôn ngữ `fr-FR` (CLI `ads` bỏ các trường này lúc create); vẫn chỉ trong `src/browser/adspower/`, chỉ ba trường vừa kể, và qua hàng đợi giới hạn tốc độ.

## Luật

1. **Xóa profile thật chỉ qua lệnh `retire` của tool.** `retire` phải lưu gói và bản chép thư mục dữ liệu, kiểm lại, rồi mới xóa; chạy theo lệnh, không cần xác nhận từng lần (chủ dự án duyệt 2026-11-15). Không gọi lệnh xóa trực tiếp (`delete-browser`, `deleteProfile`) lên profile thật; lệnh xóa trực tiếp chỉ dùng cho profile thử tên bắt đầu bằng `TEST-`. `retire` từ chối thì dừng và báo, không tìm đường xóa khác. Khi THỬ code thì vẫn chỉ dùng profile `TEST-`, chế độ ẩn, proxy thử; không lấy profile thật làm bài thử. Profile `TEST-` được thử cả ở chế độ hiện cửa sổ (chủ dự án duyệt 2026-12-03, "cho phép thử chế độ hiện cửa sổ trên profile TEST-"); vẫn proxy thử, vẫn không đụng profile thật. **Một ngoại lệ** (chủ dự án duyệt 2026-12-01, "xóa luôn"): profile vừa tạo mà trượt cổng kiểm thì được xóa thẳng bằng `deleteFreshProfiles`, với đủ các điều kiện: tạo rỗng (không cookie, mật khẩu, 2FA, tabs, platform, username), do chính tiến trình đang chạy tạo ra, chưa ghi gì vào từ lúc tạo, và chỉ mở đúng một lần để kiểm trên trang `localhost`. Cổng phải chạy TRƯỚC khi ghi dữ liệu; thiếu một điều kiện thì không xóa thẳng, đi qua `retire`. **Ngoại lệ thứ hai** (chủ dự án duyệt 2026-12-03, "Chọn A"): **profile dò nước proxy** được xóa thẳng bằng hàm riêng trong `src/browser/adspower/`, với đủ các điều kiện: do chính tiến trình đang chạy tạo ra chỉ để đo nước của một proxy đã lưu chưa có số đo; tên bắt đầu bằng `PROBE-`; tạo rỗng (không cookie, mật khẩu, 2FA, tabs, platform, username) và chưa ghi gì vào từ lúc tạo; chỉ mở đúng một lần, chế độ ẩn, với kiểm tra proxy của AdsPower (trang khởi động của AdsPower, không mở trang nào khác); xóa ngay sau khi đọc `ip_country`, kể cả khi đo lỗi. Thiếu một điều kiện thì không xóa thẳng, đi qua `retire`. Không dùng đường này cho profile nào khác. **Ngoại lệ thứ ba** (chủ dự án duyệt 2026-12-04, «chỉ khi nào tôi chọn lưu dữ liệu thì lưu không thì thôi đừng bận tâm», chọn "Mặc định không lưu" sau khi được báo hệ quả): **xóa từ hộp Xóa của dashboard** được xóa thẳng profile thật không qua `retire`, với đủ các điều kiện: chính chủ dự án bấm xóa trong hộp Xóa của dashboard cho đúng các profile đó (không phải script, việc tự động hay phiên Claude tự gọi); ô "Lưu dữ liệu trước khi xóa" không tích (mặc định tắt; tích thì đi qua `retire` như cũ); profile đang đóng và không có việc đang chạy; hộp nói rõ dữ liệu đăng nhập sẽ mất. Xóa thẳng là đưa vào thùng rác AdsPower: không xóa vĩnh viễn, không dọn thùng rác. Thiếu một điều kiện thì đi qua `retire`. Phiên Claude khi THỬ vẫn chỉ dùng profile `TEST-`; không phiên nào tự xóa profile thật bằng đường này.
2. **Bí mật ở ngoài git.** API key chỉ nằm trong `.env`. Cookie và gói dữ liệu profile nằm trong `data/`. Cả hai phải có trong `.gitignore`. Không in key hay cookie ra chat.
3. **Giới hạn tốc độ.** Lệnh list và cookies: 1 request/giây. Các lệnh khác: 5 request/giây.
5. **Báo số đo được, không đoán.** Chưa chạy thử thì nói là chưa chạy.
6. **Commit và push khi chủ dự án bảo.**
7. **User-Agent và nhân Chrome phải cùng phiên bản khi tạo profile.** Mọi lần tạo profile (mới, thử, hay tạo lại từ gói) truyền rõ phiên bản: bản Chrome trong User-Agent bằng bản nhân (`browser_kernel_config`). Không để CLI tự điền nhân "latest". Bản được dùng lấy từ **danh sách bản nhân kèm tỉ lệ** trong cài đặt; mặc định **profile tạo mới chỉ dùng Chrome 155, cả User-Agent lẫn nhân** (chủ dự án 2026-12-01): 155 tỉ lệ 1; 156 và 157 tỉ lệ 0, giữ trong danh sách để dựng lại gói cũ đúng bản gốc (cả ba đã tải về máy, đo 2026-12-01). **Bản 158** (chủ dự án duyệt 2026-12-04, "Có, cho tải 158"): được tải nhân 158 về máy và thêm vào danh sách với tỉ lệ 0, chỉ để đo so sánh với 155 trên profile `TEST-`; profile tạo mới vẫn chỉ dùng 155 cho tới khi chủ dự án đặt lại tỉ lệ. Chủ dự án đổi tỉ lệ trên dashboard (Kho tài khoản → Bản nhân Chrome). Khi nhiều bản có tỉ lệ lớn hơn 0, profile tạo mới bốc bản **ngẫu nhiên nhưng bám tỉ lệ** (chủ dự án chọn 2026-11-15): bản nào đang thiếu so với tỉ lệ mới được bốc, thiếu nhiều thì dễ được bốc hơn; không có thứ tự cố định, nhưng ví dụ với 5 : 3 : 2 cứ đủ 10 profile là ra 5 / 3 / 2 và không bản nào lệch quá khoảng 1,5 profile. Không bốc độc lập 50/30/20. Thêm bản mới vào danh sách thì người dùng phải đặt lại tỉ lệ; chưa đặt thì không dùng bản đó. Tỉ lệ chỉ áp cho profile tạo mới. Tạo lại từ gói thì dùng đúng bản của profile gốc (đọc `Last Version` trong thư mục dữ liệu); bản gốc không có trong danh sách hoặc chưa tải về thì dừng và hỏi, không tự đổi bản. Nhân cũ hơn bản đã ghi dữ liệu làm mất localStorage/IndexedDB (đã đo).

## Bố cục thư mục

Chủ dự án duyệt 2026-12-01. Trình duyệt là nền chung; mỗi việc tự động dùng trình duyệt là một thư mục riêng.

| Thư mục | Nội dung |
|---|---|
| `src/browser/` | Nền: `adspower/` (lớp bọc CLI `ads`), `session/` (xuất / nạp / retire / restore). Không biết gì về từng việc. |
| `src/tasks/<tên>/` | Mỗi việc một thư mục, cùng khuôn (`README.md`, code riêng). Hiện có `claude/`. |
| `src/platform/` | Mọi khác biệt Windows / macOS: `index.js` chọn theo hệ điều hành, `windows.js`, `macos.js`. Phần macOS **chưa chạy trên máy Mac**; thư mục dữ liệu AdsPower trên macOS chưa đo nên phải đặt `ADS_CACHE_DIR`. |
| `src/ui/`, `src/cli/` | Dashboard và cửa vào dòng lệnh. |
| `scripts/browser/`, `scripts/tasks/<tên>/`, `scripts/windows/`, `scripts/macos/` (chưa tạo) | Script theo cùng cách chia; `scripts/lib.mjs` dùng chung. |

1. **Một chiều:** `tasks/*` gọi `browser/` và `platform/`, không ngược lại; các việc không gọi lẫn nhau.
2. **Hệ điều hành chỉ rẽ nhánh trong `platform/`.**
3. **Thêm việc mới là thêm một thư mục trong `tasks/`**, không sửa nền.

## Vùng file — mỗi vùng một phiên ghi

Nhiều phiên Claude cùng làm trong thư mục này và không có gì ngăn ghi đè. Chỉ sửa file trong vùng của mình; cần đổi file vùng khác thì nhắn phiên giữ vùng đó.

| Vùng | Phiên giữ | Nội dung |
|---|---|---|
| `package.json`, `.gitignore`, `.env.example`, `src/browser/adspower/`, `scripts/browser/adspower-*.mjs`, `scripts/lib.mjs` | AdsPower API capabilities | Lớp bọc quanh CLI `ads`, script chạy thử, proxy thử |
| `src/browser/session/`, `src/cli/` | AdsPower cookie transfer automation | Xuất / nạp / kiểm tra / retire / restore dữ liệu profile |
| `src/tasks/claude/`, `scripts/tasks/claude/` (file mới đặt ở đây) | Tự động đăng nhập khi cookie hết hạn | Làm mới cookie định kỳ, đăng nhập lại |
| `src/ui/`, `scripts/ui-*.mjs`, `.claude/launch.json` | Giao diện theo dõi và quản lý profile | Giao diện theo dõi và quản lý profile |
| `CLAUDE.md`, `docs/` | Phiên điều phối | Luật, kế hoạch |

File dùng chung (`package.json`, `.env.example`, `.gitignore`): chỉ phiên API sửa. Phiên khác cần thêm script npm, biến môi trường hay dependency thì nhắn phiên API, kèm đúng dòng cần thêm.

Cần một hàm ở vùng khác (ví dụ thêm tùy chọn cho `openProfile`): nhắn phiên giữ vùng, không tự sửa và không chép code sang vùng mình.

## Dữ liệu profile gồm ba lớp

Thử theo thứ tự, dừng ở lớp đầu tiên đủ giữ đăng nhập:

1. **Cookie** — `get-profile-cookies` để xuất, `create-browser` với tham số `cookie` để nạp.
2. **User-Agent và proxy** — đọc từ profile cũ, tạo profile mới với UA ghim vào `fingerprint_config.ua` và cùng proxy. `fingerprint_config` **không đọc được qua API** (chỉ ghi được khi tạo/sửa; đo 2026-11-15 trên API thật). Nhiễu canvas / ảnh WebGL / audio / clientRects là **bốn số nguyên của mỗi profile**: đọc được từ tham số khởi chạy của trình duyệt đang mở, ghi được bằng lệnh update sau khi tạo (lúc tạo thì bị bỏ qua) — xem ngoại lệ gọi thẳng API ở mục Môi trường. Đo 2026-11-15 trên profile thử, ba phiên (noise, API có profile đối chứng, cookie): ghi số của profile gốc thì profile mới ra cùng hash canvas và ảnh WebGL — Chrome 155, 156, 157, cả ẩn lẫn hiện cửa sổ (155 hiện cửa sổ: một cặp). `audio_id` chỉ tồn tại khi profile được tạo với nhiễu audio bật; dựng lại thì đặt chế độ audio theo gốc rồi mới ghi số. `client_rects_id` ghi được nhưng chưa chứng minh có tác dụng (hash clientRects giống nhau ở mọi profile). Sửa `fingerprint_config` của profile đang có qua update bị từ chối, trừ bốn số nhiễu và `client_hints`: đổi fingerprint nghĩa là tạo lại profile. `uaData.platformVersion`: ghi `fingerprint_config.client_hints` (`platform`, `platform_version`, `architecture`, `model`, `mobile`, `wow64`, `bitness`) qua update thì trang thấy đúng giá trị đã ghi (đo 2026-11-15: Chrome 156 và 157 ẩn, 155 hiện cửa sổ; ghi là thay cả bộ nên luôn gửi đủ 7 khóa); UA ghim phải lấy từ `get-profile-ua` (dạng đầy đủ `Chrome/156.0.8078.74`), không lấy `navigator.userAgent` của trang. Vẫn khác sau khi dựng lại: ba giọng đọc Microsoft của profile UA Windows (máy chủ AdsPower cấp ngẫu nhiên; 7 cách ghi đều không đổi; profile UA macOS #16 thì giọng đọc khớp, một profile), `hardwareConcurrency` ngoài 2/4/6/8/16/32 (CLI không nhận), và WebGL renderer nếu không đặt `webgl_config`. Chưa đo: máy khác / GPU khác, profile thật.
3. **localStorage, IndexedDB, extension, mật khẩu đã lưu** — API không có lệnh xuất. `retire` chép thư mục dữ liệu của profile (`C:\.ADSPOWER_GLOBAL\cache\<id>_*`) vào `data/cache-backups/`. Xóa profile làm mất thư mục này kể cả khi khôi phục từ thùng rác (đã đo), nên khôi phục phải chép lại. Dựng lại từ gói: tạo profile → ghi số nhiễu → mở mồi một lần để AdsPower dựng thư mục → chép bản sao lưu vào, TRỪ các file AdsPower tự ghi mỗi lần mở (cấu hình fingerprint riêng của profile); chép đè các file đó làm lệch canvas và ảnh WebGL (đã đo). Nghiệm thu `retire` → dựng lại từ gói, đo 2026-11-15 trên profile thử UA Windows, mỗi nhân một lần (155 hiện cửa sổ, 156 ẩn, 157 ẩn; gốc có nhiễu audio, localStorage, IndexedDB): cả ba lần 51/54 mục khớp, 0 lệch ngoài dự kiến, 3 mục đã biết (`profile_id`, `remark`, giọng đọc); localStorage và IndexedDB còn, bốn số nhiễu bằng gốc. Chưa đo: `retire` → dựng lại trên profile thật, máy / GPU khác, 156/157 hiện cửa sổ.

## Khôi phục: hai đường

- **Trong 30 ngày — khôi phục từ thùng rác:** đúng profile cũ, cùng mã, fingerprint giữ nguyên (đo: 54/54 trường khớp sau khi chép lại thư mục dữ liệu). Thùng rác không chiếm chỗ trong hạn mức 22 profile; khôi phục cần một chỗ trống; khôi phục rồi xóa lại thì `delete_time` đổi sang thời điểm xóa mới (đo 2026-11-15, một profile thử), nên hạn 30 ngày nhiều khả năng tính lại; chưa quan sát tới lúc hết hạn.
- **Quá 30 ngày — dựng lại từ gói:** profile mới, mã mới. Luôn chạy đối chiếu sau khi dựng lại.

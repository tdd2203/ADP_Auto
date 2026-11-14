# AdsPower_Auto

Tool tự động hóa AdsPower: xuất toàn bộ dữ liệu cần thiết của một profile, xóa profile, tạo profile mới rồi nạp dữ liệu vào để profile mới chạy như profile cũ (các tài khoản vẫn đăng nhập).

## Môi trường

- Node 24, ESM. Điều khiển profile đang mở bằng Playwright nối vào địa chỉ ws.
- Cổng AdsPower Local API **không cố định**: đo 2026-11-14 thấy 50326 lúc đầu, rồi 50325 sau khi AdsPower khởi động lại. Kiểm `/status` trước khi chạy, đừng ghi cứng cổng trong code.
- Gọi API qua CLI `ads` (gói `adspower-browser`, cài toàn máy). Mọi lệnh kèm `--port <cổng>`; key truyền qua biến môi trường `API_KEY`, không đặt trên dòng lệnh (để key không hiện trong tham số tiến trình).
- Tài liệu lệnh: `.claude/skills/adspower-browser/SKILL.md` và `references/`.
- Cổng và key đọc từ `.env` (`ADS_PORT`, `ADS_API_KEY`). Không tự viết client HTTP gọi API.

## Luật

1. **Không xóa, không sửa profile thật.** Thử mở/đóng/xóa chỉ trên profile do mình tạo ra để thử (tên bắt đầu bằng `TEST-`). Xóa profile thật cần chủ dự án xác nhận từng lần.
2. **Bí mật ở ngoài git.** API key chỉ nằm trong `.env`. Cookie và gói dữ liệu profile nằm trong `data/`. Cả hai phải có trong `.gitignore`. Không in key hay cookie ra chat.
3. **Giới hạn tốc độ.** Lệnh list và cookies: 1 request/giây. Các lệnh khác: 5 request/giây.
5. **Báo số đo được, không đoán.** Chưa chạy thử thì nói là chưa chạy.
6. **Commit và push khi chủ dự án bảo.**
7. **User-Agent và nhân Chrome phải cùng phiên bản khi tạo profile.** Mọi lần tạo profile (mới, thử, hay tạo lại từ gói) truyền rõ phiên bản: bản Chrome trong User-Agent bằng bản nhân (`browser_kernel_config`). Không để CLI tự điền nhân "latest". Bản được dùng lấy từ **danh sách bản nhân kèm tỉ lệ** trong cài đặt; mặc định 157 : 156 : 155 = 5 : 3 : 2 (cả ba đã tải về máy, đo 2026-11-15). Tỉ lệ là hạn mức đếm được, không phải xác suất: cứ 10 profile tạo mới thì đúng 5 cái bản mới nhất, 3 cái bản thứ hai, 2 cái bản cũ nhất. Thêm bản mới vào danh sách thì người dùng phải đặt lại tỉ lệ; chưa đặt thì không dùng bản đó. Tỉ lệ chỉ áp cho profile tạo mới. Tạo lại từ gói thì dùng đúng bản của profile gốc (đọc `Last Version` trong thư mục dữ liệu); bản gốc không có trong danh sách hoặc chưa tải về thì dừng và hỏi, không tự đổi bản. Nhân cũ hơn bản đã ghi dữ liệu làm mất localStorage/IndexedDB (đã đo).

## Vùng file — mỗi vùng một phiên ghi

Nhiều phiên Claude cùng làm trong thư mục này và không có gì ngăn ghi đè. Chỉ sửa file trong vùng của mình; cần đổi file vùng khác thì nhắn phiên giữ vùng đó.

| Vùng | Phiên giữ | Nội dung |
|---|---|---|
| `package.json`, `.gitignore`, `.env.example`, `src/adspower/`, `scripts/adspower-*.mjs`, `scripts/lib.mjs` | AdsPower API capabilities | Lớp bọc quanh CLI `ads`, script chạy thử, proxy thử |
| `src/session/` (trừ `login.js`), `src/cli/` | AdsPower cookie transfer automation | Xuất / nạp / kiểm tra / retire / restore dữ liệu profile |
| `scripts/cookie-refresh.mjs`, `src/session/login.js`, `src/refresh/` (file mới đặt ở đây) | Tự động đăng nhập khi cookie hết hạn | Làm mới cookie định kỳ, đăng nhập lại |
| `src/ui/`, `scripts/ui-*.mjs` | Giao diện theo dõi và quản lý profile | Giao diện theo dõi và quản lý profile |
| `CLAUDE.md`, `docs/` | Phiên điều phối | Luật, kế hoạch |

File dùng chung (`package.json`, `.env.example`, `.gitignore`): chỉ phiên API sửa. Phiên khác cần thêm script npm, biến môi trường hay dependency thì nhắn phiên API, kèm đúng dòng cần thêm.

Cần một hàm ở vùng khác (ví dụ thêm tùy chọn cho `openProfile`): nhắn phiên giữ vùng, không tự sửa và không chép code sang vùng mình.

## Dữ liệu profile gồm ba lớp

Thử theo thứ tự, dừng ở lớp đầu tiên đủ giữ đăng nhập:

1. **Cookie** — `get-profile-cookies` để xuất, `create-browser` với tham số `cookie` để nạp.
2. **User-Agent và proxy** — đọc từ profile cũ, tạo profile mới với UA ghim vào `fingerprint_config.ua` và cùng proxy. `fingerprint_config` **không đọc được qua API** (chỉ ghi được khi tạo/sửa; kiểm 2026-11-14 ở tài liệu Postman và mã nguồn CLI, chưa đo trên API thật), nên nhiễu canvas/WebGL/audio của profile mới sẽ khác profile cũ.
3. **localStorage, IndexedDB** — API không có lệnh xuất; đọc/ghi theo origin bằng Playwright khi profile đang mở. Chép nguyên thư mục dữ liệu profile là phương án cuối.

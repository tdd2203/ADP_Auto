# Bàn giao phiên điều phối (2026-12-03)

Phiên điều phối đầu tiên trên máy Mac đã dài quá mức; phiên điều phối kế đọc file này rồi đọc `docs/bang-cham-thong-so.md`.

- **Đã xong:** 4 vòng đo → chấm → sửa → đo lại cho profile MỚI và profile dựng lại từ gói trên Mac (Apple M4 Max). Sổ điểm, nguyên nhân từng mục và việc còn mở: `docs/bang-cham-thong-so.md`. Số thô: `out/score/round-01` … `round-04` (git bỏ qua).
- **Trạng thái code:** toàn bộ thay đổi của vòng 2, 3, 4 CHƯA commit (luật 6: chờ chủ dự án bảo). `npm test` lúc bàn giao 218/218 (phiên điều phối chạy lại sau khi phiên vòng 4 sửa một dòng dữ liệu mẫu ở `src/ui/new-profile-gate.test.js`).
- **Quyết định của chủ dự án trong phiên:** được thử chế độ hiện cửa sổ trên profile `TEST-` (đã ghi vào luật 1 của `CLAUDE.md`); được đo WebRTC và trang chấm bên ngoài; múi giờ `Asia/Saigon` là đúng, không sửa; proxy thử là 3 proxy `http` id 16, 17, 18 (`data/test-proxies.txt`, `ADS_TEST_PROXY_IDS`).
- **Cách làm việc:** phiên điều phối chạy Fable 5.2 chỉ giao việc, chấm, ghi sổ; mọi phiên con ghi rõ `model` khác Fable (Sonnet 5.5 cho sửa mã). Mỗi lúc một phiên gọi AdsPower. Khảo sát nhiều file dùng REFL (`run-script.py` của magicskill). Xong hẳn một vòng mới báo chủ dự án.
- **Chờ chủ dự án quyết:** commit code bốn vòng; profile báo hai màn hình khác nhau giữa ẩn và hiện; mọi profile mới trên máy này đều là M4 Max 16 nhân; có đổi `deviceMemory` của preset Windows không (chưa đo trên Windows).
- **Việc kế tiếp có thể làm ngay:** dashboard trên Mac (ô đo fingerprint mặc định tắt tạo gói không nạp được; chưa chạy dashboard); hai lỗ cổng dựng lại ở mục "Còn mở sau vòng 4" số 5; cập nhật `CLAUDE.md` các số đo Mac (mục "Bố cục thư mục" còn ghi phần macOS chưa chạy trên máy Mac); chạy lại toàn bộ trên Windows.
- **Vòng 5 (dashboard trên Mac):** xong, CHƯA commit, `npm test` 237/237; bốn vòng trước đã commit `847ad58`. Profile thật 25 → 15 lúc 12:55 ngày 2026-12-03, do chủ dự án tự xóa trong app AdsPower (xác nhận "Tôi đã xóa"); số profile thật hiện là 15.
- **Vòng 6 (hai lỗ cổng dựng lại trên Mac):** xong, CHƯA commit (`out/score/round-06/round6.diff`: `src/platform/gate-rules.js`, `src/browser/session/gate.js`, `README.md`, test mới); vòng 5 đã commit `f41e60f`. Phiên "UI điều phối" có sửa đổi chưa commit trong `src/ui/` và `src/browser/adspower/`: commit vòng nào thì chỉ đưa patch của vòng đó vào index.
- **Dọn:** bản Chrome 155 thật 554 MB trong thư mục tạm của phiên vòng 4 (đường dẫn trong `out/score/round-04/REPORT.md`).

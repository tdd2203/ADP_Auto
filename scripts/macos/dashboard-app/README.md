# AdsPower Auto (app macOS)

Cửa sổ riêng cho dashboard `http://127.0.0.1:8790`. Không đụng server.

- Dựng lại: `scripts/macos/dashboard-app/build.sh`
- Ra: `out/macos/AdsPower Auto.app`, bản chép ở `~/Applications/`
- Tự kiểm: `"~/Applications/AdsPower Auto.app/Contents/MacOS/AdsPowerAuto" --selftest`
  Tự kiểm đưa một cửa sổ gần như trong suốt lên màn khoảng 20 giây (cửa sổ chưa hiện thì trang không vẽ, đo tràn ngang ra số sai), nên cần màn hình đang mở. Mỗi cỡ, cả vi/en/zh, không được tràn ngang.
- Cửa sổ kéo to nhỏ được nhưng luôn 16:10 (nhỏ nhất 1280×800, nhớ cỡ lần trước), không toàn màn hình; trang tự dàn theo bề ngang, không zoom. Đo khi đổi cỡ: chạy với `--drag-test`.
- Chỉ cần Command Line Tools. Đóng cửa sổ là thoát app; server vẫn chạy.
- Mở app khi server tắt: hiện "Đang chờ dashboard…", tự nạp khi server về. Server tắt sau khi đã nạp: trang giữ nguyên, bấm ⌘R để nạp lại.
- Liên kết ra ngoài mở bằng trình duyệt mặc định. Tải về vào `~/Downloads`.

# AdsPower Auto (app macOS)

Cửa sổ riêng cho dashboard `http://127.0.0.1:8790`. Không đụng server.

- Dựng lại: `scripts/macos/dashboard-app/build.sh`
- Ra: `out/macos/AdsPower Auto.app`, bản chép ở `~/Applications/`
- Tự kiểm: `"~/Applications/AdsPower Auto.app/Contents/MacOS/AdsPowerAuto" --selftest`
- Chỉ cần Command Line Tools. Đóng cửa sổ là thoát app; server vẫn chạy.
- Server tắt: app hiện "Đang chờ dashboard…", tự nạp lại khi server về.
- Liên kết ra ngoài mở bằng trình duyệt mặc định. Tải về vào `~/Downloads`.

# Báo cáo tự cải thiện 2026-12-01

**File này làm gì:** máy đọc log của chính dự án AdsPower_Auto từ 2026-11-25 tới 2026-12-01 (7 ngày): nhật ký, log phiên, bài học; ra danh sách chỗ cần cải thiện xếp theo điểm, mỗi chỗ kèm số, nơi lấy số và một cách sửa, rồi so với báo cáo lần trước. **Người đọc:** người dùng, đọc để chọn việc; AI, đọc ở đầu phiên và làm mục số 1 nếu người dùng không chọn khác. Sinh bằng lệnh `self-review report` của skill `magicskill` lúc 2026-12-01 01:02 (Asia/Saigon), đọc 16 file log phiên (84 MB) trong 3.2 giây.

## Cần cải thiện, xếp theo điểm

| # | Chỗ cần cải thiện | Bằng chứng (số · nơi lấy) | Cách sửa | Loại | Điểm |
|---|---|---|---|---|---|
| 1 | Dự án chưa có nhật ký nên không đếm được lần người dùng phải sửa lại | không có mục nào ở DEVLOG.md | dựng nhật ký: `devlog.config.json` khai `journal` (một file) hay `journalDir` (mỗi mục một file), tiền tố số ở `entryPrefix`; mỗi yêu cầu một mục bằng `mgskill-write-devlog add` | cấu hình | 30 |
| 2 | Chưa có bài học nào ghi được số lần gặp lại, nên không biết lỗi nào đang lặp | 0 bài học có `seen_in` ở ~\.claude\projects\D--Project-AdsPower-Auto\memory; 0 mục kinh nghiệm nhắc số nhật ký ở file kinh nghiệm | mỗi lần người dùng sửa lại, ghi một bài học theo khuôn có `seen_in` (số mục nhật ký) và `enforced_by` | bài học | 20 |

## Lần trước so với lần này

Chưa có báo cáo trước: đây là lần đầu, chưa so được. Lần sau, mỗi mục ở bảng trên và năm số của cả dự án (phần *Số đo*) được đo lại bằng đúng cách tính này.

## Số đo

- **Nhật ký:** chưa có số — không tìm thấy nhật ký (DEVLOG.md)
- **Bài học** (~\.claude\projects\D--Project-AdsPower-Auto\memory): 0 bài có `seen_in`, 0 mục kinh nghiệm nhắc số nhật ký · chưa có chốt: 0 · gặp lại trong khoảng, từ 2 lần trở lên: 0
- **Log phiên** (~\.claude\projects/D--Project-AdsPower-Auto): 9 lời gõ · có cụm từ sửa (ước lượng): 0 (0 trên 100) · câu hỏi AskUserQuestion: 0
- **Token** (usage-model, cùng cách tính của review-usage): 163.110 token quy đổi cho một yêu cầu (1.467.986 ÷ 9) · lượt báo cáo chờ người: 0 trên 0
- **Tín hiệu máy lặp từ 2 ngày:** không có

## Cách tính điểm

Điểm = trọng số × số lần: anh sửa lại ×3 · bài học có `seen_in` gặp lại ×2, mục kinh nghiệm văn xuôi ×1, đã có chốt thì một nửa · lần sửa không ghi nhớ nào nhắc ×2, chỉ có ghi nhớ không `seen_in` ×1 · người chấm bắt lỗi ×1 · lời sửa chỉ thấy trong log phiên ×1 · lượt chờ người ×0.5 (tối đa 15) · ngày có tín hiệu máy ×0.5 · token một yêu cầu tăng quá 20% so với lần trước: 5. Nguồn số trống hoàn toàn (không nhật ký, không dòng Dấu hiệu, không bài học nào) được 20 điểm trở lên, vì khi nó trống thì các mục khác của nguồn đó không đo được; bài học chỉ có dạng văn xuôi được 10. Lời sửa trong log phiên là ước lượng bằng cụm từ (`correctionPatterns`), không phải người đọc từng lời.

<!-- self-review:data {"schema":1,"project":"AdsPower_Auto","date":"2026-12-01","window":{"from":"2026-11-25","to":"2026-12-01","days":7},"baseline":{"all:rework":null,"all:grader":null,"corrections:transcript":{"value":0,"unit":"lời sửa trên 100 lời gõ (ước lượng)","better":"down","count":0},"waiting":null,"tokens":{"value":163110,"unit":"token quy đổi một yêu cầu","better":"down","count":9}},"items":[{"key":"instrument:journal","title":"Dự án chưa có nhật ký nên không đếm được lần người dùng phải sửa lại","score":30,"metric":{"value":0,"unit":"% có nhật ký","better":"up"},"fixType":"cấu hình"},{"key":"instrument:lessons","title":"Chưa có bài học nào ghi được số lần gặp lại, nên không biết lỗi nào đang lặp","score":20,"metric":{"value":0,"unit":"bài học có seen_in","better":"up"},"fixType":"bài học"}]} -->

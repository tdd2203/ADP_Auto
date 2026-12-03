# src/ui — dashboard theo dõi và quản lý profile

Trang web chạy trên máy (Node 24, không cần cài thêm gói) để xem các profile AdsPower và trạng thái đăng nhập của chúng, chạy login trên nhiều profile và xem tiến độ trực tiếp. Cũng làm được: mở, đóng, xuất bundle, nạp hoặc khôi phục bundle, xóa profile.

## Chạy

```bash
node src/ui/server.js            # mặc định cổng 8790; đổi bằng --port 9000 hoặc UI_PORT
```

Mở `http://127.0.0.1:8790/`. Cổng và key AdsPower đọc từ `.env` (`ADS_PORT`, `ADS_API_KEY`), như mọi công cụ khác trong dự án. Bước đăng nhập lại cần thêm `EMAIL_API_KEY` (hộp thư API do `src/tasks/claude/email-client.js` dùng).

## Màn hình

- **Đầu trang**: AdsPower API có trả lời không, cổng nào, cập nhật lúc nào.
- **Ô số**: tổng profile, số đang mở, số còn đăng nhập (theo lần kiểm gần nhất), số cần chú ý (mất đăng nhập, đăng nhập lỗi), số chưa kiểm, số việc đang chạy hoặc chờ. Bấm dòng chữ dưới số để lọc bảng.
- **Tab Profile**: tìm kiếm, lọc theo nhóm và trạng thái, chọn nhiều profile để làm hàng loạt (Chạy login, Kiểm đăng nhập, Mở, Đóng, Xuất bundle, Xóa). Nút ⋯ ở mỗi hàng có thêm Mở ẩn.
- **Tab Kho tài khoản**: danh sách email, mỗi email gắn 1 profile; trạng thái profile (đang dùng, trong thùng rác còn bao nhiêu ngày, hết hạn); proxy và mức dùng của nó; dữ liệu đã lưu; kết quả đối chiếu lần cuối. Bên dưới là các profile chưa gắn email. Xem mục "Kho tài khoản".
- **Tab Bundle đã xuất**: các file trong `data/bundles/` (số cookie, domain, có sao lưu cache không, profile nguồn còn hay đã xóa). Có nút Khôi phục (thử thùng rác trước) và Nạp thành profile mới.
- **Tab Lịch sử chạy**: mọi việc đã chạy cùng kết quả. Bấm một dòng để xem từng profile và log của việc đó ở cột phải.
- **Cột Hoạt động và Log**: việc đang chạy, tiến độ từng profile, hàng chờ, nút Hủy, log trực tiếp. Tiêu đề tab trình duyệt hiện tiến độ, ví dụ `(2/5) Chạy login …`, nên xem được cả khi đang ở tab khác.

## Chạy login

Mỗi profile đi lần lượt các bước: mở (ẩn, hoặc hiện cửa sổ nếu chọn), vào trang để kiểm còn đăng nhập không, rồi:

- còn đăng nhập: ghi **Còn đăng nhập**;
- mất đăng nhập và có email: `loginSite()` (`src/tasks/claude/login.js`) gõ email, đọc email xác minh qua hộp thư API rồi mở link trong profile. Kết quả là **Đã đăng nhập lại** hoặc **Đăng nhập lỗi**;
- mất đăng nhập mà không có email, hoặc trang chưa có bước tự đăng nhập: ghi **Mất đăng nhập** hoặc **Chưa hỗ trợ**.

Cuối cùng profile luôn được đóng (`closeAndConfirm`). "Kiểm đăng nhập" là cùng luồng này nhưng không đăng nhập lại.

Email mặc định là email đã dùng lần trước cho profile đó; nếu chưa có thì lấy tên profile khi tên có dạng email. Email sửa được trong hộp thoại trước khi chạy và được nhớ cho lần sau.

## Kho tài khoản: email, profile, proxy

Mỗi **email là một tài khoản**, gắn với tối đa **1 profile** tại một thời điểm. Danh sách lưu trong `data/ui/accounts.json` (git bỏ qua).

- **Thêm email**: chọn từ hệ thống email (đọc danh sách hộp thư bằng API key) hoặc dán danh sách. Email trùng tên một profile, một profile trong thùng rác hay một bundle sẽ tự gắn với nó. Email không có hộp thư trong hệ thống email sẽ được báo, vì tự đăng nhập không đọc được thư của nó.
- **Tạo profile**: tạo profile mới tên đúng bằng email. Proxy được tự gán: chọn proxy đã lưu trong AdsPower đang có ít tài khoản nhất, dưới giới hạn.
- **Gắn profile có sẵn** (hoặc "Gắn email…" từ phía profile): gắn rồi **đổi tên profile thành email** (`update-browser`). Hộp thoại hiện tên cũ → tên mới trước khi bạn xác nhận. Proxy mà profile đang dùng được ghi lại cho tài khoản; nếu proxy đó đã vượt giới hạn thì báo, nhưng vẫn gắn.
- **Kiểm đăng nhập sau khi gắn** (ô tích trong hộp thoại Gắn, mặc định bật): gắn xong, công cụ mở profile và kiểm đăng nhập. Profile **đã đăng nhập sẵn thì chỉ ghi "Còn đăng nhập", không đăng nhập lại**; chỉ khi mất đăng nhập mới chạy login (cửa sổ hiện, có thể cần giải captcha). Đã thử bằng một trang giả coi như đã đăng nhập, có bước login cài sẵn để báo lỗi nếu bị gọi: kết quả "Còn đăng nhập" và bước login không bị gọi.
- Mỗi tài khoản đang có profile hiện **trạng thái đăng nhập lần kiểm gần nhất** và nút **Kiểm & đăng nhập**. Tích chọn nhiều email để tạo profile hoặc kiểm đăng nhập cùng lúc. Kho bắt đầu trống, chỉ có email bạn thêm vào; mục "Profile chưa gắn email" được thu gọn ở cuối tab.
- **Giới hạn proxy** (Cài đặt): mỗi proxy dùng cho tối đa N tài khoản. **Tính cả tài khoản đang nằm trong thùng rác**: tài khoản giữ proxy của nó mãi, khôi phục vẫn đúng proxy cũ. Tài khoản có email bắt đầu bằng `test` chỉ dùng proxy thử (`ADS_TEST_PROXY_IDS`); tài khoản thật không bao giờ dùng proxy thử.
- **API key hệ thống email** (Cài đặt): key được thử gọi một lần trước khi lưu vào `.env` (`EMAIL_API_KEY`), và không bao giờ hiện lại trên trang. Key sai bị từ chối, `.env` không bị đổi (đã thử: lỗi 401, hash file giữ nguyên).

### Dữ liệu đi theo email (chủ dự án, 2026-11-15)

- **Gắn email là lúc bắt đầu lưu dữ liệu.** Vừa gắn email cho profile (hoặc tạo profile cho email) là công cụ lưu lần đầu: cookie, UA, proxy và đo fingerprint (mở ẩn khoảng 15 giây; profile đang mở thì lưu chưa kèm fingerprint, **trừ máy bắt buộc bản đã đo**, xem dưới). Profile thật **chưa gắn email thì không lưu được**, nên cũng **không xóa được** (xem mục An toàn): nút Xuất bị khóa, hộp Xóa báo phải gắn email trước. Profile TEST được miễn để thử công cụ.
- **Cookie tự cập nhật** (`retention.js`): sau khi profile đóng, sau mỗi lần kiểm / đăng nhập, và mỗi 30 phút (`UI_COOKIE_SYNC_MIN`). Chỉ phần cookie trong bản đã lưu bị thay khi có khác biệt; **UA, proxy, fingerprint của bản gốc không bị ghi lại**. Câu trả lời rỗng từ AdsPower không bao giờ ghi đè cookie đã lưu.
- **Xóa trình duyệt khác xóa email.** "Xóa trình duyệt" lưu dữ liệu rồi xóa profile; email và dữ liệu vẫn ở trong kho, khôi phục được. **"Xóa email" là bỏ hẳn tài khoản**: phải gõ lại đúng email để xác nhận, rồi công cụ lưu lần cuối, xóa profile (thùng rác AdsPower), chuyển email sang mục **Email đã xóa**. Trong **7 ngày** còn bấm **Hoàn tác** được (email về kho, profile lấy lại bằng Khôi phục). Hết 7 ngày, mọi dữ liệu đã lưu của email bị **xóa hẳn**: bundle, bản sao dữ liệu trình duyệt, file cookie của công cụ làm mới và dòng trong `sessions.txt`. Việc xóa hẳn chạy khi server đang chạy (lúc khởi động và mỗi giờ). Profile trong thùng rác AdsPower không xóa sớm được qua API: nó tự hết hạn sau 30 ngày.
- **Proxy ghi lại email đã xóa.** Proxy từng chạy một email đã xóa được đánh dấu **cần đổi**: hiện ở đầu tab, không tính vào giới hạn, và **không được tự gán cho email mới**. Dấu này mất khi bạn đổi proxy trong AdsPower rồi bấm **Đã đổi proxy**, hoặc khi host:port của proxy đổi. Lịch sử email đã xóa vẫn giữ.

Đã thử 2026-11-15 bằng email và profile TEST (#84, #85), proxy thử #12: tạo profile → lưu lần đầu (1 cookie + fingerprint); kiểm đăng nhập → cookie trong cùng file bản lưu tăng 1 → 14; xóa email → profile bị xóa, proxy #12 báo cần đổi, tạo profile cho email TEST khác bị từ chối vì hết proxy; Hoàn tác → email về trạng thái "Trong thùng rác" kèm bản lưu có dữ liệu trình duyệt; đặt hạn về quá khứ → 2 bundle và 1 bản sao dữ liệu trình duyệt bị xóa, bundle của profile khác còn nguyên. Chưa thử: chờ đủ 7 ngày thật, nhánh cập nhật cookie mỗi 30 phút và nhánh "sau khi profile đóng" (chỉ nhánh sau khi kiểm đăng nhập được chạy), hộp thoại xóa của profile thật chưa gắn email.

### Máy bắt buộc bản đã đo (hiện là macOS)

Điều kiện lấy từ `HOST_TRAITS.rebuildNeedsMeasurement` (`src/platform/host.js`, đọc qua `host-needs.js`). Trên máy đó dashboard không tạo ra bản dữ liệu mà chính máy này từ chối dựng:

- **Xuất** luôn đo: ô "Đo fingerprint" tích sẵn và khóa, server cũng tự đo dù yêu cầu không gửi. Profile đang mở thì dòng đó báo lỗi bằng tiếng Việt và không lưu gì.
- **Lưu lần đầu** của profile đang mở: không ghi bản nào. Đóng bằng nút Đóng của dashboard thì đo và lưu sau đó, xếp sau việc đang chạy (**công cụ mở ẩn profile đó một lần**); đóng trong app AdsPower thì lưu khi trang dashboard thấy lần đóng, hoặc ở lượt làm mới cookie mỗi 30 phút. Lưu lần đầu thất bại thì 6 giờ sau mới tự thử lại (mọi máy), để không mở đi mở lại; khởi động lại server, hoặc một lần gắn email mới trên profile đang mở, bỏ khoảng chờ đó.
- Bản chưa đo **đã có sẵn** không được lượt làm mới cookie tự đo lại. Nó chỉ có bản đo khi bạn bấm "Xuất", hoặc khi một thao tác gắn email / đổi tên / thêm email khớp tên chạy trên profile **đang đóng** (khi đó công cụ mở ẩn để đo như lần lưu đầu).
- **Hiển thị bản chưa đo:** tab "Dữ liệu đã xuất" ghi rõ và khóa nút Nạp; hộp Khôi phục chỉ còn đường thùng rác; lời từ chối `UNMEASURED_BUNDLE` hiện bằng tiếng Việt kèm cách làm.

### Xóa, khôi phục, gia hạn

Đo trên máy này ngày 2026-11-15, bằng profile TEST và proxy thử:

- **Hạn mức profile: mặc định 52, sửa được** (chủ dự án 2026-12-02). AdsPower Local API / CLI `ads` không có lệnh trả hạn mức; tín hiệu duy nhất là lời từ chối khi tạo ("exceeds the limit of N", đo 2026-11-15 với N = 22 trên tài khoản cũ). Dashboard lấy hạn mức theo thứ tự: (1) `UI_PROFILE_LIMIT` trong `.env` nếu đặt, thắng mọi thứ, trên dashboard chỉ xem được; (2) số **mới hơn** giữa số bạn đặt ở **Kho tài khoản → Sửa hạn mức** (số nguyên 1–10000) và số AdsPower báo khi từ chối tạo profile (tự ghi khi việc tạo / khôi phục của dashboard bị từ chối); cả hai lưu trong `data/ui/plan-limit.json`; (3) mặc định **52**. Bình thường hiện "25/52 · 27 chỗ trống" và chặn trước khi hết chỗ. Số profile đang có lớn hơn hạn mức thì số đó chắc chắn sai: hiện "25 profile · hạn mức đang đặt nhỏ hơn số profile đang có: sửa lại số", không tự chặn; AdsPower quyết, việc báo lại lời từ chối và ghi nhớ số trong đó.
- **Nước của proxy** (`UI_NEW_PROFILE_COUNTRY` trong `.env`, ví dụ `VN`): nút tạo profile cần biến này để ghim ngôn ngữ; thiếu hoặc không có trong bảng ngôn ngữ thì báo lỗi, không tạo gì. Một giá trị dùng chung cho mọi proxy.
- **Profile trong thùng rác không chiếm chỗ.** Ở 22/22 (đo 2026-11-15), xóa 1 profile thì tạo được 1 profile mới ngay.
- **Đã đầy hạn mức thì không khôi phục được** ("after restoration the number of profiles exceeds the package limit"; lời này không nêu số nên không học được hạn mức từ nó).
- **Gia hạn có tác dụng.** Khôi phục rồi xóa lại giữ nguyên profile ID, và thời điểm xóa chuyển sang lần xóa mới, nên lại còn 30 ngày (đo 2026-11-15 khi còn xóa thẳng; từ khi đổi luật 1, bước xóa lại đi qua retire).

| Nút | Làm gì |
|---|---|
| **Xóa trình duyệt** | Lưu dữ liệu trước (`retireProfile`): cookie, UA, proxy, **đo fingerprint** (bắt buộc), sao lưu thư mục dữ liệu trình duyệt. Rồi mới xóa profile; profile vào thùng rác 30 ngày và không chiếm chỗ. Dữ liệu đã lưu là **bản gốc**. Profile thật phải gõ lại tên. |
| **Khôi phục** | Còn trong thùng rác: lấy đúng profile cũ ra (fingerprint giống hệt) và chép lại thư mục dữ liệu. **Hết hạn thùng rác**: tạo profile mới từ dữ liệu đã lưu, sau một hộp xác nhận nêu rõ trường fingerprint nào sẽ khác: luôn khác giọng đọc; dữ liệu không có số nhiễu thì khác thêm canvas, ảnh WebGL, audio; `platformVersion` khác khi dữ liệu không có uaData của gốc (đủ 5 khóa API bắt buộc: platform, platform_version, architecture, model, mobile), tức là dữ liệu lưu lúc chưa đo fingerprint. Có thì lúc dựng lại ghi chúng vào profile mới (`ads.writeClientHints`, phiên API đo 2026-11-15, TEST Chrome 157 ẩn: cả uaData bằng gốc), và `platformVersion` phải khớp, lệch là báo đỏ; ghi không được thì nhật ký việc nói rõ và phiếu ghi "đã biết". Trường mà lúc lưu chưa đo (`uaData.wow64` với dữ liệu lưu trước 2026-11-15) được hiện kèm ghi chú và không tính. Có số nhiễu thì canvas, ảnh WebGL, audio phải khớp, kể cả khi chép lại dữ liệu trình duyệt (phiên cookie đo 2026-11-15, một lần, TEST Chrome 156 ẩn); lệch là báo đỏ. Trường mà khớp cũng không chứng minh gì (clientRects; audio khi gốc tắt nhiễu audio) được hiện kèm ghi chú và không tính vào số trường khớp; email tự gắn sang profile mới. Cả hai cách đều **tự đối chiếu** ngay sau đó. |
| **Gia hạn** | Khôi phục, chép lại bản dữ liệu trình duyệt mới nhất đã lưu, rồi **lưu dữ liệu và xóa lại qua retire** (mở ẩn một lần để đo, khoảng 15 giây), để hạn 30 ngày tính lại từ đầu. Retire từ chối thì dừng cả lượt: profile đó nằm lại trong AdsPower và được báo, không xóa cách khác. Chỉ có cho tài khoản đã gắn email (và TEST); profile chưa gắn email trong thùng rác chỉ có nút Khôi phục. Khi có tài khoản còn ≤ 5 ngày, đầu tab hiện nút gia hạn cho tất cả cùng lúc. |
| **Đối chiếu** | So profile đang có với bản gốc. Có ý nghĩa nhất ngay sau khi khôi phục: sau khi dùng, cookie thay đổi là chuyện bình thường. |

### Phiếu đối chiếu

So từng trường giữa bản gốc và bây giờ:

1. **Cài đặt profile**: ID, tên, nhóm, ghi chú, UA, proxy (user/mật khẩu proxy chỉ báo khớp hay khác).
2. **Cookie**, đọc trước khi mở profile: số lượng, thiếu, thừa, khác giá trị (không hiện giá trị), khác cờ. Không so hạn cookie, vì AdsPower luôn trả +365 ngày.
3. **Fingerprint**: 21 trường của bộ đo, đo lại ở cùng chế độ ẩn/hiện như lúc lưu. `uaData` và WebGL được tách thành từng trường con.
4. **Dữ liệu trình duyệt**, xem sau khi đóng lại: origin IndexedDB, localStorage, extension, file mật khẩu đã lưu, bản Chrome đã chạy profile.

Kết luận của phiếu: **Khớp hết**, **Khác phần đã biết** (tạo lại: các trường API không chép được), **Khớp, thiếu bản gốc**, hoặc **Lệch** (có trường khác mà không giải thích được: đừng dùng tài khoản trước khi xem).

Đo trên profile TEST:

| Lần | Thời gian | Kết quả |
|---|---|---|
| Xóa (#71, có localStorage và IndexedDB) | 23 s (có đo fingerprint, cache 2 MB) | |
| Khôi phục từ thùng rác | 28 s (gồm đối chiếu) | **Khớp 54/54**: cả canvas, audio, ảnh WebGL, giọng đọc, `platformVersion`; IndexedDB và localStorage quay về |
| Xóa → Gia hạn → Khôi phục | 22 s + 8 s + 31 s | **Khớp 54/54** |
| Tạo lại từ cùng dữ liệu đã lưu (profile mới #72) | khoảng 30 s | Khớp 48/54. **Khác 6**: Profile ID, ghi chú, `platformVersion` 15.0.0 → 10.0.0, canvas, ảnh WebGL, giọng đọc (audio lần này vẫn khớp). Lần đo này trước khi chép được số nhiễu. |
| Tạo lại từ dữ liệu có số nhiễu và uaData: 3 profile TEST (phiên cookie nghiệm thu 2026-11-15, gọi `fidelityReport` trực tiếp, không qua nút dashboard) | | **3/3 lần: 54 mục tính, khớp 51, lệch 0**; đã biết 3: Profile ID, ghi chú, giọng đọc. Chrome 155 hiện cửa sổ, 156 ẩn, 157 ẩn. Cả ba ghi được uaData: `platformVersion` 15.0.0 = 15.0.0, `wow64` khớp. |
| Kho email: thêm 2 email → tạo profile (#73, proxy thử #12) → gắn #74 kèm đổi tên → xóa #73 → khôi phục | | Gán đúng proxy theo giới hạn 1; email thứ hai báo "Hết proxy". Tên mới đã kiểm lại trong AdsPower. Email vẫn gắn đúng profile qua cả vòng, **khớp 54/54** |

**Chưa thử**: khôi phục một tài khoản đã hết hạn thùng rác ngay trong tab Kho (không giả lập được việc hết 30 ngày; cùng đường code với lần tạo lại #72 ở trên), và mọi thao tác trên email hay profile thật.

## Bản nhân Chrome và tỉ lệ (luật 7)

Nút **Bản nhân Chrome** ở tab Kho mở bảng gồm: các bản đang dùng, đã tải về máy chưa, tỉ lệ, phần trăm mục tiêu, số profile thực tế ở mỗi bản, xác suất của lần tạo tới, và danh sách profile có UA khác bản nhân đã chạy.

- **Chỉ đếm profile gắn với email trong kho** (bỏ tài khoản TEST và profile chưa gắn email), theo góp ý của chủ dự án ngày 2026-11-15. Ghép profile với tài khoản theo liên kết đã gắn, không đoán theo tên.
- **Đọc, kiểm tra, lưu tỉ lệ và chọn bản cho profile mới thuộc `src/browser/adspower/`** (phiên AdsPower API): `getKernelSettings`, `saveKernelSettings`, `chromeKernels`. `createProfile` không được nêu bản thì tự chọn. Mặc định profile mới **chỉ dùng Chrome 155** (chủ dự án, 2026-12-01). Khi nhiều bản có tỉ lệ lớn hơn 0 thì **bốc ngẫu nhiên nhưng bám theo tỉ lệ** (chủ dự án, 2026-11-15): một bản chỉ được bốc khi nó còn thiếu so với phần của nó, nên tổng số không lệch xa tỉ lệ đã đặt. Vì vậy không có "bản tiếp theo" cố định; hộp chỉ hiện xác suất của lần tạo tới (`kernelQuotaStatus().chances`). Dashboard chỉ gọi các hàm đó và đổi lỗi của chúng (`KernelVersionError`) thành câu tiếng Việt ngắn.
- Tỉ lệ là số nguyên từ 0 trở lên, tổng phải lớn hơn 0. Tỉ lệ 0 nghĩa là bản vẫn nằm trong danh sách (khôi phục dữ liệu đã lưu dùng bản đó vẫn được) nhưng không cấp cho profile mới. Bản chưa tải về máy chỉ đặt được tỉ lệ 0. Thêm bản mới thì phải nhập tỉ lệ trước khi lưu.
- **Khôi phục / tạo lại từ dữ liệu đã lưu không theo tỉ lệ**, mà dùng đúng bản của profile gốc (`importBundle` trong `src/browser/session/`). Dashboard không cho chọn bản ở luồng này.
- **Tên profile của tài khoản TEST có tiền tố `TEST` viết hoa** (`profileNameFor` trong `accounts.js`). Lý do: `createProfile` nhận ra profile TEST bằng `startsWith('TEST')` phân biệt hoa thường. Nếu tên là `test-…` viết thường, profile thử sẽ bị đếm như profile thật.

Đã thử 2026-11-15:
- Lưu Chrome 150 (chưa tải) với tỉ lệ 1 bị từ chối, báo "chưa tải về máy", không ghi gì.
- Sửa tỉ lệ thì phần trăm mục tiêu tính lại ngay.
- `get-kernel-list` liệt kê Chrome 152 hai lần; bảng gộp còn một dòng.
- Tạo profile từ kho cho một email TEST: profile #80 tên `TEST-auto-xoa-duoc-k7@…`, UA Chrome 157, proxy thử #12; sổ đếm (`kernel-ledger.jsonl`) không ghi dòng nào (đúng: TEST không bị đếm); profile đã xóa sau khi thử.
- **Chưa thử** tạo profile cho email thật (sẽ được đếm). Lần thử trên chạy với bộ chọn theo khối 10 cũ; bộ chọn ngẫu nhiên mới chưa thử từ dashboard.

## Chạy login: phải có người trực

Theo phiên login (2026-11-15), claude.ai có thể đưa ra captcha hình ảnh mà chỉ người mới giải được. Vì vậy "Chạy login" **luôn mở cửa sổ hiện**. Khi gặp captcha, dòng của profile chuyển sang **Chờ giải captcha**, đầu trang hiện thông báo, và tiêu đề tab đổi thành "⚠ Cần giải captcha". Bạn có 180 giây để giải trong cửa sổ AdsPower của profile đó. Lúc đợi email xác minh, dòng hiện **Chờ email xác minh**.

## An toàn

- **Chỉ nghe 127.0.0.1.** Mỗi lần chạy server tạo một token mới và ghi vào trang. Mọi `/api` đều cần token đó; request có `Host` lạ bị từ chối (chặn trang web khác và DNS rebinding điều khiển AdsPower qua trình duyệt). Trang chạy với CSP chặt, không tải gì từ ngoài.
- **Không có bí mật nào ra trang**: `get-browser-list` trả cả mật khẩu tài khoản, `fakey` và mật khẩu proxy, nhưng server chỉ gửi các trường đã liệt kê sẵn (`publicProfile` trong `monitor.js`). Không có giá trị cookie nào lên trang. URL trong kết quả kiểm chỉ giữ origin và path (bỏ query, vì query có thể chứa token một lần).
- **Profile thật chỉ bị xóa qua retire** (luật 1, chủ dự án chốt 2026-11-15): `retireProfile` lưu dữ liệu, đo fingerprint và chép thư mục dữ liệu trình duyệt, rồi mới xóa. Dashboard không gọi lệnh xóa thẳng lên profile thật ở đâu cả (Xóa trình duyệt, Xóa email, Gia hạn đều đi qua retire). Retire từ chối thì việc dừng và báo, không có đường xóa khác. "Chỉ xóa" chỉ hiện khi mọi profile được chọn là profile thử, và đi qua `deleteTestProfiles` (từ chối mọi tên không bắt đầu bằng `TEST-auto-xoa-duoc`). Profile thật chưa gắn email không lưu được nên không xóa được.
- **Xóa profile thật vẫn phải gõ lại đúng tên**, và tên được kiểm lại với AdsPower ngay trước khi xóa. Profile thử thì không cần gõ tên. Profile đang mở thì không xóa.
- **Không đụng vào trình duyệt đang dùng**: chạy login hay kiểm đăng nhập sẽ bỏ qua profile đang mở. Mỗi việc giữ chỗ các profile của nó, nên việc khác (kể cả nút Mở/Đóng) không dùng được những profile đó tới khi việc đầu xong.
- **Giới hạn tốc độ**: mọi lệnh đi qua một `AdsPower` duy nhất (một hàng đợi): list, nhóm, cookies 1 request/giây, các lệnh khác 5/giây. Server chỉ hỏi AdsPower khi có trang đang mở: `get-opened-browser` mỗi 8 giây, danh sách profile mỗi 60 giây hoặc khi bấm Làm mới. Script chạy song song ở terminal có hàng đợi riêng, nên tổng số request có thể vượt giới hạn.

## Lưu ở đâu

`data/ui/state.json` (đã nằm trong `.gitignore` qua `data/`): kết quả kiểm gần nhất của từng profile theo trang, email dùng để đăng nhập lại, phiếu đối chiếu gần nhất của từng profile, và 100 việc gần nhất kèm log. Bản gốc của mỗi tài khoản là bundle trong `data/bundles/` cùng bản sao lưu trong `data/cache-backups/`; **sao lưu thư mục `data/` ra chỗ khác**, vì mất nó là mất bản gốc. Không chứa cookie, mật khẩu hay link xác minh. Việc đang chạy dở khi tắt server được ghi là **Bị ngắt**.

## File

| File | Việc |
|---|---|
| `server.js` | HTTP + SSE, token, kiểm Host, định tuyến `/api` |
| `monitor.js` | hỏi AdsPower, lọc trường profile công khai |
| `jobs.js` | hàng việc (nhanh: mở/đóng; dài: lần lượt từng việc), giữ chỗ profile, hủy |
| `actions.js` | từng nút làm gì, gồm các chốt khi xóa |
| `login-runner.js` | kiểm và đăng nhập lại một profile |
| `vault.js` | kho tài khoản: email ↔ profile, thùng rác, bundle, giới hạn gói |
| `accounts.js` | danh sách email (`data/ui/accounts.json`), email đã xóa, gán proxy theo giới hạn |
| `retention.js` | lưu lần đầu khi gắn email, tự cập nhật cookie, xóa hẳn dữ liệu của email đã xóa sau 7 ngày |
| `settings.js` | API key email vào `.env`, danh sách hộp thư |
| `kernels.js` | bảng bản nhân Chrome: gọi hàm của `src/browser/adspower/`, đếm profile của kho |
| `fidelity.js` | phiếu đối chiếu bản gốc với profile hiện tại |
| `bundles.js` | tóm tắt `data/bundles/*.json` (không có giá trị cookie) |
| `state.js` | đọc/ghi `data/ui/state.json` |
| `public/` | trang: `index.html`, `app.js`, `style.css` |

## Đã thử (2026-11-15, profile TEST tự tạo, proxy thử)

Mở ẩn → `get-opened-browser` báo đang mở → Đóng (1,4 s). Chạy login 2 profile trên một trang giả có bước "đăng nhập" giả (không gửi email thật): một profile **Đã đăng nhập lại**, một profile **Mất đăng nhập; chưa nhập email** (19 s). Xóa profile không có tiền tố `TEST-auto-xoa-duoc`: nút khóa tới khi gõ đúng tên. Xuất rồi xóa (14 s, bundle + cache 3 MB) → Khôi phục từ thùng rác (7 s, giữ nguyên profile) → Chỉ xóa (6 s). Lịch sử còn lại sau khi khởi động lại server.

Sau khi đổi luật 1 (2026-11-15, profile TEST #98 tự tạo, proxy thử): Xóa qua retire 27 s (1 cookie, dữ liệu trình duyệt 3 MB) → Gia hạn qua retire 31 s: lấy khỏi thùng rác, chép lại bản dữ liệu trình duyệt (bản sao lưu mới có `LOG.old` do Chrome mở lại thư mục cũ, tức là bản chép đã được dùng), lưu, xóa lại; mốc xóa trong thùng rác dời 76 s về sau, còn 30 ngày. Thử với AdsPower giả (không gửi gì tới API thật): "Chỉ xóa" profile thật bị từ chối; profile thật chưa gắn email bị từ chối; retire hỏng thì không có lệnh xóa nào; Gia hạn dừng ở tài khoản hỏng, tài khoản sau không bị lấy ra; Xóa email dừng, email vẫn trong kho. 16/16 đạt. **Chưa thử** Gia hạn và Xóa trên profile thật.

**Chưa thử**: đăng nhập lại thật trên claude.ai qua hộp thư API (cần một profile thật bị mất đăng nhập), Nạp thành profile mới, và Xuất bundle có đo fingerprint.

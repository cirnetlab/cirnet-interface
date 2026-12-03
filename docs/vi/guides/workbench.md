# Sử dụng bàn làm việc CIRNET

[English](../../en/guides/workbench.md) · [Mục lục](../index.md)

## Dự án, tài khoản và bài tập

- Lệnh **New** và **Open Project** trong File mở Local Project Manager bên dưới vùng thiết kế. Dự án có thiết kế sẽ mở editor tương ứng. Với dự án mới đã chọn danh mục chuẩn, dùng **Initialize standard workspace** để tạo sơ đồ và bản lắp ráp. Thu gọn trình quản lý để mở rộng vùng thiết kế.
- Để đổi dự án đang mở, nhập token do helper của dự án đích cấp. Workbench giữ phiên hiện tại nếu bạn hủy hoặc nếu bước chuẩn bị dự án đích thất bại. Khi dự án đích trống và helper có danh mục chuẩn, Workbench khởi tạo dự án đích trước khi chuyển.
- **Save native document** lưu phần văn bản đã sửa theo revision đang mở. Lưu hoặc bỏ chỉnh sửa văn bản cục bộ trước khi đổi view. Tab phản ánh tài liệu đang hiển thị và các chỉnh sửa đồ họa đã xác nhận giữ nguyên thứ tự hoàn tác. Quay về tài liệu nơi thực hiện chỉnh sửa mới nhất để hoàn tác.
- Xuất hoặc khôi phục gói **.cirpkg** để chuyển các tài nguyên native cùng nhau. **Generate CircuitGraph 1.3** tạo bản chiếu từ các revision native đã lưu để trao đổi. Dùng **Remote projects** để quản lý bản ghi trên máy chủ và **Virtual Digital** để chuẩn bị revision mạch đã lưu cho mô phỏng.
- Điều khiển tài khoản mở phía trên bàn làm việc. Đăng nhập, đăng xuất và chuyển dữ liệu khách dùng phiên máy chủ. Bản nháp native trong IndexedDB được tách theo danh tính và dự án cục bộ. Mở đúng tài liệu native để khôi phục bản nháp theo revision đã lưu.
- Thay đổi bài tập của giảng viên và quản trị viên được lưu vào bản nháp. Chọn Publish để sinh viên xem phiên bản đã công bố. Bản dành cho sinh viên ẩn chi tiết tham chiếu bị hạn chế. Chọn lịch sử thực thi để mở bằng chứng được cấp quyền, độc lập với điều khiển Run đang hoạt động.

## Đặt, chọn và điều hướng

| Điều khiển | Cách dùng |
| --- | --- |
| Ribbon Component | Chọn linh kiện hoặc mô hình thiết bị. Với linh kiện linh hoạt được hỗ trợ, chọn chính xác cả hai lỗ. Tab Simulate mở điều khiển thực thi và giữ tài liệu hiện tại trên bàn làm việc. |
| Tab trình biên tập | Dùng bản lắp ráp 3D để đặt linh kiện và nối tiếp điểm. Dùng Schematic để đặt ký hiệu và sửa kết nối logic. |
| Ngăn công cụ | Thu gọn Components hoặc Tools để lộ canvas phía dưới. Dùng nút nổi ở mép để mở lại. Công cụ đã chọn, mức thu phóng và bản nháp vẫn hoạt động. |
| Select | Nhấp mô hình hoặc dây để chọn. Ctrl/Meta+nhấp thêm hoặc bỏ khỏi vùng chọn. Dùng Marquee Select để chọn theo vùng, hoặc danh sách Assembly placement để chọn bằng bàn phím. Kéo mô hình hoặc vùng trống để rê theo XZ trong chế độ Select. |
| Move | Kéo mô hình đang hiển thị quá bốn pixel để xem trước vị trí mới và dây nối. Thả để xác nhận một lần dịch. Mô hình giữ nguyên độ cao và góc xoay. Escape hủy bản xem trước. |
| Xoay và xóa | Chọn Rotate hoặc nhấn R để xoay 90°. Delete hoặc Backspace xóa mục đã chọn. Khi xóa breadboard, linh kiện và chú thích tách khỏi board và giữ nguyên vị trí. Các dây nối vào tiếp điểm trên board bị xóa. Undo khôi phục board, các điểm gắn và dây nối. |
| Gizmo biến đổi | Kéo mô hình tự do đã chọn theo X, Z hoặc XZ, hoặc kéo tay nắm xoay quanh Y. Thả để lưu thay đổi. Nhấn Escape để hủy bản xem trước. |
| Workspace Object Snap | Căn bước dịch 0,5 đơn vị và bước xoay 90° cho mô hình cơ khí hoặc 15° cho mô hình khác. Khi tắt snap, phím mũi tên dịch 0,1 đơn vị và gizmo xoay liên tục. |
| Assembly placement and mounting | Đặt linh kiện hoặc board từ danh mục, chọn linh kiện đã đặt và chọn tiếp điểm để gắn cứng hoặc gắn bằng chân linh hoạt. |
| Khung nhìn | Kéo chuột phải để xoay, kéo chuột giữa để rê và dùng con lăn hoặc điều khiển ở thanh trạng thái để thu phóng. Fit căn khung toàn mạch. Với Zoom To Area, chọn nút bên cạnh rồi kéo một hình chữ nhật. Fit và Area đặt mốc 100% mới trong khoảng 50–1000% và giữ hướng nhìn. Escape hủy công cụ Area. |

Breadboard bắt đầu ở góc xoay thế giới 0°. Các mô hình đã biết khác ban đầu hướng về camera. Bản nháp đã xoay giữ tư thế khi đổi góc nhìn. Ghép bảng dùng hình học tương thích và linh kiện linh hoạt được hỗ trợ chỉ rõ các điểm tiếp xúc. Kết nối điện dựa trên net native, topology chính xác của board, jumper và liên kết vật lý đã lưu. Xem [hướng dẫn đặt linh kiện](https://github.com/cirnetlab/cirnet-remote/blob/13a35145b6d15644c7be10d95a5410bf69e11867/docs/COMPONENT_PLACEMENT.md) và [kiểm chứng lịch sử về góc xoay](https://github.com/cirnetlab/cirnet-remote/blob/745077403f233790bdb6781c36d6502feca01642/docs/verification/2026-10-15-placement-world-policy.md).

Trên canvas, phím mũi tên dịch đối tượng đang chọn và Escape hủy đặt linh kiện, đi dây hoặc xem trước khi dịch. Nhấn Escape để đóng cửa sổ nổi và trả focus. Khi focus ngoài biểu mẫu, dùng Ctrl/Meta+N/O/S/Z cho New, Projects, Save và Undo, và Ctrl/Meta+Shift+Z hoặc Ctrl/Meta+Y cho Redo.

## Đi dây và chỉnh bộ nhớ

1. Chọn màu dây và chế độ Free, Orthogonal hoặc Auto. Dây mới mặc định dùng Free. Dây cũ thiếu metadata hiển thị tường minh vẫn dùng Auto.
2. Nhấp tiếp điểm hoặc cổng logic đầu tiên. Khi nối jumper giữa các tiếp điểm board, nhấp chuột phải để thêm góc rồi nhấp tiếp điểm cuối. Nhấp chuột phải tại cùng điểm snap để bỏ góc tạm cuối. Backspace hoặc Delete cũng bỏ góc cuối. Escape hủy dây, còn Alt bỏ qua snap ở nơi có hỗ trợ.
3. Chọn dây đã hoàn tất để kéo điểm gấp hoặc đoạn do người dùng chỉnh. Nhấp đúp đoạn dây để thêm điểm neo, hoặc chọn điểm gấp rồi nhấn Delete. Mỗi thao tác hoàn tất giữ cố định hai đầu dây và tạo một bước có thể hoàn tác.
4. Dùng Down, Up hoặc Top để đổi thứ tự các jumper chồng lấp. Các làn song song và cầu vượt chỉ biểu diễn hình học. Đầu dây và điểm neo đã lưu chi phối định tuyến và kết nối điện.

Chọn linh kiện MEMORY rồi mở **Hex Editor** để tải hoặc lưu ảnh bộ nhớ, chỉnh byte và chọn Apply. Memory v1 chứa 1–256 từ 8 bit. Linh kiện mới bắt đầu với 32 byte bằng 0.

## Chạy mạch, dùng thiết bị và đọc bản thu

Dùng **Inspector** để chọn đích thực thi và cấu hình bản thu, xung nhịp và vector kiểm thử có kiểu. Run gửi một bản chụp cấu hình bất biến. Sửa dữ liệu số không hợp lệ trước khi chọn Run hoặc Apply. Bản nháp trigger giữ cục bộ vì adapter hiện tại chưa có nguồn trigger được xác nhận. Stop có thể hủy Create đang chờ. Khi kết nối lại, ứng dụng đối soát thao tác ban đầu mà không gửi lại Run.

Khi SDK đi kèm có profile Virtual Digital, mở **Simulate → Virtual Digital**. Chọn dự án Remote thuộc quyền sở hữu và tạo hoặc nhập bản chiếu CircuitGraph 1.3. Xác thực và lưu, rồi chọn revision mạch đã lưu và trạm mô phỏng. Cung cấp tín hiệu cần thu và vector kiểm thử khi cần. Dùng Stop, History và Signal Monitor như bình thường.

### Chỉnh sửa dự án native

Chạy thao tác `Author` của ứng viên Windows với đường dẫn tuyệt đối tới tệp `.cirproj` trong thư mục cục bộ đã có và cổng Workbench của ứng viên. Thao tác này chạy helper đã chọn với danh mục chuẩn đã xác minh. Giữ helper chạy và nhập token vào **Native project**. Helper nghe tại `127.0.0.1:18173` và cấp quyền cho đúng dự án cùng origin đã chọn.

Tạo hoặc mở dự án, rồi đăng ký danh sách JSON gồm các cặp `entry` và `contents`. Entry là mô tả tài liệu của Format Core, gồm liên kết phụ thuộc. Contents là chuỗi JSON chứa nguyên văn tài liệu UTF-8. Trình chỉnh sửa thao tác trên dữ liệu gốc của `.cirlib`, `.cirsch` và `.cir3d`. Lệnh lưu kiểm tra revision của manifest và tài liệu đã đọc.

Chọn schematic và assembly đã đăng ký nếu cần. Sinh CircuitGraph 1.3 từ ngữ cảnh native nhất quán hoặc nhập ngược bản chiếu qua kế hoạch đã kiểm tra. Xuất và xác minh gói bên cạnh manifest. Restore tạo thư mục `.restored` riêng. Để mở bản khôi phục, trỏ một tiến trình mới đến `project.cirproj` trong thư mục đó.

- **Power Supply** chỉnh điện áp, giới hạn dòng và trạng thái bật của nguồn đã chọn thông qua tài liệu. Điện áp và dòng hiển thị là giá trị yêu cầu. Công suất vẫn chưa xác định.
- **Function Generator** hiện giá trị yêu cầu và số kênh khả dụng theo profile. Apply trực tiếp cần Run của tab hiện tại đã được xác nhận, phiên thực thi đang chạy có lease thuộc tab và kênh được cấp có hỗ trợ. ACCEPTED ghi nhận lệnh đã được nhận. APPLIED cần xác nhận rõ từ trình điều khiển. Nếu mất phản hồi, ứng dụng giữ định danh thao tác cũ và chặn Apply tiếp theo cho đến khi đối soát hoặc giải phóng ngữ cảnh.
- **Signal Monitor** đọc bằng chứng số NCAP v1 đã cấp quyền, giữ thứ tự, dấu thời gian và các giá trị `0`, `1`, `X`. **Scope** giữ chức năng thu tương tự ở trạng thái tắt trong profile ảo mặc định. Trình xem tương tự có thể hiển thị bằng chứng NCAP v2 đã giải mã được cung cấp, cùng thông tin hiệu chuẩn và đồng hồ.

Chọn mô hình Scope hoặc Generator trong ribbon Component rồi đặt vào bản lắp ráp native. Vị trí và góc xoay của mô hình được lưu cùng bản lắp ráp. Công cụ thiết bị mở cửa sổ điều khiển. Xem [mô hình thiết bị](instrument-models.md) và [ranh giới đồ thị và dịch vụ](../architecture/workbench.md).

Xem kiểm chứng lịch sử về [điều hướng](https://github.com/cirnetlab/cirnet-remote/blob/745077403f233790bdb6781c36d6502feca01642/docs/verification/2026-10-14-workbench-ux.md) · [đi dây gọn](https://github.com/cirnetlab/cirnet-remote/blob/745077403f233790bdb6781c36d6502feca01642/docs/verification/2026-10-15-compact-wire-routing.md) · [thiết kế xếp lớp trước đây](https://github.com/cirnetlab/cirnet-remote/blob/745077403f233790bdb6781c36d6502feca01642/docs/verification/2026-10-15-wire-visual-stacking.md).

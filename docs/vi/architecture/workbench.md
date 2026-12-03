# Kiến trúc Interface

[English](../../en/architecture/workbench.md) · [Mục lục](../index.md)

Một bàn làm việc Vue 3 phối hợp tài liệu native hiện tại, trạng thái Pinia và view 3D hoặc sơ đồ. Giao dịch native quản lý chỉnh sửa lưu bền. Cảnh biểu diễn thiết kế và có trạng thái tương tác, dựng hình tạm thời. Điểm gấp dây, giao cắt hiển thị, panel phủ và vị trí camera không thể tạo hoặc đổi kết nối điện.

| Bên sở hữu | Ranh giới |
| --- | --- |
| Interface | Bàn làm việc trên trình duyệt, yêu cầu chỉnh sửa native và lịch sử view, biểu diễn breadboard bằng Three.js, panel thiết bị đo và client Lab có kiểu dữ liệu. |
| Contracts | Schema và dữ liệu danh mục chuẩn, cùng gói SDK trình duyệt sử dụng. |
| Remote và dịch vụ trạm | Remote phân quyền thao tác Lab và sở hữu API thực thi cùng lease. Hardware áp dụng bảo vệ cục bộ và sở hữu truy cập FPGA nội bộ. Trình duyệt hiển thị quyết định của dịch vụ. |

## Trách nhiệm trong mã nguồn

Interface gom các tính năng liên quan trong từng lớp có ranh giới phụ thuộc riêng.

| Mã nguồn | Trách nhiệm |
| --- | --- |
| [`src/components/workbench/`](../../../src/components/workbench) và [`src/components/windows/`](../../../src/components/windows) | Khung bàn làm việc Vue, vùng quan sát, ribbon và phần hiển thị cửa sổ. Cửa sổ thiết bị hiển thị điều khiển và kết quả quan sát. |
| [`src/composables/`](../../../src/composables) và [`src/editor/`](../../../src/editor) | Kết nối giao diện và xử lý thao tác đặt, chọn, chỉnh sửa linh kiện và đi dây. |
| [`src/domain/document/`](../../../src/domain/document) và [`src/domain/capture/`](../../../src/domain/capture) | Lệnh đồ thị thuần, lịch sử, phiên bản và định dạng tài liệu, cùng phần giải mã và kiểm tra bản thu. |
| [`src/electrical/`](../../../src/electrical), [`src/geometry/`](../../../src/geometry) và [`src/wires/`](../../../src/wires) | Tô pô và kết nối điện, tư thế và ràng buộc cơ khí, cùng đường đi và hình thức dây. |
| [`src/three/`](../../../src/three) | Biểu diễn cảnh, dựng hình, chọn đối tượng và quản lý vòng đời tài nguyên. [`three/package/`](../../../src/three/package) tạo vỏ linh kiện bằng mã. [`three/instruments/`](../../../src/three/instruments) quản lý mô hình tạo bằng mã của bộ cấp nguồn, oscilloscope và generator cùng hình vẽ và khung thiết bị dùng chung. |
| [`src/application/`](../../../src/application) | Luồng nghiệp vụ dự án, bài tập, thực thi và thiết bị. Các cổng ứng dụng khai báo dịch vụ mà những luồng này cần. |
| [`src/stores/`](../../../src/stores) | Lớp Pinia và trạng thái trình duyệt của tài liệu, bàn làm việc, UI, phiên, dự án, bài tập, trạm, thực thi và thiết bị. |
| [`src/services/`](../../../src/services) | Adapter trình duyệt cho REST và WebSocket của Remote, phạm vi phiên, tệp, khôi phục, bản thu và nạp mô hình. |
| [`src/contracts/`](../../../src/contracts), [`src/data/`](../../../src/data) và [`src/types/`](../../../src/types) | Kiểm tra dữ liệu trình duyệt, biểu diễn từ SDK Contracts, danh mục trình biên tập, dữ liệu hiển thị cục bộ và kiểu dữ liệu. Contracts công bố schema dùng chung và danh mục chuẩn. |

Bộ kiểm tra phụ thuộc AST thực thi ranh giới của domain và application thuần, ranh giới truyền tải của bộ dựng hình, danh sách điểm truy cập công khai được duyệt của SDK và quy tắc cấm vòng lặp import lúc chạy giữa các store. [Bộ kiểm tra phụ thuộc](../../../scripts/verification/check-boundaries.mjs)

Trong layer giao diện, thanh công cụ, bảng linh kiện, điều khiển thực thi và điều khiển dây của bàn làm việc có nhóm riêng. Cửa sổ chỉnh sửa, thiết bị và Lab được nhóm theo trách nhiệm UI. Cơ chế cửa sổ nổi dùng chung nằm trong `components/windows/`.

Chọn đối tượng và tương tác đặt linh kiện nằm trong `editor/selection/` và `editor/interaction/`. Kết nối điện và lắp linh kiện tách nhóm, còn hình học cơ khí phân biệt breadboard và thao tác đặt. Three.js nhóm scene, camera, breadboard, lựa chọn, nhãn, package, thiết bị và dây dưới ranh giới bộ dựng hình. Pinia nhóm trạng thái tài liệu, Lab và bàn làm việc. REST và WebSocket giữ các điểm vào hiện có bên trong thư mục dịch vụ tương ứng.

## Ranh giới đồ thị và hợp đồng

- Tài nguyên kỹ thuật native là nguồn chuẩn khi chỉnh sửa. Projection Adapter tạo CircuitGraph 1.3 để trao đổi và trình duyệt tiếp nhận phiên bản này. Kiểm thử ranh giới hợp đồng kiểm tra việc từ chối Graph 1.0–1.2.
- Với tài nguyên sơ đồ native 1.1, helper cục bộ lưu ảnh byte nội tuyến qua Project Manager và Format Core. Trình sửa byte dùng chung bộ kiểm tra MemoryImage với Hex Editor hiện có. Ảnh ghim bằng asset và dữ liệu có độ rộng từ khác giữ nguyên dữ liệu đã ghi. Worker Simulator hiện chưa có dịch vụ thực thi ảnh bộ nhớ.
- DTO sinh tự động và bộ kiểm tra lúc chạy từ `@cirnet/contracts` định nghĩa ranh giới REST và WebSocket. Gói npm Contracts và tài nguyên kiểm thử lấy từ khóa gói đã xem xét. DEV allocator chỉ dùng trong công cụ build và kiểm thử.
- Biến đổi ribbon và drawer cập nhật bố cục DOM mà không vẽ thêm canvas khi cảnh không đổi. Thay đổi thực sự của cảnh hoặc camera vẫn được vẽ. Kiểm tra trình duyệt độc lập dùng cảnh thật và giữ nguyên chuẩn đối chiếu pixel.

## Dịch vụ ứng dụng và lưu trữ

Remote cung cấp xác thực, dự án riêng, xuất bản bài tập, hàng đợi thực thi và lịch sử. API cấp cookie phiên HttpOnly. Interface giữ trạng thái CSRF trong bộ nhớ và tách bản khôi phục theo danh tính. Chuyển dữ liệu khách cần thao tác rõ ràng. Xung đột phiên bản giữ bản chỉnh sửa cục bộ, còn Import và Export là hai thao tác riêng. IndexedDB lưu bản nháp khôi phục. Xuất bản bài tập tách khỏi chỉnh sửa bản nháp. Quan sát và lịch sử có thể báo cáo thao tác mà không chạy lại.

Profile ảo trả payload bản thu số được hỗ trợ dưới dạng NCAP. Tính năng vật lý và tương tự phụ thuộc profile đã chọn và trình điều khiển đã triển khai. Profile ảo mặc định chưa có thao tác phần cứng Scope và Generator. Remote và Hardware quyết định thí nghiệm có thể chạy an toàn hay không. Xem [kiến trúc Lab-First](https://github.com/cirnetlab/cirnet-rules/blob/master/docs/tai-lieu-kien-tuc-he-thong/cirnet-architecture-lab-first-vi.md).

Trang xem trước thiết bị đo độc lập và thao tác chỉnh sửa cục bộ kiểm tra hành vi trình duyệt. Kiểm thử trình duyệt E2E cho gói sản phẩm dùng Remote đã cài, gói Interface tương ứng và luồng Hardware và Simulator thật. [Kiểm chứng](../contributing/verification.md)


## Quyền quản lý tài liệu và cảnh

Workbench giữ khung chính hoạt động và giới hạn các editor theo danh tính xác thực cùng dự án native đã mở. Panel giữ trạng thái giữa các tab, giữ lịch sử dự án và chặn đổi view khi có chỉnh sửa văn bản chưa lưu. Xác thực, dự án Remote, bàn làm việc, trạm, thực thi, thiết bị và UI có vòng đời riêng. Store thực thi và thiết bị phối hợp qua bộ điều khiển ứng dụng.

Khung Workbench điều phối chọn dự án, revision tài liệu và gọi Lab API. Bộ dựng hình nhận biểu diễn tạm thời của tài liệu native. Helper native tại `127.0.0.1:18173` sở hữu thao tác lưu và giữ các kiểm tra token, origin, revision hiện có. Projection Adapter sở hữu bản chiếu CircuitGraph 1.3 để trao đổi.

Tài nguyên cảnh nằm ngoài Pinia. Bộ dựng hình gộp thay đổi đồ thị, camera và thao tác vào khung hình. Cảnh ẩn, kích thước bằng không hoặc mất ngữ cảnh sẽ tạm dừng. Đổi kích thước và khôi phục ngữ cảnh sẽ vẽ lại. Khi tháo cảnh, ứng dụng giải phóng bộ quan sát, điều khiển, khung hình và tài nguyên GPU. Bộ cung cấp tài nguyên kiểm tra phiên bản của mô hình xem trước và dùng mô hình tạo bằng mã khi nhập thất bại. [Hướng dẫn mô hình thiết bị](../guides/instrument-models.md)

Mã nguồn hiện tại bỏ qua cấu hình camera định sẵn nếu góc nhìn tương đương. Khi lần vẽ trước mất ít nhất bằng thời lượng chuyển cảnh, bộ dựng hình áp dụng trực tiếp tư thế cuối. Hai quy tắc giảm lượt vẽ dư thừa và giữ lệnh đồ thị cùng kết nối điện độc lập với trạng thái hiển thị. [Bộ quản lý cảnh](../../../src/three/scene/SceneManager.ts)

Xem [hướng dẫn bàn làm việc](../guides/workbench.md) về cách chỉnh sửa và [kiểm chứng](../contributing/verification.md) về hai phạm vi kiểm thử trình duyệt.

## Kiểm kê để tách engine

Các kho dưới đây là đích sở hữu trong tương lai. Workbench hiện dùng
triển khai cục bộ. Bảng ghi giao diện nội bộ cần xem xét khi tách engine.
API của các gói sẽ được quyết định sau.

| Mã nguồn và giao diện hiện tại | Đích và phụ thuộc còn lại |
| --- | --- |
| `src/three/{scene,camera,selection}/` và `StudioEnvironment.ts`. `createSceneManager` nhận `SceneRenderer`, canvas, lập lịch khung hình và callback. Đầu ra có thao tác đổi kích thước, tạm dừng, chiếu, chọn và giải phóng. `SceneContent`, `PickResult`, `EndpointPick`, `WireEditPick` và `NavigationSnapshot` là dữ liệu tạm. | `cirnet-graphics-3d`. Bộ dựng hình phụ thuộc Three.js, OrbitControls và canvas/WebGL. Mã khung hình và cảnh độc lập với Vue, Pinia và lớp truyền tải. Cấu hình cảnh, tra danh mục, tư thế và đường dây vẫn dùng module Interface. Workbench dùng các lệnh và trạng thái có nội dung của `WorkbenchViewport` mà không cần đối tượng Three.js. |
| `src/three/{breadboard,labels,package,instruments,wires}/`, `ComponentModel.ts` và `PackageThumbnails.ts`. Mô hình sinh bằng mã, texture, lưới chân và dây, hình học dùng để chọn, thumbnail và giải phóng tài nguyên. | `cirnet-graphics-3d` sở hữu hình học hiển thị. `src/data/{partCatalog,editorCatalog,leadProperties,labelProperties,instrumentVisuals}.ts` vẫn do host cung cấp đến khi tách đầu vào danh mục, chữ và thiết bị đo. Giữ thumbnail, trang xem trước và công cụ xuất thiết bị đo. |
| `src/geometry/{breadboard,placement}/`, `src/electrical/mounting/`, `src/wires/{routing,editing,presentation}/` và `src/editor/{interaction,selection}/`. Ví dụ `BreadboardGeometrySpec`, `WireRouteContext`, `solveWireRoute`, `PointerGestureSession` và `EditorSelection`. | Đầu vào dùng chung cho đặt và tương tác 3D. Graphics sở hữu phép biến đổi vùng nhìn, bản xem trước đường dây và hình học dùng để chọn. Tạm giữ logic lắp, vị trí đã chiếm, khoảng hở, tính khả thi của đường dây và ngữ nghĩa dữ liệu lưu ở lớp kỹ thuật hoặc ứng dụng. Kiểm thử còn dùng `FlexiblePlacementController` và bản xem trước chọn, lắp tổng quát. Bảng cơ khí chính xác và DTO lắp, đi dây đến từ Contracts. |
| `src/components/workbench/schematicLayout.ts` và vùng nhìn SVG trong `NativeSchematicEditor.vue`. `fitSchematicCoordinates` trừ tọa độ native chính xác trước khi đổi sang pixel. Editor dùng phép biến đổi tọa độ và xử lý con trỏ của SVG. | `cirnet-graphics-2d` sở hữu viewport, dựng hình nguyên thủy và hit testing dùng chung. Tách phép chiếu tổng quát khỏi căn vừa trang theo đặc thù sơ đồ. Primitive và tương tác SVG còn trong editor Vue. Gói 2D phải dùng được độc lập với Three.js và kiến thức về tài liệu sơ đồ. |
| `NativeSchematicEditor.vue`, `nativeDesign.ts` và `src/electrical/connectivity/`. Editor chiếu ký hiệu, cổng, kết nối và chú thích lên trang, rồi phát yêu cầu `DesignEdit` có kiểu. | `cirnet-schematic` sở hữu ngữ nghĩa ký hiệu, cổng, kết nối, bố cục và chỉnh sửa. Phần hiển thị có thể dùng `cirnet-graphics-2d`. Ngữ nghĩa sơ đồ vẫn dùng được khi thiếu bộ dựng hình. DTO và xác thực dữ liệu native giữ nguyên chủ sở hữu. Tô pô tiếp điểm breadboard là đầu vào Contracts dùng chung cho 3D và bản lắp ráp. |
| `NativeProjectPanel.vue`, `NativeAssemblyEditor.vue`, `NativeSchematicEditor.vue`, `nativeJumperRoutes.ts` và `nativeAssemblyClipboard.ts`. | Interface quản lý trạng thái chọn, chế độ và số liệu camera qua Vue/Pinia, focus và hộp thoại. Giữ xác thực helper, revision, giao dịch native, Undo/Redo, bản nháp, phép chiếu và thao tác Lab trong host. Các editor hiện còn trộn kết nối giao diện với lệnh dựng hình. Undo/Redo giữ thứ tự ở cấp dự án và được dùng từ tài liệu khởi tạo thao tác. |

Giữ [kiểm thử dựng hình](../../../tests/rendering), [hình học và
lắp](../../../tests/geometry), [tương tác](../../../tests/editor),
[dây](../../../tests/wires), [thiết bị đo](../../../tests/instruments) và
[kiểm thử trình duyệt native](../../../e2e/workbench/native-recovery.spec.ts).
Giữ [probe dựng hình trong trình duyệt](../../../e2e/rendering),
[benchmark bảng linh kiện](../../../scripts/benchmarks/benchmark-component-palette.mjs)
và [baseline mã nguồn đã đóng băng](../../../tests/fixtures/historical).
Giữ biểu mẫu thuộc tính linh kiện đã được kiểm thử độc lập để bảo toàn đầu
vào SI chính xác và hành vi tham số danh mục khi tách giao diện chỉnh sửa.
Bảo toàn [manifest biểu tượng](../../../src/assets/icons/manifest.json),
[nguồn gốc tài nguyên thiết bị](../guides/instrument-models.md), nguồn gốc tài
nguyên Contracts, thông báo giấy phép npm và các giấy phép hiện có.
[Hồ sơ giấy phép](../../../LICENSING.md) quy định việc phân phối lại về sau.

Mỗi engine tương lai là gói tùy chọn có phiên bản riêng. Bản build host chọn
chỉ các khả năng cần có và có thể nạp engine đã chọn khi người dùng mở lần
đầu. Host kiểm tra engine tương thích đã cài, trình duyệt có thể khởi tạo
ngữ cảnh dựng hình và tài liệu cùng tài nguyên yêu cầu được hỗ trợ. Khi thiếu
khả năng, host giải thích vì sao view chưa dùng được và giữ thao tác dự án
cùng các view khác. Phạm vi phiên bản, hình thức export, sở hữu Three.js dùng
chung và quyền phân phối lại tài nguyên cần được thống nhất trước khi tách.

## Workbench giao diện sáng

`src/workbench-light.css` sở hữu token cho khung sáng. Navy `#102c50` tạo
khung ứng dụng, cyan `#5ce6fb` nhận diện CIRNET và xanh `#184f9d` đánh dấu
điều khiển tương tác. Panel trung tính và nền 3D xanh xám giúp tập trung vào
mạch. Segoe UI cục bộ hỗ trợ tiếng Việt. Số đo và ô nhập dùng chữ số đều chiều
rộng khi hữu ích. Lệnh chung và lệnh kỹ thuật dùng nét SVG chung trong
`WorkbenchIcon`. Hình thư viện và thiết bị giữ manifest và nguồn gốc hiện có.

Title Bar có lối tắt File, thông báo, Focus Mode và chế độ toàn màn hình nếu
trình duyệt hỗ trợ. Ribbon nhóm các lệnh trong File, View, Component, Simulate,
Library, Window và Help. Activity Bar mở điều hướng dự án, chỉnh sửa mạch,
thư viện, kết quả và điều khiển Lab.

Project Explorer hiển thị linh kiện trong đồ thị, các chế độ xem và bản nháp
trong phiên. PropertyManager sửa đối tượng đang chọn qua lệnh đồ thị hiện có.
Mỗi panel nhớ trạng thái ghim và chiều rộng trong phiên. Panel được ghim chiếm
một phần bố cục. Panel bỏ ghim phủ lên vùng làm việc và đóng khi nhấp bên
ngoài hoặc nhấn Escape. Kéo mép trong, dùng phím mũi tên hoặc nhấp đúp để
đặt lại chiều rộng. Focus Mode ẩn các panel, Activity Bar và Ribbon, rồi
khôi phục cách hiển thị trước đó.

Các tab trình biên tập dùng chung đồ thị và đối tượng đang chọn. 3D Simulation
giữ canvas, camera và cảnh khi chuyển sang Schematic. Bộ dựng hình tạm dừng
vẽ cho đến khi quay lại 3D Simulation. Schematic hiển thị các liên kết đã khai
báo trong đồ thị, hỗ trợ chọn đối tượng, thu phóng và cuộn độc lập. Chỉnh sửa
sơ đồ và khai triển kết nối chân vật lý hoặc breadboard nằm ngoài chế độ này.
Ctrl+Q tìm lệnh File, chỉnh sửa, Ribbon và bố cục.

Hộp thoại, cửa sổ nổi và popup của Workbench dùng chung token và kiểu giao diện
sáng. Account và tìm lệnh mở dưới dạng hộp thoại modal của trình duyệt.
Workbench ưu tiên đặt cửa sổ mới vào vùng còn trống và giữ vị trí khi kích hoạt
lại. Dùng **Open windows** trên thanh trạng thái để đưa cửa sổ bị che lên trước.
Có thể kéo thanh tiêu đề, dùng phím mũi tên để di chuyển hoặc nhấn Escape để
đóng. Mặt thiết bị đo và bảng màu dây giữ màu dành cho phép đo và mạch điện.
[Kiểu giao diện dùng chung](../../../src/workspace-overlays.css)

### Biểu tượng Workbench

Dùng bộ biểu tượng chung [WorkbenchIcon](../../../src/components/workbench/chrome/WorkbenchIcon.vue)
cho các lệnh. Biểu tượng nét dùng viewBox 24 × 24, nét đầu tròn rộng 1,6 đơn vị
và `currentColor`. Search và Project Explorer thể hiện phong cách điều hướng.
Wire, Probe và Scope áp dụng cùng phong cách cho lệnh kỹ thuật. Đặt nhãn cho
nút hoặc điều khiển và giữ SVG ở vai trò trang trí. Dùng hình minh họa hiện có
để xem trước linh kiện và thiết bị, với nguồn gốc ghi trong [manifest tài sản](../../../src/assets/icons/manifest.json).

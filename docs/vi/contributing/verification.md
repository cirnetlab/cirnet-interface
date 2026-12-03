# Kiểm chứng CIRNET Interface

[English](../../en/contributing/verification.md) · [Tài liệu](../index.md)

## GitHub Actions

**Interface Windows x64 verification** chạy khi push lên `master`. Workflow tạo đầu vào từ các commit chính xác của Contracts và Remote được ghim trong cấu hình.

Luồng push chọn mã nguồn sản phẩm Contracts của Foundation
`1.0.0-candidate.2` đã qua kiểm chứng. Workflow đóng gói công cụ cấp phát
artifact cùng SDK được sinh và xác minh tài liệu OpenAPI do Remote xuất.

Cung cấp `CIRNET_DEPENDENCIES_READ_TOKEN` qua [Actions secrets cấp Organization](https://github.com/organizations/cirnetlab/settings/secrets/actions) hoặc secret cấp repository khi cần. Dùng fine-grained token có resource owner là `cirnetlab` và quyền `Contents: read` trên cả `cirnet-contracts` lẫn `cirnet-remote`. Cả hai bước checkout dùng secret này. Secret cùng tên cấp repository được ưu tiên hơn secret cấp Organization.

Khi chạy thủ công, chọn mã lượt chạy **Windows x64 native candidate** của Remote và `manifestSha256` đã duyệt. Cung cấp `CIRNET_READ_TOKEN` có quyền `Actions: read` trên Remote qua cơ chế secret tương tự. Giữ nguyên hai tên secret; có thể dùng chung token chỉ đọc khi token có đủ quyền cần thiết. Cả hai chế độ đều build và chạy bộ kiểm thử thành phần cùng kiểm thử nền tảng Chromium.

## Nghiệm thu Interface Phase 02 — 2026-11-30

Phần Interface thuộc Phase 02 — Core System Integration được nghiệm thu
ngày 2026-11-30 tại commit nguồn `3ca77dbf3b98b925089b036342380a00667509c9`.

| Kiểm chứng | Kết quả |
| --- | --- |
| [Kiểm chứng push với baseline đóng băng](https://github.com/cirnetlab/cirnet-interface/actions/runs/46407218213) | PASS |
| [Kiểm chứng ứng viên đã duyệt, lần 2](https://github.com/cirnetlab/cirnet-interface/actions/runs/46420485946/attempts/2) | PASS — xác minh artifact, bootstrap SDK, kiểm thử thành phần, build và 38 bài kiểm thử nền tảng Chromium |
| Ứng viên cài đặt cục bộ | PASS — di chuyển ký hiệu schematic, nối dây cùng net, undo/redo, di chuyển assembly tự do, lưu/mở lại, khôi phục package, Run, Stop, bản thu và kết nối lại |

Lượt chạy đã duyệt sử dụng [ứng viên Remote 46407277135, lần 2](https://github.com/cirnetlab/cirnet-remote/actions/runs/46407277135/attempts/2)
với SHA-256 manifest
`c604ead680514efaa961c8d7763f164aab683338c3b572b14f8a17ca388d4e22`,
Remote `a09ce1bb295793f2f061545d0e67688adfd88635` và Contracts bổ sung
`12b3c29d484730cfd75a1862e997588df424d90f`. Lượt chạy thủ công đầu tiên
thất bại trước khi build do thiếu secret đọc artifact. Kiểm thử nền tảng
trên GitHub khác với nghiệm thu E2E bản cài đặt sử dụng các tiến trình thật.

Chỉnh sửa đồ họa native bao gồm các thao tác đã triển khai trong panel dự
án native Virtual Digital. Workbench chính, tài liệu lịch sử và phục hồi,
placement gắn kết, assignment và chỉnh sửa memory vẫn là các đường tương
thích được hỗ trợ. Không loại bỏ khi chưa có giải pháp thay thế đã kiểm
chứng hoặc ranh giới giữ lại rõ ràng.

[Hồ sơ nghiệm thu hệ thống tại Remote](https://github.com/cirnetlab/cirnet-remote/blob/ddd3cd2a2e93a7abc2dc15852a33a077a53248de/docs/vi/operations/native-candidate.md)
ghi nhận bộ nguồn và định danh artifact đã nghiệm thu. Commit tài liệu không
thay thế commit nguồn đã nghiệm thu. Triển khai sản xuất và thực thi vật lý
nằm ngoài phạm vi nghiệm thu này.

## Kiểm tra cục bộ

Chuẩn bị [đúng đầu vào bản dựng](../guides/getting-started.md) trong bản sao mới. Áp dụng ngữ cảnh và phiên sở hữu từ JSON bootstrap trước khi kiểm tra. Giữ cache npm, thông tin trình duyệt, gói kiểm thử và nhật ký thô trong phiên đó.

```powershell
npm run check:boundaries
npm test -- --all-script-tests
npx tsc --noEmit -p tsconfig.e2e.json
npm run build
npm run test:e2e:install
npm run test:e2e:platform -- --forbid-only
```

Trình chạy tìm đệ quy các tệp `*.test.ts` trong [tests](../../../tests) và giữ đường dẫn tính năng khi sinh bundle kiểm thử. [Helper dùng chung](../../../tests/helpers) và [fixture lịch sử](../../../tests/fixtures/historical) giữ đường dẫn ổn định. Chọn test bằng đường dẫn tương đối với bộ test, đường dẫn tương đối với repo hoặc tên file duy nhất. Bộ chọn mơ hồ hoặc không tồn tại báo lỗi trước khi chạy.

```powershell
npm test -- tests/instruments/oscilloscope.test.ts
node scripts/test.mjs scripts/verification/test-runner.test.mjs
```

`--all-script-tests` chạy toàn bộ tệp `*.test.mjs` tìm được theo cách đệ quy. [Scripts](../../../scripts) tách build và đóng gói, bootstrap Contracts, kiểm chứng, chạy trình duyệt, benchmark, xuất tài nguyên và tiện ích. Các launcher ở thư mục gốc giữ các lệnh tích hợp hiện có. [Spec và harness trình duyệt](../../../e2e) nhóm theo xác thực, dự án, bàn làm việc, dựng hình và Lab. Playwright tìm các spec trong thư mục con từ cấu hình hiện có.

Đặt `CIRNET_E2E_BROWSER_CACHE` thành thư mục tuyệt đối bên ngoài để chọn bản Chromium đã ghim. Bộ kiểm thử nền tảng kiểm tra dựng hình độ sâu và lưu quan sát đang chờ. Kiểm chứng khởi động dự án, New/Open, view 3D và sơ đồ, cùng thao tác đổi tab bằng các kịch bản Workbench native riêng.

Dùng API Remote kiểm thử đã chuẩn bị và các đầu vào thông thường của trình
chạy. Khởi động helper native với danh mục chuẩn đã xác minh và đường dẫn dự
án mới dùng riêng cho kiểm thử. Cung cấp `CIRNET_E2E_NATIVE_PROJECT_TOKEN` và
`CIRNET_E2E_STANDARD_CATALOG=selected` cho trình chạy Chromium.

```powershell
npm run test:e2e -- --forbid-only e2e/workbench/native-recovery.spec.ts
```

Dùng `e2e/rendering/graphics-recovery.spec.ts` để kiểm tra mất và khôi phục
ngữ cảnh thật, cùng `e2e/workbench/light-theme.spec.ts` để thử dock co giãn
và Focus Mode. Với kịch bản xác thực, chọn thêm fixture CircuitGraph 1.3 đã
xác minh qua `CIRNET_E2E_NATIVE_PROJECTION_FILE` và một trạm Virtual Digital.

Benchmark bảng linh kiện xác minh rồi đọc các fixture mã nguồn đã lưu trong repo theo [manifest đối chứng](../../../tests/fixtures/historical/40a4cad80be76a5b08943fab51ee2218cb7d7012/manifest.json). Revision Git gốc dùng để ghi nhận xuất xứ.

## Kiểm thử trình duyệt với bản native đã cài đặt

Với sản phẩm đã cài đặt, dùng cùng cache trình duyệt. Đặt `CIRNET_E2E_API_TARGET` thành `http://127.0.0.1:14173`, `CIRNET_E2E_STATIC_FINGERPRINT` thành mã băm nguồn của gói tĩnh đã chọn và `CIRNET_E2E_ADMIN_PASSWORD` thành thông tin xác thực quản trị dùng để kiểm thử.

```powershell
node scripts/e2e.mjs test-packaged --forbid-only --grep 'real login|administrator creates|actual authoring UI'
```

Trình chạy kiểm tra metadata được phục vụ trước khi chạy. Bộ kiểm thử trình duyệt đầy đủ còn cần cơ chế khởi động lại và dữ liệu kiểm thử do Remote quản lý. Xem [hướng dẫn triển khai](../operations/deployment.md).

## Lưu trữ phát triển cục bộ

Khi đặt `CIRNET_LOCAL_STORAGE_ROOT`, dùng bộ cấp phát Contracts DEV đã xác minh có hỗ trợ cấu hình này. Chọn mô-đun nguồn đã review qua `CIRNET_ARTIFACT_PATHS_MODULE` nếu gói DEV đã cài cũ hơn. Bundle test, fixture runtime và build production trực tiếp dùng phiên ngoài repo. Giữ `CIRNET_ARTIFACTS_SESSION` cho các lần chạy liên quan. Gói candidate giữ dist trong snapshot nguồn bên ngoài. Đầu vào phụ thuộc vẫn ở node_modules và .artifacts.

Cấp phát một phiên đã duyệt trong shell gọi lệnh trước khi chạy `npm run build` và `npm run preview`. Giữ `CIRNET_ARTIFACTS_SESSION` và chọn mô-đun Contracts DEV đã review qua `CIRNET_ARTIFACT_PATHS_MODULE`. Preview yêu cầu `dist/index.html` đã có trong phiên. Thiếu phiên hoặc build chưa hoàn tất sẽ báo lỗi mà không cấp phát.

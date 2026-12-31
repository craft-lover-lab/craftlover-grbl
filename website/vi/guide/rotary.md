# Rotary và công cụ đặc biệt

## Rotary (cốc, chai, bình giữ nhiệt)

Bộ rotary được cắm thay cho động cơ trục Y. App quấn hình quanh vật bằng cách nhân tỉ lệ các chuyển động Y. Cài đặt ở **Laser → Cài đặt máy… → Rotary (trục xoay)**:

1. Tích **Bật rotary** và chọn loại: **Con lăn** (vật nằm trên con lăn) hoặc **Mâm cặp** (kẹp một đầu vật).
2. Nhập **đường kính con lăn** (loại con lăn) hoặc **đường kính vật** (loại mâm cặp).
3. **Quãng Y cho một vòng**: GRBL phải chạy trục Y bao nhiêu mm để con lăn hoặc mâm cặp quay đúng một vòng. Đánh dấu lên một vật thử, bấm **Thử một vòng** (laser tắt) và chỉnh giá trị tới khi vật quay đúng một vòng.

Khi rotary đang bật, nhãn **Rotary** hiện trên thanh công cụ. Nhớ tắt khi quay lại khắc phẳng.

::: tip
Chạy khung trước mỗi job rotary và kiểm tra đầu laser không vướng quai cốc.
:::

## Tìm tâm (3 điểm)

Cho vật tròn: **Laser → Tìm tâm (3 điểm)…**. Đưa laser (bật tia định vị) tới ba điểm trên mép vật và bấm **Vị trí laser** ở mỗi điểm. App tính ra tâm và đường kính. Sau đó **Đưa laser tới tâm** hoặc **Dùng làm gốc job**.

## Print & Cut (canh theo tấm đã in)

Dành cho tấm đã in cần cắt, có dấu cộng định vị ở các góc bản thiết kế. Mở **Laser → Print & Cut: canh theo bản in…**: các bước hiện ở cột bên, nút di chuyển nằm ngay bên dưới.

1. Cố định ván. Tool tự tìm các dấu cộng (lớp màu `#ff00ff`, hoặc lớp có 3 hay 4 dấu cộng). Dấu kiểu khác: chọn 2 hoặc 3 đối tượng rồi bấm **Dùng các đối tượng đang chọn làm dấu**.
2. Bấm **Tới** ở dấu đầu tiên. Laser chạy tới gần dấu và bật tia công suất thấp. Nhích chấm vào đúng tâm dấu đã in rồi bấm **Ghi**. Laser tự chạy sang dấu kế tiếp.
3. Ghi đủ các dấu, tool cho biết bản in xoay, giãn và lệch vuông góc bao nhiêu, cùng vùng laser sẽ chạy. **Nắn thiết kế theo bản in** nắn cả bản vẽ khớp với bản in; các dấu cộng không bị cắt.

Ba dấu sửa được cả bản in hoặc máy bị giãn, lệch vuông góc nhẹ; hai dấu chỉ xoay và dời. Tấm sau có cùng bộ dấu thì laser bắt đầu từ vị trí dấu của tấm trước.

**Tầm với** là quãng đầu laser thực sự đi được trước khi chạm khung. Nếu bài cắt vượt quá, tool báo cần dời ván bao nhiêu và không cho nắn tới khi vừa.

## Đưa laser tới điểm nhấp và vị trí đã lưu

**Laser → Đưa laser tới điểm nhấp** (Alt+L): nhấp lên bàn máy và đầu laser đi tới đó với tia tắt. Trong tab **Di chuyển** có thể lưu vị trí (vị trí đầu laser, hoặc X/Y gõ tay) để quay lại sau, ví dụ góc của đồ gá.

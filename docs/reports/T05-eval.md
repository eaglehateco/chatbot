# Báo cáo Đánh giá Truy xuất T05 (`pnpm eval:retrieval`)

> [!IMPORTANT]
> Kết quả bên dưới sử dụng **`FakeEmbeddingProvider`** (`fake-embedding-v1`) chỉ nhằm kiểm chứng đường ống truy xuất lai (vector + full-text RRF) và bộ công cụ đánh giá. **Ngưỡng `RETRIEVAL_MIN_SIMILARITY` thật cho môi trường staging/production bắt buộc phải được hiệu chỉnh lại bằng Gemini embedding ở T14.**

## 1. Cấu hình lần chạy

- **Thời điểm:** 2026-12-26T10:03:26.604Z
- **Dự án:** Sunrise Riverside (`SUNRISE_RIVERSIDE`)
- **Số chunk hoạt động có vector:** 83
- **Embedding provider:** `fake` (`fake-embedding-v1`, 768 chiều)
- **Bộ câu hỏi:** 67 câu (Nhóm A có đáp án: 47, Nhóm B thiếu dữ liệu: 20)

## 2. Kết quả tổng hợp

| Chỉ số                                    | Giá trị                                                     |
| ----------------------------------------- | ----------------------------------------------------------- |
| **Hit@5 (Nhóm A)**                        | **47/47 (100.0%)**                                          |
| Hit@1 (Nhóm A)                            | 45/47 (95.7%)                                               |
| MRR@5 (Nhóm A)                            | 0.969                                                       |
| Ngưỡng tách gợi ý (ưu tiên recall Nhóm B) | `0.31` (Recall B: 100.0%, Recall A: 72.3%, Accuracy: 80.6%) |

## 3. Phân bố `topSimilarity` (Nhóm A vs Nhóm B)

| Nhóm                   | Số câu |   Min |   P25 | Median |   P75 |   Max |  Mean |
| ---------------------- | -----: | ----: | ----: | -----: | ----: | ----: | ----: |
| Nhóm A (có đáp án)     |     47 | 0.080 | 0.300 |  0.420 | 0.466 | 0.691 | 0.390 |
| Nhóm B (thiếu dữ liệu) |     20 | 0.080 | 0.118 |  0.142 | 0.199 | 0.304 | 0.169 |

### Biểu đồ phân bố `topSimilarity` (ASCII)

```text
Khoảng similarity | Nhóm A (có đáp án)             | Nhóm B (thiếu dữ liệu)
------------------+--------------------------------+-----------------------
[0.0, 0.1)        | █ (1)                          | ░░ (2)
[0.1, 0.2)        | ████ (4)                       | ░░░░░░░░░░░░░ (13)
[0.2, 0.3)        | ██████ (6)                     | ░░░ (3)
[0.3, 0.4)        | ██████████ (10)                | ░░ (2)
[0.4, 0.5)        | ████████████████ (16)          |  (0)
[0.5, 0.6)        | █████████ (9)                  |  (0)
[0.6, 0.7)        | █ (1)                          |  (0)
[0.7, 0.8)        |  (0)                           |  (0)
[0.8, 0.9)        |  (0)                           |  (0)
[0.9, 1.0]        |  (0)                           |  (0)
```

## 4. Phân tích câu trượt Hit@5 ở Nhóm A

Không có câu nào bị trượt Hit@5 trong Nhóm A.

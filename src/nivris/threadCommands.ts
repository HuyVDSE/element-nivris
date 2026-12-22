/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

export type ThreadCommandId = "mine" | "analyze" | "unclear" | "brainstorm" | "draft" | "card";

export interface ThreadCommand {
    id: ThreadCommandId;
    label: string;
    hint: string;
    prompt: string;
}

export const THREAD_COMMANDS: ThreadCommand[] = [
    {
        id: "mine",
        label: "Việc của tôi",
        hint: "Ai nhờ gì, câu nào chưa trả lời",
        prompt: "Liệt kê việc được giao hoặc nhờ tôi trong thread này: việc gì, ai nhờ, hạn nếu có. Sau đó nêu câu hỏi nào gửi cho tôi mà tôi chưa trả lời. Không có thì nói rõ là không có.",
    },
    {
        id: "analyze",
        label: "Phân tích sâu",
        hint: "Luồng, dữ liệu, trường hợp lỗi",
        prompt: "Phân tích sâu vấn đề đang bàn trong thread: luồng chính từng bước, dữ liệu và trạng thái liên quan, trường hợp lỗi, điểm mâu thuẫn. Tách riêng điều thread đã nói với điều bạn suy ra.",
    },
    {
        id: "unclear",
        label: "Điểm chưa rõ",
        hint: "Câu cần hỏi lại và hỏi ai",
        prompt: "Nêu những điểm chưa rõ cần hỏi lại, quan trọng nhất trước. Mỗi điểm ghi câu hỏi, nên hỏi ai, và câu trả lời sẽ làm thay đổi cách làm thế nào.",
    },
    {
        id: "brainstorm",
        label: "Brainstorm",
        hint: "AI hỏi từng câu, rồi nêu 2-3 hướng",
        prompt: "Cùng tôi brainstorm cách giải quyết vấn đề trong thread này. Bắt đầu bằng một câu hỏi quan trọng nhất.",
    },
    {
        id: "draft",
        label: "Soạn trả lời",
        hint: "Bản nháp để chép vào thread",
        prompt: "Soạn giúp tôi tin nhắn trả lời thread này, dựa trên thread và những gì mình đã bàn. Chỉ viết nội dung tin nhắn, không thêm lời dẫn, không chèn mã [#n].",
    },
    {
        id: "card",
        label: "Tạo thẻ việc",
        hint: "Đề xuất thẻ Obsidian để duyệt",
        prompt: "Đề xuất thẻ việc cho phần việc của tôi trong thread này, kèm tin nguồn. Việc đã có thẻ thì nói rõ thẻ nào, không đề xuất trùng.",
    },
];

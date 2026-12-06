import { describe, expect, it } from "vitest";
import { chatCommandSchema, chatReactionSummarySchema, isValidReactionEmoji } from "./chat";

const WS = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const MSG = "33333333-3333-4333-8333-333333333333";

describe("Contratos de chat: validación estricta de reactionEmoji", () => {
  it("acepta un único grafema pictográfico o bandera de hasta 16 bytes UTF-8", () => {
    const valid = ["👍", "👍🏽", "❤️", "❤", "👩‍💻", "🇲🇽", "‼️", "🎉", "🔥", "🤦‍♀️", "🏳️‍🌈", "™️", "ℹ️", "✌️", "✅"];
    for (const emoji of valid) {
      expect(isValidReactionEmoji(emoji), `Esperaba válido: ${emoji}`).toBe(true);
      const cmd = chatCommandSchema.safeParse({
        kind: "toggleReaction",
        workspaceId: WS,
        conversationId: CONV,
        messageId: MSG,
        emoji,
      });
      expect(cmd.success, `chatCommandSchema rechazó ${emoji}`).toBe(true);
      expect(chatReactionSummarySchema.safeParse({ emoji, count: 1, userIds: [WS] }).success).toBe(true);
    }
    // Recorta espacios periféricos antes de validar
    expect(
      chatCommandSchema.safeParse({
        kind: "toggleReaction",
        workspaceId: WS,
        conversationId: CONV,
        messageId: MSG,
        emoji: "  👍  ",
      }).success,
    ).toBe(true);
  });

  it("rechaza texto, múltiples grafemas, CJK, HTML, control, modificadores sueltos y secuencias > 16 bytes UTF-8", () => {
    const invalid = [
      "",
      " ",
      "a",
      "ab",
      "ok",
      "abc",
      "<script>",
      "中文",
      "中",
      "👍👍",
      "👍a",
      "🇲🇽🇲🇽",
      "🇲",
      "👨‍👩‍👧‍👦", // 25 bytes UTF-8 (> 16)
      "🏴󠁧󠁢󠁥󠁮󠁧󠁿", // 28 bytes UTF-8 (> 16)
      "1️⃣", // empieza por ASCII '1' (< U+203C)
      "©️", // U+00A9 (< U+203C)
      "👍\u200D",
      "\u200D👍",
      "👍\u200D\u200D💻",
      "👍\u200D中",
      "\uFE0F",
      "👍\uFE0F\uFE0F",
      "🏽",
      "👍🏽🏽",
      "👍\u0000",
    ];
    for (const emoji of invalid) {
      expect(isValidReactionEmoji(emoji), `Esperaba inválido: ${JSON.stringify(emoji)}`).toBe(false);
      const cmd = chatCommandSchema.safeParse({
        kind: "toggleReaction",
        workspaceId: WS,
        conversationId: CONV,
        messageId: MSG,
        emoji,
      });
      expect(cmd.success, `chatCommandSchema aceptó ${JSON.stringify(emoji)}`).toBe(false);
    }
  });
});

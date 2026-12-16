import { AuthTier, CommandContext, CommandDefinition } from "../../types/command.types";
import { AiBlockServiceApi } from "../../services/aiBlockService";
import { ValidationError } from "../../utils/errors";

export function createAiBlockCommand(aiBlockService: AiBlockServiceApi): CommandDefinition {
  return {
    name: "aiblock",
    tier: AuthTier.Normal,
    handler: async (ctx: CommandContext): Promise<string> => {
      const [sub, value] = ctx.effectiveArgs;
      switch (sub) {
        case "list": {
          const websites = await aiBlockService.listWebsites();
          if (websites.length === 0) {
            return "📋 Danh sách web AI đang trống.";
          }
          return (
            `🤖 Danh sách web AI luôn bị chặn (${websites.length} domain):\n` +
            websites.map((w) => `- ${w}`).join("\n")
          );
        }
        case "add": {
          if (!value) throw new ValidationError("Cú pháp: /aiblock add <website>");
          const result = await aiBlockService.addWebsite(value);
          return (
            `🚫 Đã thêm "${value}" vào danh sách chặn web AI và đẩy profile xuống thiết bị ` +
            `(${result.succeeded}/${result.total} thành công).`
          );
        }
        case "sync": {
          const result = await aiBlockService.syncAllDevices();
          return (
            `🔄 Đã đồng bộ profile chặn web AI cho tất cả thiết bị: ` +
            `${result.succeeded}/${result.total} thành công` +
            (result.failed > 0 ? `, ${result.failed} lỗi (máy có thể đang offline).` : ".")
          );
        }
        default:
          throw new ValidationError("Cú pháp: /aiblock list|add <website>|sync");
      }
    },
  };
}

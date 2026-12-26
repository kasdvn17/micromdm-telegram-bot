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
          const [websites, bundleIds] = await Promise.all([
            aiBlockService.listWebsites(),
            aiBlockService.listBundleIds(),
          ]);
          const parts: string[] = [];
          if (websites.length === 0) {
            parts.push("📋 Danh sách web AI đang trống.");
          } else {
            parts.push(
              `🤖 Danh sách web AI luôn bị chặn (${websites.length} domain):\n` +
                websites.map((w) => `- ${w}`).join("\n")
            );
          }
          if (bundleIds.length === 0) {
            parts.push("💻 Danh sách app AI macOS (Bundle ID) đang trống.");
          } else {
            parts.push(
              `💻 Danh sách app AI macOS luôn bị chặn (${bundleIds.length} bundle ID):\n` +
                bundleIds.map((b) => `- ${b}`).join("\n")
            );
          }
          return parts.join("\n\n");
        }
        case "add": {
          if (!value) throw new ValidationError("Cú pháp: /aiblock add <website>");
          const result = await aiBlockService.addWebsite(value);
          return (
            `🚫 Đã thêm "${value}" vào danh sách chặn web AI và đẩy profile xuống thiết bị ` +
            `(${result.succeeded}/${result.total} thành công).`
          );
        }
        case "addapp": {
          if (!value) throw new ValidationError("Cú pháp: /aiblock addapp <bundleId>");
          const result = await aiBlockService.addBundleId(value);
          return (
            `🚫💻 Đã thêm "${value}" vào danh sách chặn app AI trên macOS và đồng bộ ` +
            `(${result.succeeded}/${result.total} thiết bị profile thành công).`
          );
        }
        case "removeapp": {
          if (!value) throw new ValidationError("Cú pháp: /aiblock removeapp <bundleId>");
          const result = await aiBlockService.removeBundleId(value);
          return (
            `✅💻 Đã gỡ "${value}" khỏi danh sách chặn app AI trên macOS và đồng bộ ` +
            `(${result.succeeded}/${result.total} thiết bị profile thành công).`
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
        case "disable": {
          const result = await aiBlockService.disable();
          return (
            `🔓 Đã tắt AI block (gỡ profile và xóa state trên agent): ` +
            `${result.succeeded}/${result.total} thiết bị thành công` +
            (result.failed > 0 ? `, ${result.failed} lỗi (máy có thể đang offline).` : ".")
          );
        }
        default:
          throw new ValidationError(
            "Cú pháp: /aiblock list|add <website>|addapp <bundleId>|removeapp <bundleId>|sync|disable"
          );
      }
    },
  };
}

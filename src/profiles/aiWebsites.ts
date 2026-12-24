import fs from "fs";
import { readJsonState, writeJsonState } from "../utils/jsonStore";
import { extractDomain } from "./profileBuilder";

interface AiBlockListFile {
  websites: string[];
  bundleIds?: string[];
}

/**
 * Danh sách các website AI mặc định dùng để chặn trên mọi thiết bị.
 * Nếu file `data/ai-websites.json` chưa tồn tại, hệ thống sẽ tự khởi tạo
 * từ danh sách này.
 */
export const DEFAULT_AI_WEBSITES: readonly string[] = [
  "chatgpt.com",
  "chat.openai.com",
  "openai.com",
  "sora.com",
  "sora.chatgpt.com",
  "claude.ai",
  "anthropic.com",
  "console.anthropic.com",
  "gemini.google.com",
  "aistudio.google.com",
  "bard.google.com",
  "notebooklm.google.com",
  "notebooklm.google",
  "labs.google",
  "aitestkitchen.withgoogle.com",
  "deepmind.google",
  "grok.com",
  "x.ai",
  "perplexity.ai",
  "perplexity.com",
  "labs.perplexity.ai",
  "deepseek.com",
  "chat.deepseek.com",
  "copilot.microsoft.com",
  "copilot.live.com",
  "designer.microsoft.com",
  "meta.ai",
  "mistral.ai",
  "chat.mistral.ai",
  "cohere.com",
  "coral.cohere.com",
  "poe.com",
  "you.com",
  "phind.com",
  "openrouter.ai",
  "lmarena.ai",
  "chat.lmsys.org",
  "huggingface.co",
  "hf.co",
  "pi.ai",
  "duck.ai",
  "character.ai",
  "c.ai",
  "janitorai.com",
  "chai-research.com",
  "qwen.ai",
  "chat.qwen.ai",
  "tongyi.aliyun.com",
  "kimi.ai",
  "kimi.moonshot.cn",
  "doubao.com",
  "yiyan.baidu.com",
  "chatglm.cn",
  "z.ai",
  "chat.z.ai",
  "manus.im",
  "minimax.io",
  "hailuoai.video",
  "cursor.com",
  "cursor.sh",
  "v0.dev",
  "v0.app",
  "bolt.new",
  "lovable.dev",
  "windsurf.com",
  "codeium.com",
  "blackbox.ai",
  "cody.dev",
  "devin.ai",
  "app.devin.ai",
  "trae.ai",
  "elicit.com",
  "consensus.app",
  "scispace.com",
  "typeset.io",
  "jasper.ai",
  "copy.ai",
  "writesonic.com",
  "quillbot.com",
  "rytr.me",
  "wordtune.com",
  "gamma.app",
  "tome.app",
  "midjourney.com",
  "leonardo.ai",
  "ideogram.ai",
  "civitai.com",
  "stability.ai",
  "dreamstudio.ai",
  "runwayml.com",
  "app.runwayml.com",
  "pika.art",
  "klingai.com",
  "luma.ai",
  "lumalabs.ai",
  "suno.com",
  "suno.ai",
  "udio.com",
  "elevenlabs.io",
  "heygen.com",
  "synthesia.io",
  "flux.ai",
  "recraft.ai",
  "krea.ai",
  "groq.com",
  "console.groq.com",
  "together.ai",
  "api.together.xyz",
  "replicate.com",
  "fireworks.ai",
  "cerebras.ai",
  "inference.cerebras.ai",
  "deepinfra.com",
  "lepton.ai",
  "gauthmath.com",
  "caktus.ai",
];

/**
 * Danh sách Bundle ID mặc định của các ứng dụng AI desktop trên macOS.
 */
export const DEFAULT_AI_BUNDLE_IDS: readonly string[] = [
  "com.openai.chat",
  "com.openai.codex",
  "com.anthropic.claudefordesktop",
  "ai.perplexity.mac",
  "com.todesktop.230313mzl4w4u92", // Cursor
  "com.exafunction.windsurf",
  "com.electron.ollama",
  "ai.lmstudio.app",
  "ai.elementlabs.lmstudio",
];

function readAiBlockFile(aiWebsitesFilePath: string): AiBlockListFile {
  if (!fs.existsSync(aiWebsitesFilePath)) {
    const initial: AiBlockListFile = {
      websites: [...DEFAULT_AI_WEBSITES],
      bundleIds: [...DEFAULT_AI_BUNDLE_IDS],
    };
    writeJsonState(aiWebsitesFilePath, initial);
    return initial;
  }
  const data = readJsonState<AiBlockListFile>(aiWebsitesFilePath, {
    websites: [...DEFAULT_AI_WEBSITES],
    bundleIds: [...DEFAULT_AI_BUNDLE_IDS],
  });
  return {
    websites: Array.isArray(data.websites) ? data.websites : [],
    bundleIds: Array.isArray(data.bundleIds) ? data.bundleIds : undefined,
  };
}

/**
 * Đọc danh sách website AI từ file JSON. Tự động khởi tạo file nếu chưa tồn tại.
 */
export function loadAiWebsites(aiWebsitesFilePath: string): string[] {
  return readAiBlockFile(aiWebsitesFilePath).websites;
}

/**
 * Chuẩn hoá và thêm một website AI mới vào danh sách chặn.
 */
export function addAiWebsite(aiWebsitesFilePath: string, url: string): string[] {
  const data = readAiBlockFile(aiWebsitesFilePath);
  const normalized = extractDomain(url);
  const target = normalized || url.trim().toLowerCase();
  if (target && !data.websites.includes(target)) {
    data.websites.push(target);
    writeJsonState(aiWebsitesFilePath, {
      websites: data.websites,
      bundleIds: data.bundleIds ?? [...DEFAULT_AI_BUNDLE_IDS],
    });
  }
  return data.websites;
}

/**
 * Đọc danh sách Bundle ID ứng dụng AI trên macOS. Tự động khởi tạo từ
 * DEFAULT_AI_BUNDLE_IDS nếu field `bundleIds` chưa tồn tại trong file JSON.
 */
export function loadAiBundleIds(aiWebsitesFilePath: string): string[] {
  const data = readAiBlockFile(aiWebsitesFilePath);
  if (data.bundleIds === undefined) {
    const bundleIds = [...DEFAULT_AI_BUNDLE_IDS];
    writeJsonState(aiWebsitesFilePath, {
      websites: data.websites,
      bundleIds,
    });
    return bundleIds;
  }
  return data.bundleIds;
}

/**
 * Thêm một Bundle ID ứng dụng AI trên macOS vào danh sách chặn.
 */
export function addAiBundleId(aiWebsitesFilePath: string, bundleId: string): string[] {
  const data = readAiBlockFile(aiWebsitesFilePath);
  const bundleIds = data.bundleIds ?? [...DEFAULT_AI_BUNDLE_IDS];
  const target = bundleId.trim();
  if (target && !bundleIds.some((id) => id.toLowerCase() === target.toLowerCase())) {
    bundleIds.push(target);
    writeJsonState(aiWebsitesFilePath, {
      websites: data.websites,
      bundleIds,
    });
  }
  return bundleIds;
}

/**
 * Gỡ một Bundle ID ứng dụng AI trên macOS khỏi danh sách chặn.
 */
export function removeAiBundleId(aiWebsitesFilePath: string, bundleId: string): string[] {
  const data = readAiBlockFile(aiWebsitesFilePath);
  const bundleIds = data.bundleIds ?? [...DEFAULT_AI_BUNDLE_IDS];
  const target = bundleId.trim().toLowerCase();
  const filtered = bundleIds.filter((id) => id.toLowerCase() !== target);
  if (filtered.length !== bundleIds.length || data.bundleIds === undefined) {
    writeJsonState(aiWebsitesFilePath, {
      websites: data.websites,
      bundleIds: filtered,
    });
  }
  return filtered;
}

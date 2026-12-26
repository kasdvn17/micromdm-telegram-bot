import { DeviceCommands } from "../micromdm/deviceCommands";
import {
  AI_BLOCK_PROFILE_IDENTIFIER,
  buildIosWebFilterProfile,
  buildMacOsFocusProfile,
} from "../profiles/profileBuilder";
import {
  addAiBundleId,
  addAiWebsite,
  loadAiBundleIds,
  loadAiWebsites,
  removeAiBundleId,
} from "../profiles/aiWebsites";
import { EventBus } from "../events/eventBus";
import { DeviceManagerServiceApi, isMacDevice } from "./deviceManagerService";
import { LapsServiceApi } from "./lapsService";
import { getLogger } from "../utils/logger";

export interface AiBlockSyncResult {
  total: number;
  succeeded: number;
  failed: number;
}

export interface AiBlockServiceApi {
  /** Cài/cập nhật profile chặn web AI xuống TẤT CẢ thiết bị (iOS + macOS). */
  /** Đồng bộ lại profile chặn web AI cho tất cả thiết bị. */
  syncAllDevices(): Promise<AiBlockSyncResult>;
  /** Gỡ profile chặn web AI khỏi tất cả thiết bị và tắt chặn trên macOS agent. */
  disable(): Promise<AiBlockSyncResult>;
  /** Cài profile chặn web AI cho một thiết bị cụ thể (vd khi enroll mới). */
  installOnDevice(deviceUUID: string): Promise<void>;
  /** Thêm một website AI vào danh sách và đẩy profile xuống tất cả thiết bị ngay. */
  addWebsite(url: string): Promise<AiBlockSyncResult>;
  /** Liệt kê danh sách các website AI đang bị chặn. */
  listWebsites(): Promise<string[]>;
  /** Thêm một Bundle ID ứng dụng AI trên macOS vào danh sách chặn và đồng bộ ngay. */
  addBundleId(bundleId: string): Promise<AiBlockSyncResult>;
  /** Gỡ một Bundle ID ứng dụng AI trên macOS khỏi danh sách chặn và đồng bộ ngay. */
  removeBundleId(bundleId: string): Promise<AiBlockSyncResult>;
  /** Liệt kê danh sách Bundle ID ứng dụng AI đang bị chặn trên macOS. */
  listBundleIds(): Promise<string[]>;
}

const AI_BLOCK_DISPLAY_NAME = "AI Websites Block";

/**
 * Service quản lý profile luôn chặn các trang web AI trên TẤT CẢ thiết bị
 * (cả iOS và macOS, không phân biệt target), độc lập hoàn toàn với Focus Mode
 * và Blacklist.
 */
export function createAiBlockService(
  deviceCommands: DeviceCommands,
  aiWebsitesFilePath: string,
  bus: EventBus,
  deviceManager?: DeviceManagerServiceApi,
  lapsService?: LapsServiceApi,
  macDeviceUUID?: string
): AiBlockServiceApi {
  const getDeviceCmd = (udid: string): {
    installProfile(payload: string, expectedIdentifier?: string): Promise<unknown>;
    removeProfile(identifier: string): Promise<unknown>;
  } => {
    if (typeof deviceCommands.forDevice === "function") {
      return deviceCommands.forDevice(udid);
    }
    return deviceCommands;
  };

  const buildPayloadForDevice = (
    dev: {
      udid: string;
      name: string;
      model?: string;
      modelName?: string;
      osVersion?: string;
      serialNumber?: string;
    },
    websites: string[]
  ): { isMac: boolean; payload: string } => {
    const lapsSerial = lapsService?.getStatus().serialNumber;
    const isMac = isMacDevice(dev, lapsSerial, macDeviceUUID);
    const payload = isMac
      ? buildMacOsFocusProfile({
          identifier: AI_BLOCK_PROFILE_IDENTIFIER,
          displayName: AI_BLOCK_DISPLAY_NAME,
          blockedWebsites: websites,
        })
      : buildIosWebFilterProfile({
          identifier: AI_BLOCK_PROFILE_IDENTIFIER,
          displayName: AI_BLOCK_DISPLAY_NAME,
          blockedWebsites: websites,
        });
    return { isMac, payload };
  };

  const syncMacAiBlockState = (websites: string[]): string[] => {
    const bundleIds = loadAiBundleIds(aiWebsitesFilePath);
    if (typeof lapsService?.setAiBlockState === "function") {
      lapsService.setAiBlockState(bundleIds, websites);
    }
    return bundleIds;
  };

  const syncAllDevices = async (): Promise<AiBlockSyncResult> => {
    const websites = loadAiWebsites(aiWebsitesFilePath);
    syncMacAiBlockState(websites);
    if (websites.length === 0) {
      return { total: 0, succeeded: 0, failed: 0 };
    }

    const allDevices = deviceManager ? deviceManager.listDevices() : [];
    const targetDevices =
      allDevices.length > 0
        ? allDevices
        : [{ udid: deviceCommands.deviceUUID || "default", name: "Default" }];

    let succeeded = 0;
    let failed = 0;

    for (const dev of targetDevices) {
      const { isMac, payload } = buildPayloadForDevice(dev, websites);
      const cmd = getDeviceCmd(dev.udid);
      try {
        getLogger().info(
          `[aiBlockService] Đang đẩy profile chặn web AI xuống ${isMac ? "macOS" : "iOS"}`,
          {
            udid: dev.udid,
            name: dev.name,
            websiteCount: websites.length,
          }
        );
        await cmd.installProfile(payload, AI_BLOCK_PROFILE_IDENTIFIER);
        succeeded += 1;
      } catch (err) {
        failed += 1;
        getLogger().warn("[aiBlockService] Không thể cài profile chặn web AI trên thiết bị", {
          udid: dev.udid,
          name: dev.name,
          error: (err as Error).message,
        });
      }
    }

    if (succeeded > 0) {
      bus.publish({ type: "profile.installed", identifier: AI_BLOCK_PROFILE_IDENTIFIER });
    }

    return { total: targetDevices.length, succeeded, failed };
  };

  return {
    syncAllDevices,

    async disable(): Promise<AiBlockSyncResult> {
      if (typeof lapsService?.setAiBlockState === "function") {
        lapsService.setAiBlockState([], []);
      }

      const allDevices = deviceManager ? deviceManager.listDevices() : [];
      const targetDevices =
        allDevices.length > 0
          ? allDevices
          : [{ udid: deviceCommands.deviceUUID || "default", name: "Default" }];

      let succeeded = 0;
      let failed = 0;

      for (const dev of targetDevices) {
        const cmd = getDeviceCmd(dev.udid);
        try {
          getLogger().info("[aiBlockService] Đang gỡ profile chặn web AI khỏi thiết bị", {
            udid: dev.udid,
            name: dev.name,
          });
          await cmd.removeProfile(AI_BLOCK_PROFILE_IDENTIFIER);
          succeeded += 1;
        } catch (err) {
          failed += 1;
          getLogger().warn("[aiBlockService] Không thể gỡ profile chặn web AI trên thiết bị", {
            udid: dev.udid,
            name: dev.name,
            error: (err as Error).message,
          });
        }
      }

      return { total: targetDevices.length, succeeded, failed };
    },

    async installOnDevice(deviceUUID: string): Promise<void> {
      const websites = loadAiWebsites(aiWebsitesFilePath);
      syncMacAiBlockState(websites);
      if (websites.length === 0) return;

      const matched = deviceManager
        ?.listDevices()
        .find((d) => d.udid.toLowerCase() === deviceUUID.toLowerCase());
      const dev = matched ?? { udid: deviceUUID, name: deviceUUID };
      const { isMac, payload } = buildPayloadForDevice(dev, websites);
      const cmd = getDeviceCmd(deviceUUID);

      try {
        getLogger().info(
          `[aiBlockService] Đang cài profile chặn web AI cho thiết bị mới (${isMac ? "macOS" : "iOS"})`,
          { udid: deviceUUID, websiteCount: websites.length }
        );
        await cmd.installProfile(payload, AI_BLOCK_PROFILE_IDENTIFIER);
        bus.publish({ type: "profile.installed", identifier: AI_BLOCK_PROFILE_IDENTIFIER });
      } catch (err) {
        getLogger().error("[aiBlockService] Cài profile chặn web AI cho thiết bị mới thất bại", {
          udid: deviceUUID,
          error: (err as Error).message,
        });
      }
    },

    async addWebsite(url: string): Promise<AiBlockSyncResult> {
      addAiWebsite(aiWebsitesFilePath, url);
      return syncAllDevices();
    },

    async listWebsites(): Promise<string[]> {
      return loadAiWebsites(aiWebsitesFilePath);
    },

    async addBundleId(bundleId: string): Promise<AiBlockSyncResult> {
      addAiBundleId(aiWebsitesFilePath, bundleId);
      return syncAllDevices();
    },

    async removeBundleId(bundleId: string): Promise<AiBlockSyncResult> {
      removeAiBundleId(aiWebsitesFilePath, bundleId);
      return syncAllDevices();
    },

    async listBundleIds(): Promise<string[]> {
      return loadAiBundleIds(aiWebsitesFilePath);
    },
  };
}

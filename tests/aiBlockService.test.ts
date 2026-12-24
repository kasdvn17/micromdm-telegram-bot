import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse as parsePlist } from "plist";
import {
  AI_BLOCK_PROFILE_IDENTIFIER,
  BOT_MANAGED_PROFILE_IDENTIFIERS,
  buildIosWebFilterProfile,
} from "../src/profiles/profileBuilder";
import {
  DEFAULT_AI_BUNDLE_IDS,
  DEFAULT_AI_WEBSITES,
  loadAiWebsites,
  addAiWebsite,
  loadAiBundleIds,
  addAiBundleId,
  removeAiBundleId,
} from "../src/profiles/aiWebsites";
import { createDeviceManagerService } from "../src/services/deviceManagerService";
import { createAiBlockService } from "../src/services/aiBlockService";
import { createLapsService } from "../src/services/lapsService";
import { createAiBlockCommand } from "../src/commands/normal/aiblock.command";
import { DeviceCommands } from "../src/micromdm/deviceCommands";
import { EventBus } from "../src/events/eventBus";
import { LapsServiceApi } from "../src/services/lapsService";
import { CommandContext } from "../src/types/command.types";

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ai-block-test-"));
}

test("AI_BLOCK_PROFILE_IDENTIFIER is protected in BOT_MANAGED_PROFILE_IDENTIFIERS", () => {
  assert.ok(BOT_MANAGED_PROFILE_IDENTIFIERS.includes(AI_BLOCK_PROFILE_IDENTIFIER));
});

test("loadAiWebsites initializes missing file with curated DEFAULT_AI_WEBSITES", () => {
  const tmpDir = createTempDir();
  const aiWebsitesPath = path.join(tmpDir, "ai-websites.json");

  const loaded = loadAiWebsites(aiWebsitesPath);
  assert.ok(fs.existsSync(aiWebsitesPath));
  assert.equal(loaded.length, DEFAULT_AI_WEBSITES.length);
  assert.ok(loaded.includes("chatgpt.com"));
  assert.ok(loaded.includes("claude.ai"));
  assert.ok(loaded.includes("gemini.google.com"));
  assert.ok(loaded.includes("deepseek.com"));
  assert.ok(loaded.includes("perplexity.ai"));
});

test("buildIosWebFilterProfile creates web-only BuiltIn filter without applicationaccess", () => {
  const base64 = buildIosWebFilterProfile({
    identifier: AI_BLOCK_PROFILE_IDENTIFIER,
    displayName: "AI Websites Block",
    blockedWebsites: ["chatgpt.com", "claude.ai"],
  });

  const xml = Buffer.from(base64, "base64").toString("utf-8");
  const parsed = parsePlist(xml) as Record<string, unknown>;

  assert.equal(parsed["PayloadIdentifier"], AI_BLOCK_PROFILE_IDENTIFIER);
  const payloads = parsed["PayloadContent"] as Array<Record<string, unknown>>;
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0]["PayloadType"], "com.apple.webcontent-filter");
  assert.equal(payloads[0]["FilterType"], "BuiltIn");
  assert.equal(payloads[0]["AutoFilterEnabled"], false);
  assert.deepEqual(payloads[0]["BlacklistedURLs"], ["chatgpt.com", "claude.ai"]);
  assert.deepEqual(payloads[0]["DenylistURLs"], ["chatgpt.com", "claude.ai"]);
  assert.ok(!xml.includes("com.apple.applicationaccess"));
});

test("aiBlockService syncs AI block profile to ALL devices (iOS + macOS) regardless of target", async () => {
  const tmpDir = createTempDir();
  const aiWebsitesPath = path.join(tmpDir, "ai-websites.json");
  const devicesPath = path.join(tmpDir, "devices.json");

  const dm = createDeviceManagerService(devicesPath, "UDID-IPHONE");
  dm.registerOrUpdate("UDID-MACBOOK", {
    name: "MacBook Pro",
    model: "MacBookPro18,1",
    osVersion: "macOS 15.0",
  });
  dm.setTarget("UDID-MACBOOK");

  const installed: Record<string, Array<{ payload: string; expectedId?: string }>> = {};
  const fakeDeviceCommands = {
    get deviceUUID() {
      return dm.getActiveTargetUDID();
    },
    forDevice(udid: string) {
      return {
        installProfile: async (payload: string, expectedId?: string) => {
          if (!installed[udid]) installed[udid] = [];
          installed[udid].push({ payload, expectedId });
          return { commandUUID: "cmd-ai", requestType: "InstallProfile" as const, status: "Acknowledged" as const };
        },
      } as unknown as DeviceCommands;
    },
  } as unknown as DeviceCommands;

  const bus = new EventBus();
  const fakeLaps = { getStatus: () => ({ serialNumber: "C02TEST" }) } as unknown as LapsServiceApi;
  const service = createAiBlockService(fakeDeviceCommands, aiWebsitesPath, bus, dm, fakeLaps);

  const result = await service.syncAllDevices();
  assert.equal(result.total, 2);
  assert.equal(result.succeeded, 2);
  assert.equal(result.failed, 0);

  assert.equal(installed["UDID-IPHONE"].length, 1);
  assert.equal(installed["UDID-MACBOOK"].length, 1);
  assert.equal(installed["UDID-IPHONE"][0].expectedId, AI_BLOCK_PROFILE_IDENTIFIER);
  assert.equal(installed["UDID-MACBOOK"][0].expectedId, AI_BLOCK_PROFILE_IDENTIFIER);

  const iosXml = Buffer.from(installed["UDID-IPHONE"][0].payload, "base64").toString("utf-8");
  const macXml = Buffer.from(installed["UDID-MACBOOK"][0].payload, "base64").toString("utf-8");
  assert.ok(iosXml.includes("<string>BuiltIn</string>"));
  assert.ok(macXml.includes("com.apple.webcontentfilter.dns"));
  assert.ok(macXml.includes("*.chatgpt.com"));
});

test("aiBlockService continues syncing other devices when one device is offline and /aiblock add normalizes domain", async () => {
  const tmpDir = createTempDir();
  const aiWebsitesPath = path.join(tmpDir, "ai-websites.json");
  const devicesPath = path.join(tmpDir, "devices.json");

  const dm = createDeviceManagerService(devicesPath, "UDID-OFFLINE");
  dm.registerOrUpdate("UDID-ONLINE", { name: "iPad" });

  const installed: string[] = [];
  const fakeDeviceCommands = {
    get deviceUUID() {
      return dm.getActiveTargetUDID();
    },
    forDevice(udid: string) {
      return {
        installProfile: async () => {
          if (udid === "UDID-OFFLINE") {
            throw new Error("Device offline");
          }
          installed.push(udid);
          return { commandUUID: "cmd-ok", requestType: "InstallProfile" as const, status: "Acknowledged" as const };
        },
      } as unknown as DeviceCommands;
    },
  } as unknown as DeviceCommands;

  const bus = new EventBus();
  const service = createAiBlockService(fakeDeviceCommands, aiWebsitesPath, bus, dm);
  const cmd = createAiBlockCommand(service);

  const reply = await cmd.handler({
    effectiveArgs: ["add", "https://www.NewAiTool.io/chat"],
  } as unknown as CommandContext);

  const replyText = typeof reply === "string" ? reply : reply.text;
  assert.ok(replyText.includes("1/2 thành công"));
  assert.deepEqual(installed, ["UDID-ONLINE"]);
  const list = addAiWebsite(aiWebsitesPath, "newaitool.io");
  assert.ok(list.includes("newaitool.io"));
});

test("loadAiBundleIds backfills DEFAULT_AI_BUNDLE_IDS on existing websites-only JSON and supports add/remove", () => {
  const tmpDir = createTempDir();
  const aiWebsitesPath = path.join(tmpDir, "ai-websites.json");

  fs.writeFileSync(aiWebsitesPath, JSON.stringify({ websites: ["chatgpt.com"] }));
  const loaded = loadAiBundleIds(aiWebsitesPath);
  assert.equal(loaded.length, DEFAULT_AI_BUNDLE_IDS.length);
  assert.ok(loaded.includes("com.openai.chat"));
  assert.ok(loaded.includes("com.anthropic.claudefordesktop"));

  const afterAdd = addAiBundleId(aiWebsitesPath, "com.example.MyAiApp");
  assert.ok(afterAdd.includes("com.example.MyAiApp"));
  // Case-insensitive dedup
  const afterDup = addAiBundleId(aiWebsitesPath, "com.example.myaiapp");
  assert.equal(afterDup.length, afterAdd.length);

  const afterRemove = removeAiBundleId(aiWebsitesPath, "com.example.myaiapp");
  assert.ok(!afterRemove.includes("com.example.MyAiApp"));
  assert.deepEqual(loadAiWebsites(aiWebsitesPath), ["chatgpt.com"]);
});

test("aiBlockService syncs macOS desktop app bundle IDs to LapsService and /aiblock addapp/removeapp/list work", async () => {
  const tmpDir = createTempDir();
  const aiWebsitesPath = path.join(tmpDir, "ai-websites.json");
  const lapsStatePath = path.join(tmpDir, "laps-state.json");
  const devicesPath = path.join(tmpDir, "devices.json");

  const dm = createDeviceManagerService(devicesPath, "UDID-MAC");
  dm.registerOrUpdate("UDID-MAC", { name: "MacBook Pro", model: "MacBookPro18,1" });

  const fakeDeviceCommands = {
    get deviceUUID() {
      return dm.getActiveTargetUDID();
    },
    forDevice() {
      return {
        installProfile: async () => ({
          commandUUID: "cmd-ok",
          requestType: "InstallProfile" as const,
          status: "Acknowledged" as const,
        }),
      } as unknown as DeviceCommands;
    },
  } as unknown as DeviceCommands;

  const bus = new EventBus();
  const lapsService = createLapsService(lapsStatePath, "secret-key", bus);
  const service = createAiBlockService(fakeDeviceCommands, aiWebsitesPath, bus, dm, lapsService);
  const cmd = createAiBlockCommand(service);

  const addReply = await cmd.handler({
    effectiveArgs: ["addapp", "com.custom.ai.desktop"],
  } as unknown as CommandContext);
  const addText = typeof addReply === "string" ? addReply : addReply.text;
  assert.ok(addText.includes("com.custom.ai.desktop"));

  const checkin = lapsService.handleCheckin("secret-key", {
    serial: "C02TEST",
    hostname: "MacBook-Pro",
    adminUser: "sysadmin",
    isTargetAdmin: false,
    targetUser: "blamm01",
    agentVersion: "1.0.0",
  });
  assert.ok(checkin.aiBlock?.bundleIds.includes("com.openai.chat"));
  assert.ok(checkin.aiBlock?.bundleIds.includes("com.custom.ai.desktop"));
  assert.ok(checkin.aiBlock?.websites.includes("chatgpt.com"));
  assert.ok(checkin.aiBlock?.websites.includes("claude.ai"));

  const listReply = await cmd.handler({
    effectiveArgs: ["list"],
  } as unknown as CommandContext);
  const listText = typeof listReply === "string" ? listReply : listReply.text;
  assert.ok(listText.includes("com.custom.ai.desktop"));

  await cmd.handler({
    effectiveArgs: ["removeapp", "com.custom.ai.desktop"],
  } as unknown as CommandContext);
  const checkinAfter = lapsService.handleCheckin("secret-key", {
    serial: "C02TEST",
    hostname: "MacBook-Pro",
    adminUser: "sysadmin",
    isTargetAdmin: false,
    targetUser: "blamm01",
    agentVersion: "1.0.0",
  });
  assert.ok(!checkinAfter.aiBlock?.bundleIds.includes("com.custom.ai.desktop"));
});

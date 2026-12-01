import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDeviceManagerService } from "../src/services/deviceManagerService";
import { createFocusService, type FocusServiceApi } from "../src/services/focusService";
import { DeviceCommands } from "../src/micromdm/deviceCommands";
import { FocusScheduler } from "../src/scheduler/focusScheduler";
import { EventBus } from "../src/events/eventBus";
import { SafeModeServiceApi } from "../src/services/safeModeService";
import { createFocusCommand } from "../src/commands/normal/focus.command";
import { AuthTier, CommandContext } from "../src/types/command.types";

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lost-focus-test-"));
}

function setupTestEnv(tempDir: string) {
  const devicesFile = path.join(tempDir, "devices.json");
  const scheduleFile = path.join(tempDir, "schedule.json");
  const restrictedAppsFile = path.join(tempDir, "restricted-apps.json");
  const focusWebsitesFile = path.join(tempDir, "focus-websites.json");

  fs.writeFileSync(restrictedAppsFile, JSON.stringify({ bundleIds: [] }));
  fs.writeFileSync(focusWebsitesFile, JSON.stringify({ websites: [] }));

  const deviceManager = createDeviceManagerService(devicesFile, "UDID-IPHONE-1");
  deviceManager.registerOrUpdate("UDID-IPHONE-2", { name: "iPhone phụ", model: "iPhone15,2" });
  deviceManager.registerOrUpdate("UDID-MACBOOK", { name: "MacBook Pro", model: "MacBookPro18,1" });

  const calls: { action: "enableLostMode" | "disableLostMode"; udid: string; message?: string }[] = [];

  const mockClient = {} as unknown as import("../src/micromdm/client").MicroMdmClient;
  const baseDeviceCommands = new DeviceCommands(mockClient, () => deviceManager.getActiveTargetUDID());
  const makeMockCmdForUdid = (udid: string) => ({
    deviceUUID: udid,
    installProfile: async () => ({ commandUUID: "1", requestType: "InstallProfile", queuedAt: "" }),
    removeProfile: async () => ({ commandUUID: "2", requestType: "RemoveProfile", queuedAt: "" }),
    enableLostMode: async (_phone: string, message?: string) => {
      calls.push({ action: "enableLostMode", udid, message });
      return { commandUUID: "3", requestType: "EnableLostMode", queuedAt: "" };
    },
    disableLostMode: async () => {
      calls.push({ action: "disableLostMode", udid });
      return { commandUUID: "4", requestType: "DisableLostMode", queuedAt: "" };
    },
  });
  (baseDeviceCommands as unknown as { forDevice: (u: string) => unknown }).forDevice = makeMockCmdForUdid;

  const bus = new EventBus();
  const events: string[] = [];
  bus.subscribe((ev) => {
    events.push(ev.type);
  });

  const safeModeService = {
    isActive: () => false,
  } as unknown as SafeModeServiceApi;

  let focusServiceRef: FocusServiceApi | null = null;
  const scheduler = new FocusScheduler(
    scheduleFile,
    async () => {},
    async () => {},
    async () => {},
    async () => {},
    async (udids) => {
      if (focusServiceRef) await focusServiceRef.lostFocusDeactivate(udids);
    }
  );

  const focusService = createFocusService(
    baseDeviceCommands,
    scheduler,
    restrictedAppsFile,
    focusWebsitesFile,
    safeModeService,
    bus,
    deviceManager
  );
  focusServiceRef = focusService;

  return {
    scheduleFile,
    scheduler,
    focusService,
    calls,
    events,
    deviceManager,
  };
}

test("enableLostFocus locks only phones (excludes Mac), disallows break, and unlocks only when session finishes", async () => {
  const tempDir = createTempDir();
  try {
    const { scheduler, focusService, calls, events } = setupTestEnv(tempDir);

    const result = await focusService.enableLostFocus(30 * 60 * 1000);
    assert.equal(result.deviceNames.length, 2);
    assert.deepEqual(
      calls.filter((c) => c.action === "enableLostMode").map((c) => c.udid).sort(),
      ["UDID-IPHONE-1", "UDID-IPHONE-2"]
    );
    assert.ok(!calls.some((c) => c.udid === "UDID-MACBOOK"), "Mac must not be put into Lost Mode");
    assert.ok(events.includes("focus.lost.enabled"));

    const status = focusService.status();
    assert.equal(status.lostFocus?.active, true);
    assert.equal(status.lostFocus?.deviceUdids.length, 2);

    // Cannot break while Lost Focus is active
    await assert.rejects(() => focusService.breakFocus(15 * 60 * 1000), /không có break/i);

    // Cannot start another Lost Focus session while one is active
    await assert.rejects(() => focusService.enableLostFocus(10 * 60 * 1000), /đang chạy/i);

    // Regular /focus off or cancel must NOT unlock Lost Mode
    await focusService.cancel();
    assert.equal(calls.filter((c) => c.action === "disableLostMode").length, 0);
    assert.equal(focusService.status().lostFocus?.active, true);

    // Before endAt, expireLostFocusIfDue does NOT unlock
    await scheduler.expireLostFocusIfDue(new Date(Date.now() + 5 * 60 * 1000));
    assert.equal(calls.filter((c) => c.action === "disableLostMode").length, 0);

    // After endAt, expireLostFocusIfDue unlocks all locked phones
    await scheduler.expireLostFocusIfDue(new Date(Date.now() + 31 * 60 * 1000));
    assert.deepEqual(
      calls.filter((c) => c.action === "disableLostMode").map((c) => c.udid).sort(),
      ["UDID-IPHONE-1", "UDID-IPHONE-2"]
    );
    assert.equal(focusService.status().lostFocus?.active, false);
    assert.ok(events.includes("focus.lost.disabled"));

    scheduler.stop();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("/focus lost command rejects early off/cancel/break and activates Lost Mode on duration", async () => {
  const tempDir = createTempDir();
  try {
    const { scheduler, focusService, calls } = setupTestEnv(tempDir);
    const cmd = createFocusCommand(focusService);

    const makeCtx = (args: string[]): CommandContext =>
      ({
        message: {
          messageId: 1,
          chatId: 1,
          telegramId: 123,
          text: `/focus ${args.join(" ")}`,
          date: new Date(),
        },
        parsed: { command: "focus", args },
        commandName: "focus",
        rawArgs: args,
        effectiveArgs: args,
        tier: AuthTier.Normal,
        progress: async () => {},
      }) as unknown as CommandContext;

    await assert.rejects(() => cmd.handler(makeCtx(["lost", "off"])), /không có break/i);
    await assert.rejects(() => cmd.handler(makeCtx(["lost", "cancel"])), /không có break/i);
    await assert.rejects(() => cmd.handler(makeCtx(["lost", "break"])), /không có break/i);

    const reply = String(await cmd.handler(makeCtx(["lost", "15m"])));
    assert.match(reply, /Focus Lost Mode đã BẬT/);
    assert.match(reply, /Không có break/);
    assert.equal(calls.filter((c) => c.action === "enableLostMode").length, 2);

    const statusReply = String(await cmd.handler(makeCtx(["lost", "status"])));
    assert.match(statusReply, /Focus Lost Mode đang BẬT trên 2 điện thoại/);

    scheduler.stop();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Lost Focus session persists across scheduler restart and unlocks when expired", async () => {
  const tempDir = createTempDir();
  try {
    const { scheduleFile, scheduler, focusService } = setupTestEnv(tempDir);
    await focusService.enableLostFocus(10 * 60 * 1000);
    scheduler.stop();

    const unlocked: string[][] = [];
    const restarted = new FocusScheduler(
      scheduleFile,
      async () => {},
      async () => {},
      async () => {},
      async () => {},
      async (udids) => {
        unlocked.push(udids);
      }
    );
    assert.equal(restarted.getLostFocusStatus().active, true);
    await restarted.expireLostFocusIfDue(new Date(Date.now() + 11 * 60 * 1000));
    assert.equal(unlocked.length, 1);
    assert.deepEqual(unlocked[0].sort(), ["UDID-IPHONE-1", "UDID-IPHONE-2"]);
    assert.equal(restarted.getLostFocusStatus().active, false);
    restarted.stop();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

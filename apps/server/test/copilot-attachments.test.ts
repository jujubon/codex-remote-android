import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { copilotAttachments } from "../src/copilot-attachments.js";
import { CopilotCompanion } from "../src/copilot.js";

const file = { name: "notes.md", data: Buffer.from("hello 你好").toString("base64") };

it("accepts only bounded inline data and infers the content type without trusting paths or MIME types", () => {
  const image = { name: "photo.jpg", data: Buffer.from([255, 216, 255, 224]).toString("base64") };
  const pdf = { name: "report.pdf", data: Buffer.from("%PDF-1.7").toString("base64") };
  const result = copilotAttachments([{ ...file, type: "file", path: "ignore", mimeType: "image/png" }, image, pdf]);
  expect(result?.blobs[0]).toEqual({ type: "blob", displayName: file.name, data: file.data, mimeType: "text/plain" });
  expect(result?.blobs.map(item => item.mimeType)).toEqual(["text/plain", "image/jpeg", "application/pdf"]);
  for (const input of [null, [], {}, [null], Array(7).fill(file), [{ ...file, name: "../file" }],
    [{ ...file, data: "not valid!" }], [{ ...file, data: "AA==" }], [{ name: "file", path: "local" }]]) {
    expect(() => copilotAttachments(input)).toThrow();
  }
  const largeFile = { ...file, data: Buffer.alloc(2 * 1024 * 1024, 65).toString("base64") };
  expect(() => copilotAttachments(Array(6).fill(largeFile))).toThrow("10 MB");
});

it("sends one attachment-only turn to the SDK and handles lost receipts without storing file bytes in history", async () => {
  const root = await mkdtemp(join(tmpdir(), "copilot-chat-test-"));
  const host = await CopilotCompanion.open(root);
  const sendAndWait = vi.fn(async () => ({ data: { content: "OK" } }));
  const fakeSession = { on: vi.fn(), sendAndWait, disconnect: async () => {}, setModel: async () => {} };
  const api = Object.assign(host, {
    requireAccount: async () => ({ login: "demo", token: "fixture" }),
    runtime: async () => ({ createSession: async () => fakeSession, resumeSession: async () => fakeSession }),
  }) as unknown as { send(input: object): Promise<{ id: string }>; active?: { task: Promise<void> } };
  const body = { id: randomUUID(), login: "demo", attachments: [file] };
  try {
    await expect(api.send({ ...body, login: "other" })).rejects.toThrow("账号");
    const receipt = await api.send(body);
    expect(JSON.stringify(receipt)).not.toContain("attachmentHash");
    await api.active?.task;
    expect(sendAndWait).toHaveBeenCalledWith(expect.objectContaining({
      prompt: expect.any(String), attachments: copilotAttachments([file])?.blobs,
    }), 180_000);
    expect((await api.send(body)).id).toBe(body.id);
    expect(sendAndWait).toHaveBeenCalledTimes(1);
    await expect(api.send({ ...body, attachments: [{ ...file, data: "YWJj" }] })).rejects.toThrow("编号");
    await api.send({ ...body, threadId: body.id, id: randomUUID(), text: "second" });
    await api.active?.task;
    expect(sendAndWait).toHaveBeenCalledTimes(2);
    const history = await readFile(join(root, "threads.json"), "utf8");
    expect(history).toContain(file.name);
    expect(history).not.toContain(file.data);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

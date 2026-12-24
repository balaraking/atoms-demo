import { describe, expect, it } from "vitest";

import { parseSSEStream } from "./sse";

function makeResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream);
}

async function collect(chunks: string[]): Promise<any[]> {
  const frames: any[] = [];
  for await (const frame of parseSSEStream(makeResponse(chunks))) {
    frames.push(frame);
  }
  return frames;
}

describe("parseSSEStream", () => {
  it("按 \\n\\n 分帧并解析 data JSON", async () => {
    const frames = await collect([
      'data: {"type":"RUN_STARTED","runId":"r1"}\n\n',
      'data: {"type":"TEXT_MESSAGE_START","messageId":"m1"}\n\n',
    ]);
    expect(frames).toEqual([
      { type: "RUN_STARTED", runId: "r1" },
      { type: "TEXT_MESSAGE_START", messageId: "m1" },
    ]);
  });

  it("忽略心跳注释行（: ping）", async () => {
    const frames = await collect([
      ": ping\n\n",
      'data: {"type":"A"}\n\n',
      ": ping\n\n",
      'data: {"type":"B"}\n\n',
    ]);
    expect(frames.map((f) => f.type)).toEqual(["A", "B"]);
  });

  it("跨 chunk 断裂的帧能拼回", async () => {
    const frames = await collect([
      'data: {"type":"RUN_STA',
      'RTED","runId":"r1"}\n',
      '\ndata: {"type":"B"}\n\n',
    ]);
    expect(frames).toEqual([
      { type: "RUN_STARTED", runId: "r1" },
      { type: "B" },
    ]);
  });

  it("多帧挤在一个 chunk 里也能拆开", async () => {
    const frames = await collect([
      'data: {"type":"A"}\n\ndata: {"type":"B"}\n\ndata: {"type":"C"}\n\n',
    ]);
    expect(frames.map((f) => f.type)).toEqual(["A", "B", "C"]);
  });

  it("结尾残缺帧（无终止空行）被丢弃，不抛异常", async () => {
    const frames = await collect(['data: {"type":"A"}\n\ndata: {"type":"BROKEN']);
    expect(frames.map((f) => f.type)).toEqual(["A"]);
  });

  it("非 JSON 的 data 行被跳过", async () => {
    const frames = await collect(["data: not-json\n\n" + 'data: {"type":"OK"}\n\n']);
    expect(frames.map((f) => f.type)).toEqual(["OK"]);
  });
});

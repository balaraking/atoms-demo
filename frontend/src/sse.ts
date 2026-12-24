/**
 * POST SSE 流解析：按空行分帧、忽略注释行、取 data: JSON。
 * POST 流无法用 EventSource，fetch + ReadableStream 手写。
 */
export async function* parseSSEStream(
  response: Response,
): AsyncGenerator<Record<string, any>, void, unknown> {
  if (!response.body) {
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      let sep: number;
      // 帧以空行（\n\n，兼容 \r\n\r\n）分隔
      while ((sep = buffer.indexOf("\n\n")) !== -1) {
        const rawFrame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const frame = parseFrame(rawFrame);
        if (frame !== undefined) {
          yield frame;
        }
      }
    }
    // 流结束：残缺帧（无终止空行）按规范丢弃
  } finally {
    reader.releaseLock();
  }
}

function parseFrame(rawFrame: string): Record<string, any> | undefined {
  // 一个事件块里可能有多行；只取 data: 行（注释行 `: xxx` 忽略）
  const dataLines: string[] = [];
  for (const line of rawFrame.split("\n")) {
    const trimmed = line.replace(/\r$/, "");
    if (trimmed.startsWith("data:")) {
      dataLines.push(trimmed.slice(5).replace(/^ /, ""));
    }
  }
  if (dataLines.length === 0) {
    return undefined;
  }
  const payload = dataLines.join("\n");
  try {
    const parsed = JSON.parse(payload);
    if (parsed && typeof parsed === "object") {
      return parsed;
    }
    return undefined;
  } catch {
    return undefined; // 非 JSON data 行跳过
  }
}

/** 聊天区用的轻量 Markdown 渲染（无第三方依赖）。
 *
 * 只覆盖助手输出会出现的子集：标题、粗体、行内代码、无序/有序列表、围栏代码块、
 * 段落。先整体转义再做替换——模型输出里的 HTML 一律按文本显示，不会被浏览器执行。
 */

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const MENTION_CANONICAL: Record<string, string> = {
  mike: "Mike",
  emma: "Emma",
  bob: "Bob",
  alex: "Alex",
  david: "David",
  sarah: "Sarah",
  adrian: "Adrian",
  iris: "Iris",
};

const MENTION_RE =
  /(^|[\s（(\[【,，。；;：:、!！?？])@\s?(Mike|Emma|Bob|Alex|David|Sarah|Adrian|Iris)(?![A-Za-z0-9_])/gi;

function formatProseInline(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(MENTION_RE, (_m, prefix: string, rawName: string) => {
      const canonical = MENTION_CANONICAL[rawName.toLowerCase()] || rawName;
      return `${prefix}<span class="atoms-mention">@ ${canonical}</span>`;
    });
}

function inline(s: string): string {
  // 先拆分行内代码，避免把代码中的 `@alex` 或 `**foo**` 误转义为标签
  const segments = s.split(/(`[^`]+`)/g);
  return segments
    .map((seg) => {
      if (seg.startsWith("`") && seg.endsWith("`") && seg.length >= 2) {
        return `<code>${seg.slice(1, -1)}</code>`;
      }
      return formatProseInline(seg);
    })
    .join("");
}

/** 把文本按行组装成块级元素（s 必须已转义）。 */
function blocks(s: string): string {
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  let para: string[] = [];
  const closePara = () => {
    if (para.length) out.push(`<p>${para.join("<br>")}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const raw of s.split("\n")) {
    const line = raw.trimEnd();
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const ul = /^[-*]\s+(.*)$/.exec(line);
    const ol = /^\d+[.)]\s+(.*)$/.exec(line);
    if (h) {
      // # 与 ## 都当作小节标题（聊天区很窄，不放大字号）
      const level = h[1].length === 1 ? 2 : Math.min(h[1].length, 3);
      closePara();
      closeList();
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
    } else if (ul || ol) {
      closePara();
      const want = ul ? "ul" : "ol";
      if (list !== want) {
        closeList();
        out.push(`<${want}>`);
        list = want;
      }
      out.push(`<li>${inline((ul || ol)![1])}</li>`);
    } else if (line.trim() === "") {
      closePara();
      closeList();
    } else {
      closeList();
      para.push(inline(line));
    }
  }
  closePara();
  closeList();
  return out.join("");
}

export function renderMarkdown(text: string): string {
  const out: string[] = [];
  const parts = text.split("```");
  // 偶数下标是普通文本；奇数下标是围栏代码块（首行可能是语言名）
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      const code = parts[i].replace(/^[a-zA-Z0-9_-]*\r?\n/, "").replace(/\n$/, "");
      out.push(`<pre><code>${escapeHtml(code)}</code></pre>`);
    } else {
      out.push(blocks(escapeHtml(parts[i])));
    }
  }
  return out.join("");
}

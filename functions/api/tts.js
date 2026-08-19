const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const BASE_URL = "speech.platform.bing.com/consumer/speech/synthesize/readaloud";
const DEFAULT_CHROMIUM_VERSION = "143.0.3650.75";
const MAX_TEXT_LENGTH = 3000;
const REQUEST_TIMEOUT_MS = 45_000;

export async function onRequestPost(context) {
  let payload;
  try {
    payload = await context.request.json();
  } catch {
    return json({ error: "请求体必须是 JSON。" }, 400);
  }

  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  const voice = typeof payload.voice === "string" ? payload.voice.trim() : "";
  const rate = normalizeProsodyValue(payload.rate, "+0%", /^[+-]\d{1,3}%$/);
  const volume = normalizeProsodyValue(payload.volume, "+0%", /^[+-]\d{1,3}%$/);
  const pitch = normalizeProsodyValue(payload.pitch, "+0Hz", /^[+-]\d{1,3}Hz$/);

  if (!text) return json({ error: "请输入要转换的文字。" }, 400);
  if (text.length > MAX_TEXT_LENGTH) {
    return json({ error: `单次最多支持 ${MAX_TEXT_LENGTH} 个字符。` }, 413);
  }
  if (!/^[A-Za-z]{2,3}-[A-Za-z]{2,4}-[A-Za-z0-9]+Neural$/.test(voice)) {
    return json({ error: "声音参数无效。" }, 400);
  }

  try {
    const result = await synthesize({
      text,
      voice,
      rate,
      volume,
      pitch,
      chromiumVersion: context.env.EDGE_TTS_CHROMIUM_VERSION || DEFAULT_CHROMIUM_VERSION,
    });
    return json({ audio: bytesToBase64(result.audio), subtitle: result.subtitle });
  } catch (error) {
    console.error("Edge TTS synthesis failed", error);
    return json(
      {
        error: "语音服务暂时不可用。请稍后重试。",
        detail: error instanceof Error ? error.message : "Unknown upstream error",
      },
      502,
    );
  }
}

function normalizeProsodyValue(value, fallback, pattern) {
  return typeof value === "string" && pattern.test(value) ? value : fallback;
}

async function synthesize({ text, voice, rate, volume, pitch, chromiumVersion }) {
  const connectionId = crypto.randomUUID().replaceAll("-", "").toUpperCase();
  const secMsGec = await generateSecMsGec();
  // Workers 通过 HTTPS fetch 加 Upgrade: websocket 建立远程 WebSocket；fetch(wss://...) 会被运行时拒绝。
  const url = new URL(`https://${BASE_URL}/edge/v1`);
  url.searchParams.set("TrustedClientToken", TRUSTED_CLIENT_TOKEN);
  url.searchParams.set("ConnectionId", connectionId);
  url.searchParams.set("Sec-MS-GEC", secMsGec);
  url.searchParams.set("Sec-MS-GEC-Version", `1-${chromiumVersion}`);

  const chromiumMajor = chromiumVersion.split(".", 1)[0];
  const upstream = await fetch(url, {
    headers: {
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromiumMajor}.0.0.0 Safari/537.36 Edg/${chromiumMajor}.0.0.0`,
      "Accept-Language": "en-US,en;q=0.9",
      "Accept-Encoding": "gzip, deflate, br, zstd",
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
      Cookie: `muid=${randomHex(16)};`,
    },
  });

  if (!upstream.webSocket) {
    throw new Error(`上游 WebSocket 握手被拒绝（HTTP ${upstream.status}）。`);
  }

  const ws = upstream.webSocket;
  ws.binaryType = "arraybuffer";
  ws.accept();

  const audioChunks = [];
  const subtitle = [];
  let done;
  let fail;
  const completed = new Promise((resolve, reject) => {
    done = resolve;
    fail = reject;
  });
  const timeout = setTimeout(() => fail(new Error("上游语音服务响应超时。")), REQUEST_TIMEOUT_MS);
  let settled = false;

  const settle = (callback, value) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    callback(value);
  };

  ws.addEventListener("message", async (event) => {
    try {
      if (typeof event.data === "string") {
        const { path, body } = splitTextFrame(event.data);
        if (path === "audio.metadata") {
          const metadata = JSON.parse(body);
          for (const item of metadata.Metadata || []) {
            if (item.Type === "WordBoundary" && item.Data) {
              subtitle.push({
                Offset: item.Data.Offset,
                Duration: item.Data.Duration,
                text: item.Data.text?.Text || "",
              });
            }
          }
        } else if (path === "turn.end") {
          settle(done);
          ws.close(1000, "turn completed");
        }
        return;
      }

      const frame = event.data instanceof ArrayBuffer ? event.data : await event.data.arrayBuffer();
      const audio = extractAudioFrame(new Uint8Array(frame));
      if (audio) audioChunks.push(audio);
    } catch (error) {
      settle(fail, error);
      ws.close(1011, "frame parse failed");
    }
  });

  ws.addEventListener("error", () => {
    settle(fail, new Error("上游 WebSocket 连接错误。"));
  });

  ws.addEventListener("close", (event) => {
    if (!settled) {
      settle(fail, new Error(`上游连接意外关闭（${event.code || 1006}）。`));
    }
  });

  ws.send(createSpeechConfig());
  ws.send(createSsml({ text, voice, rate, volume, pitch }));
  await completed;

  if (!audioChunks.length) throw new Error("上游未返回音频数据。");
  return { audio: concatBytes(audioChunks), subtitle };
}

function createSpeechConfig() {
  return [
    `X-Timestamp:${edgeTimestamp()}`,
    "Content-Type:application/json; charset=utf-8",
    "Path:speech.config",
    "",
    JSON.stringify({
      context: {
        synthesis: {
          audio: {
            metadataoptions: { sentenceBoundaryEnabled: false, wordBoundaryEnabled: true },
            outputFormat: "audio-24khz-48kbitrate-mono-mp3",
          },
        },
      },
    }),
  ].join("\r\n");
}

function createSsml({ text, voice, rate, volume, pitch }) {
  return [
    `X-RequestId:${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`,
    "Content-Type:application/ssml+xml",
    `X-Timestamp:${edgeTimestamp()}Z`,
    "Path:ssml",
    "",
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${voice}'><prosody rate='${rate}' volume='${volume}' pitch='${pitch}'>${escapeXml(text)}</prosody></voice></speak>`,
  ].join("\r\n");
}

function splitTextFrame(frame) {
  const separator = "\r\n\r\n";
  const index = frame.indexOf(separator);
  const headers = index === -1 ? frame : frame.slice(0, index);
  const body = index === -1 ? "" : frame.slice(index + separator.length);
  const path = headers
    .split("\r\n")
    .map((line) => line.split(":", 2))
    .find(([key]) => key.trim().toLowerCase() === "path")?.[1]
    ?.trim();
  return { path, body };
}

function extractAudioFrame(frame) {
  if (frame.byteLength < 2) return null;
  const headerLength = (frame[0] << 8) | frame[1];
  if (headerLength + 2 > frame.byteLength) throw new Error("收到格式错误的音频帧。");
  const headers = new TextDecoder().decode(frame.slice(2, headerLength + 2));
  const path = headers
    .split("\r\n")
    .map((line) => line.split(":", 2))
    .find(([key]) => key.trim().toLowerCase() === "path")?.[1]
    ?.trim();
  const contentType = headers
    .split("\r\n")
    .map((line) => line.split(":", 2))
    .find(([key]) => key.trim().toLowerCase() === "content-type")?.[1]
    ?.trim();
  if (path !== "audio" || contentType !== "audio/mpeg") return null;
  return frame.slice(headerLength + 2);
}

async function generateSecMsGec() {
  const windowsEpochSeconds = 11_644_473_600;
  let seconds = Math.floor(Date.now() / 1000) + windowsEpochSeconds;
  seconds -= seconds % 300;
  const raw = new TextEncoder().encode(`${seconds * 10_000_000}${TRUSTED_CLIENT_TOKEN}`);
  const hash = await crypto.subtle.digest("SHA-256", raw);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function edgeTimestamp() {
  return new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
}

function escapeXml(value) {
  return value.replace(/[<>&'"]/g, (character) => ({
    "<": "&lt;",
    ">": "&gt;",
    "&": "&amp;",
    "'": "&apos;",
    '"': "&quot;",
  })[character]);
}

function randomHex(byteCount) {
  const bytes = crypto.getRandomValues(new Uint8Array(byteCount));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function concatBytes(chunks) {
  const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function bytesToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = "";
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

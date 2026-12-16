const MODEL_ID = "Xenova/paraphrase-multilingual-MiniLM-L12-v2";
const CACHE_LIMIT = 1200;
let extractorPromise = null;
let extractor = null;
let cache = new Map();
let cacheGeneration = 0;

function setStatus(message) {
  const node = document.getElementById("semanticMemoryStatus");
  if (node) node.textContent = message;
}

async function loadExtractor() {
  if (extractor) return extractor;
  if (extractorPromise) return extractorPromise;

  extractorPromise = (async () => {
    setStatus("Loading the local inference engine…");
    const { env, pipeline } = await import(
      "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2"
    );

    env.useBrowserCache = true;
    env.useWasmCache = true;
    env.cacheKey = "jarvis-private-semantic-v1";
    env.backends.onnx.wasm.numThreads = 1;

    const pipe = await pipeline("feature-extraction", MODEL_ID, {
      device: "wasm",
      dtype: "q8",
      progress_callback(event) {
        if (!event || typeof event !== "object") return;
        if (event.status === "progress") {
          const percent = Number.isFinite(event.progress)
            ? Math.round(event.progress)
            : 0;
          setStatus("Downloading private model assets… " + percent + "%");
        } else if (event.status === "done") {
          setStatus("Model asset ready: " + String(event.file || "cached"));
        } else if (event.status === "initiate") {
          setStatus("Preparing " + String(event.file || "model asset") + "…");
        }
      }
    });

    extractor = pipe;
    setStatus("Private semantic model loaded on this device.");
    return pipe;
  })();

  try {
    return await extractorPromise;
  } catch (error) {
    extractorPromise = null;
    extractor = null;
    setStatus("Model load failed. Keyword search remains available: " + (error?.message || error));
    throw error;
  }
}

async function cacheKeyFor(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}

function vectorFromOutput(output, index) {
  const rows = typeof output?.tolist === "function" ? output.tolist() : output;
  let row = Array.isArray(rows) ? rows[index] : null;
  if (row && Array.isArray(row[0])) row = row[0];
  if (!Array.isArray(row) && ArrayBuffer.isView(row)) row = Array.from(row);
  if (!Array.isArray(row) || !row.length) {
    throw new Error("The embedding model returned an unexpected tensor shape.");
  }
  return Float32Array.from(row, Number);
}

async function embedBatch(texts) {
  const pipe = await loadExtractor();
  const output = await pipe(texts, { pooling: "mean", normalize: true });
  return texts.map((_, index) => vectorFromOutput(output, index));
}

async function getEmbedding(text) {
  const key = await cacheKeyFor(text);
  const cached = cache.get(key);
  if (cached) return cached;

  const [vector] = await embedBatch([String(text || "")]);
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, vector);
  return vector;
}

function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  if (!aa || !bb) return 0;
  return dot / Math.sqrt(aa * bb);
}

async function rank(query, records) {
  if (!Array.isArray(records) || !records.length) return [];
  const generation = cacheGeneration;
  const queryVector = await getEmbedding(query);
  if (generation !== cacheGeneration) return [];
  const scores = new Array(records.length).fill(0);

  for (let start = 0; start < records.length; start += 8) {
    const batch = records.slice(start, start + 8);
    const missing = [];
    const missingIndexes = [];
    const vectors = new Array(batch.length);

    for (let i = 0; i < batch.length; i += 1) {
      const record = batch[i];
      const text = String(record.title || "") + ". " + String(record.content || "");
      const key = await cacheKeyFor(text);
      const cached = cache.get(key);
      if (cached) {
        vectors[i] = cached;
      } else {
        missing.push(text);
        missingIndexes.push({ batchIndex: i, key });
      }
    }

    if (missing.length) {
      const generated = await embedBatch(missing);
      if (generation !== cacheGeneration) return [];
      for (let i = 0; i < generated.length; i += 1) {
        const { batchIndex, key } = missingIndexes[i];
        const vector = generated[i];
        vectors[batchIndex] = vector;
        if (cache.size >= CACHE_LIMIT) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, vector);
      }
    }

    if (generation !== cacheGeneration) return [];
    for (let i = 0; i < batch.length; i += 1) {
      scores[start + i] = cosineSimilarity(queryVector, vectors[i]);
    }

    setStatus("Private semantic search indexed " + Math.min(start + batch.length, records.length) + " / " + records.length + " memories.");
    await new Promise(resolve => setTimeout(resolve, 0));
  }

  setStatus("Private semantic search ready. Embeddings remain in device memory.");
  return scores;
}

function clear() {
  cacheGeneration += 1;
  cache.clear();
}

window.jarvisSemanticMemory = {
  load: loadExtractor,
  rank,
  clear,
  isLoaded: () => Boolean(extractor)
};

// Finds visible vehicle damage in a photo. Everything runs in this browser, so the photo is never uploaded.
// Model: YOLO11m trained on the CarDD dataset plus undamaged cars. See models/README.md for credits and license.
(() => {
  const runtimeBase = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
  const runtimeIntegrity = "sha384-epp8GDQUoLKx5qHa6SoDHKv7fSHILsEYk4uEsHdPRBztXEIVWCe/lhhrQJUBMZcf";
  const localModel = "models/vehicle-damage.onnx";
  // Pages opened straight from a folder may not read local files, so they download this same exact model.
  const onlineModel = "https://huggingface.co/sosa123454321/cekicin-damage-yolo11m-neg-onnx/resolve/ee27c2556a5c873ce2ff959eb7e491bad60c23a8/model_quant.onnx";
  const modelChecksum = "8ce4fd14a2bdfde54dda0aab3ebc1f8b58e23ce1f5d6429337e4675338b4e75c";
  const inputSize = 640;
  const sureScore = 0.4;
  // Lamps and tires need a higher score because the model often mistakes undamaged ones.
  const damageTypes = [
    { label: "Dent", minimum: 0.1 },
    { label: "Scratch", minimum: 0.1 },
    { label: "Crack", minimum: 0.1 },
    { label: "Broken glass", minimum: 0.1 },
    { label: "Broken light", minimum: 0.6 },
    { label: "Flat tire", minimum: 0.6 },
  ];
  let detectorLoading = null;

  function loadRuntime() {
    if (window.ort) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = runtimeBase + "ort.wasm.min.js";
      script.integrity = runtimeIntegrity;
      script.crossOrigin = "anonymous";
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error("The AI library could not load.")); };
      document.head.append(script);
    });
  }

  async function downloadModel(onProgress) {
    let response = null;
    if (location.protocol !== "file:") {
      response = await fetch(localModel).catch(() => null);
    }
    if (!response?.ok) response = await fetch(onlineModel);
    if (!response.ok) throw new Error("The damage model could not be downloaded.");
    const total = Number(response.headers.get("content-length")) || 20581635;
    const chunks = [];
    let received = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      onProgress(`Downloading the AI model (first time only)… ${Math.min(100, Math.round((received / total) * 100))}%`);
    }
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    // Make sure this is exactly the model we tested. Browsers offer this check on secure pages only.
    if (window.crypto?.subtle) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const checksum = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
      if (checksum !== modelChecksum) throw new Error("The damage model file is not the expected version.");
    }
    return bytes;
  }

  // Load once, then reuse it for every photo. A failed load can be tried again.
  function getDetector(onProgress) {
    detectorLoading ||= (async () => {
      onProgress("Preparing the AI…");
      await loadRuntime();
      ort.env.wasm.wasmPaths = runtimeBase;
      ort.env.wasm.numThreads = 1;
      const model = await downloadModel(onProgress);
      onProgress("Starting the AI…");
      return ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
    })().catch((error) => {
      detectorLoading = null;
      throw error;
    });
    return detectorLoading;
  }

  function overlap(a, b) {
    const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    if (width <= 0 || height <= 0) return 0;
    const shared = width * height;
    return shared / (a.width * a.height + b.width * b.height - shared);
  }

  // Returns damage boxes measured in the canvas's own pixels.
  async function detect(canvas, onProgress = () => {}) {
    const detector = await getDetector(onProgress);
    onProgress("Checking the photo for damage…");
    // Give the browser a moment to show that message before the heavy work starts.
    await new Promise((resolve) => setTimeout(resolve, 60));

    // The model expects a square picture, so fill the empty edges with gray.
    const scale = Math.min(inputSize / canvas.width, inputSize / canvas.height);
    const width = Math.round(canvas.width * scale), height = Math.round(canvas.height * scale);
    const left = Math.floor((inputSize - width) / 2), top = Math.floor((inputSize - height) / 2);
    const square = document.createElement("canvas");
    square.width = square.height = inputSize;
    const context = square.getContext("2d", { willReadFrequently: true });
    context.fillStyle = "rgb(114,114,114)";
    context.fillRect(0, 0, inputSize, inputSize);
    context.drawImage(canvas, left, top, width, height);
    const pixels = context.getImageData(0, 0, inputSize, inputSize).data;
    const count = inputSize * inputSize;
    const input = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      input[i] = pixels[i * 4] / 255;
      input[i + count] = pixels[i * 4 + 1] / 255;
      input[i + count * 2] = pixels[i * 4 + 2] / 255;
    }
    const result = await detector.run({ [detector.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, inputSize, inputSize]) });
    const { data, dims } = result[detector.outputNames[0]];
    const boxes = dims[2];

    const found = [];
    for (let i = 0; i < boxes; i++) {
      let type = 0;
      for (let t = 1; t < damageTypes.length; t++) if (data[(4 + t) * boxes + i] > data[(4 + type) * boxes + i]) type = t;
      const score = data[(4 + type) * boxes + i];
      if (score < damageTypes[type].minimum) continue;
      const boxWidth = data[2 * boxes + i], boxHeight = data[3 * boxes + i];
      const x = Math.max(0, (data[i] - boxWidth / 2 - left) / scale);
      const y = Math.max(0, (data[boxes + i] - boxHeight / 2 - top) / scale);
      found.push({
        type,
        label: damageTypes[type].label,
        score,
        sure: score >= sureScore,
        x,
        y,
        width: Math.min(canvas.width - x, boxWidth / scale),
        height: Math.min(canvas.height - y, boxHeight / scale),
      });
    }
    // Many boxes cover the same spot; keep only the best one for each.
    const kept = [];
    found.sort((a, b) => b.score - a.score).forEach((box) => {
      if (kept.length < 10 && !kept.some((other) => other.type === box.type && overlap(other, box) > 0.45)) kept.push(box);
    });
    return kept;
  }

  // Draw numbered boxes so each one can be matched with the list beside it.
  function drawBoxes(canvas, photo, findings) {
    const context = canvas.getContext("2d");
    context.drawImage(photo, 0, 0, canvas.width, canvas.height);
    const unit = Math.max(canvas.width, canvas.height) / 100;
    context.font = `600 ${Math.round(unit * 2.6)}px sans-serif`;
    context.textBaseline = "middle";
    findings.forEach((box) => {
      const color = box.sure ? "#e02d3c" : "#c27803";
      context.lineWidth = Math.max(2, unit * 0.45);
      context.strokeStyle = color;
      context.strokeRect(box.x, box.y, box.width, box.height);
      const text = `${box.number}. ${box.label}`;
      const labelWidth = context.measureText(text).width + unit * 2, labelHeight = unit * 4;
      const labelX = Math.max(0, Math.min(box.x, canvas.width - labelWidth));
      const labelY = Math.max(0, box.y - labelHeight);
      context.fillStyle = color;
      context.fillRect(labelX, labelY, labelWidth, labelHeight);
      context.fillStyle = "#fff";
      context.fillText(text, labelX + unit, labelY + labelHeight / 2);
    });
  }

  window.FleetwiseDamage = { detect, drawBoxes };
})();

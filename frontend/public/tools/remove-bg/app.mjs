import { FilesetResolver, ImageSegmenter } from "/vendor/mediapipe/tasks-vision/1.2.3/vision_bundle.mjs";

const MODEL_URL = "/tools/remove-bg/models/selfie_segmenter.tflite";
const WASM_URL = "/vendor/mediapipe/tasks-vision/1.2.3/wasm";
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_EDGE = 2200;
const MAX_PIXELS = 5_000_000;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const fileInput = document.querySelector("#file-input");
const dropzone = document.querySelector("#dropzone");
const selectButton = document.querySelector("#select-button");
const clearButton = document.querySelector("#clear-button");
const processButton = document.querySelector("#process-button");
const downloadButton = document.querySelector("#download-button");
const fileSummary = document.querySelector("#file-summary");
const fileName = document.querySelector("#file-name");
const fileDetails = document.querySelector("#file-details");
const previewGrid = document.querySelector("#preview-grid");
const originalPreview = document.querySelector("#original-preview");
const resultCanvas = document.querySelector("#result-canvas");
const emptyResult = document.querySelector("#empty-result");
const controls = document.querySelector("#controls");
const edgeSlider = document.querySelector("#edge-slider");
const edgeValue = document.querySelector("#edge-value");
const status = document.querySelector("#status");

let selectedFile = null;
let imageUrl = null;
let segmenterPromise = null;
let confidenceData = null;
let categoryData = null;
let maskWidth = 0;
let maskHeight = 0;
let sourcePixels = null;
let resultAvailable = false;

function setStatus(message, state = "") {
  status.textContent = message;
  status.dataset.state = state;
}

function formatSize(bytes) {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} Ko`
    : `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

function resetResult() {
  confidenceData = null;
  categoryData = null;
  sourcePixels = null;
  resultAvailable = false;
  downloadButton.disabled = true;
  controls.hidden = true;
  emptyResult.hidden = false;
  const context = resultCanvas.getContext("2d");
  context.clearRect(0, 0, resultCanvas.width, resultCanvas.height);
}

function resetFile() {
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  imageUrl = null;
  selectedFile = null;
  originalPreview.removeAttribute("src");
  fileInput.value = "";
  fileSummary.hidden = true;
  previewGrid.hidden = true;
  processButton.disabled = true;
  resetResult();
  setStatus("Choisissez une image pour commencer.");
}

function setBusy(isBusy, label = "") {
  processButton.disabled = isBusy || !selectedFile;
  selectButton.disabled = isBusy;
  clearButton.disabled = isBusy;
  processButton.innerHTML = isBusy
    ? `<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> ${label || "Traitement…"}`
    : '<i class="fa-solid fa-scissors" aria-hidden="true"></i> Supprimer l’arrière-plan';
}

function validateFile(file) {
  if (!file) return "Sélectionnez une image.";
  if (!ALLOWED_TYPES.has(file.type)) return "Format non pris en charge. Choisissez un fichier JPG, PNG ou WebP.";
  if (file.size > MAX_FILE_BYTES) return "Le fichier dépasse la limite de 20 Mo.";
  if (file.size === 0) return "Le fichier est vide.";
  return "";
}

async function chooseFile(file) {
  const validationError = validateFile(file);
  if (validationError) {
    setStatus(validationError, "error");
    return;
  }

  resetResult();
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  selectedFile = file;
  imageUrl = URL.createObjectURL(file);
  originalPreview.src = imageUrl;
  fileName.textContent = file.name;
  fileDetails.textContent = `${formatSize(file.size)} · ${file.type.replace("image/", "").toUpperCase()}`;
  fileSummary.hidden = false;
  previewGrid.hidden = false;
  processButton.disabled = true;
  setStatus("Lecture de l’image…");

  try {
    await originalPreview.decode();
    if (!originalPreview.naturalWidth || !originalPreview.naturalHeight) throw new Error("Dimensions d’image invalides.");
    processButton.disabled = false;
    setStatus(`${originalPreview.naturalWidth} × ${originalPreview.naturalHeight} px · prêt à détourer.`);
  } catch (error) {
    resetFile();
    setStatus("Impossible d’ouvrir cette image. Essayez un autre fichier.", "error");
  }
}

function getSegmenter() {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(WASM_URL);
      const options = {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
        runningMode: "IMAGE",
        outputCategoryMask: true,
        outputConfidenceMasks: true
      };
      try {
        return await ImageSegmenter.createFromOptions(vision, options);
      } catch (gpuError) {
        options.baseOptions.delegate = "CPU";
        return ImageSegmenter.createFromOptions(vision, options);
      }
    })().catch((error) => {
      segmenterPromise = null;
      throw error;
    });
  }
  return segmenterPromise;
}

function getProcessingSize(width, height) {
  const edgeScale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const pixelScale = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)));
  const scale = Math.min(edgeScale, pixelScale);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}

function applyMask() {
  if (!sourcePixels || (!confidenceData && !categoryData)) return;
  const output = new ImageData(new Uint8ClampedArray(sourcePixels.data), sourcePixels.width, sourcePixels.height);
  const threshold = Number(edgeSlider.value) / 100;
  const pixelCount = output.width * output.height;
  for (let index = 0; index < pixelCount; index += 1) {
    const probability = confidenceData
      ? confidenceData[index]
      : (categoryData[index] === 0 ? 1 : 0);
    const normalized = Math.min(1, Math.max(0, (probability - threshold) / (1 - threshold)));
    const alpha = normalized * normalized * (3 - 2 * normalized);
    output.data[index * 4 + 3] = Math.round(output.data[index * 4 + 3] * alpha);
  }
  resultCanvas.width = output.width;
  resultCanvas.height = output.height;
  resultCanvas.getContext("2d", { willReadFrequently: true }).putImageData(output, 0, 0);
  emptyResult.hidden = true;
  resultAvailable = true;
  downloadButton.disabled = false;
  edgeValue.value = `${edgeSlider.value} %`;
  edgeValue.textContent = `${edgeSlider.value} %`;
}

async function processImage() {
  if (!selectedFile || !originalPreview.complete) return;
  setBusy(true, "Préparation…");
  resetResult();
  try {
    setStatus("Chargement du moteur de détourage… au premier usage, cela peut prendre un moment.");
    const segmenter = await getSegmenter();
    const size = getProcessingSize(originalPreview.naturalWidth, originalPreview.naturalHeight);
    const workCanvas = document.createElement("canvas");
    workCanvas.width = size.width;
    workCanvas.height = size.height;
    const workContext = workCanvas.getContext("2d", { willReadFrequently: true });
    if (!workContext) throw new Error("Canvas non disponible dans ce navigateur.");
    workContext.drawImage(originalPreview, 0, 0, size.width, size.height);

    setBusy(true, "Analyse…");
    setStatus("Analyse du portrait dans votre navigateur…");
    const result = segmenter.segment(workCanvas);
    const personMask = result.confidenceMasks?.[0];
    const fallbackMask = result.categoryMask;
    maskWidth = personMask?.width || fallbackMask?.width || size.width;
    maskHeight = personMask?.height || fallbackMask?.height || size.height;
    try {
      const values = personMask?.getAsFloat32Array?.();
      if (values?.length) confidenceData = values;
    } catch (maskError) {
      console.warn("Remove BG: lecture du masque de confiance impossible; essai du masque de catégories.", maskError);
    }
    if (!confidenceData) {
      try {
        const values = fallbackMask?.getAsUint8Array?.();
        if (values?.length) categoryData = values;
      } catch (maskError) {
        console.warn("Remove BG: lecture du masque de catégories impossible.", maskError);
      }
    }
    result.close();

    if (!confidenceData && !categoryData) throw new Error("Le modèle n’a pas renvoyé de masque exploitable.");
    if (maskWidth !== size.width || maskHeight !== size.height) {
      throw new Error("La taille du masque ne correspond pas à l’image. Rechargez la page et réessayez.");
    }
    sourcePixels = workContext.getImageData(0, 0, size.width, size.height);
    applyMask();
    controls.hidden = false;
    const resized = size.width !== originalPreview.naturalWidth || size.height !== originalPreview.naturalHeight;
    setStatus(resized
      ? `Terminé. Le PNG est optimisé à ${size.width} × ${size.height} px pour préserver les performances de votre appareil.`
      : "Terminé. Ajustez le contour si nécessaire, puis téléchargez le PNG.", "success");
  } catch (error) {
    console.error("Remove BG failed:", error);
    resetResult();
    setStatus("Le détourage n’a pas abouti. Vérifiez votre connexion, puis réessayez avec un portrait plus simple.", "error");
  } finally {
    setBusy(false);
  }
}

function downloadResult() {
  if (!resultAvailable) return;
  resultCanvas.toBlob((blob) => {
    if (!blob) {
      setStatus("Impossible de créer le PNG sur cet appareil.", "error");
      return;
    }
    const baseName = (selectedFile?.name || "image").replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "") || "image";
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${baseName}-sans-fond.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus("PNG téléchargé. Votre image originale n’a pas été modifiée.", "success");
  }, "image/png");
}

selectButton.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", (event) => chooseFile(event.target.files?.[0]));
clearButton.addEventListener("click", resetFile);
processButton.addEventListener("click", processImage);
downloadButton.addEventListener("click", downloadResult);
edgeSlider.addEventListener("input", () => {
  edgeValue.value = `${edgeSlider.value} %`;
  edgeValue.textContent = `${edgeSlider.value} %`;
  applyMask();
});

dropzone.addEventListener("dragover", (event) => {
  event.preventDefault();
  dropzone.classList.add("drag-over");
});
dropzone.addEventListener("dragleave", (event) => {
  if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove("drag-over");
});
dropzone.addEventListener("drop", (event) => {
  event.preventDefault();
  dropzone.classList.remove("drag-over");
  chooseFile(event.dataTransfer?.files?.[0]);
});

window.addEventListener("pagehide", () => {
  if (imageUrl) URL.revokeObjectURL(imageUrl);
});

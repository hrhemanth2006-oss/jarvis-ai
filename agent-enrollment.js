import { Camera, CameraResultType, CameraSource } from "@capacitor/camera";
import jsQR from "jsqr";
import qrcode from "qrcode-generator";

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The captured image could not be decoded."));
    image.src = dataUrl;
  });
}

export function renderDeviceQr(payload) {
  if (typeof payload !== "string" || !payload.startsWith("JARVIS-DEVICE|1|") || payload.length > 512) {
    throw new Error("Invalid device QR payload.");
  }
  const code = qrcode(0, "M");
  code.addData(payload, "Byte");
  code.make();
  return code.createDataURL(6, 4);
}

export async function scanGrantQr() {
  const permission = await Camera.requestPermissions({ permissions: ["camera"] });
  if (permission.camera !== "granted") {
    throw new Error("Camera permission was not granted. Allow Camera for JARVIS and try again.");
  }

  const photo = await Camera.getPhoto({
    quality: 95,
    allowEditing: false,
    correctOrientation: true,
    resultType: CameraResultType.DataUrl,
    source: CameraSource.Camera,
    promptLabelHeader: "Scan JARVIS enrollment grant QR"
  });
  if (!photo || typeof photo.dataUrl !== "string" || !photo.dataUrl.startsWith("data:image/")) {
    throw new Error("Camera did not return an image.");
  }

  const image = await loadImage(photo.dataUrl);
  const maxDimension = 2048;
  const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("QR image decoder is unavailable.");
  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height);
  const decoded = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: "attemptBoth" });
  if (!decoded || typeof decoded.data !== "string" || decoded.data.length > 1024) {
    throw new Error("No supported QR code was found. Retake the photo with the complete QR inside the frame.");
  }
  return decoded.data;
}

window.JarvisEnrollmentQR = Object.freeze({ renderDeviceQr, scanGrantQr });

import QRCode from "qrcode";
import { CapacitorBarcodeScanner } from "@capacitor/barcode-scanner";

window.JarvisQRTools = Object.freeze({
  async createDataUrl(value) {
    if (typeof value !== "string" || value.length < 1 || value.length > 512) {
      throw new Error("invalid_qr_payload");
    }
    return QRCode.toDataURL(value, {
      errorCorrectionLevel: "M",
      margin: 3,
      width: 320,
      color: { dark: "#061a2b", light: "#ffffff" }
    });
  },
  async scanQr() {
    const result = await CapacitorBarcodeScanner.scanBarcode({
      hint: 0,
      scanInstructions: "Scan the JARVIS one-time enrollment QR code",
      scanButton: false,
      cameraDirection: 1,
      vibrateOnScan: false,
      android: { scanningLibrary: "zxing" }
    });
    if (!result || typeof result.ScanResult !== "string") {
      throw new Error("qr_scan_cancelled_or_empty");
    }
    return result.ScanResult;
  }
});

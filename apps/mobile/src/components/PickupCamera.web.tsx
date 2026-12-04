import React, { useEffect, useRef, useState } from "react";
import { Text } from "react-native";
import jsQR from "jsqr";
import { styles } from "./ui";

export function PickupCamera({ onRead }: { onRead: (value: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const preview = video.current;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let closed = false;
    const stop = () => stream?.getTracks().forEach((track) => track.stop());
    const scan = () => {
      if (closed || !preview || !ctx) return;
      if (preview.readyState >= 2 && preview.videoWidth > 0) {
        const scale = Math.min(
          1,
          640 / Math.max(preview.videoWidth, preview.videoHeight),
        );
        const w = (canvas.width = Math.max(
          1,
          Math.round(preview.videoWidth * scale),
        ));
        const h = (canvas.height = Math.max(
          1,
          Math.round(preview.videoHeight * scale),
        ));
        ctx.drawImage(preview, 0, 0, w, h);
        const qr = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, {
          inversionAttempts: "dontInvert",
        });
        if (qr) onRead(qr.data);
      }
      timer = setTimeout(scan, 180);
    };
    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia || !preview || !ctx)
          throw new Error("Camera unavailable");
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (closed) {
          stop();
          return;
        }
        preview.srcObject = stream;
        await preview.play();
        scan();
      } catch {
        stop();
        if (!closed)
          setError(
            "Camera unavailable. Allow camera access on HTTPS or localhost, or use the written code.",
          );
      }
    }
    void start();
    return () => {
      closed = true;
      clearTimeout(timer);
      stop();
      if (preview) preview.srcObject = null;
    };
  }, [onRead]);
  return error ? (
    <Text style={styles.text}>{error}</Text>
  ) : (
    <video
      ref={video}
      muted
      playsInline
      aria-label="Pickup QR camera"
      style={{ width: "100%", maxHeight: 360, background: "black" }}
    />
  );
}

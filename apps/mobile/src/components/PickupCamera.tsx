import React, { useState } from "react";
import { Text } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { Button, styles } from "./ui";

export function PickupCamera({ onRead }: { onRead: (value: string) => void }) {
  const [permission, requestPermission] = useCameraPermissions();
  const [failed, setFailed] = useState(false);
  if (failed || (permission && !permission.granted && !permission.canAskAgain))
    return (
      <Text style={styles.text}>
        Camera unavailable. Use the written code or enable camera access in
        settings.
      </Text>
    );
  if (!permission?.granted)
    return (
      <Button
        onPress={() => void requestPermission().catch(() => setFailed(true))}
      >
        Allow camera access
      </Button>
    );
  return (
    <CameraView
      style={{ width: "100%", height: 300 }}
      facing="back"
      barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
      onBarcodeScanned={({ data }) => onRead(data)}
      onMountError={() => setFailed(true)}
    />
  );
}

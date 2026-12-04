import React, { useCallback, useMemo, useState } from "react";
import { Modal, Text, View } from "react-native";
import { SvgXml } from "react-native-svg";
import qrcode from "qrcode-generator";
import { Button, ErrorText, styles } from "./ui";
import { PickupCamera } from "./PickupCamera";

type Bag = { orderId: string; userId: string };
const prefix = ({ orderId, userId }: Bag) =>
  `poold:pickup:${orderId}:${userId}:`;

export function PickupQrCode({
  orderId,
  userId,
  code,
}: Bag & { code: string }) {
  const xml = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(prefix({ orderId, userId }) + code);
    qr.make();
    return qr.createSvgTag({ scalable: true });
  }, [orderId, userId, code]);
  return (
    <View
      accessible
      accessibilityLabel="Pickup QR code"
      style={{ backgroundColor: "white" }}
    >
      <SvgXml xml={xml} width={184} height={184} />
    </View>
  );
}

export function ScanPickup({
  orderId,
  userId,
  onCode,
}: Bag & { onCode: (code: string) => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const read = useCallback(
    (value: string) => {
      const expected = prefix({ orderId, userId });
      const code = value.slice(expected.length);
      if (!value.startsWith(expected) || !/^\d{6}$/.test(code)) {
        setError(
          "This QR code doesn’t match this bag. Check the buyer and group.",
        );
        return;
      }
      onCode(code);
      setOpen(false);
    },
    [orderId, userId, onCode],
  );
  return (
    <>
      <Button
        secondary
        icon="qr-code-outline"
        onPress={() => {
          setError("");
          setOpen(true);
        }}
      >
        Scan pickup QR
      </Button>
      {open && (
        <Modal
          visible
          animationType="slide"
          onRequestClose={() => setOpen(false)}
        >
          <View
            style={{ flex: 1, justifyContent: "center", padding: 20, gap: 12 }}
          >
            <Text style={styles.h2}>Scan the buyer’s pickup QR</Text>
            <PickupCamera onRead={read} />
            <ErrorText message={error} />
            <Button secondary onPress={() => setOpen(false)}>
              Use written code
            </Button>
          </View>
        </Modal>
      )}
    </>
  );
}

import { Platform } from "react-native";
import * as ImagePicker from "expo-image-picker";
import {
  ImageManipulator,
  SaveFormat,
  type ImageRef,
} from "expo-image-manipulator";

export async function pickProfilePhoto(): Promise<string | null> {
  const web = Platform.OS === "web";
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsEditing: true,
    aspect: [1, 1],
    base64: web,
  });
  if (result.canceled) return null;

  const asset = result.assets[0];
  // The hosted web app allows data images. Native pickers supply a local file URI.
  const source =
    web && asset.base64
      ? `data:${asset.mimeType};base64,${asset.base64}`
      : asset.uri;
  const context = ImageManipulator.manipulate(source, {
    maxWidth: 256,
    maxHeight: 256,
  });
  let image: ImageRef | undefined;
  try {
    image = await context.renderAsync();
    const thumbnail = await image.saveAsync({
      format: SaveFormat.JPEG,
      compress: 0.8,
      base64: true,
    });
    if (web && thumbnail.uri.startsWith("blob:"))
      URL.revokeObjectURL(thumbnail.uri);
    if (!thumbnail.base64) throw new Error("Missing photo data.");
    return `data:image/jpeg;base64,${thumbnail.base64}`;
  } catch {
    throw new Error(
      "Couldn’t prepare that photo. Try a JPEG, PNG or WebP image.",
    );
  } finally {
    image?.release();
    context.release();
    if (web && asset.uri.startsWith("blob:")) URL.revokeObjectURL(asset.uri);
  }
}

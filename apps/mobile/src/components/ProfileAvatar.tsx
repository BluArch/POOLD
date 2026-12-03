import { Image, Text, View } from "react-native";
import { brand, type } from "../theme";

export function ProfileAvatar({
  name,
  photo,
  size = 64,
  backgroundColor = brand.greenDeep,
}: {
  name: string;
  photo: string | null;
  size?: number;
  backgroundColor?: string;
}) {
  const circle = { width: size, height: size, borderRadius: size / 2 };
  if (photo)
    return (
      <Image
        source={{ uri: photo }}
        accessibilityLabel={`${name}’s profile photo`}
        resizeMode="cover"
        style={circle}
      />
    );
  return (
    <View
      style={[
        circle,
        { backgroundColor, alignItems: "center", justifyContent: "center" },
      ]}
    >
      <Text aria-hidden style={[type.cardTitle, { color: brand.white }]}>
        {name
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((word) => Array.from(word)[0])
          .join("")
          .toUpperCase()}
      </Text>
    </View>
  );
}

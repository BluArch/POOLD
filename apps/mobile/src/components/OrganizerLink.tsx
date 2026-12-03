import { Link } from "expo-router";
import { palette as P } from "../theme";

export function OrganizerLink({
  id,
  name,
  children,
}: {
  id: string;
  name: string;
  children: string;
}) {
  return (
    <Link
      href={{ pathname: "/(tabs)/organizer/[id]", params: { id } }}
      accessibilityLabel={`View ratings and reviews for ${name}`}
      style={{ color: P.herbText, textDecorationLine: "underline" }}
    >
      {children}
    </Link>
  );
}

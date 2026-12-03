import { useState } from "react";
import { Image, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import type { OrganizerProfile } from "@poold/contracts";
import {
  Button,
  ResourceState,
  Screen,
  styles,
  useResource,
} from "../../../components/ui";
import { palette as P, type } from "../../../theme";

export default function Organizer() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Reviews key={id} id={id} />;
}

function Reviews({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const r = useResource<OrganizerProfile>(
    `/organizers/${encodeURIComponent(id)}?page=${page}`,
  );
  const profile = r.data;
  const rating = profile?.rating;
  return (
    <Screen
      back
      title={profile?.name ?? "Organizer"}
      subtitle="Organizer profile"
      onRefresh={() => void r.refresh()}
      refreshing={r.loading}
      header={
        profile && (
          <View style={styles.row}>
            {profile.photo && (
              <Image
                source={{ uri: profile.photo }}
                accessibilityLabel={`${profile.name}’s profile photo`}
                style={{ width: 60, height: 60, borderRadius: 30 }}
              />
            )}
            <Text style={type.label}>
              {rating
                ? `★ ${rating.average.toFixed(1)} out of 5 · ${rating.count} ${rating.count === 1 ? "rating" : "ratings"}`
                : "No ratings yet"}
            </Text>
          </View>
        )
      }
    >
      <ResourceState resource={r} />
      {profile?.page === page && (
        <>
          <Text accessibilityRole="header" style={styles.h2}>
            Buyer reviews
          </Text>
          {!profile.reviews.length && (
            <Text style={styles.muted}>
              {page === 1
                ? "Buyers can leave a review after picking up their items."
                : "You’ve reached the end of the reviews."}
            </Text>
          )}
          {profile.reviews.map((review, index) => (
            <View key={index} style={styles.card}>
              <View style={[styles.between, { flexWrap: "wrap" }]}>
                <Text
                  accessibilityLabel={`${review.stars} out of 5 stars`}
                  style={[styles.h3, { color: P.herbText }]}
                >
                  {"★".repeat(review.stars)}
                  {"☆".repeat(5 - review.stars)}
                </Text>
                <Text style={type.mono}>
                  {new Date(review.createdAt).toLocaleDateString("en-CA", {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                  })}
                </Text>
              </View>
              {!!review.comment && (
                <Text style={styles.text}>{review.comment}</Text>
              )}
            </View>
          ))}
          {page > 1 && (
            <Button secondary onPress={() => setPage(page - 1)}>
              Newer reviews
            </Button>
          )}
          {profile.hasMore && (
            <Button secondary onPress={() => setPage(page + 1)}>
              Older reviews
            </Button>
          )}
        </>
      )}
    </Screen>
  );
}

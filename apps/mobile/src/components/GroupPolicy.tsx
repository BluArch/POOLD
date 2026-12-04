import React from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { Collapsible } from "./Sections";
import { styles } from "./ui";

const reminders = {
  publish: [
    "Before you publish",
    "Choose a pickup window you can meet. If a funded group still isn’t ready 24 hours after that window ends, POOLD cancels it, refunds buyers and records an organizer no-show.",
  ],
  collect: [
    "At the deadline",
    "Buyer claims must cover the reward and payment costs. If they fall short, the group cancels before anyone is charged. Only buyers’ approved baskets can be charged.",
  ],
  join: [
    "Before you claim shares",
    "You can change or release your shares until the deadline. If you miss pickup, your bag is held for 24 hours after the window ends. After that you forfeit the bag and payment and receive a no-show mark.",
  ],
  shop: [
    "While you shop",
    "Buyers receive a refund for unavailable items or a lower price. Get their approval before buying at a higher price. Upload the receipt and cart photo before opening pickup.",
  ],
  wait: [
    "While you wait for pickup",
    "The organizer must upload a receipt and cart photo before pickup opens. If a funded group still isn’t ready 24 hours after the pickup window ends, POOLD cancels it and refunds buyers.",
  ],
  pickup: [
    "If you miss pickup",
    "Your organizer holds your bag for 24 hours after the pickup window ends. After that you forfeit the bag and payment. Three no-show marks in 90 days block you from joining new groups for 30 days.",
  ],
  handout: [
    "Holding an uncollected bag",
    "Keep the bag for 24 hours after the pickup window ends. If the buyer still hasn’t collected it, they receive a no-show mark and you keep the bag and payment.",
  ],
} as const;

export function GroupPolicy({ stage }: { stage: keyof typeof reminders }) {
  const [title, message] = reminders[stage];
  const details = (
    <>
      <Text style={styles.muted}>{message}</Text>
      <Text
        accessibilityRole="link"
        style={[styles.label, { textDecorationLine: "underline" }]}
        onPress={() => router.push("/policies")}
      >
        Read group policies
      </Text>
    </>
  );
  if (stage === "publish") {
    return (
      <Collapsible title={title} compact>
        {details}
      </Collapsible>
    );
  }
  return (
    <View style={[styles.note, { gap: 4 }]}>
      <Text style={styles.label}>{title}</Text>
      {details}
    </View>
  );
}

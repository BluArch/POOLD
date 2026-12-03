import React from "react";
import { Text } from "react-native";
import { money } from "@poold/contracts";
import { draftFunding, PILOT_POLICY } from "@poold/contracts/funding";
import { Collapsible } from "./Sections";
import { styles } from "./ui";

export function DraftFundingNotice({
  plan,
}: {
  plan: ReturnType<typeof draftFunding>;
}) {
  return (
    <Collapsible
      title={
        plan.additionalCents
          ? `Add ${money(plan.additionalCents)} in buyer groceries to publish`
          : "Publishing target met"
      }
      summary={`${money(plan.buyerGroceriesCents)} of ${money(plan.targetCents)} needed to cover the reward and fees`}
    >
      <Text style={styles.text}>
        You can save a draft at any amount. To publish, add enough items or
        packs for buyers to cover the organizer reward and payment fees. The
        estimate sets aside one lowest-priced share for you (
        {money(plan.organizerShareCents)}) and allows for up to {plan.buyers}{" "}
        buyer {plan.buyers === 1 ? "payment" : "payments"}.
      </Text>
      <Text style={styles.muted}>
        At this whole-dollar target, the {PILOT_POLICY.markupBps / 100}% markup
        and the {PILOT_POLICY.serviceFeeBps / 100}% fee on the marked-up price
        cover a {money(plan.rewardCents)} reward and up to{" "}
        {money(plan.paymentCostsCents)} in card and payout fees. The reward is{" "}
        {money(PILOT_POLICY.rewardMinimumCents)} or{" "}
        {PILOT_POLICY.rewardBps / 100}% of buyer groceries, whichever is higher.
      </Text>
      <Text style={styles.muted}>
        Buyers still need to claim and approve enough shares before closing.
      </Text>
    </Collapsible>
  );
}

import React, { useEffect } from "react";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { listenForPush } from "../../push";
import { Tabs, Redirect, useLocalSearchParams } from "expo-router";
import type { TabsScreenOptions } from "expo-router/js-tabs";
import { Ionicons } from "@expo/vector-icons";
import { useSession } from "../../session";
import { Text, View } from "react-native";
import { palette as P, fonts } from "../../theme";
import { useRole } from "../../role";
import { TourProvider, TourTarget } from "../../components/Tour";
import { Loading } from "../../components/ui";
const TOUR_IDS = {
  home: "tab-home",
  albums: "tab-groups",
  notifications: "tab-updates",
  person: "tab-profile",
} as const;
export default function TabsLayout() {
  const role = useRole();
  const s = useSession(),
    params = useLocalSearchParams<{ id?: string; invite?: string }>(),
    insets = useSafeAreaInsets(),
    bottom = Math.min(insets.bottom, 20);
  useEffect(() => {
    if (s.user?.verified)
      return listenForPush((id) =>
        router.push({ pathname: "/(tabs)/order/[id]", params: { id } }),
      );
  }, [s.user?.id, s.user?.verified]);
  if (s.loading) return <Loading />;
  if (!s.user?.verified)
    return (
      <Redirect
        href={{
          pathname: "/",
          params: {
            ...(params.id ? { order: params.id } : {}),
            ...(params.invite ? { invite: params.invite } : {}),
          },
        }}
      />
    );
  const buying = role.role === "buying";
  const tab = (
    title: string,
    name: keyof typeof TOUR_IDS,
  ): TabsScreenOptions => ({
    title,
    tabBarAccessibilityLabel: title,
    tabBarLabel: ({ focused, color, position }) => (
      <TourTarget id={TOUR_IDS[name]}>
        <View
          style={{
            flexDirection: position === "beside-icon" ? "row" : "column",
            gap: position === "beside-icon" ? 6 : 0,
            paddingHorizontal: 10,
            paddingVertical: 3,
            borderRadius: 16,
            alignItems: "center",
            backgroundColor: focused ? role.colors.tab : "transparent",
          }}
        >
          <Ionicons
            name={focused ? name : (`${name}-outline` as const)}
            size={20}
            color={focused ? P.ink : P.muted}
            style={{ lineHeight: 20 }}
            aria-hidden
          />
          <Text
            numberOfLines={1}
            style={{
              fontFamily: focused ? fonts.bold : fonts.medium,
              fontSize: 10.5,
              lineHeight: 14,
              color,
            }}
          >
            {title}
          </Text>
        </View>
      </TourTarget>
    ),
  });
  // Each role gets its own tabs; the other role's tabs are hidden, not removed,
  // so links between them keep working.
  const only = (show: boolean) =>
    show
      ? {}
      : {
          tabBarButton: () => null,
          tabBarItemStyle: { display: "none" as const },
        };
  return (
    <TourProvider>
      <Tabs
        // Back returns to the previous screen, not always the first tab.
        backBehavior="history"
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: P.ink,
          tabBarInactiveTintColor: P.muted,
          tabBarStyle: {
            backgroundColor: P.paper,
            borderTopColor: P.line,
            // Compact bar: phones' home-indicator space is capped so the tabs
            // never take over the screen.
            height: 56 + bottom,
            paddingTop: 4,
            paddingBottom: Math.max(6, bottom),
          },
          // The label renderer lays out the icon and text inside one highlight.
          tabBarIcon: () => null,
          tabBarIconStyle: { display: "none" },
          sceneStyle: { backgroundColor: P.kraft },
        }}
      >
        <Tabs.Screen
          name="community"
          options={{ ...tab("Home", "home"), ...only(buying) }}
        />
        <Tabs.Screen
          name="hub"
          options={{ ...tab("Home", "home"), ...only(!buying) }}
        />
        <Tabs.Screen
          name="my-orders"
          options={{ ...tab("My groups", "albums"), ...only(buying) }}
        />
        <Tabs.Screen
          name="organize"
          options={{ ...tab("My groups", "albums"), ...only(!buying) }}
        />
        <Tabs.Screen name="updates" options={tab("Updates", "notifications")} />
        <Tabs.Screen name="account" options={tab("Profile", "person")} />
        {[
          "create",
          "start",
          "invite",
          "order/[id]",
          "organizer/[id]",
          "requests",
          "claim/[id]",
          "pay/[id]",
          "wishlist/new",
          "wishlist/[id]",
        ].map((name) => (
          <Tabs.Screen key={name} name={name} options={only(false)} />
        ))}
      </Tabs>
    </TourProvider>
  );
}

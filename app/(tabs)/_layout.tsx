// ============================================================
// app/(tabs)/_layout.tsx
// Tab navigator with 4 tabs: Home, Transactions, Budget, Settings
// Optimized height & safe-area padding for Android 3-button navigation
// and iOS gestures following Material Design 3 and HIG best practices.
// ============================================================

import React from 'react';
import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Platform } from 'react-native';
import { useColorScheme } from 'nativewind';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

interface TabConfig {
  name: string;
  title: string;
  activeIcon: IoniconName;
  inactiveIcon: IoniconName;
}

const TAB_CONFIG: TabConfig[] = [
  {
    name: 'index',
    title: 'Home',
    activeIcon: 'home',
    inactiveIcon: 'home-outline',
  },
  {
    name: 'transactions',
    title: 'Transactions',
    activeIcon: 'list',
    inactiveIcon: 'list-outline',
  },
  {
    name: 'budget',
    title: 'Budget',
    activeIcon: 'pie-chart',
    inactiveIcon: 'pie-chart-outline',
  },
  {
    name: 'settings',
    title: 'Settings',
    activeIcon: 'settings',
    inactiveIcon: 'settings-outline',
  },
];

export default function TabsLayout() {
  const { colorScheme } = useColorScheme();
  const isDark = colorScheme === 'dark';
  const insets = useSafeAreaInsets();

  // Industry best practice for mobile tab navigation:
  // Dynamically compute bottom padding and total height incorporating safe area insets.
  // When Android 3-button navigation is enabled (or gesture navigation bar),
  // insets.bottom can be 24-48dp (in edge-to-edge) or 0dp (in classic window mode).
  // By enforcing a comfortable minimum bottom padding (16dp on Android, 10dp on iOS)
  // and adopting the Material 3 guideline (80dp container baseline), touch targets
  // are elevated well clear of the system navigation bar (Back/Home/Recents),
  // preventing accidental system touches or missed clicks.
  const baseContentHeight = Platform.OS === 'ios' ? 56 : 64;
  const bottomPadding =
    insets.bottom > 0
      ? insets.bottom + (Platform.OS === 'ios' ? 0 : 8)
      : (Platform.OS === 'ios' ? 10 : 16);

  const tabHeight = baseContentHeight + bottomPadding;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: '#4f46e5',
        tabBarInactiveTintColor: isDark ? '#94a3b8' : '#64748b',
        tabBarStyle: {
          backgroundColor: isDark ? '#111827' : '#ffffff',
          borderTopColor: isDark ? '#1f2937' : '#e2e8f0',
          borderTopWidth: 1,
          height: tabHeight,
          paddingTop: 8,
          paddingBottom: bottomPadding,
          elevation: 12,
          shadowColor: '#000000',
          shadowOffset: { width: 0, height: -3 },
          shadowOpacity: isDark ? 0.35 : 0.08,
          shadowRadius: 6,
        },
        tabBarItemStyle: {
          paddingVertical: 2,
          justifyContent: 'center',
          alignItems: 'center',
        },
        tabBarLabelStyle: {
          fontSize: 12,
          fontWeight: '600',
          marginTop: 3,
          letterSpacing: 0.15,
        },
      }}
    >
      {TAB_CONFIG.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: tab.title,
            tabBarIcon: ({ color, focused }) => (
              <Ionicons
                name={focused ? tab.activeIcon : tab.inactiveIcon}
                size={24}
                color={color as string}
              />
            ),
          }}
        />
      ))}
    </Tabs>
  );
}

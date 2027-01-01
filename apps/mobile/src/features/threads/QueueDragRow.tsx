import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";

/** A waiting message with a handle. Dropping it `offset` rows away moves it there. */
export function QueueDragRow(props: {
  readonly enabled: boolean;
  readonly index: number;
  readonly count: number;
  readonly onDrop: (to: number) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { index, count, onDrop } = props;
  const shift = useSharedValue(0);
  const height = useSharedValue(0);
  const active = useSharedValue(false);
  const pan = usePanGesture({
    enabled: props.enabled,
    onActivate: () => {
      active.value = true;
    },
    onUpdate: ({ translationY }) => {
      const row = height.value;
      shift.value = Math.min(Math.max(translationY, -index * row), (count - 1 - index) * row);
    },
    onDeactivate: ({ canceled }) => {
      if (canceled) return;
      const offset = height.value === 0 ? 0 : Math.round(shift.value / height.value);
      if (offset !== 0) runOnJS(onDrop)(index + offset);
    },
    onFinalize: () => {
      active.value = false;
      shift.value = 0;
    },
  });
  const style = useAnimatedStyle(() => ({
    transform: [{ translateY: shift.value }],
    zIndex: active.value ? 1 : 0,
    opacity: active.value ? 0.85 : 1,
  }));
  return (
    <Animated.View
      style={style}
      onLayout={({ nativeEvent }) => {
        height.value = nativeEvent.layout.height;
      }}
      className="flex-row items-center bg-sheet"
    >
      <View className="min-w-0 flex-1">{props.children}</View>
      {count > 1 ? (
        <GestureDetector gesture={pan}>
          <View
            accessible
            accessibilityLabel={gt`Drag to change the order`}
            className="min-h-11 w-11 items-center justify-center"
          >
            <SymbolView name="line.3.horizontal" size={16} tintColorClassName="accent-icon-muted" />
          </View>
        </GestureDetector>
      ) : null}
    </Animated.View>
  );
}

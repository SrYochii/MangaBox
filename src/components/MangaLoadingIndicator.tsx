import React, { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { COLORS } from "../theme";

type Props = { size?: number };

/** Indicador SVG para que el mismo símbolo se vea igual en Android e iOS. */
export default function MangaLoadingIndicator({ size = 28 }: Props) {
  const rotation = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.timing(rotation, {
        toValue: 1,
        duration: 900,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [rotation]);

  const spin = rotation.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  });

  const center = 20;
  const radius = 16;
  const stroke = 4;
  const circumference = 2 * Math.PI * radius;
  const arcLength = circumference * 0.7;

  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Cargando"
      style={[styles.container, { width: size, height: size }]}
    >
      <Animated.View
        style={{
          width: size,
          height: size,
          transform: [{ rotate: spin }],
        }}
      >
        <Svg width={size} height={size} viewBox="0 0 40 40">
          <Circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke={`${COLORS.primary}33`}
            strokeWidth={stroke}
          />
          <Circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke={COLORS.primary}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={[arcLength, circumference - arcLength]}
          />
        </Svg>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    justifyContent: "center",
  },
});

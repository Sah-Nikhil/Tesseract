import { useCssElement } from "react-native-css";
import React from "react";
import { StyleSheet } from "react-native";
import Animated from "react-native-reanimated";
import { Image as RNImage, type ImageProps as ExpoImageProps } from "expo-image";

const AnimatedExpoImage = Animated.createAnimatedComponent(RNImage);

// Typed against expo-image's own (shallow) ImageProps rather than deriving via
// React.ComponentProps<typeof AnimatedExpoImage>/<typeof CSSImage> — the latter
// forces TS to walk Animated.createAnimatedComponent's generic + forwardRef
// chain twice, which has repeatedly blown the type-instantiation budget
// (TS2589/TS2590) on unrelated dependency bumps.
export type ImageProps = ExpoImageProps & { className?: string };

function CSSImage(props: ExpoImageProps) {
  // @ts-expect-error: Remap objectFit style to contentFit property
  const { objectFit, objectPosition, ...style } =
    StyleSheet.flatten(props.style) || {};

  return (
    <AnimatedExpoImage
      contentFit={objectFit}
      contentPosition={objectPosition}
      {...props}
      source={
        typeof props.source === "string" ? { uri: props.source } : props.source
      }
      style={style}
    />
  );
}

export const Image = (props: ImageProps) => {
  return useCssElement(CSSImage, props, { className: "style" });
};

Image.displayName = "CSS(Image)";

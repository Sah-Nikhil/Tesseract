import * as TW from "./index";
import RNAnimated from "react-native-reanimated";

// v0.24: `Pressable` joined `View` here, and it is not a convenience.
//
// `PressableSurface` used to render `<Pressable><Animated.View className={...}>`,
// which put the caller's layout classes on a CHILD of the Pressable instead of on
// the Pressable itself. `flex-1` is `flex-grow:1; flex-shrink:1; flex-basis:0%` —
// so on a child of a column container it zeroes the HEIGHT basis rather than
// claiming width in the parent row. The Timeline's cards collapsed to the height
// of their first line and clipped every title and snippet away.
//
// Animating the Pressable directly keeps className, the press transform and the
// touch target on ONE node, so a layout class means what the caller thinks it
// means. Anything that both animates and accepts a className belongs here.
export const Animated = {
  ...RNAnimated,
  View: RNAnimated.createAnimatedComponent(TW.View),
  Pressable: RNAnimated.createAnimatedComponent(TW.Pressable),
};

import {
  useCssElement,
  useNativeVariable as useFunctionalVariable,
} from "react-native-css";

import { Link as RouterLink } from "expo-router";
import { LinearGradient as ExpoLinearGradient } from "expo-linear-gradient";
import Animated from "react-native-reanimated";
import React from "react";
import {
  View as RNView,
  Text as RNText,
  Pressable as RNPressable,
  ScrollView as RNScrollView,
  TouchableHighlight as RNTouchableHighlight,
  TextInput as RNTextInput,
  StyleSheet,
} from "react-native";

// ONE loosely-typed seam over react-native-css's `useCssElement` (v0.24).
//
// Every wrapper below used to call `useCssElement` directly, and three of them
// carried a `@ts-expect-error` for TS2590 ("union type too complex"): the
// library's generic inference over a full RN component's props blows tsc's
// complexity budget. That budget is GLOBAL, not per-call-site, so which wrapper
// tripped it moved as unrelated code was added — adding four dependencies in
// v0.24 flipped it from `Link` to `Pressable`, and suppressing it there flipped
// it straight back. Every flip is a typecheck failure in both directions (TS2590
// where it lands, TS2578 for the now-unused directive where it left), so the
// suppressions could never all be correct at once.
//
// Erasing the inference at a single seam removes the union entirely rather than
// suppressing it five times. Nothing is lost that callers can observe: each
// wrapper still declares its own exact public prop type below, and the mapping
// argument is the literal `{ className: "style" }` in every case.
//
// Named `use*` so eslint's rules-of-hooks still treats it as a hook.
type CssMapping = Record<string, string>;
const useCssElementLoose = useCssElement as unknown as (
  component: unknown,
  props: unknown,
  mapping: CssMapping
) => React.ReactElement;

// CSS-enabled Link
export const Link = (
  props: React.ComponentProps<typeof RouterLink> & { className?: string }
) => {
  return useCssElementLoose(RouterLink, props, { className: "style" });
};

Link.Trigger = RouterLink.Trigger;
Link.Menu = RouterLink.Menu;
Link.MenuAction = RouterLink.MenuAction;
Link.Preview = RouterLink.Preview;

// CSS Variable hook
export const useCSSVariable =
  process.env.EXPO_OS !== "web"
    ? useFunctionalVariable
    : (variable: string) => `var(${variable})`;

// View
export type ViewProps = React.ComponentProps<typeof RNView> & {
  className?: string;
};

export const View = (props: ViewProps) => {
  return useCssElementLoose(RNView, props, { className: "style" });
};
View.displayName = "CSS(View)";

// Text
export const Text = (
  props: React.ComponentProps<typeof RNText> & { className?: string }
) => {
  return useCssElementLoose(RNText, props, { className: "style" });
};
Text.displayName = "CSS(Text)";

// ScrollView
export const ScrollView = (
  props: React.ComponentProps<typeof RNScrollView> & {
    className?: string;
    contentContainerClassName?: string;
  }
) => {
  return useCssElementLoose(RNScrollView, props, {
    className: "style",
    contentContainerClassName: "contentContainerStyle",
  });
};
ScrollView.displayName = "CSS(ScrollView)";

// Pressable
export const Pressable = (
  props: React.ComponentProps<typeof RNPressable> & { className?: string }
) => {
  return useCssElementLoose(RNPressable, props, { className: "style" });
};
Pressable.displayName = "CSS(Pressable)";

// TextInput. `ref` is declared because React 19 passes it as a plain prop, which
// reaches RNTextInput with the rest (v0.31.29: the note title's `setSelection`).
export const TextInput = (
  props: React.ComponentProps<typeof RNTextInput> & {
    className?: string;
    ref?: React.Ref<RNTextInput>;
  }
) => {
  return useCssElementLoose(RNTextInput, props, { className: "style" });
};
TextInput.displayName = "CSS(TextInput)";

// AnimatedScrollView
export const AnimatedScrollView = (
  props: React.ComponentProps<typeof Animated.ScrollView> & {
    className?: string;
    contentClassName?: string;
    contentContainerClassName?: string;
  }
) => {
  return useCssElementLoose(Animated.ScrollView, props, {
    className: "style",
    contentClassName: "contentContainerStyle",
    contentContainerClassName: "contentContainerStyle",
  });
};

// TouchableHighlight with underlayColor extraction
function XXTouchableHighlight(
  props: React.ComponentProps<typeof RNTouchableHighlight>
) {
  // @ts-expect-error — underlayColor isn't in ViewStyle's type, but this hack
  // defensively strips it if a caller passed it via `style` anyway (upstream:
  // identical in Diktafone's own `tsc --noEmit` output).
  const { underlayColor, ...style } = StyleSheet.flatten(props.style) || {};
  return (
    <RNTouchableHighlight
      underlayColor={underlayColor}
      {...props}
      style={style}
    />
  );
}

export const TouchableHighlight = (
  props: React.ComponentProps<typeof RNTouchableHighlight>
) => {
  return useCssElementLoose(XXTouchableHighlight, props, { className: "style" });
};
TouchableHighlight.displayName = "CSS(TouchableHighlight)";

// LinearGradient
//
// It is here because `components/ui/surface.tsx` put a caller's `className` on the
// gradient imported straight from `expo-linear-gradient`, and metro.config.js sets
// `globalClassNamePolyfill: false` — so that className was dropped with no error,
// no warning and no style, exactly like the `KeyboardAvoidingView` case above.
// `Surface`'s `sunken` and `edgeless` branches both render a `@/tw` View and were
// always fine; its DEFAULT branch renders this gradient, and that is the branch
// five of its callers use. Registering it here is what keeps "className only works
// on the wrappers in src/tw/index.tsx" a true statement rather than a trap.
export const LinearGradient = (
  props: React.ComponentProps<typeof ExpoLinearGradient> & { className?: string }
) => {
  return useCssElementLoose(ExpoLinearGradient, props, { className: "style" });
};
LinearGradient.displayName = "CSS(LinearGradient)";

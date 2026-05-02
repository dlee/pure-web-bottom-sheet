import { BottomSheetHTMLAttributes } from "../web/bottom-sheet";
import { BottomSheetEvents } from "../web/index.client";
import { bottomSheetTemplate } from "../web/index.ssr";
import Client from "./Client";
import { CustomElementProps } from "./custom-element-props";
import ShadowRootTemplate from "./ShadowRootTemplate";

type BottomSheetProps = CustomElementProps<
  BottomSheetHTMLAttributes,
  BottomSheetEvents
>;

declare module "react/jsx-runtime" {
  namespace JSX {
    interface IntrinsicElements {
      "bottom-sheet": BottomSheetProps;
    }
  }
}

export default function BottomSheet({
  children,
  className,
  ...props
}: BottomSheetProps) {
  // React 18 does not translate `className` → `class` on custom elements,
  // so passing `className` produces a literal `classname` attribute that
  // CSS selectors do not match. Forward the prop as `class` instead.
  // Spreading from a plain object bypasses the JSX intrinsic-element
  // prop typing (which reserves `class`).
  const elementProps: Record<string, unknown> = { ...props };
  if (className !== undefined) elementProps.class = className;

  return (
    <>
      <bottom-sheet
        {...elementProps}
        // Need to use `suppressHydrationWarning` to avoid hydration mismatch
        // because the bottom-sheet component updates its `data-sheet-state`
        // attribute during the initial render, which is not reflected in the
        // server-rendered HTML.
        suppressHydrationWarning
      >
        {<ShadowRootTemplate html={bottomSheetTemplate} />}
        {children}
      </bottom-sheet>
      <Client />
    </>
  );
}

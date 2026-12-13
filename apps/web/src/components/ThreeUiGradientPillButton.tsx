import type { ButtonHTMLAttributes, ReactNode } from "react";

/**
 * Port of ThreeUI Community's Gradient Pill Button (MIT).
 * Source: https://github.com/MengTo/threeui/blob/main/src/shaders/neuform-isolated/sources/gradient-pill-button.html
 * Browse entry: https://threeui.com/ui-elements/rectangle-buttons/gradient-pill-button
 *
 * The original Community source is a semantic button with a gradient surface,
 * rounded pill, border mask, and arrow affordance. This React port keeps that
 * treatment while accepting SparkCall's real button content and disabled state.
 */
export function ThreeUiGradientPillButton({ children, className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode }) {
  return (
    <button
      {...props}
      className={`threeui-gradient-pill focus-ring ${className}`}
    >
      <span className="threeui-gradient-pill__label">{children}</span>
      <span className="threeui-gradient-pill__arrow" aria-hidden="true">→</span>
    </button>
  );
}

// Material Symbols (outlined, weight 400), from @material-symbols/svg-400 0.40.2, the package and
// version Agama's own icons come from. Apache-2.0: https://github.com/google/material-design-icons
// Listed in THIRD-PARTY-NOTICES.txt.

export const VIEW_BOX = "0 -960 960 960";

export const ICONS = {
  package_2:
    "M450-154v-309L180-619v309l270 156Zm60 0 270-156v-310L510-463v309Zm-60 69L150-258q-14-8-22-22t-8-30v-340q0-16 8-30t22-22l300-173q14-8 30-8t30 8l300 173q14 8 22 22t8 30v340q0 16-8 30t-22 22L510-85q-14 8-30 8t-30-8Zm194-525 102-59-266-154-102 59 266 154Zm-164 96 104-61-267-154-104 60 267 155Z",
  warning:
    "m40-120 440-760 440 760H40Zm104-60h672L480-760 144-180Zm340.18-57q12.82 0 21.32-8.68 8.5-8.67 8.5-21.5 0-12.82-8.68-21.32-8.67-8.5-21.5-8.5-12.82 0-21.32 8.68-8.5 8.67-8.5 21.5 0 12.82 8.68 21.32 8.67 8.5 21.5 8.5ZM454-348h60v-224h-60v224Zm26-122Z",
} as const;

export type IconName = keyof typeof ICONS;

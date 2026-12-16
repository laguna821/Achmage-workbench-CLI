// Roles are shared by the backdrop, rail, list, body sheet, selection states and settings swatches.
// Values are calibrated for low-chroma restraint, consistent material hierarchy and WCAG contrast across all 21 palettes.
export type HigColors = readonly [paper: string, ink: string, accent: string, glow: string, tint: string, edge: string];

type HigPalette = {
  id: string;
  name: string;
  family: "gradient" | "print";
  light: HigColors;
  dark: HigColors;
};

// Palak's curved gradients and Himanshu's print palettes, restrained for long reading sessions in the Workbench shell.
export const HIG_PALETTES: readonly HigPalette[] = [
  { id: "aurora-blend", name: "Aurora Blend", family: "gradient",
    light: ["#F5F4F9", "#1E2236", "#3F498C", "#F2EAEF", "#E8E5F2", "#D5DDF0"],
    dark: ["#10121E", "#ECEBF6", "#AEB8F0", "#292033", "#1A1C2E", "#1E293E"] },
  { id: "mint-breeze", name: "Mint Breeze", family: "gradient",
    light: ["#F2F6F3", "#162A24", "#1C5E4B", "#EBF4EE", "#DCECE4", "#CDE2D9"],
    dark: ["#0E1714", "#E9F4EE", "#87CCB2", "#1B2E27", "#15231F", "#19312A"] },
  { id: "ocean-depths", name: "Ocean Depths", family: "gradient",
    light: ["#F1F5F6", "#132638", "#175A63", "#E6F1F0", "#DBE8EC", "#CADEE3"],
    dark: ["#0D151E", "#E6F1F3", "#7EC7BE", "#182C38", "#14212D", "#193139"] },
  { id: "coral-velvet", name: "Coral Velvet", family: "gradient",
    light: ["#F7F3F1", "#311E1E", "#8A3A3A", "#F4ECE8", "#EFE0DE", "#E4CCCB"],
    dark: ["#191214", "#F5ECEA", "#E0A7A1", "#332125", "#24191D", "#352023"] },
  { id: "serene-mist", name: "Serene Mist", family: "gradient",
    light: ["#F2F5F8", "#1D283A", "#414C7D", "#E9F1EE", "#E3E6F0", "#D3DDEC"],
    dark: ["#11151F", "#EBF1F8", "#B2C0EB", "#1D2B2F", "#1B202E", "#202C3F"] },
  { id: "earthy-olive", name: "Earthy Olive", family: "gradient",
    light: ["#F5F3EB", "#242A1A", "#43532B", "#EFE9DB", "#E5E7D7", "#D7DDC9"],
    dark: ["#141610", "#F0EDE0", "#BCCB9A", "#2C271C", "#1E2118", "#272E1F"] },
  { id: "sunset-drift", name: "Sunset Drift", family: "gradient",
    light: ["#F7F3F2", "#321D2C", "#7A3B5B", "#F3EAE1", "#EDE0E4", "#E1D1D6"],
    dark: ["#18121B", "#F5ECF2", "#D8AFC3", "#322224", "#241B27", "#312130"] },
  { id: "ivory-taupe", name: "Ivory Taupe", family: "gradient",
    light: ["#F6F3EC", "#292521", "#5E4E43", "#F3EFE6", "#EAE3D8", "#DED5C9"],
    dark: ["#151412", "#F2ECE3", "#D3BEA8", "#2F2923", "#201E1B", "#2C2722"] },
  { id: "arctic-bloom", name: "Arctic Bloom", family: "gradient",
    light: ["#F1F5F8", "#18243E", "#2B4684", "#E9F1F6", "#E2E6F3", "#D0E0EE"],
    dark: ["#0F1521", "#EAF3FA", "#98C8EA", "#192A38", "#181E30", "#1C2A41"] },
  { id: "terracotta-dusk", name: "Terracotta Dusk", family: "gradient",
    light: ["#F7F3EF", "#301E28", "#814034", "#F4EBE2", "#EEDFD6", "#E3CDC1"],
    dark: ["#181217", "#F5ECE6", "#DDA891", "#33221D", "#241B23", "#34231F"] },
  { id: "forest-glow", name: "Forest Glow", family: "gradient",
    light: ["#F4F5EE", "#1B2820", "#315E44", "#EFECE0", "#E5ECE2", "#D2DFD3"],
    dark: ["#0F1712", "#EDF2E7", "#A7C9A0", "#2C291C", "#16221B", "#203026"] },
  { id: "halftone-sun", name: "Halftone Sun", family: "print",
    light: ["#F7F4EB", "#2E1F17", "#7D3D1B", "#F4EDDA", "#EFE6D2", "#E6D9BB"],
    dark: ["#18130F", "#F5EFE1", "#DEB977", "#322519", "#231B14", "#33261B"] },
  { id: "ember-halftone", name: "Ember Halftone", family: "print",
    light: ["#F7F3ED", "#2F1D18", "#853B22", "#F4EAE0", "#EEE0D3", "#E5D1C2"],
    dark: ["#18120F", "#F5ECE4", "#DFA77B", "#332018", "#231914", "#34221A"] },
  { id: "halftone-tide", name: "Halftone Tide", family: "print",
    light: ["#F6F3EC", "#1A2338", "#7B3647", "#F3EBDC", "#EBE4DA", "#E3D4D1"],
    dark: ["#111521", "#F0EBE2", "#DEC38B", "#2F2223", "#1B1F2E", "#242C3D"] },
  { id: "riso-halftone", name: "Riso Halftone", family: "print",
    light: ["#F6F4EF", "#212232", "#394485", "#F3EEDF", "#EFE2E4", "#D8DDF1"],
    dark: ["#12131F", "#F0EDE8", "#ABB8EE", "#2E202C", "#1D1E2E", "#202840"] },
  { id: "halftone-cyan", name: "Halftone Cyan", family: "print",
    light: ["#F2F5F8", "#182840", "#1D4982", "#EFEAF0", "#E4EDF5", "#CFE1ED"],
    dark: ["#0E1622", "#E8F2F8", "#8BC9DF", "#2B1E29", "#152132", "#182E3C"] },
  { id: "night-halftone", name: "Night Halftone", family: "print",
    light: ["#F2F5F8", "#1A233E", "#2C3E82", "#E8F1F5", "#DFE5F5", "#CDDDF0"],
    dark: ["#0E1320", "#E8F1F9", "#93C5EB", "#19283B", "#161D30", "#1E2944"] },
  { id: "sage-halftone", name: "Sage Halftone", family: "print",
    light: ["#F3F4EE", "#1D2D23", "#355540", "#ECEEE4", "#E4E9DF", "#D4DFD2"],
    dark: ["#111713", "#ECF0E6", "#AAC59F", "#282B21", "#19221C", "#213027"] },
  { id: "halftone-forest", name: "Halftone Forest", family: "print",
    light: ["#F3F5ED", "#172B1E", "#2A5938", "#EEF1DF", "#E3EBDC", "#D5E2C9"],
    dark: ["#101913", "#ECF1E2", "#BDCE8F", "#292E1B", "#17241C", "#1E3023"] },
  { id: "halftone-mono", name: "Halftone Mono", family: "print",
    light: ["#F5F4F0", "#1F1F1E", "#434341", "#F2F0EB", "#E8E6E0", "#DBD9D3"],
    dark: ["#121211", "#F0EFEA", "#CBC9C3", "#2D2C29", "#1D1D1B", "#2A2927"] },
  { id: "dot-screen", name: "Dot Screen", family: "print",
    light: ["#F6F3EC", "#25221E", "#554A3E", "#F3EFE5", "#EAE4D8", "#DDD6C9"],
    dark: ["#141210", "#F1EDE4", "#CEC3B4", "#2F2A24", "#1F1C19", "#2B2722"] },
];

export const DEFAULT_HIG = { light: "aurora-blend", dark: "ocean-depths" } as const;
export const HIG_ROLES = ["paper", "ink", "accent", "glow", "tint", "edge"] as const;

export function higPalette(id: unknown) {
  return HIG_PALETTES.find((palette) => palette.id === id);
}

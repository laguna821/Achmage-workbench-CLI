// Roles are shared by the backdrop, rail, list, body sheet, selection states and settings swatches.
// Original 0.6.3 values are preserved in full chroma; readability is solved through surface derivation
// and perceptual hue/wash tokens in hig-palettes.css and hig-concept.css.
export type HigColors = readonly [paper: string, ink: string, accent: string, glow: string, tint: string, edge: string];

type HigPalette = {
  id: string;
  name: string;
  family: "gradient" | "print";
  light: HigColors;
  dark: HigColors;
};

// Palak's curved gradients and Himanshu's print palettes, adapted to the Workbench shell.
export const HIG_PALETTES: readonly HigPalette[] = [
  { id: "aurora-blend", name: "Aurora Blend", family: "gradient",
    light: ["#F9F6FD", "#252B43", "#4A52A1", "#FFE5EA", "#E7D6FF", "#99BEFF"],
    dark: ["#17192D", "#F1EEFF", "#BBC5FF", "#6D396A", "#3C356D", "#234C86"] },
  { id: "mint-breeze", name: "Mint Breeze", family: "gradient",
    light: ["#F5FFF9", "#163B32", "#16644C", "#E8FFF1", "#B8F2D6", "#3ED3A4"],
    dark: ["#142923", "#E6FAEF", "#8CE8BF", "#205544", "#176052", "#0E8F6E"] },
  { id: "ocean-depths", name: "Ocean Depths", family: "gradient",
    light: ["#F2FBFA", "#062A4A", "#12666B", "#D7F9EE", "#ACE7E3", "#36D9C6"],
    dark: ["#101D2C", "#E4F6F5", "#7DE2D4", "#09475F", "#062A4A", "#0D7F7B"] },
  { id: "coral-velvet", name: "Coral Velvet", family: "gradient",
    light: ["#FFF8F4", "#432924", "#943C30", "#FFF3E6", "#FFC6A8", "#FF7B6B"],
    dark: ["#321F24", "#FFF0E7", "#FFBBA7", "#703A3E", "#54303D", "#A24639"] },
  { id: "serene-mist", name: "Serene Mist", family: "gradient",
    light: ["#F7F9FC", "#27364D", "#4C5085", "#D8F8E7", "#D8C5FF", "#B9D8FF"],
    dark: ["#1C2436", "#EBF4FC", "#C3CFFF", "#2B5353", "#413960", "#355784"] },
  { id: "earthy-olive", name: "Earthy Olive", family: "gradient",
    light: ["#F7F5EA", "#30391F", "#45552F", "#E8D9C1", "#C7D1A8", "#9BAF88"],
    dark: ["#252A1E", "#F2EEDC", "#CBD9A5", "#5E422E", "#3E4A22", "#596648"] },
  { id: "sunset-drift", name: "Sunset Drift", family: "gradient",
    light: ["#FEF5F1", "#49263E", "#873A60", "#FFD8B4", "#E9B7C5", "#E99879"],
    dark: ["#302035", "#FDEDF5", "#F2C0D7", "#8C4639", "#4B2145", "#7B4867"] },
  { id: "ivory-taupe", name: "Ivory Taupe", family: "gradient",
    light: ["#FAF6EC", "#3A3732", "#65554D", "#FAF6EC", "#E6D8C8", "#A89A8C"],
    dark: ["#282624", "#F3EBDF", "#E2C8AE", "#63564B", "#3A3732", "#5C5249"] },
  { id: "arctic-bloom", name: "Arctic Bloom", family: "gradient",
    light: ["#F3FCFF", "#1D2D56", "#2C47A1", "#E6FBFF", "#CFBBFF", "#7EE6FF"],
    dark: ["#15243D", "#E8F8FF", "#9DDFFF", "#15617D", "#362C73", "#2861C1"] },
  { id: "terracotta-dusk", name: "Terracotta Dusk", family: "gradient",
    light: ["#FFF5EF", "#42283F", "#84403D", "#FFE6D9", "#F8BBB0", "#FF8A6B"],
    dark: ["#2F2032", "#FFEFE7", "#FFBA9F", "#844538", "#5B2E56", "#A65349"] },
  { id: "forest-glow", name: "Forest Glow", family: "gradient",
    light: ["#F9F9F3", "#243128", "#315E44", "#F0DCBA", "#EFF2D9", "#B2C5B1"],
    dark: ["#13251C", "#EDF5DF", "#CFDFA4", "#71582C", "#0B2D1B", "#4E7A4A"] },
  { id: "halftone-sun", name: "Halftone Sun", family: "print",
    light: ["#FFF9EC", "#412B21", "#8B3C18", "#FFE9C4", "#FFF4E0", "#FFD23F"],
    dark: ["#322018", "#FFF1D7", "#F9CB74", "#91461D", "#57291A", "#A56030"] },
  { id: "ember-halftone", name: "Ember Halftone", family: "print",
    light: ["#FFF5E8", "#432720", "#963B20", "#FFE1B8", "#FFD2A2", "#FF9B3D"],
    dark: ["#271913", "#FFECDD", "#FFB375", "#803619", "#321710", "#974722"] },
  { id: "halftone-tide", name: "Halftone Tide", family: "print",
    light: ["#FAF6EE", "#1A2440", "#813546", "#FFE0A4", "#F3ECE0", "#EAA39A"],
    dark: ["#1A2440", "#F3ECE0", "#F7D490", "#77443C", "#292C47", "#444F71"] },
  { id: "riso-halftone", name: "Riso Halftone", family: "print",
    light: ["#FBF8F3", "#2D2C3C", "#3C489A", "#FFDC82", "#FFBCCD", "#C4CEFF"],
    dark: ["#22243D", "#F4F0EB", "#B8C7FF", "#743B62", "#51466A", "#3A50AA"] },
  { id: "halftone-cyan", name: "Halftone Cyan", family: "print",
    light: ["#F7FBFF", "#203557", "#0B3D91", "#FFCCE5", "#EEF6FF", "#7CCCE9"],
    dark: ["#152642", "#E9F7FE", "#8FE4F8", "#743759", "#0B3D72", "#167EA6"] },
  { id: "night-halftone", name: "Night Halftone", family: "print",
    light: ["#F1F9FE", "#202D54", "#253AB2", "#D9FBFF", "#C0CEFF", "#47C6FF"],
    dark: ["#141B30", "#E5F7FF", "#8DD9FF", "#234574", "#17234F", "#334DD8"] },
  { id: "sage-halftone", name: "Sage Halftone", family: "print",
    light: ["#F5F6ED", "#2F4A3A", "#3F5F49", "#E3E7D6", "#EEF0E6", "#A8C79A"],
    dark: ["#202C24", "#EEF2E3", "#B8D5A8", "#505B41", "#2F4A3A", "#5C8A6B"] },
  { id: "halftone-forest", name: "Halftone Forest", family: "print",
    light: ["#F7F9EF", "#16341F", "#2D5F3A", "#EDF4BC", "#DFE9D0", "#B8E04B"],
    dark: ["#192B20", "#EEF3DB", "#DBEB91", "#5B6D27", "#16341F", "#2F7A44"] },
  { id: "halftone-mono", name: "Halftone Mono", family: "print",
    light: ["#F7F5F1", "#252525", "#484848", "#FCFAF6", "#ECE9E3", "#ADADAD"],
    dark: ["#242424", "#F6F5F2", "#D4D4D4", "#585754", "#333231", "#525252"] },
  { id: "dot-screen", name: "Dot Screen", family: "print",
    light: ["#F7F3EA", "#2B2B2B", "#4A453D", "#F7F3EA", "#E8E2D4", "#B9AE9D"],
    dark: ["#252321", "#F3EFE6", "#D5CABE", "#544C43", "#2B2B2B", "#484139"] },
];

export const DEFAULT_HIG = { light: "aurora-blend", dark: "ocean-depths" } as const;
export const HIG_ROLES = ["paper", "ink", "accent", "glow", "tint", "edge"] as const;

export function higPalette(id: unknown) {
  return HIG_PALETTES.find((palette) => palette.id === id);
}

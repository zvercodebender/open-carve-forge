declare module 'opentype.js' {
  export type PathCommand =
    | { type: 'M'; x: number; y: number }
    | { type: 'L'; x: number; y: number }
    | { type: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
    | { type: 'Q'; x1: number; y1: number; x: number; y: number }
    | { type: 'Z' };

  export class Path {
    commands: PathCommand[];
    constructor();
    moveTo(x: number, y: number): void;
    lineTo(x: number, y: number): void;
    curveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void;
    quadTo(x1: number, y1: number, x: number, y: number): void;
    close(): void;
    closePath(): void;
  }

  export interface GlyphOptions {
    name: string;
    unicode?: number;
    unicodes?: number[];
    index?: number;
    advanceWidth?: number;
    leftSideBearing?: number;
    path: Path;
  }

  export class Glyph {
    name: string;
    unicode?: number;
    advanceWidth: number;
    path: Path;
    constructor(options: GlyphOptions);
    getPath(x?: number, y?: number, fontSize?: number): Path;
  }

  export interface FontOptions {
    familyName: string;
    styleName: string;
    unitsPerEm: number;
    ascender: number;
    descender: number;
    glyphs: Glyph[];
  }

  export class Font {
    names: {
      fontFamily?: Record<string, string>;
      fullName?: Record<string, string>;
      [key: string]: Record<string, string> | undefined;
    };
    unitsPerEm: number;
    ascender: number;
    descender: number;
    constructor(options: FontOptions);
    stringToGlyphs(text: string): Glyph[];
    getKerningValue(leftGlyph: Glyph, rightGlyph: Glyph): number;
    getPath(text: string, x: number, y: number, fontSize: number): Path;
    toArrayBuffer(): ArrayBuffer;
  }

  export function parse(buffer: ArrayBuffer): Font;
}
